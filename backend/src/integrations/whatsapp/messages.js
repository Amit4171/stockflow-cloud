// WhatsApp messages: queue, send, follow what happened to them.
//
//   queueMessage()  creates the WhatsAppMessage row after every check
//                   (plan, consent, template, monthly allowance) and queues
//                   'whatsapp.send'. A check that fails leaves a `skipped`
//                   row with the reason, so the screen can say why a
//                   customer did not get a message.
//   sendQueued()    the job: sends one row through the connection's client
//                   (simulated or Meta) and records the WhatsApp message id.
//   applyWebhook()  delivery / read / failed statuses from Meta, and
//                   "STOP" replies, which record the contact's opt-out.

const mongoose = require('mongoose');
const {
  IntegrationConnection, WhatsAppMessage, WhatsAppTemplate, Customer, Supplier, Tenant,
} = require('../../models');
const queue = require('../../queues');
const clock = require('../../utils/clock');
const AppError = require('../../utils/AppError');
const { paginate } = require('../../utils/pagination');
const { runInTransaction } = require('../../utils/transaction');
const { currentTenant } = require('../../security/tenantContext');
const entitlements = require('../../billing/entitlementService');
const audit = require('../../services/auditService');
const registry = require('../core/registry');
const connections = require('../core/connections');
const { buildClient } = require('../core/syncEngine');

const SEND_JOB = 'whatsapp.send';
const SEND_ATTEMPTS = 5;
// A status only moves forward; "failed" can follow sent/delivered but not read.
const RANK = { queued: 0, sending: 1, sent: 2, delivered: 3, read: 4 };

// The calendar month in India time, as [start, end) in UTC.
function monthRange(now = clock.now()) {
  const ist = new Date(now.getTime() + 330 * 60 * 1000);
  const start = new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), 1) - 330 * 60 * 1000);
  const end = new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth() + 1, 1) - 330 * 60 * 1000);
  return { start, end };
}

async function usage() {
  const ent = await entitlements.forCurrentTenant();
  const { start, end } = monthRange();
  const used = await WhatsAppMessage.countDocuments({ createdAt: { $gte: start, $lt: end }, status: { $ne: 'skipped' } });
  return { used, allowance: ent.limits.whatsappMessagesPerMonth || 0, inPlan: ent.modules.includes('whatsapp'), monthStart: start };
}

// The connected WhatsApp connection that handles a unit, if any.
async function connectionForUnit(unit) {
  return IntegrationConnection.findOne({ provider: 'whatsapp', enabled: true, status: 'connected', units: unit }).sort({ createdAt: 1 });
}

async function companyName() {
  const t = await Tenant.findById(currentTenant()).select('name').lean();
  return t?.name || 'us';
}

// Why this message cannot go out, or null. `template` is the stored row.
function problemWith({ inPlan, allowance, used, template, consent }) {
  if (!inPlan) return 'WhatsApp automation is not part of the current plan';
  if (consent === false) return 'This contact has not agreed to WhatsApp messages (no opt-in recorded)';
  if (!template) return 'The template is not on this number\'s approved list - sync templates or pick another';
  if (template.status !== 'APPROVED') return `Template "${template.name}" is ${String(template.status).toLowerCase()} at Meta, not approved`;
  if (used >= allowance) return `This month's WhatsApp allowance (${allowance} messages) is used up`;
  return null;
}

// Creates the row and queues the send. `consent` is false when the contact
// has not opted in (the row is then kept as skipped, for the record).
// Returns { message, created }; with a dedupeKey already used, the existing
// row and created: false.
async function queueMessage({
  conn, purpose, to, contact, template, language, variables = [], related, createdBy, dedupeKey, consent = true,
}) {
  if (dedupeKey) {
    const existing = await WhatsAppMessage.findOne({ dedupeKey });
    if (existing) return { message: existing, created: false };
  }
  const [use, tpl] = await Promise.all([
    usage(),
    WhatsAppTemplate.findOne({ connection: conn._id, name: template, language, active: true }).lean(),
  ]);
  const problem = problemWith({ ...use, template: tpl, consent });
  const row = {
    connection: conn._id,
    purpose,
    to,
    contact,
    template: { name: template, language },
    variables: variables.map((v) => String(v ?? '').slice(0, 1024)),
    related,
    createdBy,
    dedupeKey,
    ...(problem ? { status: 'skipped', skipReason: problem } : { status: 'queued' }),
  };
  if (!problem && tpl.variableCount !== row.variables.length) {
    Object.assign(row, { status: 'skipped', skipReason: `Template "${template}" expects ${tpl.variableCount} values, StockFlow has ${row.variables.length} for this message` });
  }
  // The row and its send job are written together: a crash in between must
  // not leave a "queued" message that no job will ever send.
  let msg;
  try {
    msg = await runInTransaction(async (session) => {
      const [created] = await WhatsAppMessage.create([row], { session });
      if (created.status === 'queued') {
        await queue.enqueue(SEND_JOB, { messageId: String(created._id) }, { tenant: currentTenant(), dedupeKey: `${SEND_JOB}:${created._id}`, maxAttempts: SEND_ATTEMPTS, session });
      }
      return created;
    });
  } catch (err) {
    if (err.code === 11000 && dedupeKey) return { message: await WhatsAppMessage.findOne({ dedupeKey }), created: false };
    throw err;
  }
  return { message: msg, created: true };
}

