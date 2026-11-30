// Subscription billing: quotes, Razorpay checkout and verification,
// webhooks, plan changes and the GST tax invoice for each payment. The amount
// is always calculated here - nothing the browser sends is trusted as a price.

const crypto = require('node:crypto');
const { Tenant, BillingPayment, WebhookEvent, Quote } = require('../models');
const pricing = require('../config/pricing');
const env = require('../config/env');
const AppError = require('../utils/AppError');
const clock = require('../utils/clock');
const { financialYear } = require('../utils/dates');
const { runInTransaction } = require('../utils/transaction');
const { currentTenant, runAsSystem, withTenant } = require('../security/tenantContext');
const { quote, resolveSelection, addPeriod, alaCarteMonthly, selectionOf, paise } = require('./pricingService');
const entitlements = require('./entitlementService');
const priceBook = require('./priceBook');
const history = require('./historyService');
const { applyQuote } = require('./quoteTerms');
const { nextGlobalSequence } = require('../services/numberingService');
const { gateway } = require('./payments');
const audit = require('../services/auditService');
const reminders = require('./reminderService');

// ---------------------------------------------------------------------------
// How money turns into access
//
//   1. quote     - the server prices the selection (the browser never sends a price)
//   2. checkout  - we save a "created" BillingPayment and open a Razorpay order
//   3. customer pays in the Razorpay window (UPI / card / netbanking)
//   4. verify    - browser hands back the signed ids; we check the signature,
//                  ask Razorpay the payment is really captured, then activate
//   5. webhook   - Razorpay also tells us server-to-server, in case the
//                  browser closed before step 4. Activation is idempotent, so
//                  whichever arrives second is a no-op.
// ---------------------------------------------------------------------------

// Old plan ids (pro, custom) count as their renamed versions.
const planId = (p) => pricing.LEGACY_PLAN_IDS[p] || p;

const sortedJoin = (list) => [...(list || [])].sort().join();
const sameSelection = (a, b) =>
  Boolean(a && b) && planId(a.plan) === planId(b.plan) && (a.cycle || 'monthly') === (b.cycle || 'monthly')
  && (a.extraUnits || 0) === (b.extraUnits || 0)
  && (planId(a.plan) === pricing.CUSTOM_PLAN ? sortedJoin(a.modules) === sortedJoin(b.modules) : sortedJoin(a.addOns) === sortedJoin(b.addOns));

const normalise = (s) => selectionOf(resolveSelection(s));

function currentSelection(sub) {
  return { plan: sub.plan, modules: sub.modules || [], addOns: sub.addOns || [], extraUnits: sub.extraUnits || 0, cycle: sub.cycle || 'monthly' };
}

// Monthly list price today. A stored selection that today's price book can't
// price as it is (an add-on now included in the plan) is priced without it.
function monthlyNow(selection) {
  try {
    return resolveSelection(selection).monthly;
  } catch {
    return resolveSelection({ ...selection, addOns: [] }).monthly;
  }
}

// What paying for `selection` would mean for this tenant right now.
//   new       - trial / free / lapsed: a fresh period starts today
//   renewal   - same package (or the one already scheduled): extends the period
//   upgrade   - more expensive: starts today, unused days credited
//   downgrade - cheaper: nothing to pay now, switches at the next renewal
function classify(tenant, selection, now) {
  const sub = tenant.subscription;
  const ent = entitlements.evaluate(tenant, now);
  if (sub.status !== 'active' || !['active', 'past_due'].includes(ent.state)) return 'new';

  const current = currentSelection(sub);
  if (sameSelection(selection, current) || sameSelection(selection, sub.nextSelection)) return 'renewal';

  const newMonthly = monthlyNow(selection);
  const oldMonthly = monthlyNow(current);
  if (newMonthly > oldMonthly) return 'upgrade';
  if (newMonthly === oldMonthly && current.cycle === 'monthly' && selection.cycle === 'yearly') return 'upgrade';
  if (newMonthly === oldMonthly && current.cycle === selection.cycle) return 'upgrade';
  return 'downgrade';
}

