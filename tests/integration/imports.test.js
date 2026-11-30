// Stage 4: stock files (CSV / Excel) into central stock, and channel shares.
//
// The important promises: bad lines are caught before anything changes, an
// older file never overwrites newer movements or a newer count, nothing goes
// below reserved stock, a row is never applied twice, and other companies or
// units can't see or touch an import.

const { useDatabase } = require('../helpers/db');
const { api, twoUnitWorld, product, stockUp } = require('../helpers/factory');
const { Inventory, StockMovement, StockImport, StockImportRow, Job, AuditLog } = require('../../backend/src/models');
const imports = require('../../backend/src/inventory/importService');
const inventory = require('../../backend/src/inventory/inventoryService');
const queue = require('../../backend/src/queues');
const jobs = require('../../backend/src/jobs');
const clock = require('../../backend/src/utils/clock');
const { toXlsx } = require('../../backend/src/utils/spreadsheet');
const { runInTransaction } = require('../../backend/src/utils/transaction');

useDatabase();

const qty = async (item, warehouse) => {
  const rows = await Inventory.find({ product: item._id, ...(warehouse && { warehouse: warehouse._id }) }).lean();
  return rows.reduce((n, r) => n + r.quantity, 0);
};

describe('stock files (Stage 4)', () => {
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

  const upload = (content, { name = 'stock.csv', token = w.admin.token, unit = w.u1._id } = {}) =>
    api(token).post(`/api/imports?unit=${unit}`)
      .set('Content-Type', 'application/octet-stream')
      .set('X-File-Name', encodeURIComponent(name))
      .send(Buffer.isBuffer(content) ? content : Buffer.from(content));

  const previewWith = (id, body = {}) => admin().post(`/api/imports/${id}/preview`).send({ mapping: { sku: 0, quantity: 1, warehouse: 2 }, ...body });
  const rowsOf = async (id) => (await admin().get(`/api/imports/${id}/rows?limit=100`)).body.data;

  test('detects the columns, previews every line, and applies a stock count', async () => {
    await stockUp(w.u1, faucet, 10, 1000);
    const up = await upload('Stock Summary as on 1 Nov\nItem Code,Closing Quantity,Godown,Rate\nPREMIUM-FAUCET,"1,250",MAIN,1100\nangle-valve,40,,90\n');
    expect(up.status).toBe(201);
    const imp = up.body.data;
    expect(imp.number).toMatch(/^IMP-\d{5}$/);
    expect(imp.headerRow).toBe(2); // the title line was skipped
    expect(imp.mapping).toEqual({ sku: 0, quantity: 1, warehouse: 2, unitCost: 3 });
    expect(imp.summary.total).toBe(2);

    const pv = await previewWith(imp._id, { mapping: imp.mapping });
    expect(pv.status).toBe(200);
    expect(pv.body.data.summary).toMatchObject({ ok: 2, error: 0, quantityIn: 1280 });
    const rows = await rowsOf(imp._id);
    expect(rows.map((r) => [r.productCode, r.current, r.change])).toEqual([[faucet.code, 10, 1240], [valve.code, 0, 40]]);
    expect(await qty(faucet)).toBe(10); // preview changes nothing

    const done = await admin().post(`/api/imports/${imp._id}/confirm`).send({});
    expect(done.body.data.status).toBe('completed');
    expect(await qty(faucet)).toBe(1250);
    expect(await qty(valve)).toBe(40);
    const valveRow = await Inventory.findOne({ product: valve._id }).lean();
    expect(valveRow.avgCost).toBe(90); // cost from the file
    const moves = await StockMovement.find({ type: 'STOCK_IMPORT' }).lean();
    expect(moves).toHaveLength(2);
    expect(moves[0].reference.number).toBe(imp.number);
    expect(done.body.data.affectedSkus).toEqual(['ANGLE-VALVE', 'PREMIUM-FAUCET']);
    expect(await AuditLog.countDocuments({ action: 'import.apply' })).toBe(1);
  });

  test('reads Excel files the same way', async () => {
    const file = toXlsx([['SKU', 'Qty'], ['PREMIUM-FAUCET', 7], ['ANGLE-VALVE', 3.5]]);
    const up = await upload(file, { name: 'count.xlsx' });
    expect(up.status).toBe(201);
    expect(up.body.data.source).toBe('xlsx');
    await previewWith(up.body.data._id, { mapping: { sku: 0, quantity: 1 } });
    await admin().post(`/api/imports/${up.body.data._id}/confirm`).send({});
    expect(await qty(faucet)).toBe(7);
    expect(await qty(valve)).toBe(3.5);
  });

  test('catches missing SKUs, unknown SKUs, duplicates, negatives and bad numbers before anything changes', async () => {
    const up = await upload([
      'sku,qty,warehouse',
      ',5,MAIN', // missing sku
      'NO-SUCH-THING,5,MAIN',
      'PREMIUM-FAUCET,abc,MAIN',
      'PREMIUM-FAUCET,-3,MAIN',
      'ANGLE-VALVE,4,MAIN',
      'ANGLE-VALVE,6,MAIN', // duplicate of the line above
      'PREMIUM-FAUCET,2,NOWHERE',
      'PREMIUM-FAUCET,,MAIN',
    ].join('\n'));
    const pv = await previewWith(up.body.data._id);
    expect(pv.body.data.summary).toMatchObject({ error: 8, ok: 0 });
    const codes = (await rowsOf(up.body.data._id)).map((r) => [r.line, r.code]);
    expect(codes).toEqual([
      [2, 'MISSING_SKU'], [3, 'UNKNOWN_SKU'], [4, 'INVALID_QUANTITY'], [5, 'NEGATIVE_QUANTITY'],
      [6, 'DUPLICATE_ROW'], [7, 'DUPLICATE_ROW'], [8, 'UNKNOWN_WAREHOUSE'], [9, 'MISSING_QUANTITY'],
    ]);
    const confirm = await admin().post(`/api/imports/${up.body.data._id}/confirm`).send({});
    expect(confirm.status).toBe(400);
    expect(confirm.body.error.code).toBe('NOTHING_TO_APPLY');

    const report = await admin().get(`/api/imports/${up.body.data._id}/problems.csv`);
    expect(report.headers['content-type']).toMatch(/text\/csv/);
    expect(report.text).toContain('NO-SUCH-THING');
  });

  test('the downloadable template is read back exactly as it is', async () => {
    const tpl = await admin().get('/api/imports/template.csv');
    expect(tpl.status).toBe(200);
    expect(tpl.headers['content-disposition']).toContain('stockflow-stock-template.csv');
    expect(tpl.text.replace(/^\ufeff/, '').split(/\r?\n/)[0]).toBe('SKU,Quantity,Warehouse,Unit cost');
    // Upload the template itself (with a real SKU on its second line).
    const csv = tpl.text.replace('ANGLE-VALVE-15MM', 'ANGLE-VALVE');
    const up = await upload(csv, { name: 'stockflow-stock-template.csv' });
    expect(up.status).toBe(201);
    expect(up.body.data.mapping).toEqual({ sku: 0, quantity: 1, warehouse: 2, unitCost: 3 });
    const pv = await previewWith(up.body.data._id, { mapping: up.body.data.mapping });
    expect(pv.body.data.summary).toMatchObject({ total: 2, ok: 2, error: 0 });
  });

  test('rows can be filtered by status and searched; the problem file lists only lines not applied', async () => {
    const up = await upload('sku,qty,warehouse\nPREMIUM-FAUCET,5,MAIN\nNO-SUCH-THING,5,MAIN\nANGLE-VALVE,abc,MAIN\n');
    await previewWith(up.body.data._id);
    const id = up.body.data._id;
    const errors = (await admin().get(`/api/imports/${id}/rows?status=error`)).body;
    expect(errors.pagination.total).toBe(2);
    expect(errors.data.map((r) => r.line)).toEqual([3, 4]);
    const both = (await admin().get(`/api/imports/${id}/rows?status=ok,error`)).body;
    expect(both.pagination.total).toBe(3);
    const found = (await admin().get(`/api/imports/${id}/rows?search=faucet`)).body.data;
    expect(found.map((r) => r.sku)).toEqual(['PREMIUM-FAUCET']);
    expect((await admin().get(`/api/imports/${id}/rows?status=DROP%20TABLE`)).status).toBe(400);

    const report = (await admin().get(`/api/imports/${id}/problems.csv`)).text.replace(/^\ufeff/, '');
    const lines = report.trim().split(/\r?\n/);
    expect(lines[0]).toBe('Line,SKU,Warehouse,Quantity,Status,Problem,sku,qty,warehouse');
    expect(lines).toHaveLength(3); // header + the two bad lines, not the good one
    expect(report).not.toContain('PREMIUM-FAUCET');
  });

  test('history filters by status; only unapplied imports can be cancelled, and a cancelled one never applies', async () => {
    const a = (await upload('sku,qty\nPREMIUM-FAUCET,5\n', { name: 'a.csv' })).body.data;
    const b = (await upload('sku,qty\nANGLE-VALVE,7\n', { name: 'b.csv' })).body.data;
    await previewWith(a._id, { mapping: { sku: 0, quantity: 1 } });
    expect((await admin().post(`/api/imports/${a._id}/confirm`).send({})).body.data.status).toBe('completed');
    const cancelDone = await admin().post(`/api/imports/${a._id}/cancel`);
    expect(cancelDone.status).toBe(400);
    expect(cancelDone.body.error.code).toBe('INVALID_STATUS');

    expect((await admin().post(`/api/imports/${b._id}/cancel`)).body.data.status).toBe('cancelled');
    const late = await admin().post(`/api/imports/${b._id}/confirm`).send({});
    expect(late.status).toBe(400);
    expect(await qty(valve)).toBe(0);

    const all = (await admin().get('/api/imports')).body.data;
    expect(all.map((i) => i.fileName)).toEqual(['b.csv', 'a.csv']); // newest first
    expect((await admin().get('/api/imports?status=cancelled')).body.data.map((i) => i.fileName)).toEqual(['b.csv']);
    expect((await admin().get('/api/imports?status=completed')).body.data.map((i) => i.fileName)).toEqual(['a.csv']);
    expect((await admin().get('/api/imports?status=nonsense')).status).toBe(400);
  });

  test('an older count keeps the movements made after it (only the difference is applied)', async () => {
    clock.set('2026-11-01T06:00:00Z');
    await stockUp(w.u1, faucet, 50, 1000);
    // Shelf counted on 2 Nov: 48 (2 missing). Then 5 sold on 3 Nov.
    clock.set('2026-11-03T06:00:00Z');
    await runInTransaction((session) => inventory.issueStock({ unitId: w.u1._id, productId: faucet._id, quantity: 5, type: 'SALES_DISPATCH', session }));
    clock.set('2026-11-04T06:00:00Z');

    const up = await upload('sku,qty\nPREMIUM-FAUCET,48\n');
    const pv = await previewWith(up.body.data._id, { mapping: { sku: 0, quantity: 1 }, asOf: '2026-11-02' });
    const [row] = await rowsOf(up.body.data._id);
    expect(row).toMatchObject({ current: 45, ledgerAtAsOf: 50, laterMovements: -5, change: -2, status: 'warning', code: 'LATER_MOVEMENTS' });
    expect(pv.body.data.summary.warning).toBe(1);
    await admin().post(`/api/imports/${up.body.data._id}/confirm`).send({});
    expect(await qty(faucet)).toBe(43); // 48 counted - 5 sold since, not 48
  });

  test('an older count cannot replace a newer one; it waits for a person', async () => {
    clock.set('2026-11-05T06:00:00Z');
    await stockUp(w.u1, faucet, 20, 1000);
    clock.set('2026-11-10T06:00:00Z');
    const newer = await upload('sku,qty\nPREMIUM-FAUCET,30\n', { name: 'tuesday.csv' });
    await previewWith(newer.body.data._id, { mapping: { sku: 0, quantity: 1 }, asOf: '2026-11-09' });
    await admin().post(`/api/imports/${newer.body.data._id}/confirm`).send({});
    expect(await qty(faucet)).toBe(30);

    const older = await upload('sku,qty\nPREMIUM-FAUCET,12\n', { name: 'monday.csv' });
    await previewWith(older.body.data._id, { mapping: { sku: 0, quantity: 1 }, asOf: '2026-11-08' });
    const [row] = await rowsOf(older.body.data._id);
    expect(row.status).toBe('review');
    expect(row.code).toBe('NEWER_COUNT');
    // Nothing else to apply in that file.
    expect((await admin().post(`/api/imports/${older.body.data._id}/confirm`).send({})).body.error.code).toBe('NOTHING_TO_APPLY');
    expect(await qty(faucet)).toBe(30);
  });

  test('review rows can be skipped or (for a newer-count conflict) applied by a person', async () => {
    clock.set('2026-11-05T06:00:00Z');
    await stockUp(w.u1, faucet, 20, 1000);
    await stockUp(w.u1, valve, 5, 50);
    clock.set('2026-11-10T06:00:00Z');
    const newer = await upload('sku,qty\nPREMIUM-FAUCET,30\n');
    await previewWith(newer.body.data._id, { mapping: { sku: 0, quantity: 1 }, asOf: '2026-11-09' });
    await admin().post(`/api/imports/${newer.body.data._id}/confirm`).send({});

    const older = await upload('sku,qty\nPREMIUM-FAUCET,25\nANGLE-VALVE,8\n');
    const id = older.body.data._id;
    await previewWith(id, { mapping: { sku: 0, quantity: 1 }, asOf: '2026-11-08' });
    const done = await admin().post(`/api/imports/${id}/confirm`).send({});
    expect(done.body.data.status).toBe('completed_with_issues');
    expect(await qty(valve)).toBe(8);

    const decided = await admin().post(`/api/imports/${id}/review`).send({ decisions: [{ line: 2, action: 'apply' }] });
    expect(decided.status).toBe(200);
    expect(decided.body.results).toEqual([{ line: 2, result: 'applied' }]);
    expect(await qty(faucet)).toBe(25);
    expect(decided.body.data.status).toBe('completed');
  });

  test('never goes below reserved or held stock', async () => {
    await stockUp(w.u1, faucet, 10, 1000);
    await runInTransaction((session) => inventory.reserveStock({ unitId: w.u1._id, productId: faucet._id, quantity: 6, session }));
    const up = await upload('sku,qty\nPREMIUM-FAUCET,4\n');
    await previewWith(up.body.data._id, { mapping: { sku: 0, quantity: 1 } });
    const [row] = await rowsOf(up.body.data._id);
    expect(row).toMatchObject({ status: 'review', code: 'BELOW_COMMITTED' });
    expect(await qty(faucet)).toBe(10);
    // can't be forced either
    await admin().post(`/api/imports/${up.body.data._id}/cancel`);
  });

  test('"add" mode adds the file\'s quantities on top', async () => {
    await stockUp(w.u1, faucet, 10, 1000);
    const up = await upload('sku,qty,cost\nPREMIUM-FAUCET,5,1300\n');
    await previewWith(up.body.data._id, { mapping: { sku: 0, quantity: 1, unitCost: 2 }, mode: 'add' });
    await admin().post(`/api/imports/${up.body.data._id}/confirm`).send({});
    expect(await qty(faucet)).toBe(15);
    expect((await Inventory.findOne({ product: faucet._id }).lean()).avgCost).toBe(1100);
  });

  test('the same file twice needs an explicit "import again"', async () => {
    const content = 'sku,qty\nPREMIUM-FAUCET,5\n';
    const first = await upload(content);
    await previewWith(first.body.data._id, { mapping: { sku: 0, quantity: 1 }, mode: 'add' });
    await admin().post(`/api/imports/${first.body.data._id}/confirm`).send({});

    const again = await upload(content);
    expect(again.body.data.duplicateOf).toBe(first.body.data._id);
    await previewWith(again.body.data._id, { mapping: { sku: 0, quantity: 1 }, mode: 'add' });
    const refused = await admin().post(`/api/imports/${again.body.data._id}/confirm`).send({});
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe('DUPLICATE_FILE');
    expect(await qty(faucet)).toBe(5);
    await admin().post(`/api/imports/${again.body.data._id}/confirm`).send({ allowDuplicate: true });
    expect(await qty(faucet)).toBe(10);
  });

  test('pressing confirm twice at once applies the file once', async () => {
    const up = await upload('sku,qty\nPREMIUM-FAUCET,5\n');
    await previewWith(up.body.data._id, { mapping: { sku: 0, quantity: 1 }, mode: 'add' });
    const results = await Promise.all([1, 2, 3].map(() => admin().post(`/api/imports/${up.body.data._id}/confirm`).send({})));
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    expect(await qty(faucet)).toBe(5);
  });

  test('big files are applied by the background worker, and a re-run never applies a row twice', async () => {
    const items = [];
    for (let i = 0; i < 3; i += 1) items.push(await product(w.u1, { name: `Bulk ${i}`, codePrefix: 'B', catalogKey: `BULK-${i}` }, w.admin));
    const up = await upload(`sku,qty\n${items.map((it) => `${it.catalogKey},4`).join('\n')}\n`);
    await previewWith(up.body.data._id, { mapping: { sku: 0, quantity: 1 }, mode: 'add' });
    jobs.registerAll();
    const before = imports.settings.inlineLimit;
    imports.settings.inlineLimit = 2; // treat 3 lines as a "big" file
    try {
      const confirmed = await admin().post(`/api/imports/${up.body.data._id}/confirm`).send({});
      expect(confirmed.body.data.status).toBe('applying');
      expect(await qty(items[0])).toBe(0); // not yet - waiting for the worker
    } finally {
      imports.settings.inlineLimit = before;
    }
    await queue.drain();
    expect(await qty(items[0])).toBe(4);
    expect((await admin().get(`/api/imports/${up.body.data._id}`)).body.data.status).toBe('completed');
    // A second run (e.g. a retried job) changes nothing.
    await StockImport.updateOne({ _id: up.body.data._id }, { $set: { status: 'applying' } });
    await imports.applyImport(up.body.data._id);
    expect(await qty(items[0])).toBe(4);
    expect(await StockMovement.countDocuments({ type: 'STOCK_IMPORT' })).toBe(3);
    expect(await Job.countDocuments({ type: 'import.apply', state: 'succeeded' })).toBe(1);
  });

  test('stock that gets reserved between preview and apply is still protected', async () => {
    await stockUp(w.u1, faucet, 10, 1000);
    const up = await upload('sku,qty\nPREMIUM-FAUCET,4\n');
    await previewWith(up.body.data._id, { mapping: { sku: 0, quantity: 1 } });
    expect((await rowsOf(up.body.data._id))[0].status).toBe('ok');
    // An order comes in after the preview.
    await runInTransaction((session) => inventory.reserveStock({ unitId: w.u1._id, productId: faucet._id, quantity: 8, session }));
    const done = await admin().post(`/api/imports/${up.body.data._id}/confirm`).send({});
    expect(done.body.data.status).toBe('completed_with_issues');
    const [row] = await rowsOf(up.body.data._id);
    expect(row).toMatchObject({ status: 'review', code: 'BELOW_COMMITTED' });
    expect(await qty(faucet)).toBe(10);
    // Only a newer-count conflict can be forced; this one can only be skipped.
    const forced = await admin().post(`/api/imports/${up.body.data._id}/review`).send({ decisions: [{ line: 2, action: 'apply' }] });
    expect(forced.status).toBe(400);
    expect(forced.body.error.code).toBe('CANNOT_APPLY');
    const skipped = await admin().post(`/api/imports/${up.body.data._id}/review`).send({ decisions: [{ line: 2, action: 'skip' }] });
    expect(skipped.body.data.status).toBe('completed');
  });

  test('checks the preview settings', async () => {
    const up = await upload('sku,qty\nPREMIUM-FAUCET,4\n');
    const id = up.body.data._id;
    const noQty = await admin().post(`/api/imports/${id}/preview`).send({ mapping: { sku: 0 } });
    expect(noQty.status).toBe(400);
    const future = await previewWith(id, { mapping: { sku: 0, quantity: 1 }, asOf: '2099-01-01' });
    expect(future.body.error.code).toBe('INVALID_DATE');
    const u2wh = await inventory.defaultWarehouse(w.u2._id);
    const wrongWh = await previewWith(id, { mapping: { sku: 0, quantity: 1 }, warehouse: String(u2wh._id) });
    expect(wrongWh.body.error.code).toBe('WAREHOUSE_MISMATCH');
    const confirmEarly = await admin().post(`/api/imports/${id}/confirm`).send({});
    expect(confirmEarly.body.error.code).toBe('PREVIEW_REQUIRED');
    await admin().post(`/api/imports/${id}/cancel`);
    expect((await previewWith(id, { mapping: { sku: 0, quantity: 1 } })).body.error.code).toBe('INVALID_STATUS');
    expect((await admin().get('/api/imports/not-an-id')).status).toBe(400);
    expect((await admin().get('/api/imports/0123456789abcdef01234567')).status).toBe(404);
  });

  test('matches Tally-style item names when the name is unique in the unit', async () => {
    await product(w.u1, { name: 'Brass Tap', codePrefix: 'T', catalogKey: 'BT-100' }, w.admin); // SKU unlike the name
    await product(w.u1, { name: 'Twin Item', codePrefix: 'T', catalogKey: 'TWIN-RED' }, w.admin);
    await product(w.u1, { name: 'twin item', codePrefix: 'T', catalogKey: 'TWIN-BLUE' }, w.admin);
    const up = await upload('Name of Item,Closing Quantity\nbrass tap,6\nTwin Item,2\n');
    await previewWith(up.body.data._id, { mapping: { sku: 0, quantity: 1 } });
    const rows = await rowsOf(up.body.data._id);
    expect(rows[0]).toMatchObject({ status: 'ok', productName: 'Brass Tap' });
    expect(rows[1]).toMatchObject({ status: 'error', code: 'UNKNOWN_SKU' }); // two items share it: refuse to guess
  });

  test('tells the rest of the app which stock changed, and when the file is done', async () => {
    const events = require('../../backend/src/events');
    const changed = [];
    const done = [];
    const onChange = (e) => changed.push(e);
    const onDone = (e) => done.push(e);
    events.subscribe('stock.changed', onChange);
    events.subscribe('import.completed', onDone);
    try {
      const up = await upload('sku,qty\nPREMIUM-FAUCET,3\n');
      await previewWith(up.body.data._id, { mapping: { sku: 0, quantity: 1 }, mode: 'add' });
      await admin().post(`/api/imports/${up.body.data._id}/confirm`).send({});
      await new Promise((r) => setImmediate(r));
      // Announced by the inventory row itself (one per balance change).
      expect(changed).toEqual([expect.objectContaining({ unit: String(w.u1._id), product: String(faucet._id) })]);
      expect(done).toEqual([expect.objectContaining({ importId: up.body.data._id, skus: ['PREMIUM-FAUCET'] })]);
    } finally {
      events.unsubscribe('stock.changed', onChange);
      events.unsubscribe('import.completed', onDone);
    }
  });

  test('refuses fake or dangerous files', async () => {
    const exe = await upload(Buffer.from([0x4d, 0x5a, 0x00, 0x01]), { name: 'stock.csv' });
    expect(exe.status).toBe(400);
    expect(exe.body.error.code).toBe('FILE_TYPE');
    const macro = await upload('sku,qty\nA,1\n', { name: 'stock.xlsm' });
    expect(macro.body.error.code).toBe('FILE_TYPE');
    const empty = await upload('sku,qty\n');
    expect(empty.body.error.code).toBe('FILE_NO_ROWS');
    const huge = await upload(Buffer.alloc(10 * 1024 * 1024 + 10, 'a'));
    expect(huge.status).toBe(413);
    expect(huge.body.error.code).toBe('PAYLOAD_TOO_LARGE');
  });

  test('unit access and roles: a U2 manager cannot see or upload into U1, operators cannot import', async () => {
    const up = await upload('sku,qty\nPREMIUM-FAUCET,5\n');
    expect((await api(w.managerU2.token).get(`/api/imports/${up.body.data._id}`)).status).toBe(403);
    expect((await upload('sku,qty\nX,1\n', { token: w.managerU2.token })).status).toBe(403);
    expect((await upload('sku,qty\nX,1\n', { token: w.operatorU2.token, unit: w.u2._id })).status).toBe(403);
    const mine = await api(w.managerU1.token).get('/api/imports');
    expect(mine.body.data).toHaveLength(1);
    expect((await api(w.managerU2.token).get('/api/imports')).body.data).toHaveLength(0);
  });

  test('every row record stays inside its company', async () => {
    await upload('sku,qty\nPREMIUM-FAUCET,5\n');
    const rows = await StockImportRow.find().lean();
    expect(rows.every((r) => r.tenant)).toBe(true);
  });
});

