// Database migrations (plan rename D7) and backup/restore.

const fs = require('fs');
const os = require('os');
const path = require('path');
const mongoose = require('mongoose');
const { useDatabase } = require('../helpers/db');
const { api } = require('../helpers/factory');
const { Tenant, Migration, BillingPayment } = require('../../backend/src/models');
const migrations = require('../../backend/src/migrations');
const { backupDatabase, restoreDatabase } = require('../../backend/src/scripts/backupTools');
const entitlements = require('../../backend/src/billing/entitlementService');
const { runAsSystem, withTenant } = require('../../backend/src/security/tenantContext');

useDatabase();

const year = (offsetDays) => new Date(Date.now() + offsetDays * 86400000);
const legacySub = (plan, extra = {}) => ({
  status: 'active', plan, cycle: 'monthly', extraUnits: 0, modules: [],
  currentPeriodStart: year(-10), currentPeriodEnd: year(20), ...extra,
});

describe('migration runner', () => {
  test('runs each migration once and records it', async () => {
    const first = await migrations.runPending();
    expect(first.map((m) => m.name)).toContain('0001-rename-plans');
    expect(await Migration.findOne({ name: '0001-rename-plans' }).lean()).toMatchObject({ status: 'done' });

    const second = await migrations.runPending();
    expect(second).toEqual([]);
    const status = await migrations.status();
    expect(status.every((m) => m.ranAt)).toBe(true);
  });

  test('a failed migration is released so it can run again after the fix', async () => {
    let fixed = false;
    const list = [{ name: '9999-flaky', up: async () => { if (!fixed) throw new Error('boom'); return { ok: 1 }; } }];
    await expect(migrations.runPending({ list })).rejects.toThrow('Migration 9999-flaky failed: boom');
    expect(await Migration.exists({ name: '9999-flaky' })).toBeNull();

    fixed = true;
    const ran = await migrations.runPending({ list });
    expect(ran).toEqual([{ name: '9999-flaky', result: { ok: 1 } }]);
  });

  test('a migration another server has claimed is skipped', async () => {
    const up = jest.fn();
    await Migration.create({ name: '9998-busy', status: 'running' });
    expect(await migrations.runPending({ list: [{ name: '9998-busy', up }] })).toEqual([]);
    expect(up).not.toHaveBeenCalled();
  });
});

describe('0001 plan rename (Pro -> Business, Custom -> Enterprise)', () => {
  test('renames current and scheduled plans, keeps modules, dates and billing history', async () => {
    const [pro, custom, growth] = await Tenant.create([
      { name: 'Old Pro Co', state: 'KA', subscription: legacySub('pro', { nextSelection: { plan: 'custom', modules: ['inventory', 'sales'], cycle: 'monthly', extraUnits: 0 } }) },
      { name: 'Old Custom Co', state: 'KA', subscription: legacySub('custom', { modules: ['inventory', 'purchasing'] }) },
      { name: 'Growth Co', state: 'KA', subscription: legacySub('growth') },
    ]);
    // A payment made under the old name stays exactly as billed.
    await withTenant(pro._id, () => BillingPayment.collection.insertOne({
      tenant: pro._id, orderId: 'order_legacy_1', status: 'paid', provider: 'offline', amount: 943882,
      selection: { plan: 'pro', modules: [], extraUnits: 0, cycle: 'monthly' }, invoiceNumber: 'SF/2026-27/00001',
    }));

    // Before the migration, old ids already resolve to the new plans.
    const before = entitlements.evaluate((await Tenant.findById(pro._id).lean()));
    expect(before.plan).toBe('business');
    expect(before.planName).toBe('Business');
    expect(entitlements.evaluate((await Tenant.findById(custom._id).lean())).plan).toBe('enterprise');

    const [ran] = await migrations.runPending();
    expect(ran.result).toEqual({ 'pro->business': 1, 'custom->enterprise': 2 });

    const after = await Tenant.find().sort({ name: 1 }).lean();
    const byName = Object.fromEntries(after.map((t) => [t.name, t.subscription]));
    expect(byName['Old Pro Co'].plan).toBe('business');
    expect(byName['Old Pro Co'].nextSelection).toMatchObject({ plan: 'enterprise', modules: ['inventory', 'sales'] });
    expect(byName['Old Custom Co']).toMatchObject({ plan: 'enterprise', modules: ['inventory', 'purchasing'] });
    expect(byName['Growth Co'].plan).toBe('growth');
    expect(byName['Old Pro Co'].currentPeriodEnd).toEqual(pro.subscription.currentPeriodEnd);

    const enterprise = entitlements.evaluate(after.find((t) => t.name === 'Old Custom Co'));
    expect(enterprise.modules.sort()).toEqual(['inventory', 'purchasing']);
    expect(entitlements.evaluate(after.find((t) => t.name === 'Old Pro Co')).modules).toEqual(before.modules);

    const payment = await runAsSystem(() => BillingPayment.findOne({ orderId: 'order_legacy_1' }).lean());
    expect(payment.selection.plan).toBe('pro');
    expect(growth).toBeTruthy();
  });

  test('the API still accepts the old plan ids and prices them the same', async () => {
    const res = await api().post('/api/auth/register').send({ name: 'Asha', email: 'asha@co.test', password: 'Password@123', companyName: 'Asha Co' });
    const as = api(res.body.data.token);
    const oldId = await as.post('/api/billing/quote').send({ selection: { plan: 'pro', cycle: 'monthly' } });
    const newId = await as.post('/api/billing/quote').send({ selection: { plan: 'business', cycle: 'monthly' } });
    expect(oldId.status).toBe(200);
    expect(oldId.body.data.selection.plan).toBe('business');
    expect(oldId.body.data.total).toBe(newId.body.data.total);

    const custom = await as.post('/api/billing/quote').send({ selection: { plan: 'custom', modules: ['sales'], cycle: 'monthly' } });
    expect(custom.status).toBe(200);
    expect(custom.body.data.selection.plan).toBe('enterprise');
  });
});

describe('backup and restore', () => {
  test('a backup restores the same documents with the same types', async () => {
    const db = mongoose.connection.db;
    const t = await Tenant.create({ name: 'Backup Co', state: 'KA', subscription: legacySub('growth') });
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-backup-'));
    try {
      const manifest = await backupDatabase(db, dir);
      expect(manifest.collections.tenants).toBeGreaterThanOrEqual(1);

      await Tenant.updateOne({ _id: t._id }, { name: 'Changed after backup' });
      await Tenant.create({ name: 'Created after backup', state: 'KA', subscription: legacySub('growth') });

      await expect(restoreDatabase(db, dir)).rejects.toThrow(/--yes/);
      await restoreDatabase(db, dir, { confirm: true });

      const back = await Tenant.findById(t._id).lean();
      expect(back.name).toBe('Backup Co');
      expect(back._id).toBeInstanceOf(mongoose.Types.ObjectId);
      expect(back.subscription.currentPeriodEnd).toBeInstanceOf(Date);
      expect(await Tenant.exists({ name: 'Created after backup' })).toBeNull();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
