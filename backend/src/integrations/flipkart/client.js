// Talks to one Flipkart seller account through the Flipkart Marketplace
// Seller API (field names checked against Flipkart's own Java SDK models).
//
//   - Token (HTTP Basic with an app's ID and secret, 60-day access tokens):
//       * "Connect with Flipkart" (flipkart/oauth.js): StockFlow's partner
//         app plus the seller's refresh token -> grant_type=refresh_token
//       * a seller's own self-access app (single-company installs only -
//         Flipkart does not allow sharing it with a service) ->
//         grant_type=client_credentials, scope Seller_Api
//   - Listings v3 (snake_case JSON): Flipkart has no "list all my listings"
//     call, only "look these SKUs up", so StockFlow asks about its own
//     company SKUs (the def sets itemLookup: 'by_sku').
//   - Inventory is set per listing per Flipkart location (warehouse).
//   - Orders: Flipkart works in order items, each shipped, cancelled and
//     returned on its own. So each Flipkart order item becomes one StockFlow
//     channel order (its id is the order item id). Shipments are searched
//     by type (preDispatch / postDispatch / cancelled) and returns by the
//     Returns v2 API. Flipkart has no order webhooks to a web address, so
//     this runs on a timer.

const { IntegrationError } = require('../core/errors');
const { withToken, keyFor } = require('../core/tokens');
const env = require('../../config/env');

// StockFlow's own Flipkart partner app (server settings), per mode.
const platformApp = (mode) => (mode === 'sandbox'
  ? { id: env.flipkartSandboxAppId, secret: env.flipkartSandboxAppSecret, names: ['FLIPKART_SANDBOX_APP_ID', 'FLIPKART_SANDBOX_APP_SECRET'] }
  : { id: env.flipkartAppId, secret: env.flipkartAppSecret, names: ['FLIPKART_APP_ID', 'FLIPKART_APP_SECRET'] });

const HOSTS = { sandbox: 'https://sandbox-api.flipkart.net', live: 'https://api.flipkart.net' };
const SKU_CHUNK = 10; // listings v3 takes up to 10 SKUs per call
const MAX_PAGES = 20; // per shipment type / return source per run
const OVERLAP_MS = 2 * 60 * 1000; // re-read the last 2 minutes; repeats are harmless

const PRE = ['APPROVED', 'PACKING_IN_PROGRESS', 'FORM_FAILED', 'PACKED', 'READY_TO_DISPATCH'];
const POST = ['PICKUP_COMPLETE', 'SHIPPED', 'DELIVERED'];
const SEARCHES = [
  { type: 'preDispatch', states: PRE, dateField: 'modifiedDate' },
  { type: 'postDispatch', states: POST, dateField: 'modifiedDate' },
  { type: 'cancelled', states: ['CANCELLED'], dateField: 'cancellationDate' },
];
const RETURN_SOURCES = ['customer_return', 'courier_return'];

function statusOf(item) {
  if (item.status === 'CANCELLED') return 'cancelled';
  if (POST.includes(item.status) || ['RETURN_REQUESTED', 'COMPLETED'].includes(item.status)) return 'shipped';
  return 'open';
}

function ordersFromShipment(s) {
  return (s.orderItems || []).filter((i) => i.orderItemId && i.sku).map((i) => ({
    externalOrderId: String(i.orderItemId),
    status: statusOf(i),
    lines: [{ externalId: i.sku, sku: i.sku, quantity: Number(i.quantity) || 1, unitPrice: Number(i.priceComponents?.sellingPrice) / (Number(i.quantity) || 1) || 0 }],
    placedAt: i.orderDate,
    updatedAt: i.cancellationDate || s.updatedAt || i.orderDate,
  }));
}

// A return counts once the goods are back with the seller. Flipkart sends
// status and shipmentStatus as free text; "completed" / "delivered" are what
// its seller panel shows for a finished return. (Confirm against live data -
// see docs/integrations/flipkart.md.)
const returnArrived = (r) => /complete/i.test(r.status || '') || /deliver/i.test(r.shipmentStatus || '');

function orderFromReturn(r) {
  return {
    externalOrderId: String(r.orderItemId),
    status: 'returned',
    lines: [], // a return only applies to an order StockFlow already has
    returnLines: [{ quantity: Number(r.quantity) || 1 }],
    updatedAt: r.updatedDate || r.createdDate,
  };
}

// fulfillment_profile is NON_FBF (seller ships), FBF_LITE (seller's own
// warehouse, Flipkart logistics) or FBF (stock held in Flipkart's warehouse).
function pickLocation(locations = [], wanted) {
  if (wanted) return locations.find((l) => l.id === wanted) || null;
  return locations.find((l) => l.status === 'ENABLED') || locations[0] || null;
}

