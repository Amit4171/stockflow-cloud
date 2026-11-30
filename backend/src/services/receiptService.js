// Goods receipts: add stock, update the PO's received quantities, and block
// receiving more than was ordered - all in one transaction.

const mongoose = require('mongoose');
const { MaterialReceipt, PurchaseOrder, Supplier, BusinessUnit } = require('../models');
const AppError = require('../utils/AppError');
const { paginate } = require('../utils/pagination');
const { runInTransaction } = require('../utils/transaction');
const { roundMoney, roundQty, EPSILON } = require('../utils/numbers');
const { assertUnitAccess, unitScope } = require('./accessService');
const { nextDocumentNumber } = require('./numberingService');
const { loadLineProducts } = require('./lineHelpers');
const { statusFromLines } = require('./purchaseService');
const inventory = require('../inventory/inventoryService');
const audit = require('./auditService');

// Goods receipt (GRN). Either against a purchase order, or a direct receipt
// from a supplier. Stock, PO progress and the receipt commit together.
async function createReceipt(data, user) {
  return runInTransaction(async (session) => {
    let po = null;
    let unitId = data.unit;
    let supplierId = data.supplier;

    if (data.purchaseOrder) {
      po = await PurchaseOrder.findById(data.purchaseOrder).session(session);
      if (!po) throw AppError.notFound('Purchase order');
      if (!['open', 'partially_received'].includes(po.status)) {
        throw AppError.badRequest(`${po.number} is ${po.status.replace('_', ' ')} and cannot receive goods`, 'INVALID_STATUS');
      }
      if (unitId && String(unitId) !== String(po.unit)) {
        throw AppError.badRequest('Receipt unit does not match the purchase order unit', 'UNIT_MISMATCH');
      }
      unitId = po.unit;
      supplierId = po.supplier;
    } else if (!unitId || !supplierId) {
      throw AppError.badRequest('A direct receipt needs a unit and a supplier');
    }

    assertUnitAccess(user, unitId);
    const unit = await BusinessUnit.findById(unitId).session(session);
    if (!unit) throw AppError.notFound('Business unit');
    if (!po && !(await Supplier.exists({ _id: supplierId }).session(session))) throw AppError.notFound('Supplier');

    await loadLineProducts(data.lines, unit._id, session);

    const lines = data.lines.map((line) => {
      const quantity = roundQty(line.quantity);
      let unitCost = line.unitCost;

      if (po) {
        const poLine = po.lines.find((l) => String(l.product) === String(line.product));
        if (!poLine) throw AppError.badRequest('Item is not on this purchase order', 'NOT_ON_ORDER');
        const outstanding = roundQty(poLine.quantity - poLine.receivedQuantity);
        if (quantity > outstanding + EPSILON) {
          throw AppError.badRequest(`Receiving ${quantity} but only ${outstanding} is outstanding on ${po.number}`, 'OVER_RECEIPT', { outstanding });
        }
        poLine.receivedQuantity = roundQty(poLine.receivedQuantity + quantity);
        unitCost = unitCost ?? poLine.unitPrice;
      }
      if (unitCost === undefined) throw AppError.badRequest('Unit cost is required for direct receipts');
      return { product: line.product, quantity, unitCost: roundMoney(unitCost) };
    });

    const warehouse = await inventory.resolveWarehouse(unit._id, data.warehouse, session, { forIncoming: true });
    const receiptId = new mongoose.Types.ObjectId();
    const number = await nextDocumentNumber('GRN', unit.code, session);
    const reference = { kind: 'MaterialReceipt', id: receiptId, number };

    for (const line of lines) {
      await inventory.receiveStock({
        unitId: unit._id, warehouseId: warehouse._id, productId: line.product, quantity: line.quantity, unitCost: line.unitCost,
        type: 'PURCHASE_RECEIPT', reference, user, session,
      });
    }

    if (po) {
      po.status = statusFromLines(po.lines);
      await po.save({ session });
    }

    const receipt = new MaterialReceipt({
      _id: receiptId,
      number,
      unit: unit._id,
      purchaseOrder: po?._id,
      warehouse: warehouse._id,
      supplier: supplierId,
      lines,
      totalValue: roundMoney(lines.reduce((s, l) => s + l.quantity * l.unitCost, 0)),
      receivedBy: user._id,
      notes: data.notes,
    });
    await receipt.save({ session });

    await audit.record({
      user, action: 'receipt.create', entity: 'MaterialReceipt', entityId: receipt._id, unit: unit._id,
      summary: `${number} received${po ? ` against ${po.number}` : ''}`, session,
    });
    return receipt;
  });
}

async function listReceipts(query, user) {
  const filter = unitScope(user, query.unit);
  if (query.purchaseOrder) filter.purchaseOrder = query.purchaseOrder;
  if (query.supplier) filter.supplier = query.supplier;
  return paginate(MaterialReceipt, filter, query, {
    sort: { receivedAt: -1 },
    populate: [
      { path: 'unit', select: 'code name' },
      { path: 'supplier', select: 'code name' },
      { path: 'purchaseOrder', select: 'number' },
      { path: 'lines.product', select: 'code name uom' },
    ],
  });
}

module.exports = { createReceipt, listReceipts };
