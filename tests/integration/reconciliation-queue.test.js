// Stage 3: stock checks (reconciliation), the background job queue, and
// migration 0003.

const mongoose = require('mongoose');
const { useDatabase } = require('../helpers/db');
const { api, twoUnitWorld, product, stockUp } = require('../helpers/factory');
const { Inventory, StockMovement, Job, Tenant, ReconciliationRun, User } = require('../../backend/src/models');
const channelOrders = require('../../backend/src/inventory/channelOrderService');
const reconciliation = require('../../backend/src/inventory/reconciliationService');
const queue = require('../../backend/src/queues');
const jobs = require('../../backend/src/jobs');
const migrations = require('../../backend/src/migrations');
const clock = require('../../backend/src/utils/clock');
const { withTenant, runAsSystem } = require('../../backend/src/security/tenantContext');

useDatabase();

describe('stock check (reconciliation)', () => {
  let w;
  let faucet;
  const admin = () => api(w.admin.token);

  beforeEach(async () => {
    w = await twoUnitWorld();
    faucet = await product(w.u1, { name: 'Faucet', codePrefix: 'F', catalogKey: 'FAUCET' }, w.admin);
    await stockUp(w.u1, faucet, 20, 10);
    await channelOrders.ingestOrder({ channel: 'manual', externalOrderId: 'M1', unit: w.u1._id, lines: [{ sku: 'FAUCET', quantity: 4 }] }, w.admin.user);
  });

  test('a healthy database has nothing to report', async () => {
    const res = await admin().post('/api/reconciliation').send({});
    expect(res.status).toBe(201);
    expect(res.body.data.issues).toEqual([]);
    expect(res.body.data.rowsChecked).toBeGreaterThan(0);
  });

  test('finds balances that drifted from the ledger and from open orders, and fixes them without touching stock', async () => {
    // Simulate damage done outside the engine (a bad script, a manual DB edit).
    await Inventory.updateOne({ product: faucet._id }, { $set: { quantity: 23, reserved: 1 } });

    const check = await admin().post('/api/reconciliation').send({ unit: w.u1._id });
    const kinds = check.body.data.issues.map((i) => [i.kind, i.expected, i.actual, i.productCode]);
    expect(kinds).toEqual(expect.arrayContaining([
      ['ledger_mismatch', 20, 23, faucet.code],
      ['reserved_mismatch', 4, 1, faucet.code],
    ]));

    // Managers can look; only admins can fix.
    expect((await api(w.managerU1.token).get('/api/reconciliation')).status).toBe(200);
    expect((await api(w.managerU1.token).post(`/api/reconciliation/${check.body.data._id}/fix`)).status).toBe(403);

    const fix = await admin().post(`/api/reconciliation/${check.body.data._id}/fix`);
    expect(fix.status).toBe(200);
    expect(fix.body.data.issues.every((i) => i.fixed)).toBe(true);
    expect((await admin().post(`/api/reconciliation/${check.body.data._id}/fix`)).body.error.code).toBe('ALREADY_FIXED');

    const row = await Inventory.findOne({ product: faucet._id }).lean();
    expect(row).toMatchObject({ quantity: 23, reserved: 4 }); // physical count is the business's call, not ours
    const correction = await StockMovement.findOne({ type: 'RECONCILIATION' }).lean();
    expect(correction).toMatchObject({ quantity: 3, balanceAfter: 23 });

    const again = await reconciliation.runCheck({ unit: w.u1._id }, w.admin.user);
    expect(again.issues).toHaveLength(0);
  });

  test('a manager\'s check covers only their unit', async () => {
    const res = await api(w.managerU1.token).post('/api/reconciliation').send({ unit: w.u2._id });
    expect(res.status).toBe(403);
    const own = await api(w.managerU1.token).post('/api/reconciliation').send({});
    expect(String(own.body.data.unit)).toBe(String(w.u1._id));
  });
});

