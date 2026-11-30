// The StockFlow team's view across all customer companies: list, revenue
// (MRR), add customer, extend trial, suspend. Runs as system on purpose.

const {
  Tenant, User, BusinessUnit, BillingPayment, Quote, IntegrationConnection, IntegrationLog, Job, WebhookInbox,
} = require('../models');
const { OPEN_QUOTE_STATUSES } = require('../models/Quote');
const env = require('../config/env');
const AppError = require('../utils/AppError');
const clock = require('../utils/clock');
const { runAsSystem, withTenant } = require('../security/tenantContext');
const { startOfMonthIn } = require('../utils/dates');
const { resolveSelection } = require('../billing/pricingService');
const priceBook = require('../billing/priceBook');
const entitlements = require('../billing/entitlementService');
const history = require('../billing/historyService');
const quotes = require('../billing/quoteService');

const { evaluate } = entitlements;
const authService = require('./authService');
const reminders = require('../billing/reminderService');

// Screens for us, the people running StockFlow Cloud - not for customers.
// Everything here deliberately crosses company boundaries, so it all runs as system.

const isPlatformAdmin = (user) => env.platformAdmins.includes(String(user.email).toLowerCase());

// Monthly recurring revenue one tenant brings in, in rupees (before GST).
// A yearly plan charges 10 months for 12, so its MRR is 10/12 of the list price.
// Stage 10: priced from the version the subscription was bought under, or
// the contract's agreed price when one runs.
function mrrOf(tenant, ent) {
  if (!['active', 'past_due'].includes(ent.state)) return 0;
  const s = tenant.subscription;
  if (ent.contract?.periodPrice !== null && ent.contract?.periodPrice !== undefined) {
    const yearly = (ent.contract.cycle || s.cycle) === 'yearly';
    return Math.round(yearly ? ent.contract.periodPrice / 12 : ent.contract.periodPrice);
  }
  const book = priceBook.byVersion(s.priceVersion);
  let monthly;
  try {
    monthly = resolveSelection({ plan: s.plan, modules: s.modules, addOns: s.addOns || [], extraUnits: s.extraUnits, cycle: s.cycle }, book).monthly;
  } catch {
    monthly = resolveSelection({ plan: s.plan, modules: s.modules, extraUnits: s.extraUnits, cycle: s.cycle }, book).monthly;
  }
  return s.cycle === 'yearly' ? Math.round((monthly * book.yearlyMonthsCharged) / 12) : monthly;
}

const countBy = (Model, match = {}) =>
  Model.aggregate([{ $match: match }, { $group: { _id: '$tenant', n: { $sum: 1 } } }]).then((rows) => new Map(rows.map((r) => [String(r._id), r.n])));

async function listTenants() {
  return runAsSystem(async () => {
    const [tenants, users, units, paid, lastEmail, openQuotes] = await Promise.all([
      Tenant.find({ internal: { $ne: true } }).sort({ createdAt: -1 }).lean(),
      countBy(User, { active: true }),
      countBy(BusinessUnit, { active: true }),
      BillingPayment.aggregate([{ $match: { status: 'paid' } }, { $group: { _id: '$tenant', total: { $sum: '$amount' }, last: { $max: '$paidAt' } } }]),
      reminders.lastEmailByTenant(),
      countBy(Quote, { status: { $in: OPEN_QUOTE_STATUSES } }),
    ]);
    const paidBy = new Map(paid.map((p) => [String(p._id), p]));
    return tenants.map((t) => {
      const ent = evaluate(t);
      const id = String(t._id);
      return {
        _id: t._id, name: t.name, state: t.state, gstin: t.gstin, contactEmail: t.contactEmail, contactPhone: t.contactPhone || null, createdAt: t.createdAt, active: t.active,
        status: ent.state, plan: ent.planName, cycle: ent.cycle, daysLeft: ent.daysLeft,
        trialEndsAt: ent.trialEndsAt, currentPeriodEnd: ent.currentPeriodEnd,
        mrr: mrrOf(t, ent),
        users: users.get(id) || 0, units: units.get(id) || 0,
        lifetimePaid: paidBy.get(id)?.total || 0, lastPaidAt: paidBy.get(id)?.last || null,
        followUp: reminders.followUpOf(t, ent),
        nextPayment: reminders.nextPaymentOf(t, ent),
        lastEmail: lastEmail.get(id) || null,
        contract: ent.contract ? { number: ent.contract.number, endsAt: ent.contract.endsAt, periodPrice: ent.contract.periodPrice } : null,
        openQuotes: openQuotes.get(id) || 0,
        addOns: ent.addOns || [],
        priceVersion: ent.priceVersion,
      };
    });
  });
}

