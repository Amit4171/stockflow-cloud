// The inventory engine - the ONLY code allowed to change stock balances.
// Every receive/issue/reserve is one atomic update plus one ledger row, run
// inside the caller's transaction. Writing to the Inventory collection from
// anywhere else would break the ledger and the "no negative stock" rule.
//
// Balances are per (warehouse, item). Every function takes an optional
// `warehouseId`; without one it uses the unit's default warehouse. That rule
// is what keeps documents created before warehouses (and simple screens that
// never ask) working unchanged.

const mongoose = require('mongoose');
const { Inventory, Product, StockMovement, Warehouse } = require('../models');
const AppError = require('../utils/AppError');
const clock = require('../utils/clock');
const { EPSILON, roundQty, roundMoney } = require('../utils/numbers');

// Every balance change is a single conditional, atomic update on the inventory
// row (the "available >= requested" check lives in the update filter, not in
// application code), plus an append to the stock movement ledger. Callers pass
// a session so the change commits or rolls back together with the business
// document that caused it.

const toId = (value) => new mongoose.Types.ObjectId(String(value?._id ?? value));

async function loadUnitProduct(productId, unitId, session) {
  const product = await Product.findById(productId).session(session);
  if (!product) throw AppError.notFound('Product');
  if (!product.unit.equals(toId(unitId))) {
    throw AppError.badRequest(
      `Item ${product.code} belongs to a different business unit`,
      'UNIT_MISMATCH',
    );
  }
  return product;
}

// The unit's default warehouse, created on first use. Units made before
// Stage 2 get theirs from migration 0002 and new units from createUnit; this
// covers anything else (tests, units restored from an old backup).
//
// An upsert rather than create-and-catch: inside a transaction a duplicate-key
// error aborts the whole transaction, whereas two concurrent upserts just
// produce a write conflict, which runInTransaction retries.
async function defaultWarehouse(unitId, session) {
  const unit = toId(unitId);
  return Warehouse.findOneAndUpdate(
    { unit, isDefault: true },
    { $setOnInsert: { code: 'MAIN', name: 'Main warehouse', kind: 'store', active: true } },
    { upsert: true, new: true, session, runValidators: true, setDefaultsOnInsert: true },
  );
}

// Picks the warehouse for a movement and checks it belongs to the unit.
// `forIncoming`: inactive warehouses can still send stock out (to empty them)
// but can't take new stock in.
// A job worker's warehouse (Stage 9) only takes JOB_WORK_* movements: the
// material there is accounted for on its job work order, so a sale, transfer,
// adjustment, hold or reservation must not touch it.
async function resolveWarehouse(unitId, warehouseId, session, { forIncoming = false, type } = {}) {
  if (!warehouseId) return defaultWarehouse(unitId, session);
  const warehouse = await Warehouse.findById(warehouseId).session(session);
  if (!warehouse) throw AppError.notFound('Warehouse');
  if (!warehouse.unit.equals(toId(unitId))) {
    throw AppError.badRequest(`Warehouse ${warehouse.code} belongs to a different business unit`, 'WAREHOUSE_MISMATCH');
  }
  if (forIncoming && !warehouse.active) {
    throw AppError.badRequest(`Warehouse ${warehouse.code} is inactive and can't receive stock`, 'WAREHOUSE_INACTIVE');
  }
  if (warehouse.kind === 'job_worker' && !String(type || '').startsWith('JOB_WORK_')) {
    throw AppError.badRequest(`${warehouse.code} is material held at a job worker. Move it with its job work order (issue, receive or return).`, 'JOB_WORKER_WAREHOUSE');
  }
  return warehouse;
}

// "Free" stock = on hand minus reserved minus blocked (damaged, QC hold).
// Sellable = free minus the safety stock kept back from sales channels.
// Missing fields on older rows count as 0.
const BLOCKED = { $ifNull: ['$blocked', 0] };
const SAFETY = { $ifNull: ['$safetyStock', 0] };
const FREE = { $subtract: [{ $subtract: ['$quantity', '$reserved'] }, BLOCKED] };
const SELLABLE = { $subtract: [FREE, SAFETY] };
const hasAtLeast = (expr, qty) => ({ $gte: [{ $add: [expr, EPSILON] }, qty] });

