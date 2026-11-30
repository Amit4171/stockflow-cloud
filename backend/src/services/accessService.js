// Unit-level access: which business units a user may see or change.
// Admins see every unit; everyone else only the units on their profile plus
// every unit of the brands on their profile (Stage 9).

const mongoose = require('mongoose');
const AppError = require('../utils/AppError');
const { runAsSystem } = require('../security/tenantContext');

const idOf = (value) => String(value?._id ?? value);

function canAccessUnit(user, unitId) {
  if (!user) return false;
  if (user.role === 'admin') return true;
  return (user.units || []).some((u) => idOf(u) === idOf(unitId));
}

function assertUnitAccess(user, unitId) {
  if (!canAccessUnit(user, unitId)) {
    throw AppError.forbidden('You do not have access to this business unit');
  }
}

// Builds the Mongo filter that limits a query to the units the user may see.
// If a specific unit is requested we check it rather than silently returning
// an empty list, so a bad unit id shows up as a 403 instead of "no data".
function unitScope(user, requestedUnit, field = 'unit') {
  if (requestedUnit) {
    assertUnitAccess(user, requestedUnit);
    return { [field]: new mongoose.Types.ObjectId(idOf(requestedUnit)) };
  }
  if (user.role === 'admin') return {};
  return { [field]: { $in: (user.units || []).map((u) => new mongoose.Types.ObjectId(idOf(u))) } };
}

// Transfers are visible from either side.
function transferScope(user, requestedUnit) {
  if (requestedUnit) {
    assertUnitAccess(user, requestedUnit);
    const id = new mongoose.Types.ObjectId(idOf(requestedUnit));
    return { $or: [{ fromUnit: id }, { toUnit: id }] };
  }
  if (user.role === 'admin') return {};
  const ids = (user.units || []).map((u) => new mongoose.Types.ObjectId(idOf(u)));
  return { $or: [{ fromUnit: { $in: ids } }, { toUnit: { $in: ids } }] };
}

// Called once per request by authenticate (before the company context is
// set, hence runAsSystem with an explicit tenant filter). Returns a copy of
// the user whose `units` also holds the units of their active brands, and
// keeps the stored list as `directUnits`. Brand access is resolved fresh on
// every request, so a unit added to a brand is visible at once.
async function withBrandUnits(user) {
  if (user.role === 'admin' || !user.brands?.length) return { ...user, directUnits: user.units || [] };
  const { Brand, BusinessUnit } = require('../models');
  const units = await runAsSystem(async () => {
    const brands = await Brand.find({ tenant: user.tenant, _id: { $in: user.brands }, active: true }).select('_id').lean();
    if (!brands.length) return [];
    return BusinessUnit.find({ tenant: user.tenant, brand: { $in: brands.map((b) => b._id) } }).select('_id').lean();
  });
  const merged = new Map((user.units || []).map((u) => [idOf(u), u]));
  for (const u of units) if (!merged.has(idOf(u))) merged.set(idOf(u), u._id);
  return { ...user, directUnits: user.units || [], units: [...merged.values()] };
}

// Report filter for an optional brand on top of the unit rules: the units of
// that brand the user may see. An unknown brand, or one with no unit the user
// can see, gives a 403 / an empty scope rather than every unit.
async function brandScope(user, query, field = 'unit') {
  if (!query.brand) return unitScope(user, query.unit, field);
  const { BusinessUnit } = require('../models');
  const units = await BusinessUnit.find({ brand: query.brand }).select('_id').lean();
  let ids = units.map((u) => idOf(u));
  if (query.unit) {
    assertUnitAccess(user, query.unit);
    ids = ids.filter((id) => id === idOf(query.unit));
  }
  ids = ids.filter((id) => canAccessUnit(user, id));
  return { [field]: { $in: ids.map((id) => new mongoose.Types.ObjectId(id)) } };
}

module.exports = { canAccessUnit, assertUnitAccess, unitScope, transferScope, withBrandUnits, brandScope, idOf };
