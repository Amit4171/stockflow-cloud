// Orders from sales channels against the central stock.
//
// Life of an order:
//   ingest   -> stock reserved (or "short" if there isn't enough)
//   dispatch -> reserved stock leaves the warehouse (CHANNEL_DISPATCH)
//   cancel   -> reservation released (only before dispatch)
//   return   -> goods come back in at the dispatch cost (CHANNEL_RETURN),
//               on hold if the company checks returns or they're damaged
//
// Duplicate protection, in layers:
//   1. (channel, externalOrderId) is unique - the same order can't be created twice
//   2. every update can carry the channel's event id - a repeat is ignored
//   3. state checks - cancelling a cancelled order is a quiet no-op
//
// Tally posting rule (no double deduction): CHANNEL_DISPATCH is the moment
// stock leaves. The Tally bridge (Stage 5) posts that movement once, using the
// movement id as its reference, and never posts the reservation.

const mongoose = require('mongoose');
const { ChannelOrder, Product, BusinessUnit } = require('../models');
const AppError = require('../utils/AppError');
const { runInTransaction } = require('../utils/transaction');
const { roundQty, roundMoney } = require('../utils/numbers');
const { paginate } = require('../utils/pagination');
const { escapeRegex } = require('../utils/text');
const { assertUnitAccess, unitScope } = require('../services/accessService');
const audit = require('../services/auditService');
const inventory = require('./inventoryService');
const stockPolicy = require('./stockPolicy');

const EPS = 0.0005;
const isDuplicateKey = (err) => err && (err.code === 11000 || err.codeName === 'DuplicateKey');
const refOf = (order) => ({ kind: 'ChannelOrder', id: order._id, number: `${order.channel.toUpperCase()}-${order.externalOrderId}` });
const seen = (order, type, eventId) => Boolean(eventId) && order.events.some((e) => e.type === type && e.eventId === eventId);

// Channel SKU -> item in this unit. Matches the company SKU first, then the
// item's own code, so a channel set up with old item codes still works.
async function resolveLines(unitId, lines, session) {
  const out = [];
  for (const line of lines) {
    let product = null;
    if (line.product) {
      product = await Product.findOne({ _id: line.product, unit: unitId }).session(session).lean();
    } else if (line.sku) {
      const key = String(line.sku).trim().toUpperCase();
      product = await Product.findOne({ unit: unitId, catalogKey: key }).session(session).lean()
        || await Product.findOne({ unit: unitId, code: key }).session(session).lean();
    }
    if (!product) throw AppError.badRequest(`No item in this unit matches SKU "${line.sku || line.product}"`, 'UNKNOWN_SKU', { sku: line.sku });
    const quantity = roundQty(line.quantity);
    if (!(quantity > 0)) throw AppError.badRequest('Quantities must be greater than zero', 'INVALID_QUANTITY');
    out.push({ product: product._id, sku: line.sku || product.catalogKey || product.code, quantity, unitPrice: roundMoney(line.unitPrice || 0) });
  }
  return out;
}

async function findExisting(channel, externalOrderId, session) {
  return ChannelOrder.findOne({ channel, externalOrderId: String(externalOrderId).trim() }).session(session || null);
}

async function createOrder(data, user, { reserve, shortReason }) {
  return runInTransaction(async (session) => {
    const unit = await BusinessUnit.findById(data.unit).session(session).lean();
    if (!unit) throw AppError.notFound('Business unit');
    const warehouse = await inventory.resolveWarehouse(unit._id, data.warehouse, session);
    const lines = await resolveLines(unit._id, data.lines, session);

    const order = new ChannelOrder({
      channel: data.channel,
      externalOrderId: String(data.externalOrderId).trim(),
      unit: unit._id,
      warehouse: warehouse._id,
      status: reserve ? 'reserved' : 'short',
      shortReason: reserve ? undefined : shortReason,
      lines,
      customerName: data.customerName,
      placedAt: data.placedAt,
      events: [{ type: 'received', eventId: data.eventId, user: user?._id }],
    });
    if (reserve) {
      for (const line of order.lines) {
        await inventory.reserveStock({ unitId: unit._id, warehouseId: warehouse._id, productId: line.product, quantity: line.quantity, respectSafety: true, session });
        line.reservedQuantity = line.quantity;
      }
    }
    await order.save({ session });
    await audit.record({
      user, action: reserve ? 'channel_order.reserve' : 'channel_order.short', entity: 'ChannelOrder', entityId: order._id, unit: unit._id,
      summary: `${data.channel} order ${order.externalOrderId} ${reserve ? 'reserved' : `received without stock (${shortReason})`}`, session,
    });
    return order;
  });
}