// A running contract with an agreed price replaces the price book for the
// package it covers (same selection and cycle).
function contractOverride(tenant, selection, now) {
  const ent = entitlements.evaluate(tenant, now);
  const c = ent.contract;
  if (!c || c.periodPrice === null || c.periodPrice === undefined) return null;
  if (!sameSelection(selection, currentSelection(tenant.subscription))) return null;
  if (c.cycle && c.cycle !== selection.cycle) return null;
  return {
    label: `${resolveSelection(selection).name} plan · contract price${c.number ? ` (${c.number})` : ''} · ${selection.cycle === 'yearly' ? '12 months' : '1 month'}`,
    amount: paise(c.periodPrice),
  };
}

function quoteForTenant(tenant, rawSelection, now = clock.now()) {
  const selection = normalise(rawSelection);
  const kind = classify(tenant, selection, now);
  // Only an upgrade gets credit for unused days; a renewal adds a period on top.
  const forQuote = kind === 'upgrade' ? tenant : { state: tenant.state };
  const override = kind === 'downgrade' ? null : contractOverride(tenant, selection, now);
  const q = quote(selection, { tenant: forQuote, now, sellerState: env.sellerState, override });
  return { ...q, kind, contractPrice: Boolean(override), payable: selection.plan !== 'free' && kind !== 'downgrade' };
}

async function tenantForRequest() {
  return entitlements.loadTenant(currentTenant());
}

// ---- read side ----------------------------------------------------------------

function catalog() {
  const book = priceBook.current();
  const plans = book.planIds.map((id) => {
    const p = book.plans[id];
    const resolved = resolveSelection({ plan: id }, book);
    return {
      id, name: p.name, price: p.price, blurb: p.blurb, popular: Boolean(p.popular), extras: p.extras || [],
      modules: p.modules, units: p.units, users: p.users ?? null, invoicesPerMonth: p.invoicesPerMonth ?? null,
      warehouses: p.warehouses, connectors: p.connectors, available: p.available !== false,
      yearlyPrice: p.price * book.yearlyMonthsCharged,
      alaCarte: alaCarteMonthly(resolved, book),
    };
  });
  const modules = book.moduleIds.map((id) => ({ ...book.modules[id], id }));
  const next = priceBook.upcoming()[0];
  return {
    priceVersion: book.version,
    nextPriceChange: next ? { version: next.version, effectiveFrom: next.effectiveFrom } : null,
    plans,
    modules,
    custom: { id: pricing.CUSTOM_PLAN, ...book.custom },
    extraUnitPrice: book.extraUnitPrice,
    yearlyMonthsCharged: book.yearlyMonthsCharged,
    gstRate: pricing.GST_RATE,
    trialDays: pricing.TRIAL_DAYS,
    graceDays: pricing.GRACE_DAYS,
    provider: env.paymentProvider === 'razorpay' ? 'razorpay' : env.mockPaymentsEnabled ? 'mock' : 'none',
  };
}

async function overview() {
  const tenant = await tenantForRequest();
  const [usage, payments] = await Promise.all([
    entitlements.usage(),
    BillingPayment.find({ status: 'paid' }).sort({ paidAt: -1 }).limit(24).lean(),
  ]);
  return {
    company: { name: tenant.name, state: tenant.state, gstin: tenant.gstin || null },
    subscription: entitlements.evaluate(tenant),
    usage,
    payments: payments.map(publicPayment),
    provider: catalog().provider,
  };
}

