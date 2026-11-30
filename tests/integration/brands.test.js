// Brands (Stage 9): company -> brands -> units. Brand set-up, brand-wide
// access, brand filters on reports, the owner's overview, brand catalogues
// and transfers between brands with different GSTINs.

const { useDatabase } = require('../helpers/db');
const { api, twoUnitWorld, createUser, product, stockUp } = require('../helpers/factory');
const { BusinessUnit, User, Tenant } = require('../../backend/src/models');

useDatabase();

describe('brands', () => {
  let w;
  const admin = () => api(w.admin.token);

  beforeEach(async () => {
    w = await twoUnitWorld();
  });

  const makeBrand = (body) => admin().post('/api/brands').send({ name: `Brand ${body.code}`, ...body });

  test('admins create and edit brands; codes are unique and fixed', async () => {
    const res = await makeBrand({ code: 'nova', legalName: 'Nova Hardware Pvt Ltd', gstin: '29AABCN1234M1Z2' }).expect(201);
    expect(res.body.data).toMatchObject({ code: 'NOVA', active: true });
    expect((await makeBrand({ code: 'NOVA' }).expect(409)).body.error.code).toBe('DUPLICATE_CODE');
    await makeBrand({ code: 'BAD', gstin: '12345' }).expect(400);
    await api(w.managerU1.token).post('/api/brands').send({ code: 'MGR', name: 'Manager brand' }).expect(403);

    const id = res.body.data._id;
    expect((await admin().patch(`/api/brands/${id}`).send({ code: 'X' }).expect(400)).body.error.code).toBe('IMMUTABLE_FIELD');
    const edited = await admin().patch(`/api/brands/${id}`).send({ name: 'Nova Home', gstin: '' }).expect(200);
    expect(edited.body.data.name).toBe('Nova Home');
    expect(edited.body.data.gstin).toBeUndefined();
    // Everyone can list brands (they label units and SKUs).
    expect((await api(w.viewer.token).get('/api/brands').expect(200)).body.data.map((b) => b.code)).toEqual(['NOVA']);
  });

  test('units join and leave brands; an inactive brand can\'t take units', async () => {
    const brand = (await makeBrand({ code: 'NOVA' })).body.data;
    await admin().patch(`/api/units/${w.u2._id}`).send({ brand: brand._id }).expect(200);
    const units = (await admin().get('/api/units').expect(200)).body.data;
    expect(units.find((u) => u.code === 'U2').brand).toMatchObject({ code: 'NOVA' });
    const detail = (await admin().get(`/api/brands/${brand._id}`).expect(200)).body.data;
    expect(detail.units.map((u) => u.code)).toEqual(['U2']);
    expect((await admin().get('/api/brands').expect(200)).body.data[0]).toMatchObject({ units: 1 });

    await admin().patch(`/api/units/${w.u2._id}`).send({ brand: null }).expect(200);
    expect((await BusinessUnit.findById(w.u2._id).lean()).brand).toBeUndefined();

    await admin().patch(`/api/brands/${brand._id}`).send({ active: false }).expect(200);
    const res = await admin().patch(`/api/units/${w.u2._id}`).send({ brand: brand._id }).expect(400);
    expect(res.body.error.code).toBe('BRAND_INACTIVE');
  });

  test('a user given a brand works in all its units, including ones added later', async () => {
    const brand = (await makeBrand({ code: 'NOVA' })).body.data;
    await admin().patch(`/api/units/${w.u2._id}`).send({ brand: brand._id }).expect(200);
    const created = await admin().post('/api/users').send({ name: 'Brand Lead', email: 'lead@nova.test', password: 'Password@123', role: 'manager', brands: [brand._id] }).expect(201);
    expect(created.body.data.units).toEqual([]);
    const lead = await createUser({ role: 'manager', name: 'Brand Manager', email: 'bm@nova.test' });
    await User.updateOne({ _id: lead.user._id }, { $set: { brands: [brand._id] } });
    const as = () => api(lead.token);

    expect((await as().get('/api/units').expect(200)).body.data.map((u) => u.code)).toEqual(['U2']);
    await as().get(`/api/inventory?unit=${w.u2._id}`).expect(200);
    await as().get(`/api/inventory?unit=${w.u1._id}`).expect(403);

    // A new unit joins the brand: visible on the very next request.
    const u3 = (await admin().post('/api/units').send({ code: 'U3', name: 'Nova Store', brand: brand._id }).expect(201)).body.data;
    expect((await as().get('/api/units').expect(200)).body.data.map((u) => u.code)).toEqual(['U2', 'U3']);
    expect((await as().get('/api/auth/me').expect(200)).body.data.units.map((u) => u.code)).toEqual(['U2', 'U3']);
    await as().get(`/api/units/${u3._id}`).expect(200);

    // Switching the brand off takes the access away; nothing was stored on the user.
    await admin().patch(`/api/brands/${brand._id}`).send({ active: false }).expect(200);
    expect((await as().get('/api/units').expect(200)).body.data).toEqual([]);
    expect((await User.findById(lead.user._id).lean()).units).toEqual([]);

    // Unknown or inactive brands can't be given to people.
    expect((await admin().patch(`/api/users/${lead.user._id}`).send({ brands: [brand._id] }).expect(400)).body.error.code).toBe('BRAND_NOT_FOUND');
  });

  test('reports and the dashboard can be narrowed to a brand', async () => {
    const brand = (await makeBrand({ code: 'NOVA' })).body.data;
    await admin().patch(`/api/units/${w.u2._id}`).send({ brand: brand._id }).expect(200);
    const a = await product(w.u1, { name: 'Tap', codePrefix: 'F' }, w.admin);
    const b = await product(w.u2, { name: 'Mixer', codePrefix: 'F' }, w.admin);
    await stockUp(w.u1, a, 10, 100);
    await stockUp(w.u2, b, 5, 300);

    const all = (await admin().get('/api/reports/stock').expect(200)).body.data;
    const nova = (await admin().get(`/api/reports/stock?brand=${brand._id}`).expect(200)).body.data;
    const rows = (r) => (Array.isArray(r) ? r : r.rows || r.items);
    expect(rows(all).map((r) => r.unitCode).sort()).toEqual(['U1', 'U2']);
    expect(rows(nova).map((r) => r.unitCode)).toEqual(['U2']);

    const dash = (await admin().get(`/api/dashboard?brand=${brand._id}`).expect(200)).body.data;
    expect(dash.unitPerformance.map((u) => u.code)).toEqual(['U2']);
    expect(dash.totals.inventoryValue).toBe(1500);
    // A manager of U1 asking for the brand sees nothing from it.
    const mgr = (await api(w.managerU1.token).get(`/api/reports/stock?brand=${brand._id}`).expect(200)).body.data;
    expect(rows(mgr)).toEqual([]);
  });

  test('the overview groups units by brand, with unbranded units last', async () => {
    const brand = (await makeBrand({ code: 'NOVA' })).body.data;
    await makeBrand({ code: 'EMPTY' });
    await admin().patch(`/api/units/${w.u2._id}`).send({ brand: brand._id }).expect(200);
    const item = await product(w.u2, { name: 'Mixer', codePrefix: 'F' }, w.admin);
    await stockUp(w.u2, item, 4, 250);

    const view = (await admin().get('/api/brands/overview').expect(200)).body.data;
    expect(view.brands.map((r) => r.brand?.code ?? null)).toEqual(['EMPTY', 'NOVA', null]);
    expect(view.brands[1].totals).toMatchObject({ units: 1, stockValue: 1000 });
    expect(view.brands[2].units.map((u) => u.code)).toEqual(['U1']);
    expect(view.company).toMatchObject({ units: 2, stockValue: 1000 });

    // Non-admins only see brands they have a unit in.
    const mine = (await api(w.managerU1.token).get('/api/brands/overview').expect(200)).body.data;
    expect(mine.brands.map((r) => r.brand?.code ?? null)).toEqual([null]);
  });

  test('a transfer between brands with different GSTINs is flagged for a tax invoice', async () => {
    const a = (await makeBrand({ code: 'NOVA', gstin: '29AABCN1234M1Z2' })).body.data;
    const b = (await makeBrand({ code: 'ZEST', gstin: '27AABCZ9876K1Z9' })).body.data;
    await admin().patch(`/api/units/${w.u1._id}`).send({ brand: a._id }).expect(200);
    await admin().patch(`/api/units/${w.u2._id}`).send({ brand: b._id }).expect(200);
    const tap = await product(w.u1, { name: 'Tap', codePrefix: 'F', catalogKey: 'TAP-1' }, w.admin);
    await product(w.u2, { name: 'Tap', codePrefix: 'F', catalogKey: 'TAP-1' }, w.admin);
    await stockUp(w.u1, tap, 10, 100);

    const send = () => admin().post('/api/transfers').send({ fromUnit: String(w.u1._id), toUnit: String(w.u2._id), lines: [{ product: String(tap._id), quantity: 1 }] });
    const cross = (await send().expect(201)).body.data;
    expect(cross).toMatchObject({ crossGstin: true, fromBrand: a._id, toBrand: b._id });
    const got = (await admin().get(`/api/transfers/${cross._id}`).expect(200)).body.data;
    expect([got.fromBrand.code, got.toBrand.code]).toEqual(['NOVA', 'ZEST']);

    // Same GSTIN (two brands of one registration): not a sale.
    await admin().patch(`/api/brands/${b._id}`).send({ gstin: '29AABCN1234M1Z2' }).expect(200);
    expect((await send().expect(201)).body.data.crossGstin).toBe(false);

    // A brand without a GSTIN trades under the company's own.
    await admin().patch(`/api/brands/${b._id}`).send({ gstin: '' }).expect(200);
    await Tenant.updateOne({}, { $set: { gstin: '27AABCZ9876K1Z9' } });
    expect((await send().expect(201)).body.data.crossGstin).toBe(true);
    await Tenant.updateOne({}, { $set: { gstin: '29AABCN1234M1Z2' } });
    expect((await send().expect(201)).body.data.crossGstin).toBe(false);
  });

  test('company SKUs belong to a brand catalogue and can be filtered by it', async () => {
    const brand = (await makeBrand({ code: 'NOVA' })).body.data;
    await admin().post('/api/skus').send({ code: 'NOVA-TAP', name: 'Nova tap', brand: brand._id }).expect(201);
    await admin().post('/api/skus').send({ code: 'PLAIN-TAP', name: 'Plain tap' }).expect(201);
    const nova = (await admin().get(`/api/skus?brand=${brand._id}`).expect(200)).body.data;
    expect(nova.map((s) => [s.code, s.brand.code])).toEqual([['NOVA-TAP', 'NOVA']]);
    expect((await admin().get('/api/skus?brand=none').expect(200)).body.data.map((s) => s.code)).toEqual(['PLAIN-TAP']);
  });

  test('another company\'s brand can\'t be used', async () => {
    const other = await api().post('/api/auth/register').send({ name: 'Owner', email: 'owner@other.test', password: 'Password@123', companyName: 'Other Works' }).expect(201);
    const theirs = (await api(other.body.data.token).post('/api/brands').send({ code: 'THEIRS', name: 'Theirs' }).expect(201)).body.data;
    expect((await admin().patch(`/api/units/${w.u1._id}`).send({ brand: theirs._id }).expect(400)).body.error.code).toBe('BRAND_NOT_FOUND');
    expect((await admin().get('/api/brands').expect(200)).body.data).toEqual([]);
    await admin().get(`/api/brands/${theirs._id}`).expect(404);
  });
});
