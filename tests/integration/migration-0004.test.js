// Migration 0004 (Stage 9): suppliers written before job work get
// jobWorker: false, the Stage 9 indexes exist afterwards, and running it
// again changes nothing.

const mongoose = require('mongoose');
const { useDatabase } = require('../helpers/db');
const { api, twoUnitWorld } = require('../helpers/factory');
const { Tenant } = require('../../backend/src/models');
const migrations = require('../../backend/src/migrations');

useDatabase();

const db = () => mongoose.connection.db;
const m0004 = () => migrations.available().find((m) => m.name === '0004-brands-and-job-work');
const keysOf = async (collection) => (await db().collection(collection).indexes()).map((ix) => ({ key: ix.key, unique: Boolean(ix.unique) }));

describe('migration 0004', () => {
  test('flags old suppliers, builds the indexes, and is safe to re-run', async () => {
    const w = await twoUnitWorld();
    const tenant = (await Tenant.findOne({ name: 'Test Industries' }).lean())._id;
    // A supplier saved before Stage 9: no jobWorker field at all.
    const old = new mongoose.Types.ObjectId();
    await db().collection('suppliers').insertOne({ _id: old, tenant, code: 'SUP-0900', name: 'Old Supplier', active: true, createdAt: new Date() });
    const before = await api(w.admin.token).get('/api/suppliers?jobWorker=false').expect(200);
    expect(before.body.data.map((s) => s.code)).not.toContain('SUP-0900');

    expect(m0004()).toMatchObject({ backupFirst: true });
    const first = await m0004().up({ db: db() });
    expect(first.suppliersUpdated).toBeGreaterThanOrEqual(1);
    expect((await db().collection('suppliers').findOne({ _id: old })).jobWorker).toBe(false);
    const after = await api(w.admin.token).get('/api/suppliers?jobWorker=false').expect(200);
    expect(after.body.data.map((s) => s.code)).toContain('SUP-0900');

    expect(await keysOf('brands')).toContainEqual({ key: { tenant: 1, code: 1 }, unique: true });
    expect(await keysOf('jobWorkOrders')).toContainEqual({ key: { tenant: 1, number: 1 }, unique: true });
    expect(await keysOf('warehouses')).toContainEqual({ key: { tenant: 1, unit: 1, jobWorker: 1 }, unique: true });
    expect(await keysOf('businessUnits')).toContainEqual({ key: { tenant: 1, brand: 1 }, unique: false });

    // Nothing else about the supplier changed, and a second run is a no-op.
    expect(await db().collection('suppliers').findOne({ _id: old })).toMatchObject({ code: 'SUP-0900', name: 'Old Supplier', active: true });
    expect((await m0004().up({ db: db() })).suppliersUpdated).toBe(0);
  });
});