// Takes in an order from a channel. Never throws for "not enough stock": the
// customer has already paid the marketplace, so we keep the order and flag it.
async function ingestOrder(data, user) {
  if (user) assertUnitAccess(user, data.unit);
  const existing = await findExisting(data.channel, data.externalOrderId);
  if (existing) return { order: existing, duplicate: true };

  try {
    return { order: await createOrder(data, user, { reserve: true }), duplicate: false };
  } catch (err) {
    if (isDuplicateKey(err)) return { order: await findExisting(data.channel, data.externalOrderId), duplicate: true };
    if (err.code !== 'INSUFFICIENT_STOCK') throw err;
    try {
      return { order: await createOrder(data, user, { reserve: false, shortReason: err.message.slice(0, 300) }), duplicate: false, short: true };
    } catch (again) {
      if (isDuplicateKey(again)) return { order: await findExisting(data.channel, data.externalOrderId), duplicate: true };
      throw again;
    }
  }
}

async function loadForUpdate(ref, user, session) {
  const order = ref.id
    ? await ChannelOrder.findById(ref.id).session(session)
    : await findExisting(ref.channel, ref.externalOrderId, session);
  if (!order) throw AppError.notFound('Channel order');
  if (user) assertUnitAccess(user, order.unit);
  return order;
}

async function dispatchOrder(ref, { eventId } = {}, user) {
  return runInTransaction(async (session) => {
    const order = await loadForUpdate(ref, user, session);
    if (seen(order, 'dispatched', eventId) || (order.status === 'dispatched' && !eventId)) return { order, duplicate: true };
    if (!['reserved', 'short'].includes(order.status)) throw AppError.badRequest(`Order is ${order.status} and cannot be dispatched`, 'INVALID_STATUS');

    for (const line of order.lines) {
      const common = { unitId: order.unit, warehouseId: order.warehouse, productId: line.product, quantity: line.quantity, type: 'CHANNEL_DISPATCH', reference: refOf(order), user, session };
      // A "short" order has nothing held; it ships only if the stock is free now.
      const row = line.reservedQuantity > 0
        ? (await inventory.consumeReserved({ ...common, reservedQuantity: line.reservedQuantity })).row
        : await inventory.issueStock(common);
      line.reservedQuantity = 0;
      line.dispatchedQuantity = line.quantity;
      line.unitCost = roundMoney(row.avgCost);
    }
    order.status = 'dispatched';
    order.shortReason = undefined;
    order.events.push({ type: 'dispatched', eventId, user: user?._id });
    await order.save({ session });
    await audit.record({ user, action: 'channel_order.dispatch', entity: 'ChannelOrder', entityId: order._id, unit: order.unit, summary: `${order.channel} order ${order.externalOrderId} dispatched`, session });
    return { order, duplicate: false };
  });
}

async function cancelOrder(ref, { eventId, reason } = {}, user) {
  return runInTransaction(async (session) => {
    const order = await loadForUpdate(ref, user, session);
    if (order.status === 'cancelled' || seen(order, 'cancelled', eventId)) return { order, duplicate: true };
    if (!['reserved', 'short'].includes(order.status)) {
      throw AppError.badRequest('This order has already been dispatched - record a return instead', 'ALREADY_DISPATCHED');
    }
    for (const line of order.lines) {
      if (line.reservedQuantity > 0) {
        await inventory.releaseReservation({ unitId: order.unit, warehouseId: order.warehouse, productId: line.product, quantity: line.reservedQuantity, session });
        line.reservedQuantity = 0;
      }
    }
    order.status = 'cancelled';
    order.events.push({ type: 'cancelled', eventId, note: reason, user: user?._id });
    await order.save({ session });
    await audit.record({ user, action: 'channel_order.cancel', entity: 'ChannelOrder', entityId: order._id, unit: order.unit, summary: `${order.channel} order ${order.externalOrderId} cancelled`, session });
    return { order, duplicate: false };
  });
}