async function summary() {
  const tenants = await listTenants();
  const byStatus = {};
  const byFollowUp = { call: 0, due_soon: 0, paid: 0, closed: 0, trial: 0, free: 0 };
  for (const t of tenants) {
    byStatus[t.status] = (byStatus[t.status] || 0) + 1;
    byFollowUp[t.followUp.group] += 1;
  }
  const monthStart = startOfMonthIn(clock.now(), env.reportTimezone);
  const [month] = await runAsSystem(() => BillingPayment.aggregate([
    { $match: { status: 'paid', paidAt: { $gte: monthStart } } },
    { $group: { _id: null, amount: { $sum: '$amount' }, gst: { $sum: { $add: ['$gst.cgst', '$gst.sgst', '$gst.igst'] } }, count: { $sum: 1 } } },
  ]));
  const mrr = tenants.reduce((s, t) => s + t.mrr, 0);
  return {
    companies: tenants.length,
    byStatus,
    byFollowUp,
    mrr,
    arr: mrr * 12,
    collectedThisMonth: month?.amount || 0, // paise, GST included
    gstThisMonth: month?.gst || 0,
    paymentsThisMonth: month?.count || 0,
    // People to call this week.
    attention: tenants.filter((t) => t.followUp.group === 'call'),
    // Stage 10: requests waiting for a quote, quotes waiting for the customer.
    quotes: await quotes.openCounts(),
    priceVersion: priceBook.current().version,
    // Money we expect in the next 7 days if everyone renews.
    dueThisWeek: tenants.filter((t) => ['call', 'due_soon'].includes(t.followUp.group) && t.nextPayment).reduce((s, t) => s + t.nextPayment.amount, 0),
  };
}

async function recentPayments(limit = 50) {
  return runAsSystem(() => BillingPayment.find({ status: 'paid' }).sort({ paidAt: -1 }).limit(limit)
    .select('invoiceNumber billedTo amount provider method reference paidAt selection tenant').lean());
}

async function extendTrial(tenantId, days, owner) {
  return runAsSystem(async () => {
    const tenant = await Tenant.findById(tenantId);
    if (!tenant) throw AppError.notFound('Company');
    if (tenant.subscription.status !== 'trialing') throw AppError.badRequest('Only a company that is on trial can have its trial extended', 'INVALID_STATUS');
    const before = tenant.toObject();
    const from = Math.max(clock.now().getTime(), tenant.subscription.trialEndsAt?.getTime() || 0);
    tenant.subscription.trialEndsAt = new Date(from + days * 86400000);
    await tenant.save();
    await history.record({ tenant, side: 'owner', actor: owner?._id, actorEmail: owner?.email, action: 'trial.extended', summary: `Trial extended by ${days} days, to ${tenant.subscription.trialEndsAt.toISOString().slice(0, 10)}`, before, after: tenant });
    return tenant;
  });
}

async function setActive(tenantId, active, owner) {
  return runAsSystem(async () => {
    const before = await Tenant.findById(tenantId).lean();
    if (!before) throw AppError.notFound('Company');
    const tenant = await Tenant.findByIdAndUpdate(tenantId, { active }, { new: true });
    if (before.active !== active) {
      await history.record({ tenant, side: 'owner', actor: owner?._id, actorEmail: owner?.email, action: active ? 'company.reactivated' : 'company.suspended', summary: active ? 'Reactivated by StockFlow' : 'Suspended by StockFlow (read-only)', before, after: tenant });
    }
    return tenant;
  });
}