// Job handler. Safe to repeat: a row that already left is not sent again.
async function sendQueued(messageId, job = {}) {
  const msg = await WhatsAppMessage.findOne({ _id: messageId, status: { $in: ['queued', 'sending'] } });
  if (!msg) return { skipped: true };
  const conn = await IntegrationConnection.findById(msg.connection);
  const fail = async (code, message) => {
    Object.assign(msg, { status: 'failed', failedAt: clock.now(), error: { code, message: String(message).slice(0, 500) } });
    await msg.save();
    return { failed: true, code };
  };
  if (!conn || !conn.enabled) return fail('CONNECTION_OFF', 'The WhatsApp connection was switched off or removed before the message left');
  // Consent is checked again here: the contact may have opted out (or their
  // number changed) between queueing and sending.
  const Contact = { customer: Customer, supplier: Supplier }[msg.contact?.kind];
  if (Contact && msg.contact.id) {
    const person = await Contact.findById(msg.contact.id).select('whatsapp').lean();
    if (!person?.whatsapp?.optIn || person.whatsapp.number !== msg.to) {
      Object.assign(msg, { status: 'skipped', skipReason: 'The contact opted out or changed their WhatsApp number before the message left' });
      await msg.save();
      return { skipped: true };
    }
  }
  msg.status = 'sending';
  msg.attempts += 1;
  await msg.save();
  try {
    const client = buildClient(conn, registry.get('whatsapp'));
    const sent = await client.sendTemplate({ to: msg.to, template: msg.template.name, language: msg.template.language, variables: msg.variables });
    Object.assign(msg, { status: 'sent', waMessageId: sent.id, sentAt: clock.now(), error: undefined });
    await msg.save();
    await connections.markSuccess(conn);
    return { sent: true, waMessageId: sent.id };
  } catch (err) {
    const last = (job.attempts || 1) >= (job.maxAttempts || SEND_ATTEMPTS);
    if (err.retryable && !last) {
      msg.status = 'queued';
      msg.error = { code: err.code, message: String(err.message).slice(0, 500) };
      await msg.save();
      throw err; // the queue tries again later
    }
    await fail(err.code || 'SEND_FAILED', err.message);
    // A refused token stops every message, so the connection shows the
    // error; a bad number or template is that message's problem only.
    if (err.auth) {
      await connections.markFailure(conn, err.message);
      await IntegrationConnection.updateOne({ _id: conn._id }, { $set: { status: 'error' } });
    }
    await connections.log(conn, { action: 'message', status: 'error', message: `WhatsApp message to ${msg.to} failed: ${err.message}`.slice(0, 500) });
    return { failed: true, code: err.code };
  }
}

