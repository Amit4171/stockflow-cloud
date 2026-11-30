// Stage 2: warehouses inside a unit, the warehouse-aware stock engine, moves
// between warehouses, and company SKUs.

const { useDatabase } = require('../helpers/db');
const { api, twoUnitWorld, product, stockUp } = require('../helpers/factory');
const { Inventory, StockMovement, Warehouse, CompanySku, Product } = require('../../backend/src/models');
const inventory = require('../../backend/src/inventory/inventoryService');
const { runInTransaction } = require('../../backend/src/utils/transaction');

useDatabase();

const receive = (unit, item, quantity, unitCost, warehouse) =>
  runInTransaction((session) => inventory.receiveStock({
    unitId: unit._id, warehouseId: warehouse?._id, productId: item._id, quantity, unitCost, type: 'OPENING', session,
  }));

const issue = (unit, item, quantity, warehouse) =>
  runInTransaction((session) => inventory.issueStock({
    unitId: unit._id, warehouseId: warehouse?._id, productId: item._id, quantity, type: 'SALES_DISPATCH', session,
  }));

describe('warehouses inside a unit', () => {
  let w;
  let faucet;
  let main;
  let godown;

  beforeEach(async () => {
    w = await twoUnitWorld();
    faucet = await product(w.u1, { name: 'Premium Faucet', codePrefix: 'F' }, w.admin);
    main = await Warehouse.findOne({ unit: w.u1._id, isDefault: true });
    godown = await Warehouse.create({ unit: w.u1._id, code: 'GD2', name: 'Back godown' });
  });

  test('a new item gets its zero stock row in the unit\'s default MAIN warehouse', async () => {
    expect(main).toMatchObject({ code: 'MAIN', isDefault: true, active: true });
    const rows = await Inventory.find({ product: faucet._id });
    expect(rows).toHaveLength(1);
    expect(String(rows[0].warehouse)).toBe(String(main._id));
  });

  test('a unit created through the API starts with exactly one default warehouse', async () => {
    const res = await api(w.admin.token).post('/api/units').send({ code: 'U3', name: 'New depot' });
    expect(res.status).toBe(201);
    const list = await Warehouse.find({ unit: res.body.data._id });
    expect(list.map((x) => [x.code, x.isDefault])).toEqual([['MAIN', true]]);
  });

  test('stock with no warehouse named goes to the default one (old callers keep working)', async () => {
    await stockUp(w.u1, faucet, 10, 100);
    const row = await Inventory.findOne({ warehouse: main._id, product: faucet._id });
    expect(row.quantity).toBe(10);
    const move = await StockMovement.findOne({ product: faucet._id });
    expect(String(move.warehouse)).toBe(String(main._id));
  });

  test('each warehouse has its own balance; you cannot issue from one that is empty', async () => {
    await receive(w.u1, faucet, 10, 100, main);
    await expect(issue(w.u1, faucet, 1, godown)).rejects.toMatchObject({ code: 'INSUFFICIENT_STOCK' });
    await receive(w.u1, faucet, 4, 100, godown);
    await issue(w.u1, faucet, 3, godown);
    const rows = await Inventory.find({ product: faucet._id }).lean();
    const by = Object.fromEntries(rows.map((r) => [String(r.warehouse), r.quantity]));
    expect(by[String(main._id)]).toBe(10);
    expect(by[String(godown._id)]).toBe(1);
  });

  test('a warehouse of another unit is refused, and an inactive one cannot receive', async () => {
    const otherMain = await inventory.defaultWarehouse(w.u2._id);
    await expect(receive(w.u1, faucet, 1, 10, otherMain)).rejects.toMatchObject({ code: 'WAREHOUSE_MISMATCH' });
    await Warehouse.updateOne({ _id: godown._id }, { active: false });
    await expect(receive(w.u1, faucet, 1, 10, godown)).rejects.toMatchObject({ code: 'WAREHOUSE_INACTIVE' });
  });

  test('concurrent issues from one warehouse never oversell it, even when another warehouse has stock', async () => {
    await receive(w.u1, faucet, 10, 50, main);
    await receive(w.u1, faucet, 100, 50, godown);
    const results = await Promise.allSettled(Array.from({ length: 8 }, () => issue(w.u1, faucet, 3, main)));
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(3);
    expect(results.filter((r) => r.status === 'rejected').every((r) => r.reason.code === 'INSUFFICIENT_STOCK')).toBe(true);
    expect((await Inventory.findOne({ warehouse: main._id, product: faucet._id })).quantity).toBe(1);
    expect((await Inventory.findOne({ warehouse: godown._id, product: faucet._id })).quantity).toBe(100);
    // ledger for MAIN adds up to its balance
    const moves = await StockMovement.find({ warehouse: main._id, product: faucet._id });
    expect(moves.reduce((s, m) => s + m.quantity, 0)).toBe(1);
  });

  test('the stock list shows one row per item (sum of warehouses) with a split, or per warehouse on request', async () => {
    await receive(w.u1, faucet, 10, 100, main);
    await receive(w.u1, faucet, 30, 120, godown);

    const res = await api(w.admin.token).get(`/api/inventory?unit=${w.u1._id}`);
    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(1);
    const row = res.body.data[0];
    expect(row.quantity).toBe(40);
    // weighted: (10*100 + 30*120) / 40 = 115
    expect(row.avgCost).toBe(115);
    expect(row.value).toBe(4600);
    expect(row.warehouses.map((x) => [x.code, x.quantity]).sort()).toEqual([['GD2', 30], ['MAIN', 10]]);

    const split = await api(w.admin.token).get(`/api/inventory?unit=${w.u1._id}&byWarehouse=true`);
    expect(split.body.data.map((r) => [r.warehouse.code, r.quantity])).toEqual([['GD2', 30], ['MAIN', 10]]);
    const one = await api(w.admin.token).get(`/api/inventory?warehouse=${godown._id}`);
    expect(one.body.data.map((r) => r.quantity)).toEqual([30]);

    // stock report and the item page agree with the list
    const report = await api(w.admin.token).get(`/api/reports/stock?unit=${w.u1._id}`);
    expect(report.body.data.totalValue).toBe(4600);
    const item = await api(w.admin.token).get(`/api/products/${faucet._id}`);
    expect(item.body.data.stock.quantity).toBe(40);
  });

  test('low stock is judged on the unit total, also in the per-warehouse view', async () => {
    await Product.updateOne({ _id: faucet._id }, { reorderLevel: 8 });
    await receive(w.u1, faucet, 20, 10, main);
    await receive(w.u1, faucet, 2, 10, godown);
    const split = await api(w.admin.token).get(`/api/inventory?unit=${w.u1._id}&byWarehouse=true`);
    expect(split.body.data.map((r) => [r.warehouse.code, r.lowStock])).toEqual([['GD2', false], ['MAIN', false]]);
    await issue(w.u1, faucet, 15, main); // unit total now 7, below 8
    const low = await api(w.admin.token).get(`/api/inventory?unit=${w.u1._id}&byWarehouse=true&lowStock=true`);
    expect(low.body.data.map((r) => r.warehouse.code)).toEqual(['GD2', 'MAIN']);
  });

  test('a single-warehouse unit shows exactly the numbers it showed before Stage 2', async () => {
    await stockUp(w.u1, faucet, 3, 33.3333);
    const res = await api(w.admin.token).get(`/api/inventory?unit=${w.u1._id}`);
    const raw = await Inventory.findOne({ product: faucet._id }).lean();
    expect(res.body.data[0]._id).toBe(String(raw._id));
    expect(res.body.data[0].avgCost).toBe(raw.avgCost);
  });

  describe('moving stock between warehouses', () => {
    test('moves quantity at the source cost; the unit total and value do not change', async () => {
      await receive(w.u1, faucet, 10, 100, main);
      await receive(w.u1, faucet, 10, 200, godown);

      const res = await api(w.admin.token).post('/api/inventory/move').send({
        unit: w.u1._id, product: faucet._id, fromWarehouse: main._id, toWarehouse: godown._id, quantity: 4, note: 'Shelf space',
      });
      expect(res.status).toBe(201);

      const m = await Inventory.findOne({ warehouse: main._id, product: faucet._id });
      const g = await Inventory.findOne({ warehouse: godown._id, product: faucet._id });
      expect(m.quantity).toBe(6);
      expect(g.quantity).toBe(14);
      // (10*200 + 4*100) / 14
      expect(g.avgCost).toBeCloseTo(171.4286, 3);
      expect(m.quantity * m.avgCost + g.quantity * g.avgCost).toBeCloseTo(3000, 1);

      const ledger = await StockMovement.find({ product: faucet._id, type: { $in: ['WAREHOUSE_OUT', 'WAREHOUSE_IN'] } }).lean();
      expect(ledger.map((x) => [x.type, x.quantity, String(x.warehouse)]).sort()).toEqual([
        ['WAREHOUSE_IN', 4, String(godown._id)],
        ['WAREHOUSE_OUT', -4, String(main._id)],
      ].sort());
    });

    test('cannot move more than the source holds, nor to the same warehouse', async () => {
      await receive(w.u1, faucet, 2, 10, main);
      const tooMuch = await api(w.admin.token).post('/api/inventory/move').send({ unit: w.u1._id, product: faucet._id, fromWarehouse: main._id, toWarehouse: godown._id, quantity: 3 });
      expect(tooMuch.status).toBe(409);
      expect(tooMuch.body.error.code).toBe('INSUFFICIENT_STOCK');
      const same = await api(w.admin.token).post('/api/inventory/move').send({ unit: w.u1._id, product: faucet._id, fromWarehouse: main._id, toWarehouse: main._id, quantity: 1 });
      expect(same.status).toBe(400);
      // nothing half-done
      expect((await Inventory.findOne({ warehouse: main._id, product: faucet._id })).quantity).toBe(2);
    });

    test('parallel moves out of one warehouse never take more than it has', async () => {
      await receive(w.u1, faucet, 5, 10, main);
      const results = await Promise.all(Array.from({ length: 6 }, () => api(w.admin.token).post('/api/inventory/move').send({
        unit: w.u1._id, product: faucet._id, fromWarehouse: main._id, toWarehouse: godown._id, quantity: 2,
      })));
      expect(results.filter((r) => r.status === 201)).toHaveLength(2);
      const rows = await Inventory.find({ product: faucet._id }).lean();
      expect(rows.reduce((s, r) => s + r.quantity, 0)).toBe(5);
      expect(rows.find((r) => String(r.warehouse) === String(main._id)).quantity).toBe(1);
    });

    test('a viewer cannot move stock', async () => {
      await receive(w.u1, faucet, 5, 10, main);
      const res = await api(w.viewer.token).post('/api/inventory/move').send({ unit: w.u1._id, product: faucet._id, fromWarehouse: main._id, toWarehouse: godown._id, quantity: 1 });
      expect(res.status).toBe(403);
    });
  });

  describe('warehouse screens (API)', () => {
    test('list shows each warehouse with what it holds; managers see only their units', async () => {
      await receive(w.u1, faucet, 7, 10, godown);
      const all = await api(w.admin.token).get('/api/warehouses');
      expect(all.status).toBe(200);
      expect(all.body.data.map((x) => `${x.unit.code}/${x.code}`)).toEqual(['U1/MAIN', 'U1/GD2', 'U2/MAIN']);
      expect(all.body.data.find((x) => x.code === 'GD2').stock).toMatchObject({ items: 1, quantity: 7, value: 70 });

      const mine = await api(w.managerU2.token).get('/api/warehouses');
      expect(mine.body.data.map((x) => `${x.unit.code}/${x.code}`)).toEqual(['U2/MAIN']);
      expect((await api(w.managerU2.token).get(`/api/warehouses/${godown._id}`)).status).toBe(403);
    });

    test('create, duplicate code, and who may create', async () => {
      const ok = await api(w.managerU1.token).post('/api/warehouses').send({ unit: w.u1._id, code: 'shop', name: 'Shop floor', kind: 'shop' });
      expect(ok.status).toBe(201);
      expect(ok.body.data).toMatchObject({ code: 'SHOP', isDefault: false });
      const dup = await api(w.admin.token).post('/api/warehouses').send({ unit: w.u1._id, code: 'SHOP', name: 'Again' });
      expect(dup.status).toBe(409);
      // manager of U1 can't add to U2; viewers and operators can't add at all
      expect((await api(w.managerU1.token).post('/api/warehouses').send({ unit: w.u2._id, code: 'X', name: 'Nope' })).status).toBe(403);
      expect((await api(w.viewer.token).post('/api/warehouses').send({ unit: w.u1._id, code: 'Y', name: 'Nope' })).status).toBe(403);
      expect((await api(w.operatorU2.token).post('/api/warehouses').send({ unit: w.u2._id, code: 'Z', name: 'Nope' })).status).toBe(403);
    });

    test('switching the default keeps exactly one default per unit', async () => {
      const res = await api(w.admin.token).patch(`/api/warehouses/${godown._id}`).send({ isDefault: true });
      expect(res.status).toBe(200);
      const defaults = await Warehouse.find({ unit: w.u1._id, isDefault: true });
      expect(defaults.map((x) => x.code)).toEqual(['GD2']);
      // new stock with no warehouse named now lands in GD2
      await stockUp(w.u1, faucet, 1);
      expect((await Inventory.findOne({ warehouse: godown._id, product: faucet._id })).quantity).toBe(1);
    });

    test('a warehouse can only be switched off when empty and not the default; nothing is deleted', async () => {
      await receive(w.u1, faucet, 1, 10, godown);
      const full = await api(w.admin.token).patch(`/api/warehouses/${godown._id}`).send({ active: false });
      expect(full.status).toBe(400);
      expect(full.body.error.code).toBe('WAREHOUSE_NOT_EMPTY');
      const dflt = await api(w.admin.token).patch(`/api/warehouses/${main._id}`).send({ active: false });
      expect(dflt.body.error.code).toBe('DEFAULT_WAREHOUSE');

      await issue(w.u1, faucet, 1, godown);
      const off = await api(w.admin.token).patch(`/api/warehouses/${godown._id}`).send({ active: false });
      expect(off.status).toBe(200);
      // history stays
      expect(await StockMovement.countDocuments({ warehouse: godown._id })).toBe(2);
      expect((await api(w.admin.token).patch(`/api/warehouses/${godown._id}`).send({ code: 'NEW' })).status).toBe(400);
    });

    test('adjusting stock can target a chosen warehouse', async () => {
      const res = await api(w.admin.token).post('/api/inventory/adjust').send({ unit: w.u1._id, warehouse: godown._id, product: faucet._id, quantity: 5, unitCost: 20, reason: 'Opening count', opening: true });
      expect(res.status).toBe(201);
      expect((await Inventory.findOne({ warehouse: godown._id, product: faucet._id })).quantity).toBe(5);
      const moves = await api(w.admin.token).get(`/api/inventory/movements?warehouse=${godown._id}`);
      expect(moves.body.data.map((m) => [m.type, m.warehouse.code])).toEqual([['OPENING', 'GD2']]);
    });
  });
});

