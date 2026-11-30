// Company stock rules with their defaults. One place to read them so every
// service agrees on what "unset" means.

const { Tenant } = require('../models');
const { currentTenant, isSystem } = require('../security/tenantContext');

const DEFAULTS = Object.freeze({
  salesReservation: 'on_dispatch',
  channelBuffer: 0,
  returnHandling: 'restock',
});

// New companies reserve at confirmation (approved decision D4).
const NEW_COMPANY = Object.freeze({ salesReservation: 'on_confirm' });

function resolve(tenant) {
  const saved = tenant?.settings?.stockPolicy || {};
  const out = { ...DEFAULTS };
  for (const key of Object.keys(DEFAULTS)) if (saved[key] !== undefined && saved[key] !== null) out[key] = saved[key];
  return out;
}

async function forTenant(tenantId = currentTenant()) {
  if (!tenantId || isSystem(tenantId)) return { ...DEFAULTS };
  const tenant = await Tenant.findById(tenantId).select('settings').lean();
  return resolve(tenant);
}

async function update(changes, tenantId = currentTenant()) {
  const set = {};
  for (const key of Object.keys(DEFAULTS)) if (changes[key] !== undefined) set[`settings.stockPolicy.${key}`] = changes[key];
  const tenant = await Tenant.findByIdAndUpdate(tenantId, { $set: set }, { new: true, runValidators: true }).select('settings').lean();
  return resolve(tenant);
}

module.exports = { DEFAULTS, NEW_COMPANY, resolve, forTenant, update };
