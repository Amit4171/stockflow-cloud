// Company users: create (within plan limits), list, change role/units,
// deactivate.

const { User, BusinessUnit } = require('../models');
const AppError = require('../utils/AppError');
const { paginate } = require('../utils/pagination');
const { escapeRegex } = require('../utils/text');
const audit = require('./auditService');
const { hashPassword } = require('./authService');
const { assertWithinLimit } = require('../billing/entitlementService');
const { runAsSystem } = require('../security/tenantContext');
const { assertBrands } = require('./brandService');

const POPULATE = [{ path: 'units', select: 'code name' }, { path: 'brands', select: 'code name' }];

async function listUsers(query) {
  const filter = {};
  if (query.search) {
    const rx = new RegExp(escapeRegex(query.search), 'i');
    filter.$or = [{ name: rx }, { email: rx }];
  }
  if (query.role) filter.role = query.role;
  return paginate(User, filter, query, { sort: { name: 1 }, populate: POPULATE });
}

async function createUser(data, actor) {
  // Emails log people in, so they are unique across every company, not just this one.
  if (await runAsSystem(() => User.exists({ email: data.email.toLowerCase() }))) {
    throw AppError.conflict('An account with this email already exists', 'EMAIL_TAKEN');
  }
  await assertUnitsExist(data.units);
  const brands = await assertBrands(data.brands);
  await assertWithinLimit('users');
  const user = await User.create({
    name: data.name,
    email: data.email,
    role: data.role,
    units: data.units || [],
    brands,
    passwordHash: await hashPassword(data.password),
    // The admin chose this password, so the new colleague picks their own on first sign-in.
    mustChangePassword: true,
  });
  await audit.record({ user: actor, action: 'user.create', entity: 'User', entityId: user._id, summary: `Created ${user.email} as ${user.role}` });
  return user;
}

async function updateUser(id, data, actor) {
  const user = await User.findById(id);
  if (!user) throw AppError.notFound('User');

  if (String(user._id) === String(actor._id) && (data.role && data.role !== 'admin' || data.active === false)) {
    throw AppError.badRequest('You cannot demote or deactivate your own account', 'SELF_LOCKOUT');
  }
  if (data.units) await assertUnitsExist(data.units);
  if (data.brands) data.brands = await assertBrands(data.brands);
  if (data.active === true && !user.active) await assertWithinLimit('users');

  for (const field of ['name', 'role', 'units', 'brands', 'active']) {
    if (data[field] !== undefined) user[field] = data[field];
  }
  if (data.password) {
    // An admin reset: old sessions end and the user must pick their own password.
    user.passwordHash = await hashPassword(data.password);
    user.passwordChangedAt = new Date(); // real time: it doubles as the token version
    user.mustChangePassword = String(user._id) !== String(actor._id);
  }
  await user.save();

  await audit.record({
    user: actor, action: 'user.update', entity: 'User', entityId: user._id,
    summary: `Updated ${user.email}`, metadata: { role: user.role, units: user.units, brands: user.brands, active: user.active },
  });
  return user.populate(POPULATE);
}

async function assertUnitsExist(unitIds = []) {
  if (!unitIds.length) return;
  const count = await BusinessUnit.countDocuments({ _id: { $in: unitIds } });
  if (count !== new Set(unitIds.map(String)).size) throw AppError.badRequest('One or more business units do not exist');
}

module.exports = { listUsers, createUser, updateUser };