describe('company SKUs', () => {
  let w;

  beforeEach(async () => {
    w = await twoUnitWorld();
  });

  test('every new item gets a company SKU from its catalog key, shared across units', async () => {
    const f1 = await product(w.u1, { name: 'Premium Faucet', codePrefix: 'F', catalogKey: 'premium faucet' }, w.admin);
    const f2 = await product(w.u2, { name: 'Premium Faucet', codePrefix: 'F', catalogKey: 'PREMIUM-FAUCET' }, w.admin);
    expect(f1.catalogKey).toBe('PREMIUM-FAUCET');
    expect(await CompanySku.countDocuments()).toBe(1);

    await stockUp(w.u1, f1, 10);
    await stockUp(w.u2, f2, 25);

    const list = await api(w.admin.token).get('/api/skus');
    expect(list.status).toBe(200);
    const sku = list.body.data[0];
    expect(sku.code).toBe('PREMIUM-FAUCET');
    expect(sku.totals).toMatchObject({ items: 2, quantity: 35, available: 35 });
    expect(sku.items.map((i) => [i.unit.code, i.product.code, i.quantity]).sort()).toEqual([['U1', 'U1-F001', 10], ['U2', 'U2-F001', 25]]);

    // A manager of U1 only sees U1's share
    const mine = await api(w.managerU1.token).get(`/api/skus/${sku._id}`);
    expect(mine.body.data.totals).toMatchObject({ items: 1, quantity: 10 });
  });

  test('changing an item\'s catalog key links it to (and if needed creates) that SKU', async () => {
    const item = await product(w.u1, { name: 'Shower Set', codePrefix: 'S' }, w.admin);
    const res = await api(w.admin.token).patch(`/api/products/${item._id}`).send({ catalogKey: 'Shower Set Deluxe' });
    expect(res.status).toBe(200);
    expect(await CompanySku.exists({ code: 'SHOWER-SET-DELUXE' })).toBeTruthy();
  });

  test('create, duplicate, immutable code, and permissions', async () => {
    const ok = await api(w.managerU1.token).post('/api/skus').send({ code: 'kitchen mixer', name: 'Kitchen Mixer', barcode: '8901234567890' });
    expect(ok.status).toBe(201);
    expect(ok.body.data.code).toBe('KITCHEN-MIXER');
    expect((await api(w.admin.token).post('/api/skus').send({ code: 'KITCHEN-MIXER', name: 'Again' })).status).toBe(409);
    expect((await api(w.admin.token).post('/api/skus').send({ code: 'OTHER', name: 'Other', barcode: '8901234567890' })).body.error.code).toBe('DUPLICATE_BARCODE');
    expect((await api(w.admin.token).patch(`/api/skus/${ok.body.data._id}`).send({ code: 'X' })).status).toBe(400);
    expect((await api(w.viewer.token).post('/api/skus').send({ code: 'V', name: 'Viewer try' })).status).toBe(403);
    const renamed = await api(w.admin.token).patch(`/api/skus/${ok.body.data._id}`).send({ name: 'Kitchen Mixer Pro' });
    expect(renamed.body.data.name).toBe('Kitchen Mixer Pro');
  });
});

