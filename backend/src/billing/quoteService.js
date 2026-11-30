// Request -> review -> quote -> accept -> pay -> activate (Stage 10).
// See models/Quote.js for the states.
//
// Customer side runs in the company's own context (their quotes only).
// Owner side runs as system and is wrapped in the platform audit log by the
// controller. Prices are always set by the owner or the price book, never by
// the customer's browser.

const crypto = require('node:crypto');
const { Quote, Tenant, BillingPayment } = require('../models');
const { OPEN_QUOTE_STATUSES } = require('../models/Quote');
const env = require('../config/env');
const AppError = require('../utils/AppError');
const clock = require('../utils/clock');
const { financialYear } = require('../utils/dates');
const { runInTransaction } = require('../utils/transaction');
const { currentTenant, runAsSystem, withTenant } = require('../security/tenantContext');
const { nextGlobalSequence } = require('../services/numberingService');
const audit = require('../services/auditService');
const { resolveSelection, quote: priceQuote, unusedCredit, splitGst, paise, selectionOf, periodListPrice } = require('./pricingService');
const priceBook = require('./priceBook');
const entitlements = require('./entitlementService');
const history = require('./historyService');
const billing = require('./billingService');
const { applyQuote, offerLimits } = require('./quoteTerms');
const { gateway } = require('./payments');

const DAY = 86400000;
const MAX_OPEN_REQUESTS = 3;
const DEFAULT_VALID_DAYS = 14;

// ---- helpers --------------------------------------------------------------------

const isExpired = (q, now = clock.now()) => ['quoted', 'accepted'].includes(q.status) && q.offer?.validUntil && new Date(q.offer.validUntil) < now;

async function nextNumber(session) {
  const fy = financialYear(clock.now(), env.reportTimezone);
  return `Q/${fy}/${String(await nextGlobalSequence(`QUOTE:${fy}`, session)).padStart(5, '0')}`;
}

function event(side, user, action, note) {
  return { at: clock.now(), side, by: user?._id, byEmail: user?.email, action, ...(note && { note }) };
}

// The amount to pay for an offer today: the agreed period price, less credit
// for unused paid days (as for an upgrade), plus GST. Paise.
function payable(q, tenant, now = clock.now()) {
  if (!q.offer?.periodPrice && q.offer?.periodPrice !== 0) return null;
  const subtotal = paise(q.offer.periodPrice);
  const ent = entitlements.evaluate(tenant, now);
  const credit = ['active', 'past_due'].includes(ent.state) ? Math.min(subtotal, unusedCredit(tenant.subscription, now)) : 0;
  const taxable = subtotal - credit;
  const gst = splitGst(taxable, tenant.state, env.sellerState);
  return {
    lines: [{ label: `Quote ${q.number} · ${resolveSelection(q.offer.selection, priceBook.byVersion(q.offer.priceVersion)).name} · ${q.offer.selection.cycle === 'yearly' ? '12 months' : '1 month'}`, amount: subtotal }],
    subtotal,
    credit,
    taxable,
    gst: { kind: gst.kind, cgst: gst.cgst, sgst: gst.sgst, igst: gst.igst },
    gstTotal: gst.total,
    total: taxable + gst.total,
  };
}

// What both sides see. `tenant` adds the amount payable today.
function present(q, tenant) {
  const plain = q.toObject ? q.toObject() : q;
  const now = clock.now();
  const out = { ...plain, expired: Boolean(isExpired(plain, now)), effectiveStatus: isExpired(plain, now) ? 'expired' : plain.status };
  if (plain.offer?.selection?.plan) {
    const book = priceBook.byVersion(plain.offer.priceVersion);
    const pkg = resolveSelection(plain.offer.selection, book);
    out.package = {
      name: pkg.name, modules: pkg.modules, addOns: pkg.addOns, units: pkg.units, cycle: pkg.cycle,
      limits: billing.withLimits({ users: pkg.users, warehouses: pkg.warehouses, connectors: pkg.connectors, invoicesPerMonth: pkg.invoicesPerMonth, whatsappMessagesPerMonth: pkg.whatsappMessagesPerMonth }, offerLimits(plain.offer)),
    };
    out.discount = plain.offer.listPrice > 0 ? Math.round((1 - plain.offer.periodPrice / plain.offer.listPrice) * 1000) / 10 : 0;
    if (tenant && ['quoted', 'accepted'].includes(plain.status)) out.payable = payable(plain, tenant, now);
  }
  return out;
}

