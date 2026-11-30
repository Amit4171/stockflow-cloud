// Stage 10 - Owner Control Centre: the price book, add-ons without double
// charging, request -> quote -> accept -> pay -> activate, contracts, the
// warehouse and connector limits, entitlement history, integration health.

const { useDatabase } = require('../helpers/db');
const { api } = require('../helpers/factory');
const {
  Tenant, PriceBook, Quote, EntitlementChange, PlatformAuditLog, BillingPayment, IntegrationConnection, BusinessUnit, Supplier,
} = require('../../backend/src/models');
const clock = require('../../backend/src/utils/clock');
const priceBook = require('../../backend/src/billing/priceBook');
const { runAsSystem } = require('../../backend/src/security/tenantContext');
const migration = require('../../backend/src/migrations/0005-price-book');
const mongoose = require('mongoose');
const { gateway } = require('../../backend/src/billing/payments');

useDatabase();
afterEach(async () => {
  clock.reset();
  // Each test starts from the built-in prices.
  await PriceBook.deleteMany({});
  priceBook.setPublished([]);
});

const DAY = 86400000;
const NOW = new Date('2026-11-12T06:30:00Z');

let seq = 0;
async function company({ subscription, email, name } = {}) {
  seq += 1;
  const res = await api().post('/api/auth/register').send({
    name: 'Owner', email: email || `boss${seq}@co${seq}.test`, password: 'Password@123', companyName: name || `Company ${seq}`, state: 'KA',
  });
  expect(res.status).toBe(201);
  const tenantId = res.body.data.user.tenant;
  if (subscription) await Tenant.updateOne({ _id: tenantId }, { $set: { subscription } });
  return { token: res.body.data.token, tenantId, as: api(res.body.data.token) };
}

let ownerCo = null;
async function owner() {
  if (!ownerCo || !(await Tenant.exists({ _id: ownerCo.tenantId }))) ownerCo = await company({ email: 'owner@stockflow.dev', name: 'StockFlow' });
  return ownerCo;
}

const paid = (plan, extra = {}) => ({
  status: 'active', plan, cycle: 'monthly', extraUnits: 0, modules: [], addOns: [],
  currentPeriodStart: new Date(NOW.getTime() - 10 * DAY), currentPeriodEnd: new Date(NOW.getTime() + 20 * DAY),
  periodValue: 0, ...extra,
});

async function pay(co, orderPath, body) {
  const order = await co.as.post(orderPath).send(body);
  expect(order.status).toBe(201);
  const signed = await co.as.post('/api/billing/mock/pay').send({ orderId: order.body.data.orderId });
  const verified = await co.as.post('/api/billing/verify').send(signed.body.data);
  expect(verified.status).toBe(200);
  return { order: order.body.data, verified: verified.body.data };
}

const me = async (co) => (await co.as.get('/api/auth/me')).body.data.subscription;

