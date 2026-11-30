// Stage 8: WhatsApp Business automation end to end in Simulated mode -
// consent on customers, templates, dispatch notices, payment reminders, the
// stock alert, delivery receipts and STOP replies through signed webhooks,
// the plan allowance, manual sends and what happens when Meta refuses.

const request = require('supertest');
const { useDatabase } = require('../helpers/db');
const { app, api, twoUnitWorld, product, stockUp } = require('../helpers/factory');
const models = require('../../backend/src/models');
const registry = require('../../backend/src/integrations');
const { IntegrationError } = require('../../backend/src/integrations/core/errors');
const { createSimulatedClient } = require('../../backend/src/integrations/whatsapp/simulator');
const automations = require('../../backend/src/integrations/whatsapp/automations');
const jobs = require('../../backend/src/jobs');
const queue = require('../../backend/src/queues');
const clock = require('../../backend/src/utils/clock');

const { Tenant, Customer, WhatsAppMessage, WhatsAppTemplate, AuditLog, IntegrationConnection } = models;

useDatabase();

// The event listener runs just after the request; wait for its row.
async function waitFor(fn, { tries = 40 } = {}) {
  for (let i = 0; i < tries; i += 1) {
    const v = await fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 25));
  }
  return fn();
}

describe('WhatsApp Business automation (Stage 8)', () => {
  let w;
  let faucet;
  const admin = () => api(w.admin.token);
  const mgr = () => api(w.managerU1.token);
  const base = (conn) => `/api/integrations/${conn._id}/whatsapp`;
  const keyOf = (conn) => conn.webhookUrl.split('/').pop();

  beforeAll(() => jobs.registerAll());
  afterEach(() => clock.reset());

  beforeEach(async () => {
    w = await twoUnitWorld();
    faucet = await product(w.u1, { name: 'Premium Faucet', codePrefix: 'F', sellingPrice: 3450, reorderLevel: 5 }, w.admin);
    await stockUp(w.u1, faucet, 20, 1000);
  });

  async function connect(settings = {}) {
    const res = await admin().post('/api/integrations').send({ provider: 'whatsapp', name: 'Sales WhatsApp', units: [w.u1._id], settings }).expect(201);
    await queue.drain();
    return (await admin().get(`/api/integrations/${res.body.data._id}`).expect(200)).body.data;
  }

  async function optIn(customer = w.customer, number = '98765 43210') {
    return admin().patch(`/api/customers/${customer._id}`).send({ whatsappNumber: number, whatsappOptIn: true, whatsappOptInSource: 'written' }).expect(200);
  }

  async function dispatchOrder(quantity = 1) {
    const so = await mgr().post('/api/sales').send({ unit: String(w.u1._id), customer: String(w.customer._id), lines: [{ product: String(faucet._id), quantity }] }).expect(201);
    await mgr().post(`/api/sales/${so.body.data._id}/dispatch`).expect(200);
    return so.body.data;
  }

  test('a simulated connection connects, reads its templates and shows what Meta needs', async () => {
    const conn = await connect();
    expect(conn).toMatchObject({ provider: 'whatsapp', state: 'connected', mode: 'simulated', pendingExternalConfiguration: true });
    expect(conn.sync.test.lastMessage).toMatch(/Simulated WhatsApp number .* is ready.*; 4 templates read, 3 approved/);
    expect(conn.extra).toEqual({ verifyToken: expect.stringMatching(/^[A-Za-z0-9_-]{32}$/), graphVersion: 'v26.0' });
    expect(conn.webhookUrl).toMatch(/\/api\/webhooks\/whatsapp\//);
    expect(conn.credentials).toEqual({});

    const tpl = await admin().get(`${base(conn)}/templates`).expect(200);
    expect(tpl.body.data.map((t) => `${t.name}:${t.status}:${t.variableCount}`)).toEqual(expect.arrayContaining([
      'stockflow_order_dispatched:APPROVED:3', 'stockflow_payment_reminder:APPROVED:5', 'stockflow_low_stock:APPROVED:3', 'stockflow_seasonal_offer:PENDING:1',
    ]));

    // Sandbox needs Meta's ids and keys; nothing secret ever comes back.
    const sandbox = await admin().patch(`/api/integrations/${conn._id}`).send({ mode: 'sandbox' }).expect(200);
    expect(sandbox.body.data.configuration.missing).toEqual(['Phone number ID', 'WhatsApp Business Account ID', 'Access token', 'App secret']);
    await admin().put(`/api/integrations/${conn._id}/credentials`).send({ values: { accessToken: 'EAAG-secret-token', appSecret: 'shh', businessAccountId: '1029384756' } }).expect(200);
    const got = await admin().get(`/api/integrations/${conn._id}`).expect(200);
    expect(JSON.stringify(got.body.data)).not.toContain('EAAG-secret-token');
    expect(got.body.data.credentials.accessToken).toMatchObject({ set: true });
  });

  test('the connection needs the WhatsApp module in the plan', async () => {
    await Tenant.updateOne({}, { $set: { 'subscription.plan': 'starter' } });
    const res = await admin().post('/api/integrations').send({ provider: 'whatsapp', name: 'X', units: [w.u1._id] }).expect(402);
    expect(res.body.error).toMatchObject({ code: 'PLAN_REQUIRED' });
    expect(res.body.error.message).toMatch(/WhatsApp automation is not part of your Starter plan/);
  });

  test('consent is recorded on the customer, audited, and cleared by a new number', async () => {
    const res = await optIn();
    expect(res.body.data.whatsapp).toMatchObject({ number: '919876543210', optIn: true, optInSource: 'written', optInBy: String(w.admin.user._id) });
    const log = await AuditLog.findOne({ action: 'customer.update', entityId: w.customer._id }).sort({ _id: -1 }).lean();
    expect(log.summary).toBe('Updated CUS-0001; WhatsApp opt-in recorded (written)');

    const moved = await admin().patch(`/api/customers/${w.customer._id}`).send({ whatsappNumber: '+91 99000 11223' }).expect(200);
    expect(moved.body.data.whatsapp).toMatchObject({ number: '919900011223', optIn: false });
    expect((await AuditLog.findOne({ action: 'customer.update' }).sort({ _id: -1 }).lean()).summary).toBe('Updated CUS-0001; WhatsApp number changed, opt-in cleared');

    const bad = await admin().patch(`/api/customers/${w.customer._id}`).send({ whatsappNumber: '12345' }).expect(400);
    expect(bad.body.error.code).toBe('INVALID_WHATSAPP_NUMBER');
    const created = await admin().post('/api/customers').send({ name: 'Walk-in Buyer', whatsappOptIn: true }).expect(400);
    expect(created.body.error.code).toBe('WHATSAPP_NUMBER_REQUIRED');
  });

  test('a dispatch notice goes out after the dispatch, once, and follows its receipts', async () => {
    const conn = await connect({ dispatchEnabled: true });
    await optIn();
    const so = await dispatchOrder();

    const queued = await waitFor(() => WhatsAppMessage.findOne({ purpose: 'order_dispatched' }).lean());
    expect(queued).toMatchObject({ status: 'queued', to: '919876543210', template: { name: 'stockflow_order_dispatched', language: 'en' }, variables: ['BuildMart Retail', so.number, 'Test Industries'], related: { kind: 'SalesOrder', number: so.number } });
    await queue.drain();
    const sent = await WhatsAppMessage.findById(queued._id).lean();
    expect(sent).toMatchObject({ status: 'sent', attempts: 1 });
    expect(sent.waMessageId).toMatch(/^wamid\.SIM/);

    // The hourly run looks for missed notices; there is none to add.
    expect(await automations.run(conn._id)).toMatchObject({ dispatch: 0 });
    expect(await WhatsAppMessage.countDocuments({ purpose: 'order_dispatched' })).toBe(1);

    // Receipts arrive as signed webhooks and only move forward.
    const sim = (event) => mgr().post(`${base(conn)}/messages/${sent._id}/simulate`).send({ event });
    expect((await sim('read').expect(200)).body.data.receipt).toEqual({ received: true });
    await queue.drain();
    expect(await WhatsAppMessage.findById(sent._id).lean()).toMatchObject({ status: 'read', readAt: expect.any(Date), deliveredAt: expect.any(Date) });
    await sim('deliver').expect(200);
    await queue.drain();
    expect((await WhatsAppMessage.findById(sent._id).lean()).status).toBe('read');

    const log = await mgr().get(`${base(conn)}/messages`).expect(200);
    expect(log.body.data).toHaveLength(1);
    expect(log.body.counts).toEqual({ read: 1 });
    expect(log.body.usage).toMatchObject({ used: 1, allowance: 3000, inPlan: true });
  });

  test('the catch-up never sends notices for orders dispatched before notices were switched on', async () => {
    await optIn();
    const old = await dispatchOrder(); // before any WhatsApp connection
    const conn = await connect({ dispatchEnabled: true });
    expect(conn.settings.dispatchEnabledAt).toEqual(expect.any(String));
    expect(await automations.run(conn._id)).toMatchObject({ dispatch: 0 });
    expect(await WhatsAppMessage.countDocuments({ 'related.number': old.number })).toBe(0);

    // Switching notices off and on again moves the start forward.
    await admin().patch(`/api/integrations/${conn._id}`).send({ settings: { dispatchEnabled: false } }).expect(200);
    const off = await admin().get(`/api/integrations/${conn._id}`).expect(200);
    expect(off.body.data.settings.dispatchEnabledAt).toBeUndefined();
  });

  test('moving to Live switches the automations off until someone switches them on', async () => {
    const conn = await connect({ dispatchEnabled: true, reminderEnabled: true, lowStockEnabled: true });
    const live = await admin().patch(`/api/integrations/${conn._id}`).send({ mode: 'live' }).expect(200);
    expect(live.body.data.settings).toMatchObject({ dispatchEnabled: false, reminderEnabled: false, lowStockEnabled: false });
    expect(live.body.data.settings).not.toHaveProperty('stockPushEnabled');
    const created = await admin().post('/api/integrations').send({ provider: 'whatsapp', name: 'Live one', units: [w.u1._id], mode: 'live', settings: { dispatchEnabled: true } }).expect(201);
    expect(created.body.data.settings.dispatchEnabled).toBe(false);
  });

  test('no opt-in, no message: a number without consent is logged as skipped, no number is silent', async () => {
    await connect({ dispatchEnabled: true });
    await admin().patch(`/api/customers/${w.customer._id}`).send({ whatsappNumber: '98765 43210' }).expect(200);
    await dispatchOrder();
    const skipped = await waitFor(() => WhatsAppMessage.findOne({}).lean());
    expect(skipped).toMatchObject({ status: 'skipped', skipReason: 'This contact has not agreed to WhatsApp messages (no opt-in recorded)' });
    expect(await queue.drain()).toEqual(expect.anything());

    const other = await Customer.create({ code: 'CUS-0002', name: 'No Phone Ltd' });
    const so = await mgr().post('/api/sales').send({ unit: String(w.u1._id), customer: String(other._id), lines: [{ product: String(faucet._id), quantity: 1 }] }).expect(201);
    await mgr().post(`/api/sales/${so.body.data._id}/dispatch`).expect(200);
    await new Promise((r) => setTimeout(r, 200));
    expect(await WhatsAppMessage.countDocuments({})).toBe(1);
  });

  test('payment reminders on the chosen days, once each, never for paid invoices', async () => {
    const conn = await connect({ reminderEnabled: true, reminderDays: '-3, 0, 7' });
    await optIn();
    const so = await dispatchOrder(2);
    const inv = (await mgr().post(`/api/sales/${so._id}/invoice`).send({ dueInDays: 10 }).expect(201)).body.data;
    const due = new Date(inv.dueDate);

    // 3 days before the due date, at 11:00 India time.
    const at = (daysFromDue) => new Date(Date.parse(new Date(due.getTime() + 330 * 60000).toISOString().slice(0, 10)) + daysFromDue * 86400000 + (11 * 60 - 330) * 60000);
    clock.set(at(-3));
    expect(await automations.run(conn._id, clock.now())).toMatchObject({ reminders: 1 });
    expect(await automations.run(conn._id, clock.now())).toMatchObject({ reminders: 0 });
    await queue.drain();
    const reminder = await WhatsAppMessage.findOne({ purpose: 'payment_reminder' }).lean();
    expect(reminder).toMatchObject({ status: 'sent', related: { kind: 'Invoice', number: inv.number } });
    expect(reminder.variables[0]).toBe('BuildMart Retail');
    expect(reminder.variables[1]).toBe(inv.number);
    expect(reminder.variables[2]).toBe(inv.total.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
    expect(reminder.variables[4]).toMatch(/^\d{1,2} [A-Z][a-z]{2} \d{4}$/);

    // Not on a day that is not in the list, nor before the send hour.
    clock.set(at(-2));
    expect(await automations.run(conn._id, clock.now())).toMatchObject({ reminders: 0 });
    clock.set(new Date(at(0).getTime() - 3 * 3600000)); // 08:00
    expect(await automations.run(conn._id, clock.now())).toMatchObject({ reminders: 0 });

    // Paid before day 7: no more reminders.
    await mgr().post(`/api/invoices/${inv._id}/pay`).send({}).expect(200);
    clock.set(at(7));
    expect(await automations.run(conn._id, clock.now())).toMatchObject({ reminders: 0 });
    expect(await WhatsAppMessage.countDocuments({ purpose: 'payment_reminder' })).toBe(1);
  });

  test('the daily stock alert goes to the team numbers with the low items', async () => {
    const conn = await connect({ lowStockEnabled: true, teamNumbers: '98450 12345, +91 98450 54321' });
    await dispatchOrder(17); // 3 left, reorder level 5
    const res = await mgr().post(`${base(conn)}/run`).expect(200);
    expect(res.body.data).toMatchObject({ lowStock: 2 });
    await queue.drain();
    const alerts = await WhatsAppMessage.find({ purpose: 'low_stock' }).sort({ to: 1 }).lean();
    expect(alerts.map((a) => [a.to, a.status])).toEqual([['919845012345', 'sent'], ['919845054321', 'sent']]);
    expect(alerts[0].variables).toEqual(['Existing Business Unit (U1)', '1', `${faucet.code} Premium Faucet (3${faucet.uom ? ` ${faucet.uom}` : ''} left).`]);
    expect((await mgr().post(`${base(conn)}/run`).expect(200)).body.data).toMatchObject({ lowStock: 0 });
  });

  test('webhooks: the verification handshake, signatures, and STOP replies', async () => {
    const conn = await connect({ dispatchEnabled: true });
    const hook = `/api/webhooks/whatsapp/${keyOf(conn)}`;
    const ok = await request(app).get(hook).query({ 'hub.mode': 'subscribe', 'hub.verify_token': conn.extra.verifyToken, 'hub.challenge': '1158201444' }).expect(200);
    expect(ok.text).toBe('1158201444');
    await request(app).get(hook).query({ 'hub.mode': 'subscribe', 'hub.verify_token': 'guess', 'hub.challenge': '1' }).expect(403);
    await request(app).post(hook).set('content-type', 'application/json').set('x-hub-signature-256', 'sha256=00').send('{"object":"whatsapp_business_account"}').expect(401);

    await optIn();
    await dispatchOrder();
    await waitFor(() => WhatsAppMessage.findOne({ status: 'queued' }).lean());
    await queue.drain();
    const msg = await WhatsAppMessage.findOne({}).lean();
    await mgr().post(`${base(conn)}/messages/${msg._id}/simulate`).send({ event: 'reply_stop' }).expect(200);
    await queue.drain();
    expect((await Customer.findById(w.customer._id).lean()).whatsapp).toMatchObject({ optIn: false, optedOutAt: expect.any(Date) });
    expect((await AuditLog.findOne({ action: 'customer.whatsapp_opt_out' }).lean()).summary).toBe('CUS-0001 BuildMart Retail replied STOP on WhatsApp - opt-out recorded');

    // The next dispatch is not sent.
    await dispatchOrder();
    const next = await waitFor(() => WhatsAppMessage.findOne({ _id: { $ne: msg._id } }).lean());
    expect(next).toMatchObject({ status: 'skipped' });
  });

  test('a message queued before an opt-out is not sent', async () => {
    const conn = await connect({ dispatchEnabled: true });
    await optIn();
    await dispatchOrder();
    const queued = await waitFor(() => WhatsAppMessage.findOne({ status: 'queued' }).lean());
    await admin().patch(`/api/customers/${w.customer._id}`).send({ whatsappOptIn: false }).expect(200);
    await queue.drain();
    expect(await WhatsAppMessage.findById(queued._id).lean()).toMatchObject({ status: 'skipped', skipReason: expect.stringMatching(/opted out/) });
    expect(conn.state).toBe('connected');
  });

  test('the monthly allowance stops sending, and says so', async () => {
    await Tenant.updateOne({}, { $set: { 'subscription.plan': 'growth' } });
    const conn = await connect();
    const tenant = (await Tenant.findOne({}).lean())._id;
    await WhatsAppMessage.insertMany(Array.from({ length: 1000 }, (_, i) => ({ tenant, connection: conn._id, purpose: 'manual', to: '919876543210', status: 'delivered', dedupeKey: `old:${i}` })));
    const res = await mgr().post(`${base(conn)}/messages`).send({ to: '+91 98765 43210', template: 'stockflow_low_stock', variables: ['U1', '1', 'x'] }).expect(409);
    expect(res.body.error).toMatchObject({ code: 'MESSAGE_NOT_SENT', message: 'This month\'s WhatsApp allowance (1000 messages) is used up' });
  });

  test('sending by hand: checks, permissions and the audit trail', async () => {
    const conn = await connect();
    const send = (body, who = mgr()) => who.post(`${base(conn)}/messages`).send(body);
    expect((await send({ to: '+91 98765 43210', template: 'stockflow_low_stock', variables: ['U1', '2', 'a, b'] }).expect(201)).body.data).toMatchObject({ purpose: 'test', status: 'queued', contact: { kind: 'manual', name: '+91 98765 43210' } });
    expect((await send({ customer: String(w.customer._id), template: 'stockflow_low_stock', variables: ['a', 'b', 'c'] })).body.error.code).toBe('WHATSAPP_NUMBER_REQUIRED');
    await admin().patch(`/api/customers/${w.customer._id}`).send({ whatsappNumber: '98765 43210' }).expect(200);
    expect((await send({ customer: String(w.customer._id), template: 'stockflow_low_stock', variables: ['a', 'b', 'c'] }).expect(409)).body.error.code).toBe('NO_OPT_IN');
    expect((await send({ to: '98765 43210', template: 'stockflow_low_stock', variables: ['a'] }).expect(400)).body.error.code).toBe('TEMPLATE_VALUES');
    expect((await send({ to: '98765 43210', template: 'nope', variables: [] }).expect(400)).body.error.code).toBe('TEMPLATE_UNKNOWN');
    expect((await send({ to: '98765 43210', template: 'stockflow_seasonal_offer', variables: ['a'] }).expect(400)).body.error.code).toBe('TEMPLATE_NOT_APPROVED');
    expect((await send({ to: '98765 43210', customer: String(w.customer._id), template: 'x' }).expect(400)).body.error.code).toBe('VALIDATION_ERROR');
    await send({ to: '98765 43210', template: 'stockflow_low_stock', variables: ['a', 'b', 'c'] }, api(w.viewer.token)).expect(403);
    await api(w.viewer.token).get(`${base(conn)}/messages`).expect(403);
    expect(await AuditLog.countDocuments({ action: 'whatsapp.send' })).toBe(1);
  });

  test('Meta refusing the token fails the message and puts the connection in error; a network blip is retried', async () => {
    const real = registry.get('whatsapp');
    let mode = 'auth';
    const restore = registry.replaceForTest('whatsapp', {
      ...real,
      createClient(ctx) {
        const c = createSimulatedClient(ctx);
        c.handleWebhook = real.createClient(ctx).handleWebhook;
        c.sendTemplate = async () => {
          if (mode === 'auth') throw new IntegrationError('WhatsApp refused the access token: Error validating access token', { code: 'PROVIDER_AUTH', auth: true });
          throw new IntegrationError('Could not reach WhatsApp: ECONNRESET', { code: 'PROVIDER_UNREACHABLE', retryable: true });
        };
        return c;
      },
    });
    try {
      const conn = await connect();
      await mgr().post(`${base(conn)}/messages`).send({ to: '98765 43210', template: 'stockflow_low_stock', variables: ['a', 'b', 'c'] }).expect(201);
      await queue.drain();
      const failed = await WhatsAppMessage.findOne({}).lean();
      expect(failed).toMatchObject({ status: 'failed', error: { code: 'PROVIDER_AUTH' } });
      expect((await IntegrationConnection.findById(conn._id).lean()).status).toBe('error');

      // Never reached WhatsApp, so it may be sent again once fixed.
      await IntegrationConnection.updateOne({ _id: conn._id }, { $set: { status: 'connected' } });
      mode = 'network';
      await mgr().post(`${base(conn)}/messages/${failed._id}/retry`).expect(200);
      await queue.drain();
      expect(await WhatsAppMessage.findById(failed._id).lean()).toMatchObject({ status: 'queued', error: { code: 'PROVIDER_UNREACHABLE' } });
      const job = await models.Job.findOne({ type: 'whatsapp.send' }).sort({ _id: -1 }).lean();
      expect(job).toMatchObject({ state: 'failed', attempts: 1 });
    } finally {
      restore();
    }
  });

  test('a webhook only touches its own company\'s messages and connection', async () => {
    const conn = await connect();
    const other = await Tenant.create({ name: 'Other Co', state: 'KA', subscription: { status: 'active', plan: 'business', currentPeriodStart: new Date('2024-01-01'), currentPeriodEnd: new Date('2099-01-01') } });
    await WhatsAppMessage.collection.insertOne({ tenant: other._id, connection: conn._id, purpose: 'manual', to: '919876543210', status: 'sent', waMessageId: 'wamid.OTHER', createdAt: new Date() });
    const { webhookFor } = require('../../backend/src/integrations/whatsapp/simulator');
    const req = webhookFor(conn._id, 'read', { waMessageId: 'wamid.OTHER', to: '919876543210' });
    await request(app).post(`/api/webhooks/whatsapp/${keyOf(conn)}`).set(req.headers).send(req.rawBody.toString()).expect(200);
    await queue.drain();
    expect((await WhatsAppMessage.collection.findOne({ waMessageId: 'wamid.OTHER' })).status).toBe('sent');
    expect(await WhatsAppTemplate.countDocuments({})).toBe(4);
  });
});