describe('what each channel is shown (Stage 4)', () => {
  let w;
  beforeEach(async () => {
    w = await twoUnitWorld();
    const faucet = await product(w.u1, { name: 'Premium Faucet', codePrefix: 'F', catalogKey: 'PREMIUM-FAUCET' }, w.admin);
    await stockUp(w.u1, faucet, 100, 1000);
  });

  test('no rule = everything sellable; percent, cap and off narrow it down; "all" removes the rule', async () => {
    const admin = api(w.admin.token);
    const set = (body) => admin.put('/api/channel-stock/allocation').send({ sku: 'premium-faucet', ...body });
    expect((await set({ channel: 'amazon', mode: 'percent', value: 40 })).status).toBe(200);
    await set({ channel: 'flipkart', mode: 'cap', value: 15 });
    await set({ channel: 'api', mode: 'off' });
    const rows = (await admin.get('/api/channel-stock')).body.data;
    const f = rows.find((r) => r.sku === 'PREMIUM-FAUCET');
    expect(f.available).toBe(100);
    expect(Object.fromEntries(Object.entries(f.channels).map(([c, v]) => [c, v.offered]))).toEqual({ shopify: 100, amazon: 40, flipkart: 15, api: 0 });

    const amazon = (await admin.get('/api/channel-stock?channel=amazon')).body.data.find((r) => r.sku === 'PREMIUM-FAUCET');
    expect(amazon.offered).toBe(40);

    await set({ channel: 'amazon', mode: 'all' });
    const after = (await admin.get('/api/channel-stock?channel=amazon')).body.data.find((r) => r.sku === 'PREMIUM-FAUCET');
    expect(after.offered).toBe(100);
    expect(await AuditLog.countDocuments({ action: 'channels.allocation' })).toBe(4);
  });

  test('a manager of two units sees each SKU once, summed over their units', async () => {
    const { createUser } = require('../helpers/factory');
    const valveU2 = await product(w.u2, { name: 'Premium Faucet', codePrefix: 'F', catalogKey: 'PREMIUM-FAUCET' }, w.admin);
    await stockUp(w.u2, valveU2, 5, 900);
    const both = await createUser({ role: 'manager', units: [w.u1, w.u2] });
    const rows = (await api(both.token).get('/api/channel-stock')).body.data.filter((r) => r.sku === 'PREMIUM-FAUCET');
    expect(rows).toHaveLength(1);
    expect(rows[0].physical).toBe(105);
    const onlyU2 = (await api(w.managerU2.token).get('/api/channel-stock')).body.data.find((r) => r.sku === 'PREMIUM-FAUCET');
    expect(onlyU2.physical).toBe(5);
    expect((await api(w.managerU2.token).get(`/api/channel-stock?unit=${w.u1._id}`)).status).toBe(403);
  });

  test('a percentage over 100 is refused; viewers cannot change shares', async () => {
    const bad = await api(w.admin.token).put('/api/channel-stock/allocation').send({ sku: 'PREMIUM-FAUCET', channel: 'amazon', mode: 'percent', value: 120 });
    expect(bad.status).toBe(400);
    const viewer = await api(w.viewer.token).put('/api/channel-stock/allocation').send({ sku: 'PREMIUM-FAUCET', channel: 'amazon', mode: 'off' });
    expect(viewer.status).toBe(403);
  });
});
