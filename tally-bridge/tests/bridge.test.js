// Bridge tests with Node's built-in runner (no packages): the simulator's
// strictness, the work loop against a fake StockFlow, and config safety.
//   node --test tally-bridge/tests/

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createSimulator } = require('../src/simulator');
const { createTallyClient, TallyUnreachable } = require('../src/tallyClient');
const { createBridge } = require('../src/bridge');
const config = require('../src/config');
const { createLogger } = require('../src/logger');
const xml = require('../src/xml');

const COMPANY = 'Demo Co';
const quiet = { info() {}, warn() {}, error() {} };

function voucher(remoteId, item = 'Brass Rod', quantity = 5, extra = {}) {
  return xml.importEnvelope(COMPANY, xml.buildVoucher({ remoteId, voucherType: 'Receipt Note', date: new Date(), entries: [{ item, godown: 'Main Location', quantity, rate: 10, unit: 'Kg' }], ...extra }));
}

async function withSim(fn) {
  const sim = createSimulator({ companies: { [COMPANY]: { godowns: ['Main Location'], items: { 'Brass Rod': { unit: 'Kg', opening: 10, group: 'Raw' } } } } });
  const port = await sim.listen(0);
  try {
    await fn(sim, createTallyClient({ url: `http://127.0.0.1:${port}`, timeoutMs: 2000 }));
  } finally {
    await sim.close();
  }
}

test('simulator: answers like Tally and keeps vouchers by REMOTEID', () => withSim(async (sim, tally) => {
  assert.equal((await tally.ping()).product, 'StockFlow Tally Simulator');
  assert.deepEqual(await tally.companies(), [COMPANY]);
  assert.deepEqual(await tally.godowns(COMPANY), ['Main Location']);
  assert.deepEqual(await tally.stockItems(COMPANY), [{ name: 'Brass Rod', group: 'Raw', baseUnit: 'Kg', quantity: 10, rate: 0 }]);

  assert.deepEqual(xml.parseImportResponse(await tally.postVoucher(voucher('R1'))), { created: 1, altered: 0, errors: 0, exceptions: 0, lastVchId: '1001', lineErrors: [], ok: true });
  // Same REMOTEID again: altered, not a second voucher.
  const again = xml.parseImportResponse(await tally.postVoucher(voucher('R1', 'Brass Rod', 7)));
  assert.equal(again.altered, 1);
  assert.equal(sim.vouchers(COMPANY).length, 1);
  assert.equal(sim.closing(COMPANY, 'Brass Rod'), 17);
}));

test('simulator: strict about unknown items, godowns, voucher types and companies', () => withSim(async (sim, tally) => {
  const r = xml.parseImportResponse(await tally.postVoucher(voucher('R2', 'Copper Wire')));
  assert.equal(r.ok, false);
  assert.match(r.message, /Stock Item 'Copper Wire' does not exist/);
  const t = xml.parseImportResponse(await tally.postVoucher(voucher('R3', 'Brass Rod', 1, { voucherType: 'Fancy Note' })));
  assert.match(t.message, /Voucher Type 'Fancy Note'/);
  const c = xml.parseImportResponse(await tally.postVoucher(voucher('R4').replace(COMPANY, 'Nope Ltd')));
  assert.match(c.message, /SVCurrentCompany/);
  assert.equal(sim.vouchers(COMPANY).length, 0);
}));

test('tally client: a closed Tally is TallyUnreachable, with a helpful message', async () => {
  const tally = createTallyClient({ url: 'http://127.0.0.1:9', timeoutMs: 1000 });
  await assert.rejects(tally.ping(), (err) => err instanceof TallyUnreachable && /TallyPrime/.test(err.message));
});

test('tally client: a hung Tally times out', () => withSim(async (sim) => {
  sim.faults.slowMs = 1500;
  const port = sim.server.address().port;
  const slow = createTallyClient({ url: `http://127.0.0.1:${port}`, timeoutMs: 300 });
  await assert.rejects(slow.postVoucher(voucher('R9')), /did not answer/);
}));

// A fake StockFlow that hands out given vouchers and records what the bridge says.
function fakeCloud({ postings = [], company = COMPANY, commands = [] } = {}) {
  const calls = [];
  let queue = [...postings];
  return {
    calls,
    heartbeat: async (report) => { calls.push(['heartbeat', report]); const c = commands; commands = []; return { commands: c, settings: { company, postingEnabled: true, heartbeatSeconds: 30 } }; },
    masters: async (p) => { calls.push(['masters', p]); return { items: p.items.length, godowns: p.godowns.length, matched: 0 }; },
    stock: async (p) => { calls.push(['stock', p]); return { items: p.items.length }; },
    lease: async () => { const out = queue; queue = []; return { postings: out }; },
    result: async (id, payload) => {
      calls.push(['result', id, payload]);
      return { status: payload.response && xml.parseImportResponse(payload.response).ok ? 'posted' : 'failed' };
    },
    log: async (level, message) => { calls.push(['log', level, message]); return { logged: true }; },
  };
}