// ---- Stage 10: one company in detail, contracts, integration health ----------

async function tenantDetail(tenantId, { historyLimit = 30 } = {}) {
  const tenant = await runAsSystem(() => Tenant.findById(tenantId).lean());
  if (!tenant) throw AppError.notFound('Company');
  const usage = await withTenant(tenant._id, () => entitlements.usage());
  const [payments, quoteRows, changes, admins] = await runAsSystem(() => Promise.all([
    BillingPayment.find({ tenant: tenant._id, status: 'paid' }).sort({ paidAt: -1 }).limit(12)
      .select('invoiceNumber amount provider method reference paidAt selection quote periodStart periodEnd').lean(),
    quotes.listAll({ tenant: tenant._id }),
    history.listFor(tenant._id, { limit: historyLimit }),
    User.find({ tenant: tenant._id, role: 'admin', active: true }).select('name email lastLoginAt').limit(5).lean(),
  ]));
  const ent = evaluate(tenant);
  return {
    company: {
      _id: tenant._id, name: tenant.name, state: tenant.state, gstin: tenant.gstin || null, contactEmail: tenant.contactEmail,
      contactPhone: tenant.contactPhone || null, active: tenant.active, createdAt: tenant.createdAt,
    },
    admins,
    subscription: ent,
    mrr: mrrOf(tenant, ent),
    usage,
    contract: tenant.contract || null,
    payments,
    quotes: quoteRows,
    history: changes.data,
  };
}

const LIMIT_KEYS = ['units', 'users', 'warehouses', 'connectors', 'invoicesPerMonth', 'whatsappMessagesPerMonth'];

// Sets or changes a company's contract. Only the fields sent change; `null`
// clears one (a limit back to the plan's, no agreed price, no end date).
async function updateContract(tenantId, data, owner) {
  return runAsSystem(async () => {
    const tenant = await Tenant.findById(tenantId);
    if (!tenant) throw AppError.notFound('Company');
    const before = tenant.toObject();
    const book = priceBook.current();
    const c = tenant.contract ? tenant.contract.toObject() : { limits: {}, modules: [] };
    if (data.number !== undefined) c.number = data.number || undefined;
    if (data.periodPrice !== undefined) c.periodPrice = data.periodPrice;
    if (data.cycle !== undefined) c.cycle = data.cycle || undefined;
    if (data.modules !== undefined) {
      const unknown = data.modules.filter((m) => !book.modules[m]);
      if (unknown.length) throw AppError.badRequest(`Unknown module: ${unknown.join(', ')}`, 'INVALID_SELECTION');
      c.modules = [...new Set(data.modules)];
    }
    if (data.limits) {
      c.limits = c.limits || {};
      for (const k of LIMIT_KEYS) if (data.limits[k] !== undefined) c.limits[k] = data.limits[k];
    }
    if (data.startsAt !== undefined) c.startsAt = data.startsAt ? new Date(data.startsAt) : undefined;
    if (data.endsAt !== undefined) c.endsAt = data.endsAt ? new Date(data.endsAt) : undefined;
    if (data.notes !== undefined) c.notes = data.notes || undefined;
    if (c.startsAt && c.endsAt && c.endsAt <= c.startsAt) throw AppError.badRequest('The contract must end after it starts', 'INVALID_DATES');
    if (c.periodPrice !== null && c.periodPrice !== undefined && !c.cycle) c.cycle = tenant.subscription.cycle || 'monthly';
    c.startsAt = c.startsAt || clock.now();
    c.updatedBy = owner?._id;
    c.updatedByEmail = owner?.email;
    c.updatedAt = clock.now();
    tenant.contract = c;

    // Lowering a limit below what the company uses would lock them out of
    // edits they can make today; say so instead.
    const ent = evaluate(tenant.toObject());
    const usage = await withTenant(tenant._id, () => entitlements.usage());
    const problems = entitlements.usageProblems({ ...ent.limits }, usage);
    if (problems.length && !data.allowBelowUsage) {
      throw AppError.conflict(`These limits are below what ${tenant.name} uses today: ${problems.join('; ')}. Send "allowBelowUsage": true to set them anyway (nothing is removed, they just cannot add more).`, 'BELOW_USAGE', { problems });
    }
    await tenant.save();
    await history.record({
      tenant, side: 'owner', actor: owner?._id, actorEmail: owner?.email, action: before.contract ? 'contract.updated' : 'contract.created',
      summary: `Contract ${c.number ? `${c.number} ` : ''}${before.contract ? 'changed' : 'set'}${data.reason ? `: ${data.reason}` : ''}`,
      before, after: tenant, reference: { kind: 'Contract', number: c.number },
    });
    return tenantDetail(tenant._id);
  });
}