function assertPositive(quantity) {
  if (!(Number(quantity) > 0)) {
    throw AppError.badRequest('Quantity must be greater than zero', 'INVALID_QUANTITY');
  }
}

async function insufficientStock(product, warehouse, requested, session, { sellable = false } = {}) {
  const row = await Inventory.findOne({ warehouse: warehouse._id, product: product._id }).session(session).lean();
  const free = row ? row.quantity - row.reserved - (row.blocked || 0) - (sellable ? row.safetyStock || 0 : 0) : 0;
  const available = Math.max(0, roundQty(free));
  return AppError.conflict(
    `Insufficient stock for ${product.code} in ${warehouse.code}: ${available} available, ${roundQty(requested)} requested`,
    'INSUFFICIENT_STOCK',
    { product: product.code, warehouse: warehouse.code, available, requested: roundQty(requested) },
  );
}

async function writeMovement({ unit, warehouse, product, type, quantity, balanceAfter, unitCost, reference, note, user, session, blockedChange }) {
  const movement = new StockMovement({
    blockedChange,
    unit,
    warehouse,
    product,
    type,
    quantity: roundQty(quantity),
    balanceAfter: roundQty(balanceAfter),
    unitCost: roundMoney(unitCost),
    value: roundMoney(quantity * unitCost),
    reference,
    note,
    user: user?._id ?? user,
    occurredAt: clock.now(),
  });
  await movement.save({ session });
  return movement;
}

// Stock in. Recalculates the moving average cost in the same atomic update.
async function receiveStock({ unitId, warehouseId, productId, quantity, unitCost, type, reference, note, user, session }) {
  assertPositive(quantity);
  const unit = toId(unitId);
  const product = await loadUnitProduct(productId, unit, session);
  const warehouse = await resolveWarehouse(unit, warehouseId, session, { forIncoming: true, type });
  const qty = roundQty(quantity);
  const cost = Math.max(0, Number(unitCost ?? product.costPrice ?? 0));

  const row = await Inventory.findOneAndUpdate(
    { warehouse: warehouse._id, product: product._id },
    [
      {
        $set: {
          unit,
          reserved: { $ifNull: ['$reserved', 0] },
          blocked: BLOCKED,
          safetyStock: SAFETY,
          avgCost: {
            $let: {
              vars: { q: { $ifNull: ['$quantity', 0] }, c: { $ifNull: ['$avgCost', 0] } },
              in: {
                $cond: [
                  { $lte: ['$$q', 0] },
                  cost,
                  {
                    $round: [
                      { $divide: [{ $add: [{ $multiply: ['$$q', '$$c'] }, qty * cost] }, { $add: ['$$q', qty] }] },
                      4,
                    ],
                  },
                ],
              },
            },
          },
          quantity: { $round: [{ $add: [{ $ifNull: ['$quantity', 0] }, qty] }, 3] },
          lastMovementAt: clock.now(),
          // Stage 9: lets unit totals leave material at job workers out of
          // "available" without looking the warehouse up for every row.
          ...(warehouse.kind === 'job_worker' ? { atJobWorker: true } : {}),
        },
      },
    ],
    { new: true, upsert: true, session },
  );

  await writeMovement({
    unit, warehouse: warehouse._id, product: product._id, type, quantity: qty, balanceAfter: row.quantity,
    unitCost: cost, reference, note, user, session,
  });

  return row;
}

