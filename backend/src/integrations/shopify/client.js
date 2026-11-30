// Talks to one Shopify store through the GraphQL Admin API.
//
// Authentication (all end in an access token sent as X-Shopify-Access-Token):
//   - "Connect with Shopify" (shopify/oauth.js): StockFlow's own app, an
//     offline token stored in accessToken
//   - apps made in the Shopify Dev Dashboard (the only kind since 1 Jan
//     2026): client ID + client secret, exchanged for a 24-hour token with
//     the client credentials grant, for stores in the app's own organization
//   - older custom apps made in the store admin: their permanent shpat_
//     token goes in "Admin API access token" and is used as it is
// Webhooks are signed with the app's client secret (HMAC-SHA256, base64, in
// X-Shopify-Hmac-Sha256).
//
// API version 2026-10. From 2026-04 inventorySetQuantities needs a
// changeFromQuantity on every quantity (null = "set it whatever it is now",
// right for us: StockFlow is the source of truth) and an idempotency key.

const crypto = require('crypto');
const { IntegrationError } = require('../core/errors');
const { withToken, keyFor } = require('../core/tokens');
const { safeEqual } = require('../../security/crypto');
const env = require('../../config/env');

const API_VERSION = '2026-10';
const MAX_ITEM_PAGES = 200; // x 250 variants
const MAX_ORDER_PAGES = 20; // x 50 orders per run; the cursor carries on next run
const ORDER_TOPICS = ['orders/create', 'orders/updated', 'orders/cancelled', 'orders/fulfilled', 'orders/partially_fulfilled', 'orders/edited'];
const WEBHOOK_TOPICS = ['ORDERS_CREATE', 'ORDERS_UPDATED', 'ORDERS_CANCELLED'];

const variantGid = (id) => (id ? `gid://shopify/ProductVariant/${id}` : undefined);

