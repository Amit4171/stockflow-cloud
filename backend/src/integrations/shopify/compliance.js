// Shopify's mandatory privacy (compliance) webhooks. Every app distributed to
// more than one store - which "Connect with Shopify" makes StockFlow - must
// answer them; Shopify checks this during App Store review.
//
// They are app-wide, not per store: the same address is entered once in the
// app's configuration (Dev Dashboard > app > Versions, "Compliance webhooks"):
//     <APP_URL>/api/webhooks/shopify/compliance
// and signed with the app secret (SHOPIFY_API_SECRET) in X-Shopify-Hmac-Sha256.
//
// What StockFlow holds about a store's customers: the raw order webhooks
// (names, emails, addresses - removed automatically after 30 days) and a
// customer name on channel orders. Stock movements carry no personal data.
//
//   customers/redact        remove that customer's orders from stored webhook
//                           bodies and clear the customer name on those orders
//   shop/redact             (48 hours after uninstall) delete the store's
//                           webhook bodies, listings, mapping and credentials,
//                           and clear customer names on its orders. Order and
//                           stock history stay: they are the tenant's own records.
//   customers/data_request  recorded on each connection with a summary of what
//                           is held, for the operator to send to the store owner
//                           (Shopify expects that within 30 days)

const crypto = require('crypto');
const env = require('../../config/env');
const { safeEqual } = require('../../security/crypto');
const { runAsSystem, withTenant } = require('../../security/tenantContext');
const { IntegrationConnection, WebhookInbox, ChannelOrder, ExternalItem, ExternalItemLink } = require('../../models');
const connections = require('../core/connections');
const audit = require('../../services/auditService');
const logger = require('../../utils/logger');

const TOPICS = ['customers/data_request', 'customers/redact', 'shop/redact'];
const CHANNEL = 'shopify';

function verify(headers, rawBody) {
  const given = headers['x-shopify-hmac-sha256'];
  if (!env.shopifyApiSecret || !given || !Buffer.isBuffer(rawBody)) return false;
  const expected = crypto.createHmac('sha256', env.shopifyApiSecret).update(rawBody).digest('base64');
  return safeEqual(String(given), expected);
}

// Shopify sends order ids as numbers; StockFlow keeps them as strings.
const orderIds = (body) => (body.orders_to_redact || body.orders_requested || []).map(String);

async function customersRedact(conn, body) {
  const ids = orderIds(body);
  if (!ids.length) return { webhooks: 0, orders: 0 };
  const numeric = ids.map(Number).filter(Number.isFinite);
  const hooks = await WebhookInbox.updateMany(
    { connection: conn._id, $or: [{ 'payload.id': { $in: numeric } }, { 'payload.id': { $in: ids } }] },
    { $unset: { payload: 1 }, $set: { result: { redacted: 'customers/redact' } } },
  );
  const orders = await ChannelOrder.updateMany({ channel: CHANNEL, externalOrderId: { $in: ids }, customerName: { $exists: true } }, { $unset: { customerName: 1 } });
  return { webhooks: hooks.modifiedCount, orders: orders.modifiedCount };
}

async function shopRedact(conn) {
  const [hooks, items] = await Promise.all([
    WebhookInbox.deleteMany({ connection: conn._id }),
    ExternalItem.deleteMany({ connection: conn._id }),
    ExternalItemLink.deleteMany({ connection: conn._id }),
  ]);
  const orders = await ChannelOrder.updateMany({ channel: CHANNEL, unit: { $in: conn.units }, customerName: { $exists: true } }, { $unset: { customerName: 1 } });
  conn.credentials = {};
  conn.oauth = undefined;
  conn.enabled = false;
  await conn.save();
  return { webhooks: hooks.deletedCount, listings: items.deletedCount, orders: orders.modifiedCount };
}

async function dataRequest(conn, body) {
  const ids = orderIds(body);
  const orders = ids.length ? await ChannelOrder.countDocuments({ channel: CHANNEL, externalOrderId: { $in: ids }, customerName: { $exists: true } }) : 0;
  const numeric = ids.map(Number).filter(Number.isFinite);
  const hooks = ids.length ? await WebhookInbox.countDocuments({ connection: conn._id, 'payload.id': { $in: numeric } }) : 0;
  return { orders, webhooks: hooks };
}

const HANDLERS = { 'customers/redact': customersRedact, 'shop/redact': shopRedact, 'customers/data_request': dataRequest };

function describe(topic, body, out) {
  const who = body.customer?.id ? `customer ${body.customer.id}` : 'the store';
  if (topic === 'customers/redact') return `Shopify asked to erase ${who}: removed from ${out.webhooks} stored webhook(s), name cleared on ${out.orders} order(s)`;
  if (topic === 'shop/redact') return `Shopify asked to erase the store's data: ${out.webhooks} webhook(s) and ${out.listings} listing(s) deleted, credentials removed, names cleared on ${out.orders} order(s)`;
  return `Shopify asked what StockFlow holds about ${who} (orders ${orderIds(body).join(', ') || 'none listed'}): a customer name on ${out.orders} order(s) and ${out.webhooks} stored webhook(s). Send this to the store owner within 30 days`;
}

// Returns { status, body } for the HTTP answer.
async function receive({ headers, rawBody }) {
  if (!verify(headers, rawBody)) return { status: 401, body: { error: 'invalid signature' } };
  const topic = String(headers['x-shopify-topic'] || '');
  let body;
  try {
    body = JSON.parse(rawBody.toString('utf8'));
  } catch {
    return { status: 400, body: { error: 'invalid JSON' } };
  }
  if (!TOPICS.includes(topic)) return { status: 200, body: { ignored: true } };
  const shop = String(body.shop_domain || '').toLowerCase();
  const conns = shop ? await runAsSystem(() => IntegrationConnection.find({ provider: 'shopify', 'external.account': shop })) : [];
  for (const conn of conns) {
    await withTenant(conn.tenant, async () => {
      const out = await HANDLERS[topic](conn, body);
      const message = describe(topic, body, out);
      await connections.log(conn, { action: 'privacy', status: topic === 'customers/data_request' ? 'warning' : 'ok', message });
      await audit.record({ action: `integration.privacy.${topic.replace('/', '_')}`, entity: 'IntegrationConnection', entityId: conn._id, summary: message, metadata: { shop, topic, ...out } });
    });
  }
  if (topic === 'customers/data_request') logger.warn('Shopify customer data request - answer the store owner', { shop, connections: conns.length });
  return { status: 200, body: { received: true, connections: conns.length } };
}

module.exports = { receive, verify, TOPICS };