// Validates and prices what the owner offers. Returns the `offer` subdocument.
function buildOffer(input, owner, previous) {
  const book = priceBook.current();
  // Throws ALREADY_INCLUDED if an add-on is part of the plan: never charged twice.
  const resolved = resolveSelection(input.selection, book);
  const selection = selectionOf(resolved);
  if (selection.plan === 'free') throw AppError.badRequest('A quote is for a paid package, not the free plan', 'INVALID_SELECTION');
  const listQuote = priceQuote(selection, { book, sellerState: env.sellerState });
  const limits = {};
  for (const [k, v] of Object.entries(input.limits || {})) if (typeof v === 'number') limits[k] = v;
  const validDays = input.validDays ?? DEFAULT_VALID_DAYS;
  return {
    selection,
    limits,
    lines: listQuote.lines,
    listPrice: periodListPrice(selection, book),
    periodPrice: input.periodPrice,
    contractMonths: input.contractMonths || undefined,
    validUntil: new Date(clock.now().getTime() + validDays * DAY),
    note: input.note || undefined,
    priceVersion: book.version,
    revision: previous?.quotedAt ? (previous.revision || 0) + 1 : 0,
    quotedBy: owner?._id,
    quotedByEmail: owner?.email,
    quotedAt: clock.now(),
  };
}

// Before activation: the new package (with the offer's limits) must hold
// what the company already uses.
async function assertOfferFits(q) {
  const pkg = resolveSelection(q.offer.selection, priceBook.byVersion(q.offer.priceVersion));
  const problems = entitlements.usageProblems(billing.withLimits(pkg, offerLimits(q.offer)), await entitlements.usage());
  if (problems.length) {
    throw AppError.conflict(`This package is smaller than what the company uses today. First ${problems.join(' and ')}.`, 'DOWNGRADE_BLOCKED', { problems });
  }
}

// ---- customer -------------------------------------------------------------------

async function listOwn(query = {}) {
  const tenant = await entitlements.loadTenant(currentTenant());
  const filter = {};
  if (query.open) filter.status = { $in: OPEN_QUOTE_STATUSES };
  const rows = await Quote.find(filter).sort({ createdAt: -1 }).limit(50).lean();
  return rows.map((q) => present(q, tenant));
}

async function loadOwn(id) {
  const q = await Quote.findById(id);
  if (!q) throw AppError.notFound('Quote');
  return q;
}

async function getOwn(id) {
  const tenant = await entitlements.loadTenant(currentTenant());
  return present(await loadOwn(id), tenant);
}

async function request(data, user) {
  const tenant = await entitlements.loadTenant(currentTenant());
  const ent = entitlements.evaluate(tenant);
  const book = priceBook.current();
  const modules = [...new Set(data.modules || [])];
  const unknown = modules.filter((m) => !book.modules[m]);
  if (unknown.length) throw AppError.badRequest(`Unknown module: ${unknown.join(', ')}`, 'INVALID_SELECTION');
  // No double charge: asking for something already included is refused with
  // the reason, rather than quoted.
  const included = modules.filter((m) => ent.modules.includes(m) && ent.state !== 'trialing');
  if (included.length) {
    throw AppError.badRequest(`${included.map((m) => book.modules[m].name).join(', ')} ${included.length > 1 ? 'are' : 'is'} already part of your ${ent.planName} plan`, 'ALREADY_INCLUDED', { modules: included });
  }
  const limits = Object.fromEntries(Object.entries(data.limits || {}).filter(([, v]) => typeof v === 'number'));
  if (!modules.length && !data.extraUnits && !Object.keys(limits).length && !data.message) {
    throw AppError.badRequest('Say what you need: modules, units, higher limits or a message', 'EMPTY_REQUEST');
  }
  const open = await Quote.countDocuments({ status: { $in: OPEN_QUOTE_STATUSES } });
  if (open >= MAX_OPEN_REQUESTS) {
    throw AppError.conflict(`You already have ${open} open requests or quotes. Finish or withdraw one first.`, 'TOO_MANY_OPEN_REQUESTS');
  }
  const created = await runInTransaction(async (session) => {
    const [q] = await Quote.create([{
      number: await nextNumber(session),
      status: 'requested',
      request: {
        modules, extraUnits: data.extraUnits || 0, limits, cycle: data.cycle || ent.cycle || 'monthly', message: data.message || undefined,
        requestedBy: user._id, requestedByName: user.name, requestedAt: clock.now(),
      },
      events: [event('customer', user, 'requested', data.message)],
    }], { session });
    return q;
  });
  await audit.record({ user, action: 'billing.request', entity: 'Quote', entityId: created._id, summary: `Asked StockFlow for a quote (${created.number})` });
  return present(created, tenant);
}

