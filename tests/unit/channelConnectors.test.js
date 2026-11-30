// Shopify, Amazon and Flipkart live clients, checked against recorded
// provider answers. ctx.http is replaced by a fake that records each request
// and answers like the provider, so these tests prove the exact requests we
// send and how each answer is translated - without credentials or network.
// (Field names follow the providers' published API models.)

const tokens = require('../../backend/src/integrations/core/tokens');
const { IntegrationError } = require('../../backend/src/integrations/core/errors');
const shopify = require('../../backend/src/integrations/shopify/client');
const amazon = require('../../backend/src/integrations/amazon/client');
const flipkart = require('../../backend/src/integrations/flipkart/client');

// routes: [[test(req) => bool, answer(req) => body | throws]]
function fakeHttp(routes) {
  const calls = [];
  const http = async (req) => {
    calls.push(req);
    const route = routes.find(([match]) => match(req));
    if (!route) throw new Error(`Unexpected request ${req.method} ${req.url}`);
    return { status: 200, headers: {}, body: await route[1](req) };
  };
  return { http, calls };
}
const is = (method, re) => (req) => req.method === method && re.test(req.url);
const NOW = new Date('2026-11-12T06:30:00.000Z');

let n = 0;
const ctxFor = (extra) => ({ connectionId: `conn-${(n += 1)}`, mode: 'live', settings: {}, credentials: {}, cursors: {}, now: () => NOW, ...extra });

afterEach(() => tokens.clear());

// ------------------------------------------------------------------ tokens
describe('core/tokens', () => {
  test('reuses a token, fetches once for parallel calls, and retries once on an auth refusal', async () => {
    let fetched = 0;
    const fetchToken = async () => { fetched += 1; return { token: `t${fetched}`, expiresInSec: 3600 }; };
    const seen = await Promise.all([1, 2, 3].map(() => tokens.withToken('k', fetchToken, async (t) => t)));
    expect(seen).toEqual(['t1', 't1', 't1']);
    expect(fetched).toBe(1);

    let first = true;
    const out = await tokens.withToken('k', fetchToken, async (t) => {
      if (first) { first = false; throw new IntegrationError('revoked', { code: 'PROVIDER_AUTH', auth: true }); }
      return t;
    });
    expect(out).toBe('t2');
    expect(fetched).toBe(2);
  });

  test('keys change when credentials change', () => {
    expect(tokens.keyFor('c1', 'a', 'b')).not.toBe(tokens.keyFor('c1', 'a', 'c'));
    expect(tokens.keyFor('c1', 'a', 'b')).toBe(tokens.keyFor('c1', 'a', 'b'));
  });
});