function publicPayment(p) {
  return {
    _id: p._id, invoiceNumber: p.invoiceNumber, status: p.status, provider: p.provider, method: p.method, reference: p.reference,
    selection: p.selection, quote: p.quote || null, priceVersion: p.priceVersion ?? null, lines: p.lines, subtotal: p.subtotal, credit: p.credit, taxable: p.taxable, gst: p.gst, amount: p.amount,
    billedTo: p.billedTo, periodStart: p.periodStart, periodEnd: p.periodEnd, paidAt: p.paidAt, paymentId: p.paymentId,
  };
}

async function getInvoice(id) {
  const payment = await BillingPayment.findOne({ _id: id, status: 'paid' }).lean();
  if (!payment) throw AppError.notFound('Invoice');
  return {
    ...publicPayment(payment),
    seller: { name: env.sellerName, state: env.sellerState, gstin: env.sellerGstin || null },
  };
}

async function quoteFor(selection) {
  return quoteForTenant(await tenantForRequest(), selection);
}

// ---- buying -------------------------------------------------------------------

// `extraLimits` are limits on top of the plan (a running contract, or the
// limits of the quote being activated): number, -1 = unlimited.
function withLimits(pkg, extraLimits = {}) {
  const out = { ...pkg };
  for (const [k, v] of Object.entries(extraLimits || {})) {
    if (v === -1) out[k] = null;
    else if (typeof v === 'number') out[k] = v;
  }
  return out;
}

async function assertFits(selection, extraLimits) {
  let limits = extraLimits;
  if (limits === undefined) {
    // The company's running contract keeps applying after the change.
    const tenant = await tenantForRequest();
    limits = entitlements.evaluate(tenant).contract?.limits;
  }
  const problems = entitlements.usageProblems(withLimits(resolveSelection(selection), limits), await entitlements.usage());
  if (problems.length) {
    throw AppError.conflict(`That package is smaller than what you use today. First ${problems.join(' and ')}.`, 'DOWNGRADE_BLOCKED', { problems });
  }
}

// An unpaid order of this company that is still worth paying: same gateway,
// same amount, under a day old, and matching `same`.
const REUSE_ORDER_MS = 24 * 3600 * 1000;
async function openOrder(filter, gw, amount, same = () => true) {
  const recent = await BillingPayment.find({
    ...filter, status: 'created', provider: gw.name, amount,
    createdAt: { $gte: new Date(clock.now().getTime() - REUSE_ORDER_MS) },
  }).sort({ createdAt: -1 }).limit(5).lean();
  return recent.find(same) || null;
}

function checkoutResponse(gw, payment, description, user, tenant) {
  return {
    provider: gw.name,
    keyId: gw.publicKey(),
    orderId: payment.orderId,
    amount: payment.amount,
    currency: 'INR',
    description,
    prefill: { name: user.name, email: user.email },
    company: tenant.name,
    reused: true,
  };
}

async function checkout(selection, user) {
  const tenant = await tenantForRequest();
  const q = quoteForTenant(tenant, selection);
  if (q.selection.plan === 'free') throw AppError.badRequest('The free plan needs no payment - use "Switch to Free"', 'NOT_PAYABLE');
  if (q.kind === 'downgrade') throw AppError.badRequest('This is cheaper than your current plan, so it is scheduled for your next renewal instead of charged now', 'USE_SCHEDULE');
  await assertFits(q.selection);

  const gw = gateway();
  // Stage 10: a second click (or a second tab) gets the same unpaid order
  // back instead of a new one, so the same thing can't be paid for twice.
  const open = await openOrder({ quote: { $exists: false } }, gw, q.total, (p) => sameSelection(p.selection, q.selection) && p.priceVersion === q.priceVersion);
  if (open) return checkoutResponse(gw, open, `${q.package.name} plan · ${q.selection.cycle}`, user, tenant);
  const receipt = `sf_${crypto.randomBytes(6).toString('hex')}`;
  const order = await gw.createOrder({
    amount: q.total,
    receipt,
    notes: { tenant: String(tenant._id), plan: q.selection.plan, cycle: q.selection.cycle },
  });

  await BillingPayment.create({
    provider: gw.name,
    orderId: order.id,
    selection: q.selection,
    priceVersion: q.priceVersion,
    lines: q.lines,
    subtotal: q.subtotal,
    credit: q.credit,
    taxable: q.taxable,
    gst: q.gst,
    amount: q.total,
    billedTo: { name: tenant.name, state: tenant.state, gstin: tenant.gstin },
    createdBy: user._id,
  });

  return {
    provider: gw.name,
    keyId: gw.publicKey(),
    orderId: order.id,
    amount: q.total,
    currency: 'INR',
    description: `${q.package.name} plan · ${q.selection.cycle}`,
    prefill: { name: user.name, email: user.email },
    company: tenant.name,
  };
}