async function accept(id, user) {
  const q = await loadOwn(id);
  if (q.status !== 'quoted') throw AppError.badRequest(`Quote ${q.number} is ${q.status}, so it cannot be accepted`, 'INVALID_STATUS');
  if (isExpired(q)) throw AppError.conflict(`Quote ${q.number} expired on ${new Date(q.offer.validUntil).toDateString()}. Ask for a fresh one.`, 'QUOTE_EXPIRED');
  q.status = 'accepted';
  q.acceptedBy = user._id;
  q.acceptedAt = clock.now();
  q.events.push(event('customer', user, 'accepted'));
  await q.save();
  await audit.record({ user, action: 'billing.quote_accept', entity: 'Quote', entityId: q._id, summary: `Accepted quote ${q.number}` });
  return getOwn(q._id);
}

async function decline(id, { reason } = {}, user) {
  const q = await loadOwn(id);
  if (!['quoted', 'accepted'].includes(q.status)) throw AppError.badRequest(`Quote ${q.number} is ${q.status}, so it cannot be declined`, 'INVALID_STATUS');
  q.status = 'declined';
  q.closedReason = reason || undefined;
  q.events.push(event('customer', user, 'declined', reason));
  await q.save();
  await audit.record({ user, action: 'billing.quote_decline', entity: 'Quote', entityId: q._id, summary: `Declined quote ${q.number}` });
  return getOwn(q._id);
}

async function withdraw(id, user) {
  const q = await loadOwn(id);
  if (q.status !== 'requested') throw AppError.badRequest(`Only a request that has not been quoted yet can be withdrawn (${q.number} is ${q.status})`, 'INVALID_STATUS');
  q.status = 'withdrawn';
  q.events.push(event('customer', user, 'withdrawn'));
  await q.save();
  return getOwn(q._id);
}

// Opens a gateway order for an accepted quote. The payment's activation
// (billingService.activate) applies the quote.
async function checkout(id, user) {
  const tenant = await entitlements.loadTenant(currentTenant());
  const q = await loadOwn(id);
  if (q.status === 'active') throw AppError.conflict(`Quote ${q.number} is already paid and active. Renew from Billing when the period ends.`, 'ALREADY_ACTIVE');
  if (q.status !== 'accepted') throw AppError.badRequest('Accept the quote first', 'INVALID_STATUS');
  if (isExpired(q)) throw AppError.conflict(`Quote ${q.number} has expired. Ask for a fresh one.`, 'QUOTE_EXPIRED');
  const bill = payable(q, tenant);
  if (!bill || bill.total <= 0) throw AppError.badRequest('Nothing to pay on this quote. StockFlow will activate it for you.', 'NOT_PAYABLE');
  await assertOfferFits(q);

  const gw = gateway();
  // The same unpaid order again rather than a second one (double click, two tabs).
  const open = await billing.openOrder({ quote: q._id }, gw, bill.total);
  if (open) return billing.checkoutResponse(gw, open, `Quote ${q.number}`, user, tenant);
  const order = await gw.createOrder({
    amount: bill.total,
    receipt: `sfq_${crypto.randomBytes(6).toString('hex')}`,
    notes: { tenant: String(tenant._id), quote: q.number },
  });
  await BillingPayment.create({
    provider: gw.name,
    orderId: order.id,
    selection: q.offer.selection,
    priceVersion: q.offer.priceVersion,
    quote: q._id,
    lines: bill.lines,
    subtotal: bill.subtotal,
    credit: bill.credit,
    taxable: bill.taxable,
    gst: bill.gst,
    amount: bill.total,
    billedTo: { name: tenant.name, state: tenant.state, gstin: tenant.gstin },
    createdBy: user._id,
  });
  return {
    provider: gw.name,
    keyId: gw.publicKey(),
    orderId: order.id,
    amount: bill.total,
    currency: 'INR',
    description: `Quote ${q.number}`,
    prefill: { name: user.name, email: user.email },
    company: tenant.name,
  };
}