describe('price book', () => {
  test('owner drafts, edits, sees the changes and publishes; customers get the new prices', async () => {
    clock.set(NOW);
    const o = await owner();
    const list = await o.as.get('/api/platform/price-books');
    expect(list.body.data).toMatchObject({ current: 0, builtIn: true, versions: [] });

    const draft = await o.as.post('/api/platform/price-books').send({ notes: 'Diwali prices' });
    expect(draft.status).toBe(201);
    expect(draft.body.data).toMatchObject({ version: 1, status: 'draft', notes: 'Diwali prices' });
    expect((await o.as.post('/api/platform/price-books').send({})).status).toBe(409); // one draft at a time

    const plans = draft.body.data.plans.map((p) => (p.id === 'growth' ? { ...p, price: 4499, warehouses: 25 } : p));
    const modules = draft.body.data.modules.map((m) => (m.id === 'jobwork' ? { ...m, price: 449 } : m));
    const edited = await o.as.patch('/api/platform/price-books/1').send({ plans, modules, extraUnitPrice: 749 });
    expect(edited.status).toBe(200);
    expect(edited.body.data.changes).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'plan', id: 'growth', field: 'price', from: 3999, to: 4499 }),
      expect.objectContaining({ kind: 'plan', id: 'growth', field: 'warehouses', from: 20, to: 25 }),
      expect.objectContaining({ kind: 'module', id: 'jobwork', from: 399, to: 449 }),
      expect.objectContaining({ kind: 'extraUnit', from: 699, to: 749 }),
    ]));

    // Rules a price book must keep.
    const bad = await o.as.patch('/api/platform/price-books/1').send({ plans: plans.map((p) => (p.id === 'free' ? { ...p, price: 99 } : p)) });
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe('INVALID_PRICE_BOOK');
    const noModule = await o.as.patch('/api/platform/price-books/1').send({ modules: modules.filter((m) => m.id !== 'reports') });
    expect(noModule.body.error.code).toBe('INVALID_PRICE_BOOK');
    expect((await o.as.post('/api/platform/price-books/1/publish').send({ effectiveFrom: new Date(NOW.getTime() - DAY) })).body.error.code).toBe('BACKDATED');

    const published = await o.as.post('/api/platform/price-books/1/publish').send({});
    expect(published.status).toBe(200);
    expect(published.body.data).toMatchObject({ version: 1, status: 'published', publishedByEmail: 'owner@stockflow.dev' });
    expect((await o.as.patch('/api/platform/price-books/1').send({ extraUnitPrice: 1 })).body.error.code).toBe('PUBLISHED');
    expect((await o.as.delete('/api/platform/price-books/1')).status).toBe(400);

    const catalog = await api().get('/api/billing/catalog');
    expect(catalog.body.data.priceVersion).toBe(1);
    expect(catalog.body.data.plans.find((p) => p.id === 'growth')).toMatchObject({ price: 4499, warehouses: 25 });
    expect(catalog.body.data.extraUnitPrice).toBe(749);

    const audit = await PlatformAuditLog.find({ action: /^price_book/ }).sort({ createdAt: 1 }).lean();
    expect(audit.map((a) => a.action)).toEqual(['price_book.draft', 'price_book.edit', 'price_book.publish']);
    expect(audit[2].summary).toMatch(/Published price book v1/);
  });

  test('a paid period keeps the version it was bought under; trials follow the version in force', async () => {
    clock.set(NOW);
    const o = await owner();
    const paying = await company();
    await pay(paying, '/api/billing/checkout', { selection: { plan: 'growth', cycle: 'monthly' } });
    expect((await Tenant.findById(paying.tenantId).lean()).subscription.priceVersion).toBe(0);
    const trial = await company();

    // v1 takes Advanced reports out of Growth and raises the price.
    const draft = (await o.as.post('/api/platform/price-books').send({})).body.data;
    const plans = draft.plans.map((p) => (p.id === 'growth' ? { ...p, price: 4999, modules: p.modules.filter((m) => m !== 'reports') } : p));
    await o.as.patch(`/api/platform/price-books/${draft.version}`).send({ plans });
    const pub = await o.as.post(`/api/platform/price-books/${draft.version}/publish`).send({});
    expect(pub.body.data.changes).toEqual(expect.arrayContaining([expect.objectContaining({ id: 'growth', field: 'modules', removed: ['reports'] })]));

    expect((await me(paying)).modules).toContain('reports'); // keeps what they paid for
    expect((await me(trial)).modules).not.toContain('reports'); // trial = Growth as it is now

    // Their renewal is priced from the new version.
    const renewal = await paying.as.post('/api/billing/quote').send({ selection: { plan: 'growth', cycle: 'monthly' } });
    expect(renewal.body.data).toMatchObject({ kind: 'renewal', priceVersion: 1, subtotal: 499900 });

    // The owner's MRR still counts what they pay today.
    const tenants = (await o.as.get('/api/platform/tenants')).body.data;
    expect(tenants.find((t) => String(t._id) === paying.tenantId).mrr).toBe(3999);
  });

  test('a price change can be announced for a later date', async () => {
    clock.set(NOW);
    const o = await owner();
    const draft = (await o.as.post('/api/platform/price-books').send({})).body.data;
    await o.as.patch(`/api/platform/price-books/${draft.version}`).send({ plans: draft.plans.map((p) => (p.id === 'starter' ? { ...p, price: 1799 } : p)) });
    const from = new Date(NOW.getTime() + 30 * DAY);
    await o.as.post(`/api/platform/price-books/${draft.version}/publish`).send({ effectiveFrom: from });

    let catalog = (await api().get('/api/billing/catalog')).body.data;
    expect(catalog.plans.find((p) => p.id === 'starter').price).toBe(1499);
    expect(catalog.nextPriceChange).toMatchObject({ version: 1 });

    clock.set(new Date(from.getTime() + 1000));
    catalog = (await api().get('/api/billing/catalog')).body.data;
    expect(catalog.plans.find((p) => p.id === 'starter').price).toBe(1799);
  });

  test('only the StockFlow team can see or change prices', async () => {
    const customer = await company();
    expect((await customer.as.get('/api/platform/price-books')).status).toBe(403);
    expect((await customer.as.post('/api/platform/price-books').send({})).status).toBe(403);
  });
});

