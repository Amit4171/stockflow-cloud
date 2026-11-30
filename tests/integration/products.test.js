// Items: codes, duplicates, unit ownership, equivalents across units.

const { useDatabase } = require('../helpers/db');
const { api, twoUnitWorld } = require('../helpers/factory');
const { Product, Inventory } = require('../../backend/src/models');

useDatabase();

describe('unit-scoped item codes', () => {
  let w;
  beforeEach(async () => { w = await twoUnitWorld(); });

  const create = (token, body) => api(token).post('/api/products').send(body);

  test('the same product gets separate codes in each unit (U1-F001 / U2-F001)', async () => {
    const base = { name: 'Premium Faucet', type: 'finished_good', codePrefix: 'F' };
    const a = await create(w.admin.token, { ...base, unit: String(w.u1._id) });
    const b = await create(w.admin.token, { ...base, unit: String(w.u2._id) });

    expect(a.body.data.code).toBe('U1-F001');
    expect(b.body.data.code).toBe('U2-F001');
    expect(a.body.data.catalogKey).toBe('PREMIUM-FAUCET');
    expect(b.body.data.catalogKey).toBe('PREMIUM-FAUCET');

    // ...and each has its own zero stock row in its own unit
    const rows = await Inventory.find({}).lean();
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => String(r.unit)).sort()).toEqual([String(w.u1._id), String(w.u2._id)].sort());
  });

  test('sequences are per unit and per prefix', async () => {
    const mk = (unit, name, codePrefix) => create(w.admin.token, { unit: String(unit._id), name, type: 'finished_good', codePrefix });
    expect((await mk(w.u1, 'Faucet A', 'F')).body.data.code).toBe('U1-F001');
    expect((await mk(w.u1, 'Faucet B', 'F')).body.data.code).toBe('U1-F002');
    expect((await mk(w.u1, 'Shower A', 'S')).body.data.code).toBe('U1-S001');
    expect((await mk(w.u2, 'Faucet B', 'F')).body.data.code).toBe('U2-F001');
  });

  test('20 concurrent creates in one unit never produce a duplicate code', async () => {
    const results = await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        create(w.admin.token, { unit: String(w.u1._id), name: `Faucet ${i}`, type: 'finished_good', codePrefix: 'F' })),
    );
    expect(results.every((r) => r.status === 201)).toBe(true);
    const codes = results.map((r) => r.body.data.code);
    expect(new Set(codes).size).toBe(20);
    expect(codes.sort()[19]).toBe('U1-F020');
  });

  test('a manual duplicate code in the same unit is a 409', async () => {
    const body = { unit: String(w.u1._id), type: 'finished_good', code: 'U1-X001' };
    expect((await create(w.admin.token, { ...body, name: 'One' })).status).toBe(201);
    const dup = await create(w.admin.token, { ...body, name: 'Two' });
    expect(dup.status).toBe(409);
    expect(dup.body.error.code).toBe('DUPLICATE_KEY');
  });

  test('the database itself rejects a duplicate (unit, code) pair', async () => {
    const doc = { unit: w.u1._id, code: 'U1-Z001', codePrefix: 'Z', name: 'Zed', type: 'component' };
    await Product.create(doc);
    await expect(Product.create({ ...doc, name: 'Zed again' })).rejects.toMatchObject({ code: 11000 });
    // but the same code string in another unit is fine at the DB level
    await expect(Product.create({ ...doc, unit: w.u2._id })).resolves.toBeTruthy();
  });

  test('two items in one unit cannot share a catalog key', async () => {
    await create(w.admin.token, { unit: String(w.u1._id), name: 'Premium Faucet', type: 'finished_good' });
    const res = await create(w.admin.token, { unit: String(w.u1._id), name: 'premium faucet', type: 'finished_good' });
    expect(res.status).toBe(409);
  });

  test('code, unit and type cannot be edited', async () => {
    const { body } = await create(w.admin.token, { unit: String(w.u1._id), name: 'Faucet', type: 'finished_good' });
    const res = await api(w.admin.token).patch(`/api/products/${body.data._id}`).send({ code: 'U1-HACK' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('IMMUTABLE_FIELD');
  });

  test('equivalents link the same catalog item across units', async () => {
    const a = await create(w.admin.token, { unit: String(w.u1._id), name: 'Kitchen Mixer', type: 'finished_good', codePrefix: 'K' });
    await create(w.admin.token, { unit: String(w.u2._id), name: 'Kitchen Mixer', type: 'finished_good', codePrefix: 'K' });
    const res = await api(w.admin.token).get(`/api/products/${a.body.data._id}/equivalents`);
    expect(res.body.data.map((p) => p.code)).toEqual(['U2-K001']);
  });

  test('list endpoint caps page size and reports totals', async () => {
    await Promise.all(Array.from({ length: 5 }, (_, i) =>
      create(w.admin.token, { unit: String(w.u1._id), name: `Item ${i}`, type: 'component' })));
    const res = await api(w.admin.token).get('/api/products?limit=2&page=2');
    expect(res.body.data).toHaveLength(2);
    expect(res.body.pagination).toMatchObject({ page: 2, limit: 2, total: 5, pages: 3 });

    const tooBig = await api(w.admin.token).get('/api/products?limit=5000');
    expect(tooBig.status).toBe(400);
  });
});
