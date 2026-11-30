// Talks to one Amazon seller account through the Selling Partner API.
//
//   - Login with Amazon (LWA): the app's client ID and secret plus the
//     seller's refresh token give a 1-hour access token (x-amz-access-token).
//     SP-API calls no longer need AWS request signing.
//   - Listings Items API 2021-08-01: read the seller's listings and set each
//     one's merchant-fulfilled quantity (fulfillment_availability).
//   - Orders API v2026-01-01 (searchOrders): merchant-fulfilled orders
//     changed since the last run. (v0 getOrders is removed on 27 March 2027.)
//   - Amazon does not send webhooks to an address; its notifications go to
//     Amazon SQS or EventBridge. StockFlow fetches orders on a timer instead.
//
// Sandbox: Amazon's static sandbox (sandbox.sellingpartnerapi-*.amazon.com)
// answers only the example requests in Amazon's API models, with canned
// data. It proves the credentials and the request plumbing work; real
// listings and orders need live mode.

const { IntegrationError } = require('../core/errors');
const { withToken, keyFor } = require('../core/tokens');
const env = require('../../config/env');

const LWA_URL = 'https://api.amazon.com/auth/o2/token';
const MAX_LISTING_PAGES = 250; // x 20 listings
const MAX_ORDER_PAGES = 10; // x 100 orders per run; the cursor carries on next run
const PATCH_GAP_MS = 200; // patchListingsItem allows 5 requests a second

// Marketplaces sellers in and around India use most; any other id can be
// added here. Each belongs to one SP-API region (host) and has its own
// Seller Central address (where sellers approve apps).
const MARKETPLACES = [
  { value: 'A21TJRUUN4KGV', label: 'Amazon.in (India)', region: 'eu', sellerCentral: 'sellercentral.amazon.in' },
  { value: 'A2VIGQ35RCS4UG', label: 'Amazon.ae (UAE)', region: 'eu', sellerCentral: 'sellercentral.amazon.ae' },
  { value: 'A17E79C6D8DWNP', label: 'Amazon.sa (Saudi Arabia)', region: 'eu', sellerCentral: 'sellercentral.amazon.sa' },
  { value: 'A1F83G8C2ARO7P', label: 'Amazon.co.uk (UK)', region: 'eu', sellerCentral: 'sellercentral.amazon.co.uk' },
  { value: 'A1PA6795UKMFR9', label: 'Amazon.de (Germany)', region: 'eu', sellerCentral: 'sellercentral.amazon.de' },
  { value: 'ATVPDKIKX0DER', label: 'Amazon.com (USA)', region: 'na', sellerCentral: 'sellercentral.amazon.com' },
  { value: 'A2EUQ1WTGCTBG2', label: 'Amazon.ca (Canada)', region: 'na', sellerCentral: 'sellercentral.amazon.ca' },
  { value: 'A19VAU5U5O7RUS', label: 'Amazon.sg (Singapore)', region: 'fe', sellerCentral: 'sellercentral.amazon.sg' },
  { value: 'A39IBJ37TRP1C6', label: 'Amazon.com.au (Australia)', region: 'fe', sellerCentral: 'sellercentral.amazon.com.au' },
  { value: 'A1VC38T7YXB528', label: 'Amazon.co.jp (Japan)', region: 'fe', sellerCentral: 'sellercentral.amazon.co.jp' },
];
const HOSTS = { eu: 'sellingpartnerapi-eu.amazon.com', na: 'sellingpartnerapi-na.amazon.com', fe: 'sellingpartnerapi-fe.amazon.com' };

const OPEN = ['PENDING', 'PENDING_AVAILABILITY', 'UNSHIPPED', 'PARTIALLY_SHIPPED'];
const CANCELLED = ['CANCELLED', 'UNFULFILLABLE'];

const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });

function marketplace(settings) {
  if (!settings.marketplaceId) throw new IntegrationError('Choose the Amazon marketplace under Settings', { code: 'MARKETPLACE_INVALID' });
  const m = MARKETPLACES.find((x) => x.value === settings.marketplaceId);
  if (!m) throw new IntegrationError(`Unknown Amazon marketplace "${settings.marketplaceId}"`, { code: 'MARKETPLACE_INVALID' });
  return m;
}

function orderFromAmazon(o) {
  const status = o.fulfillment?.fulfillmentStatus;
  return {
    externalOrderId: o.orderId,
    status: CANCELLED.includes(status) ? 'cancelled' : status === 'SHIPPED' ? 'shipped' : 'open',
    lines: (o.orderItems || []).map((i) => ({
      externalId: i.product?.sellerSku, sku: i.product?.sellerSku, quantity: Number(i.quantityOrdered), unitPrice: Number(i.product?.price?.unitPrice?.amount) || 0,
    })).filter((l) => l.sku && l.quantity > 0),
    placedAt: o.createdTime,
    updatedAt: o.lastUpdatedTime,
  };
}