describe('add-on modules', () => {
  test('a module on top of a plan is charged once; one already in the plan is refused', async () => {
    clock.set(NOW);
    const co = await company();
    const q = await co.as.post('/api/billing/quote').send({ selection: { plan: 'starter', addOns: ['manufacturing'] } });
    expect(q.status).toBe(200);
    expect(q.body.data.lines.map((l) => l.label)).toEqual(['Starter plan · 1 month', 'Manufacturing add-on · 1 month']);
    expect(q.body.data.subtotal).toBe((1499 + 999) * 100);

    const twice = await co.as.post('/api/billing/quote').send({ selection: { plan: 'starter', addOns: ['transfers'] } });
    expect(twice.status).toBe(400);
    expect(twice.body.error).toMatchObject({ code: 'ALREADY_INCLUDED' });
    expect(twice.body.error.message).toMatch(/already part of the Starter plan/);

    await pay(co, '/api/billing/checkout', { selection: { plan: 'starter', addOns: ['manufacturing'] } });
    const sub = await me(co);
    expect(sub).toMatchObject({ plan: 'starter', addOns: ['manufacturing'] });
    expect(sub.modules).toEqual(expect.arrayContaining(['transfers', 'manufacturing']));
    expect(sub.modules).not.toContain('jobwork');

    const hist = (await co.as.get('/api/billing/history')).body.data;
    expect(hist[0]).toMatchObject({ action: 'plan.new', side: 'customer' });
    expect(hist[0].before.plan).toBe('growth');
    expect(hist[0].after).toMatchObject({ plan: 'starter', addOns: ['manufacturing'] });
  });
});

