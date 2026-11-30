// Shopify: keeps each variant's "available" stock at one Shopify location in
// step with StockFlow's Channel stock figure, and brings orders in (webhooks
// for speed, a timed fetch as the safety net).
//
// Modes:
//   simulated - the shared pretend shop (core/simulator.js), with Shopify-
//               shaped ids and webhooks, so the real webhook parser runs
//   sandbox   - a Shopify development store (free from the Dev Dashboard);
//               same API as live, no real customers
//   live      - the real store
// See docs/integrations/shopify.md for set-up.

const crypto = require('crypto');
const registry = require('../core/registry');
const simulator = require('../core/simulator');
const env = require('../../config/env');
const { createLiveClient, webhookHandlers, sign } = require('./client');
const oauth = require('./oauth');

const SIM_DOMAIN = 'stockflow-simulated.myshopify.com';
const legacyId = (gid) => Number(String(gid || '').split('/').pop()) || null;

// Writes a simulated event the way Shopify would send it (REST-shaped order
// JSON, X-Shopify-* headers, HMAC with the connection's simulator secret).
function encodeWebhook({ topic, order }, secret) {
  const shopifyTopic = { 'orders/create': 'orders/create', 'orders/fulfilled': 'orders/fulfilled', 'orders/cancelled': 'orders/cancelled' }[topic] || 'orders/updated';
  const lines = order.lines.map((l, i) => ({ id: i + 1, sku: l.sku, quantity: l.quantity, variant_id: legacyId(l.externalId), price: String(l.unitPrice ?? 0) }));
  const body = Buffer.from(JSON.stringify({
    id: Number(order.externalOrderId),
    admin_graphql_api_id: `gid://shopify/Order/${order.externalOrderId}`,
    name: `#${Number(order.externalOrderId) - 6000000000}`,
    created_at: order.placedAt,
    updated_at: order.updatedAt,
    cancelled_at: order.status === 'cancelled' ? order.updatedAt : null,
    fulfillment_status: ['shipped', 'returned'].includes(order.status) ? 'fulfilled' : null,
    line_items: lines,
    refunds: order.status === 'returned'
      ? [{ refund_line_items: lines.map((l) => ({ quantity: l.quantity, restock_type: 'return', line_item: { sku: l.sku, variant_id: l.variant_id } })) }]
      : [],
  }));
  return {
    headers: {
      'content-type': 'application/json',
      'x-shopify-topic': shopifyTopic,
      'x-shopify-shop-domain': SIM_DOMAIN,
      'x-shopify-webhook-id': crypto.createHash('sha256').update(`${shopifyTopic}:${order.externalOrderId}:${order.updatedAt}`).digest('hex').slice(0, 32),
      'x-shopify-hmac-sha256': sign(body, secret),
    },
    rawBody: body,
  };
}

const def = registry.register({
  id: 'shopify',
  label: 'Shopify',
  category: 'storefront',
  kind: 'api',
  description: 'Keeps each variant\'s available stock in your Shopify store in step with StockFlow and brings Shopify orders in, reserving their stock.',
  modes: ['simulated', 'sandbox', 'live'],
  capabilities: ['items', 'stock_push', 'orders', 'webhooks'],
  schedule: { items: 360, stock_push: 30, orders: 15 },
  accountLabel: 'Shop domain (my-store.myshopify.com)',
  credentialFields: [
    { key: 'clientId', label: 'Client ID', secret: false, help: 'Only when using your own app instead of "Connect with Shopify": Dev Dashboard > your app > Settings.' },
    { key: 'clientSecret', label: 'Client secret', help: 'Same screen. Also signs the webhooks, so it is needed even with an access token from your own app.' },
    { key: 'accessToken', label: 'Admin API access token', help: 'Filled in by "Connect with Shopify". For an older custom app made in the store admin, its token (starts with shpat_).' },
  ],
  // Either StockFlow's app (accessToken from "Connect with Shopify", webhooks
  // signed with SHOPIFY_API_SECRET) or the store's own app.
  configurationNeeds({ has }) {
    if (!has('accessToken') && !(has('clientId') && has('clientSecret'))) {
      return [oauth.appMissing().length === 0 ? '"Connect with Shopify", or your own app\'s Client ID and Client secret' : 'your own app\'s Client ID and Client secret'];
    }
    if (!has('clientSecret') && !env.shopifyApiSecret) return ['Client secret (Shopify signs webhooks with it)'];
    return [];
  },
  oauth,
  settingsFields: [
    { key: 'locationName', label: 'Location name', type: 'text', help: 'The Shopify location whose stock StockFlow sets. Needed only when the store has more than one.' },
  ],
  defaultSettings: { stockPushEnabled: true, orderImportEnabled: true },
  allocationChannel: 'shopify',
  orderChannel: 'shopify',
  itemMatch: { field: 'sku', by: ['sku', 'code'] },
  pushBatchSize: 100,
  initialOrderLookbackHours: 48,
  liveRequirements: [
    'Either: StockFlow\'s own Shopify app set up on the server (SHOPIFY_API_KEY, SHOPIFY_API_SECRET), so the merchant just presses "Connect with Shopify" - or: an app the merchant creates in the Dev Dashboard for their own store',
    'Access scopes: read_products, read_inventory, write_inventory, read_locations, read_orders',
    'Protected customer data access (level 1) requested for the app - Shopify requires it for order data and order webhooks',
    'The shop\'s myshopify.com domain saved here, then the app approved on the store ("Connect with Shopify"), or the own app\'s Client ID and Client secret saved here',
    'For StockFlow\'s own app: its redirect URL <APP_URL>/api/oauth/shopify/callback and compliance webhook address <APP_URL>/api/webhooks/shopify/compliance entered in the app\'s configuration',
    'Each Shopify variant has a SKU equal to the StockFlow company SKU (or is mapped by hand), and "Track quantity" is on',
    'StockFlow reachable from the internet over HTTPS (APP_URL), so Shopify can deliver webhooks',
  ],
  docs: 'docs/integrations/shopify.md',
  simulator: {
    listingId: (n) => `gid://shopify/ProductVariant/${46000000000 + n}`,
    orderId: (no) => String(6000000000 + no),
    encodeWebhook,
  },
  createClient(ctx) {
    if (ctx.mode === 'simulated') return simulator.createClient(ctx, def, webhookHandlers(simulator.secretFor(ctx.connectionId)));
    return createLiveClient(ctx);
  },
});

module.exports = def;