function createLiveClient(ctx) {
  // A refresh token from "Connect with Amazon" belongs to StockFlow's app;
  // one from a seller's own private app comes with that app's keys.
  const { refreshToken } = ctx.credentials;
  const lwaClientId = ctx.credentials.lwaClientId || env.amazonLwaClientId;
  const lwaClientSecret = ctx.credentials.lwaClientSecret || env.amazonLwaClientSecret;
  const sellerId = String(ctx.account || '').trim();
  const market = () => marketplace(ctx.settings);
  const base = () => `https://${ctx.mode === 'sandbox' ? 'sandbox.' : ''}${HOSTS[market().region]}`;

  async function fetchToken() {
    const res = await ctx.http({
      method: 'POST',
      url: LWA_URL,
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refreshToken, client_id: lwaClientId, client_secret: lwaClientSecret }).toString(),
      label: 'Login with Amazon',
    });
    if (!res.body?.access_token) throw new IntegrationError('Login with Amazon did not return an access token', { code: 'PROVIDER_AUTH', auth: true });
    return { token: res.body.access_token, expiresInSec: res.body.expires_in };
  }

  const call = (method, path, { query, json } = {}) => withToken(keyFor(ctx.connectionId, lwaClientId, lwaClientSecret, refreshToken), fetchToken, async (token) => {
    const res = await ctx.http({ method, url: `${base()}${path}`, headers: { 'x-amz-access-token': token }, query, json, label: 'Amazon SP-API' });
    return res.body;
  });

  return {
    async testConnection() {
      const body = await call('GET', '/sellers/v1/marketplaceParticipations');
      const list = (body.payload || []).map((p) => ({ id: p.marketplace?.id, name: p.marketplace?.name, selling: p.participation?.isParticipating }));
      const m = market();
      if (ctx.mode === 'live' && !list.some((p) => p.id === m.value && p.selling)) {
        throw new IntegrationError(`This seller account does not sell on ${m.label}. It sells on: ${list.filter((p) => p.selling).map((p) => p.name).join(', ') || 'nothing'}`, { code: 'MARKETPLACE_NOT_JOINED' });
      }
      return { account: sellerId, message: `Amazon answered for seller ${sellerId}; marketplaces: ${list.map((p) => p.name).join(', ') || 'none'}`, details: { marketplaces: list } };
    },

    async fetchItems() {
      const out = [];
      let pageToken;
      for (let page = 0; page < MAX_LISTING_PAGES; page += 1) {
        const body = await call('GET', `/listings/2021-08-01/items/${encodeURIComponent(sellerId)}`, {
          query: { marketplaceIds: market().value, includedData: 'summaries,fulfillmentAvailability', pageSize: 20, pageToken },
        });
        for (const item of body.items || []) {
          const summary = (item.summaries || []).find((s) => s.marketplaceId === market().value) || item.summaries?.[0] || {};
          const own = (item.fulfillmentAvailability || []).find((f) => f.fulfillmentChannelCode === (ctx.settings.fulfillmentChannelCode || 'DEFAULT'));
          out.push({
            externalId: item.sku,
            name: summary.itemName || item.sku,
            sku: item.sku,
            group: summary.productType,
            quantity: own?.quantity,
            // Listings fulfilled by Amazon (FBA) hold stock in Amazon's
            // warehouses; StockFlow must not set their quantity.
            meta: { asin: summary.asin, productType: summary.productType, fba: !own && (item.fulfillmentAvailability || []).length > 0 },
          });
        }
        pageToken = body.pagination?.nextToken;
        if (!pageToken) break;
      }
      return out;
    },

    async pushStock(updates) {
      const results = [];
      for (const [i, u] of updates.entries()) {
        if (u.meta?.fba) {
          results.push({ externalId: u.externalId, ok: false, error: 'Fulfilled by Amazon - this stock is in Amazon\'s warehouse, so StockFlow does not set it' });
          continue;
        }
        if (i > 0) await sleep(PATCH_GAP_MS);
        try {
          const body = await call('PATCH', `/listings/2021-08-01/items/${encodeURIComponent(sellerId)}/${encodeURIComponent(u.sku || u.externalId)}`, {
            query: { marketplaceIds: market().value, issueLocale: 'en_US' },
            json: {
              productType: u.meta?.productType || 'PRODUCT',
              patches: [{ op: 'replace', path: '/attributes/fulfillment_availability', value: [{ fulfillment_channel_code: ctx.settings.fulfillmentChannelCode || 'DEFAULT', quantity: u.quantity }] }],
            },
          });
          const problem = (body.issues || []).find((x) => x.severity === 'ERROR');
          results.push(body.status === 'ACCEPTED' && !problem ? { externalId: u.externalId, ok: true } : { externalId: u.externalId, ok: false, error: problem?.message || `Amazon answered ${body.status}` });
        } catch (err) {
          // One listing refused (unknown SKU, bad product type) is that
          // listing's problem; anything else (auth, throttling, outage)
          // stops the run so the job can retry.
          if (err.code !== 'PROVIDER_REJECTED') throw err;
          results.push({ externalId: u.externalId, ok: false, error: err.message });
        }
      }
      return results;
    },

    async fetchOrders({ since }) {
      const orders = [];
      let cursor = since;
      let paginationToken;
      let upTo = null;
      for (let page = 0; page < MAX_ORDER_PAGES; page += 1) {
        const body = await call('GET', '/orders/2026-01-01/orders', {
          query: paginationToken
            ? { marketplaceIds: market().value, paginationToken }
            : { marketplaceIds: market().value, lastUpdatedAfter: since.toISOString(), fulfilledBy: 'MERCHANT', maxResultsPerPage: 100, includedData: 'FULFILLMENT' },
        });
        for (const o of body.orders || []) {
          orders.push(orderFromAmazon(o));
          if (new Date(o.lastUpdatedTime) > cursor) cursor = new Date(o.lastUpdatedTime);
        }
        upTo = body.lastUpdatedBefore || upTo;
        paginationToken = body.pagination?.nextToken;
        if (!paginationToken) {
          // Everything up to Amazon's own cut-off has been seen.
          if (upTo && new Date(upTo) > cursor) cursor = new Date(upTo);
          break;
        }
      }
      return { orders: orders.filter((o) => o.lines.length || o.status === 'cancelled'), cursor };
    },
  };
}

module.exports = { createLiveClient, orderFromAmazon, marketplace, MARKETPLACES, OPEN, CANCELLED, HOSTS, LWA_URL };