describe('request -> quote -> accept -> pay -> activate', () => {
  test('the full path, with the agreed price used again at renewal', async () => {
    clock.set(NOW);
    const o = await owner();
    const co = await company({ subscription: paid('starter') });

    expect((await co.as.post('/api/billing/quotes').send({ modules: ['transfers'] })).body.error.code).toBe('ALREADY_INCLUDED');
    const asked = await co.as.post('/api/billing/quotes').send({ modules: ['jobwork'], limits: { warehouses: 12 }, message: 'Need job work for our plating vendor' });
    expect(asked.status).toBe(201);
    expect(asked.body.data).toMatchObject({ status: 'requested', number: expect.stringMatching(/^Q\/2026-27\/\d{5}$/) });

    const open = (await o.as.get('/api/platform/quotes?status=open')).body.data;
    expect(open.map((q) => q.number)).toContain(asked.body.data.number);
    expect((await o.as.get('/api/platform/summary')).body.data.quotes).toMatchObject({ requested: 1 });

    // The owner can't sneak a double charge into the offer either.
    const dup = await o.as.post(`/api/platform/quotes/${asked.body.data._id}/quote`).send({ selection: { plan: 'starter', addOns: ['sales'] }, periodPrice: 1 });
    expect(dup.body.error.code).toBe('ALREADY_INCLUDED');

    const quoted = await o.as.post(`/api/platform/quotes/${asked.body.data._id}/quote`).send({
      selection: { plan: 'starter', addOns: ['jobwork'], cycle: 'monthly' },
      limits: { warehouses: 12 },
      periodPrice: 1699,
      contractMonths: 12,
      note: 'Job work at a launch price for a year',
    });
    expect(quoted.status).toBe(200);
    expect(quoted.body.data).toMatchObject({ status: 'quoted', offer: { listPrice: 1898, periodPrice: 1699 }, discount: 10.5 });

    const seen = (await co.as.get(`/api/billing/quotes/${asked.body.data._id}`)).body.data;
    expect(seen.package).toMatchObject({ name: 'Starter', addOns: ['jobwork'], limits: { warehouses: 12 } });
    // Credit for 20 unused days of a period that cost nothing is 0; GST on top.
    expect(seen.payable).toMatchObject({ subtotal: 169900, credit: 0, gstTotal: 30582, total: 200482 });

    expect((await co.as.post(`/api/billing/quotes/${asked.body.data._id}/checkout`)).body.error.code).toBe('INVALID_STATUS'); // accept first
    expect((await co.as.post(`/api/billing/quotes/${asked.body.data._id}/accept`)).body.data.status).toBe('accepted');
    const { verified } = await pay(co, `/api/billing/quotes/${asked.body.data._id}/checkout`);
    expect(verified).toMatchObject({ amount: 200482, invoiceNumber: expect.stringMatching(/^SF\//) });

    const sub = await me(co);
    expect(sub.modules).toContain('jobwork');
    expect(sub.limits.warehouses).toBe(12);
    expect(sub.contract).toMatchObject({ number: asked.body.data.number, periodPrice: 1699 });
    const q = await runAsSystem(() => Quote.findById(asked.body.data._id).lean());
    expect(q).toMatchObject({ status: 'active', activation: 'payment' });
    expect(q.events.map((e) => e.action)).toEqual(['requested', 'quoted', 'accepted', 'activated']);

    // Renewing the same package charges the agreed price, not the list price.
    const renewal = (await co.as.post('/api/billing/quote').send({ selection: { plan: 'starter', addOns: ['jobwork'], cycle: 'monthly' } })).body.data;
    expect(renewal).toMatchObject({ kind: 'renewal', contractPrice: true, subtotal: 169900 });

    const hist = (await co.as.get('/api/billing/history')).body.data;
    expect(hist[0]).toMatchObject({ action: 'quote.activated', reference: { kind: 'Quote', number: asked.body.data.number } });
    expect(hist[0].after.contract).toMatchObject({ periodPrice: 1699 });
  });

  test('expired quotes cannot be accepted; customers decline and withdraw; owners turn requests down', async () => {
    clock.set(NOW);
    const o = await owner();
    const co = await company({ subscription: paid('starter') });
    const quote = (await o.as.post(`/api/platform/tenants/${co.tenantId}/quotes`).send({ selection: { plan: 'growth' }, periodPrice: 3500, validDays: 1 })).body.data;
    expect(quote.status).toBe('quoted');
    clock.set(new Date(NOW.getTime() + 2 * DAY));
    const late = await co.as.post(`/api/billing/quotes/${quote._id}/accept`);
    expect(late.status).toBe(409);
    expect(late.body.error.code).toBe('QUOTE_EXPIRED');
    expect((await co.as.get('/api/billing/quotes')).body.data[0]).toMatchObject({ effectiveStatus: 'expired', expired: true });

    // A revision gives it a new validity and needs accepting again.
    const revised = (await o.as.post(`/api/platform/quotes/${quote._id}/quote`).send({ selection: { plan: 'growth' }, periodPrice: 3300 })).body.data;
    expect(revised).toMatchObject({ status: 'quoted', offer: { revision: 1, periodPrice: 3300 }, expired: false });
    expect((await co.as.post(`/api/billing/quotes/${quote._id}/decline`).send({ reason: 'Too much for now' })).body.data).toMatchObject({ status: 'declined', closedReason: 'Too much for now' });

    const r1 = (await co.as.post('/api/billing/quotes').send({ extraUnits: 1 })).body.data;
    expect((await co.as.post(`/api/billing/quotes/${r1._id}/withdraw`)).body.data.status).toBe('withdrawn');
    const r2 = (await co.as.post('/api/billing/quotes').send({ message: 'Can we pay quarterly?' })).body.data;
    expect((await o.as.post(`/api/platform/quotes/${r2._id}/close`).send({ reason: 'We bill monthly or yearly only' })).body.data.status).toBe('rejected');
    expect((await co.as.post('/api/billing/quotes').send({})).body.error.code).toBe('EMPTY_REQUEST');

    await co.as.post('/api/billing/quotes').send({ message: 'a' });
    await co.as.post('/api/billing/quotes').send({ message: 'b' });
    await co.as.post('/api/billing/quotes').send({ message: 'c' });
    expect((await co.as.post('/api/billing/quotes').send({ message: 'd' })).body.error.code).toBe('TOO_MANY_OPEN_REQUESTS');
  });

  test('the owner records a bank payment or activates without one; another company cannot see the quote', async () => {
    clock.set(NOW);
    const o = await owner();
    const co = await company({ subscription: paid('starter') });
    const other = await company();

    const q1 = (await o.as.post(`/api/platform/tenants/${co.tenantId}/quotes`).send({ selection: { plan: 'growth', cycle: 'yearly' }, periodPrice: 36000 })).body.data;
    expect((await other.as.get(`/api/billing/quotes/${q1._id}`)).status).toBe(404);
    const paidOffline = await o.as.post(`/api/platform/quotes/${q1._id}/payments`).send({ method: 'bank_transfer', reference: 'UTR998877' });
    expect(paidOffline.status).toBe(201);
    expect(paidOffline.body.data.quote).toMatchObject({ status: 'active', activation: 'offline' });
    expect(paidOffline.body.data.payment).toMatchObject({ provider: 'offline', reference: 'UTR998877' });
    expect((await me(co))).toMatchObject({ plan: 'growth', cycle: 'yearly' });

    const q2 = (await o.as.post(`/api/platform/tenants/${co.tenantId}/quotes`).send({ selection: { plan: 'business', cycle: 'yearly' }, periodPrice: 60000, limits: { users: -1, connectors: 40 } })).body.data;
    expect((await o.as.post(`/api/platform/quotes/${q2._id}/activate`).send({ note: 'x' })).status).toBe(400);
    const act = await o.as.post(`/api/platform/quotes/${q2._id}/activate`).send({ note: 'Enterprise deal billed by our own invoice INV-77' });
    expect(act.body.data).toMatchObject({ status: 'active', activation: 'without_payment' });
    const sub = await me(co);
    expect(sub).toMatchObject({ plan: 'business', limits: { users: null, connectors: 40 } });
    const row = await runAsSystem(() => EntitlementChange.findOne({ tenant: co.tenantId, action: 'quote.activated', side: 'owner' }).sort({ createdAt: -1 }).lean());
    expect(row.summary).toMatch(/without a payment: Enterprise deal/);
    expect(await runAsSystem(() => BillingPayment.countDocuments({ tenant: co.tenantId, quote: q2._id }))).toBe(0);
    expect((await PlatformAuditLog.find({ tenant: co.tenantId, action: /^quote\./ }).lean()).map((a) => a.action).sort()).toEqual(['quote.activate', 'quote.create', 'quote.create', 'quote.payment']);
  });
});

describe('no double charge', () => {
  test('a second checkout returns the same unpaid order; a paid quote cannot be paid again', async () => {
    clock.set(NOW);
    const o = await owner();
    const co = await company();
    const a1 = (await co.as.post('/api/billing/checkout').send({ selection: { plan: 'growth' } })).body.data;
    const a2 = (await co.as.post('/api/billing/checkout').send({ selection: { plan: 'growth' } })).body.data;
    expect(a2).toMatchObject({ orderId: a1.orderId, reused: true });
    const other = (await co.as.post('/api/billing/checkout').send({ selection: { plan: 'growth', cycle: 'yearly' } })).body.data;
    expect(other.orderId).not.toBe(a1.orderId);
    expect(await runAsSystem(() => BillingPayment.countDocuments({ tenant: co.tenantId }))).toBe(2);

    const q = (await o.as.post(`/api/platform/tenants/${co.tenantId}/quotes`).send({ selection: { plan: 'business' }, periodPrice: 7000 })).body.data;
    await co.as.post(`/api/billing/quotes/${q._id}/accept`);
    const o1 = (await co.as.post(`/api/billing/quotes/${q._id}/checkout`)).body.data;
    const o2 = (await co.as.post(`/api/billing/quotes/${q._id}/checkout`)).body.data;
    expect(o2.orderId).toBe(o1.orderId);
    const signed = (await co.as.post('/api/billing/mock/pay').send({ orderId: o1.orderId })).body.data;
    expect((await co.as.post('/api/billing/verify').send(signed)).status).toBe(200);
    const again = await co.as.post(`/api/billing/quotes/${q._id}/checkout`);
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('ALREADY_ACTIVE');
  });

  test('a second captured payment for a running quote adds a period instead of restarting it', async () => {
    clock.set(NOW);
    const o = await owner();
    const co = await company();
    const q = (await o.as.post(`/api/platform/tenants/${co.tenantId}/quotes`).send({ selection: { plan: 'business' }, periodPrice: 7000 })).body.data;
    await co.as.post(`/api/billing/quotes/${q._id}/accept`);
    const first = (await co.as.post(`/api/billing/quotes/${q._id}/checkout`)).body.data;
    // A stray second order for the same quote (e.g. opened on another server before the first existed).
    const stray = await runAsSystem(async () => {
      const p = await BillingPayment.findOne({ orderId: first.orderId }).lean();
      const order = await gateway().createOrder({ amount: p.amount, receipt: 'stray' });
      return BillingPayment.create({ ...p, _id: undefined, createdAt: undefined, updatedAt: undefined, orderId: order.id });
    });
    const pay1 = (await co.as.post('/api/billing/mock/pay').send({ orderId: first.orderId })).body.data;
    await co.as.post('/api/billing/verify').send(pay1);
    const end1 = (await Tenant.findById(co.tenantId).lean()).subscription.currentPeriodEnd;
    const pay2 = (await co.as.post('/api/billing/mock/pay').send({ orderId: stray.orderId })).body.data;
    expect((await co.as.post('/api/billing/verify').send(pay2)).status).toBe(200);
    const sub = (await Tenant.findById(co.tenantId).lean()).subscription;
    expect(sub.currentPeriodStart.getTime()).toBe(NOW.getTime()); // not restarted
    expect(sub.currentPeriodEnd.getTime()).toBeGreaterThan(end1.getTime() + 27 * DAY);
    const hist = (await co.as.get('/api/billing/history')).body.data;
    expect(hist[0]).toMatchObject({ action: 'plan.renewed' });
    expect(hist[0].summary).toMatch(/added one more month/);
  });
});

describe('contracts', () => {
  test('owner grants modules and limits, cannot cut below usage by accident, and ends the contract', async () => {
    clock.set(NOW);
    const o = await owner();
    const co = await company({ subscription: paid('starter') });

    const set = await o.as.patch(`/api/platform/tenants/${co.tenantId}/contract`).send({ number: 'CT-001', modules: ['jobwork'], limits: { warehouses: -1 }, endsAt: new Date(NOW.getTime() + 90 * DAY), reason: 'Pilot' });
    expect(set.status).toBe(200);
    expect(set.body.data.subscription.modules).toContain('jobwork');
    expect(set.body.data.subscription.limits.warehouses).toBeNull();
    expect((await co.as.get('/api/job-work')).status).toBe(200);

    const tight = await o.as.patch(`/api/platform/tenants/${co.tenantId}/contract`).send({ limits: { users: 0 } });
    expect(tight.status).toBe(409);
    expect(tight.body.error.code).toBe('BELOW_USAGE');
    expect((await o.as.patch(`/api/platform/tenants/${co.tenantId}/contract`).send({ limits: { users: 0 }, allowBelowUsage: true })).status).toBe(200);
    expect((await o.as.patch(`/api/platform/tenants/${co.tenantId}/contract`).send({ limits: { users: null } })).body.data.subscription.limits.users).toBeNull(); // Starter: unlimited

    const ended = await o.as.post(`/api/platform/tenants/${co.tenantId}/contract/end`).send({ reason: 'Pilot over' });
    expect(ended.body.data.subscription.modules).not.toContain('jobwork');
    expect(ended.body.data.subscription.contract).toBeNull();
    expect(ended.body.data.contract.number).toBe('CT-001'); // kept for the record
    expect((await co.as.get('/api/job-work')).status).toBe(402);

    const hist = (await o.as.get(`/api/platform/tenants/${co.tenantId}/history`)).body.data.map((h) => h.action);
    expect(hist).toEqual(['contract.ended', 'contract.updated', 'contract.updated', 'contract.created']);
    expect((await PlatformAuditLog.find({ tenant: co.tenantId, action: /^contract/ }).lean()).length).toBe(4);
  });

  test('a contract also runs out by itself at its end date', async () => {
    clock.set(NOW);
    const o = await owner();
    const co = await company({ subscription: paid('starter') });
    await o.as.patch(`/api/platform/tenants/${co.tenantId}/contract`).send({ modules: ['manufacturing'], endsAt: new Date(NOW.getTime() + 5 * DAY) });
    expect((await me(co)).modules).toContain('manufacturing');
    clock.set(new Date(NOW.getTime() + 6 * DAY));
    const sub = await me(co);
    expect(sub.modules).not.toContain('manufacturing');
    expect(sub.contractEndedAt).toBeTruthy();
  });
});

describe('warehouse and connector limits', () => {
  test('Free allows two warehouses and one connection; job worker warehouses never count; a contract lifts it', async () => {
    clock.set(NOW);
    const o = await owner();
    const co = await company({ subscription: { status: 'free', plan: 'free' } });
    const unit = (await co.as.post('/api/units').send({ code: 'U1', name: 'Main', type: 'trading' })).body.data;

    expect((await co.as.post('/api/warehouses').send({ unit: unit._id, code: 'GD2', name: 'Godown 2' })).status).toBe(201); // MAIN + GD2
    const third = await co.as.post('/api/warehouses').send({ unit: unit._id, code: 'GD3', name: 'Godown 3' });
    expect(third.status).toBe(402);
    expect(third.body.error).toMatchObject({ code: 'LIMIT_REACHED', details: { limit: 'warehouses', allowed: 2, used: 2 } });

    // A job worker's warehouse (Stage 9) is not counted.
    await runAsSystem(async () => {
      const s = await Supplier.create({ tenant: co.tenantId, code: 'SUP-0001', name: 'Platers', jobWorker: true });
      await mongoose.model('Warehouse').create({ tenant: co.tenantId, unit: unit._id, code: 'JW-SUP-0001', name: 'Platers', kind: 'job_worker', jobWorker: s._id });
    });
    const detail = (await o.as.get(`/api/platform/tenants/${co.tenantId}`)).body.data;
    expect(detail.usage).toMatchObject({ warehouses: 2, connectors: 0, units: 1 });
    expect(detail.subscription.limits).toMatchObject({ warehouses: 2, connectors: 1 });

    expect((await co.as.post('/api/integrations/tally').send({ name: 'Books', units: [unit._id] })).status).toBe(201);
    const second = await co.as.post('/api/integrations/tally').send({ name: 'Books 2', units: [unit._id] });
    expect(second.status).toBe(402);
    expect(second.body.error.details).toMatchObject({ limit: 'connectors', allowed: 1 });

    await o.as.patch(`/api/platform/tenants/${co.tenantId}/contract`).send({ limits: { warehouses: 4 } });
    expect((await co.as.post('/api/warehouses').send({ unit: unit._id, code: 'GD3', name: 'Godown 3' })).status).toBe(201);
  });
});

describe('integration health across companies', () => {
  test('counts and states per company and provider, with no error texts; owner only', async () => {
    clock.set(NOW);
    const o = await owner();
    const a = await company({ name: 'Alpha Traders' });
    const b = await company({ name: 'Beta Works' });
    await runAsSystem(async () => {
      const [ua, ub] = await BusinessUnit.create([{ tenant: a.tenantId, code: 'U1', name: 'A1' }, { tenant: b.tenantId, code: 'U1', name: 'B1' }]);
      await IntegrationConnection.create([
        { tenant: a.tenantId, provider: 'shopify', name: 'Alpha shop', units: [ua._id], status: 'connected', mode: 'live', health: { lastSuccessAt: NOW } },
        { tenant: b.tenantId, provider: 'shopify', name: 'Beta shop', units: [ub._id], status: 'error', mode: 'live', health: { lastErrorAt: NOW, lastError: 'SKU BETA-SECRET-42 not found', consecutiveFailures: 4 } },
        { tenant: b.tenantId, provider: 'tally', name: 'Beta books', units: [ub._id], status: 'awaiting_bridge' },
      ]);
    });
    const res = await o.as.get('/api/platform/integrations/health');
    expect(res.status).toBe(200);
    const h = res.body.data;
    expect(h.totals).toMatchObject({ connections: 3, live: 2, attention: 1, companies: 2 });
    expect(h.byProvider.find((p) => p.provider === 'shopify')).toMatchObject({ total: 2, connected: 1, error: 1, attention: 1 });
    expect(h.connections[0]).toMatchObject({ company: { name: 'Beta Works' }, needsAttention: true, consecutiveFailures: 4 });
    expect(JSON.stringify(h)).not.toMatch(/BETA-SECRET-42/);
    expect((await a.as.get('/api/platform/integrations/health')).status).toBe(403);
  });
});

describe('owner actions are in the entitlement history', () => {
  test('trial extension and suspension are recorded with before and after', async () => {
    clock.set(NOW);
    const o = await owner();
    const co = await company();
    await o.as.post(`/api/platform/tenants/${co.tenantId}/extend-trial`).send({ days: 7 });
    await o.as.patch(`/api/platform/tenants/${co.tenantId}`).send({ active: false });
    const hist = (await o.as.get(`/api/platform/tenants/${co.tenantId}/history`)).body.data;
    expect(hist.map((h) => h.action)).toEqual(['company.suspended', 'trial.extended']);
    expect(hist[0]).toMatchObject({ side: 'owner', actorEmail: 'owner@stockflow.dev', before: { state: 'trialing' }, after: { state: 'suspended' } });
    expect(hist[1].after.trialEndsAt > hist[1].before.trialEndsAt).toBe(true);
    // The company's admins read their own history (nobody else's).
    const own = (await co.as.get('/api/billing/history')).body.data;
    expect(own.map((h) => h.action)).toEqual(['company.suspended', 'trial.extended']);
    expect((await (await company()).as.get('/api/billing/history')).body.data).toEqual([]);
  });
});

describe('migration 0005', () => {
  test('saves the built-in prices as version 1 and pins paid subscriptions; safe to re-run', async () => {
    await Tenant.deleteMany({}); // only this test's companies
    const co = await company({ subscription: paid('growth') });
    const trial = await company();
    const first = await migration.up({ db: mongoose.connection.db });
    expect(first).toEqual({ priceBookCreated: true, subscriptionsPinned: 1 });
    const v1 = await PriceBook.findOne({ version: 1 }).lean();
    expect(v1).toMatchObject({ status: 'published' });
    expect(v1.plans.find((p) => p.id === 'growth')).toMatchObject({ price: 3999, warehouses: 20, connectors: 10 });
    expect((await Tenant.findById(co.tenantId).lean()).subscription.priceVersion).toBe(1);
    expect((await Tenant.findById(trial.tenantId).lean()).subscription.priceVersion).toBeUndefined();
    expect(await migration.up({ db: mongoose.connection.db })).toEqual({ priceBookCreated: false, subscriptionsPinned: 0 });
  });
});
