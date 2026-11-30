// Plans, quotes, checkout/verify, webhooks, plan changes, limits, read-only
// mode and the platform owner's endpoints.

const crypto = require('node:crypto');
const request = require('supertest');
const { useDatabase } = require('../helpers/db');
const { app, api } = require('../helpers/factory');
const { Tenant, BillingPayment } = require('../../backend/src/models');
const env = require('../../backend/src/config/env');
const clock = require('../../backend/src/utils/clock');
const { withTenant } = require('../../backend/src/security/tenantContext');
const { assertWithinLimit } = require('../../backend/src/billing/entitlementService');

useDatabase();
afterEach(() => clock.reset());

const DAY = 86400000;
const NOW = new Date('2026-11-12T06:30:00Z'); // noon in Bengaluru

let seq = 0;
// Signs a fresh company up through the API, then (optionally) puts it on a
// given subscription by editing the tenant directly.
async function company({ subscription, state = 'KA', email } = {}) {
  seq += 1;
  const res = await api().post('/api/auth/register').send({
    name: 'Owner', email: email || `owner${seq}@co.test`, password: 'Password@123', companyName: `Company ${seq}`, state,
  });
  expect(res.status).toBe(201);
  const tenantId = res.body.data.user.tenant;
  if (subscription) await Tenant.updateOne({ _id: tenantId }, { $set: { subscription } });
  return { token: res.body.data.token, tenantId, as: api(res.body.data.token) };
}

const paid = (plan, extra = {}) => ({
  status: 'active', plan, cycle: 'monthly', extraUnits: 0, modules: [],
  currentPeriodStart: new Date(NOW.getTime() - 10 * DAY), currentPeriodEnd: new Date(NOW.getTime() + 20 * DAY),
  periodValue: 0, ...extra,
});

// Runs checkout -> test gateway "pay" -> verify, the way the browser does.
async function buy(co, selection) {
  const order = await co.as.post('/api/billing/checkout').send({ selection });
  expect(order.status).toBe(201);
  const signed = await co.as.post('/api/billing/mock/pay').send({ orderId: order.body.data.orderId });
  const verified = await co.as.post('/api/billing/verify').send(signed.body.data);
  return { order: order.body.data, signed: signed.body.data, verified };
}

describe('trial', () => {
  test('a new company gets 14 days of Growth with every module', async () => {
    clock.set(NOW);
    const co = await company();
    const me = await co.as.get('/api/auth/me');
    expect(me.body.data.subscription).toMatchObject({ state: 'trialing', plan: 'growth', readOnly: false, daysLeft: 14 });
    expect(me.body.data.subscription.modules).toEqual(expect.arrayContaining(['manufacturing', 'transfers', 'reports']));
  });

  test('after the trial the account is read-only, but data stays readable and billing stays open', async () => {
    clock.set(NOW);
    const co = await company();
    await co.as.post('/api/units').send({ code: 'U1', name: 'Plant' });

    clock.set(new Date(NOW.getTime() + 15 * DAY));
    const blocked = await co.as.post('/api/units').send({ code: 'U2', name: 'Second' });
    expect(blocked.status).toBe(402);
    expect(blocked.body.error.code).toBe('SUBSCRIPTION_INACTIVE');
    expect((await co.as.get('/api/units')).body.data).toHaveLength(1);
    expect((await co.as.get('/api/billing/subscription')).body.data.subscription.state).toBe('expired');

    // They can choose to carry on for free (one unit fits the free plan)...
    const free = await co.as.post('/api/billing/change').send({ selection: { plan: 'free' } });
    expect(free.status).toBe(200);
    expect((await co.as.get('/api/auth/me')).body.data.subscription).toMatchObject({ state: 'free', readOnly: false });
  });
});

