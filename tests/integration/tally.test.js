// Stage 5: TallyPrime via the Tally Bridge.
//
// The promises tested here: a bridge must pair with a fresh code and can be
// revoked; only real stock movements reach Tally, each exactly once; a
// resend never creates a second voucher; Tally's refusals (including a line
// error with zero counters) are retried and finally parked for a person;
// unmapped items wait instead of failing; a stock count read from Tally is
// never posted back; and no company can see or touch another's connection.
//
// The last block runs the real bridge program against the real API over
// HTTP, with the Tally simulator in place of TallyPrime.

const http = require('http');
const mongoose = require('mongoose');
const request = require('supertest');
const { useDatabase } = require('../helpers/db');
const { app, api, createUser, twoUnitWorld, product } = require('../helpers/factory');
const { IntegrationConnection, TallyPosting, ExternalItemLink, IntegrationLog, Tenant, BusinessUnit, Warehouse, StockMovement, AuditLog, Inventory } = require('../../backend/src/models');
const { runInTransaction } = require('../../backend/src/utils/transaction');
const inventory = require('../../backend/src/inventory/inventoryService');
const stockService = require('../../backend/src/inventory/stockService');
const postings = require('../../backend/src/integrations/tally/postingService');
const { withTenant } = require('../../backend/src/security/tenantContext');
const clock = require('../../backend/src/utils/clock');
const { createSimulator } = require('../../tally-bridge/src/simulator');
const { createBridge } = require('../../tally-bridge/src/bridge');
const xml = require('../../shared/utilities/tallyXml');

useDatabase();

const COMPANY = 'Shree Traders Pvt Ltd';
const postRaw = (port, body) => new Promise((resolve, reject) => {
  const r = http.request({ host: '127.0.0.1', port, method: 'POST' }, (res) => {
    let text = '';
    res.on('data', (c) => { text += c; });
    res.on('end', () => resolve(text));
  });
  r.on('error', reject);
  r.end(body);
});
const bridgeApi = (token) => ({
  post: (url) => request(app).post(`/api/tally-bridge${url}`).set('Authorization', `Bridge ${token}`),
});