// Ends the contract today: modules and limits go back to the plan's, and
// renewals go back to the price book. The record stays for history.
async function endContract(tenantId, { reason } = {}, owner) {
  return runAsSystem(async () => {
    const tenant = await Tenant.findById(tenantId);
    if (!tenant) throw AppError.notFound('Company');
    if (!tenant.contract || !entitlements.contractRunning(tenant.contract, clock.now())) throw AppError.badRequest('This company has no running contract', 'NO_CONTRACT');
    const before = tenant.toObject();
    tenant.contract.endsAt = clock.now();
    tenant.contract.updatedBy = owner?._id;
    tenant.contract.updatedByEmail = owner?.email;
    tenant.contract.updatedAt = clock.now();
    await tenant.save();
    await history.record({
      tenant, side: 'owner', actor: owner?._id, actorEmail: owner?.email, action: 'contract.ended',
      summary: `Contract ${tenant.contract.number || ''} ended${reason ? `: ${reason}` : ''}`.replace('  ', ' '),
      before, after: tenant, reference: { kind: 'Contract', number: tenant.contract.number },
    });
    return tenantDetail(tenant._id);
  });
}

// Health of every company's integrations, for support. Counts, states and
// times only: no error texts, item codes, orders or other business data
// (an error message can quote a customer's SKU or order number).
async function integrationHealth() {
  return runAsSystem(async () => {
    const now = clock.now();
    const since = new Date(now.getTime() - 24 * 3600 * 1000);
    const [conns, failures, inboxFailed, jobs] = await Promise.all([
      IntegrationConnection.find({}).select('tenant provider name mode status enabled health.lastSeenAt health.lastSuccessAt health.lastErrorAt health.consecutiveFailures createdAt').lean(),
      IntegrationLog.aggregate([{ $match: { status: 'error', createdAt: { $gte: since } } }, { $group: { _id: '$connection', n: { $sum: 1 } } }]),
      WebhookInbox.aggregate([{ $match: { status: 'failed' } }, { $group: { _id: '$connection', n: { $sum: 1 } } }]),
      Job.aggregate([
        { $match: { state: { $in: ['queued', 'running', 'failed', 'dead'] } } },
        { $group: { _id: { type: '$type', state: '$state' }, n: { $sum: 1 }, oldest: { $min: '$runAt' } } },
      ]),
    ]);
    const tenants = await Tenant.find({ _id: { $in: [...new Set(conns.map((c) => String(c.tenant)))] } }).select('name internal').lean();
    const names = new Map(tenants.map((t) => [String(t._id), t]));
    const failBy = new Map(failures.map((f) => [String(f._id), f.n]));
    const inboxBy = new Map(inboxFailed.map((f) => [String(f._id), f.n]));

    const rows = conns.filter((c) => !names.get(String(c.tenant))?.internal).map((c) => {
      const id = String(c._id);
      const h = c.health || {};
      const failures24h = failBy.get(id) || 0;
      const needsAttention = c.enabled && (c.status === 'error' || (h.consecutiveFailures || 0) >= 3 || failures24h >= 5 || (inboxBy.get(id) || 0) > 0);
      return {
        _id: c._id,
        company: { _id: c.tenant, name: names.get(String(c.tenant))?.name || '?' },
        provider: c.provider,
        name: c.name,
        mode: c.mode || null,
        status: c.enabled ? c.status : 'disabled',
        enabled: c.enabled,
        lastSeenAt: h.lastSeenAt || null,
        lastSuccessAt: h.lastSuccessAt || null,
        lastErrorAt: h.lastErrorAt || null,
        consecutiveFailures: h.consecutiveFailures || 0,
        failures24h,
        failedWebhooks: inboxBy.get(id) || 0,
        needsAttention,
      };
    });

    const byProvider = {};
    for (const r of rows) {
      const p = byProvider[r.provider] || (byProvider[r.provider] = { provider: r.provider, total: 0, enabled: 0, connected: 0, error: 0, pending: 0, live: 0, failures24h: 0, attention: 0 });
      p.total += 1;
      if (r.enabled) p.enabled += 1;
      if (r.status === 'connected') p.connected += 1;
      if (r.status === 'error') p.error += 1;
      if (['pending_configuration', 'awaiting_bridge'].includes(r.status)) p.pending += 1;
      if (r.mode === 'live' && r.enabled) p.live += 1;
      p.failures24h += r.failures24h;
      if (r.needsAttention) p.attention += 1;
    }
    const queue = {};
    for (const j of jobs) {
      const q = queue[j._id.type] || (queue[j._id.type] = { type: j._id.type, queued: 0, running: 0, failed: 0, dead: 0, oldestQueuedAt: null });
      q[j._id.state] = j.n;
      if (j._id.state === 'queued') q.oldestQueuedAt = j.oldest;
    }
    return {
      generatedAt: now,
      totals: {
        connections: rows.length,
        enabled: rows.filter((r) => r.enabled).length,
        live: rows.filter((r) => r.enabled && r.mode === 'live').length,
        attention: rows.filter((r) => r.needsAttention).length,
        failures24h: rows.reduce((s, r) => s + r.failures24h, 0),
        companies: new Set(rows.map((r) => String(r.company._id))).size,
      },
      byProvider: Object.values(byProvider).sort((a, b) => a.provider.localeCompare(b.provider)),
      queue: Object.values(queue).sort((a, b) => a.type.localeCompare(b.type)),
      connections: rows.sort((a, b) => Number(b.needsAttention) - Number(a.needsAttention) || a.company.name.localeCompare(b.company.name)),
    };
  });
}

// Sales-led onboarding: we set the company up and hand the owner their login,
// instead of them signing up themselves. Same result as self sign-up - a new
// company on the free trial with that person as its admin.
async function createCompany({ contactPhone, sendLogin, ...data }, owner) {
  const { user } = await authService.register(data);
  const tenant = await runAsSystem(() => Tenant.findByIdAndUpdate(user.tenant, contactPhone ? { contactPhone } : {}, { new: true }).lean());
  // We picked this password for them, so they choose their own on first sign-in.
  await runAsSystem(() => User.updateOne({ _id: user._id }, { mustChangePassword: true }));
  // Emailing the login is optional - many owners prefer to send it on WhatsApp.
  const email = sendLogin ? await reminders.welcome({ tenantId: tenant._id, name: user.name, email: user.email, password: data.password, sentBy: owner?._id }) : null;
  return {
    company: { _id: tenant._id, name: tenant.name, state: tenant.state },
    admin: { name: user.name, email: user.email },
    email: email ? { status: email.status, error: email.error || null } : null,
  };
}

module.exports = {
  createCompany, isPlatformAdmin, listTenants, summary, recentPayments, extendTrial, setActive, mrrOf,
  tenantDetail, updateContract, endContract, integrationHealth,
};
