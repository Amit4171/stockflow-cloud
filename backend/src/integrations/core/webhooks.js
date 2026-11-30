// Webhooks from providers: receive -> check signature -> store -> process.
//
// The address is /api/webhooks/<provider>/<webhookKey>. The HTTP request
// only finds the connection, checks the provider's signature over the exact
// bytes received, and stores the event in WebhookInbox; the work is done by
// the job queue ('integration.webhook'), with retries. See WebhookInbox.js
// for why.

const { IntegrationConnection, WebhookInbox } = require('../../models');
const { runAsSystem, withTenant } = require('../../security/tenantContext');
const { sha256 } = require('../../security/crypto');
const queue = require('../../queues');
const AppError = require('../../utils/AppError');
const clock = require('../../utils/clock');
const { runInTransaction } = require('../../utils/transaction');
const registry = require('./registry');
const connections = require('./connections');
const { buildClient } = require('./syncEngine');
const { applyOrder } = require('./orderSync');

const RAW_KEEP_BYTES = 20000;

async function findConnection(provider, key) {
  if (!registry.has(provider) || !registry.supports(provider, 'webhooks') || !/^[A-Za-z0-9_-]{16,64}$/.test(String(key || ''))) return null;
  return runAsSystem(() => IntegrationConnection.findOne({ provider, webhookKey: key }));
}

// GET handshakes some providers use when a webhook is registered (WhatsApp:
// hub.mode / hub.verify_token / hub.challenge). Returns the text to echo.
async function challenge({ provider, key, query }) {
  const conn = await findConnection(provider, key);
  if (!conn) throw AppError.notFound('Webhook address');
  return withTenant(conn.tenant, async () => {
    const client = buildClient(conn, registry.get(provider));
    const answer = client.answerChallenge ? await client.answerChallenge(query) : null;
    if (answer === null || answer === undefined) throw AppError.forbidden('Verification failed', 'WEBHOOK_VERIFY_FAILED');
    await connections.log(conn, { action: 'webhook_verify', message: 'Webhook address verified by the provider' });
    return String(answer);
  });
}

// Returns { received | duplicate | ignored }. Throws 401 on a bad signature
// (the provider will retry, and we never act on unsigned data).
async function receive({ provider, key, headers, rawBody }) {
  const conn = await findConnection(provider, key);
  if (!conn) throw AppError.notFound('Webhook address');
  return withTenant(conn.tenant, async () => {
    const def = registry.get(provider);
    // Acknowledged so the provider stops retrying, but not stored.
    if (!conn.enabled || conn.status === 'disabled') return { ignored: true, reason: 'connection switched off' };
    const client = buildClient(conn, def);
    const raw = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(String(rawBody || ''));
    if (!(await client.verifyWebhook({ headers, rawBody: raw }))) {
      await connections.log(conn, { action: 'webhook', status: 'warning', message: 'A webhook with a wrong or missing signature was refused' });
      throw new AppError(401, 'Webhook signature check failed', 'WEBHOOK_SIGNATURE_INVALID');
    }
    let body;
    try {
      body = JSON.parse(raw.toString('utf8') || '{}');
    } catch {
      throw AppError.badRequest('Webhook body is not valid JSON', 'INVALID_JSON');
    }
    const parsed = (await client.parseWebhook({ headers, body })) || {};
    const eventId = String(parsed.eventId || `sha256:${sha256(raw)}`).slice(0, 200);
    try {
      // The stored event and its processing job are written together, so a
      // crash can't leave a "received" event that nothing will process.
      await runInTransaction(async (session) => {
        const [inbox] = await WebhookInbox.create([{
          connection: conn._id,
          provider,
          eventId,
          topic: parsed.topic,
          status: parsed.ignore ? 'ignored' : 'received',
          payload: { ...parsed, raw: raw.length <= RAW_KEEP_BYTES ? body : '(body too large to keep)' },
          receivedAt: clock.now(),
        }], { session });
        if (!parsed.ignore) await queue.enqueue('integration.webhook', { inboxId: String(inbox._id) }, { tenant: conn.tenant, session });
      });
      await IntegrationConnection.updateOne({ _id: conn._id }, { $set: { 'health.lastSeenAt': clock.now() } });
      return parsed.ignore ? { ignored: true, reason: parsed.ignoreReason || 'not an event StockFlow uses' } : { received: true };
    } catch (err) {
      if (err.code === 11000) return { duplicate: true };
      throw err;
    }
  });
}

// Job handler. Safe to repeat: orders go through orderSync, which ignores
// steps already done.
async function processInbox(inboxId) {
  const inbox = await WebhookInbox.findById(inboxId);
  if (!inbox || ['processed', 'ignored'].includes(inbox.status)) return { skipped: true };
  const conn = await connections.load(inbox.connection);
  const def = registry.get(conn.provider);
  inbox.attempts += 1;
  try {
    const { orders = [] } = inbox.payload || {};
    const outcomes = [];
    for (const o of orders) outcomes.push({ externalOrderId: o.externalOrderId, ...(await applyOrder(conn, o)) });
    let custom = null;
    const client = buildClient(conn, def);
    if (client.handleWebhook) custom = await client.handleWebhook(inbox.payload, { connection: conn });
    inbox.status = 'processed';
    inbox.result = { orders: outcomes, ...(custom && { custom }) };
    inbox.error = undefined;
    inbox.processedAt = clock.now();
    await inbox.save();
    const notes = outcomes.filter((o) => o.note).map((o) => `${o.externalOrderId}: ${o.note}`);
    await connections.log(conn, {
      action: 'webhook',
      status: notes.length ? 'warning' : 'ok',
      message: `${inbox.topic || 'Event'} processed${outcomes.length ? ` - ${outcomes.map((o) => `${o.externalOrderId} ${o.outcome.replace('_', ' ')}`).join(', ')}` : ''}`.slice(0, 500),
      details: notes.length ? { notes } : undefined,
    });
    return inbox.result;
  } catch (err) {
    inbox.status = 'failed';
    inbox.error = String(err.message || err).slice(0, 1000);
    await inbox.save();
    await connections.log(conn, { action: 'webhook', status: 'error', message: `${inbox.topic || 'Event'} failed: ${inbox.error}` });
    throw err;
  }
}

async function list(conn, { status, page = 1, limit = 50 } = {}) {
  const filter = { connection: conn._id };
  if (status) filter.status = status;
  const [data, total] = await Promise.all([
    WebhookInbox.find(filter).sort({ receivedAt: -1, _id: -1 }).skip((page - 1) * limit).limit(limit).select('-payload.raw').lean(),
    WebhookInbox.countDocuments(filter),
  ]);
  return { data, pagination: { page, limit, total, pages: Math.ceil(total / limit) || 1 } };
}

async function retry(conn, inboxId, user) {
  const inbox = await runInTransaction(async (session) => {
    const row = await WebhookInbox.findOneAndUpdate(
      { _id: inboxId, connection: conn._id, status: 'failed' },
      { $set: { status: 'received' } },
      { new: true, session },
    );
    if (!row) throw AppError.notFound('Failed webhook');
    await queue.enqueue('integration.webhook', { inboxId: String(row._id) }, { tenant: conn.tenant, session });
    return row;
  });
  await connections.log(conn, { action: 'webhook_retry', message: `${inbox.topic || 'Event'} queued again`, user });
  return { queued: true };
}

module.exports = { receive, challenge, processInbox, list, retry };
