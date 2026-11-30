// Stock screens: inventory list, low-stock, movement history, and manual
// adjustments / opening stock (which go through inventoryService).
//
// The stock list shows one row per (unit, item) - the sum over its
// warehouses, with a `warehouses` breakdown - unless the caller picks a
// warehouse or asks for `byWarehouse`, in which case it lists the raw
// per-warehouse rows.

const mongoose = require('mongoose');
const { Inventory, StockMovement, Product, StockTransfer } = require('../models');
const { sumWarehouses, labelWarehouses, JOB_WORK_QTY, AVAILABLE } = require('./stockAggregation');
const AppError = require('../utils/AppError');
const { pageOptions, paginate } = require('../utils/pagination');
const { runInTransaction } = require('../utils/transaction');
const { escapeRegex } = require('../utils/text');
const { assertUnitAccess, unitScope } = require('../services/accessService');
const inventory = require('./inventoryService');
const audit = require('../services/auditService');

const oid = (v) => new mongoose.Types.ObjectId(String(v));

// Inventory joined with product data. Filtering on product fields happens after
// the $lookup, so the match on `unit` (indexed) comes first to keep it cheap.
async function listInventory(query, user) {
  const { page, limit, skip } = pageOptions(query);
  const match = unitScope(user, query.unit);
  if (query.warehouse) match.warehouse = oid(query.warehouse);
  const perWarehouse = Boolean(query.warehouse || query.byWarehouse);

  const productMatch = {};
  if (query.type) productMatch['product.type'] = query.type;
  if (query.search) {
    const rx = new RegExp(escapeRegex(query.search), 'i');
    productMatch.$or = [{ 'product.name': rx }, { 'product.code': rx }];
  }

  const pipeline = [
    { $match: match },
    ...(perWarehouse
      ? [
        { $lookup: { from: 'warehouses', localField: 'warehouse', foreignField: '_id', as: 'warehouse' } },
        { $unwind: '$warehouse' },
      ]
      : [...sumWarehouses(), ...labelWarehouses()]),
    { $lookup: { from: 'products', localField: 'product', foreignField: '_id', as: 'product' } },
    { $unwind: '$product' },
    { $match: { 'product.active': true, ...productMatch } },
    { $lookup: { from: 'businessUnits', localField: 'unit', foreignField: '_id', as: 'unit' } },
    { $unwind: '$unit' },
    {
      $addFields: {
        blocked: { $ifNull: ['$blocked', 0] },
        safetyStock: { $ifNull: ['$safetyStock', 0] },
        // Free to use = on hand - reserved - blocked. Sellable also keeps the
        // safety stock back; that's the number sales channels get.
        jobWorkQuantity: JOB_WORK_QTY,
        available: AVAILABLE,
        value: { $round: [{ $multiply: ['$quantity', '$avgCost'] }, 2] },
      },
    },
    { $addFields: { sellable: { $max: [0, { $round: [{ $subtract: ['$available', '$safetyStock'] }, 3] }] } } },
    // The reorder level belongs to the item in its unit, so "low" is judged on
    // the unit total even when the rows are split by warehouse - otherwise a
    // small second godown would look low while the main store is full.
    ...(perWarehouse
      ? [
        { $lookup: { from: 'inventory', localField: 'product._id', foreignField: 'product', as: '_all' } },
        {
          $addFields: {
            unitAvailable: {
              $round: [{
                $subtract: [
                  { $subtract: [{ $subtract: [{ $sum: '$_all.quantity' }, { $sum: '$_all.reserved' }] }, { $sum: '$_all.blocked' }] },
                  { $sum: { $map: { input: '$_all', as: 'r', in: { $cond: [{ $eq: ['$$r.atJobWorker', true] }, '$$r.quantity', 0] } } } },
                ],
              }, 3],
            },
          },
        },
        { $project: { _all: 0 } },
      ]
      : [{ $addFields: { unitAvailable: '$available' } }]),
    { $addFields: { lowStock: { $and: [{ $gt: ['$product.reorderLevel', 0] }, { $lte: ['$unitAvailable', '$product.reorderLevel'] }] } } },
  ];
  if (query.lowStock) pipeline.push({ $match: { lowStock: true } });

  pipeline.push(
    { $sort: { 'unit.code': 1, 'product.code': 1, 'warehouse.code': 1 } },
    {
      $facet: {
        data: [
          { $skip: skip },
          { $limit: limit },
          {
            $project: {
              quantity: 1, reserved: 1, blocked: 1, safetyStock: 1, jobWorkQuantity: 1, available: 1, sellable: 1, avgCost: 1, value: 1, lowStock: 1, lastMovementAt: 1,
              warehouses: 1,
              warehouse: { _id: 1, code: 1, name: 1, isDefault: 1 },
              unit: { _id: 1, code: 1, name: 1 },
              product: { _id: 1, code: 1, name: 1, type: 1, uom: 1, category: 1, reorderLevel: 1, reorderQuantity: 1, catalogKey: 1 },
            },
          },
        ],
        meta: [{ $group: { _id: null, total: { $sum: 1 }, value: { $sum: '$value' } } }],
      },
    },
  );

  const [result] = await Inventory.aggregate(pipeline);
  await addInTransit(result.data, perWarehouse);
  const total = result.meta[0]?.total || 0;
  return {
    data: result.data,
    totals: { value: Math.round((result.meta[0]?.value || 0) * 100) / 100 },
    pagination: { page, limit, total, pages: Math.ceil(total / limit) || 1 },
  };
}