// ------------------------------------------------------------------ Shopify
describe('Shopify client', () => {
  const gql = (pick) => (req) => req.method === 'POST' && /graphql\.json$/.test(req.url) && pick(req.json.query);
  const base = () => ctxFor({ account: 'https://Demo-Shop.myshopify.com/admin', credentials: { clientId: 'cid', clientSecret: 'shh' } });

  test('client-credentials token, then GraphQL with X-Shopify-Access-Token on the right API version', async () => {
    const { http, calls } = fakeHttp([
      [is('POST', /oauth\/access_token$/), () => ({ access_token: 'tok-1', scope: 'read_products', expires_in: 86399 })],
      [gql((q) => q.includes('shop {')), () => ({ data: { shop: { name: 'Demo', myshopifyDomain: 'demo-shop.myshopify.com' }, locations: { nodes: [{ name: 'Bengaluru', isActive: true }, { name: 'Old', isActive: false }] } } })],
    ]);
    const res = await shopify.createLiveClient({ ...base(), http }).testConnection();
    expect(res).toMatchObject({ account: 'demo-shop.myshopify.com', message: expect.stringContaining('locations: Bengaluru') });
    expect(calls[0].url).toBe('https://demo-shop.myshopify.com/admin/oauth/access_token');
    expect(new URLSearchParams(calls[0].body).get('grant_type')).toBe('client_credentials');
    expect(calls[1].url).toBe(`https://demo-shop.myshopify.com/admin/api/${shopify.API_VERSION}/graphql.json`);
    expect(calls[1].headers['x-shopify-access-token']).toBe('tok-1');
  });

  test('an older custom app token is used as it is; a bad domain is refused before any request', async () => {
    const { http, calls } = fakeHttp([[gql(() => true), () => ({ data: { shop: { name: 'S', myshopifyDomain: 'a.myshopify.com' }, locations: { nodes: [] } } })]]);
    await shopify.createLiveClient({ ...base(), credentials: { accessToken: 'shpat_x', clientSecret: 'shh' }, http }).testConnection();
    expect(calls).toHaveLength(1);
    expect(calls[0].headers['x-shopify-access-token']).toBe('shpat_x');
    await expect(shopify.createLiveClient({ ...base(), account: 'demo.com', http }).testConnection()).rejects.toMatchObject({ code: 'SHOP_DOMAIN_INVALID' });
  });

  test('THROTTLED is a retryable rate limit; ACCESS_DENIED is an auth problem', async () => {
    const throttled = fakeHttp([[is('POST', /access_token/), () => ({ access_token: 't', expires_in: 60 })], [gql(() => true), () => ({ errors: [{ message: 'Throttled', extensions: { code: 'THROTTLED' } }] })]]);
    await expect(shopify.createLiveClient({ ...base(), http: throttled.http }).testConnection()).rejects.toMatchObject({ code: 'PROVIDER_RATE_LIMIT', retryable: true });
    const denied = fakeHttp([[is('POST', /access_token/), () => ({ access_token: 't', expires_in: 60 })], [gql(() => true), () => ({ errors: [{ message: 'Access denied for locations', extensions: { code: 'ACCESS_DENIED' } }] })]]);
    await expect(shopify.createLiveClient({ ...base(), http: denied.http }).testConnection()).rejects.toMatchObject({ code: 'PROVIDER_AUTH', auth: true });
  });

  test('items: variants across pages with inventory item ids', async () => {
    const page = (after) => (after
      ? { productVariants: { nodes: [{ id: 'gid://shopify/ProductVariant/2', sku: '', displayName: 'Mug - Blue', product: { title: 'Mug' }, inventoryItem: { id: 'gid://shopify/InventoryItem/20', tracked: false } }], pageInfo: { hasNextPage: false } } }
      : { productVariants: { nodes: [{ id: 'gid://shopify/ProductVariant/1', sku: 'MUG-RED', displayName: 'Mug - Red', product: { title: 'Mug' }, inventoryItem: { id: 'gid://shopify/InventoryItem/10', tracked: true } }], pageInfo: { hasNextPage: true, endCursor: 'c1' } } });
    const { http } = fakeHttp([[is('POST', /access_token/), () => ({ access_token: 't', expires_in: 60 })], [gql((q) => q.includes('productVariants')), (req) => ({ data: page(req.json.variables.after) })]]);
    const items = await shopify.createLiveClient({ ...base(), http }).fetchItems();
    expect(items).toEqual([
      { externalId: 'gid://shopify/ProductVariant/1', name: 'Mug - Red', sku: 'MUG-RED', group: 'Mug', meta: { inventoryItemId: 'gid://shopify/InventoryItem/10', tracked: true } },
      { externalId: 'gid://shopify/ProductVariant/2', name: 'Mug - Blue', sku: undefined, group: 'Mug', meta: { inventoryItemId: 'gid://shopify/InventoryItem/20', tracked: false } },
    ]);
  });

  test('stock push: one inventorySetQuantities call at the chosen location, errors mapped back by index', async () => {
    const { http, calls } = fakeHttp([
      [is('POST', /access_token/), () => ({ access_token: 't', expires_in: 60 })],
      [gql((q) => q.includes('locations(first')), () => ({ data: { locations: { nodes: [{ id: 'gid://shopify/Location/1', name: 'Main', isActive: true }, { id: 'gid://shopify/Location/2', name: 'Bengaluru', isActive: true }] } } })],
      [gql((q) => q.includes('inventorySetQuantities')), () => ({ data: { inventorySetQuantities: { userErrors: [{ field: ['input', 'quantities', '1', 'inventoryItemId'], message: 'The specified inventory item could not be found.', code: 'INVALID_INVENTORY_ITEM' }] } } })],
    ]);
    const client = shopify.createLiveClient({ ...base(), settings: { locationName: 'bengaluru' }, http });
    const out = await client.pushStock([
      { externalId: 'v1', quantity: 5, meta: { inventoryItemId: 'ii1', tracked: true } },
      { externalId: 'v2', quantity: 0, meta: { inventoryItemId: 'ii2', tracked: true } },
      { externalId: 'v3', quantity: 2, meta: { inventoryItemId: 'ii3', tracked: false } },
      { externalId: 'v4', quantity: 2 },
    ]);
    expect(out).toEqual([
      { externalId: 'v1', ok: true },
      { externalId: 'v2', ok: false, error: 'The specified inventory item could not be found. (INVALID_INVENTORY_ITEM)' },
      { externalId: 'v3', ok: false, error: expect.stringContaining('Track quantity') },
      { externalId: 'v4', ok: false, error: expect.stringContaining('No Shopify inventory item') },
    ]);
    const mutation = calls.find((c) => c.json?.query.includes('inventorySetQuantities')).json.variables;
    expect(mutation.idempotencyKey).toMatch(/^[0-9a-f-]{36}$/);
    expect(mutation.input).toMatchObject({ name: 'available', reason: 'correction' });
    expect(mutation.input.quantities).toEqual([
      { inventoryItemId: 'ii1', locationId: 'gid://shopify/Location/2', quantity: 5, changeFromQuantity: null },
      { inventoryItemId: 'ii2', locationId: 'gid://shopify/Location/2', quantity: 0, changeFromQuantity: null },
    ]);
  });

  test('stock push with several locations and none chosen says so', async () => {
    const { http } = fakeHttp([
      [is('POST', /access_token/), () => ({ access_token: 't', expires_in: 60 })],
      [gql((q) => q.includes('locations(first')), () => ({ data: { locations: { nodes: [{ id: 'l1', name: 'A', isActive: true }, { id: 'l2', name: 'B', isActive: true }] } } })],
    ]);
    await expect(shopify.createLiveClient({ ...base(), http }).pushStock([{ externalId: 'v', quantity: 1, meta: { inventoryItemId: 'i' } }])).rejects.toMatchObject({ code: 'LOCATION_REQUIRED' });
  });

  test('orders: updated since the cursor; cancelled, shipped and restocked returns translated', async () => {
    const order = (id, extra) => ({ id: `gid://shopify/Order/${id}`, legacyResourceId: String(id), createdAt: '2026-11-12T05:00:00Z', updatedAt: '2026-11-12T06:00:00Z', cancelledAt: null, displayFulfillmentStatus: 'UNFULFILLED', lineItems: { nodes: [{ sku: 'MUG-RED', quantity: 2, variant: { id: 'gid://shopify/ProductVariant/1' }, originalUnitPriceSet: { shopMoney: { amount: '299.00' } } }] }, refunds: [], ...extra });
    const { http, calls } = fakeHttp([
      [is('POST', /access_token/), () => ({ access_token: 't', expires_in: 60 })],
      [gql((q) => q.includes('orders(first')), () => ({ data: { orders: { nodes: [
        order(1),
        order(2, { cancelledAt: '2026-11-12T06:05:00Z', updatedAt: '2026-11-12T06:05:00Z' }),
        order(3, { displayFulfillmentStatus: 'FULFILLED' }),
        order(4, { displayFulfillmentStatus: 'FULFILLED', refunds: [{ refundLineItems: { nodes: [{ quantity: 1, restockType: 'RETURN', lineItem: { sku: 'MUG-RED', variant: { id: 'gid://shopify/ProductVariant/1' } } }] } }] }),
      ], pageInfo: { hasNextPage: false } } } })],
    ]);
    const since = new Date('2026-11-12T04:00:00Z');
    const { orders, cursor } = await shopify.createLiveClient({ ...base(), http }).fetchOrders({ since });
    expect(calls.at(-1).json.variables.q).toBe("updated_at:>'2026-11-12T04:00:00.000Z'");
    expect(orders.map((o) => [o.externalOrderId, o.status])).toEqual([['1', 'open'], ['2', 'cancelled'], ['3', 'shipped'], ['4', 'returned']]);
    expect(orders[0].lines).toEqual([{ externalId: 'gid://shopify/ProductVariant/1', sku: 'MUG-RED', quantity: 2, unitPrice: 299 }]);
    expect(orders[3].returnLines).toEqual([{ externalId: 'gid://shopify/ProductVariant/1', sku: 'MUG-RED', quantity: 1 }]);
    expect(cursor.toISOString()).toBe('2026-11-12T06:05:00.000Z');
  });

  test('webhooks: HMAC with the client secret, order topics parsed, other topics ignored', () => {
    const { verifyWebhook, parseWebhook } = shopify.webhookHandlers('shh');
    const body = { id: 820982911946154500, created_at: '2026-11-12T05:00:00Z', updated_at: '2026-11-12T05:00:00Z', cancelled_at: null, fulfillment_status: null, line_items: [{ sku: 'MUG-RED', quantity: 1, variant_id: 7, price: '199.00' }], refunds: [] };
    const rawBody = Buffer.from(JSON.stringify(body));
    const headers = { 'x-shopify-hmac-sha256': shopify.sign(rawBody, 'shh'), 'x-shopify-topic': 'orders/create', 'x-shopify-webhook-id': 'wh-1' };
    expect(verifyWebhook({ headers, rawBody })).toBe(true);
    expect(verifyWebhook({ headers: { ...headers, 'x-shopify-hmac-sha256': shopify.sign(rawBody, 'other') }, rawBody })).toBe(false);
    expect(verifyWebhook({ headers: {}, rawBody })).toBe(false);
    const parsed = parseWebhook({ headers, body });
    expect(parsed).toMatchObject({ eventId: 'wh-1', topic: 'orders/create' });
    expect(parsed.orders[0]).toMatchObject({ status: 'open', lines: [{ externalId: 'gid://shopify/ProductVariant/7', sku: 'MUG-RED', quantity: 1, unitPrice: 199 }] });
    expect(parseWebhook({ headers: { ...headers, 'x-shopify-topic': 'products/update' }, body })).toMatchObject({ ignore: true });
  });

  test('registerWebhooks adds missing topics, keeps current ones and removes our old addresses', async () => {
    const url = 'https://app.example.com/api/webhooks/shopify/new-key';
    const { http, calls } = fakeHttp([
      [is('POST', /access_token/), () => ({ access_token: 't', expires_in: 60 })],
      [gql((q) => q.includes('webhookSubscriptions(first')), () => ({ data: { webhookSubscriptions: { nodes: [
        { id: 'w1', topic: 'ORDERS_CREATE', uri: url },
        { id: 'w2', topic: 'ORDERS_UPDATED', uri: 'https://app.example.com/api/webhooks/shopify/old-key' },
        { id: 'w3', topic: 'ORDERS_UPDATED', uri: 'https://someone-else.example.com/hook' },
      ] } } })],
      [gql((q) => q.includes('webhookSubscriptionDelete')), () => ({ data: { webhookSubscriptionDelete: { userErrors: [] } } })],
      [gql((q) => q.includes('webhookSubscriptionCreate')), () => ({ data: { webhookSubscriptionCreate: { userErrors: [] } } })],
    ]);
    expect(await shopify.createLiveClient({ ...base(), http }).registerWebhooks(url)).toEqual({ created: 2, existing: 1, removed: 1 });
    expect(calls.filter((c) => c.json?.query.includes('Delete')).map((c) => c.json.variables.id)).toEqual(['w2']);
    expect(calls.filter((c) => c.json?.query.includes('Create')).map((c) => c.json.variables.topic)).toEqual(['ORDERS_UPDATED', 'ORDERS_CANCELLED']);
  });
});