function shopDomain(account) {
  const domain = String(account || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
  if (!/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/.test(domain)) {
    throw new IntegrationError('The shop domain must be the store\'s myshopify.com address, e.g. my-store.myshopify.com', { code: 'SHOP_DOMAIN_INVALID' });
  }
  return domain;
}

// ------------------------------------------------------------------ webhooks

function sign(rawBody, secret) {
  return crypto.createHmac('sha256', secret).update(rawBody).digest('base64');
}

// Shopify's REST-shaped order (webhooks) -> StockFlow's order shape.
function orderFromWebhook(o) {
  const returned = (o.refunds || []).flatMap((r) => r.refund_line_items || []).filter((r) => r.restock_type === 'return');
  let status = 'open';
  if (o.cancelled_at) status = 'cancelled';
  else if (returned.length) status = 'returned';
  else if (o.fulfillment_status === 'fulfilled') status = 'shipped';
  return {
    externalOrderId: String(o.id),
    status,
    lines: (o.line_items || []).filter((l) => l.variant_id || l.sku).map((l) => ({ externalId: variantGid(l.variant_id), sku: l.sku || undefined, quantity: Number(l.quantity), unitPrice: Number(l.price) || 0 })),
    returnLines: returned.map((r) => ({ externalId: variantGid(r.line_item?.variant_id), sku: r.line_item?.sku, quantity: Number(r.quantity) })),
    placedAt: o.created_at,
    updatedAt: o.updated_at,
  };
}

// Signature check and parser, shared by the live client and Simulated mode.
function webhookHandlers(secret) {
  return {
    verifyWebhook({ headers, rawBody }) {
      const got = headers['x-shopify-hmac-sha256'];
      return Boolean(secret && got) && safeEqual(got, sign(rawBody, secret));
    },
    parseWebhook({ headers, body }) {
      const topic = String(headers['x-shopify-topic'] || '');
      const eventId = headers['x-shopify-webhook-id'] || headers['x-shopify-event-id'];
      if (!ORDER_TOPICS.includes(topic)) return { eventId, topic, ignore: true, ignoreReason: `StockFlow does not use "${topic}" events` };
      return { eventId, topic, orders: [orderFromWebhook(body)] };
    },
  };
}

// ------------------------------------------------------------------ GraphQL orders -> StockFlow

function orderFromGraphql(o) {
  const returned = (o.refunds || []).flatMap((r) => r.refundLineItems?.nodes || []).filter((r) => r.restockType === 'RETURN');
  let status = 'open';
  if (o.cancelledAt) status = 'cancelled';
  else if (returned.length) status = 'returned';
  else if (o.displayFulfillmentStatus === 'FULFILLED') status = 'shipped';
  return {
    externalOrderId: String(o.legacyResourceId),
    status,
    lines: (o.lineItems?.nodes || []).filter((l) => l.variant?.id || l.sku).map((l) => ({
      externalId: l.variant?.id, sku: l.sku || undefined, quantity: Number(l.quantity), unitPrice: Number(l.originalUnitPriceSet?.shopMoney?.amount) || 0,
    })),
    returnLines: returned.map((r) => ({ externalId: r.lineItem?.variant?.id, sku: r.lineItem?.sku, quantity: Number(r.quantity) })),
    placedAt: o.createdAt,
    updatedAt: o.updatedAt,
  };
}

const ORDERS_QUERY = `query Orders($q: String!, $after: String) {
  orders(first: 50, after: $after, sortKey: UPDATED_AT, query: $q) {
    nodes {
      id legacyResourceId name createdAt updatedAt cancelledAt displayFulfillmentStatus
      lineItems(first: 100) { nodes { sku quantity variant { id } originalUnitPriceSet { shopMoney { amount } } } }
      refunds { refundLineItems(first: 100) { nodes { quantity restockType lineItem { sku variant { id } } } } }
    }
    pageInfo { hasNextPage endCursor }
  }
}`;

const VARIANTS_QUERY = `query Variants($after: String) {
  productVariants(first: 250, after: $after) {
    nodes { id sku displayName product { title } inventoryItem { id tracked } }
    pageInfo { hasNextPage endCursor }
  }
}`;

const SET_QUANTITIES = `mutation SetQuantities($input: InventorySetQuantitiesInput!, $idempotencyKey: String!) {
  inventorySetQuantities(input: $input) @idempotent(key: $idempotencyKey) {
    userErrors { field message code }
  }
}`;

// ------------------------------------------------------------------ live client

function createLiveClient(ctx) {
  const { clientId, clientSecret, accessToken } = ctx.credentials;
  const domain = () => shopDomain(ctx.account);

  async function fetchToken() {
    if (accessToken) return { token: accessToken, expiresInSec: 365 * 24 * 3600 };
    const res = await ctx.http({
      method: 'POST',
      url: `https://${domain()}/admin/oauth/access_token`,
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'client_credentials', client_id: clientId, client_secret: clientSecret }).toString(),
      label: 'Shopify',
    });
    if (!res.body?.access_token) throw new IntegrationError('Shopify did not return an access token', { code: 'PROVIDER_AUTH', auth: true });
    return { token: res.body.access_token, expiresInSec: res.body.expires_in };
  }

  async function graphql(query, variables = {}) {
    return withToken(keyFor(ctx.connectionId, clientId, clientSecret, accessToken || ''), fetchToken, async (token) => {
      const res = await ctx.http({
        method: 'POST', url: `https://${domain()}/admin/api/${API_VERSION}/graphql.json`, headers: { 'x-shopify-access-token': token }, json: { query, variables }, label: 'Shopify',
      });
      const errors = res.body?.errors;
      if (errors?.length) {
        const code = errors[0].extensions?.code;
        if (code === 'THROTTLED') throw new IntegrationError('Shopify asked us to slow down (query cost limit)', { code: 'PROVIDER_RATE_LIMIT', retryable: true, retryAfterMs: 2000 });
        if (code === 'ACCESS_DENIED') throw new IntegrationError(`Shopify refused: ${errors[0].message} - check the app's access scopes`, { code: 'PROVIDER_AUTH', auth: true });
        throw new IntegrationError(`Shopify rejected the request: ${errors[0].message}`, { code: 'PROVIDER_REJECTED' });
      }
      return res.body.data;
    });
  }

  async function location() {
    const data = await graphql('{ locations(first: 50) { nodes { id name isActive } } }');
    const active = data.locations.nodes.filter((l) => l.isActive);
    const wanted = String(ctx.settings.locationName || '').trim().toLowerCase();
    if (wanted) {
      const hit = active.find((l) => l.name.toLowerCase() === wanted);
      if (!hit) throw new IntegrationError(`Shopify has no active location called "${ctx.settings.locationName}" (it has: ${active.map((l) => l.name).join(', ')})`, { code: 'LOCATION_NOT_FOUND' });
      return hit;
    }
    if (active.length === 1) return active[0];
    throw new IntegrationError(`The store has ${active.length} locations (${active.map((l) => l.name).join(', ')}); choose one under Settings > Location name`, { code: 'LOCATION_REQUIRED' });
  }

  return {
    // Stores connected with "Connect with Shopify" have no app keys of their
    // own: StockFlow's app secret signs their webhooks.
    ...webhookHandlers(clientSecret || env.shopifyApiSecret),

    async testConnection() {
      const data = await graphql('{ shop { name myshopifyDomain } locations(first: 50) { nodes { name isActive } } }');
      const names = data.locations.nodes.filter((l) => l.isActive).map((l) => l.name);
      return { account: data.shop.myshopifyDomain, message: `Connected to ${data.shop.name} (${data.shop.myshopifyDomain}); locations: ${names.join(', ') || 'none'}`, details: { locations: names } };
    },

    async fetchItems() {
      const out = [];
      let after = null;
      for (let page = 0; page < MAX_ITEM_PAGES; page += 1) {
        const data = await graphql(VARIANTS_QUERY, { after });
        for (const v of data.productVariants.nodes) {
          out.push({ externalId: v.id, name: v.displayName, sku: v.sku || undefined, group: v.product?.title, meta: { inventoryItemId: v.inventoryItem?.id, tracked: v.inventoryItem?.tracked } });
        }
        if (!data.productVariants.pageInfo.hasNextPage) break;
        after = data.productVariants.pageInfo.endCursor;
      }
      return out;
    },

    async pushStock(updates) {
      const results = new Map();
      const sendable = [];
      for (const u of updates) {
        if (!u.meta?.inventoryItemId) results.set(u.externalId, { ok: false, error: 'No Shopify inventory item on record - run "Sync items" again' });
        else if (u.meta.tracked === false) results.set(u.externalId, { ok: false, error: 'Shopify does not track stock for this variant - turn on "Track quantity" in Shopify' });
        else sendable.push(u);
      }
      if (sendable.length) {
        const loc = await location();
        const data = await graphql(SET_QUANTITIES, {
          idempotencyKey: crypto.randomUUID(),
          input: {
            name: 'available',
            reason: 'correction',
            referenceDocumentUri: `stockflow://integrations/${ctx.connectionId}/stock-push`,
            quantities: sendable.map((u) => ({ inventoryItemId: u.meta.inventoryItemId, locationId: loc.id, quantity: u.quantity, changeFromQuantity: null })),
          },
        });
        const errors = data.inventorySetQuantities.userErrors || [];
        // Errors point at an item by index ("input.quantities.3.quantity");
        // one without an index means Shopify refused the whole call.
        const general = errors.find((e) => !(e.field || []).some((f) => /^\d+$/.test(f)));
        sendable.forEach((u, i) => {
          const own = errors.find((e) => (e.field || []).includes(String(i)));
          const bad = own || general;
          results.set(u.externalId, bad ? { ok: false, error: `${bad.message}${bad.code ? ` (${bad.code})` : ''}` } : { ok: true });
        });
      }
      return updates.map((u) => ({ externalId: u.externalId, ...results.get(u.externalId) }));
    },

    async fetchOrders({ since }) {
      const orders = [];
      let cursor = since;
      let after = null;
      for (let page = 0; page < MAX_ORDER_PAGES; page += 1) {
        const data = await graphql(ORDERS_QUERY, { q: `updated_at:>'${since.toISOString()}'`, after });
        for (const o of data.orders.nodes) {
          orders.push(orderFromGraphql(o));
          if (new Date(o.updatedAt) > cursor) cursor = new Date(o.updatedAt);
        }
        if (!data.orders.pageInfo.hasNextPage) break;
        after = data.orders.pageInfo.endCursor;
      }
      return { orders, cursor };
    },

    // Makes sure the store sends order events to this connection's address,
    // and removes subscriptions pointing at an old address of ours.
    async registerWebhooks(url) {
      const data = await graphql('{ webhookSubscriptions(first: 100) { nodes { id topic uri } } }');
      const subs = data.webhookSubscriptions.nodes;
      let created = 0;
      let existing = 0;
      let removed = 0;
      for (const old of subs.filter((s) => s.uri !== url && /\/api\/webhooks\/shopify\//.test(s.uri || ''))) {
        await graphql('mutation Del($id: ID!) { webhookSubscriptionDelete(id: $id) { userErrors { message } } }', { id: old.id });
        removed += 1;
      }
      for (const topic of WEBHOOK_TOPICS) {
        if (subs.some((s) => s.topic === topic && s.uri === url)) {
          existing += 1;
          continue;
        }
        const res = await graphql(
          'mutation Add($topic: WebhookSubscriptionTopic!, $uri: String!) { webhookSubscriptionCreate(topic: $topic, webhookSubscription: { uri: $uri, format: JSON }) { userErrors { field message } } }',
          { topic, uri: url },
        );
        const err = res.webhookSubscriptionCreate.userErrors?.[0];
        if (err) throw new IntegrationError(`Shopify refused the ${topic} webhook: ${err.message}`, { code: 'WEBHOOK_REGISTER_FAILED' });
        created += 1;
      }
      return { created, existing, removed };
    },
  };
}

module.exports = { createLiveClient, webhookHandlers, orderFromWebhook, orderFromGraphql, shopDomain, sign, variantGid, API_VERSION, WEBHOOK_TOPICS };
