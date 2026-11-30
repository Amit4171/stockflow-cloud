// Role permissions, unit access and input validation on the API.

const { useDatabase } = require('../helpers/db');
const { api, twoUnitWorld, product, stockUp } = require('../helpers/factory');

useDatabase();

// A manager of U1 must not be able to read or change anything in U2, whichever
// endpoint they try. These are the checks an AI assistant most often forgets
// when adding a new route.
describe('unit isolation and roles', () => {
  let w;
  let u2Faucet;

  beforeEach(async () => {
    w = await twoUnitWorld();
    u2Faucet = await product(w.u2, { name: 'Premium Faucet', codePrefix: 'F' }, w.admin);
    await product(w.u1, { name: 'Premium Faucet', codePrefix: 'F' }, w.admin);
    await stockUp(w.u2, u2Faucet, 20);
  });

  const u1 = () => api(w.managerU1.token);

  test('lists only return the caller\'s units', async () => {
    const products = await u1().get('/api/products');
    expect(products.body.data.map((p) => p.code)).toEqual(['U1-F001']);
    const inventory = await u1().get('/api/inventory');
    expect(inventory.body.data.map((r) => r.unit.code)).toEqual(['U1']);
    const units = await u1().get('/api/units');
    expect(units.body.data.map((u) => u.code)).toEqual(['U1']);
  });

  test.each([
    ['GET', () => `/api/inventory?unit=${w.u2._id}`],
    ['GET', () => `/api/products?unit=${w.u2._id}`],
    ['GET', () => `/api/products/${u2Faucet._id}`],
    ['GET', () => `/api/inventory/movements?unit=${w.u2._id}`],
    ['GET', () => `/api/reports/stock?unit=${w.u2._id}`],
    ['GET', () => `/api/dashboard?unit=${w.u2._id}`],
    ['GET', () => `/api/units/${w.u2._id}`],
  ])('%s %s is forbidden for a U1 manager', async (_method, url) => {
    const res = await u1().get(url());
    expect(res.status).toBe(403);
  });

  test('cannot create documents in another unit', async () => {
    const lines = [{ product: String(u2Faucet._id), quantity: 1, unitPrice: 1 }];
    const attempts = await Promise.all([
      u1().post('/api/products').send({ unit: String(w.u2._id), name: 'Sneaky', type: 'component' }),
      u1().post('/api/purchases').send({ unit: String(w.u2._id), supplier: String(w.supplier._id), lines }),
      u1().post('/api/sales').send({ unit: String(w.u2._id), customer: String(w.customer._id), lines }),
      u1().post('/api/inventory/adjust').send({ unit: String(w.u2._id), product: String(u2Faucet._id), quantity: -5, reason: 'nope' }),
    ]);
    expect(attempts.map((r) => r.status)).toEqual([403, 403, 403, 403]);
  });

  test('cannot slip another unit\'s item into own-unit documents', async () => {
    const res = await u1().post('/api/sales').send({
      unit: String(w.u1._id), customer: String(w.customer._id), lines: [{ product: String(u2Faucet._id), quantity: 1 }],
    });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('UNIT_MISMATCH');
  });

  test('viewers can read but not write', async () => {
    const v = api(w.viewer.token);
    expect((await v.get('/api/inventory')).status).toBe(200);
    expect((await v.post('/api/sales').send({ unit: String(w.u2._id), customer: String(w.customer._id), lines: [{ product: String(u2Faucet._id), quantity: 1 }] })).status).toBe(403);
    expect((await v.post('/api/products').send({ unit: String(w.u2._id), name: 'X item', type: 'component' })).status).toBe(403);
  });

  test('only admins manage users and units', async () => {
    expect((await u1().get('/api/users')).status).toBe(403);
    expect((await u1().post('/api/units').send({ code: 'U9', name: 'Rogue unit' })).status).toBe(403);
    expect((await api(w.admin.token).post('/api/units').send({ code: 'U3', name: 'Warehouse' })).status).toBe(201);
  });

  test('granting unit access takes effect without a new login', async () => {
    expect((await u1().get(`/api/inventory?unit=${w.u2._id}`)).status).toBe(403);
    await api(w.admin.token).patch(`/api/users/${w.managerU1.user._id}`).send({ units: [String(w.u1._id), String(w.u2._id)] });
    expect((await u1().get(`/api/inventory?unit=${w.u2._id}`)).status).toBe(200);
  });

  test('admins cannot lock themselves out', async () => {
    const res = await api(w.admin.token).patch(`/api/users/${w.admin.user._id}`).send({ role: 'viewer' });
    expect(res.body.error.code).toBe('SELF_LOCKOUT');
  });

  test('malformed ids are a 400, unknown routes a 404', async () => {
    expect((await u1().get('/api/products/not-an-id')).status).toBe(400);
    expect((await u1().get('/api/nothing-here')).status).toBe(404);
  });

  test('audit log records who did what', async () => {
    const res = await api(w.admin.token).get('/api/audit-logs');
    expect(res.body.data.some((e) => e.action === 'product.create' && e.user.name === 'Admin')).toBe(true);
  });
});
