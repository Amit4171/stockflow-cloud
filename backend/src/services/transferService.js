// Transfers between units: create, dispatch (stock leaves the source),
// receive (stock arrives at the destination), cancel (stock goes back).

const { StockTransfer, BusinessUnit, Product, Warehouse, Brand, Tenant } = require('../models');
const { currentTenant } = require('../security/tenantContext');
const AppError = require('../utils/AppError');
const clock = require('../utils/clock');
const { paginate } = require('../utils/pagination');
const { runInTransaction } = require('../utils/transaction');
const { roundQty, roundMoney } = require('../utils/numbers');
const { assertUnitAccess, transferScope } = require('./accessService');
const { nextDocumentNumber } = require('./numberingService');
const { loadLineProducts } = require('./lineHelpers');
const inventory = require('../inventory/inventoryService');
const audit = require('./auditService');

const POPULATE = [
  { path: 'fromUnit', select: 'code name' },
  { path: 'toUnit', select: 'code name' },
  { path: 'fromBrand', select: 'code name' },
  { path: 'toBrand', select: 'code name' },
  { path: 'lines.fromProduct', select: 'code name uom catalogKey' },
  { path: 'lines.toProduct', select: 'code name uom catalogKey' },
  { path: 'history.by', select: 'name' },
];

const reference = (t) => ({ kind: 'StockTransfer', id: t._id, number: t.number });

// Stage 9: which brands the transfer runs between. Two different GSTINs mean
// two GST registrations, and goods moving between them are a taxable supply
// that needs a tax invoice (raised in the accounting software). A unit with
// no brand, or a brand with no GSTIN, trades under the company's own GSTIN;
// when a GSTIN is unknown on either side nothing is flagged.
async function brandsOf(fromUnit, toUnit, session) {
  if (!fromUnit.brand && !toUnit.brand) return {};
  const [brands, tenant] = await Promise.all([
    Brand.find({ _id: { $in: [fromUnit.brand, toUnit.brand].filter(Boolean) } }).select('gstin').session(session).lean(),
    Tenant.findById(currentTenant()).select('gstin').session(session).lean(),
  ]);
  const gstinOf = (unit) => (unit.brand && brands.find((b) => String(b._id) === String(unit.brand))?.gstin) || tenant?.gstin || null;
  const from = gstinOf(fromUnit);
  const to = gstinOf(toUnit);
  return { fromBrand: fromUnit.brand, toBrand: toUnit.brand, crossGstin: Boolean(from && to && from !== to) };
}

// Work out which item record in the destination unit receives the goods.
// Default: the item with the same catalog key. We never fall back to "same
// name" or create items silently - a wrong mapping would corrupt stock.
async function resolveDestination(line, fromProduct, toUnit, session) {
  if (line.toProduct) {
    const target = await Product.findById(line.toProduct).session(session);
    if (!target || !target.unit.equals(toUnit._id)) {
      throw AppError.badRequest(`Destination item for ${fromProduct.code} must belong to ${toUnit.code}`, 'UNIT_MISMATCH');
    }
    if (fromProduct.catalogKey && target.catalogKey && fromProduct.catalogKey !== target.catalogKey) {
      throw AppError.badRequest(`${fromProduct.code} and ${target.code} are different catalog items`, 'CATALOG_MISMATCH');
    }
    return target;
  }

  const target = fromProduct.catalogKey
    ? await Product.findOne({ unit: toUnit._id, catalogKey: fromProduct.catalogKey, active: true }).session(session)
    : null;
  if (!target) {
    throw AppError.badRequest(
      `${toUnit.code} has no active item linked to ${fromProduct.code} (catalog key ${fromProduct.catalogKey || 'missing'}). Create it in ${toUnit.code} first.`,
      'NO_DESTINATION_ITEM',
    );
  }
  return target;
}

