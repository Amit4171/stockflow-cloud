// Pieces every integration shares: how a connection is shown to the screen
// (never with secrets), the sync history log, and health bookkeeping.
// Tally uses it from Stage 5; the Integration Control Centre and the
// marketplace / WhatsApp connectors build on it.

const mongoose = require('mongoose');
const { IntegrationConnection, IntegrationLog, BusinessUnit } = require('../../models');
const { encrypt, decrypt, mask } = require('../../security/crypto');
const { assertUnitAccess } = require('../../services/accessService');
const env = require('../../config/env');
const clock = require('../../utils/clock');
const AppError = require('../../utils/AppError');
const registry = require('./registry');

// A bridge or poller that hasn't been heard from for this long is offline.
const OFFLINE_AFTER_MS = 3 * 60 * 1000;

// What the screen shows as the connection's state. Worked out on read, so a
// bridge that simply stops calling becomes "offline" without any job.
function liveState(conn, now = clock.now()) {
  if (!conn.enabled || conn.status === 'disabled') return 'disabled';
  if (conn.status === 'pending_configuration' || conn.status === 'awaiting_bridge') return conn.status;
  const seen = conn.health?.lastSeenAt;
  if (conn.provider === 'tally' && (!seen || now - new Date(seen) > OFFLINE_AFTER_MS)) return 'offline';
  if (conn.status === 'error') return 'error';
  // API connectors: the last run failed but credentials were accepted
  // (network trouble, provider outage) - retries are under way.
  if (conn.provider !== 'tally' && conn.health?.consecutiveFailures > 0) return 'warning';
  return 'connected';
}

// What is still missing before an API connection can run in its mode.
function configuration(conn, def = registry.get(conn.provider)) {
  const missing = [];
  if (!conn.mode) missing.push('a mode (simulated, sandbox or live)');
  else if (!def.modes.includes(conn.mode)) missing.push(`a supported mode (${def.modes.join(', ')})`);
  // When "Connect with ..." fills the account in (Amazon's seller id), the
  // connector's configurationNeeds asks for it only on the typed-in path.
  if (conn.mode && conn.mode !== 'simulated' && def.accountLabel && !conn.external?.account && !def.oauth?.fillsAccount) missing.push(def.accountLabel);
  for (const f of def.credentialFields) {
    if ((f.requiredIn || []).includes(conn.mode) && !conn.credentials?.[f.key]) missing.push(f.label);
  }
  // Connectors with more than one way in (typed-in keys, or "Connect with
  // ..." using StockFlow's own app) say what is missing themselves.
  if (conn.mode && conn.mode !== 'simulated' && typeof def.configurationNeeds === 'function') {
    missing.push(...def.configurationNeeds({ has: (k) => Boolean(conn.credentials?.[k]), mode: conn.mode, account: conn.external?.account }));
  }
  return { ready: missing.length === 0, missing };
}

const webhookUrl = (c) => (c.webhookKey ? `${env.appUrl}/api/webhooks/${c.provider}/${c.webhookKey}` : null);

// Per-task sync state for the screen, without the internal lock time.
function presentSync(sync = {}, now = clock.now()) {
  return Object.fromEntries(Object.entries(sync).map(([task, st]) => {
    const { lockedUntil, ...rest } = st || {};
    return [task, { ...rest, running: Boolean(lockedUntil && new Date(lockedUntil) > now) }];
  }));
}

// Checks the units exist and the user may use them; returns ObjectIds.
async function checkUnits(units, user) {
  const ids = [...new Set(units.map(String))];
  for (const u of ids) assertUnitAccess(user, u);
  const found = await BusinessUnit.countDocuments({ _id: { $in: ids } });
  if (found !== ids.length) throw AppError.notFound('Business unit');
  return ids.map((u) => new mongoose.Types.ObjectId(u));
}