// ---- owner ----------------------------------------------------------------------

async function listAll(query = {}) {
  return runAsSystem(async () => {
    const filter = {};
    if (query.status === 'open') filter.status = { $in: OPEN_QUOTE_STATUSES };
    else if (query.status) filter.status = query.status;
    if (query.tenant) filter.tenant = query.tenant;
    const rows = await Quote.find(filter).sort({ updatedAt: -1 }).limit(200).lean();
    const tenants = await Tenant.find({ _id: { $in: [...new Set(rows.map((r) => String(r.tenant)))] } }).select('name subscription.plan subscription.cycle').lean();
    const byId = new Map(tenants.map((t) => [String(t._id), t]));
    // The company's plan helps the owner start an offer from where they are.
    return rows.map((q) => {
      const t = byId.get(String(q.tenant));
      return { ...present(q), company: { _id: q.tenant, name: t?.name || '?', plan: t?.subscription?.plan, cycle: t?.subscription?.cycle } };
    });
  });
}

async function loadAny(id, session) {
  const q = await Quote.findById(id).session(session || null);
  if (!q) throw AppError.notFound('Quote');
  return q;
}

async function getAny(id) {
  return runAsSystem(async () => {
    const q = await loadAny(id);
    const tenant = await Tenant.findById(q.tenant).lean();
    return { ...present(q, tenant), company: { _id: tenant._id, name: tenant.name } };
  });
}

// Sales-led: the owner writes a quote without a request.
async function createForCompany(tenantId, offerInput, owner) {
  return runAsSystem(async () => {
    const tenant = await Tenant.findById(tenantId).lean();
    if (!tenant) throw AppError.notFound('Company');
    const offer = buildOffer(offerInput, owner);
    const created = await runInTransaction(async (session) => {
      const [q] = await Quote.create([{
        tenant: tenant._id,
        number: await nextNumber(session),
        status: 'quoted',
        offer,
        events: [event('owner', owner, 'quoted', offerInput.note)],
      }], { session });
      return q;
    });
    return { ...present(created, tenant), company: { _id: tenant._id, name: tenant.name } };
  });
}

// Prices a request, or revises a quote (which needs accepting again).
async function sendQuote(id, offerInput, owner) {
  return runAsSystem(async () => {
    const q = await loadAny(id);
    if (!['requested', 'quoted', 'accepted'].includes(q.status)) throw AppError.badRequest(`Quote ${q.number} is ${q.status} and cannot be quoted again`, 'INVALID_STATUS');
    const revising = q.status !== 'requested';
    q.offer = buildOffer(offerInput, owner, q.offer);
    q.status = 'quoted';
    q.acceptedBy = undefined;
    q.acceptedAt = undefined;
    q.events.push(event('owner', owner, revising ? 'revised' : 'quoted', offerInput.note));
    await q.save();
    return getAny(q._id);
  });
}

// requested -> rejected; quoted/accepted -> cancelled.
async function close(id, { reason }, owner) {
  return runAsSystem(async () => {
    const q = await loadAny(id);
    if (!OPEN_QUOTE_STATUSES.includes(q.status)) throw AppError.badRequest(`Quote ${q.number} is already ${q.status}`, 'INVALID_STATUS');
    q.status = q.status === 'requested' ? 'rejected' : 'cancelled';
    q.closedReason = reason;
    q.events.push(event('owner', owner, q.status, reason));
    await q.save();
    return getAny(q._id);
  });
}