async function returnWarehouse(transfer, session) {
  if (!transfer.fromWarehouse) return undefined;
  const wh = await Warehouse.findById(transfer.fromWarehouse).session(session).lean();
  return wh?.active ? wh._id : undefined;
}

async function dispatchInSession(transfer, user, session) {
  transfer.fromWarehouse = transfer.fromWarehouse || (await inventory.defaultWarehouse(transfer.fromUnit, session))._id;
  for (const line of transfer.lines) {
    const row = await inventory.issueStock({
      unitId: transfer.fromUnit, warehouseId: transfer.fromWarehouse, productId: line.fromProduct, quantity: line.quantity,
      type: 'TRANSFER_OUT', reference: reference(transfer), user, session,
    });
    // Goods travel at the sender's average cost.
    line.unitCost = roundMoney(row.avgCost);
  }
  transfer.status = 'in_transit';
  transfer.dispatchedAt = clock.now();
  transfer.history.push({ status: 'in_transit', by: user._id, note: 'Dispatched' });
}

async function createTransfer(data, user) {
  if (String(data.fromUnit) === String(data.toUnit)) {
    throw AppError.badRequest('Source and destination units must be different', 'SAME_UNIT');
  }
  assertUnitAccess(user, data.fromUnit);

  return runInTransaction(async (session) => {
    const [fromUnit, toUnit] = await Promise.all([
      BusinessUnit.findById(data.fromUnit).session(session),
      BusinessUnit.findById(data.toUnit).session(session),
    ]);
    if (!fromUnit?.active || !toUnit?.active) throw AppError.badRequest('Both business units must exist and be active');

    const sources = await loadLineProducts(data.lines, fromUnit._id, session);
    const lines = [];
    for (const line of data.lines) {
      const fromProduct = sources.get(String(line.product));
      const toProduct = await resolveDestination(line, fromProduct, toUnit, session);
      lines.push({ fromProduct: fromProduct._id, toProduct: toProduct._id, quantity: roundQty(line.quantity) });
    }

    const transfer = new StockTransfer({
      number: await nextDocumentNumber('TR', fromUnit.code, session),
      fromUnit: fromUnit._id,
      toUnit: toUnit._id,
      // Optional picks; left out = each unit's default warehouse.
      fromWarehouse: data.fromWarehouse ? (await inventory.resolveWarehouse(fromUnit._id, data.fromWarehouse, session))._id : undefined,
      toWarehouse: data.toWarehouse ? (await inventory.resolveWarehouse(toUnit._id, data.toWarehouse, session, { forIncoming: true }))._id : undefined,
      lines,
      ...(await brandsOf(fromUnit, toUnit, session)),
      notes: data.notes,
      createdBy: user._id,
      history: [{ status: 'pending', by: user._id, note: 'Created' }],
    });

    if (data.dispatch) await dispatchInSession(transfer, user, session);
    await transfer.save({ session });

    await audit.record({
      user, action: 'transfer.create', entity: 'StockTransfer', entityId: transfer._id, unit: fromUnit._id,
      summary: `${transfer.number} ${fromUnit.code} -> ${toUnit.code}${data.dispatch ? ' (dispatched)' : ''}${transfer.crossGstin ? ' (between two GSTINs: needs a tax invoice)' : ''}`, session,
    });
    return transfer;
  });
}

async function loadTransfer(id, session) {
  const transfer = await StockTransfer.findById(id).session(session);
  if (!transfer) throw AppError.notFound('Stock transfer');
  return transfer;
}

async function dispatchTransfer(id, user) {
  return runInTransaction(async (session) => {
    const transfer = await loadTransfer(id, session);
    assertUnitAccess(user, transfer.fromUnit);
    if (transfer.status !== 'pending') throw AppError.badRequest(`Transfer is ${transfer.status.replace('_', ' ')}, only pending transfers can be dispatched`, 'INVALID_STATUS');

    await dispatchInSession(transfer, user, session);
    await transfer.save({ session });
    await audit.record({ user, action: 'transfer.dispatch', entity: 'StockTransfer', entityId: transfer._id, unit: transfer.fromUnit, summary: `${transfer.number} dispatched`, session });
    return transfer;
  });
}