const bridgeConfig = (port) => ({ serverUrl: 'http://stockflow.test', tallyUrl: `http://127.0.0.1:${port}`, mastersEveryMinutes: 360, stockEveryMinutes: 60, voucherGapMs: 0, tallyTimeoutMs: 2000 });

test('bridge: first cycle sends items, godowns and stock, then posts vouchers', () => withSim(async (sim) => {
  const cloud = fakeCloud({ postings: [{ id: 'p1', remoteId: 'R1', voucherType: 'Receipt Note', xml: voucher('R1') }], commands: ['test_tally'] });
  const bridge = createBridge({ config: bridgeConfig(sim.server.address().port), token: 't', logger: quiet, cloud });
  const done = await bridge.cycle({ forceHeartbeat: true });
  assert.equal(done.masters.items, 1);
  assert.equal(done.stock.items, 1);
  assert.deepEqual(done.vouchers, { posted: 1, failed: 0 });
  const hb = cloud.calls.find((c) => c[0] === 'heartbeat')[1];
  assert.equal(hb.tallyReachable, true);
  assert.deepEqual(hb.companies, [COMPANY]);
  assert.ok(cloud.calls.some((c) => c[0] === 'log' && /Connection test/.test(c[2])));
  // Not due again on the next cycle.
  const next = await bridge.cycle();
  assert.equal(next.masters, undefined);
  assert.equal(next.stock, undefined);
}));

test('bridge: if Tally disappears mid-run, the voucher is handed back and posting stops', () => withSim(async (sim) => {
  const postings = [{ id: 'p1', remoteId: 'R1', xml: voucher('R1') }, { id: 'p2', remoteId: 'R2', xml: voucher('R2') }];
  const cloud = fakeCloud({ postings });
  const bridge = createBridge({ config: bridgeConfig(sim.server.address().port), token: 't', logger: quiet, cloud });
  await bridge.heartbeat();
  sim.faults.down = true;
  const out = await bridge.postVouchers();
  assert.equal(out.stopped, true);
  const results = cloud.calls.filter((c) => c[0] === 'result');
  assert.equal(results.length, 1);
  assert.ok(results[0][2].error);
  assert.equal(bridge.state.tallyReachable, false);
}));

test('bridge: without a company chosen it only sends heartbeats', () => withSim(async (sim) => {
  const cloud = fakeCloud({ company: null });
  const bridge = createBridge({ config: bridgeConfig(sim.server.address().port), token: 't', logger: quiet, cloud });
  const done = await bridge.cycle({ forceHeartbeat: true });
  assert.deepEqual(done, { heartbeat: true });
  assert.equal(cloud.calls.length, 1);
}));

test('config: StockFlow must be https except on this PC', () => {
  assert.equal(config.checkServerUrl('https://app.example.in/some/page'), 'https://app.example.in');
  assert.equal(config.checkServerUrl('http://localhost:4000'), 'http://localhost:4000');
  assert.throws(() => config.checkServerUrl('http://app.example.in'), /https/);
  assert.equal(config.checkServerUrl('http://10.0.0.5:4000', { allowInsecure: true }), 'http://10.0.0.5:4000');
  assert.throws(() => config.checkServerUrl('not a url'), /not a web address/);
});

test('config: saved owner-only, token round trips, defaults filled in', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-'));
  const file = config.save({ dir, serverUrl: 'https://x.in', token: 'sfb_secret' });
  if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  const loaded = config.load(dir);
  assert.equal(config.tokenOf(loaded), 'sfb_secret');
  assert.equal(loaded.tallyUrl, 'http://127.0.0.1:9000');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('logger: writes to bridge.log and rolls over', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-log-'));
  const logger = createLogger({ dir, quiet: true });
  fs.writeFileSync(logger.file, 'x'.repeat(5 * 1024 * 1024 + 10));
  logger.info('hello');
  assert.ok(fs.existsSync(`${logger.file}.1`));
  assert.match(fs.readFileSync(logger.file, 'utf8'), /INFO  hello/);
  fs.rmSync(dir, { recursive: true, force: true });
});
