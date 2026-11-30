// Where the bridge keeps its settings, and loading/saving them.
//
//   Windows: C:\ProgramData\StockFlow\TallyBridge\config.json
//   other:   ~/.stockflow-tally-bridge/config.json
//   or the folder in TALLY_BRIDGE_HOME (tests, several bridges on one PC)

const fs = require('fs');
const os = require('os');
const path = require('path');
const { protect, unprotect } = require('./secretStore');

const DEFAULTS = {
  serverUrl: null,
  tallyUrl: 'http://127.0.0.1:9000',
  // How often to look for vouchers to post, and to re-read items and stock.
  postEverySeconds: 10,
  mastersEveryMinutes: 360,
  stockEveryMinutes: 60,
  // Pause between vouchers so Tally isn't flooded (it can get stuck under a
  // long burst of imports).
  voucherGapMs: 300,
  tallyTimeoutMs: 30000,
};

function homeDir() {
  if (process.env.TALLY_BRIDGE_HOME) return process.env.TALLY_BRIDGE_HOME;
  if (process.platform === 'win32') return path.join(process.env.ProgramData || 'C:\\ProgramData', 'StockFlow', 'TallyBridge');
  return path.join(os.homedir(), '.stockflow-tally-bridge');
}

const configPath = (dir = homeDir()) => path.join(dir, 'config.json');

function load(dir = homeDir()) {
  const file = configPath(dir);
  if (!fs.existsSync(file)) return { ...DEFAULTS, dir };
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  return { ...DEFAULTS, ...saved, dir };
}

function save(config) {
  const { dir = homeDir(), token, ...rest } = config;
  fs.mkdirSync(dir, { recursive: true });
  const out = { ...rest };
  if (token) out.token = protect(token);
  delete out.dir;
  fs.writeFileSync(configPath(dir), `${JSON.stringify(out, null, 2)}\n`, { mode: 0o600 });
  return configPath(dir);
}

const tokenOf = (config) => (config.token && typeof config.token === 'object' ? unprotect(config.token) : config.token || null);

// The cloud must be HTTPS. Plain HTTP only for this PC itself (development)
// or when someone deliberately says so.
function checkServerUrl(url, { allowInsecure = false } = {}) {
  let u;
  try {
    u = new URL(url);
  } catch {
    throw new Error(`"${url}" is not a web address. Use the address you open StockFlow with, e.g. https://app.stockflow.in`);
  }
  const local = ['localhost', '127.0.0.1', '::1'].includes(u.hostname);
  if (u.protocol !== 'https:' && !local && !allowInsecure) throw new Error('StockFlow must be reached over https://. (Use --allow-insecure only on a test network.)');
  return u.origin;
}

module.exports = { DEFAULTS, homeDir, configPath, load, save, tokenOf, checkServerUrl };
