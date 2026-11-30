// Decides which customers need a reminder (trial ending, renewal due,
// overdue, trial ended) and sends each one at most once per period.

const { Tenant, User, EmailLog } = require('../models');
const env = require('../config/env');
const AppError = require('../utils/AppError');
const clock = require('../utils/clock');
const { runAsSystem } = require('../security/tenantContext');
const { quote, resolveSelection } = require('./pricingService');
const priceBook = require('./priceBook');
const { evaluate } = require('./entitlementService');
const mail = require('../notifications/mail');
const { render, LABELS } = require('../notifications/mail/templates');

const DAY = 86400000;
// A reminder about something that happened longer ago than this is not worth
// sending (e.g. the first time reminders are switched on for old accounts).
const STALE_AFTER_DAYS = 30;

// ---------------------------------------------------------------------------
// Who needs what from us today.
//
// Every customer lands in exactly one follow-up group:
//   call      - money at risk this week: payment overdue, or trial ends in <= 3 days
//   due_soon  - paid, but the period ends within 7 days
//   paid      - paid up, nothing due
//   closed    - read-only (trial or plan ran out) or suspended by us
//   trial     - on trial, more than 3 days left
//   free      - on the free plan, nothing to collect
// ---------------------------------------------------------------------------

const cancelled = (tenant) => tenant.subscription?.nextSelection?.plan === 'free';

function followUpOf(tenant, ent) {
  const days = ent.daysLeft;
  const inDays = days === 1 ? 'tomorrow' : `in ${days} days`;
  switch (ent.state) {
    case 'suspended': return { group: 'closed', reason: 'Suspended by you' };
    case 'expired':
      return tenant.subscription.status === 'trialing'
        ? { group: 'closed', reason: 'Trial ended, did not pay' }
        : { group: 'closed', reason: 'Did not renew - read-only' };
    case 'past_due': return { group: 'call', reason: `Payment overdue - read-only ${inDays}` };
    case 'trialing': return days <= 3 ? { group: 'call', reason: `Trial ends ${inDays}` } : { group: 'trial', reason: `Trial ends in ${days} days` };
    case 'active':
      if (cancelled(tenant)) return { group: 'paid', reason: 'Paid - cancelled, moves to Free at period end' };
      return days <= 7 ? { group: 'due_soon', reason: `Renewal due ${inDays}` } : { group: 'paid', reason: 'Paid up' };
    default: return { group: 'free', reason: 'Free plan' };
  }
}

// What the next payment would be (GST included, paise). Null when there is
// nothing to renew - a trial or free company picks a plan first.
function nextPaymentOf(tenant, ent) {
  const sub = tenant.subscription || {};
  if (sub.status !== 'active' || ent.state === 'free' || cancelled(tenant)) return null;
  const selection = ent.renewal || { plan: sub.plan, modules: sub.modules || [], addOns: sub.addOns || [], extraUnits: sub.extraUnits || 0, cycle: sub.cycle || 'monthly' };
  // Stage 10: priced exactly as the renewal checkout will be - the price book
  // in force, or the contract's agreed price. (Required here, not at the top:
  // billingService requires this file.)
  let q;
  try {
    q = require('./billingService').quoteForTenant(tenant, selection);
  } catch {
    q = quote(selection, { tenant: { state: tenant.state }, sellerState: env.sellerState }); // e.g. a module no longer sold
  }
  return { amount: q.total, dueOn: sub.currentPeriodEnd, planName: q.package.name, cycle: q.selection.cycle };
}

// Which automatic reminder (if any) this customer should get now. Only the
// most urgent stage counts, so a customer who is already at "1 day left" never
// gets the "3 days left" email afterwards. `anchor` is the date the stage is
// about; a new billing period means a new anchor, so reminders start over.
function dueReminder(tenant, ent, now = clock.now()) {
  const sub = tenant.subscription || {};
  const fresh = (d) => d && now - new Date(d) < STALE_AFTER_DAYS * DAY;
  switch (ent.state) {
    case 'trialing':
      if (ent.daysLeft <= 1) return { kind: 'trial_1d', anchor: sub.trialEndsAt };
      if (ent.daysLeft <= 3) return { kind: 'trial_3d', anchor: sub.trialEndsAt };
      return null;
    case 'active':
      if (cancelled(tenant)) return null;
      if (ent.daysLeft <= 1) return { kind: 'renew_1d', anchor: sub.currentPeriodEnd };
      if (ent.daysLeft <= 7) return { kind: 'renew_7d', anchor: sub.currentPeriodEnd };
      return null;
    case 'past_due':
      return { kind: ent.daysLeft <= 2 ? 'overdue_final' : 'overdue', anchor: sub.currentPeriodEnd };
    case 'expired':
      if (sub.status === 'trialing') return fresh(sub.trialEndsAt) ? { kind: 'trial_ended', anchor: sub.trialEndsAt } : null;
      return fresh(sub.currentPeriodEnd) ? { kind: 'closed', anchor: sub.currentPeriodEnd } : null;
    default:
      return null; // free, suspended
  }
}

const keyOf = (tenant, r) => `${tenant._id}:${r.kind}:${new Date(r.anchor).toISOString().slice(0, 10)}`;

// Company admins get billing emails; the sign-up email is the fallback.
async function recipientsOf(tenant) {
  const admins = await User.find({ tenant: tenant._id, role: 'admin', active: true }).select('name email').sort({ createdAt: 1 }).lean();
  const to = admins.length ? admins.map((a) => a.email) : [tenant.contactEmail];
  return { to: to.filter(Boolean), contactName: admins[0]?.name };
}

