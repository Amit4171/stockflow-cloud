// Purchase orders: create, list, cancel and close. Receiving goods is in
// receiptService.js.

const { PurchaseOrder, Supplier, BusinessUnit } = require('../models');
const AppError = require('../utils/AppError');
const { paginate } = require('../utils/pagination');
const { runInTransaction } = require('../utils/transaction');
const { roundMoney, roundQty, EPSILON } = require('../utils/numbers');
const { assertUnitAccess, unitScope } = require('./accessService');
const { nextDocumentNumber } = require('./numberingService');
const { loadLineProducts } = require('./lineHelpers');
const audit = require('./auditService');

const POPULATE = [
  { path: 'unit', select: 'code name' },
  { path: 'supplier', select: 'code name' },
  { path: 'lines.product', select: 'code name uom type' },
];

function statusFromLines(lines) {
  const received = lines.every((l) => l.receivedQuantity + EPSILON >= l.quantity);
  if (received) return 'received';
  return lines.some((l) => l.receivedQuantity > 0) ? 'partially_received' : 'open';
}

async function createPurchaseOrder(data, user) {
  assertUnitAccess(user, data.unit);
  const [unit, supplier] = await Promise.all([BusinessUnit.findById(data.unit), Supplier.findById(data.supplier)]);
  if (!unit || !unit.active) throw AppError.badRequest('Business unit not found or inactive');
  if (!supplier || !supplier.active) throw AppError.badRequest('Supplier not found or inactive');

  return runInTransaction(async (session) => {
    await loadLineProducts(data.lines, unit._id, session);

    const lines = data.lines.map((l) => ({ product: l.product, quantity: roundQty(l.quantity), unitPrice: roundMoney(l.unitPrice) }));
    const subtotal = roundMoney(lines.reduce((sum, l) => sum + l.quantity * l.unitPrice, 0));

    const po = new PurchaseOrder({
      number: await nextDocumentNumber('PO', unit.code, session),
      unit: unit._id,
      supplier: supplier._id,
      expectedDate: data.expectedDate,
      notes: data.notes,
      lines,
      subtotal,
      createdBy: user._id,
    });
    await po.save({ session });

    await audit.record({ user, action: 'purchase.create', entity: 'PurchaseOrder', entityId: po._id, unit: unit._id, summary: `${po.number} raised with ${supplier.name}`, session });
    return po;
  });
}

async function listPurchaseOrders(query, user) {
  const filter = unitScope(user, query.unit);
  if (query.status) filter.status = query.status;
  if (query.pending) filter.status = { $in: ['open', 'partially_received'] };
  if (query.supplier) filter.supplier = query.supplier;
  return paginate(PurchaseOrder, filter, query, { sort: { orderDate: -1 }, populate: POPULATE });
}

async function getPurchaseOrder(id, user) {
  const po = await PurchaseOrder.findById(id).populate(POPULATE).lean();
  if (!po) throw AppError.notFound('Purchase order');
  assertUnitAccess(user, po.unit._id);
  return po;
}

async function changeStatus(id, user, target) {
  return runInTransaction(async (session) => {
    const po = await PurchaseOrder.findById(id).session(session);
    if (!po) throw AppError.notFound('Purchase order');
    assertUnitAccess(user, po.unit);

    const received = po.lines.some((l) => l.receivedQuantity > 0);
    if (target === 'cancelled') {
      if (po.status !== 'open' || received) {
        throw AppError.badRequest('Only open orders with nothing received can be cancelled. Close it instead.', 'INVALID_STATUS');
      }
    } else if (po.status !== 'partially_received') {
      throw AppError.badRequest('Only partially received orders can be closed', 'INVALID_STATUS');
    }

    po.status = target;
    await po.save({ session });
    await audit.record({ user, action: `purchase.${target}`, entity: 'PurchaseOrder', entityId: po._id, unit: po.unit, summary: `${po.number} ${target}`, session });
    return po;
  });
}

module.exports = {
  createPurchaseOrder,
  listPurchaseOrders,
  getPurchaseOrder,
  cancelPurchaseOrder: (id, user) => changeStatus(id, user, 'cancelled'),
  closePurchaseOrder: (id, user) => changeStatus(id, user, 'closed'),
  statusFromLines,
};