async function verify({ orderId, paymentId, signature }) {
  const payment = await BillingPayment.findOne({ orderId }).lean();
  if (!payment) throw AppError.notFound('Payment order');
  if (payment.status === 'paid') return publicPayment(payment); // webhook got there first

  const gw = gateway();
  if (gw.name !== payment.provider) throw AppError.badRequest('This order belongs to a different payment gateway', 'GATEWAY_MISMATCH');
  if (!gw.verifyCheckout({ orderId, paymentId, signature })) {
    throw AppError.badRequest('Payment signature did not match. If money was debited it will be confirmed automatically or refunded.', 'BAD_SIGNATURE');
  }
  const confirmed = await gw.confirmPayment(paymentId, { orderId, amount: payment.amount });
  if (!confirmed.ok) {
    throw AppError.badRequest(`Payment is not complete yet (status: ${confirmed.status}). We'll activate your plan as soon as it is.`, 'PAYMENT_NOT_CAPTURED');
  }
  return runAsSystem(() => activate(orderId, { paymentId, method: confirmed.method }));
}

// Turns a "created" payment into "paid" and applies it to the subscription.
// Safe to call twice: the status filter means only one caller wins.
async function activate(orderId, { paymentId, method, reference }) {
  const now = clock.now();
  let paidBy = null; // set only when this call is the one that marked it paid
  const result = await runInTransaction(async (session) => {
    paidBy = null;
    // 'failed' is allowed too: Razorpay lets the customer retry on the same
    // order (card declined, then UPI works). Every caller has already checked
    // the signature (and the amount, for webhooks), so a capture here is real
    // money and must never be turned away.
    const payment = await BillingPayment.findOneAndUpdate(
      { orderId, status: { $in: ['created', 'failed'] } },
      { $set: { status: 'paid', paymentId, method, reference, paidAt: now } },
      { new: true, session },
    );
    if (!payment) {
      const existing = await BillingPayment.findOne({ orderId }).session(session).lean();
      if (!existing) throw AppError.notFound('Payment order');
      if (existing.status !== 'paid') throw AppError.conflict('This payment could not be activated', 'PAYMENT_NOT_ACTIVATED'); // defensive: no other status exists today
      return publicPayment(existing);
    }

    const tenant = await Tenant.findById(payment.tenant).session(session);
    const before = tenant.toObject();
    const sub = tenant.subscription;
    const selection = payment.selection.toObject ? payment.selection.toObject() : payment.selection;

    // Stage 10: paying for an accepted quote applies its terms (selection,
    // price version, contract) and starts a fresh period today.
    if (payment.quote) {
      const q = await Quote.findOne({ _id: payment.quote, tenant: tenant._id }).session(session);
      if (!q) throw AppError.notFound('Quote');
      // A second payment for a quote that is already running (two orders
      // paid, or an old order paid late) buys one more period on top - it
      // never restarts the period the first payment paid for.
      if (q.status === 'active' && String(sub.quote || '') === String(q._id)) {
        const from = sub.currentPeriodEnd && sub.currentPeriodEnd > now ? sub.currentPeriodEnd : now;
        sub.currentPeriodEnd = addPeriod(from, sub.cycle);
        sub.periodValue = (sub.periodValue || 0) + payment.subtotal;
        await tenant.save({ session });
        const fyX = financialYear(now, env.reportTimezone);
        payment.invoiceNumber = `SF/${fyX}/${String(await nextGlobalSequence(`BILL:${fyX}`, session)).padStart(5, '0')}`;
        payment.periodStart = from;
        payment.periodEnd = sub.currentPeriodEnd;
        await payment.save({ session });
        await history.record({
          tenant, side: 'customer', actor: payment.createdBy, action: 'plan.renewed',
          summary: `Another payment for quote ${q.number} (${payment.invoiceNumber}) added one more ${sub.cycle === 'yearly' ? 'year' : 'month'}`,
          before, after: tenant, reference: { kind: 'Quote', id: q._id, number: q.number }, session,
        });
        paidBy = tenant._id;
        return publicPayment(payment.toObject());
      }
      // Paid on an order opened before the owner last revised or closed the
      // quote: the money is real, so the quote still applies, but the owner
      // is told to settle any difference.
      const changedAfter = (q.events || []).some((e) => ['revised', 'cancelled', 'rejected'].includes(e.action) && e.at > payment.createdAt);
      applyQuote(tenant, q, { start: now, periodValue: payment.subtotal, activation: payment.provider === 'offline' ? 'offline' : 'payment', payment: payment._id });
      await tenant.save({ session });
      await q.save({ session });
      const fyQ = financialYear(now, env.reportTimezone);
      payment.invoiceNumber = `SF/${fyQ}/${String(await nextGlobalSequence(`BILL:${fyQ}`, session)).padStart(5, '0')}`;
      payment.periodStart = tenant.subscription.currentPeriodStart;
      payment.periodEnd = tenant.subscription.currentPeriodEnd;
      await payment.save({ session });
      await withTenant(tenant._id, () => audit.record({
        user: payment.createdBy, action: 'billing.paid', entity: 'BillingPayment', entityId: payment._id,
        summary: `Paid ₹${(payment.amount / 100).toFixed(2)} for quote ${q.number} - ${payment.invoiceNumber}`,
        metadata: { kind: 'quote', provider: payment.provider, orderId, quote: q.number }, session,
      }));
      await history.record({
        tenant, side: payment.provider === 'offline' ? 'owner' : 'customer', actor: payment.createdBy, action: 'quote.activated',
        summary: `Quote ${q.number} activated on payment ${payment.invoiceNumber}: ${resolveSelection(selection, priceBook.byVersion(q.offer.priceVersion)).name} (${selection.cycle}) at ₹${q.offer.periodPrice} per period${changedAfter ? `. Paid ₹${(payment.amount / 100).toFixed(2)} on an order opened before the quote was last changed - check the amount` : ''}`,
        before, after: tenant, reference: { kind: 'Quote', id: q._id, number: q.number }, session,
      });
      paidBy = tenant._id;
      return publicPayment(payment.toObject());
    }

    const kind = classify(tenant.toObject(), selection, now);

    let start = now;
    let periodValue = payment.subtotal;
    if (kind === 'renewal' && sub.currentPeriodEnd) {
      if (sub.currentPeriodEnd > now) {
        // Paying early: keep the running period and add the new one on top.
        start = sub.currentPeriodStart;
        periodValue = (sub.periodValue || 0) + payment.subtotal;
      } else {
        start = sub.currentPeriodEnd; // grace days are part of the new period
      }
    }
    const extendFrom = kind === 'renewal' && sub.currentPeriodEnd > now ? sub.currentPeriodEnd : start;
    const end = addPeriod(extendFrom, selection.cycle);

    tenant.subscription.status = 'active';
    tenant.subscription.plan = selection.plan;
    tenant.subscription.modules = selection.modules || [];
    tenant.subscription.addOns = selection.addOns || [];
    // The version the amount was priced from decides what the period includes.
    tenant.subscription.priceVersion = payment.priceVersion ?? priceBook.current(now).version;
    tenant.subscription.quote = undefined;
    tenant.subscription.extraUnits = selection.extraUnits || 0;
    tenant.subscription.cycle = selection.cycle;
    tenant.subscription.currentPeriodStart = start;
    tenant.subscription.currentPeriodEnd = end;
    tenant.subscription.periodValue = periodValue;
    tenant.subscription.nextSelection = undefined;
    await tenant.save({ session });

    const fy = financialYear(now, env.reportTimezone);
    payment.invoiceNumber = `SF/${fy}/${String(await nextGlobalSequence(`BILL:${fy}`, session)).padStart(5, '0')}`;
    payment.periodStart = extendFrom;
    payment.periodEnd = end;
    await payment.save({ session });

    await withTenant(tenant._id, () => audit.record({
      user: payment.createdBy, action: 'billing.paid', entity: 'BillingPayment', entityId: payment._id,
      summary: `Paid ₹${(payment.amount / 100).toFixed(2)} for ${selection.plan} (${selection.cycle}) - ${payment.invoiceNumber}`,
      metadata: { kind, provider: payment.provider, orderId }, session,
    }));
    await history.record({
      tenant, side: payment.provider === 'offline' ? 'owner' : 'customer', actor: payment.createdBy, action: `plan.${kind}`,
      summary: `${{ new: 'Bought', renewal: 'Renewed', upgrade: 'Upgraded to', downgrade: 'Changed to' }[kind] || 'Paid for'} ${resolveSelection(selection).name} (${selection.cycle}) until ${end.toISOString().slice(0, 10)} - ${payment.invoiceNumber}`,
      before, after: tenant, reference: { kind: 'BillingPayment', id: payment._id, number: payment.invoiceNumber }, session,
    });
    paidBy = tenant._id;
    return publicPayment(payment.toObject());
  });
  // Receipt goes out once, after the money is safely recorded.
  if (paidBy) {
    const sending = reminders.inBackground(reminders.paymentReceived({ ...result, tenant: paidBy }), 'payment receipt');
    if (env.isTest) await sending; // tests look at the email right after paying
  }
  return result;
}

