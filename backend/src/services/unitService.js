// Business units: create (within plan limits), list, update, deactivate.

const { BusinessUnit, User } = require('../models');
const AppError = require('../utils/AppError');
const audit = require('./auditService');
const { defaultWarehouse } = require('../inventory/inventoryService');
const { assertWithinLimit } = require('../billing/entitlementService');
const { assertBrand } = require('./brandService');

async function listUnits(user, { includeInactive, directory } = {}) {
  // The directory is the list of possible transfer destinations: every active
  // unit, but only its code and name. It grants no access to the unit's data.
  if (directory) {
    return BusinessUnit.find({ active: true }).select('code name type').sort({ code: 1 }).lean();
  }
  const filter = includeInactive ? {} : { active: true };
  if (user.role !== 'admin') filter._id = { $in: user.units };
  return BusinessUnit.find(filter).populate('brand', 'code name').sort({ code: 1 }).lean();
}

async function getUnit(id, user) {
  const unit = await BusinessUnit.findById(id).lean();
  if (!unit) throw AppError.notFound('Business unit');
  if (user.role !== 'admin' && !user.units.some((u) => String(u) === String(unit._id))) {
    throw AppError.forbidden('You do not have access to this business unit');
  }
  return unit;
}

async function createUnit(data, actor) {
  if (data.active !== false) await assertWithinLimit('units');
  const unit = await BusinessUnit.create({ ...data, brand: (await assertBrand(data.brand)) || undefined });
  // Every unit starts with one warehouse, "MAIN", which takes all stock until
  // more warehouses are added.
  await defaultWarehouse(unit._id);
  await audit.record({ user: actor, action: 'unit.create', entity: 'BusinessUnit', entityId: unit._id, unit: unit._id, summary: `Created unit ${unit.code}` });
  return unit;
}

async function updateUnit(id, data, actor) {
  // The unit code is baked into every item code and document number, so it
  // cannot change after creation.
  const { code, ...changes } = data;
  if (code) throw AppError.badRequest('Unit code cannot be changed once created', 'IMMUTABLE_FIELD');
  // Switching a unit back on counts against the plan just like creating one.
  if (changes.active === true && (await BusinessUnit.exists({ _id: id, active: false }))) await assertWithinLimit('units');
  // null / '' takes the unit out of its brand.
  if (changes.brand !== undefined) {
    const brand = await assertBrand(changes.brand);
    if (brand) changes.brand = brand;
    else { delete changes.brand; changes.$unset = { brand: 1 }; }
  }

  const unit = await BusinessUnit.findByIdAndUpdate(id, changes, { new: true, runValidators: true });
  if (!unit) throw AppError.notFound('Business unit');
  await audit.record({ user: actor, action: 'unit.update', entity: 'BusinessUnit', entityId: unit._id, unit: unit._id, summary: `Updated unit ${unit.code}`, metadata: changes });
  return unit;
}

async function unitMembers(id) {
  return User.find({ units: id }).select('name email role active').lean();
}

module.exports = { listUnits, getUnit, createUnit, updateUnit, unitMembers };