describe('background job queue', () => {
  let tenant;
  const calls = [];

  beforeAll(() => {
    jobs.registerAll();
    queue.register('test.flaky', async (payload) => {
      calls.push(payload);
      if (payload.failTimes && calls.filter((c) => c.id === payload.id).length <= payload.failTimes) throw new Error('Remote said 503');
      return { ok: true };
    }, { maxAttempts: 3 });
    queue.register('test.tenant', async () => ({ users: await User.countDocuments() }));
  });
  beforeEach(async () => {
    calls.length = 0;
    tenant = (await Tenant.findOne({ name: 'Test Industries' }).lean())._id;
  });
  afterEach(() => clock.reset?.());

  test('runs a job once and records the result', async () => {
    await queue.enqueue('test.flaky', { id: 1 }, { tenant });
    const out = await queue.drain();
    expect(out).toEqual([expect.objectContaining({ ok: true })]);
    expect(await Job.findOne().lean()).toMatchObject({ state: 'succeeded', attempts: 1, result: { ok: true } });
  });

  test('failures are retried with growing waits, then the job goes dead', async () => {
    const job = await queue.enqueue('test.flaky', { id: 2, failTimes: 99 }, { tenant });
    await queue.drain();
    let saved = await Job.findById(job._id).lean();
    expect(saved).toMatchObject({ state: 'failed', attempts: 1, lastError: 'Remote said 503' });
    expect(saved.runAt - Date.now()).toBeGreaterThan(25 * 1000);
    expect(await queue.drain()).toEqual([]); // not due yet

    for (let i = 0; i < 2; i += 1) {
      await Job.updateOne({ _id: job._id }, { $set: { runAt: new Date(Date.now() - 1000) } });
      await queue.drain();
    }
    saved = await Job.findById(job._id).lean();
    expect(saved).toMatchObject({ state: 'dead', attempts: 3 });
    expect([queue.retryDelay(1), queue.retryDelay(2), queue.retryDelay(3), queue.retryDelay(20)]).toEqual([30000, 60000, 120000, 3600000]);
  });

  test('a job that fails once then works ends up succeeded', async () => {
    const job = await queue.enqueue('test.flaky', { id: 3, failTimes: 1 }, { tenant });
    await queue.drain();
    await Job.updateOne({ _id: job._id }, { $set: { runAt: new Date(Date.now() - 1000) } });
    await queue.drain();
    expect(await Job.findById(job._id).lean()).toMatchObject({ state: 'succeeded', attempts: 2 });
  });

  test('the same dedupe key adds one waiting job, even when raced', async () => {
    await Promise.all(Array.from({ length: 6 }, () => queue.enqueue('test.flaky', { id: 4 }, { tenant, dedupeKey: 'push:FAUCET' })));
    expect(await Job.countDocuments({ dedupeKey: 'push:FAUCET' })).toBe(1);
    await queue.drain();
    // Once it ran, the next change can queue a new one.
    await queue.enqueue('test.flaky', { id: 4 }, { tenant, dedupeKey: 'push:FAUCET' });
    expect(await Job.countDocuments({ dedupeKey: 'push:FAUCET' })).toBe(2);
  });

  test('two workers never take the same job', async () => {
    for (let i = 0; i < 5; i += 1) await queue.enqueue('test.flaky', { id: 10 + i }, { tenant });
    const claimed = await Promise.all(Array.from({ length: 8 }, (_, i) => queue.claimNext(`worker-${i}`)));
    const ids = claimed.filter(Boolean).map((j) => String(j._id));
    expect(ids).toHaveLength(5);
    expect(new Set(ids).size).toBe(5);
  });

  test('jobs run inside their own company only', async () => {
    const other = await runAsSystem(() => Tenant.create({ name: 'Other Co', state: 'MH', subscription: { status: 'active', plan: 'business' } }));
    await withTenant(other._id, () => User.create({ name: 'X', email: 'x@other.test', role: 'admin', passwordHash: 'x' }));
    await withTenant(other._id, () => User.create({ name: 'Y', email: 'y@other.test', role: 'admin', passwordHash: 'x' }));
    await queue.enqueue('test.tenant', {}, { tenant: other._id });
    const [out] = await queue.drain();
    expect(out.result).toEqual({ users: 2 });

    // And the job list on one company's screen never shows another's jobs.
    const w = await twoUnitWorld();
    const res = await api(w.admin.token).get('/api/jobs');
    expect(res.status).toBe(200);
    expect(res.body.data.items).toHaveLength(0);
  });

  test('dead jobs can be retried from the API; viewers cannot see jobs', async () => {
    const w = await twoUnitWorld();
    const job = await queue.enqueue('test.flaky', { id: 20, failTimes: 99 }, { tenant, maxAttempts: 1 });
    await queue.drain();
    expect((await Job.findById(job._id).lean()).state).toBe('dead');
    expect((await api(w.viewer.token).get('/api/jobs')).status).toBe(403);
    const list = await api(w.admin.token).get('/api/jobs?state=dead');
    expect(list.body.data.items.map((j) => j._id)).toEqual([String(job._id)]);
    expect(list.body.data.counts).toMatchObject({ dead: 1 });
    const retry = await api(w.admin.token).post(`/api/jobs/${job._id}/retry`);
    expect(retry.status).toBe(200);
    expect(retry.body.data).toMatchObject({ state: 'queued', attempts: 0 });
  });

  test('a job left "running" by a crashed server is picked up again', async () => {
    const job = await queue.enqueue('test.flaky', { id: 30 }, { tenant });
    await Job.updateOne({ _id: job._id }, { $set: { state: 'running', lockedAt: new Date(Date.now() - 11 * 60 * 1000), attempts: 1 } });
    const out = await queue.drain();
    expect(out[0]).toMatchObject({ ok: true });
  });

  test('the nightly stock check is scheduled once per company and runs read-only', async () => {
    expect(await jobs.scheduleNightly()).toBeGreaterThan(0);
    await jobs.scheduleNightly();
    expect(await Job.countDocuments({ type: 'inventory.reconcile', tenant })).toBe(1);
    const next = jobs.nextNightlyRun(new Date('2026-11-12T21:00:00Z'));
    expect(next.toISOString()).toBe('2026-11-13T20:30:00.000Z');

    await Job.updateMany({ type: 'inventory.reconcile' }, { $set: { runAt: new Date(Date.now() - 1000) } });
    const out = await queue.drain();
    expect(out.find((o) => o.type === 'inventory.reconcile')).toMatchObject({ ok: true, result: { issues: 0 } });
    expect(await ReconciliationRun.countDocuments({ trigger: 'scheduled' })).toBeGreaterThan(0);
  });

  test('one company failing to queue does not stop the nightly check for the others', async () => {
    await Job.deleteMany({ type: 'inventory.reconcile' });
    await runAsSystem(() => Tenant.create({ name: 'Nightly Two', state: 'KA', active: true, subscription: { status: 'active', plan: 'growth' } }));
    const companies = await Tenant.countDocuments({ active: true });
    expect(companies).toBeGreaterThan(1);
    const real = queue.enqueue;
    const spy = jest.spyOn(queue, 'enqueue').mockImplementation((type, payload, opts) => (
      String(opts?.tenant) === String(tenant) ? Promise.reject(new Error('database hiccup')) : real.call(queue, type, payload, opts)
    ));
    const errors = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect(await jobs.scheduleNightly()).toBe(companies - 1);
    } finally {
      spy.mockRestore();
      errors.mockRestore();
    }
    expect(await Job.countDocuments({ type: 'inventory.reconcile', tenant })).toBe(0);
    expect(await Job.countDocuments({ type: 'inventory.reconcile' })).toBe(companies - 1);
    // The next tick picks it up.
    expect(await jobs.scheduleNightly()).toBe(companies);
    expect(await Job.countDocuments({ type: 'inventory.reconcile', tenant })).toBe(1);
  });
});