// Only someone with access to the destination unit can confirm receipt.
async function receiveTransfer(id, user, { note, warehouse } = {}) {
  return runInTransaction(async (session) => {
    const transfer = await loadTransfer(id, session);
    assertUnitAccess(user, transfer.toUnit);
    if (transfer.status !== 'in_transit') throw AppError.badRequest(`Transfer is ${transfer.status.replace('_', ' ')}, only in-transit transfers can be received`, 'INVALID_STATUS');

    // The receiving side may pick the warehouse when the goods arrive.
    if (warehouse) transfer.toWarehouse = (await inventory.resolveWarehouse(transfer.toUnit, warehouse, session, { forIncoming: true }))._id;
    transfer.toWarehouse = transfer.toWarehouse || (await inventory.defaultWarehouse(transfer.toUnit, session))._id;
    for (const line of transfer.lines) {
      await inventory.receiveStock({
        unitId: transfer.toUnit, warehouseId: transfer.toWarehouse, productId: line.toProduct, quantity: line.quantity, unitCost: line.unitCost,
        type: 'TRANSFER_IN', reference: reference(transfer), user, session,
      });
    }

    transfer.status = 'received';
    transfer.receivedAt = clock.now();
    transfer.history.push({ status: 'received', by: user._id, note: note || 'Received' });
    await transfer.save({ session });

    await audit.record({ user, action: 'transfer.receive', entity: 'StockTransfer', entityId: transfer._id, unit: transfer.toUnit, summary: `${transfer.number} received`, session });
    return transfer;
  });
}

async function cancelTransfer(id, user, { note } = {}) {
  return runInTransaction(async (session) => {
    const transfer = await loadTransfer(id, session);
    assertUnitAccess(user, transfer.fromUnit);
    if (!['pending', 'in_transit'].includes(transfer.status)) {
      throw AppError.badRequest(`Transfer is ${transfer.status} and cannot be cancelled`, 'INVALID_STATUS');
    }

    // Goods already on the road go back into the sender's stock.
    if (transfer.status === 'in_transit') {
      for (const line of transfer.lines) {
        // Back to the warehouse it left from (unless that one was switched off since).
        await inventory.receiveStock({
          unitId: transfer.fromUnit, warehouseId: await returnWarehouse(transfer, session), productId: line.fromProduct, quantity: line.quantity, unitCost: line.unitCost,
          type: 'TRANSFER_RETURN', reference: reference(transfer), user, session,
        });
      }
    }

    transfer.status = 'cancelled';
    transfer.history.push({ status: 'cancelled', by: user._id, note: note || 'Cancelled' });
    await transfer.save({ session });
    await audit.record({ user, action: 'transfer.cancel', entity: 'StockTransfer', entityId: transfer._id, unit: transfer.fromUnit, summary: `${transfer.number} cancelled`, session });
    return transfer;
  });
}

async function listTransfers(query, user) {
  const filter = transferScope(user, query.unit);
  if (query.status) filter.status = query.status;
  if (query.pending) filter.status = { $in: ['pending', 'in_transit'] };
  return paginate(StockTransfer, filter, query, { sort: { requestedAt: -1 }, populate: POPULATE });
}

async function getTransfer(id, user) {
  const transfer = await StockTransfer.findById(id).populate(POPULATE).lean();
  if (!transfer) throw AppError.notFound('Stock transfer');
  const ok = [transfer.fromUnit._id, transfer.toUnit._id].some((u) => {
    try { assertUnitAccess(user, u); return true; } catch { return false; }
  });
  if (!ok) throw AppError.forbidden('You do not have access to this transfer');
  return transfer;
}

module.exports = { createTransfer, dispatchTransfer, receiveTransfer, cancelTransfer, listTransfers, getTransfer };