// ------------------------------------------------------------------ Amazon
describe('Amazon client', () => {
  const base = () => ctxFor({ account: 'A3SELLER', settings: { marketplaceId: 'A21TJRUUN4KGV', fulfillmentChannelCode: 'DEFAULT' }, credentials: { lwaClientId: 'amzn1.application-oa2-client.x', lwaClientSecret: 's', refreshToken: 'Atzr|r' } });
  const lwa = [is('POST', /api\.amazon\.com\/auth\/o2\/token$/), () => ({ access_token: 'Atza|a', token_type: 'bearer', expires_in: 3600 })];

  test('LWA refresh-token grant, then x-amz-access-token on the region host; checks the marketplace is joined', async () => {
    const participations = { payload: [{ marketplace: { id: 'A21TJRUUN4KGV', name: 'Amazon.in' }, participation: { isParticipating: true } }] };
    const { http, calls } = fakeHttp([lwa, [is('GET', /marketplaceParticipations$/), () => participations]]);
    const res = await amazon.createLiveClient({ ...base(), http }).testConnection();
    expect(res.message).toContain('Amazon.in');
    const form = new URLSearchParams(calls[0].body);
    expect(Object.fromEntries(form)).toEqual({ grant_type: 'refresh_token', refresh_token: 'Atzr|r', client_id: 'amzn1.application-oa2-client.x', client_secret: 's' });
    expect(calls[1].url).toBe('https://sellingpartnerapi-eu.amazon.com/sellers/v1/marketplaceParticipations');
    expect(calls[1].headers['x-amz-access-token']).toBe('Atza|a');

    const other = fakeHttp([lwa, [is('GET', /marketplaceParticipations$/), () => ({ payload: [{ marketplace: { id: 'ATVPDKIKX0DER', name: 'Amazon.com' }, participation: { isParticipating: true } }] })]]);
    await expect(amazon.createLiveClient({ ...base(), http: other.http }).testConnection()).rejects.toMatchObject({ code: 'MARKETPLACE_NOT_JOINED' });
  });

  test('sandbox mode uses the sandbox host', async () => {
    const { http, calls } = fakeHttp([lwa, [is('GET', /marketplaceParticipations$/), () => ({ payload: [] })]]);
    await amazon.createLiveClient({ ...base(), mode: 'sandbox', http }).testConnection();
    expect(calls[1].url).toBe('https://sandbox.sellingpartnerapi-eu.amazon.com/sellers/v1/marketplaceParticipations');
  });

  test('items: listings with product type and own-fulfilled quantity; FBA listings flagged', async () => {
    const { http, calls } = fakeHttp([lwa, [is('GET', /\/listings\/2021-08-01\/items\/A3SELLER$/), (req) => (req.query.pageToken
      ? { items: [{ sku: 'FBA-1', summaries: [{ marketplaceId: 'A21TJRUUN4KGV', asin: 'B02', productType: 'MUG', itemName: 'FBA mug' }], fulfillmentAvailability: [{ fulfillmentChannelCode: 'AMAZON_IN', quantity: 40 }] }], pagination: {} }
      : { items: [{ sku: 'MUG-RED', summaries: [{ marketplaceId: 'A21TJRUUN4KGV', asin: 'B01', productType: 'DRINKING_CUP', itemName: 'Red mug' }], fulfillmentAvailability: [{ fulfillmentChannelCode: 'DEFAULT', quantity: 7 }] }], pagination: { nextToken: 'p2' } })]]);
    const items = await amazon.createLiveClient({ ...base(), http }).fetchItems();
    expect(calls[1].query).toMatchObject({ marketplaceIds: 'A21TJRUUN4KGV', includedData: 'summaries,fulfillmentAvailability', pageSize: 20 });
    expect(items).toEqual([
      { externalId: 'MUG-RED', name: 'Red mug', sku: 'MUG-RED', group: 'DRINKING_CUP', quantity: 7, meta: { asin: 'B01', productType: 'DRINKING_CUP', fba: false } },
      { externalId: 'FBA-1', name: 'FBA mug', sku: 'FBA-1', group: 'MUG', quantity: undefined, meta: { asin: 'B02', productType: 'MUG', fba: true } },
    ]);
  });

  test('stock push: a fulfillment_availability patch per listing; refusals stay per listing, outages stop the run', async () => {
    const { http, calls } = fakeHttp([lwa, [is('PATCH', /\/items\/A3SELLER\//), (req) => {
      if (req.url.endsWith('/GONE')) throw new IntegrationError('Amazon rejected: SKU not found', { code: 'PROVIDER_REJECTED' });
      if (req.url.endsWith('/BAD')) return { sku: 'BAD', status: 'INVALID', issues: [{ code: '90220', message: 'quantity is required', severity: 'ERROR' }] };
      return { sku: 'MUG-RED', status: 'ACCEPTED', submissionId: 's1', issues: [] };
    }]]);
    const client = amazon.createLiveClient({ ...base(), http });
    const out = await client.pushStock([
      { externalId: 'MUG-RED', sku: 'MUG-RED', quantity: 4, meta: { productType: 'DRINKING_CUP' } },
      { externalId: 'BAD', sku: 'BAD', quantity: 1, meta: { productType: 'MUG' } },
      { externalId: 'GONE', sku: 'GONE', quantity: 1, meta: {} },
      { externalId: 'FBA-1', sku: 'FBA-1', quantity: 9, meta: { fba: true } },
    ]);
    expect(out).toEqual([
      { externalId: 'MUG-RED', ok: true },
      { externalId: 'BAD', ok: false, error: 'quantity is required' },
      { externalId: 'GONE', ok: false, error: 'Amazon rejected: SKU not found' },
      { externalId: 'FBA-1', ok: false, error: expect.stringContaining('Fulfilled by Amazon') },
    ]);
    const patch = calls.find((c) => c.method === 'PATCH');
    expect(patch.url).toBe('https://sellingpartnerapi-eu.amazon.com/listings/2021-08-01/items/A3SELLER/MUG-RED');
    expect(patch.query.marketplaceIds).toBe('A21TJRUUN4KGV');
    expect(patch.json).toEqual({ productType: 'DRINKING_CUP', patches: [{ op: 'replace', path: '/attributes/fulfillment_availability', value: [{ fulfillment_channel_code: 'DEFAULT', quantity: 4 }] }] });

    const down = fakeHttp([lwa, [is('PATCH', /items/), () => { throw new IntegrationError('Amazon is down', { code: 'PROVIDER_ERROR', retryable: true }); }]]);
    await expect(amazon.createLiveClient({ ...base(), http: down.http }).pushStock([{ externalId: 'A', sku: 'A', quantity: 1, meta: {} }])).rejects.toMatchObject({ code: 'PROVIDER_ERROR' });
  });

  test('orders: searchOrders v2026-01-01 for merchant orders, paged, statuses translated, cursor to Amazon\'s cut-off', async () => {
    const o = (id, status, updated) => ({ orderId: id, createdTime: '2026-11-12T03:00:00Z', lastUpdatedTime: updated, fulfillment: { fulfillmentStatus: status, fulfilledBy: 'MERCHANT' }, orderItems: [{ orderItemId: `${id}-1`, quantityOrdered: 2, product: { asin: 'B01', sellerSku: 'MUG-RED', price: { unitPrice: { amount: '349.00', currencyCode: 'INR' } } } }] });
    const { http, calls } = fakeHttp([lwa, [is('GET', /\/orders\/2026-01-01\/orders$/), (req) => (req.query.paginationToken
      ? { orders: [o('403-3', 'CANCELLED', '2026-11-12T05:00:00Z'), o('403-4', 'UNFULFILLABLE', '2026-11-12T05:10:00Z')], pagination: {}, lastUpdatedBefore: '2026-11-12T06:28:00Z' }
      : { orders: [o('403-1', 'UNSHIPPED', '2026-11-12T04:00:00Z'), o('403-2', 'SHIPPED', '2026-11-12T04:30:00Z')], pagination: { nextToken: 'n1' } })]]);
    const since = new Date('2026-11-12T02:00:00Z');
    const { orders, cursor } = await amazon.createLiveClient({ ...base(), http }).fetchOrders({ since });
    expect(calls[1].query).toEqual({ marketplaceIds: 'A21TJRUUN4KGV', lastUpdatedAfter: '2026-11-12T02:00:00.000Z', fulfilledBy: 'MERCHANT', maxResultsPerPage: 100, includedData: 'FULFILLMENT' });
    expect(calls[2].query).toEqual({ marketplaceIds: 'A21TJRUUN4KGV', paginationToken: 'n1' });
    expect(orders.map((x) => [x.externalOrderId, x.status])).toEqual([['403-1', 'open'], ['403-2', 'shipped'], ['403-3', 'cancelled'], ['403-4', 'cancelled']]);
    expect(orders[0].lines).toEqual([{ externalId: 'MUG-RED', sku: 'MUG-RED', quantity: 2, unitPrice: 349 }]);
    expect(cursor.toISOString()).toBe('2026-11-12T06:28:00.000Z');
  });

  test('an unknown marketplace is a clear configuration error', async () => {
    const { http } = fakeHttp([lwa]);
    await expect(amazon.createLiveClient({ ...base(), settings: { marketplaceId: 'NOPE' }, http }).fetchItems()).rejects.toMatchObject({ code: 'MARKETPLACE_INVALID' });
  });
});