// Moves to something that costs nothing today: Free, or a cheaper package
// from the next renewal.
async function scheduleChange(rawSelection, user) {
  const tenant = await tenantForRequest();
  const selection = normalise(rawSelection);
  const ent = entitlements.evaluate(tenant);
  await assertFits(selection);

  const update = {};
  let message;
  if (selection.plan === 'free') {
    if (['active', 'past_due'].includes(ent.state) && tenant.subscription.status === 'active') {
      update['subscription.nextSelection'] = selection;
      message = `You keep ${ent.planName} until ${ent.currentPeriodEnd.toDateString()}, then move to Free. Nothing is deleted.`;
    } else {
      update['subscription.status'] = 'free';
      update['subscription.nextSelection'] = null;
      message = 'You are now on the Free plan.';
    }
  } else {
    if (classify(tenant, selection, clock.now()) !== 'downgrade') {
      throw AppError.badRequest('This change needs a payment - use checkout', 'USE_CHECKOUT');
    }
    update['subscription.nextSelection'] = selection;
    message = `Your plan changes to ${resolveSelection(selection).name} at your next renewal on ${ent.currentPeriodEnd.toDateString()}.`;
  }

  await runAsSystem(() => Tenant.updateOne({ _id: tenant._id }, { $set: update }));
  await audit.record({ user, action: 'billing.change', entity: 'Tenant', entityId: tenant._id, summary: message, metadata: { selection } });
  const after = await tenantForRequest();
  await history.record({ tenant: tenant._id, side: 'customer', actor: user?._id, actorEmail: user?.email, action: update['subscription.status'] === 'free' ? 'plan.free' : 'plan.scheduled', summary: message, before: tenant, after });
  return { message, subscription: entitlements.evaluate(after) };
}