describe('modules and limits', () => {
  test('a module outside the plan answers 402 PLAN_REQUIRED, the rest works', async () => {
    const co = await company({ subscription: paid('starter') });
    const mfg = await co.as.get('/api/production');
    expect(mfg.status).toBe(402);
    expect(mfg.body.error).toMatchObject({ code: 'PLAN_REQUIRED', details: { module: 'manufacturing' } });
    expect((await co.as.get('/api/purchases')).status).toBe(200);
    expect((await co.as.get('/api/transfers')).status).toBe(200);
    expect((await co.as.get('/api/reports/movements')).status).toBe(402);
  });

  test('a custom plan unlocks exactly the modules picked', async () => {
    const co = await company({ subscription: paid('enterprise', { modules: ['inventory', 'manufacturing'] }) });
    expect((await co.as.get('/api/production')).status).toBe(200);
    expect((await co.as.get('/api/bom')).status).toBe(200);
    expect((await co.as.get('/api/sales')).status).toBe(402);
    expect((await co.as.get('/api/suppliers')).status).toBe(402);
    // Core screens come with everything.
    expect((await co.as.get('/api/inventory')).status).toBe(200);
    expect((await co.as.get('/api/dashboard')).status).toBe(200);
  });

  test('unit and user limits: Free allows 1 unit and 3 users', async () => {
    const co = await company({ subscription: { status: 'free', plan: 'free' } });
    expect((await co.as.post('/api/units').send({ code: 'U1', name: 'Shop' })).status).toBe(201);
    const second = await co.as.post('/api/units').send({ code: 'U2', name: 'Godown' });
    expect(second.status).toBe(402);
    expect(second.body.error).toMatchObject({ code: 'LIMIT_REACHED', details: { limit: 'units', allowed: 1, used: 1 } });

    for (const n of [1, 2]) {
      expect((await co.as.post('/api/users').send({ name: `Staff ${n}`, email: `staff${n}.${seq}@co.test`, password: 'Password@123', role: 'viewer' })).status).toBe(201);
    }
    const fourth = await co.as.post('/api/users').send({ name: 'Staff 3', email: `staff3.${seq}@co.test`, password: 'Password@123', role: 'viewer' });
    expect(fourth.body.error.code).toBe('LIMIT_REACHED');
  });

  test('an extra unit add-on raises the unit limit', async () => {
    const co = await company({ subscription: paid('enterprise', { modules: ['inventory'], extraUnits: 1 }) });
    expect((await co.as.post('/api/units').send({ code: 'U1', name: 'Plant A' })).status).toBe(201);
    expect((await co.as.post('/api/units').send({ code: 'U2', name: 'Plant B' })).status).toBe(201);
    expect((await co.as.post('/api/units').send({ code: 'U3', name: 'Plant C' })).status).toBe(402);
  });

  test('the free plan caps invoices per calendar month (IST)', async () => {
    const co = await company({ subscription: { status: 'free', plan: 'free' } });
    // 100 bare invoice rows for this company, dated today (only counts matter here).
    const { Types, connection } = require('mongoose');
    const docs = Array.from({ length: 100 }, (_, i) => ({ tenant: new Types.ObjectId(co.tenantId), salesOrder: new Types.ObjectId(), number: `INV-X-${i}`, createdAt: new Date() }));
    await connection.collection('invoices').insertMany(docs);
    await expect(withTenant(co.tenantId, () => assertWithinLimit('invoicesPerMonth'))).rejects.toMatchObject({ status: 402, code: 'LIMIT_REACHED' });
  });
});