// ------------------------------------------------------------------ Flipkart
describe('Flipkart client', () => {
  const base = () => ctxFor({ credentials: { appId: 'app', appSecret: 'sec' } });
  const token = [is('GET', /oauth-service\/oauth\/token$/), () => ({ access_token: 'fk-tok', token_type: 'bearer', expires_in: 5183999, scope: 'Seller_Api' })];
  const listing = (productId, locations, extra = {}) => ({ listing_id: `L-${productId}`, product_id: productId, listing_status: 'ACTIVE', fulfillment_profile: 'NON_FBF', locations, ...extra });

  test('Basic-auth client-credentials token, Bearer calls; sandbox host in sandbox mode', async () => {
    const { http, calls } = fakeHttp([token, [is('GET', /\/listings\/v3\//), () => ({ available: {}, unavailable: ['STOCKFLOW-CONNECTION-TEST'] })]]);
    await flipkart.createLiveClient({ ...base(), mode: 'sandbox', http }).testConnection();
    expect(calls[0].url).toBe('https://sandbox-api.flipkart.net/oauth-service/oauth/token');
    expect(calls[0].query).toEqual({ grant_type: 'client_credentials', scope: 'Seller_Api' });
    expect(calls[0].headers.authorization).toBe(`Basic ${Buffer.from('app:sec').toString('base64')}`);
    expect(calls[1].url).toBe('https://sandbox-api.flipkart.net/sellers/listings/v3/STOCKFLOW-CONNECTION-TEST');
    expect(calls[1].headers.authorization).toBe('Bearer fk-tok');
  });

  test('items: looks up StockFlow\'s SKUs 10 at a time and keeps product and location ids', async () => {
    const skus = Array.from({ length: 12 }, (_, i) => `SKU-${i + 1}`);
    const { http, calls } = fakeHttp([token, [is('GET', /\/listings\/v3\//), (req) => (req.url.includes('SKU-1,')
      ? { available: { 'SKU-1': listing('P1', [{ id: 'LOC-A', status: 'DISABLED', inventory: 0 }, { id: 'LOC-B', status: 'ENABLED', inventory: 6 }]) }, unavailable: [] }
      : { available: { 'SKU-12': listing('P12', [{ id: 'LOC-A', status: 'ENABLED', inventory: 3 }], { fulfillment_profile: 'FBF' }) } })]]);
    const items = await flipkart.createLiveClient({ ...base(), http }).fetchItems({ skus });
    expect(calls.slice(1).map((c) => c.url.split('/v3/')[1].split(',').length)).toEqual([10, 2]);
    expect(items).toEqual([
      { externalId: 'SKU-1', name: 'SKU-1', sku: 'SKU-1', group: 'ACTIVE', quantity: 6, meta: { productId: 'P1', listingId: 'L-P1', locationId: 'LOC-B', fulfilledByFlipkart: false } },
      { externalId: 'SKU-12', name: 'SKU-12', sku: 'SKU-12', group: 'ACTIVE', quantity: 3, meta: { productId: 'P12', listingId: 'L-P12', locationId: 'LOC-A', fulfilledByFlipkart: true } },
    ]);
    expect(await flipkart.createLiveClient({ ...base(), http }).fetchItems({ skus: [] })).toEqual([]);
  });

  test('a chosen location is used, and listings without it get no location', () => {
    expect(flipkart.pickLocation([{ id: 'A', status: 'ENABLED' }, { id: 'B' }], 'B')).toEqual({ id: 'B' });
    expect(flipkart.pickLocation([{ id: 'A', status: 'ENABLED' }], 'B')).toBeNull();
  });

  test('stock push: snake_case inventory update keyed by SKU; per-SKU failures reported', async () => {
    const { http, calls } = fakeHttp([token, [is('POST', /\/listings\/v3\/update\/inventory$/), () => ({
      'SKU-1': { status: 'SUCCESS', errors: [] },
      'SKU-2': { status: 'FAILURE', errors: [{ severity: 'ERROR', code: 'INVALID_LOCATION', description: 'Location LOC-X not mapped to listing' }] },
    })]]);
    const out = await flipkart.createLiveClient({ ...base(), http }).pushStock([
      { externalId: 'SKU-1', sku: 'SKU-1', quantity: 5, meta: { productId: 'P1', locationId: 'LOC-B' } },
      { externalId: 'SKU-2', sku: 'SKU-2', quantity: 0, meta: { productId: 'P2', locationId: 'LOC-X' } },
      { externalId: 'SKU-3', sku: 'SKU-3', quantity: 1, meta: { productId: 'P3' } },
      { externalId: 'SKU-4', sku: 'SKU-4', quantity: 1, meta: { productId: 'P4', locationId: 'L', fulfilledByFlipkart: true } },
    ]);
    expect(out).toEqual(expect.arrayContaining([
      { externalId: 'SKU-1', ok: true },
      { externalId: 'SKU-2', ok: false, error: 'Location LOC-X not mapped to listing' },
      { externalId: 'SKU-3', ok: false, error: expect.stringContaining('location unknown') },
      { externalId: 'SKU-4', ok: false, error: expect.stringContaining('Fulfilled by Flipkart') },
    ]));
    expect(out).toHaveLength(4);
    const push = calls.find((c) => c.method === 'POST');
    expect(push.url).toBe('https://api.flipkart.net/sellers/listings/v3/update/inventory');
    expect(push.json).toEqual({ 'SKU-1': { product_id: 'P1', locations: [{ id: 'LOC-B', inventory: 5 }] }, 'SKU-2': { product_id: 'P2', locations: [{ id: 'LOC-X', inventory: 0 }] } });
  });

  test('orders: one StockFlow order per order item from the three shipment searches and arrived returns', async () => {
    const item = (id, status, extra = {}) => ({ orderItemId: id, orderId: `OD${id}`, status, quantity: 2, sku: 'SKU-1', orderDate: '2026-11-12T03:00:00Z', priceComponents: { sellingPrice: 598 }, ...extra });
    const shipments = {
      preDispatch: [{ shipmentId: 's1', updatedAt: '2026-11-12T05:00:00Z', orderItems: [item('101', 'APPROVED'), item('102', 'PACKED')] }],
      postDispatch: [{ shipmentId: 's2', updatedAt: '2026-11-12T05:30:00Z', orderItems: [item('103', 'SHIPPED')] }],
      cancelled: [{ shipmentId: 's3', orderItems: [item('104', 'CANCELLED', { cancellationDate: '2026-11-12T05:40:00Z' })] }],
    };
    const { http, calls } = fakeHttp([
      token,
      [is('POST', /\/v3\/shipments\/filter\/$/), (req) => (req.json.filter.type === 'preDispatch'
        ? { hasMore: true, nextPageUrl: '/v3/shipments/filter?pageUrl=abc', shipments: shipments.preDispatch.slice(0, 1) }
        : { hasMore: false, shipments: shipments[req.json.filter.type] })],
      [is('GET', /\/sellers\/v3\/shipments\/filter\?pageUrl=abc$/), () => ({ hasMore: false, shipments: [] })],
      [is('GET', /\/v2\/returns$/), (req) => (req.query.source === 'customer_return'
        ? { hasMore: false, returnItems: [{ orderItemId: '105', quantity: 1, status: 'completed', updatedDate: '2026-11-12T06:00:00Z' }, { orderItemId: '106', quantity: 1, status: 'requested' }] }
        : { hasMore: false, returnItems: [] })],
    ]);
    const since = new Date('2026-11-12T04:00:00Z');
    const { orders, cursor } = await flipkart.createLiveClient({ ...base(), settings: { locationId: 'LOC-B' }, http }).fetchOrders({ since });

    const filters = calls.filter((c) => c.method === 'POST').map((c) => c.json.filter);
    expect(filters.map((f) => f.type)).toEqual(['preDispatch', 'postDispatch', 'cancelled']);
    expect(filters[0]).toMatchObject({ states: flipkart.SEARCHES[0].states, locationId: 'LOC-B', modifiedDate: { from: '2026-11-12T04:00:00.000Z', to: NOW.toISOString() } });
    expect(filters[2]).toMatchObject({ cancellationDate: { from: '2026-11-12T04:00:00.000Z' } });
    expect(calls.filter((c) => /returns/.test(c.url)).map((c) => c.query)).toEqual([
      { source: 'customer_return', modifiedAfter: '2026-11-12T04:00:00.000Z', modifiedBefore: NOW.toISOString(), locationId: 'LOC-B' },
      { source: 'courier_return', modifiedAfter: '2026-11-12T04:00:00.000Z', modifiedBefore: NOW.toISOString(), locationId: 'LOC-B' },
    ]);
    expect(orders.map((o) => [o.externalOrderId, o.status])).toEqual([['101', 'open'], ['102', 'open'], ['103', 'shipped'], ['104', 'cancelled'], ['105', 'returned']]);
    expect(orders[0].lines).toEqual([{ externalId: 'SKU-1', sku: 'SKU-1', quantity: 2, unitPrice: 299 }]);
    expect(orders[4]).toMatchObject({ lines: [], returnLines: [{ quantity: 1 }] });
    expect(cursor.toISOString()).toBe('2026-11-12T06:28:00.000Z');
  });
});

// ------------------------------------------------------------------ "Connect with ..." credentials
// What the OAuth flow stores must be enough for each live client: the
// seller's token plus StockFlow's own app keys from the server settings.
describe('clients with credentials from "Connect with ..."', () => {
  const env = require('../../backend/src/config/env');
  const platform = {
    shopifyApiSecret: 'sf-shopify-secret', amazonLwaClientId: 'sf-lwa-id', amazonLwaClientSecret: 'sf-lwa-secret', flipkartAppId: 'sf-fk', flipkartAppSecret: 'sf-fk-secret',
  };
  let saved;
  beforeAll(() => {
    saved = Object.fromEntries(Object.keys(platform).map((k) => [k, env[k]]));
    Object.assign(env, platform);
  });
  afterAll(() => Object.assign(env, saved));

  test('Flipkart: refresh-token grant with StockFlow\'s partner app', async () => {
    const { http, calls } = fakeHttp([
      [is('GET', /oauth-service\/oauth\/token$/), () => ({ access_token: 'fk-seller', expires_in: 5183999 })],
      [is('GET', /\/listings\/v3\//), () => ({ available: {}, unavailable: ['STOCKFLOW-CONNECTION-TEST'] })],
    ]);
    await flipkart.createLiveClient({ ...ctxFor({ credentials: { refreshToken: 'fk-refresh' } }), http }).testConnection();
    expect(calls[0].url).toBe('https://api.flipkart.net/oauth-service/oauth/token');
    expect(calls[0].query).toEqual({ grant_type: 'refresh_token', refresh_token: 'fk-refresh' });
    expect(calls[0].headers.authorization).toBe(`Basic ${Buffer.from('sf-fk:sf-fk-secret').toString('base64')}`);
    expect(calls[1].headers.authorization).toBe('Bearer fk-seller');
  });

  test('Amazon: the seller\'s refresh token with StockFlow\'s LWA app keys', async () => {
    const { http, calls } = fakeHttp([
      [is('POST', /api\.amazon\.com\/auth\/o2\/token$/), () => ({ access_token: 'Atza|t', expires_in: 3600 })],
      [is('GET', /marketplaceParticipations$/), () => ({ payload: [{ marketplace: { id: 'A21TJRUUN4KGV', name: 'Amazon.in' }, participation: { isParticipating: true } }] })],
    ]);
    await amazon.createLiveClient({ ...ctxFor({ account: 'A3SELLER', settings: { marketplaceId: 'A21TJRUUN4KGV' }, credentials: { refreshToken: 'Atzr|r' } }), http }).testConnection();
    expect(Object.fromEntries(new URLSearchParams(calls[0].body))).toMatchObject({ grant_type: 'refresh_token', refresh_token: 'Atzr|r', client_id: 'sf-lwa-id', client_secret: 'sf-lwa-secret' });
  });

  test('Shopify: webhooks of a store connected through StockFlow\'s app are checked with its secret', () => {
    const client = shopify.createLiveClient({ ...ctxFor({ account: 'demo.myshopify.com', credentials: { accessToken: 'shpca_x' } }), http: async () => ({}) });
    const raw = Buffer.from(JSON.stringify({ id: 1 }));
    const good = require('crypto').createHmac('sha256', 'sf-shopify-secret').update(raw).digest('base64');
    expect(client.verifyWebhook({ headers: { 'x-shopify-hmac-sha256': good }, rawBody: raw })).toBe(true);
    expect(client.verifyWebhook({ headers: { 'x-shopify-hmac-sha256': 'bad' }, rawBody: raw })).toBe(false);
  });
});
