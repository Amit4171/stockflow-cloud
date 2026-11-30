// What a company may use right now: plan, modules, limits, trial/grace/
// read-only state. Worked out from dates on every request, so access never
// depends on a scheduled job having run.

const { Tenant, BusinessUnit, User, Invoice, Warehouse, IntegrationConnection } = require('../models');
const { TRIAL_PLAN, GRACE_DAYS } = require('../config/pricing');
const env = require('../config/env');
const { resolveSelection } = require('./pricingService');
const priceBook = require('./priceBook');
const { currentTenant, isSystem } = require('../security/tenantContext');
const AppError = require('../utils/AppError');
const clock = require('../utils/clock');
const { startOfMonthIn } = require('../utils/dates');

const DAY = 86400000;

// The subscription document stores what was bought and until when. What that
// means *right now* - trial over? overdue? read-only? - is worked out here on
// every request, so nothing depends on a cron job having run.
//
// state     | can use the app      | banner
// trialing  | everything in Growth | "n days left in your trial"
// active    | what they paid for   | -
// free      | the free plan        | -
// past_due  | what they paid for   | "renew within n days" (grace period)
// expired   | read-only            | "renew to keep working"
// suspended | read-only            | "contact support"
const LIMIT_KEYS = ['units', 'users', 'invoicesPerMonth', 'whatsappMessagesPerMonth', 'warehouses', 'connectors'];

// A contract counts from its start (if any) until its end (if any).
function contractRunning(contract, now) {
  if (!contract) return false;
  if (contract.startsAt && now < new Date(contract.startsAt)) return false;
  return !contract.endsAt || now < new Date(contract.endsAt);
}

// A stored selection may have been bought under an older price book whose
// rules differ (an add-on that a later version includes in the plan). The
// version it was bought under is used, so this only guards against damaged
// data: without the add-ons it still resolves.
function resolveStored(selection, book) {
  try {
    return resolveSelection(selection, book);
  } catch {
    return resolveSelection({ ...selection, addOns: [] }, book);
  }
}

