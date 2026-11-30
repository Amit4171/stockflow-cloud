// The bridge's work loop.
//
// Every cycle (default every 10 seconds):
//   1. heartbeat: is Tally answering, which companies are open? StockFlow
//      answers with the company to use and any commands from the screen.
//   2. items and godowns, when due (every 6 hours) or asked for
//   3. closing stock, when due (hourly) or asked for
//   4. vouchers: take the next few from StockFlow, post each to Tally, send
//      Tally's answer back. Stops at the first sign Tally is gone, so a
//      closed Tally never burns through retry counts.
//
// The heartbeat itself goes out every 30 seconds; the other steps run on
// each cycle when their time has come.

const os = require('os');
const { createTallyClient, TallyUnreachable } = require('./tallyClient');
const { createCloudClient, CloudError } = require('./cloudClient');
const { version: VERSION } = require('../package.json');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function createBridge({ config, token, logger, tally, cloud, now = () => Date.now() }) {
  tally = tally || createTallyClient({ url: config.tallyUrl, timeoutMs: config.tallyTimeoutMs });
  cloud = cloud || createCloudClient({ serverUrl: config.serverUrl, token, version: VERSION });

  const state = {
    company: null,
    postingEnabled: true,
    heartbeatSeconds: 30,
    lastHeartbeat: 0,
    lastMasters: 0,
    lastStock: 0,
    tallyReachable: null,
    tallyProduct: null,
    pending: new Set(),
    unauthorized: false,
    stats: { posted: 0, failed: 0, cycles: 0 },
  };

  async function heartbeat() {
    const report = { tallyReachable: false, bridgeVersion: VERSION, machineName: os.hostname().slice(0, 100) };
    try {
      const info = await tally.ping();
      report.tallyReachable = true;
      report.tallyProduct = info.product;
      report.companies = await tally.companies();
    } catch (err) {
      report.error = err.message.slice(0, 500);
    }
    if (report.tallyReachable !== state.tallyReachable) {
      if (report.tallyReachable) logger.info(`Tally is answering (${report.companies.length} compan${report.companies.length === 1 ? 'y' : 'ies'} open)`);
      else logger.warn(report.error);
    }
    state.tallyReachable = report.tallyReachable;
    state.tallyProduct = report.tallyProduct;
    const answer = await cloud.heartbeat(report);
    state.lastHeartbeat = now();
    state.company = answer.settings.company;
    state.postingEnabled = answer.settings.postingEnabled;
    state.heartbeatSeconds = answer.settings.heartbeatSeconds || 30;
    for (const c of answer.commands || []) state.pending.add(c);
    return answer;
  }

  async function syncMasters() {
    const [items, godowns] = await Promise.all([tally.stockItems(state.company), tally.godowns(state.company)]);
    const out = await cloud.masters({ company: state.company, items: items.map(({ name, group, baseUnit }) => ({ name, group, baseUnit })), godowns });
    state.lastMasters = now();
    logger.info(`Sent ${out.items} stock items and ${out.godowns} godowns to StockFlow (${out.matched} matched automatically)`);
    return out;
  }

  async function readStock() {
    const items = await tally.stockItems(state.company);
    const out = await cloud.stock({ company: state.company, readAt: new Date(now()).toISOString(), items: items.map(({ name, quantity, rate, baseUnit }) => ({ name, quantity, rate, baseUnit })) });
    state.lastStock = now();
    logger.info(`Sent closing stock of ${out.items} items to StockFlow`);
    return out;
  }

  async function postVouchers({ maxRounds = 20 } = {}) {
    let posted = 0;
    let failed = 0;
    for (let round = 0; round < maxRounds; round += 1) {
      const { postings = [] } = await cloud.lease(10);
      if (!postings.length) break;
      for (const p of postings) {
        let payload;
        try {
          payload = { response: await tally.postVoucher(p.xml) };
        } catch (err) {
          if (!(err instanceof TallyUnreachable)) throw err;
          // Give the voucher back; it is retried once Tally is back, without
          // counting as a failed try.
          await cloud.result(p.id, { error: err.message.slice(0, 500) });
          state.tallyReachable = false;
          logger.warn(`Stopped posting: ${err.message}`);
          return { posted, failed, stopped: true };
        }
        const verdict = await cloud.result(p.id, payload);
        if (verdict.status === 'posted') posted += 1;
        else {
          failed += 1;
          logger.warn(`Tally refused ${p.voucherType} ${p.reference || p.remoteId}; StockFlow will retry it (see Tally > Postings)`);
        }
        if (config.voucherGapMs) await sleep(config.voucherGapMs);
      }
    }
    state.stats.posted += posted;
    state.stats.failed += failed;
    if (posted || failed) logger.info(`Vouchers: ${posted} posted, ${failed} refused`);
    return { posted, failed };
  }

  // One pass of the loop. Returns what it did (used by tests and `status`).
  async function cycle({ forceHeartbeat = false } = {}) {
    state.stats.cycles += 1;
    const done = { heartbeat: false };
    if (forceHeartbeat || now() - state.lastHeartbeat >= state.heartbeatSeconds * 1000) {
      await heartbeat();
      done.heartbeat = true;
    }
    if (!state.tallyReachable) return done;

    if (state.pending.has('test_tally')) {
      state.pending.delete('test_tally');
      await cloud.log('info', `Connection test: Tally answering (${state.tallyProduct}); company "${state.company || 'not chosen yet'}"`);
    }
    if (!state.company) return done;

    const mastersDue = state.pending.has('sync_masters') || now() - state.lastMasters >= config.mastersEveryMinutes * 60000;
    if (mastersDue) {
      state.pending.delete('sync_masters');
      done.masters = await syncMasters();
    }
    const stockDue = state.pending.has('read_stock') || now() - state.lastStock >= config.stockEveryMinutes * 60000;
    if (stockDue) {
      state.pending.delete('read_stock');
      done.stock = await readStock();
    }
    if (state.postingEnabled) done.vouchers = await postVouchers();
    return done;
  }

  let running = false;
  async function run({ signal } = {}) {
    running = true;
    logger.info(`StockFlow Tally Bridge ${VERSION} started. StockFlow: ${config.serverUrl}  Tally: ${config.tallyUrl}`);
    let backoff = 0;
    while (running && !signal?.aborted) {
      try {
        await cycle();
        backoff = 0;
      } catch (err) {
        if (err instanceof CloudError && err.status === 401) {
          state.unauthorized = true;
          logger.error(`${err.message} Stopping.`);
          break;
        }
        backoff = Math.min(300, backoff ? backoff * 2 : 15);
        logger.error(`${err.message} - trying again in ${backoff} s`);
        await sleep(backoff * 1000);
        continue;
      }
      await sleep(config.postEverySeconds * 1000);
    }
    running = false;
    logger.info('Bridge stopped');
  }
  const stop = () => { running = false; };

  return { cycle, run, stop, heartbeat, syncMasters, readStock, postVouchers, state };
}

module.exports = { createBridge, VERSION };
