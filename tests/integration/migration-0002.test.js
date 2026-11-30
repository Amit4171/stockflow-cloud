// Migration 0002 (Stage 2): an existing database - stock rows with no
// warehouse and the old one-row-per-(unit, item) unique index - is moved to
// default warehouses without losing a single quantity or ledger line.

const fs = require('fs');
const os = require('os');
const path = require('path');
const mongoose = require('mongoose');
const { useDatabase } = require('../helpers/db');
const { Tenant, Warehouse, Migration } = require('../../backend/src/models');
const migrations = require('../../backend/src/migrations');
const inventory = require('../../backend/src/inventory/inventoryService');
const { runInTransaction } = require('../../backend/src/utils/transaction');

useDatabase();

const oid = () => new mongoose.Types.ObjectId();
const db = () => mongoose.connection.db;
const m0002 = () => migrations.available().find((m) => m.name === '0002-warehouses-and-company-skus');

// Writes data the way Stage 1 left it, straight to the collections.
async function oldDatabase() {
  const tenantA = (await Tenant.findOne({ name: 'Test Industries' }).lean())._id;
  const tenantB = oid();
  const [u1, u2, uB] = [oid(), oid(), oid()];
  const [p1, p2, p3, pB] = [oid(), oid(), oid(), oid()];
  await db().collection('businessUnits').insertMany([
    { _id: u1, tenant: tenantA, code: 'U1', name: 'Showroom', active: true },
    { _id: u2, tenant: tenantA, code: 'U2', name: 'Plant', active: true },
    { _id: uB, tenant: tenantB, code: 'U1', name: 'Other company', active: true },
  ]);
  const item = (_id, tenant, unit, code, catalogKey, name) => ({ _id, tenant, unit, code, name, catalogKey, type: 'finished_good', uom: 'pcs', active: true, createdAt: new Date() });
  await db().collection('products').insertMany([
    item(p1, tenantA, u1, 'U1-F001', 'PREMIUM-FAUCET', 'Premium Faucet'),
    item(p2, tenantA, u2, 'U2-F001', 'PREMIUM-FAUCET', 'Premium Faucet'),
    item(p3, tenantA, u2, 'U2-R001', 'BRASS-BODY', 'Brass body'),
    item(pB, tenantB, uB, 'U1-F001', 'PREMIUM-FAUCET', 'Faucet (company B)'),
  ]);
  await db().collection('inventory').createIndex({ unit: 1, product: 1 }, { unique: true, name: 'unit_1_product_1' });
  await db().collection('inventory').insertMany([
    { tenant: tenantA, unit: u1, product: p1, quantity: 12, reserved: 2, avgCost: 101.5 },
    { tenant: tenantA, unit: u2, product: p2, quantity: 40, reserved: 0, avgCost: 88 },
    { tenant: tenantA, unit: u2, product: p3, quantity: 7.25, reserved: 7.25, avgCost: 12.3456 },
    { tenant: tenantB, unit: uB, product: pB, quantity: 3, reserved: 0, avgCost: 50 },
  ]);
  const move = (tenant, unit, product, quantity) => ({ tenant, unit, product, type: 'OPENING', quantity, balanceAfter: quantity, unitCost: 1, value: quantity, occurredAt: new Date() });
  await db().collection('stockMovements').insertMany([
    move(tenantA, u1, p1, 12), move(tenantA, u2, p2, 40), move(tenantA, u2, p3, 7.25), move(tenantB, uB, pB, 3),
  ]);
  return { tenantA, tenantB, u1, u2, uB, p1, p2, p3, pB };
}