function evaluate(tenant, now = clock.now()) {
  const sub = tenant.subscription || {};
  const selectionOf = (s) => ({ plan: s.plan, modules: s.modules || [], addOns: s.addOns || [], extraUnits: s.extraUnits || 0, cycle: s.cycle || 'monthly' });
  const book = priceBook.current(now);
  const free = resolveSelection({ plan: 'free' }, book);

  let state;
  let pkg;
  let endsAt = null;
  let graceEndsAt = null;

  if (sub.status === 'free') {
    state = 'free';
    pkg = free;
  } else if (sub.status === 'trialing') {
    pkg = resolveSelection({ plan: TRIAL_PLAN }, book);
    endsAt = sub.trialEndsAt;
    state = endsAt && now < endsAt ? 'trialing' : 'expired';
  } else {
    pkg = resolveStored(selectionOf(sub), priceBook.byVersion(sub.priceVersion, now));
    endsAt = sub.currentPeriodEnd;
    graceEndsAt = endsAt ? new Date(endsAt.getTime() + GRACE_DAYS * DAY) : null;
    if (now < endsAt) state = 'active';
    else if (sub.nextSelection?.plan === 'free') {
      // They cancelled; the paid period ran out, so they simply land on Free.
      state = 'free';
      pkg = free;
    } else if (now < graceEndsAt) state = 'past_due';
    else state = 'expired';
  }
  if (tenant.active === false) state = 'suspended';

  const readOnly = state === 'expired' || state === 'suspended';
  const daysLeft = (d) => (d ? Math.max(0, Math.ceil((d.getTime() - now.getTime()) / DAY)) : null);

  // The plan's limits, then anything the owner agreed with this company.
  const planLimits = {
    units: pkg.units, users: pkg.users, invoicesPerMonth: pkg.invoicesPerMonth, whatsappMessagesPerMonth: pkg.whatsappMessagesPerMonth || 0,
    warehouses: pkg.warehouses ?? null, connectors: pkg.connectors ?? null,
  };
  const limits = { ...planLimits };
  const planModules = pkg.modules;
  let modules = pkg.modules;
  const contract = tenant.contract;
  const running = contractRunning(contract, now);
  if (running) {
    for (const key of LIMIT_KEYS) {
      const v = contract.limits?.[key];
      if (v === -1) limits[key] = null;
      else if (typeof v === 'number') limits[key] = v;
    }
    const extra = (contract.modules || []).filter((m) => book.modules[m] && !modules.includes(m));
    if (extra.length) modules = book.moduleIds.filter((m) => modules.includes(m) || extra.includes(m));
    // A contract that adds WhatsApp without a message allowance gets the module's default.
    if (extra.includes('whatsapp') && !limits.whatsappMessagesPerMonth) limits.whatsappMessagesPerMonth = book.modules.whatsapp.includedMessagesPerMonth || 0;
  }

  return {
    state,
    readOnly,
    plan: pkg.plan,
    planName: pkg.name,
    cycle: state === 'trialing' || state === 'free' ? null : sub.cycle,
    modules,
    addOns: pkg.addOns || [],
    limits,
    planLimits,
    planModules, // what the plan (with add-ons) gives, before any contract
    priceVersion: state === 'active' || state === 'past_due' ? pkg.priceVersion : book.version,
    contract: running ? {
      number: contract.number || null,
      quote: contract.quote || null,
      periodPrice: contract.periodPrice ?? null,
      cycle: contract.cycle || null,
      modules: contract.modules || [],
      limits: Object.fromEntries(LIMIT_KEYS.filter((k) => typeof contract.limits?.[k] === 'number').map((k) => [k, contract.limits[k]])),
      startsAt: contract.startsAt || null,
      endsAt: contract.endsAt || null,
      notes: contract.notes || null,
    } : null,
    contractEndedAt: contract?.endsAt && !running && now >= new Date(contract.endsAt) ? contract.endsAt : null,
    extraUnits: pkg.plan === 'free' ? 0 : sub.extraUnits || 0,
    trialEndsAt: sub.status === 'trialing' ? sub.trialEndsAt : null,
    currentPeriodEnd: sub.status === 'active' ? sub.currentPeriodEnd : null,
    graceEndsAt: state === 'past_due' ? graceEndsAt : null,
    daysLeft: daysLeft(state === 'past_due' ? graceEndsAt : endsAt),
    nextSelection: sub.nextSelection?.plan ? sub.nextSelection : null,
    // The selection a renewal would charge for.
    renewal: sub.status === 'active' ? (sub.nextSelection?.plan ? sub.nextSelection : selectionOf(sub)) : null,
  };
}

async function loadTenant(tenantId) {
  const tenant = await Tenant.findById(tenantId).lean();
  if (!tenant) throw AppError.unauthorized('Company account not found');
  return tenant;
}

async function forCurrentTenant() {
  const tenantId = currentTenant();
  if (!tenantId || isSystem(tenantId)) throw new Error('No company in context');
  return evaluate(await loadTenant(tenantId));
}

// Job worker warehouses (Stage 9) are created by job work orders and never
// count against the warehouse limit. Removed connections are switched off,
// not deleted, so only enabled ones count.
async function usage() {
  const monthStart = startOfMonthIn(clock.now(), env.reportTimezone);
  const [units, users, invoicesThisMonth, warehouses, connectors] = await Promise.all([
    BusinessUnit.countDocuments({ active: true }),
    User.countDocuments({ active: true }),
    Invoice.countDocuments({ createdAt: { $gte: monthStart } }),
    Warehouse.countDocuments({ active: true, kind: { $ne: 'job_worker' } }),
    IntegrationConnection.countDocuments({ enabled: true }),
  ]);
  return { units, users, invoicesThisMonth, warehouses, connectors };
}

