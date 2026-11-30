// What the WhatsApp screens can do with a connection: templates, the message
// log, sending one message by hand, running the automations now, retrying a
// failed message, and - in Simulated mode - making a receipt or a STOP reply
// happen.

const { WhatsAppMessage, Customer, Supplier } = require('../../models');
const AppError = require('../../utils/AppError');
const { runInTransaction } = require('../../utils/transaction');
const audit = require('../../services/auditService');
const queue = require('../../queues');
const { currentTenant } = require('../../security/tenantContext');
const registry = require('../core/registry');
const connections = require('../core/connections');
const webhooks = require('../core/webhooks');
const { settingsOf } = require('../core/syncEngine');
const messages = require('./messages');
const automations = require('./automations');
const simulator = require('./simulator');
const { normalizeNumber, displayNumber } = require('./contacts');

const load = (id) => connections.load(id, 'whatsapp');

function assertUsable(conn) {
  if (!conn.enabled) throw AppError.conflict('This connection is switched off', 'CONNECTION_DISABLED');
  if (conn.status !== 'connected') throw AppError.conflict('Finish setting up the connection and pass "Test connection" first', 'NOT_CONNECTED');
}

async function templates(id) {
  const conn = await load(id);
  return messages.listTemplates(conn._id);
}

async function syncTemplates(id, user) {
  const conn = await load(id);
  if (!conn.enabled) throw AppError.conflict('This connection is switched off', 'CONNECTION_DISABLED');
  if (!connections.configuration(conn).ready) throw AppError.conflict('Add the missing credentials first', 'PENDING_CONFIGURATION', { missing: connections.configuration(conn).missing });
  const res = await messages.syncTemplates(conn, user);
  return { ...res, templates: await messages.listTemplates(conn._id) };
}

async function messageLog(id, query) {
  const conn = await load(id);
  const [page, use] = await Promise.all([messages.listMessages({ ...query, connection: String(conn._id) }), messages.usage()]);
  return { ...page, usage: use };
}

// One message by hand: to a customer or supplier (who must have opted in),
// or to any number as a test of a template.
async function send(id, body, user) {
  const conn = await load(id);
  assertUsable(conn);
  const language = body.language || settingsOf(conn, registry.get('whatsapp')).language;
  const tpl = await messages.assertTemplate(conn, body.template, language);
  const variables = body.variables || [];
  if (variables.length !== tpl.variableCount) throw AppError.badRequest(`"${tpl.name}" needs ${tpl.variableCount} value${tpl.variableCount === 1 ? '' : 's'}, ${variables.length} given`, 'TEMPLATE_VALUES');

  let target;
  if (body.customer || body.supplier) {
    const [Model, kind] = body.customer ? [Customer, 'customer'] : [Supplier, 'supplier'];
    const person = await Model.findById(body.customer || body.supplier).select('code name whatsapp').lean();
    if (!person) throw AppError.notFound(kind === 'customer' ? 'Customer' : 'Supplier');
    if (!person.whatsapp?.number) throw AppError.badRequest(`${person.name} has no WhatsApp number`, 'WHATSAPP_NUMBER_REQUIRED');
    if (!person.whatsapp.optIn) throw AppError.conflict(`${person.name} has not agreed to WhatsApp messages. Record their opt-in on their record first.`, 'NO_OPT_IN');
    target = { to: person.whatsapp.number, contact: { kind, id: person._id, name: person.name }, purpose: 'manual' };
  } else {
    const to = normalizeNumber(body.to);
    if (!to) throw AppError.badRequest('Enter a WhatsApp number with country code, e.g. +91 98765 43210', 'INVALID_WHATSAPP_NUMBER');
    target = { to, contact: { kind: 'manual', name: displayNumber(to) }, purpose: 'test' };
  }
  const { message } = await messages.queueMessage({
    conn, ...target, template: tpl.name, language, variables, createdBy: user?._id,
  });
  if (message.status === 'skipped') throw AppError.conflict(message.skipReason, 'MESSAGE_NOT_SENT', { messageId: message._id });
  await audit.record({ user, action: 'whatsapp.send', entity: 'WhatsAppMessage', entityId: message._id, summary: `WhatsApp "${tpl.name}" queued to ${target.contact.name}` });
  return message;
}

async function runNow(id, user) {
  const conn = await load(id);
  assertUsable(conn);
  const res = await automations.run(conn._id, undefined, { anyHour: true });
  await connections.log(conn, { action: 'automations', message: `Automations run by hand: ${res.reminders} reminder(s), ${res.lowStock} stock alert(s), ${res.dispatch} dispatch notice(s) queued`, count: res.reminders + res.lowStock + res.dispatch, user });
  return res;
}

async function retry(id, messageId, user) {
  const conn = await load(id);
  assertUsable(conn);
  // Status and job change together, so a crash can't strand a "queued" row.
  const msg = await runInTransaction(async (session) => {
    const row = await WhatsAppMessage.findOneAndUpdate(
      { _id: messageId, connection: conn._id, status: 'failed', waMessageId: { $exists: false } },
      { $set: { status: 'queued' }, $unset: { error: 1, failedAt: 1 } },
      { new: true, session },
    );
    if (!row) throw AppError.notFound('Failed message (only messages that never reached WhatsApp can be sent again)');
    await queue.enqueue(messages.SEND_JOB, { messageId: String(row._id) }, { tenant: currentTenant(), dedupeKey: `${messages.SEND_JOB}:${row._id}`, maxAttempts: messages.SEND_ATTEMPTS, session });
    return row;
  });
  await connections.log(conn, { action: 'message', message: `Message to ${displayNumber(msg.to)} queued again`, user });
  return msg;
}

// Simulated mode: what Meta would report next, sent as a signed webhook
// through the public receiver, like the real thing.
async function simulate(id, messageId, event, user) {
  const conn = await load(id);
  if (conn.mode !== 'simulated') throw AppError.conflict('Receipts can only be made up in Simulated mode', 'SIMULATED_ONLY');
  assertUsable(conn);
  const msg = await WhatsAppMessage.findOne({ _id: messageId, connection: conn._id }).lean();
  if (!msg) throw AppError.notFound('Message');
  if (event !== 'reply_stop' && !msg.waMessageId) throw AppError.conflict('This message has not been sent yet, so there is nothing to report on', 'NOT_SENT');
  const request = simulator.webhookFor(conn._id, event, msg);
  const receipt = await webhooks.receive({ provider: 'whatsapp', key: conn.webhookKey, ...request });
  await connections.log(conn, { action: 'simulator', message: `Simulated WhatsApp: ${event.replace('_', ' ')} for the message to ${displayNumber(msg.to)} (sent as a webhook)`, user });
  return { event, receipt };
}

module.exports = {
  templates, syncTemplates, messageLog, send, runNow, retry, simulate,
};