async function contextFor(tenant, ent, extra = {}) {
  const { to, contactName } = await recipientsOf(tenant);
  const next = nextPaymentOf(tenant, ent);
  const date = ent.state === 'past_due' ? ent.graceEndsAt : (ent.trialEndsAt || ent.currentPeriodEnd);
  return {
    to,
    context: {
      companyName: tenant.name, contactName, daysLeft: ent.daysLeft, date, periodEnd: tenant.subscription?.currentPeriodEnd,
      amount: next?.amount, planName: next?.planName || ent.planName, cycle: next?.cycle, ...extra,
    },
  };
}

async function sendReminder(tenant, ent, reminder, { trigger, sentBy, key }) {
  const { to, context } = await contextFor(tenant, ent);
  const { subject, text } = render(reminder.kind, context);
  return mail.send({ tenant: tenant._id, kind: reminder.kind, key, to, subject, text, trigger, sentBy });
}

// The automatic job: goes through every customer and sends whatever reminder
// is due and not sent yet. Safe to run as often as you like.
async function runReminders(now = clock.now()) {
  return runAsSystem(async () => {
    const tenants = await Tenant.find({ internal: { $ne: true } }).lean();
    const result = { checked: tenants.length, sent: 0, saved: 0, failed: 0, emails: [] };
    for (const tenant of tenants) {
      const ent = evaluate(tenant, now);
      const reminder = dueReminder(tenant, ent, now);
      if (!reminder) continue;
      const log = await sendReminder(tenant, ent, reminder, { trigger: 'auto', key: keyOf(tenant, reminder) });
      if (!log) continue; // already sent for this period
      result[log.status] = (result[log.status] || 0) + 1;
      result.emails.push({ company: tenant.name, kind: reminder.kind, status: log.status });
    }
    return result;
  });
}

// The owner's "Email reminder" button. Sends the reminder that fits the
// customer's situation right now, even if it was sent before.
async function remindNow(tenantId, owner) {
  return runAsSystem(async () => {
    const tenant = await Tenant.findById(tenantId).lean();
    if (!tenant || tenant.internal) throw AppError.notFound('Company');
    const now = clock.now();
    const ent = evaluate(tenant, now);
    // Out of the automatic window (e.g. closed months ago) - still let the
    // owner nudge them with the matching message.
    let reminder = dueReminder(tenant, ent, now);
    if (!reminder && ent.state === 'expired') reminder = { kind: tenant.subscription.status === 'trialing' ? 'trial_ended' : 'closed' };
    if (!reminder && ent.state === 'trialing') reminder = { kind: 'trial_3d' };
    if (!reminder) throw AppError.badRequest(`Nothing is due from ${tenant.name} right now`, 'NOTHING_DUE');

    // If the job has not sent this stage yet, take its key so it won't send
    // the same email again later today.
    const key = reminder.anchor ? keyOf(tenant, reminder) : undefined;
    const claimed = key && !(await EmailLog.exists({ key }));
    const log = await sendReminder(tenant, ent, reminder, { trigger: 'manual', sentBy: owner?._id, key: claimed ? key : undefined });
    if (!log) throw AppError.badRequest('This company has no email address on file', 'NO_EMAIL');
    return log;
  });
}

// ---- emails triggered by something happening --------------------------------

async function paymentReceived(payment) {
  return runAsSystem(async () => {
    const tenant = await Tenant.findById(payment.tenant).lean();
    if (!tenant) return null;
    const { to, contactName } = await recipientsOf(tenant);
    const { subject, text } = render('payment_received', {
      companyName: tenant.name, contactName, amount: payment.amount, invoiceNumber: payment.invoiceNumber,
      planName: resolveSelection(payment.selection, priceBook.byVersion(payment.priceVersion)).name, cycle: payment.selection.cycle, date: payment.periodEnd,
    });
    return mail.send({ tenant: tenant._id, kind: 'payment_received', key: `payment:${payment._id}`, to, subject, text, trigger: 'event' });
  });
}

async function welcome({ tenantId, name, email, password, sentBy }) {
  return runAsSystem(async () => {
    const tenant = await Tenant.findById(tenantId).lean();
    if (!tenant) return null;
    const kind = password ? 'login' : 'welcome';
    const { subject, text } = render(kind, { companyName: tenant.name, contactName: name, email, password });
    return mail.send({ tenant: tenant._id, kind, to: email, subject, text, trigger: password ? 'manual' : 'event', sentBy, redact: [password] });
  });
}

// Never let an email problem break the thing that triggered it (a payment, a
// sign-up). It is logged and visible on the Platform page instead.
function inBackground(promise, what) {
  return Promise.resolve(promise).catch((err) => {
    if (!env.isTest) console.error(`[mail] could not send ${what}:`, err.message);
  });
}

async function recentEmails(limit = 100) {
  return runAsSystem(async () => {
    const rows = await EmailLog.find().sort({ createdAt: -1 }).limit(limit).populate('tenant', 'name').lean();
    return rows.map((r) => ({ ...r, company: r.tenant?.name || null, tenant: r.tenant?._id || null, label: LABELS[r.kind] || r.kind }));
  });
}

// Last email per company, for the customer list.
async function lastEmailByTenant() {
  const rows = await EmailLog.aggregate([
    { $match: { tenant: { $ne: null } } },
    { $sort: { createdAt: -1 } },
    { $group: { _id: '$tenant', kind: { $first: '$kind' }, status: { $first: '$status' }, at: { $first: '$createdAt' } } },
  ]);
  return new Map(rows.map((r) => [String(r._id), { kind: r.kind, label: LABELS[r.kind] || r.kind, status: r.status, at: r.at }]));
}

module.exports = {
  followUpOf, nextPaymentOf, dueReminder, runReminders, remindNow, paymentReceived, welcome, inBackground,
  recentEmails, lastEmailByTenant,
};
