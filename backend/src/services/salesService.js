// Sales orders: confirm, dispatch (stock leaves through inventoryService),
// invoice, cancel; invoice payment; the free plan's monthly invoice limit.

const mongoose = require('mongoose');
const { SalesOrder, Invoice, Customer, BusinessUnit } = require('../models');
const AppError = require('../utils/AppError');
const clock = require('../utils/clock');
const { paginate } = require('../utils/pagination');
const { runInTransaction } = require('../utils/transaction');
const { roundMoney, roundQty } = require('../utils/numbers');
const { assertUnitAccess, unitScope } = require('./accessService');
const { nextDocumentNumber } = require('./numberingService');
const { loadLineProducts } = require('./lineHelpers');
const inventory = require('../inventory/inventoryService');
const stockPolicy = require('../inventory/stockPolicy');
const audit = require('./auditService');
const events = require('../events');
const { currentTenant } = require('../security/tenantContext');
const { assertWithinLimit } = require('../billing/entitlementService');

const POPULATE = [
  { path: 'unit', select: 'code name' },
  { path: 'customer', select: 'code name' },
  { path: 'lines.product', select: 'code name uom' },
  { path: 'invoice', select: 'number status total' },
];

function invoiceTotals(lines, taxRate) {
  const subtotal = roundMoney(lines.reduce((sum, l) => sum + roundMoney(l.quantity * l.unitPrice), 0));
  const taxAmount = roundMoney((subtotal * taxRate) / 100);
  return { subtotal, taxAmount, total: roundMoney(subtotal + taxAmount) };
}

async function createSalesOrder(data, user) {
  assertUnitAccess(user, data.unit);

  return runInTransaction(async (session) => {
    const [unit, customer] = await Promise.all([
      BusinessUnit.findById(data.unit).session(session),
      Customer.findById(data.customer).session(session),
    ]);
    if (!unit?.active) throw AppError.badRequest('Business unit not found or inactive');
    if (!customer?.active) throw AppError.badRequest('Customer not found or inactive');

    const products = await loadLineProducts(data.lines, unit._id, session, { allowedTypes: ['finished_good', 'component'] });
    const lines = data.lines.map((l) => ({
      product: l.product,
      quantity: roundQty(l.quantity),
      unitPrice: roundMoney(l.unitPrice ?? products.get(String(l.product)).sellingPrice),
    }));

    const warehouse = await inventory.resolveWarehouse(unit._id, data.warehouse, session);
    const order = new SalesOrder({
      number: await nextDocumentNumber('SO', unit.code, session),
      unit: unit._id,
      warehouse: warehouse._id,
      customer: customer._id,
      lines,
      taxRate: data.taxRate ?? 18,
      subtotal: invoiceTotals(lines, 0).subtotal,
      notes: data.notes,
      createdBy: user._id,
    });
    // D4: companies that reserve at confirmation take the stock off
    // "available" now, atomically. Short on any line = nothing is saved.
    const policy = await stockPolicy.forTenant();
    if (policy.salesReservation === 'on_confirm') {
      for (const line of order.lines) {
        await inventory.reserveStock({ unitId: unit._id, warehouseId: warehouse._id, productId: line.product, quantity: line.quantity, respectSafety: true, session });
        line.reservedQuantity = line.quantity;
      }
    }
    await order.save({ session });

    await audit.record({ user, action: 'sales.create', entity: 'SalesOrder', entityId: order._id, unit: unit._id, summary: `${order.number} for ${customer.name}`, session });
    return order;
  });
}

async function loadOrder(id, user, session) {
  const order = await SalesOrder.findById(id).session(session);
  if (!order) throw AppError.notFound('Sales order');
  assertUnitAccess(user, order.unit);
  return order;
}