describe('Tally integration (Stage 5)', () => {
  let w;
  let faucet;
  let valve;
  const admin = () => api(w.admin.token);

  beforeEach(async () => {
    w = await twoUnitWorld();
    faucet = await product(w.u1, { name: 'Premium Faucet', codePrefix: 'F', catalogKey: 'PREMIUM-FAUCET' }, w.admin);
    valve = await product(w.u1, { name: 'Angle Valve', codePrefix: 'A', catalogKey: 'ANGLE-VALVE' }, w.admin);
  });
  afterEach(() => clock.reset());

  async function connect({ units = [w.u1._id] } = {}) {
    const res = await admin().post('/api/integrations/tally').send({ name: 'Head office Tally', units });
    expect(res.status).toBe(201);
    const paired = await request(app).post('/api/tally-bridge/pair').send({ code: res.body.data.pairingCode.toLowerCase(), machineName: 'ACCOUNTS-PC', bridgeVersion: '1.0.0' });
    expect(paired.status).toBe(200);
    const { token } = paired.body.data;
    const b = bridgeApi(token);
    await b.post('/heartbeat').send({ tallyReachable: true, tallyProduct: 'TallyPrime', companies: [COMPANY] }).expect(200);
    await b.post('/masters').send({ company: COMPANY, items: [{ name: 'PREMIUM-FAUCET', baseUnit: 'Nos' }, { name: 'Angle Valve', baseUnit: 'Nos' }, { name: 'Brass Rod', baseUnit: 'Kg' }], godowns: ['Main Location', 'Showroom'] }).expect(200);
    return { id: res.body.data.connection._id, token, b };
  }

  const receive = (item, quantity, { unit = w.u1, number = 'GRN-0001', type = 'PURCHASE_RECEIPT', id = new mongoose.Types.ObjectId(), warehouseId } = {}) => runInTransaction((session) =>
    inventory.receiveStock({ unitId: unit._id, productId: item._id, warehouseId, quantity, unitCost: 100, type, reference: { kind: 'GoodsReceipt', id, number }, session }));
  const dispatch = (item, quantity, number = 'SO-0001') => runInTransaction((session) =>
    inventory.issueStock({ unitId: w.u1._id, productId: item._id, quantity, type: 'SALES_DISPATCH', reference: { kind: 'SalesOrder', id: new mongoose.Types.ObjectId(), number }, session }));

  test('pairing: code works once, expires, and the token can be revoked', async () => {
    const res = await admin().post('/api/integrations/tally').send({ name: 'Tally', units: [w.u1._id] });
    expect(res.status).toBe(201);
    const { pairingCode } = res.body.data;
    expect(pairingCode).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    // Only the hash is stored.
    const stored = await IntegrationConnection.findById(res.body.data.connection._id).lean();
    expect(JSON.stringify(stored)).not.toContain(pairingCode.replace('-', ''));
    expect(res.body.data.connection.state).toBe('awaiting_bridge');
    expect(res.body.data.connection.pendingExternalConfiguration).toBe(true);

    expect((await request(app).post('/api/tally-bridge/pair').send({ code: 'ZZZZ-ZZZZ' })).status).toBe(401);
    const ok = await request(app).post('/api/tally-bridge/pair').send({ code: pairingCode, machineName: 'PC1' });
    expect(ok.status).toBe(200);
    expect(ok.body.data.token).toMatch(/^sfb_/);
    // Used up.
    expect((await request(app).post('/api/tally-bridge/pair').send({ code: pairingCode })).status).toBe(401);

    const b = bridgeApi(ok.body.data.token);
    expect((await b.post('/heartbeat').send({ tallyReachable: true, companies: [COMPANY] })).status).toBe(200);
    expect((await request(app).post('/api/tally-bridge/heartbeat').send({ tallyReachable: true })).status).toBe(401);
    expect((await bridgeApi('sfb_wrong').post('/heartbeat').send({ tallyReachable: true })).status).toBe(401);
    // A user's login token is not a bridge token.
    expect((await request(app).post('/api/tally-bridge/heartbeat').set('Authorization', `Bearer ${w.admin.token}`).send({ tallyReachable: true })).status).toBe(401);

    const shown = (await admin().get(`/api/integrations/tally/${res.body.data.connection._id}`)).body.data;
    expect(shown.state).toBe('connected');
    expect(shown.mode).toBe('live');
    expect(shown.external.account).toBe(COMPANY); // only one company open: chosen for us
    expect(shown.bridge.paired).toBe(true);
    expect(JSON.stringify(shown)).not.toMatch(/tokenHash|pairingCodeHash/);

    await admin().post(`/api/integrations/tally/${shown._id}/revoke`).expect(200);
    expect((await b.post('/heartbeat').send({ tallyReachable: true })).status).toBe(401);

    // Expired code.
    const again = await admin().post(`/api/integrations/tally/${shown._id}/pairing`).expect(200);
    clock.set(new Date(Date.now() + 16 * 60000));
    expect((await request(app).post('/api/tally-bridge/pair').send({ code: again.body.data.pairingCode })).status).toBe(401);
    expect(await AuditLog.countDocuments({ action: /^tally\./ })).toBeGreaterThanOrEqual(4);
  });

  test('a unit can post to only one Tally company; only admins manage connections', async () => {
    await connect();
    const clash = await admin().post('/api/integrations/tally').send({ name: 'Second', units: [w.u1._id] });
    expect(clash.status).toBe(409);
    expect(clash.body.error.code).toBe('UNIT_ALREADY_LINKED');
    expect((await api(w.managerU1.token).post('/api/integrations/tally').send({ name: 'X', units: [w.u1._id] })).status).toBe(403);
    expect((await api(w.managerU1.token).get('/api/integrations/tally')).status).toBe(200);
    expect((await api(w.viewer.token).get('/api/integrations/tally')).status).toBe(403);
    expect((await api(w.operatorU2.token).get('/api/integrations/tally')).status).toBe(403);
  });

  test('masters: Tally items are matched by code, catalog key or unique name', async () => {
    // Same name as a Tally item, but counted in pieces while Tally uses Kg:
    // never matched automatically.
    const rod = await product(w.u1, { name: 'Brass Rod', codePrefix: 'R' }, w.admin);
    const { id } = await connect();
    const map = (await admin().get(`/api/integrations/tally/${id}/items`)).body;
    expect(map.counts).toMatchObject({ mapped: 2, unmapped: 1, tallyItems: 3 });
    expect(map.data.find((i) => i.product.code === rod.code).link).toBeNull();
    const byCode = Object.fromEntries(map.data.map((i) => [i.product.code, i.link]));
    expect(byCode[faucet.code]).toMatchObject({ externalId: 'PREMIUM-FAUCET', matchedBy: 'sku' });
    expect(byCode[valve.code]).toMatchObject({ externalId: 'Angle Valve', matchedBy: 'name' });

    // One Tally item, one of our items (per unit).
    const taken = await admin().put(`/api/integrations/tally/${id}/items`).send({ product: valve._id, externalId: 'PREMIUM-FAUCET' });
    expect(taken.status).toBe(409);
    expect((await admin().put(`/api/integrations/tally/${id}/items`).send({ product: valve._id, externalId: 'Not In Tally' })).status).toBe(400);
    // Pieces into a Kg item needs an explicit confirmation, and stays flagged.
    const differs = await admin().put(`/api/integrations/tally/${id}/items`).send({ product: valve._id, externalId: 'Brass Rod' });
    expect(differs.status).toBe(409);
    expect(differs.body.error.code).toBe('UNIT_DIFFERS');
    expect(differs.body.error.message).toContain('Kg');
    const confirmed = await admin().put(`/api/integrations/tally/${id}/items`).send({ product: valve._id, externalId: 'Brass Rod', allowUnitDifference: true });
    expect(confirmed.status).toBe(200);
    expect(confirmed.body.data.link).toMatchObject({ tallyUnit: 'Kg', unitDiffers: true });
    const after = (await admin().get(`/api/integrations/tally/${id}/items?status=mapped`)).body.data;
    expect(after.find((i) => i.product.code === valve.code).link).toMatchObject({ externalId: 'Brass Rod', unitDiffers: true });
    expect(after.find((i) => i.product.code === faucet.code).link.unitDiffers).toBe(false); // pcs and Nos are the same
    // Items from units outside the connection can't be mapped.
    const other = await product(w.u2, { name: 'Brass Rod', codePrefix: 'R', type: 'raw_material' }, w.admin);
    expect((await admin().put(`/api/integrations/tally/${id}/items`).send({ product: other._id, externalId: 'Brass Rod' })).status).toBe(400);
  });

  test('posting: real movements only, grouped per document, exactly once', async () => {
    const { id, b } = await connect();
    const grn = new mongoose.Types.ObjectId();
    await receive(faucet, 10, { id: grn });
    await receive(valve, 5, { id: grn });
    await dispatch(faucet, 3);
    // Holds and reservations move nothing - never posted.
    await runInTransaction((session) => inventory.blockStock({ unitId: w.u1._id, productId: faucet._id, quantity: 1, session }));
    await runInTransaction((session) => inventory.reserveStock({ unitId: w.u1._id, productId: valve._id, quantity: 2, session }));

    const lease = await b.post('/postings/lease').send({ limit: 10 });
    expect(lease.status).toBe(200);
    const sent = lease.body.data.postings;
    expect(sent).toHaveLength(2); // the receipt (2 lines, one voucher) and the dispatch
    const [receipt, sale] = sent;
    expect(receipt.voucherType).toBe('Receipt Note');
    expect(sale.voucherType).toBe('Delivery Note');
    const v = xml.parseVouchers(receipt.xml)[0];
    expect(v.remoteId).toBe(receipt.remoteId);
    expect(v.entries).toEqual(expect.arrayContaining([
      expect.objectContaining({ item: 'PREMIUM-FAUCET', quantity: 10, godown: 'Main Location', unit: 'Nos' }),
      expect.objectContaining({ item: 'Angle Valve', quantity: 5 }),
    ]));
    expect(receipt.xml).toContain(`<SVCURRENTCOMPANY>${COMPANY}</SVCURRENTCOMPANY>`);
    expect(xml.parseVouchers(sale.xml)[0].entries[0]).toMatchObject({ item: 'PREMIUM-FAUCET', quantity: -3 });

    // While leased, nobody else gets them.
    expect((await b.post('/postings/lease').send({})).body.data.postings).toHaveLength(0);

    const created = '<RESPONSE><CREATED>1</CREATED><ALTERED>0</ALTERED><ERRORS>0</ERRORS><LASTVCHID>77</LASTVCHID></RESPONSE>';
    expect((await b.post(`/postings/${receipt.id}/result`).send({ response: created })).body.data.status).toBe('posted');
    expect((await b.post(`/postings/${sale.id}/result`).send({ response: created })).body.data.status).toBe('posted');
    // A repeated report is harmless.
    expect((await b.post(`/postings/${sale.id}/result`).send({ response: created })).body.data).toMatchObject({ status: 'posted', duplicate: true });

    // Scanning again finds nothing new.
    await postings.collectNow(id);
    expect(await TallyPosting.countDocuments()).toBe(2);
    const list = (await admin().get(`/api/integrations/tally/${id}/postings`)).body;
    expect(list.counts).toEqual({ posted: 2 });
    expect((await TallyPosting.findById(receipt.id).lean()).tallyVoucherId).toBe('77');
    expect(await IntegrationLog.countDocuments({ action: 'post', status: 'ok' })).toBe(2);
  });

  test('history from before the connection is not posted; moving "post from" back includes it', async () => {
    // Same second as the connection on purpose: ids carry whole seconds, so
    // the start is pinned with an id rather than a time.
    await receive(faucet, 4, { number: 'GRN-OLD' });
    const { id, b } = await connect();
    await receive(faucet, 6, { number: 'GRN-NEW' });
    let sent = (await b.post('/postings/lease').send({})).body.data.postings;
    expect(sent.map((p) => p.reference)).toEqual(['GRN-NEW']);
    await admin().patch(`/api/integrations/tally/${id}`).send({ postFrom: new Date(Date.now() - 3600e3).toISOString() }).expect(200);
    await postings.collectNow(id);
    sent = (await b.post('/postings/lease').send({})).body.data.postings;
    expect(sent.map((p) => p.reference)).toEqual(['GRN-OLD']);
    expect((await admin().patch(`/api/integrations/tally/${id}`).send({ postFrom: new Date(Date.now() + 86400e3).toISOString() })).status).toBe(400);
  });

  test('Tally refusals are retried with back-off, then parked; a line error with zero counters is a failure', async () => {
    const { id, b } = await connect();
    await receive(faucet, 2);
    const [p] = (await b.post('/postings/lease').send({})).body.data.postings;
    const sneaky = '<RESPONSE><CREATED>0</CREATED><ALTERED>0</ALTERED><ERRORS>0</ERRORS><LINEERROR>Voucher totals do not match!</LINEERROR></RESPONSE>';
    const r1 = (await b.post(`/postings/${p.id}/result`).send({ response: sneaky })).body.data;
    expect(r1.status).toBe('failed');
    let doc = await TallyPosting.findById(p.id).lean();
    expect(doc).toMatchObject({ code: 'TALLY_ERROR', lastError: 'Voucher totals do not match!', attempts: 1 });
    expect(doc.nextAttemptAt.getTime()).toBeGreaterThan(Date.now());
    // Not due yet.
    expect((await b.post('/postings/lease').send({})).body.data.postings).toHaveLength(0);

    // Tally closed: the try is not counted.
    await TallyPosting.updateOne({ _id: p.id }, { $set: { nextAttemptAt: new Date(0) } });
    await b.post('/postings/lease').send({});
    await b.post(`/postings/${p.id}/result`).send({ error: 'Nothing is answering at http://127.0.0.1:9000' });
    doc = await TallyPosting.findById(p.id).lean();
    expect(doc).toMatchObject({ status: 'failed', code: 'TALLY_UNREACHABLE', attempts: 1 });

    for (let i = 0; i < postings.MAX_ATTEMPTS; i += 1) {
      await TallyPosting.updateOne({ _id: p.id }, { $set: { nextAttemptAt: new Date(0) } });
      const got = (await b.post('/postings/lease').send({})).body.data.postings;
      if (!got.length) break;
      await b.post(`/postings/${p.id}/result`).send({ response: sneaky });
    }
    doc = await TallyPosting.findById(p.id).lean();
    expect(doc.status).toBe('dead');
    expect(doc.attempts).toBe(postings.MAX_ATTEMPTS);

    // A person retries it; Tally accepts. ALTERED counts as success too.
    await admin().post(`/api/integrations/tally/${id}/postings/${p.id}/retry`).expect(200);
    const [again] = (await b.post('/postings/lease').send({})).body.data.postings;
    expect(again.remoteId).toBe(p.remoteId); // same REMOTEID: Tally alters, never duplicates
    expect((await b.post(`/postings/${p.id}/result`).send({ response: '<RESPONSE><CREATED>0</CREATED><ALTERED>1</ALTERED><ERRORS>0</ERRORS></RESPONSE>' })).body.data.status).toBe('posted');
    expect((await admin().post(`/api/integrations/tally/${id}/postings/${p.id}/retry`)).status).toBe(400);
  });

  test('a leased posting that the bridge never answers for comes back', async () => {
    const { b } = await connect();
    await receive(faucet, 2);
    const [p] = (await b.post('/postings/lease').send({})).body.data.postings;
    await TallyPosting.updateOne({ _id: p.id }, { $set: { leasedUntil: new Date(Date.now() - 1000) } });
    const [again] = (await b.post('/postings/lease').send({})).body.data.postings;
    expect(again.id).toBe(p.id);
    expect(again.attempt).toBe(2);
  });

  test('unmapped items wait as blocked and are released once mapped; godown mapping applies', async () => {
    const { id, b } = await connect();
    const tap = await product(w.u1, { name: 'Wall Tap', codePrefix: 'T', uom: 'kg' }, w.admin);
    await receive(tap, 3, { number: 'GRN-TAP' });
    expect((await b.post('/postings/lease').send({})).body.data.postings).toHaveLength(0);
    const blocked = await TallyPosting.findOne({ status: 'blocked' }).lean();
    expect(blocked.code).toBe('UNMAPPED_ITEM');
    expect(blocked.lastError).toContain(tap.code);

    const wh = await inventory.defaultWarehouse(w.u1._id);
    await admin().patch(`/api/integrations/tally/${id}`).send({ godowns: { [String(wh._id)]: 'Showroom' } }).expect(200);
    await admin().put(`/api/integrations/tally/${id}/items`).send({ product: tap._id, externalId: 'Brass Rod' }).expect(200);
    const [p] = (await b.post('/postings/lease').send({})).body.data.postings;
    expect(p.reference).toBe('GRN-TAP');
    expect(xml.parseVouchers(p.xml)[0].entries[0]).toMatchObject({ item: 'Brass Rod', godown: 'Showroom', unit: 'Kg' });
    // Godowns only for warehouses of linked units.
    const otherWh = await inventory.defaultWarehouse(w.u2._id);
    expect((await admin().patch(`/api/integrations/tally/${id}`).send({ godowns: { [String(otherWh._id)]: 'X' } })).status).toBe(400);
  });

  test('warehouse moves become one stock journal, or nothing when both sides share a godown', async () => {
    const { id, b } = await connect();
    const main = await inventory.defaultWarehouse(w.u1._id);
    const shop = await Warehouse.create({ unit: w.u1._id, code: 'SHOP', name: 'Shop floor' });
    await receive(faucet, 10, { number: 'GRN-1' });
    await stockService.moveStock({ unit: w.u1._id, product: faucet._id, fromWarehouse: main._id, toWarehouse: shop._id, quantity: 4 }, w.admin.user);
    let sent = (await b.post('/postings/lease').send({})).body.data.postings;
    // Both warehouses use the default godown: no voucher needed.
    expect(sent.map((p) => p.voucherType)).toEqual(['Receipt Note']);
    expect(await TallyPosting.countDocuments({ status: 'skipped', code: 'NO_CHANGE_IN_TALLY' })).toBe(1);

    await admin().patch(`/api/integrations/tally/${id}`).send({ godowns: { [String(shop._id)]: 'Showroom' } }).expect(200);
    await stockService.moveStock({ unit: w.u1._id, product: faucet._id, fromWarehouse: main._id, toWarehouse: shop._id, quantity: 2 }, w.admin.user);
    await postings.collectNow(id);
    sent = (await b.post('/postings/lease').send({})).body.data.postings;
    expect(sent).toHaveLength(1);
    expect(sent[0].voucherType).toBe('Stock Journal');
    expect(sent[0].xml).toContain('INVENTORYENTRIESOUT.LIST');
    expect(sent[0].xml).toContain('INVENTORYENTRIESIN.LIST');
    expect(xml.parseVouchers(sent[0].xml)[0].entries).toEqual(expect.arrayContaining([
      expect.objectContaining({ godown: 'Main Location', quantity: -2 }),
      expect.objectContaining({ godown: 'Showroom', quantity: 2 }),
    ]));
  });

  test('stock read: comparison with Tally, and a stock count made from it is never posted back', async () => {
    const { id, b } = await connect();
    await receive(faucet, 10, { number: 'GRN-1' });
    await b.post('/stock').send({ company: COMPANY, items: [{ name: 'PREMIUM-FAUCET', quantity: 14, rate: 100 }, { name: 'Angle Valve', quantity: 0 }, { name: 'Brass Rod', quantity: 50 }] }).expect(200);
    const cmp = (await admin().get(`/api/integrations/tally/${id}/stock`)).body.data;
    expect(cmp.counts).toEqual({ match: 1, different: 1, unmapped: 1 });
    expect(cmp.rows[0]).toMatchObject({ tallyItem: 'PREMIUM-FAUCET', tally: 14, stockflow: 10, difference: 4, status: 'different', unitDiffers: false });

    // A confirmed pcs -> Kg mapping shows up but is never copied into a count.
    const rod = await product(w.u1, { name: 'Rod offcuts', codePrefix: 'R' }, w.admin);
    await admin().put(`/api/integrations/tally/${id}/items`).send({ product: rod._id, externalId: 'Brass Rod', allowUnitDifference: true }).expect(200);
    const withRod = (await admin().get(`/api/integrations/tally/${id}/stock`)).body.data;
    expect(withRod.rows.find((r) => r.tallyItem === 'Brass Rod')).toMatchObject({ status: 'different', unitDiffers: true });

    const wh = await inventory.defaultWarehouse(w.u1._id);
    const made = await admin().post(`/api/integrations/tally/${id}/stock/count`).send({ warehouse: wh._id });
    expect(made.status).toBe(201);
    const log = (await admin().get(`/api/integrations/tally/${id}/history`)).body.data.find((l) => l.action === 'stock_count');
    expect(log).toMatchObject({ status: 'warning' });
    expect(log.message).toContain('Brass Rod');
    expect(made.body.data.source).toBe('tally');
    const imp = made.body.data;
    const preview = await admin().post(`/api/imports/${imp._id}/preview`).send({ mapping: imp.mapping, warehouse: String(wh._id) }).expect(200);
    expect(preview.body.data.summary.total).toBe(1); // the faucet only - the Kg mapping was left out
    await admin().post(`/api/imports/${imp._id}/confirm`).send({}).expect(200);
    const rows = await Inventory.find({ product: faucet._id }).lean();
    expect(rows.reduce((s, r) => s + r.quantity, 0)).toBe(14);

    await postings.collectNow(id);
    const fromTally = await TallyPosting.findOne({ code: 'FROM_TALLY' }).lean();
    expect(fromTally.status).toBe('skipped');
    const sent = (await b.post('/postings/lease').send({})).body.data.postings;
    expect(sent.map((p) => p.reference)).toEqual(['GRN-1']);
    expect((await admin().post(`/api/integrations/tally/${id}/postings/${fromTally._id}/retry`)).body.error.code).toBe('FROM_TALLY');
  });

  test('skip with a reason, preview the voucher, commands reach the bridge', async () => {
    const { id, b } = await connect();
    await receive(faucet, 1, { number: 'GRN-HAND' });
    await postings.collectNow(id);
    const p = await TallyPosting.findOne().lean();
    const pv = (await admin().get(`/api/integrations/tally/${id}/postings/${p._id}`)).body.data;
    expect(pv.xml).toContain('REMOTEID=');
    expect(pv.movements[0].product.code).toBe(faucet.code);
    expect((await admin().post(`/api/integrations/tally/${id}/postings/${p._id}/skip`).send({ reason: 'ok' })).status).toBe(400);
    await admin().post(`/api/integrations/tally/${id}/postings/${p._id}/skip`).send({ reason: 'Entered in Tally by hand' }).expect(200);
    expect((await b.post('/postings/lease').send({})).body.data.postings).toHaveLength(0);

    await admin().post(`/api/integrations/tally/${id}/commands`).send({ command: 'read_stock' }).expect(200);
    const hb = (await b.post('/heartbeat').send({ tallyReachable: true, companies: [COMPANY, 'Other Co'] })).body.data;
    expect(hb.commands).toEqual(['read_stock']);
    expect((await b.post('/heartbeat').send({ tallyReachable: true })).body.data.commands).toEqual([]);

    // Tally down is shown, logged once, and recovers.
    await b.post('/heartbeat').send({ tallyReachable: false, error: 'Nothing is answering' }).expect(200);
    await b.post('/heartbeat').send({ tallyReachable: false, error: 'Nothing is answering' }).expect(200);
    expect(await IntegrationLog.countDocuments({ action: 'heartbeat', status: 'error' })).toBe(1);
    expect((await admin().get(`/api/integrations/tally/${id}`)).body.data.state).toBe('error');
    await b.post('/heartbeat').send({ tallyReachable: true }).expect(200);
    expect((await admin().get(`/api/integrations/tally/${id}`)).body.data.state).toBe('connected');
    const hist = (await admin().get(`/api/integrations/tally/${id}/history`)).body;
    expect(hist.data.length).toBeGreaterThan(3);
  });

  test('a paused or companyless connection hands out nothing; offline after silence', async () => {
    const { id, b } = await connect();
    await receive(faucet, 1);
    await admin().patch(`/api/integrations/tally/${id}`).send({ postingEnabled: false }).expect(200);
    expect((await b.post('/postings/lease').send({})).body.data).toMatchObject({ postings: [], paused: true });
    await admin().patch(`/api/integrations/tally/${id}`).send({ postingEnabled: true, company: '' }).expect(200);
    expect((await b.post('/postings/lease').send({})).body.data.reason).toMatch(/Tally company/);
    expect((await admin().patch(`/api/integrations/tally/${id}`).send({ company: 'Unknown Co' })).body.error.code).toBe('UNKNOWN_TALLY_COMPANY');
    clock.set(new Date(Date.now() + 10 * 60000));
    expect((await admin().get(`/api/integrations/tally/${id}`)).body.data.state).toBe('offline');
  });

  test('another company cannot see, use or pair into a connection', async () => {
    const { id, token } = await connect();
    await receive(faucet, 1);
    const other = await Tenant.create({ name: 'Other Co', state: 'KA', subscription: { status: 'active', plan: 'business', currentPeriodStart: new Date('2024-01-01'), currentPeriodEnd: new Date('2099-01-01') } });
    const outsider = await withTenant(other._id, () => createUser({ role: 'admin' }));
    const theirUnit = await withTenant(other._id, () => BusinessUnit.create({ code: 'X1', name: 'Theirs', type: 'trading' }));
    expect((await api(outsider.token).get(`/api/integrations/tally/${id}`)).status).toBe(404);
    expect((await api(outsider.token).get('/api/integrations/tally')).body.data).toHaveLength(0);
    expect((await api(outsider.token).get(`/api/integrations/tally/${id}/postings`)).status).toBe(404);
    expect((await api(outsider.token).post(`/api/integrations/tally/${id}/revoke`)).status).toBe(404);
    // Our units can't be put in their connection.
    expect((await api(outsider.token).post('/api/integrations/tally').send({ name: 'Mine', units: [w.u1._id] })).status).toBe(404);
    // Their bridge can't report on our postings.
    const theirs = await api(outsider.token).post('/api/integrations/tally').send({ name: 'Mine', units: [theirUnit._id] });
    const theirToken = (await request(app).post('/api/tally-bridge/pair').send({ code: theirs.body.data.pairingCode })).body.data.token;
    const ours = await bridgeApi(token).post('/postings/lease').send({});
    const [p] = ours.body.data.postings;
    expect((await bridgeApi(theirToken).post(`/postings/${p.id}/result`).send({ response: '<RESPONSE><CREATED>1</CREATED></RESPONSE>' })).status).toBe(404);
    expect((await bridgeApi(theirToken).post('/postings/lease').send({})).body.data.postings).toHaveLength(0);
    // A suspended company's bridge is refused.
    await Tenant.updateOne({ _id: other._id }, { $set: { active: false } });
    expect((await bridgeApi(theirToken).post('/heartbeat').send({ tallyReachable: true })).status).toBe(403);
  });

  test('disconnect keeps posted history, removes the rest, and signs the bridge out', async () => {
    const { id, b } = await connect();
    await receive(faucet, 1);
    const [p] = (await b.post('/postings/lease').send({})).body.data.postings;
    expect((await admin().delete(`/api/integrations/tally/${id}`)).status).toBe(409); // one is being sent
    await b.post(`/postings/${p.id}/result`).send({ response: '<RESPONSE><CREATED>1</CREATED></RESPONSE>' });
    await receive(valve, 1, { number: 'GRN-2' });
    await postings.collectNow(id);
    await admin().delete(`/api/integrations/tally/${id}`).expect(200);
    expect(await TallyPosting.countDocuments()).toBe(1);
    expect(await ExternalItemLink.countDocuments()).toBe(0);
    expect((await b.post('/heartbeat').send({ tallyReachable: true })).status).toBe(401);
    // The unit is free for a new connection.
    expect((await admin().post('/api/integrations/tally').send({ name: 'New', units: [w.u1._id] })).status).toBe(201);
  });

  describe('end to end: the real bridge, over HTTP, against the Tally simulator', () => {
    let server;
    let sim;
    let baseUrl;
    beforeEach(async () => {
      server = app.listen(0, '127.0.0.1');
      await new Promise((r) => server.once('listening', r));
      baseUrl = `http://127.0.0.1:${server.address().port}`;
      sim = createSimulator({
        companies: {
          [COMPANY]: { godowns: ['Main Location'], items: { 'PREMIUM-FAUCET': { unit: 'Nos', opening: 20, rate: 900 }, 'Angle Valve': { unit: 'Nos', opening: 0 } } },
        },
      });
    });
    afterEach(async () => {
      await sim.close();
      await new Promise((r) => server.close(r));
    });

    const quietLogger = { info: () => {}, warn: () => {}, error: () => {} };

    test('pair, read Tally, post a receipt and a dispatch, survive Tally going away, never duplicate', async () => {
      const tallyPort = await sim.listen(0);
      const res = await admin().post('/api/integrations/tally').send({ name: 'HO', units: [w.u1._id] });
      const { createCloudClient } = require('../../tally-bridge/src/cloudClient');
      const paired = await createCloudClient({ serverUrl: baseUrl }).pair(res.body.data.pairingCode, { machineName: 'TEST' });
      const bridge = createBridge({ config: { serverUrl: baseUrl, tallyUrl: `http://127.0.0.1:${tallyPort}`, mastersEveryMinutes: 360, stockEveryMinutes: 60, voucherGapMs: 0, tallyTimeoutMs: 3000 }, token: paired.token, logger: quietLogger });

      let done = await bridge.cycle({ forceHeartbeat: true });
      expect(done.masters).toMatchObject({ items: 2, matched: 2 });
      expect(done.stock).toMatchObject({ items: 2 });
      const id = res.body.data.connection._id;
      const conn = (await admin().get(`/api/integrations/tally/${id}`)).body.data;
      expect(conn).toMatchObject({ state: 'connected', mode: 'simulated', pendingExternalConfiguration: true });
      expect(conn.bridge.tallyProduct).toBe('StockFlow Tally Simulator');

      await receive(faucet, 10, { number: 'GRN-0042' });
      await receive(valve, 4, { number: 'GRN-0043' });
      await dispatch(faucet, 3, 'SO-0007');
      await IntegrationConnection.updateOne({ _id: id }, { $unset: { outboxCheckedAt: 1 } });
      done = await bridge.cycle({ forceHeartbeat: true });
      expect(done.vouchers).toEqual({ posted: 3, failed: 0 });
      expect(sim.vouchers(COMPANY)).toHaveLength(3);
      expect(sim.closing(COMPANY, 'PREMIUM-FAUCET')).toBe(27); // 20 + 10 - 3
      expect(sim.closing(COMPANY, 'Angle Valve')).toBe(4);

      // Tally goes away mid-run: the voucher waits, no try is used up.
      await receive(faucet, 1, { number: 'GRN-0044' });
      await IntegrationConnection.updateOne({ _id: id }, { $unset: { outboxCheckedAt: 1 } });
      sim.faults.down = true;
      done = await bridge.cycle({ forceHeartbeat: true });
      expect(done.vouchers).toBeUndefined(); // heartbeat saw Tally down; nothing attempted
      expect((await admin().get(`/api/integrations/tally/${id}`)).body.data.state).toBe('error');
      sim.faults.down = false;

      // Tally refuses once (line error, zero counters), then accepts.
      sim.faults.failNext = 1;
      done = await bridge.cycle({ forceHeartbeat: true });
      expect(done.vouchers).toEqual({ posted: 0, failed: 1 });
      await TallyPosting.updateMany({ status: 'failed' }, { $set: { nextAttemptAt: new Date(0) } });
      done = await bridge.cycle({ forceHeartbeat: true });
      expect(done.vouchers).toEqual({ posted: 1, failed: 0 });
      expect(sim.vouchers(COMPANY)).toHaveLength(4);

      // Even if StockFlow sent a posted voucher again, Tally alters it.
      const one = await TallyPosting.findOne({ status: 'posted' }).lean();
      const built = await postings.buildXml(await IntegrationConnection.findById(id), one);
      expect(xml.parseImportResponse(await postRaw(tallyPort, built.xml))).toMatchObject({ ok: true, created: 0, altered: 1 });
      expect(sim.vouchers(COMPANY)).toHaveLength(4);

      // A stock read from Tally after all that agrees with StockFlow.
      await admin().post(`/api/integrations/tally/${id}/commands`).send({ command: 'read_stock' }).expect(200);
      done = await bridge.cycle({ forceHeartbeat: true });
      expect(done.stock).toBeDefined();
      const cmp = (await admin().get(`/api/integrations/tally/${id}/stock`)).body.data;
      const faucetRow = cmp.rows.find((r) => r.tallyItem === 'PREMIUM-FAUCET');
      // Tally had 20 before StockFlow was connected; StockFlow started at 0.
      expect(faucetRow).toMatchObject({ tally: 28, stockflow: 8, difference: 20 });

      // Revoked: the bridge stops on the next call.
      await admin().post(`/api/integrations/tally/${id}/revoke`).expect(200);
      await expect(bridge.cycle({ forceHeartbeat: true })).rejects.toMatchObject({ status: 401 });
      expect(await StockMovement.countDocuments({ type: 'STOCK_BLOCK' })).toBe(0);
    });
  });

  // A new ledger type must be a deliberate choice: posted to Tally, or on the
  // short list of lines that move nothing (holds). Catches the next stage
  // adding a movement type and forgetting the books.
  test('every ledger type is either posted to Tally or deliberately skipped', () => {
    const { MOVEMENT_TYPES } = require('../../backend/src/models/StockMovement');
    const notPosted = MOVEMENT_TYPES.filter((t) => !postings.POSTABLE_TYPES.includes(t));
    expect(notPosted.sort()).toEqual(['STOCK_BLOCK', 'STOCK_UNBLOCK']);
    expect(postings.FAMILY_OF).toMatchObject({ JOB_WORK_ISSUE: 'godown_transfer', JOB_WORK_RETURN: 'godown_transfer', JOB_WORK_OUTPUT: 'production', JOB_WORK_CONSUMPTION: 'production', JOB_WORK_SCRAP: 'production' });
  });
});