// Safe to send to the browser: hashes and encrypted values are left out,
// credentials are masked.
function present(conn) {
  const c = conn.toObject ? conn.toObject() : { ...conn };
  const credentials = {};
  for (const [k, v] of Object.entries(c.credentials || {})) {
    let plain = '';
    try {
      plain = v ? decrypt(v) : '';
    } catch {
      plain = '';
    }
    credentials[k] = { set: Boolean(v), preview: mask(plain) };
  }
  const bridge = c.bridge || {};
  return {
    _id: c._id,
    provider: c.provider,
    name: c.name,
    units: c.units,
    status: c.status,
    state: liveState(c),
    mode: c.mode || null,
    // Nothing is "live" until it has run against the real system with real
    // credentials; until then the screens say Pending External Configuration.
    pendingExternalConfiguration: c.mode !== 'live' || ['pending_configuration', 'awaiting_bridge'].includes(c.status) || !c.health?.lastSuccessAt,
    enabled: c.enabled,
    settings: c.settings || {},
    credentials,
    external: c.external || {},
    health: c.health || {},
    oauth: c.oauth?.connectedAt || c.oauth?.startedAt
      ? { connectedAt: c.oauth.connectedAt || null, refreshExpiresAt: c.oauth.refreshExpiresAt || null, waiting: Boolean(c.oauth.stateHash) }
      : null,
    bridge: c.provider === 'tally'
      ? {
        paired: Boolean(bridge.tokenHash),
        pairingExpiresAt: bridge.pairingCodeHash ? bridge.pairingExpiresAt : null,
        machineName: bridge.machineName,
        bridgeVersion: bridge.bridgeVersion,
        tallyProduct: bridge.tallyProduct,
        tallyVersion: bridge.tallyVersion,
        tallyReachable: bridge.tallyReachable,
        tallyCompanies: bridge.tallyCompanies || [],
        lastMastersAt: bridge.lastMastersAt,
        lastStockReadAt: bridge.lastStockReadAt,
        pendingCommands: bridge.commands || [],
      }
      : undefined,
    postFrom: c.postFrom,
    ...(c.provider !== 'tally' && registry.has(c.provider) && {
      configuration: configuration(c),
      sync: presentSync(c.sync),
      webhookUrl: registry.supports(c.provider, 'webhooks') ? webhookUrl(c) : null,
      ...(registry.get(c.provider).presentExtra && { extra: registry.get(c.provider).presentExtra(c) }),
    }),
    createdAt: c.createdAt,
    updatedAt: c.updatedAt,
  };
}

async function load(id, provider) {
  if (!mongoose.isValidObjectId(id)) throw AppError.notFound('Connection');
  const conn = await IntegrationConnection.findById(id);
  if (!conn || (provider && conn.provider !== provider)) throw AppError.notFound('Connection');
  return conn;
}

// One line of sync history. Never throws: a failed log write must not undo
// the sync it describes.
async function log(conn, { action, status = 'ok', message, count, details, user }) {
  try {
    await IntegrationLog.create({
      connection: conn._id, provider: conn.provider, action, status, message: message?.slice(0, 500), count, details, user: user?._id, createdAt: clock.now(),
    });
  } catch (err) {
    console.error('[integrations] could not write sync log:', err.message);
  }
}

async function history(conn, { page = 1, limit = 50, status } = {}) {
  const filter = { connection: conn._id };
  if (status) filter.status = status;
  const [items, total] = await Promise.all([
    IntegrationLog.find(filter).sort({ createdAt: -1, _id: -1 }).skip((page - 1) * limit).limit(limit).populate('user', 'name').lean(),
    IntegrationLog.countDocuments(filter),
  ]);
  return { data: items, pagination: { page, limit, total, pages: Math.ceil(total / limit) || 1 } };
}

function markSuccess(conn) {
  const now = clock.now();
  return IntegrationConnection.updateOne({ _id: conn._id }, { $set: { 'health.lastSuccessAt': now, 'health.consecutiveFailures': 0 } });
}

function markFailure(conn, message) {
  return IntegrationConnection.updateOne(
    { _id: conn._id },
    { $set: { 'health.lastErrorAt': clock.now(), 'health.lastError': String(message || '').slice(0, 500) }, $inc: { 'health.consecutiveFailures': 1 } },
  );
}

// Credentials are stored encrypted, one value per key. Empty string removes.
function setCredentials(conn, values) {
  const next = { ...(conn.credentials || {}) };
  for (const [k, v] of Object.entries(values || {})) {
    if (v === undefined) continue;
    if (v === '' || v === null) delete next[k];
    else next[k] = encrypt(String(v));
  }
  conn.credentials = next;
  conn.markModified('credentials');
}

function readCredentials(conn) {
  return Object.fromEntries(Object.entries(conn.credentials || {}).map(([k, v]) => [k, decrypt(v)]));
}

module.exports = {
  OFFLINE_AFTER_MS, liveState, configuration, checkUnits, present, load, log, history, markSuccess, markFailure, setCredentials, readCredentials, webhookUrl,
};
