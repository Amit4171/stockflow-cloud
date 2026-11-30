// Warehouses inside a business unit: list (with how much stock each holds),
// create, rename, switch default, deactivate.
//
// Rules:
//   - every unit always has exactly one default warehouse
//   - a warehouse can only be switched off when it holds no stock and isn't
//     the default - move the stock out first. Nothing is ever deleted.
//   - the code can't change after creation; outside systems (Tally godowns,
//     marketplace locations) will be mapped by it in later stages
//   - job worker warehouses (kind 'job_worker', Stage 9) are created by job
//     work orders, left out of lists unless asked for (so they never show up
//     in a sales or transfer picker) and can't be edited here

const { Warehouse, BusinessUnit, Inventory } = require('../models');
const AppError = require('../utils/AppError');
const { runInTransaction } = require('../utils/transaction');
const { assertUnitAccess, unitScope } = require('./accessService');
const { defaultWarehouse } = require('../inventory/inventoryService');
const audit = require('./auditService');
const { assertWithinLimit } = require('../billing/entitlementService');

const EPSILON = 1e-9;

async function stockByWarehouse(ids) {
  if (!ids.length) return new Map();
  const rows = await Inventory.aggregate([
    { $match: { warehouse: { $in: ids } } },
    {
      $group: {
        _id: '$warehouse',
        items: { $sum: { $cond: [{ $gt: ['$quantity', 0] }, 1, 0] } },
        quantity: { $sum: '$quantity' },
        reserved: { $sum: '$reserved' },
        value: { $sum: { $multiply: ['$quantity', '$avgCost'] } },
      },
    },
  ]);
  return new Map(rows.map((r) => [String(r._id), {
    items: r.items,
    quantity: Math.round(r.quantity * 1000) / 1000,
    reserved: Math.round(r.reserved * 1000) / 1000,
    value: Math.round(r.value * 100) / 100,
  }]));
}

const EMPTY = { items: 0, quantity: 0, reserved: 0, value: 0 };

async function listWarehouses(query, user) {
  const scope = unitScope(user, query.unit);
  // Make sure every unit in view has its default warehouse, so a brand-new
  // unit never shows an empty list.
  const units = await BusinessUnit.find({ ...(scope.unit ? { _id: scope.unit } : {}), active: true }).select('_id').lean();
  for (const u of units) await defaultWarehouse(u._id);

  const filter = { ...scope };
  if (!query.includeInactive) filter.active = true;
  if (!query.includeJobWorkers) filter.kind = { $ne: 'job_worker' };
  const list = await Warehouse.find(filter).populate('unit', 'code name').populate('jobWorker', 'code name').sort({ isDefault: -1, code: 1 }).lean();
  const stock = await stockByWarehouse(list.map((w) => w._id));
  return list
    .map((w) => ({ ...w, stock: stock.get(String(w._id)) || EMPTY }))
    .sort((a, b) => (a.unit?.code || '').localeCompare(b.unit?.code || '') || (b.isDefault - a.isDefault) || a.code.localeCompare(b.code));
}

async function loadWarehouse(id, user, session) {
  const warehouse = await Warehouse.findById(id).session(session || null);
  if (!warehouse) throw AppError.notFound('Warehouse');
  assertUnitAccess(user, warehouse.unit);
  return warehouse;
}

async function getWarehouse(id, user) {
  const warehouse = await loadWarehouse(id, user);
  await warehouse.populate('unit', 'code name');
  const stock = await stockByWarehouse([warehouse._id]);
  return { ...warehouse.toObject(), stock: stock.get(String(warehouse._id)) || EMPTY };
}

async function createWarehouse(data, user) {
  assertUnitAccess(user, data.unit);
  const unit = await BusinessUnit.findById(data.unit).lean();
  if (!unit || !unit.active) throw AppError.badRequest('Business unit not found or inactive');
  // Creates MAIN first if this unit somehow has none, so a new warehouse
  // never becomes the default by accident.
  await defaultWarehouse(unit._id);

  if (await Warehouse.exists({ unit: unit._id, code: data.code.toUpperCase() })) {
    throw AppError.conflict(`${unit.code} already has a warehouse with code ${data.code.toUpperCase()}`, 'DUPLICATE_CODE');
  }

  // Stage 10: the plan (or contract) caps active warehouses.
  await assertWithinLimit('warehouses');

  const { isDefault, ...fields } = data;
  const warehouse = await Warehouse.create({ ...fields, unit: unit._id, isDefault: false, active: true });
  await audit.record({ user, action: 'warehouse.create', entity: 'Warehouse', entityId: warehouse._id, unit: unit._id, summary: `Created warehouse ${unit.code}/${warehouse.code}` });
  if (isDefault) return makeDefault(warehouse._id, user);
  return warehouse;
}

async function makeDefault(id, user) {
  return runInTransaction(async (session) => {
    const warehouse = await loadWarehouse(id, user, session);
    if (warehouse.isDefault) return warehouse;
    if (warehouse.kind === 'job_worker') throw AppError.badRequest('A job worker\'s warehouse cannot be the default', 'JOB_WORKER_WAREHOUSE');
    if (!warehouse.active) throw AppError.badRequest('An inactive warehouse cannot be the default', 'WAREHOUSE_INACTIVE');
    // Unset first: the database allows only one default per unit.
    await Warehouse.updateMany({ unit: warehouse.unit, isDefault: true }, { $set: { isDefault: false } }, { session });
    warehouse.isDefault = true;
    await warehouse.save({ session });
    await audit.record({ user, action: 'warehouse.default', entity: 'Warehouse', entityId: warehouse._id, unit: warehouse.unit, summary: `${warehouse.code} is now the default warehouse`, session });
    return warehouse;
  });
}

const EDITABLE = ['name', 'kind', 'address', 'active'];

async function updateWarehouse(id, data, user) {
  if (data.code || data.unit) throw AppError.badRequest('Warehouse code and unit cannot be changed after creation', 'IMMUTABLE_FIELD');
  const warehouse = await loadWarehouse(id, user);
  if (warehouse.kind === 'job_worker') {
    throw AppError.badRequest(`${warehouse.code} holds material at a job worker and is managed by job work orders`, 'JOB_WORKER_WAREHOUSE');
  }

  if (data.active === false && warehouse.active) {
    if (warehouse.isDefault) throw AppError.badRequest('Make another warehouse the default before switching this one off', 'DEFAULT_WAREHOUSE');
    const holding = await Inventory.exists({
      warehouse: warehouse._id,
      $or: [{ quantity: { $gt: EPSILON } }, { reserved: { $gt: EPSILON } }],
    });
    if (holding) throw AppError.badRequest(`${warehouse.code} still holds stock. Move it to another warehouse first.`, 'WAREHOUSE_NOT_EMPTY');
  }

  if (data.active === true && !warehouse.active) await assertWithinLimit('warehouses');

  for (const field of EDITABLE) if (data[field] !== undefined) warehouse[field] = data[field];
  await warehouse.save();
  await audit.record({ user, action: 'warehouse.update', entity: 'Warehouse', entityId: warehouse._id, unit: warehouse.unit, summary: `Updated warehouse ${warehouse.code}`, metadata: data });

  if (data.isDefault === true) return makeDefault(warehouse._id, user);
  return warehouse;
}

module.exports = { listWarehouses, getWarehouse, createWarehouse, updateWarehouse, makeDefault };
