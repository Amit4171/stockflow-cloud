// Shopify's mandatory privacy webhooks (customers/redact, shop/redact,
// customers/data_request) at /api/webhooks/shopify/compliance.

const crypto = require('crypto');
const request = require('supertest');
const { useDatabase } = require('../helpers/db');
const { app, api, twoUnitWorld, product, stockUp } = require('../helpers/factory');
const env = require('../../backend/src/config/env');
const channelOrders = require('../../backend/src/inventory/channelOrderService');
const jobs = require('../../backend/src/jobs');
const { IntegrationConnection, WebhookInbox, ChannelOrder, IntegrationLog, AuditLog, Inventory } = require('../../backend/src/models');

useDatabase();

const SECRET = 'sf-shopify-secret';
const SHOP = 'demo-shop.myshopify.com';

describe('Shopify compliance webhooks', () => {
  let w;
  let conn;
  let saved;

  beforeAll(() => {
    jobs.registerAll();
    saved = env.shopifyApiSecret;
    env.shopifyApiSecret = SECRET;
  });
  afterAll(() => {
    env.shopifyApiSecret = saved;
  });

  beforeEach(async () => {
    w = await twoUnitWorld();
    conn = (await api(w.admin.token).post('/api/integrations').send({ provider: 'shopify', name: 'Store', units: [w.u1._id], mode: 'live', account: SHOP }).expect(201)).body.data;
    await api(w.admin.token).put(`/api/integrations/${conn._id}/credentials`).send({ values: { accessToken: 'shpca_token' } }).expect(200);
    const faucet = await product(w.u1, { name: 'Faucet', codePrefix: 'F', catalogKey: 'FAUCET' }, w.admin);
    await stockUp(w.u1, faucet, 20, 10);
    for (const [id, name] of [['1001', 'Asha Verma'], ['1002', 'Ravi Kumar']]) {
      await channelOrders.ingestOrder({ channel: 'shopify', externalOrderId: id, unit: w.u1._id, customerName: name, lines: [{ sku: 'FAUCET', quantity: 1 }] }, w.admin.user);
      await WebhookInbox.create({ connection: conn._id, provider: 'shopify', eventId: `evt-${id}`, topic: 'orders/create', status: 'processed', payload: { id: Number(id), email: `${id}@example.com` } });
    }
  });

  const send = (topic, body, secret = SECRET) => {
    const raw = JSON.stringify(body);
    const hmac = crypto.createHmac('sha256', secret).update(raw).digest('base64');
    return request(app).post('/api/webhooks/shopify/compliance').set('content-type', 'application/json').set('x-shopify-topic', topic).set('x-shopify-hmac-sha256', hmac).send(raw);
  };

  test('a wrong signature gets 401 and changes nothing', async () => {
    const res = await send('shop/redact', { shop_domain: SHOP }, 'not-the-secret');
    expect(res.status).toBe(401);
    expect(await WebhookInbox.countDocuments({ connection: conn._id })).toBe(2);
  });

  test('customers/redact removes that customer\'s orders from stored webhooks and clears the name', async () => {
    const res = await send('customers/redact', { shop_id: 1, shop_domain: SHOP, customer: { id: 77, email: '1001@example.com' }, orders_to_redact: [1001] });
    expect(res.status).toBe(200);
    expect(res.body.connections).toBe(1);
    const hook = await WebhookInbox.findOne({ eventId: 'evt-1001' }).lean();
    expect(hook.payload).toBeUndefined();
    expect((await WebhookInbox.findOne({ eventId: 'evt-1002' }).lean()).payload.email).toBe('1002@example.com');
    expect((await ChannelOrder.findOne({ externalOrderId: '1001' }).lean()).customerName).toBeUndefined();
    expect((await ChannelOrder.findOne({ externalOrderId: '1002' }).lean()).customerName).toBe('Ravi Kumar');
    expect((await IntegrationLog.findOne({ connection: conn._id, action: 'privacy' }).lean()).message).toMatch(/erase customer 77/);
    expect(await AuditLog.countDocuments({ action: 'integration.privacy.customers_redact' })).toBe(1);
  });

  test('shop/redact deletes the store\'s data and credentials; orders and stock stay', async () => {
    const before = await Inventory.findOne({ unit: w.u1._id }).lean();
    const res = await send('shop/redact', { shop_id: 1, shop_domain: SHOP });
    expect(res.status).toBe(200);
    expect(await WebhookInbox.countDocuments({ connection: conn._id })).toBe(0);
    const raw = await IntegrationConnection.findById(conn._id).lean();
    expect(raw.credentials || {}).toEqual({});
    expect(raw.enabled).toBe(false);
    const orders = await ChannelOrder.find({ channel: 'shopify' }).lean();
    expect(orders).toHaveLength(2);
    expect(orders.every((o) => o.customerName === undefined)).toBe(true);
    const after = await Inventory.findOne({ unit: w.u1._id }).lean();
    expect(after.reserved).toBe(before.reserved);
  });

  test('customers/data_request is recorded with what StockFlow holds; nothing is deleted', async () => {
    const res = await send('customers/data_request', { shop_domain: SHOP, customer: { id: 77 }, orders_requested: [1001, 1002], data_request: { id: 9 } });
    expect(res.status).toBe(200);
    const entry = await IntegrationLog.findOne({ connection: conn._id, action: 'privacy' }).lean();
    expect(entry.status).toBe('warning');
    expect(entry.message).toMatch(/customer name on 2 order\(s\) and 2 stored webhook\(s\)/);
    expect(await WebhookInbox.countDocuments({ connection: conn._id })).toBe(2);
  });

  test('a shop StockFlow does not know is answered 200 (Shopify sends these for every install)', async () => {
    const res = await send('shop/redact', { shop_domain: 'someone-else.myshopify.com' });
    expect(res.status).toBe(200);
    expect(res.body.connections).toBe(0);
  });
});