describe('paying', () => {
  test('the server sets the price; a price sent by the browser is ignored', async () => {
    clock.set(NOW);
    const co = await company({ state: 'KA' });
    const order = await co.as.post('/api/billing/checkout').send({ selection: { plan: 'growth', price: 1 }, amount: 100 });
    expect(order.status).toBe(201);
    // ₹3,999 + 18% GST = ₹4,718.82
    expect(order.body.data.amount).toBe(471882);
  });

  test('checkout -> pay -> verify activates the plan and issues a GST invoice', async () => {
    clock.set(NOW);
    const co = await company({ state: 'KA' });
    const { verified } = await buy(co, { plan: 'growth', cycle: 'yearly' });
    expect(verified.status).toBe(200);
    // Yearly = 10 months for 12; Karnataka buyer from a Karnataka seller = CGST + SGST.
    expect(verified.body.data).toMatchObject({ status: 'paid', subtotal: 3999000, amount: 4718820, invoiceNumber: 'SF/2026-27/00001' });
    expect(verified.body.data.gst).toMatchObject({ kind: 'CGST+SGST', cgst: 359910, sgst: 359910, igst: 0 });

    const sub = (await co.as.get('/api/auth/me')).body.data.subscription;
    expect(sub).toMatchObject({ state: 'active', plan: 'growth', cycle: 'yearly' });
    expect(new Date(sub.currentPeriodEnd).toISOString()).toBe('2027-11-12T06:30:00.000Z');

    const invoice = await co.as.get(`/api/billing/invoices/${verified.body.data._id}`);
    expect(invoice.body.data.seller.state).toBe('KA');
  });

  test('a buyer in another state is charged IGST', async () => {
    const co = await company({ state: 'MH' });
    const { verified } = await buy(co, { plan: 'starter' });
    expect(verified.body.data.gst).toMatchObject({ kind: 'IGST', igst: 26982, cgst: 0 });
  });

  test('verifying twice (or after the webhook) does not charge or extend twice', async () => {
    const co = await company();
    const { signed, verified } = await buy(co, { plan: 'starter' });
    const again = await co.as.post('/api/billing/verify').send(signed);
    expect(again.body.data.invoiceNumber).toBe(verified.body.data.invoiceNumber);
    expect(await withTenant(co.tenantId, () => BillingPayment.countDocuments({ status: 'paid' }))).toBe(1);
  });

  test('a forged signature activates nothing', async () => {
    const co = await company();
    const order = await co.as.post('/api/billing/checkout').send({ selection: { plan: 'business' } });
    const res = await co.as.post('/api/billing/verify').send({ orderId: order.body.data.orderId, paymentId: 'pay_fake123456', signature: 'a'.repeat(64) });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('BAD_SIGNATURE');
    expect((await co.as.get('/api/auth/me')).body.data.subscription.state).toBe('trialing');
  });

  test('one company cannot complete another company\'s order', async () => {
    const a = await company();
    const b = await company();
    const order = await a.as.post('/api/billing/checkout').send({ selection: { plan: 'business' } });
    const signed = await a.as.post('/api/billing/mock/pay').send({ orderId: order.body.data.orderId });
    expect((await b.as.post('/api/billing/verify').send(signed.body.data)).status).toBe(404);
  });

  test('only the company admin can buy', async () => {
    const co = await company();
    await co.as.post('/api/users').send({ name: 'Mgr', email: `mgr${seq}@co.test`, password: 'Password@123', role: 'manager' });
    const login = await api().post('/api/auth/login').send({ email: `mgr${seq}@co.test`, password: 'Password@123' });
    const res = await api(login.body.data.token).post('/api/billing/checkout').send({ selection: { plan: 'growth' } });
    expect(res.status).toBe(403);
  });
});

describe('changing plans', () => {
  test('upgrading mid-month credits the unused days of the old plan', async () => {
    clock.set(NOW);
    // Paid ₹1,499 for 2 Nov - 2 Dec; upgrading on 12 Nov leaves 20 of 30 days unused.
    const co = await company({
      subscription: paid('starter', { currentPeriodStart: new Date('2026-11-02T06:30:00Z'), currentPeriodEnd: new Date('2026-12-02T06:30:00Z'), periodValue: 149900 }),
    });
    const quote = await co.as.post('/api/billing/quote').send({ selection: { plan: 'growth' } });
    expect(quote.body.data.kind).toBe('upgrade');
    expect(quote.body.data.credit).toBe(99933);
    expect(quote.body.data.total).toBe(Math.round((399900 - 99933) * 1.18));

    await buy(co, { plan: 'growth' });
    const sub = (await co.as.get('/api/auth/me')).body.data.subscription;
    expect(sub.plan).toBe('growth');
    expect(new Date(sub.currentPeriodEnd).toISOString()).toBe('2026-12-12T06:30:00.000Z');
  });

  test('renewing early adds a full period on top of the remaining days', async () => {
    clock.set(NOW);
    const co = await company({ subscription: paid('starter') });
    const { verified } = await buy(co, { plan: 'starter' });
    expect(verified.body.data.credit).toBe(0);
    const sub = (await co.as.get('/api/auth/me')).body.data.subscription;
    expect(new Date(sub.currentPeriodEnd).toISOString()).toBe(new Date('2027-01-02T06:30:00.000Z').toISOString());
  });

  test('a cheaper plan is scheduled for the next renewal, not charged now', async () => {
    clock.set(NOW);
    const co = await company({ subscription: paid('growth') });
    const checkout = await co.as.post('/api/billing/checkout').send({ selection: { plan: 'starter' } });
    expect(checkout.body.error.code).toBe('USE_SCHEDULE');

    const change = await co.as.post('/api/billing/change').send({ selection: { plan: 'starter' } });
    expect(change.status).toBe(200);
    const sub = change.body.data.subscription;
    expect(sub).toMatchObject({ plan: 'growth', nextSelection: { plan: 'starter' }, renewal: { plan: 'starter' } });

    // Renewing then charges the scheduled plan and switches over.
    const quote = await co.as.post('/api/billing/quote').send({ selection: sub.renewal });
    expect(quote.body.data.kind).toBe('renewal');
  });

  test('you cannot move to a plan smaller than what you use', async () => {
    const co = await company({ subscription: paid('growth') });
    await co.as.post('/api/units').send({ code: 'U1', name: 'Plant A' });
    await co.as.post('/api/units').send({ code: 'U2', name: 'Plant B' });
    const res = await co.as.post('/api/billing/change').send({ selection: { plan: 'free' } });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('DOWNGRADE_BLOCKED');
  });

  test('cancelling keeps the paid plan to the end of the period, then lands on Free', async () => {
    clock.set(NOW);
    const co = await company({ subscription: paid('starter') });
    await co.as.post('/api/billing/change').send({ selection: { plan: 'free' } });
    expect((await co.as.get('/api/auth/me')).body.data.subscription.plan).toBe('starter');
    clock.set(new Date(NOW.getTime() + 21 * DAY));
    expect((await co.as.get('/api/auth/me')).body.data.subscription).toMatchObject({ state: 'free', plan: 'free', readOnly: false });
  });
});

