#!/usr/bin/env node
// StockFlow Tally Bridge - command line.
//
//   pair    --server https://app.example.com --code ABCD-EFGH [--tally http://127.0.0.1:9000]
//   run     keep syncing until stopped (this is what the Windows task runs)
//   once    one sync pass, then exit (handy to test after setup)
//   status  show settings, and whether Tally and StockFlow answer
//   test-tally  only check that Tally answers and list its open companies

const os = require('os');
const config = require('./config');
const { createLogger } = require('./logger');
const { createTallyClient } = require('./tallyClient');
const { createCloudClient } = require('./cloudClient');
const { createBridge, VERSION } = require('./bridge');

function args(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) out[key] = true;
      else { out[key] = next; i += 1; }
    } else out._.push(a);
  }
  return out;
}

async function pair(opts) {
  if (!opts.server || !opts.code) throw new Error('Usage: pair --server https://your-stockflow-address --code ABCD-EFGH');
  const cfg = config.load();
  const serverUrl = config.checkServerUrl(opts.server, { allowInsecure: Boolean(opts['allow-insecure']) });
  const cloud = createCloudClient({ serverUrl, version: VERSION });
  const res = await cloud.pair(String(opts.code), { machineName: os.hostname().slice(0, 100), bridgeVersion: VERSION });
  const file = config.save({ ...cfg, serverUrl, tallyUrl: opts.tally || cfg.tallyUrl, token: res.token, connectionName: res.connection.name });
  console.log(`Paired with "${res.connection.name}". Settings saved to ${file}`);
  console.log('Start syncing with:  stockflow-tally-bridge run   (or install the Windows task, see installer/)');
}

function loadReady() {
  const cfg = config.load();
  const token = config.tokenOf(cfg);
  if (!cfg.serverUrl || !token) throw new Error('This bridge is not paired yet. Run: pair --server <address> --code <code from StockFlow>');
  return { cfg, token };
}

async function status() {
  const cfg = config.load();
  console.log(`StockFlow Tally Bridge ${VERSION}`);
  console.log(`Settings:  ${config.configPath(cfg.dir)}`);
  console.log(`StockFlow: ${cfg.serverUrl || '(not paired)'}${cfg.connectionName ? `  connection "${cfg.connectionName}"` : ''}`);
  console.log(`Tally:     ${cfg.tallyUrl}`);
  const tally = createTallyClient({ url: cfg.tallyUrl, timeoutMs: 8000 });
  try {
    const info = await tally.ping();
    const companies = await tally.companies();
    console.log(`Tally answers (${info.product}). Open companies: ${companies.join(', ') || 'none'}`);
  } catch (err) {
    console.log(`Tally: ${err.message}`);
  }
}

async function main() {
  const opts = args(process.argv.slice(2));
  const cmd = opts._[0] || 'help';
  if (cmd === 'pair') return pair(opts);
  if (cmd === 'status') return status();
  if (cmd === 'test-tally') {
    const cfg = config.load();
    const tally = createTallyClient({ url: opts.tally || cfg.tallyUrl, timeoutMs: 8000 });
    const info = await tally.ping();
    console.log(`Tally answers (${info.product}). Open companies: ${(await tally.companies()).join(', ') || 'none'}`);
    return undefined;
  }
  if (cmd === 'run' || cmd === 'once') {
    const { cfg, token } = loadReady();
    const logger = createLogger({ dir: cfg.dir });
    const bridge = createBridge({ config: cfg, token, logger });
    if (cmd === 'once') {
      const done = await bridge.cycle({ forceHeartbeat: true });
      console.log(JSON.stringify(done, null, 2));
      return undefined;
    }
    const controller = new AbortController();
    for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { bridge.stop(); controller.abort(); });
    await bridge.run({ signal: controller.signal });
    if (bridge.state.unauthorized) process.exitCode = 2;
    return undefined;
  }
  console.log(`StockFlow Tally Bridge ${VERSION}

  pair --server <address> --code <code> [--tally http://127.0.0.1:9000]
  run          keep syncing (what the Windows task runs)
  once         one sync pass, then exit
  status       show settings and check Tally
  test-tally   check Tally only`);
  return undefined;
}

if (require.main === module) {
  main().catch((err) => {
    console.error(`Error: ${err.message}`);
    process.exitCode = 1;
  });
}

module.exports = { args };