// Goods dispatched by another unit and not yet received here. Shown on the
// receiving item (unit view only - they aren't in any warehouse yet).
async function addInTransit(rows, perWarehouse) {
  if (!rows.length) return;
  if (perWarehouse) {
    for (const r of rows) r.inTransit = 0;
    return;
  }
  const ids = rows.map((r) => r.product._id);
  const moving = await StockTransfer.aggregate([
    { $match: { status: 'in_transit', 'lines.toProduct': { $in: ids } } },
    { $unwind: '$lines' },
    { $match: { 'lines.toProduct': { $in: ids } } },
    { $group: { _id: '$lines.toProduct', quantity: { $sum: '$lines.quantity' } } },
  ]);
  const byProduct = new Map(moving.map((m) => [String(m._id), Math.round(m.quantity * 1000) / 1000]));
  for (const r of rows) r.inTransit = byProduct.get(String(r.product._id)) || 0;
}

async function lowStock(query, user) {
  const rows = await listInventory({ ...query, lowStock: true, limit: 100 }, user);
  return rows.data.map((row) => ({
    ...row,
    suggestedOrderQuantity: Math.max(row.product.reorderQuantity || 0, row.product.reorderLevel * 2 - row.available),
  }));
}

async function listMovements(query, user) {
  const filter = unitScope(user, query.unit);
  if (query.product) filter.product = oid(query.product);
  if (query.warehouse) filter.warehouse = oid(query.warehouse);
  if (query.type) filter.type = query.type;
  if (query.from || query.to) {
    filter.occurredAt = {};
    if (query.from) filter.occurredAt.$gte = new Date(query.from);
    if (query.to) filter.occurredAt.$lte = new Date(query.to);
  }
  return paginate(StockMovement, filter, query, {
    sort: { occurredAt: -1, _id: -1 },
    populate: [
      { path: 'product', select: 'code name uom' },
      { path: 'unit', select: 'code' },
      { path: 'warehouse', select: 'code name' },
      { path: 'user', select: 'name' },
    ],
  });
}

// Manual correction or opening balance. Positive quantity adds, negative removes.
async function adjustStock(data, user) {
  assertUnitAccess(user, data.unit);
  const product = await Product.findById(data.product).lean();
  if (!product) throw AppError.notFound('Product');

  return runInTransaction(async (session) => {
    const reference = { kind: 'Adjustment', number: data.opening ? 'OPENING' : 'ADJUSTMENT' };
    // No warehouse picked = the unit's default warehouse (old behaviour).
    const common = { unitId: data.unit, warehouseId: data.warehouse, productId: data.product, reference, note: data.reason, user, session };

    const row = data.quantity > 0
      ? await inventory.receiveStock({ ...common, quantity: data.quantity, unitCost: data.unitCost, type: data.opening ? 'OPENING' : 'ADJUSTMENT_IN' })
      : await inventory.issueStock({ ...common, quantity: Math.abs(data.quantity), type: 'ADJUSTMENT_OUT', fromBlocked: Boolean(data.fromBlocked) });

    await audit.record({
      user, action: 'inventory.adjust', entity: 'Inventory', entityId: row._id, unit: data.unit,
      summary: `${product.code} adjusted by ${data.quantity}: ${data.reason}`, session,
    });
    return row;
  });
}

// Moves stock from one warehouse to another inside the same unit.
async function moveStock(data, user) {
  assertUnitAccess(user, data.unit);
  const product = await Product.findById(data.product).lean();
  if (!product) throw AppError.notFound('Product');

  return runInTransaction(async (session) => {
    // The id ties the two ledger lines of one move together (Tally posts them
    // as one voucher).
    const reference = { kind: 'WarehouseMove', id: new mongoose.Types.ObjectId(), number: 'WH-MOVE' };
    const result = await inventory.moveBetweenWarehouses({
      unitId: data.unit, productId: data.product, fromWarehouseId: data.fromWarehouse, toWarehouseId: data.toWarehouse,
      quantity: data.quantity, reference, note: data.note, user, session,
    });
    await audit.record({
      user, action: 'inventory.move', entity: 'Inventory', entityId: result.to._id, unit: data.unit,
      summary: `${product.code}: moved ${data.quantity} between warehouses`, metadata: { from: data.fromWarehouse, to: data.toWarehouse }, session,
    });
    return result;
  });
}

// Put stock on hold or release it (damaged, QC, disputed).
async function holdStock(data, user, { release = false } = {}) {
  assertUnitAccess(user, data.unit);
  const product = await Product.findById(data.product).lean();
  if (!product) throw AppError.notFound('Product');
  return runInTransaction(async (session) => {
    const row = await inventory.blockStock({
      unitId: data.unit, warehouseId: data.warehouse, productId: data.product, quantity: data.quantity,
      reference: { kind: 'Hold', number: release ? 'UNBLOCK' : 'BLOCK' }, note: data.reason, user, session, unblock: release,
    });
    await audit.record({
      user, action: release ? 'inventory.unblock' : 'inventory.block', entity: 'Inventory', entityId: row._id, unit: data.unit,
      summary: `${product.code}: ${release ? 'released' : 'blocked'} ${data.quantity} - ${data.reason}`, session,
    });
    return row;
  });
}

async function setSafety(data, user) {
  assertUnitAccess(user, data.unit);
  return runInTransaction(async (session) => {
    const row = await inventory.setSafetyStock({ unitId: data.unit, warehouseId: data.warehouse, productId: data.product, safetyStock: data.safetyStock, session });
    await audit.record({ user, action: 'inventory.safety', entity: 'Inventory', entityId: row._id, unit: data.unit, summary: `Safety stock set to ${data.safetyStock}`, session });
    return row;
  });
}

module.exports = { listInventory, lowStock, listMovements, adjustStock, moveStock, holdStock, setSafety };