// lines: [{ sku | product | lineId, quantity, condition: 'good' | 'damaged' }]
async function returnOrder(ref, { lines, eventId, note } = {}, user) {
  return runInTransaction(async (session) => {
    const order = await loadForUpdate(ref, user, session);
    if (seen(order, 'returned', eventId)) return { order, duplicate: true };
    if (!['dispatched', 'partially_returned'].includes(order.status)) throw AppError.badRequest(`Order is ${order.status}; only dispatched orders can be returned`, 'INVALID_STATUS');
    if (!lines?.length) throw AppError.badRequest('Say what came back', 'VALIDATION_ERROR');

    const policy = await stockPolicy.forTenant();
    // Goods go back where they left from, unless that warehouse was switched off.
    let warehouseId = order.warehouse;
    try { await inventory.resolveWarehouse(order.unit, warehouseId, session, { forIncoming: true }); } catch { warehouseId = undefined; }

    for (const r of lines) {
      const line = order.lines.find((l) => (r.lineId && String(l._id) === String(r.lineId))
        || (r.product && String(l.product) === String(r.product))
        || (r.sku && String(l.sku).toUpperCase() === String(r.sku).toUpperCase()));
      if (!line) throw AppError.badRequest(`Line "${r.sku || r.product || r.lineId}" is not on this order`, 'UNKNOWN_LINE');
      const qty = roundQty(r.quantity);
      const left = roundQty(line.dispatchedQuantity - line.returnedQuantity);
      if (!(qty > 0) || qty > left + EPS) throw AppError.badRequest(`Only ${left} of ${line.sku} can still be returned`, 'RETURN_TOO_LARGE');

      const row = await inventory.receiveStock({
        unitId: order.unit, warehouseId, productId: line.product, quantity: qty, unitCost: line.unitCost,
        type: 'CHANNEL_RETURN', reference: refOf(order), note, user, session,
      });
      if (r.condition === 'damaged' || policy.returnHandling === 'block') {
        await inventory.blockStock({ unitId: order.unit, warehouseId: row.warehouse, productId: line.product, quantity: qty, reference: refOf(order), note: r.condition === 'damaged' ? 'Returned damaged' : 'Return waiting for check', user, session });
      }
      line.returnedQuantity = roundQty(line.returnedQuantity + qty);
    }
    const allBack = order.lines.every((l) => l.returnedQuantity + EPS >= l.dispatchedQuantity);
    order.status = allBack ? 'returned' : 'partially_returned';
    order.events.push({ type: 'returned', eventId, note, user: user?._id });
    await order.save({ session });
    await audit.record({ user, action: 'channel_order.return', entity: 'ChannelOrder', entityId: order._id, unit: order.unit, summary: `${order.channel} order ${order.externalOrderId} ${order.status.replace('_', ' ')}`, session });
    return { order, duplicate: false };
  });
}

async function listChannelOrders(query, user) {
  const filter = { ...unitScope(user, query.unit) };
  if (query.channel) filter.channel = query.channel;
  if (query.status) filter.status = query.status;
  if (query.search) filter.externalOrderId = new RegExp(escapeRegex(String(query.search)), 'i');
  return paginate(ChannelOrder, filter, query, {
    sort: { createdAt: -1, _id: -1 },
    populate: [{ path: 'unit', select: 'code name' }, { path: 'warehouse', select: 'code name' }, { path: 'lines.product', select: 'code name uom' }],
  });
}

async function getChannelOrder(id, user) {
  if (!mongoose.isValidObjectId(id)) throw AppError.notFound('Channel order');
  const order = await ChannelOrder.findById(id)
    .populate('unit', 'code name').populate('warehouse', 'code name').populate('lines.product', 'code name uom').lean();
  if (!order) throw AppError.notFound('Channel order');
  assertUnitAccess(user, order.unit._id);
  return order;
}

module.exports = { ingestOrder, dispatchOrder, cancelOrder, returnOrder, listChannelOrders, getChannelOrder };
