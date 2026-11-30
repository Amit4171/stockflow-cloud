// Flipkart (Marketplace Seller API): sets each listing's inventory at one
// Flipkart location from StockFlow's Channel stock figure, and fetches order
// items, cancellations and returns on a timer.
//
// Modes:
//   simulated - the shared pretend shop (core/simulator.js)
//   sandbox   - Flipkart's seller API sandbox (sandbox-api.flipkart.net),
//               with sandbox app credentials from the seller API portal
//   live      - the real seller account
// See docs/integrations/flipkart.md.

const registry = require('../core/registry');
const simulator = require('../core/simulator');
const { createLiveClient } = require('./client');
const oauth = require('./oauth');

const def = registry.register({
  id: 'flipkart',
  label: 'Flipkart',
  category: 'marketplace',
  kind: 'api',
  description: 'Sets your Flipkart listings\' inventory from StockFlow and brings Flipkart order items in, reserving their stock; cancellations and returns follow.',
  modes: ['simulated', 'sandbox', 'live'],
  capabilities: ['items', 'stock_push', 'orders'],
  schedule: { items: 720, stock_push: 30, orders: 15 },
  accountLabel: null,
  credentialFields: [
    { key: 'appId', label: 'Application ID (own app)', secret: false, help: 'Only for a single-company install using your own self-access app (Seller API portal > Manage apps). Otherwise use "Connect with Flipkart".' },
    { key: 'appSecret', label: 'Application secret (own app)', help: 'Same screen. Sandbox and live apps have different IDs and secrets.' },
  ],
  // Either "Connect with Flipkart" (refresh token + StockFlow's partner app
  // from the server) or the seller's own self-access app.
  configurationNeeds({ has, mode }) {
    const ownApp = has('appId') && has('appSecret');
    if (has('refreshToken')) return ownApp || oauth.appMissing(mode).length === 0 ? [] : ['Flipkart app ID and secret'];
    if (ownApp) return [];
    return [oauth.appMissing(mode).length === 0 ? '"Connect with Flipkart", or your own app\'s ID and secret' : 'your own self-access app\'s ID and secret'];
  },
  oauth,
  settingsFields: [
    { key: 'locationId', label: 'Flipkart location ID', type: 'text', help: 'The Flipkart warehouse (LOC...) whose stock StockFlow sets and whose orders it reads. Leave empty to use each listing\'s first enabled location.' },
  ],
  defaultSettings: { stockPushEnabled: true, orderImportEnabled: true },
  allocationChannel: 'flipkart',
  orderChannel: 'flipkart',
  itemMatch: { field: 'sku', by: ['sku', 'code'] },
  // Flipkart has no "list my listings" call: StockFlow looks up its own
  // company SKUs (core/syncEngine passes them to fetchItems).
  itemLookup: 'by_sku',
  pushBatchSize: 50,
  initialOrderLookbackHours: 48,
  liveRequirements: [
    'A Flipkart seller account with API access enabled',
    'StockFlow registered as a Flipkart API partner (third-party application, redirect URL <APP_URL>/api/oauth/flipkart/callback) with its keys on the server, so the seller presses "Connect with Flipkart" - a seller\'s own self-access app may only be used in a single-company install',
    'The seller reconnects every 180 days (Flipkart\'s refresh token limit); StockFlow warns three weeks ahead',
    'Each Flipkart listing\'s seller SKU equal to the StockFlow company SKU (StockFlow can only find listings whose SKU it knows)',
    'The Flipkart location ID if the account ships from more than one location',
    'Listings fulfilled by Flipkart (FBF) are left alone - their stock is in Flipkart\'s warehouses',
  ],
  docs: 'docs/integrations/flipkart.md',
  simulator: {
    listingId: (n) => `SIM-FK-SKU-${n}`,
    orderId: (no) => String(11000000000000 + no * 101),
  },
  createClient(ctx) {
    if (ctx.mode === 'simulated') return simulator.createClient(ctx, def);
    return createLiveClient(ctx);
  },
});

module.exports = def;