// Stock leaves the building here, not when the order is taken. Listeners
// (WhatsApp dispatch notice) hear about it only once it is committed.
async function dispatchSalesOrder(id, user) {
  const order = await runInTransaction(async (session) => {
    const order = await loadOrder(id, user, session);
    if (order.status !== 'confirmed') throw AppError.badRequest(`Order is ${order.status}, only confirmed orders can be dispatched`, 'INVALID_STATUS');

    const reference = { kind: 'SalesOrder', id: order._id, number: order.number };
    for (const line of order.lines) {
      const common = { unitId: order.unit, warehouseId: order.warehouse, productId: line.product, quantity: line.quantity, type: 'SALES_DISPATCH', reference, user, session };
      // Reserved at confirmation: dispatch uses the held stock. Otherwise it
      // must still be free right now.
      const row = line.reservedQuantity > 0
        ? (await inventory.consumeReserved({ ...common, reservedQuantity: line.reservedQuantity })).row
        : await inventory.issueStock(common);
      line.reservedQuantity = 0;
      line.unitCost = roundMoney(row.avgCost);
    }
    order.stockShort = false;

    order.status = 'dispatched';
    order.dispatchedAt = clock.now();
    await order.save({ session });
    await audit.record({ user, action: 'sales.dispatch', entity: 'SalesOrder', entityId: order._id, unit: order.unit, summary: `${order.number} dispatched`, session });
    return order;
  });
  events.publish('sales.dispatched', { tenant: currentTenant(), orderId: order._id, unit: order.unit });
  return order;
}

async function invoiceSalesOrder(id, { dueInDays = 30 } = {}, user) {
  // Only the free plan has a monthly invoice cap; paid plans return straight away.
  await assertWithinLimit('invoicesPerMonth');
  return runInTransaction(async (session) => {
    const order = await loadOrder(id, user, session);
    if (order.status !== 'dispatched') {
      throw AppError.badRequest(
        order.status === 'invoiced' ? 'This order has already been invoiced' : 'Dispatch the order before invoicing it',
        'INVALID_STATUS',
      );
    }

    await order.populate({ path: 'lines.product', select: 'code name' });
    const unit = await BusinessUnit.findById(order.unit).session(session);
    const issueDate = clock.now();
    const totals = invoiceTotals(order.lines, order.taxRate);

    const invoice = new Invoice({
      number: await nextDocumentNumber('INV', unit.code, session),
      unit: order.unit,
      salesOrder: order._id,
      customer: order.customer,
      issueDate,
      dueDate: new Date(issueDate.getTime() + dueInDays * 86400000),
      lines: order.lines.map((l) => ({
        product: l.product._id,
        description: `${l.product.code} ${l.product.name}`,
        quantity: l.quantity,
        unitPrice: l.unitPrice,
        amount: roundMoney(l.quantity * l.unitPrice),
      })),
      taxRate: order.taxRate,
      ...totals,
    });
    await invoice.save({ session });

    order.depopulate('lines.product');
    order.status = 'invoiced';
    order.invoice = invoice._id;
    await order.save({ session });

    await audit.record({ user, action: 'invoice.create', entity: 'Invoice', entityId: invoice._id, unit: order.unit, summary: `${invoice.number} issued for ${order.number}`, session });
    return invoice;
  });
}

async function cancelSalesOrder(id, user) {
  return runInTransaction(async (session) => {
    const order = await loadOrder(id, user, session);
    if (order.status !== 'confirmed') throw AppError.badRequest('Only orders that have not been dispatched can be cancelled', 'INVALID_STATUS');
    // Give back anything held for this order.
    for (const line of order.lines) {
      if (line.reservedQuantity > 0) {
        await inventory.releaseReservation({ unitId: order.unit, warehouseId: order.warehouse, productId: line.product, quantity: line.reservedQuantity, session });
        line.reservedQuantity = 0;
      }
    }
    order.status = 'cancelled';
    await order.save({ session });
    await audit.record({ user, action: 'sales.cancel', entity: 'SalesOrder', entityId: order._id, unit: order.unit, summary: `${order.number} cancelled`, session });
    return order;
  });
}

async function listSalesOrders(query, user) {
  const filter = unitScope(user, query.unit);
  if (query.status) filter.status = query.status;
  if (query.outstanding) filter.status = { $in: ['confirmed', 'dispatched'] };
  if (query.customer) filter.customer = query.customer;
  return paginate(SalesOrder, filter, query, { sort: { orderDate: -1 }, populate: POPULATE });
}