describe('0002 warehouses and company SKUs', () => {
  let backupRoot;
  beforeEach(() => { backupRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-mig-')); });
  afterEach(() => fs.rmSync(backupRoot, { recursive: true, force: true }));

  test('moves every stock row and movement into a default warehouse, keeping quantities and history', async () => {
    const old = await oldDatabase();
    const before = await db().collection('inventory').find({}, { projection: { _id: 1, quantity: 1, reserved: 1, avgCost: 1 } }).sort({ _id: 1 }).toArray();

    const [ran] = await migrations.runPending({ list: [m0002()], backupRoot });
    expect(ran.result).toMatchObject({ warehousesCreated: 3, stockRowsMoved: 4, movementsTagged: 4, oldIndexDropped: true, companySkusCreated: 3 });

    // A full backup was taken first.
    const [backupDir] = fs.readdirSync(backupRoot);
    expect(backupDir).toMatch(/^pre-0002-warehouses-and-company-skus-/);
    const manifest = JSON.parse(fs.readFileSync(path.join(backupRoot, backupDir, 'manifest.json'), 'utf8'));
    expect(manifest.collections.inventory).toBe(4);

    // Quantities, reservations and costs are exactly as before.
    const after = await db().collection('inventory').find({}).sort({ _id: 1 }).toArray();
    expect(after.map(({ _id, quantity, reserved, avgCost }) => ({ _id, quantity, reserved, avgCost }))).toEqual(before);

    // Each row sits in its own unit's default warehouse, in the right company.
    const whs = await db().collection('warehouses').find({}).toArray();
    expect(whs).toHaveLength(3);
    for (const row of after) {
      const wh = whs.find((x) => x._id.equals(row.warehouse));
      expect(wh).toMatchObject({ code: 'MAIN', isDefault: true });
      expect(wh.unit.equals(row.unit)).toBe(true);
      expect(String(wh.tenant)).toBe(String(row.tenant));
    }
    expect(await db().collection('stockMovements').countDocuments({ warehouse: { $exists: false } })).toBe(0);

    // Old unique index gone, new one in place.
    const keys = (await db().collection('inventory').indexes()).map((ix) => [JSON.stringify(ix.key), Boolean(ix.unique)]);
    expect(keys).not.toContainEqual([JSON.stringify({ unit: 1, product: 1 }), true]);
    expect(keys).toContainEqual([JSON.stringify({ warehouse: 1, product: 1 }), true]);

    // Company SKUs per company, from catalog keys.
    const skus = await db().collection('companySkus').find({}).toArray();
    expect(skus.filter((s) => String(s.tenant) === String(old.tenantA)).map((s) => s.code).sort()).toEqual(['BRASS-BODY', 'PREMIUM-FAUCET']);
    expect(skus.filter((s) => String(s.tenant) === String(old.tenantB)).map((s) => s.name)).toEqual(['Faucet (company B)']);

    // And the point of it all: the same item can now sit in a second warehouse.
    const godown = await Warehouse.create({ unit: old.u1, code: 'GD2', name: 'Godown' });
    await runInTransaction((session) => inventory.receiveStock({ unitId: old.u1, warehouseId: godown._id, productId: old.p1, quantity: 5, unitCost: 100, type: 'OPENING', session }));
    // Existing code that names no warehouse still finds the migrated row.
    const row = await runInTransaction((session) => inventory.issueStock({ unitId: old.u1, productId: old.p1, quantity: 10, type: 'SALES_DISPATCH', session }));
    expect(row.quantity).toBe(2);
  });

  test('is safe to run twice', async () => {
    await oldDatabase();
    await m0002().up({ db: db() });
    const again = await m0002().up({ db: db() });
    expect(again).toEqual({ warehousesCreated: 0, stockRowsMoved: 0, movementsTagged: 0, oldIndexDropped: false, companySkusCreated: 0 });
    expect(await db().collection('warehouses').countDocuments()).toBe(3);
  });

  test('stops (and can be retried) when stock points at a unit that no longer exists', async () => {
    const old = await oldDatabase();
    await db().collection('inventory').insertOne({ tenant: old.tenantA, unit: oid(), product: oid(), quantity: 1, reserved: 0, avgCost: 1 });
    await expect(migrations.runPending({ list: [m0002()], backupRoot })).rejects.toThrow(/1 stock row\(s\) belong to a missing business unit/);
    expect(await Migration.exists({ name: '0002-warehouses-and-company-skus' })).toBeNull();
    // Nothing was dropped while it stopped half way.
    const keys = (await db().collection('inventory').indexes()).map((ix) => ix.name);
    expect(keys).toContain('unit_1_product_1');
  });

  test('an empty database is migrated without writing a backup', async () => {
    await migrations.runPending({ list: [m0002()], backupRoot });
    expect(fs.readdirSync(backupRoot)).toEqual([]);
  });
});