const LIMIT_TEXT = {
  units: (n) => `Your plan includes ${n} business unit${n === 1 ? '' : 's'}. Add an extra unit or upgrade to create another.`,
  users: (n) => `Your plan includes ${n} users. Upgrade to Starter or above for unlimited users.`,
  invoicesPerMonth: (n) => `The free plan includes ${n} invoices a month. Upgrade to keep invoicing this month.`,
  warehouses: (n) => `Your plan includes ${n} warehouse${n === 1 ? '' : 's'} (each unit's main warehouse counts). Switch one off, add a unit, or ask for more under Billing.`,
  connectors: (n) => `Your plan includes ${n} integration connection${n === 1 ? '' : 's'}. Remove one, or ask for more under Billing.`,
};

// Called by the services right before they create a unit / user / invoice.
// Two simultaneous creates can both pass this check and overshoot by one;
// for something as rare as opening a new unit that is an acceptable trade
// for not serialising every write through the tenant document.
async function assertWithinLimit(kind) {
  const ent = await forCurrentTenant();
  const limit = ent.limits[kind];
  if (limit === null || limit === undefined) return;
  const used = (await usage())[kind === 'invoicesPerMonth' ? 'invoicesThisMonth' : kind];
  if (used >= limit) {
    throw AppError.paymentRequired(LIMIT_TEXT[kind](limit), 'LIMIT_REACHED', { limit: kind, allowed: limit, used, plan: ent.plan });
  }
}

// Used before a downgrade: everything the company has in use must fit.
function usageProblems(pkg, used) {
  const problems = [];
  const over = (limit, n) => limit !== null && limit !== undefined && n !== undefined && n > limit;
  if (over(pkg.units, used.units)) problems.push(`deactivate ${used.units - pkg.units} business unit(s) (you have ${used.units} active, the plan allows ${pkg.units})`);
  if (over(pkg.users, used.users)) problems.push(`deactivate ${used.users - pkg.users} user(s) (you have ${used.users} active, the plan allows ${pkg.users})`);
  if (over(pkg.warehouses, used.warehouses)) problems.push(`switch off ${used.warehouses - pkg.warehouses} warehouse(s) (you have ${used.warehouses} active, the plan allows ${pkg.warehouses})`);
  if (over(pkg.connectors, used.connectors)) problems.push(`remove ${used.connectors - pkg.connectors} integration connection(s) (you have ${used.connectors}, the plan allows ${pkg.connectors})`);
  return problems;
}

// Which module unlocks a feature - for friendly 402 messages.
function moduleLabel(id) {
  return priceBook.current().modules[id]?.name ?? id;
}

function cheapestPlanWith(moduleId) {
  const book = priceBook.current();
  const plans = book.planIds.map((id) => book.plans[id]).filter((p) => p.available !== false).sort((a, b) => a.price - b.price);
  return plans.find((p) => p.modules.includes(moduleId))?.name ?? book.custom.name;
}

// The 402 for a feature outside the plan. 402, not 403: the user is allowed,
// the subscription isn't - the client shows an upgrade prompt rather than
// "access denied".
function planRequiredError(ent, moduleId) {
  return AppError.paymentRequired(
    `${moduleLabel(moduleId)} is not part of your ${ent.planName} plan. Available from ${cheapestPlanWith(moduleId)}, as an add-on, or on ${priceBook.current().custom.name} (pick-your-own).`,
    'PLAN_REQUIRED',
    { module: moduleId, plan: ent.plan },
  );
}

// For services (the route-level check is middleware/auth.js requireModule).
async function assertModule(moduleId) {
  const ent = await forCurrentTenant();
  if (!ent.modules.includes(moduleId)) throw planRequiredError(ent, moduleId);
  return ent;
}

module.exports = {
  LIMIT_KEYS, contractRunning,
  evaluate, forCurrentTenant, loadTenant, usage, assertWithinLimit, assertModule, planRequiredError, usageProblems, moduleLabel, cheapestPlanWith,
};