function createLiveClient(ctx) {
  const { refreshToken } = ctx.credentials;
  // Own app keys if typed in; otherwise StockFlow's partner app (only
  // meaningful together with a refresh token from "Connect with Flipkart").
  const platform = platformApp(ctx.mode);
  const appId = ctx.credentials.appId || platform.id;
  const appSecret = ctx.credentials.appSecret || platform.secret;
  const host = HOSTS[ctx.mode === 'sandbox' ? 'sandbox' : 'live'];
  const base = `${host}/sellers`;
  const url = (next) => (/^https?:/.test(next) ? next : `${next.startsWith('/sellers') ? host : base}${next}`);

  async function fetchToken() {
    const res = await ctx.http({
      method: 'GET',
      url: `${host}/oauth-service/oauth/token`,
      query: refreshToken ? { grant_type: 'refresh_token', refresh_token: refreshToken } : { grant_type: 'client_credentials', scope: 'Seller_Api' },
      headers: { authorization: `Basic ${Buffer.from(`${appId}:${appSecret}`).toString('base64')}` },
      label: 'Flipkart login',
    });
    if (!res.body?.access_token) throw new IntegrationError('Flipkart did not return an access token', { code: 'PROVIDER_AUTH', auth: true });
    return { token: res.body.access_token, expiresInSec: res.body.expires_in };
  }

  const call = (method, target, { query, json } = {}) => withToken(keyFor(ctx.connectionId, appId, appSecret, refreshToken || '', ctx.mode), fetchToken, async (token) => {
    const res = await ctx.http({ method, url: url(target), headers: { authorization: `Bearer ${token}` }, query, json, label: 'Flipkart' });
    return res.body;
  });

  async function lookup(skus) {
    const found = {};
    for (let i = 0; i < skus.length; i += SKU_CHUNK) {
      const chunk = skus.slice(i, i + SKU_CHUNK);
      const body = await call('GET', `/listings/v3/${chunk.map(encodeURIComponent).join(',')}`);
      Object.assign(found, body?.available || {});
    }
    return found;
  }

  async function pages(first) {
    const out = [];
    let body = await first();
    for (let page = 0; body && page < MAX_PAGES; page += 1) {
      out.push(body);
      const next = body.nextPageUrl || body.nextUrl;
      if (!(body.hasMore && next)) break;
      body = await call('GET', next);
    }
    return out;
  }

  return {
    async testConnection() {
      // A lookup of a SKU that cannot exist proves the token and API access
      // without touching anything.
      await call('GET', '/listings/v3/STOCKFLOW-CONNECTION-TEST');
      return { account: ctx.account || 'Flipkart seller', message: `Flipkart ${ctx.mode === 'sandbox' ? 'sandbox ' : ''}accepted the app credentials` };
    },

    async fetchItems({ skus = [] } = {}) {
      if (!skus.length) return [];
      const found = await lookup(skus);
      return Object.entries(found).map(([sku, d]) => {
        const loc = pickLocation(d.locations, ctx.settings.locationId);
        return {
          externalId: sku,
          name: sku,
          sku,
          group: d.listing_status,
          quantity: loc ? Number(loc.inventory) : undefined,
          meta: { productId: d.product_id, listingId: d.listing_id, locationId: loc?.id || null, fulfilledByFlipkart: String(d.fulfillment_profile || '').toUpperCase() === 'FBF' },
        };
      });
    },

    async pushStock(updates) {
      const results = [];
      const ready = [];
      for (const u of updates) {
        if (!u.meta?.productId || !u.meta?.locationId) results.push({ externalId: u.externalId, ok: false, error: 'Flipkart product id or location unknown - run "Read items" again' });
        else if (u.meta.fulfilledByFlipkart) results.push({ externalId: u.externalId, ok: false, error: 'Fulfilled by Flipkart - this stock is in Flipkart\'s warehouse, so StockFlow does not set it' });
        else ready.push(u);
      }
      for (let i = 0; i < ready.length; i += SKU_CHUNK) {
        const chunk = ready.slice(i, i + SKU_CHUNK);
        const body = await call('POST', '/listings/v3/update/inventory', {
          json: Object.fromEntries(chunk.map((u) => [u.sku || u.externalId, { product_id: u.meta.productId, locations: [{ id: u.meta.locationId, inventory: u.quantity }] }])),
        });
        for (const u of chunk) {
          const r = body?.[u.sku || u.externalId];
          const problems = [...(r?.errors || []), ...(r?.attribute_errors || [])].filter((e) => (e.severity || 'ERROR') === 'ERROR');
          if (r && r.status !== 'FAILURE' && !problems.length) results.push({ externalId: u.externalId, ok: true });
          else results.push({ externalId: u.externalId, ok: false, error: problems.map((e) => e.description || e.code).join('; ') || `Flipkart answered ${r?.status || 'nothing'} for this SKU` });
        }
      }
      return results;
    },

    async fetchOrders({ since }) {
      const to = ctx.now();
      const range = { from: since.toISOString(), to: to.toISOString() };
      const byId = new Map();
      const add = (o) => {
        const seen = byId.get(o.externalOrderId);
        // Shipment state wins over the return search for the same item only
        // when the return has not arrived (returns are only added if so).
        byId.set(o.externalOrderId, seen && o.status !== 'returned' && seen.status === 'returned' ? seen : o);
      };
      for (const s of SEARCHES) {
        const filter = { type: s.type, states: s.states, [s.dateField]: range };
        if (ctx.settings.locationId) filter.locationId = ctx.settings.locationId;
        const bodies = await pages(() => call('POST', '/v3/shipments/filter/', { json: { filter, pagination: { pageSize: 20 } } }));
        bodies.flatMap((b) => b.shipments || []).flatMap(ordersFromShipment).forEach(add);
      }
      for (const source of RETURN_SOURCES) {
        const query = { source, modifiedAfter: range.from, modifiedBefore: range.to };
        if (ctx.settings.locationId) query.locationId = ctx.settings.locationId;
        const bodies = await pages(() => call('GET', '/v2/returns', { query }));
        bodies.flatMap((b) => b.returnItems || []).filter((r) => r.orderItemId && returnArrived(r)).map(orderFromReturn).forEach(add);
      }
      const cursor = new Date(Math.max(since.getTime(), to.getTime() - OVERLAP_MS));
      return { orders: [...byId.values()], cursor };
    },
  };
}

module.exports = { createLiveClient, platformApp, ordersFromShipment, orderFromReturn, returnArrived, pickLocation, statusOf, HOSTS, SEARCHES };