describe('not paying', () => {
  test('7 days of grace after the period ends, then read-only - and shrinking is still allowed', async () => {
    clock.set(NOW);
    const co = await company({ subscription: paid('growth') });
    const unit = await co.as.post('/api/units').send({ code: 'U1', name: 'Plant A' });

    clock.set(new Date(NOW.getTime() + 23 * DAY)); // 3 days overdue
    let sub = (await co.as.get('/api/auth/me')).body.data.subscription;
    expect(sub).toMatchObject({ state: 'past_due', readOnly: false, daysLeft: 4 });
    expect((await co.as.post('/api/units').send({ code: 'U2', name: 'Plant B' })).status).toBe(201);

    clock.set(new Date(NOW.getTime() + 28 * DAY)); // 8 days overdue
    sub = (await co.as.get('/api/auth/me')).body.data.subscription;
    expect(sub).toMatchObject({ state: 'expired', readOnly: true });
    expect((await co.as.post('/api/units').send({ code: 'U3', name: 'Plant C' })).status).toBe(402);
    expect((await co.as.patch(`/api/units/${unit.body.data._id}`).send({ name: 'Renamed' })).status).toBe(402);
    expect((await co.as.patch(`/api/units/${unit.body.data._id}`).send({ active: false })).status).toBe(200);

    // Paying brings everything back immediately, period starting today.
    await buy(co, { plan: 'growth' });
    expect((await co.as.get('/api/auth/me')).body.data.subscription).toMatchObject({ state: 'active', readOnly: false });
  });
});