// Stock out against *free* stock (on hand minus reserved minus blocked).
// `fromBlocked` takes it from blocked stock instead - writing off damaged goods.
async function issueStock({ unitId, warehouseId, productId, quantity, type, reference, note, user, session, fromBlocked = false }) {
  assertPositive(quantity);
  const unit = toId(unitId);
  const product = await loadUnitProduct(productId, unit, session);
  const warehouse = await resolveWarehouse(unit, warehouseId, session, { type });
  const qty = roundQty(quantity);

  const row = await Inventory.findOneAndUpdate(
    {
      warehouse: warehouse._id,
      product: product._id,
      $expr: fromBlocked ? hasAtLeast(BLOCKED, qty) : hasAtLeast(FREE, qty),
    },
    [{
      $set: {
        quantity: { $round: [{ $subtract: ['$quantity', qty] }, 3] },
        ...(fromBlocked ? { blocked: { $max: [0, { $round: [{ $subtract: [BLOCKED, qty] }, 3] }] } } : {}),
        lastMovementAt: clock.now(),
      },
    }],
    { new: true, session },
  );

  if (!row && fromBlocked) throw AppError.conflict(`Not that much blocked stock of ${product.code} in ${warehouse.code}`, 'INSUFFICIENT_BLOCKED');
  if (!row) throw await insufficientStock(product, warehouse, qty, session);

  await writeMovement({
    unit, warehouse: warehouse._id, product: product._id, type, quantity: -qty, balanceAfter: row.quantity,
    unitCost: row.avgCost, reference, note, user, session,
  });

  return row;
}

// `respectSafety`: sales and channel orders may not dip into safety stock;
// production may (it's the company's own use, not a promise to a customer).
async function reserveStock({ unitId, warehouseId, productId, quantity, session, respectSafety = false }) {
  assertPositive(quantity);
  const unit = toId(unitId);
  const product = await loadUnitProduct(productId, unit, session);
  const warehouse = await resolveWarehouse(unit, warehouseId, session);
  const qty = roundQty(quantity);

  const row = await Inventory.findOneAndUpdate(
    {
      warehouse: warehouse._id,
      product: product._id,
      $expr: hasAtLeast(respectSafety ? SELLABLE : FREE, qty),
    },
    [{ $set: { reserved: { $round: [{ $add: ['$reserved', qty] }, 3] } } }],
    { new: true, session },
  );

  if (!row) throw await insufficientStock(product, warehouse, qty, session, { sellable: respectSafety });
  return row;
}

async function releaseReservation({ unitId, warehouseId, productId, quantity, session }) {
  if (!(quantity > 0)) return null;
  const unit = toId(unitId);
  const warehouse = await resolveWarehouse(unit, warehouseId, session);
  const qty = roundQty(quantity);

  const row = await Inventory.findOneAndUpdate(
    { warehouse: warehouse._id, product: toId(productId), $expr: { $gte: [{ $add: ['$reserved', EPSILON] }, qty] } },
    [{ $set: { reserved: { $max: [0, { $round: [{ $subtract: ['$reserved', qty] }, 3] }] } } }],
    { new: true, session },
  );

  if (!row) {
    throw AppError.conflict('Reservation is out of sync with inventory', 'RESERVATION_MISMATCH');
  }
  return row;
}

// Used when production completes: drop the reservation and take the actually
// consumed quantity, which may differ from what was reserved (scrap, savings).
async function consumeReserved({ unitId, warehouseId, productId, reservedQuantity = 0, quantity, type, reference, note, user, session }) {
  const unit = toId(unitId);
  const product = await loadUnitProduct(productId, unit, session);
  const warehouse = await resolveWarehouse(unit, warehouseId, session);
  const reserved = roundQty(reservedQuantity);
  const qty = roundQty(quantity);

  if (qty === 0) {
    const row = reserved > 0 ? await releaseReservation({ unitId: unit, warehouseId: warehouse._id, productId, quantity: reserved, session }) : null;
    return { row, unitCost: row?.avgCost ?? 0 };
  }

  const row = await Inventory.findOneAndUpdate(
    {
      warehouse: warehouse._id,
      product: product._id,
      $expr: {
        $and: [
          { $gte: [{ $add: ['$reserved', EPSILON] }, reserved] },
          {
            $gte: [
              { $add: [{ $subtract: [{ $subtract: ['$quantity', { $subtract: ['$reserved', reserved] }] }, BLOCKED] }, EPSILON] },
              qty,
            ],
          },
        ],
      },
    },
    [
      {
        $set: {
          quantity: { $round: [{ $subtract: ['$quantity', qty] }, 3] },
          reserved: { $max: [0, { $round: [{ $subtract: ['$reserved', reserved] }, 3] }] },
          lastMovementAt: clock.now(),
        },
      },
    ],
    { new: true, session },
  );

  if (!row) throw await insufficientStock(product, warehouse, qty, session);

  await writeMovement({
    unit, warehouse: warehouse._id, product: product._id, type, quantity: -qty, balanceAfter: row.quantity,
    unitCost: row.avgCost, reference, note, user, session,
  });

  return { row, unitCost: row.avgCost };
}

