// Tenant isolation: one company can never see or change another's data.

const { useDatabase } = require('../helpers/db');
const { api } = require('../helpers/factory');
const mongoose = require('mongoose');
const { BusinessUnit, User, Product, Inventory } = require('../../backend/src/models');
const { setTestFallback, withTenant, runAsSystem } = require('../../backend/src/security/tenantContext');

useDatabase();

// The SaaS promise: one customer can never see or touch another customer's
// data, even though they share a database. If any test here fails, nothing
// else matters.

async function signUp(companyName, email) {
  const res = await api().post('/api/auth/register').send({ name: 'Owner', email, password: 'Password@123', companyName });
  expect(res.status).toBe(201);
  return { token: res.body.data.token, tenant: res.body.data.user.tenant };
}

describe('company isolation', () => {
  let a;
  let b;

  beforeEach(async () => {
    a = await signUp('Asha Fabricators', 'owner@asha.test');
    b = await signUp('Bharat Pumps', 'owner@bharat.test');
  });

  test('two companies can use the same unit code, item codes and document numbers', async () => {
    for (const co of [a, b]) {
      const unit = await api(co.token).post('/api/units').send({ code: 'U1', name: 'Main plant' });
      expect(unit.status).toBe(201);
      const item = await api(co.token).post('/api/products').send({ unit: unit.body.data._id, type: 'finished_good', name: 'Pump', codePrefix: 'P' });
      expect(item.status).toBe(201);
      // Codes restart at 001 for each company instead of continuing a shared counter.
      expect(item.body.data.code).toBe('U1-P001');
      const sup = await api(co.token).post('/api/suppliers').send({ name: 'Steel Co' });
      expect(sup.body.data.code).toBe('SUP-0001');
    }
  });

  test('lists and lookups never leak across companies', async () => {
    const aUnit = await api(a.token).post('/api/units').send({ code: 'U1', name: 'Asha plant' });
    await api(b.token).post('/api/units').send({ code: 'X9', name: 'Bharat plant' });

    const bUnits = await api(b.token).get('/api/units');
    expect(bUnits.body.data.map((u) => u.code)).toEqual(['X9']);
    const directory = await api(b.token).get('/api/units?directory=true');
    expect(directory.body.data.map((u) => u.code)).not.toContain('U1');

    // Knowing the id is not enough.
    expect((await api(b.token).get(`/api/units/${aUnit.body.data._id}`)).status).toBe(404);
    expect((await api(b.token).patch(`/api/units/${aUnit.body.data._id}`).send({ name: 'Hijacked' })).status).toBe(404);
    expect((await api(b.token).post('/api/products').send({ unit: aUnit.body.data._id, type: 'raw_material', name: 'Sneaky' })).status).toBeGreaterThanOrEqual(400);

    const users = await api(a.token).get('/api/users');
    expect(users.body.data.map((u) => u.email)).toEqual(['owner@asha.test']);
    const audit = await api(a.token).get('/api/audit-logs');
    expect(audit.body.data.every((row) => !/bharat/i.test(row.summary))).toBe(true);
  });

  test('an email is unique across all companies, because it is the login', async () => {
    const res = await api(a.token).post('/api/users').send({ name: 'Copy', email: 'OWNER@bharat.test', password: 'Password@123', role: 'viewer' });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('EMAIL_TAKEN');
  });

  test('the data layer refuses queries with no company and writes into another company', async () => {
    setTestFallback(null);
    await expect(BusinessUnit.find()).rejects.toThrow(/without a tenant context/);
    await expect(withTenant(a.tenant, () => BusinessUnit.create({ code: 'Z1', name: 'Wrong owner', tenant: b.tenant })))
      .rejects.toThrow(/another company/);
    const inA = await withTenant(a.tenant, () => User.countDocuments());
    expect(inA).toBe(1);
  });

  // Stage 1 audit: reports, bulk writes and joins.
  async function withStock(co, itemName, qty) {
    const unit = (await api(co.token).post('/api/units').send({ code: 'U1', name: 'Main plant' })).body.data;
    const item = (await api(co.token).post('/api/products').send({ unit: unit._id, type: 'raw_material', name: itemName, codePrefix: 'R' })).body.data;
    const adj = await api(co.token).post('/api/inventory/adjust').send({ unit: unit._id, product: item._id, quantity: qty, unitCost: 10, reason: 'Opening stock' });
    expect(adj.status).toBeLessThan(300);
    return { unit, item };
  }

  test('reports and the dashboard only add up the caller\'s own stock', async () => {
    await withStock(a, 'Asha steel', 100);
    await withStock(b, 'Bharat copper', 7);

    const aStock = await api(a.token).get('/api/reports/stock');
    expect(aStock.status).toBe(200);
    expect(aStock.body.data.items.map((i) => i.name)).toEqual(['Asha steel']);
    expect(aStock.body.data.totalValue).toBe(1000);

    const bStock = await api(b.token).get('/api/reports/stock');
    expect(bStock.body.data.items.map((i) => i.name)).toEqual(['Bharat copper']);
    expect(bStock.body.data.totalValue).toBe(70);

    const bDash = JSON.stringify((await api(b.token).get('/api/dashboard')).body);
    expect(bDash).not.toContain('Asha steel');
  });

  test('a join can\'t pull in another company\'s record even if a bad id slipped in', async () => {
    const mine = await withStock(a, 'Asha steel', 5);
    const theirs = await withStock(b, 'Bharat copper', 5);
    // Plant a bad reference directly in the database (bypassing every check):
    // A's stock row now points at B's product.
    await runAsSystem(() => Inventory.collection.updateOne({ tenant: new mongoose.Types.ObjectId(a.tenant), product: new mongoose.Types.ObjectId(mine.item._id) }, { $set: { product: new mongoose.Types.ObjectId(theirs.item._id) } }));

    const report = await api(a.token).get('/api/reports/stock');
    expect(JSON.stringify(report.body)).not.toContain('Bharat copper');
  });

  test('bulk writes and insertMany stay inside the company', async () => {
    await withStock(a, 'Asha steel', 5);
    const theirs = await withStock(b, 'Bharat copper', 5);

    // A bulk update aimed at B's product changes nothing from A's context.
    const res = await withTenant(a.tenant, () => Product.bulkWrite([
      { updateOne: { filter: { _id: theirs.item._id }, update: { $set: { name: 'Hijacked' } } } },
      { updateMany: { filter: {}, update: { $set: { category: 'bulk' } } } },
    ]));
    expect(res.modifiedCount).toBe(1); // only A's own product
    const bItem = await runAsSystem(() => Product.findById(theirs.item._id).lean());
    expect(bItem.name).toBe('Bharat copper');
    expect(bItem.category).not.toBe('bulk');

    // Inserting rows marked for another company is refused, not silently re-labelled.
    await expect(withTenant(a.tenant, () => BusinessUnit.insertMany([{ code: 'Z2', name: 'Wrong', tenant: b.tenant }])))
      .rejects.toThrow(/another company/);
    await expect(withTenant(a.tenant, () => BusinessUnit.bulkWrite([{ insertOne: { document: { code: 'Z3', name: 'Wrong', tenant: b.tenant } } }])))
      .rejects.toThrow(/another company/);
    const ok = await withTenant(a.tenant, () => BusinessUnit.insertMany([{ code: 'Z4', name: 'Mine' }]));
    expect(String(ok[0].tenant)).toBe(String(a.tenant));
  });
});