async function cancelScheduledChange(user) {
  const tenant = await tenantForRequest();
  await runAsSystem(() => Tenant.updateOne({ _id: tenant._id }, { $unset: { 'subscription.nextSelection': 1 } }));
  await audit.record({ user, action: 'billing.change', entity: 'Tenant', entityId: tenant._id, summary: 'Cancelled the scheduled plan change' });
  const after = await tenantForRequest();
  if (tenant.subscription?.nextSelection?.plan) {
    await history.record({ tenant: tenant._id, side: 'customer', actor: user?._id, actorEmail: user?.email, action: 'plan.change_cancelled', summary: 'Cancelled the scheduled plan change', before: tenant, after });
  }
  return { subscription: entitlements.evaluate(after) };
}

// ---- gateway callbacks --------------------------------------------------------

async function handleWebhook(rawBody, signature, eventId) {
  const gw = gateway();
  if (!gw.verifyWebhook(rawBody, signature)) throw AppError.badRequest('Invalid webhook signature', 'BAD_SIGNATURE');

  const event = JSON.parse(rawBody.toString('utf8'));
  return runAsSystem(async () => {
    if (eventId) {
      try {
        await WebhookEvent.create({ _id: eventId, event: event.event });
      } catch (err) {
        if (err.code === 11000) return { duplicate: true };
        throw err;
      }
    }

    const entity = event.payload?.payment?.entity;
    if (!entity?.order_id) return { ignored: event.event };
    const payment = await BillingPayment.findOne({ orderId: entity.order_id }).lean();
    if (!payment) return { ignored: 'unknown order' };

    if (['payment.captured', 'order.paid'].includes(event.event)) {
      if (entity.amount !== payment.amount) return { ignored: 'amount mismatch' };
      await activate(entity.order_id, { paymentId: entity.id, method: entity.method });
      return { activated: true };
    }
    if (event.event === 'payment.failed' && payment.status === 'created') {
      await BillingPayment.updateOne({ _id: payment._id, status: 'created' }, { $set: { status: 'failed', paymentId: entity.id } });
      return { failed: true };
    }
    return { ignored: event.event };
  });
}