describe('company isolation for warehouses and SKUs', () => {
  async function signUp(companyName, email) {
    const res = await api().post('/api/auth/register').send({ name: 'Owner', email, password: 'Password@123', companyName });
    return res.body.data.token;
  }

  test('one company never sees or uses another company\'s warehouses or SKUs', async () => {
    const a = await signUp('Asha Fabricators', 'owner@asha.test');
    const b = await signUp('Bharat Pumps', 'owner@bharat.test');
    const unitA = (await api(a).post('/api/units').send({ code: 'U1', name: 'Asha plant' })).body.data;
    const unitB = (await api(b).post('/api/units').send({ code: 'U1', name: 'Bharat plant' })).body.data;
    // Same warehouse and SKU codes are fine in two companies.
    const whA = (await api(a).post('/api/warehouses').send({ unit: unitA._id, code: 'GD2', name: 'Godown' })).body.data;
    expect((await api(b).post('/api/warehouses').send({ unit: unitB._id, code: 'GD2', name: 'Godown' })).status).toBe(201);
    const skuA = (await api(a).post('/api/skus').send({ code: 'PUMP-1HP', name: 'Pump 1HP' })).body.data;
    expect((await api(b).post('/api/skus').send({ code: 'PUMP-1HP', name: 'Pump 1HP' })).status).toBe(201);

    expect((await api(b).get(`/api/warehouses/${whA._id}`)).status).toBe(404);
    expect((await api(b).patch(`/api/warehouses/${whA._id}`).send({ name: 'Hijack' })).status).toBe(404);
    expect((await api(b).get(`/api/skus/${skuA._id}`)).status).toBe(404);
    expect((await api(b).get('/api/warehouses')).body.data.every((x) => x.unit.code === 'U1' && x.unit.name === 'Bharat plant')).toBe(true);

    // B can't move stock into A's warehouse by id
    const itemB = (await api(b).post('/api/products').send({ unit: unitB._id, type: 'finished_good', name: 'Pump', codePrefix: 'P' })).body.data;
    const res = await api(b).post('/api/inventory/adjust').send({ unit: unitB._id, warehouse: whA._id, product: itemB._id, quantity: 5, reason: 'Sneaky add' });
    expect(res.status).toBe(404);
  });
});