// The customer paid outside the gateway (bank transfer, cheque). Accepting
// on their behalf is allowed: the owner records that they agreed.
async function recordPayment(id, { method, reference }, owner) {
  const q0 = await runAsSystem(() => loadAny(id));
  return withTenant(q0.tenant, async () => {
    const q = await loadOwn(id);
    if (!['quoted', 'accepted'].includes(q.status)) throw AppError.badRequest(`Quote ${q.number} is ${q.status}`, 'INVALID_STATUS');
    if (isExpired(q)) throw AppError.conflict(`Quote ${q.number} has expired. Revise it first.`, 'QUOTE_EXPIRED');
    await assertOfferFits(q);
    const tenant = await entitlements.loadTenant(q.tenant);
    const bill = payable(q, tenant);
    if (!bill || bill.total <= 0) throw AppError.badRequest('Nothing to charge on this quote; use "Activate" instead', 'NOT_PAYABLE');
    if (q.status === 'quoted') {
      q.status = 'accepted';
      q.acceptedAt = clock.now();
      q.events.push(event('owner', owner, 'accepted', 'Accepted on the customer\'s behalf when recording their payment'));
      await q.save();
    }
    const orderId = `offline_${crypto.randomBytes(7).toString('hex')}`;
    await BillingPayment.create({
      provider: 'offline', orderId, selection: q.offer.selection, priceVersion: q.offer.priceVersion, quote: q._id,
      lines: bill.lines, subtotal: bill.subtotal, credit: bill.credit, taxable: bill.taxable, gst: bill.gst, amount: bill.total,
      billedTo: { name: tenant.name, state: tenant.state, gstin: tenant.gstin }, createdBy: owner._id,
    });
    const payment = await runAsSystem(() => billing.activate(orderId, { paymentId: null, method, reference }));
    return { quote: await runAsSystem(() => getAny(q._id)), payment };
  });
}

// Terms start now with no payment through StockFlow (an enterprise billed by
// its own invoice, a goodwill upgrade). A reason is required.
async function activateWithoutPayment(id, { note }, owner) {
  const q0 = await runAsSystem(() => loadAny(id));
  return withTenant(q0.tenant, async () => {
    const pre = await loadOwn(id);
    if (!['quoted', 'accepted'].includes(pre.status)) throw AppError.badRequest(`Quote ${pre.number} is ${pre.status}`, 'INVALID_STATUS');
    if (isExpired(pre)) throw AppError.conflict(`Quote ${pre.number} has expired. Revise it first.`, 'QUOTE_EXPIRED');
    await assertOfferFits(pre);
    await runAsSystem(() => runInTransaction(async (session) => {
      const q = await loadAny(id, session);
      if (!['quoted', 'accepted'].includes(q.status)) throw AppError.conflict('The quote changed while activating; reload and try again', 'INVALID_STATUS');
      const tenant = await Tenant.findById(q.tenant).session(session);
      const before = tenant.toObject();
      applyQuote(tenant, q, { start: clock.now(), periodValue: 0, activation: 'without_payment', actor: owner });
      q.events[q.events.length - 1].note = note;
      await tenant.save({ session });
      await q.save({ session });
      await history.record({
        tenant, side: 'owner', actor: owner._id, actorEmail: owner.email, action: 'quote.activated',
        summary: `Quote ${q.number} activated by StockFlow without a payment: ${note}`,
        before, after: tenant, reference: { kind: 'Quote', id: q._id, number: q.number }, session,
      });
    }));
    return runAsSystem(() => getAny(id));
  });
}

// For the owner's summary card.
async function openCounts() {
  return runAsSystem(async () => {
    const rows = await Quote.aggregate([{ $match: { status: { $in: OPEN_QUOTE_STATUSES } } }, { $group: { _id: '$status', n: { $sum: 1 } } }]);
    return Object.fromEntries(rows.map((r) => [r._id, r.n]));
  });
}

module.exports = {
  isExpired, payable, present, buildOffer,
  listOwn, getOwn, request, accept, decline, withdraw, checkout,
  listAll, getAny, createForCompany, sendQuote, close, recordPayment, activateWithoutPayment, openCounts,
};