describe('razorpay webhook', () => {
  const saved = {};
  beforeEach(() => {
    Object.assign(saved, { paymentProvider: env.paymentProvider, razorpayWebhookSecret: env.razorpayWebhookSecret });
    env.razorpayWebhookSecret = 'whsec_test';
  });
  afterEach(() => Object.assign(env, saved));

  const send = (body, { secret = 'whsec_test', eventId = crypto.randomUUID() } = {}) => {
    const raw = JSON.stringify(body);
    return request(app).post('/api/billing/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Razorpay-Signature', crypto.createHmac('sha256', secret).update(raw).digest('hex'))
      .set('X-Razorpay-Event-Id', eventId)
      .send(raw);
  };
  const captured = (orderId, amount) => ({ event: 'payment.captured', payload: { payment: { entity: { id: 'pay_wh0000001', order_id: orderId, amount, method: 'upi' } } } });

  test('activates the plan even if the browser never came back, exactly once', async () => {
    const co = await company();
    const order = (await co.as.post('/api/billing/checkout').send({ selection: { plan: 'starter' } })).body.data;
    env.paymentProvider = 'razorpay';

    const first = await send(captured(order.orderId, order.amount), { eventId: 'evt_1' });
    expect(first.status).toBe(200);
    expect(first.body.activated).toBe(true);
    const repeat = await send(captured(order.orderId, order.amount), { eventId: 'evt_1' });
    expect(repeat.body.duplicate).toBe(true);

    expect((await co.as.get('/api/auth/me')).body.data.subscription).toMatchObject({ state: 'active', plan: 'starter' });
    expect(await withTenant(co.tenantId, () => BillingPayment.countDocuments({ status: 'paid' }))).toBe(1);
  });

  test('rejects a bad signature and ignores a wrong amount', async () => {
    const co = await company();
    const order = (await co.as.post('/api/billing/checkout').send({ selection: { plan: 'starter' } })).body.data;
    env.paymentProvider = 'razorpay';

    expect((await send(captured(order.orderId, order.amount), { secret: 'guessed' })).status).toBe(400);
    const cheap = await send(captured(order.orderId, 100));
    expect(cheap.body.ignored).toBe('amount mismatch');
    expect((await co.as.get('/api/auth/me')).body.data.subscription.state).toBe('trialing');
  });

  test('a failed payment is marked failed, changes nothing, and a later success still activates', async () => {
    const co = await company();
    const order = (await co.as.post('/api/billing/checkout').send({ selection: { plan: 'starter' } })).body.data;
    env.paymentProvider = 'razorpay';

    const failed = { event: 'payment.failed', payload: { payment: { entity: { id: 'pay_fail00001', order_id: order.orderId, amount: order.amount, method: 'card' } } } };
    const res = await send(failed);
    expect(res.status).toBe(200);
    expect(res.body.failed).toBe(true);
    const row = await withTenant(co.tenantId, () => BillingPayment.findOne({ orderId: order.orderId }).lean());
    expect(row).toMatchObject({ status: 'failed', paymentId: 'pay_fail00001' });
    expect((await co.as.get('/api/auth/me')).body.data.subscription.state).toBe('trialing');

    // A second "failed" for an order that is no longer open is ignored.
    expect((await send(failed)).body.ignored).toBe('payment.failed');

    // Razorpay lets the customer retry on the same order; the capture wins.
    const ok = await send(captured(order.orderId, order.amount));
    expect(ok.body.activated).toBe(true);
    expect((await co.as.get('/api/auth/me')).body.data.subscription).toMatchObject({ state: 'active', plan: 'starter' });
  });

  test('events for orders we never created are acknowledged and ignored', async () => {
    env.paymentProvider = 'razorpay';
    const res = await send(captured('order_unknown123', 1000));
    expect(res.status).toBe(200);
    expect(res.body.ignored).toBe('unknown order');
  });
});

describe('platform owner', () => {
  test('sees every company and MRR, and can record a bank transfer', async () => {
    await Tenant.deleteMany({}); // drop the shared test company so the totals are exact
    const owner = await company({ email: 'owner@stockflow.dev' });
    await Tenant.updateOne({ _id: owner.tenantId }, { $set: { internal: true } }); // our own account, not a customer
    await company({ subscription: paid('growth') });
    const yearly = await company({ subscription: paid('business', { cycle: 'yearly' }) });
    const trial = await company();

    const summary = await owner.as.get('/api/platform/summary');
    expect(summary.status).toBe(200);
    // Growth 3,999 + Business yearly 7,999 x 10 / 12 = 6,666
    // Our own account is not counted as a customer.
    expect(summary.body.data).toMatchObject({ companies: 3, mrr: 3999 + 6666 });
    expect(summary.body.data.byStatus).toMatchObject({ active: 2, trialing: 1 });

    const res = await owner.as.post(`/api/platform/tenants/${trial.tenantId}/payments`)
      .send({ selection: { plan: 'starter', cycle: 'yearly' }, method: 'bank_transfer', reference: 'UTR123456789' });
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ provider: 'offline', reference: 'UTR123456789', amount: 1768820 });
    expect((await trial.as.get('/api/auth/me')).body.data.subscription).toMatchObject({ state: 'active', plan: 'starter' });

    // Customers can't open these screens.
    expect((await yearly.as.get('/api/platform/tenants')).status).toBe(403);
  });

  test('can set up a customer company and hand over the login', async () => {
    const owner = await company({ email: 'owner@stockflow.dev' });
    const res = await owner.as.post('/api/platform/tenants')
      .send({ companyName: 'Ganesh Castings', state: 'MH', name: 'Ganesh P', email: 'ganesh@castings.test', password: 'Welcome@123' });
    expect(res.status).toBe(201);
    expect(res.body.data.company.name).toBe('Ganesh Castings');

    // The customer signs in with what we gave them and lands on their own trial.
    const login = await api().post('/api/auth/login').send({ email: 'ganesh@castings.test', password: 'Welcome@123' });
    const me = await api(login.body.data.token).get('/api/auth/me');
    expect(me.body.data).toMatchObject({ company: { name: 'Ganesh Castings', internal: false }, subscription: { state: 'trialing' }, user: { role: 'admin', platformAdmin: false } });
  });
});