// The pretend checkout window (test gateway only) asks for a signed result.
function simulatePayment(orderId) {
  const gw = gateway();
  if (gw.name !== 'mock') throw AppError.notFound('Route');
  const result = gw.simulatePayment(orderId);
  if (!result) throw AppError.notFound('Payment order');
  return result;
}

// ---- platform owner: payments collected outside the gateway ---------------------

async function recordOfflinePayment(tenantId, { selection: raw, method, reference }, admin) {
  return withTenant(tenantId, async () => {
    const tenant = await tenantForRequest();
    const q = quoteForTenant(tenant, raw);
    if (!q.payable) throw AppError.badRequest('Nothing to charge for that selection', 'NOT_PAYABLE');
    const orderId = `offline_${crypto.randomBytes(7).toString('hex')}`;
    await BillingPayment.create({
      provider: 'offline', orderId, selection: q.selection, priceVersion: q.priceVersion, lines: q.lines, subtotal: q.subtotal, credit: q.credit,
      taxable: q.taxable, gst: q.gst, amount: q.total, billedTo: { name: tenant.name, state: tenant.state, gstin: tenant.gstin },
      createdBy: admin._id,
    });
    return runAsSystem(() => activate(orderId, { paymentId: null, method, reference }));
  });
}

module.exports = {
  openOrder,
  checkoutResponse,
  publicPayment, currentSelection, assertFits, withLimits,
  catalog, overview, quoteFor, quoteForTenant, classify, checkout, verify, activate, scheduleChange,
  cancelScheduledChange, handleWebhook, simulatePayment, recordOfflinePayment, getInvoice, sameSelection,
};