describe('migration 0003', () => {
  const db = () => mongoose.connection.db;
  const m0003 = () => migrations.available().find((m) => m.name === '0003-stock-holds-and-reservations');

  test('fills the new fields on old rows, keeps every quantity, and is safe to re-run', async () => {
    const tenant = (await Tenant.findOne({ name: 'Test Industries' }).lean())._id;
    const oid = () => new mongoose.Types.ObjectId();
    const [unit, wh, p] = [oid(), oid(), oid()];
    await db().collection('inventory').insertOne({ tenant, unit, warehouse: wh, product: p, quantity: 12, reserved: 2, avgCost: 9 });
    await db().collection('salesOrders').insertOne({ tenant, unit, number: 'SO-U1-00001', status: 'confirmed', lines: [{ product: p, quantity: 3, unitPrice: 5 }, { product: p, quantity: 1, unitPrice: 5 }] });

    expect(m0003()).toMatchObject({ backupFirst: true });
    const first = await m0003().up({ db: db() });
    expect(first).toEqual({ inventoryRowsUpdated: 1, salesOrdersUpdated: 1 });
    expect(await db().collection('inventory').findOne({ product: p })).toMatchObject({ quantity: 12, reserved: 2, blocked: 0, safetyStock: 0 });
    const so = await db().collection('salesOrders').findOne({ number: 'SO-U1-00001' });
    expect(so.lines.map((l) => [l.quantity, l.reservedQuantity])).toEqual([[3, 0], [1, 0]]);

    expect(await m0003().up({ db: db() })).toEqual({ inventoryRowsUpdated: 0, salesOrdersUpdated: 0 });
    // Existing companies keep their old sales rule (nothing set = reserve on dispatch).
    expect((await Tenant.findById(tenant).lean()).settings?.stockPolicy?.salesReservation).toBeUndefined();
  });
});