async function getSalesOrder(id, user) {
  const order = await SalesOrder.findById(id).populate(POPULATE).lean();
  if (!order) throw AppError.notFound('Sales order');
  assertUnitAccess(user, order.unit._id);
  return order;
}

async function listInvoices(query, user) {
  const filter = unitScope(user, query.unit);
  if (query.status) filter.status = query.status;
  if (query.customer) filter.customer = new mongoose.Types.ObjectId(query.customer);
  return paginate(Invoice, filter, query, {
    sort: { issueDate: -1 },
    populate: [{ path: 'unit', select: 'code name' }, { path: 'customer', select: 'code name' }, { path: 'salesOrder', select: 'number' }],
  });
}

async function getInvoice(id, user) {
  const invoice = await Invoice.findById(id)
    .populate('unit', 'code name address')
    .populate('customer')
    .populate('salesOrder', 'number orderDate')
    .lean();
  if (!invoice) throw AppError.notFound('Invoice');
  assertUnitAccess(user, invoice.unit._id);
  return invoice;
}

async function markInvoicePaid(id, user) {
  const invoice = await Invoice.findById(id);
  if (!invoice) throw AppError.notFound('Invoice');
  assertUnitAccess(user, invoice.unit);
  if (invoice.status !== 'unpaid') throw AppError.badRequest(`Invoice is already ${invoice.status}`, 'INVALID_STATUS');
  invoice.status = 'paid';
  invoice.paidAt = clock.now();
  await invoice.save();
  await audit.record({ user, action: 'invoice.paid', entity: 'Invoice', entityId: invoice._id, unit: invoice.unit, summary: `${invoice.number} marked paid` });
  return invoice;
}

// Called when a company changes its sales reservation rule.
//   on_confirm  -> reserve stock for every open (confirmed) order, one order
//                  at a time; an order that can't be covered is flagged
//                  stockShort and left as it was
//   on_dispatch -> release what open orders hold
async function applyReservationPolicy(mode, user) {
  const open = await SalesOrder.find({ status: 'confirmed' }).select('_id').lean();
  const result = { orders: open.length, reserved: 0, released: 0, short: [] };
  for (const { _id } of open) {
    try {
      await runInTransaction(async (session) => {
        const order = await SalesOrder.findById(_id).session(session);
        if (!order || order.status !== 'confirmed') return;
        order.warehouse = order.warehouse || (await inventory.defaultWarehouse(order.unit, session))._id;
        let changed = false;
        for (const line of order.lines) {
          if (mode === 'on_confirm' && !(line.reservedQuantity > 0)) {
            await inventory.reserveStock({ unitId: order.unit, warehouseId: order.warehouse, productId: line.product, quantity: line.quantity, respectSafety: true, session });
            line.reservedQuantity = line.quantity;
            changed = true;
          } else if (mode === 'on_dispatch' && line.reservedQuantity > 0) {
            await inventory.releaseReservation({ unitId: order.unit, warehouseId: order.warehouse, productId: line.product, quantity: line.reservedQuantity, session });
            line.reservedQuantity = 0;
            changed = true;
          }
        }
        order.stockShort = false;
        await order.save({ session });
        if (changed) result[mode === 'on_confirm' ? 'reserved' : 'released'] += 1;
      });
    } catch (err) {
      if (err.code !== 'INSUFFICIENT_STOCK') throw err;
      const order = await SalesOrder.findByIdAndUpdate(_id, { $set: { stockShort: true } }, { new: true }).lean();
      result.short.push(order.number);
    }
  }
  await audit.record({ user, action: 'sales.reservation_policy', entity: 'SalesOrder', summary: `Sales reservation set to ${mode}: ${result.reserved} reserved, ${result.released} released, ${result.short.length} short` });
  return result;
}

module.exports = {
  applyReservationPolicy,
  createSalesOrder,
  dispatchSalesOrder,
  invoiceSalesOrder,
  cancelSalesOrder,
  listSalesOrders,
  getSalesOrder,
  listInvoices,
  getInvoice,
  markInvoicePaid,
  invoiceTotals,
};
