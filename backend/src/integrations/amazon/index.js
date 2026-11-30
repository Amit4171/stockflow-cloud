// Amazon (Selling Partner API): sets each merchant-fulfilled listing's
// quantity from StockFlow's Channel stock figure, and fetches merchant-
// fulfilled orders on a timer, reserving their stock.
//
// Modes:
//   simulated - the shared pretend shop (core/simulator.js)
//   sandbox   - Amazon's static SP-API sandbox (canned answers; proves the
//               credentials and plumbing)
//   live      - the real seller account
// Orders arrive by fetch only: Amazon's notifications go to SQS/EventBridge,
// not to a web address. See docs/integrations/amazon.md.

const registry = require('../core/registry');
const simulator = require('../core/simulator');
const env = require('../../config/env');
const { createLiveClient, MARKETPLACES } = require('./client');
const oauth = require('./oauth');

const def = registry.register({
  id: 'amazon',
  label: 'Amazon',
  category: 'marketplace',
  kind: 'api',
  description: 'Sets the quantity of your merchant-fulfilled Amazon listings from StockFlow and brings Amazon orders in, reserving their stock.',
  modes: ['simulated', 'sandbox', 'live'],
  capabilities: ['items', 'stock_push', 'orders'],
  schedule: { items: 720, stock_push: 30, orders: 15 },
  accountLabel: 'Seller ID (merchant token)',
  credentialFields: [
    { key: 'lwaClientId', label: 'LWA client ID', secret: false, help: 'Only with your own private SP-API app: Solution Provider Portal > your app > Login with Amazon credentials.' },
    { key: 'lwaClientSecret', label: 'LWA client secret', help: 'Same screen. Amazon makes you rotate it every 180 days.' },
    { key: 'refreshToken', label: 'Refresh token', help: 'Filled in by "Connect with Amazon". With your own private app: from self-authorising it (starts with Atzr|).' },
  ],
  // Either StockFlow's public app ("Connect with Amazon" stores a refresh
  // token; the app keys come from the server) or the seller's own app.
  configurationNeeds({ has, account, mode }) {
    if (!has('refreshToken')) {
      return [oauth.appMissing(mode).length === 0
        ? '"Connect with Amazon", or your own app\'s keys, refresh token and Seller ID'
        : 'your own app\'s LWA client ID and secret, a refresh token and the Seller ID'];
    }
    const missing = [];
    if (!(has('lwaClientId') && has('lwaClientSecret')) && !(env.amazonLwaClientId && env.amazonLwaClientSecret)) missing.push('LWA client ID and secret of your own app');
    if (!account) missing.push('Seller ID (merchant token)');
    return missing;
  },
  oauth,
  settingsFields: [
    { key: 'marketplaceId', label: 'Marketplace', type: 'select', options: MARKETPLACES.map(({ value, label }) => ({ value, label })), help: 'Where the listings and orders are.' },
    { key: 'fulfillmentChannelCode', label: 'Fulfilment channel code', type: 'text', help: 'Leave as DEFAULT (merchant fulfilled) unless Amazon gave you another code.' },
  ],
  defaultSettings: { stockPushEnabled: true, orderImportEnabled: true, marketplaceId: 'A21TJRUUN4KGV', fulfillmentChannelCode: 'DEFAULT' },
  allocationChannel: 'amazon',
  orderChannel: 'amazon',
  itemMatch: { field: 'sku', by: ['sku', 'code'] },
  pushBatchSize: 10,
  initialOrderLookbackHours: 48,
  liveRequirements: [
    'An Amazon Seller Central account (Professional plan) on the chosen marketplace',
    'StockFlow\'s public SP-API app (roles: Product Listing, Inventory and Order Tracking) set up on the server, so the seller presses "Connect with Amazon" and approves it in Seller Central - or, for a single-company install, the seller\'s own private app and its refresh token',
    'For StockFlow\'s app: its log-in URI <APP_URL>/api/oauth/amazon/login and redirect URI <APP_URL>/api/oauth/amazon/callback registered in the Solution Provider Portal. The Seller ID is filled in when the seller approves; with an own app, type it in (Seller Central > Settings > Account Info > Merchant Token)',
    'Each seller approves StockFlow again every year (Amazon\'s rule) - the connection reports an authorisation error when that is due',
    'Each listing\'s seller SKU equal to the StockFlow company SKU (or mapped by hand); FBA listings are left alone',
  ],
  docs: 'docs/integrations/amazon.md',
  simulator: {
    listingId: (n) => `SIM-ASIN-${String(n).padStart(4, '0')}`,
    orderId: (no) => `408-${String(1000000 + no).slice(-7)}-${String(5550000 + no * 7).slice(-7)}`,
  },
  createClient(ctx) {
    if (ctx.mode === 'simulated') return simulator.createClient(ctx, def);
    return createLiveClient(ctx);
  },
});

module.exports = def;