// A webhook from Meta (or the simulator), already verified and stored.
async function applyWebhook(conn, { statuses = [], inbound = [] } = {}) {
  let updated = 0;
  for (const s of statuses) {
    if (!s.id || !['sent', 'delivered', 'read', 'failed'].includes(s.status)) continue;
    const msg = await WhatsAppMessage.findOne({ connection: conn._id, waMessageId: s.id });
    if (!msg) continue;
    const at = s.at ? new Date(s.at) : clock.now();
    if (s.status === 'failed') {
      if (msg.status === 'read' || msg.status === 'failed') continue;
      Object.assign(msg, { status: 'failed', failedAt: at, error: s.error || { code: 'FAILED', message: 'WhatsApp could not deliver the message' } });
    } else {
      if (msg.status === 'failed' || RANK[s.status] <= (RANK[msg.status] ?? -1)) continue;
      msg.status = s.status;
      if (s.status === 'delivered') msg.deliveredAt = at;
      if (s.status === 'read') {
        msg.readAt = at;
        if (!msg.deliveredAt) msg.deliveredAt = at;
      }
    }
    await msg.save();
    updated += 1;
  }
  let optedOut = 0;
  for (const m of inbound) {
    if (!m.optOut || !m.from) continue;
    for (const [Model, label] of [[Customer, 'customer'], [Supplier, 'supplier']]) {
      const people = await Model.find({ 'whatsapp.number': m.from, 'whatsapp.optIn': true }).select('code name').lean();
      for (const p of people) {
        // Conditional, so a repeated STOP is recorded once.
        const res = await Model.updateOne({ _id: p._id, 'whatsapp.optIn': true }, { $set: { 'whatsapp.optIn': false, 'whatsapp.optedOutAt': clock.now() } });
        if (!res.modifiedCount) continue;
        await audit.record({ action: `${label}.whatsapp_opt_out`, entity: label === 'customer' ? 'Customer' : 'Supplier', entityId: p._id, summary: `${p.code} ${p.name} replied STOP on WhatsApp - opt-out recorded` });
        optedOut += 1;
      }
    }
  }
  if (optedOut) await connections.log(conn, { action: 'message', status: 'warning', message: `${optedOut} contact${optedOut > 1 ? 's' : ''} replied STOP; no more WhatsApp messages will be sent to them`, count: optedOut });
  return { statusesApplied: updated, optedOut };
}

// ---- reading, for the screens ----

async function listMessages(query = {}) {
  const filter = {};
  if (query.connection) filter.connection = new mongoose.Types.ObjectId(query.connection);
  if (query.status) filter.status = query.status;
  if (query.purpose) filter.purpose = query.purpose;
  if (query.search) filter.$or = [{ to: { $regex: String(query.search).replace(/\D/g, '') || '^$' } }, { 'contact.name': { $regex: escape(query.search), $options: 'i' } }, { 'related.number': { $regex: escape(query.search), $options: 'i' } }];
  const page = await paginate(WhatsAppMessage, filter, query, { sort: { createdAt: -1, _id: -1 } });
  const counts = Object.fromEntries((await WhatsAppMessage.aggregate([{ $match: { ...(filter.connection && { connection: filter.connection }) } }, { $group: { _id: '$status', n: { $sum: 1 } } }])).map((c) => [c._id, c.n]));
  return { ...page, counts };
}
const escape = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

async function listTemplates(connectionId) {
  return WhatsAppTemplate.find({ connection: connectionId, active: true }).sort({ status: 1, name: 1 }).lean();
}

// Reads the approved templates from Meta (or the simulator) into
// WhatsAppTemplate. Templates no longer on the list are kept but marked
// inactive, so old messages still show what they used.
async function syncTemplates(conn, user) {
  const client = buildClient(conn, registry.get('whatsapp'));
  const list = await client.fetchTemplates();
  const now = clock.now();
  for (const t of list) {
    await WhatsAppTemplate.updateOne(
      { connection: conn._id, name: t.name, language: t.language },
      { $set: { category: t.category, status: t.status, body: t.body, variableCount: t.variableCount, lastSyncedAt: now, active: true } },
      { upsert: true },
    );
  }
  await WhatsAppTemplate.updateMany({ connection: conn._id, lastSyncedAt: { $lt: now } }, { $set: { active: false } });
  const approved = list.filter((t) => t.status === 'APPROVED').length;
  await connections.log(conn, { action: 'templates', message: `${list.length} templates read from WhatsApp; ${approved} approved`, count: list.length, user });
  return { count: list.length, approved };
}

function assertTemplate(conn, name, language) {
  return WhatsAppTemplate.findOne({ connection: conn._id, name, language, active: true }).lean().then((t) => {
    if (!t) throw AppError.badRequest(`Template "${name}" (${language}) is not on this number's list. Press "Sync templates" first.`, 'TEMPLATE_UNKNOWN');
    if (t.status !== 'APPROVED') throw AppError.badRequest(`Template "${name}" is ${String(t.status).toLowerCase()} at Meta; only approved templates can be sent`, 'TEMPLATE_NOT_APPROVED');
    return t;
  });
}

module.exports = {
  SEND_JOB, SEND_ATTEMPTS, monthRange, usage, connectionForUnit, companyName, queueMessage, sendQueued, applyWebhook, listMessages, listTemplates, syncTemplates, assertTemplate,
};
