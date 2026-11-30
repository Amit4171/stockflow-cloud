// Entitlement history (Stage 10): one row per change to what a company may
// use or pays. See models/EntitlementChange.js.

const { EntitlementChange } = require('../models');
const { withTenant, runAsSystem } = require('../security/tenantContext');
const { paginate } = require('../utils/pagination');
const clock = require('../utils/clock');
const { evaluate } = require('./entitlementService');

// What the company has at one moment, small enough to keep on every row.
function snapshot(tenant, now = clock.now()) {
  const e = evaluate(tenant, now);
  return {
    state: e.state,
    plan: e.plan,
    planName: e.planName,
    cycle: e.cycle,
    modules: e.modules,
    addOns: e.addOns,
    limits: e.limits,
    priceVersion: e.priceVersion,
    periodEnd: e.currentPeriodEnd || null,
    trialEndsAt: e.trialEndsAt || null,
    contract: e.contract ? { number: e.contract.number, periodPrice: e.contract.periodPrice, endsAt: e.contract.endsAt } : null,
  };
}

const plain = (t) => (t?.toObject ? t.toObject() : t);

// `before` and `after` are tenant documents (or plain objects); they are
// turned into snapshots here so callers can't store the wrong shape.
async function record({ tenant, side, actor, actorEmail, action, summary, before, after, reference, session }) {
  const tenantId = tenant._id || tenant;
  const row = {
    side,
    actor: actor || undefined,
    actorEmail: actorEmail || undefined,
    action,
    summary: String(summary).slice(0, 500),
    before: before ? snapshot(plain(before)) : undefined,
    after: after ? snapshot(plain(after)) : undefined,
    reference,
  };
  return withTenant(tenantId, async () => {
    const [created] = await EntitlementChange.create([row], { session });
    return created;
  });
}

const SORT = { sort: { createdAt: -1, _id: -1 } };

// The company's own history (customer screen).
async function listOwn(query = {}) {
  return paginate(EntitlementChange, {}, query, SORT);
}

// Any company's history (owner screen).
async function listFor(tenantId, query = {}) {
  return runAsSystem(() => paginate(EntitlementChange, { tenant: tenantId }, query, SORT));
}

module.exports = { snapshot, record, listOwn, listFor };