async function ensureInventoryRow(unitId, productId, session, warehouseId) {
  const warehouse = await resolveWarehouse(unitId, warehouseId, session);
  return Inventory.findOneAndUpdate(
    { warehouse: warehouse._id, product: toId(productId) },
    { $setOnInsert: { unit: toId(unitId), quantity: 0, reserved: 0, blocked: 0, safetyStock: 0, avgCost: 0 } },
    { upsert: true, new: true, session },
  );
}

// Moves stock between two warehouses of the same unit. Instant (no "in
// transit" step - it's the same business) and at the source's average cost,
// so the unit's total quantity and value don't change.
async function moveBetweenWarehouses({ unitId, productId, fromWarehouseId, toWarehouseId, quantity, reference, note, user, session }) {
  if (String(fromWarehouseId) === String(toWarehouseId)) {
    throw AppError.badRequest('Pick two different warehouses', 'SAME_WAREHOUSE');
  }
  const out = await issueStock({ unitId, warehouseId: fromWarehouseId, productId, quantity, type: 'WAREHOUSE_OUT', reference, note, user, session });
  const into = await receiveStock({ unitId, warehouseId: toWarehouseId, productId, quantity, unitCost: out.avgCost, type: 'WAREHOUSE_IN', reference, note, user, session });
  return { from: out, to: into };
}

// Puts free stock on hold (damaged, QC, disputed) or releases it. On-hand
// quantity doesn't change, so the ledger line has quantity 0 and records the
// change in `blockedChange`.
async function blockStock({ unitId, warehouseId, productId, quantity, reference, note, user, session, unblock = false }) {
  assertPositive(quantity);
  const unit = toId(unitId);
  const product = await loadUnitProduct(productId, unit, session);
  const warehouse = await resolveWarehouse(unit, warehouseId, session);
  const qty = roundQty(quantity);
  const row = await Inventory.findOneAndUpdate(
    { warehouse: warehouse._id, product: product._id, $expr: unblock ? hasAtLeast(BLOCKED, qty) : hasAtLeast(FREE, qty) },
    [{ $set: { blocked: { $max: [0, { $round: [{ $add: [BLOCKED, unblock ? -qty : qty] }, 3] }] }, lastMovementAt: clock.now() } }],
    { new: true, session },
  );
  if (!row && unblock) throw AppError.conflict(`Only ${product.code} stock that is blocked can be released`, 'INSUFFICIENT_BLOCKED');
  if (!row) throw await insufficientStock(product, warehouse, qty, session);
  await writeMovement({
    unit, warehouse: warehouse._id, product: product._id, type: unblock ? 'STOCK_UNBLOCK' : 'STOCK_BLOCK', quantity: 0,
    balanceAfter: row.quantity, unitCost: row.avgCost, reference, note, user, session, blockedChange: unblock ? -qty : qty,
  });
  return row;
}

// Safety stock is a number on the row, not a hold: it only lowers what sales
// channels see and what sales orders may reserve.
async function setSafetyStock({ unitId, warehouseId, productId, safetyStock, session }) {
  const unit = toId(unitId);
  const product = await loadUnitProduct(productId, unit, session);
  const warehouse = await resolveWarehouse(unit, warehouseId, session);
  await ensureInventoryRow(unit, product._id, session, warehouse._id);
  return Inventory.findOneAndUpdate(
    { warehouse: warehouse._id, product: product._id },
    { $set: { safetyStock: roundQty(Math.max(0, Number(safetyStock) || 0)) } },
    { new: true, session },
  );
}

module.exports = {
  blockStock,
  setSafetyStock,
  loadUnitProduct,
  defaultWarehouse,
  resolveWarehouse,
  moveBetweenWarehouses,
  receiveStock,
  issueStock,
  reserveStock,
  releaseReservation,
  consumeReserved,
  ensureInventoryRow,
};
