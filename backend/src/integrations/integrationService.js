// The Integration Control Centre: every connection in one place, and the
// generic set-up flow for API connectors (create -> credentials -> test ->
// sync). Tally keeps its own set-up screens (pairing the bridge) but shows up
// here too.
//
// Credentials are write-only: they go in through setCredentials, are stored
// encrypted, and only ever come back masked (connections.present).

const { IntegrationConnection, IntegrationLog, ExternalItem, ExternalItemLink, WebhookInbox, Warehouse } = require('../models');
const registry = require('./index');
const connections = require('./core/connections');
const items = require('./core/items');
const engine = require('./core/syncEngine');
const scheduler = require('./core/scheduler');
const webhooks = require('./core/webhooks');
const simulator = require('./core/simulator');
const oauth = require('./core/oauth');
const { request: providerRequest } = require('./core/http');
const { withTenant } = require('../security/tenantContext');
const queue = require('../queues');
const audit = require('../services/auditService');
const { assertModule, assertWithinLimit } = require('../billing/entitlementService');
const { randomToken } = require('../security/crypto');
const AppError = require('../utils/AppError');
const clock = require('../utils/clock');

const DAY_MS = 24 * 3600 * 1000;

function apiDef(provider) {
  const def = registry.get(provider);
  if (def.kind !== 'api') {
    throw AppError.badRequest(`${def.label} connections are set up from their own screen (Integrations > ${def.label})`, 'USE_PROVIDER_SCREEN');
  }
  return def;
}

// A different shop (new mode or account) or a disconnect: what we knew about
// the old one - its items, our links to them, the simulated shop - goes.
function forgetShop(conn) {
  return Promise.all([
    ExternalItem.deleteMany({ connection: conn._id }),
    ExternalItemLink.deleteMany({ connection: conn._id }),
    simulator.reset(conn._id),
  ]);
}

async function loadApi(id) {
  const conn = await connections.load(id);
  return { conn, def: apiDef(conn.provider) };
}

// Settings arrive as plain values; only fields the connector declares are
// kept, each checked against its type.
function cleanSettings(def, input = {}) {
  const out = {};
  const fields = new Map(def.settingsFields.map((f) => [f.key, f]));
  for (const [key, value] of Object.entries(input)) {
    if (['stockPushEnabled', 'orderImportEnabled'].includes(key)) {
      if (typeof value !== 'boolean') throw AppError.badRequest(`${key} must be true or false`, 'VALIDATION_ERROR');
      out[key] = value;
      continue;
    }
    if (key === 'schedule') {
      out.schedule = {};
      for (const [task, minutes] of Object.entries(value || {})) {
        if (!def.capabilities.includes(task)) throw AppError.badRequest(`${def.label} has no "${task}" task to schedule`, 'VALIDATION_ERROR');
        const m = Number(minutes);
        if (!Number.isInteger(m) || m < 0 || m > 7 * 24 * 60) throw AppError.badRequest('Schedule minutes must be a whole number from 0 (off) to 10080', 'VALIDATION_ERROR');
        if (m > 0 && m < 5) throw AppError.badRequest('Automatic runs can be at most every 5 minutes', 'VALIDATION_ERROR');
        out.schedule[task] = m;
      }
      continue;
    }
    if (['orderUnit', 'orderWarehouse'].includes(key)) {
      out[key] = value || null;
      continue;
    }
    const f = fields.get(key);
    if (!f) throw AppError.badRequest(`${def.label} has no setting "${key}"`, 'VALIDATION_ERROR');
    if (value === null || value === '') {
      out[key] = null;
    } else if (f.type === 'boolean') {
      if (typeof value !== 'boolean') throw AppError.badRequest(`${f.label} must be true or false`, 'VALIDATION_ERROR');
      out[key] = value;
    } else if (f.type === 'number') {
      const n = Number(value);
      if (!Number.isFinite(n) || (f.min !== undefined && n < f.min) || (f.max !== undefined && n > f.max)) throw AppError.badRequest(`${f.label} is out of range`, 'VALIDATION_ERROR');
      out[key] = n;
    } else if (f.type === 'select') {
      if (!(f.options || []).some((o) => o.value === value)) throw AppError.badRequest(`${f.label} must be one of: ${(f.options || []).map((o) => o.value).join(', ')}`, 'VALIDATION_ERROR');
      out[key] = value;
    } else {
      out[key] = String(value).trim().slice(0, 300);
    }
    if (f.clean && out[key] !== null) {
      try {
        out[key] = f.clean(out[key]);
      } catch (err) {
        throw AppError.badRequest(`${f.label}: ${err.message}`, 'VALIDATION_ERROR');
      }
    }
  }
  return out;
}

// Settings switched off when a connection starts in, or moves to, Live mode,
// so nothing real is changed or sent until someone switches it on.
function offWhenLive(def) {
  if (def.offWhenLive) return def.offWhenLive;
  return [def.capabilities.includes('stock_push') && 'stockPushEnabled', def.capabilities.includes('orders') && 'orderImportEnabled'].filter(Boolean);
}

// Settings as saved: the connector may add what it derives from them
// (WhatsApp notes when dispatch notices were switched on).
function finalSettings(def, next, before = {}) {
  return def.prepareSettings ? def.prepareSettings(next, before, clock.now()) : next;
}

// Orders land in one unit and (optionally) one warehouse of the connection.
async function checkOrderTarget(conn, settings) {
  const unit = settings.orderUnit;
  if (unit && !conn.units.map(String).includes(String(unit))) throw AppError.badRequest('Orders can only go to one of the connection\'s units', 'UNIT_MISMATCH');
  if (settings.orderWarehouse) {
    const wh = await Warehouse.findById(settings.orderWarehouse).select('unit active kind').lean();
    const target = String(unit || conn.units[0]);
    if (!wh || String(wh.unit) !== target || wh.active === false || wh.kind === 'job_worker') throw AppError.badRequest('That warehouse is not an active warehouse of the order unit', 'INVALID_WAREHOUSE');
  }
}

// After anything that could fix (or break) the set-up, check it in the
// background so the screen shows the result within seconds.
async function queueTest(conn, user) {
  if (!connections.configuration(conn).ready || !conn.enabled) return false;
  await scheduler.enqueueTask(conn, 'test', { trigger: 'setup', userId: user?._id });
  return true;
}

// ------------------------------------------------------------------ reading

function providers() {
  return registry.catalogue();
}

// Everything on the Control Centre's first screen.
async function overview() {
  const conns = await IntegrationConnection.find({}).sort({ provider: 1, createdAt: 1 }).populate('units', 'code name');
  const since = new Date(clock.now().getTime() - DAY_MS);
  const ids = conns.map((c) => c._id);
  const [failedWebhooks, mapped, problems] = await Promise.all([
    WebhookInbox.aggregate([{ $match: { connection: { $in: ids }, status: 'failed' } }, { $group: { _id: '$connection', n: { $sum: 1 } } }]),
    ExternalItemLink.aggregate([{ $match: { connection: { $in: ids } } }, { $group: { _id: '$connection', n: { $sum: 1 }, pushErrors: { $sum: { $cond: [{ $ifNull: ['$pushError', false] }, 1, 0] } } } }]),
    IntegrationLog.aggregate([
      { $match: { connection: { $in: ids }, createdAt: { $gte: since }, status: { $in: ['warning', 'error'] } } },
      { $group: { _id: '$connection', n: { $sum: 1 } } },
    ]),
  ]);
  const by = (rows) => new Map(rows.map((r) => [String(r._id), r]));
  const fw = by(failedWebhooks);
  const mp = by(mapped);
  const pb = by(problems);
  const data = conns.map((c) => ({
    ...connections.present(c),
    units: c.units,
    stats: {
      mappedItems: mp.get(String(c._id))?.n || 0,
      pushErrors: mp.get(String(c._id))?.pushErrors || 0,
      failedWebhooks: fw.get(String(c._id))?.n || 0,
      problems24h: pb.get(String(c._id))?.n || 0,
    },
  }));
  const states = data.reduce((acc, c) => ({ ...acc, [c.state]: (acc[c.state] || 0) + 1 }), {});
  return { connections: data, totals: { connections: data.length, states, pendingExternalConfiguration: data.filter((c) => c.pendingExternalConfiguration && c.enabled).length } };
}

async function get(id) {
  const conn = await connections.load(id);
  return connections.present(conn);
}

// ------------------------------------------------------------------ set-up

async function create({ provider, name, units, mode, account, settings }, user) {
  const def = apiDef(provider);
  if (mode && !def.modes.includes(mode)) throw AppError.badRequest(`${def.label} supports ${def.modes.join(', ')}`, 'UNSUPPORTED_MODE');
  if (def.module) await assertModule(def.module);
  const unitIds = await connections.checkUnits(units, user);
  await assertWithinLimit('connectors');
  const conn = new IntegrationConnection({
    provider,
    name,
    units: unitIds,
    status: 'pending_configuration',
    mode: mode || def.modes[0],
    settings: { ...def.defaultSettings, ...cleanSettings(def, settings) },
    external: { account: account || undefined },
    webhookKey: def.capabilities.includes('webhooks') ? randomToken(24) : undefined,
    createdBy: user?._id,
  });
  // A live connection starts with nothing being sent or taken in, so nobody
  // overwrites a real shop's stock or messages real customers by accident.
  if (conn.mode === 'live') for (const key of offWhenLive(def)) conn.settings[key] = false;
  conn.settings = finalSettings(def, conn.settings);
  await checkOrderTarget(conn, conn.settings);
  await conn.save();
  await audit.record({ user, action: 'integration.create', entity: 'IntegrationConnection', entityId: conn._id, summary: `${def.label} connection "${name}" created (${conn.mode})` });
  await connections.log(conn, { action: 'created', message: `Connection created in ${conn.mode} mode`, user });
  const testing = await queueTest(conn, user);
  return { ...connections.present(conn), testQueued: testing };
}

async function update(id, body, user) {
  const { conn, def } = await loadApi(id);
  const changes = [];
  if (body.name !== undefined && body.name !== conn.name) { conn.name = body.name; changes.push('name'); }
  if (body.units) {
    conn.units = await connections.checkUnits(body.units, user);
    changes.push('units');
  }
  const accountChanged = body.account !== undefined && (body.account || undefined) !== conn.external?.account;
  const modeChanged = body.mode !== undefined && body.mode !== conn.mode;
  if (modeChanged && !def.modes.includes(body.mode)) throw AppError.badRequest(`${def.label} supports ${def.modes.join(', ')}`, 'UNSUPPORTED_MODE');
  let newSettings = conn.settings || {};
  if (body.settings) {
    newSettings = { ...newSettings, ...cleanSettings(def, body.settings) };
    changes.push('settings');
  }
  if (modeChanged || accountChanged) {
    // A different mode or account is a different shop: its items, stock
    // figures and order positions mean nothing here any more.
    await forgetShop(conn);
    conn.cursors = {};
    conn.sync = {};
    conn.markModified('cursors');
    conn.markModified('sync');
    conn.status = 'pending_configuration';
    conn.health = { consecutiveFailures: 0 };
    if (modeChanged) {
      conn.mode = body.mode;
      changes.push(`mode ${body.mode}`);
      if (body.mode === 'live') {
        for (const key of offWhenLive(def)) if (body.settings?.[key] === undefined) newSettings[key] = false;
      }
    }
    if (accountChanged) {
      conn.external = { ...(conn.external || {}), account: body.account || undefined };
      changes.push('account');
    }
  }
  if (body.enabled !== undefined && body.enabled !== conn.enabled) {
    if (body.enabled) await assertWithinLimit('connectors');
    conn.enabled = body.enabled;
    if (body.enabled && conn.status === 'disabled') conn.status = 'pending_configuration';
    // Disconnecting threw the webhook address away; switching back on needs a new one.
    if (body.enabled && !conn.webhookKey && def.capabilities.includes('webhooks')) conn.webhookKey = randomToken(24);
    changes.push(body.enabled ? 'switched on' : 'switched off');
  }
  newSettings = finalSettings(def, newSettings, conn.settings || {});
  await checkOrderTarget(conn, newSettings);
  conn.settings = newSettings;
  conn.markModified('settings');
  await conn.save();
  if (changes.length) {
    await audit.record({ user, action: 'integration.update', entity: 'IntegrationConnection', entityId: conn._id, summary: `${def.label} "${conn.name}": ${changes.join(', ')}` });
    await connections.log(conn, { action: 'settings', message: `Changed: ${changes.join(', ')}`, user });
  }
  if (modeChanged || accountChanged || body.enabled) await queueTest(conn, user);
  return connections.present(conn);
}

// values: { key: 'new value' | '' (remove) }. Unknown keys are refused.
async function setCredentials(id, values, user) {
  const { conn, def } = await loadApi(id);
  const allowed = new Set(def.credentialFields.map((f) => f.key));
  const unknown = Object.keys(values).filter((k) => !allowed.has(k));
  if (unknown.length) throw AppError.badRequest(`${def.label} has no credential called ${unknown.join(', ')}`, 'VALIDATION_ERROR');
  connections.setCredentials(conn, values);
  // New credentials deserve a fresh check; an "error" from the old ones no
  // longer applies.
  if (conn.status === 'error' || conn.status === 'connected') conn.status = 'pending_configuration';
  conn.health = { ...(conn.health?.toObject?.() || conn.health || {}), consecutiveFailures: 0, lastError: undefined };
  await conn.save();
  const changed = Object.keys(values);
  await audit.record({ user, action: 'integration.credentials', entity: 'IntegrationConnection', entityId: conn._id, summary: `${def.label} "${conn.name}": credentials updated (${changed.join(', ')})` });
  await connections.log(conn, { action: 'credentials', message: `Credentials updated: ${changed.join(', ')}`, user });
  const testing = await queueTest(conn, user);
  return { ...connections.present(conn), testQueued: testing };
}

// "Sync now" / "Test connection": runs straight away so the person sees the
// result. The same work also runs on the schedule through the job queue.
async function runNow(id, { task, force }, user) {
  await loadApi(id);
  const result = await engine.runTask(id, task, { user, trigger: 'manual', force });
  if (result.followUp?.length) {
    const conn = await connections.load(id);
    for (const t of result.followUp) await scheduler.enqueueTask(conn, t, { trigger: 'follow_up' });
  }
  return { task, ...result, connection: connections.present(await connections.load(id)) };
}

// Switches the connection off for good. Sync history, orders and webhook
// records stay; credentials, items and links go.
async function remove(id, user) {
  const { conn, def } = await loadApi(id);
  await forgetShop(conn);
  conn.enabled = false;
  conn.status = 'disabled';
  conn.credentials = {};
  conn.markModified('credentials');
  conn.webhookKey = undefined;
  conn.oauth = undefined;
  await conn.save();
  await audit.record({ user, action: 'integration.remove', entity: 'IntegrationConnection', entityId: conn._id, summary: `${def.label} connection "${conn.name}" disconnected` });
  await connections.log(conn, { action: 'removed', message: 'Disconnected; credentials deleted', user });
  return { removed: true };
}

// A new webhook address, e.g. after the old one leaked. The provider must be
// told the new address (done automatically by connectors that register
// their own webhooks).
async function rotateWebhook(id, user) {
  const { conn, def } = await loadApi(id);
  if (!def.capabilities.includes('webhooks')) throw AppError.badRequest(`${def.label} does not use webhooks`, 'NOT_SUPPORTED');
  conn.webhookKey = randomToken(24);
  await conn.save();
  await audit.record({ user, action: 'integration.webhook.rotate', entity: 'IntegrationConnection', entityId: conn._id, summary: `${def.label} "${conn.name}": new webhook address` });
  return connections.present(conn);
}

// ------------------------------------------------------------------ details

async function history(id, query) {
  return connections.history(await connections.load(id), query);
}

async function itemMap(id, query, user) {
  return items.itemMap((await loadApi(id)).conn, query, user);
}

async function externalItems(id, query) {
  return items.externalItems((await loadApi(id)).conn, query);
}

async function setLink(id, body, user) {
  const { conn, def } = await loadApi(id);
  const res = await items.setLink(conn, body, user);
  if (res.link && def.capabilities.includes('stock_push')) await scheduler.enqueueTask(conn, 'stock_push', { trigger: 'mapping', delayMs: 5000 });
  return res;
}

async function autoMatch(id, user) {
  const { conn, def } = await loadApi(id);
  const matched = await items.autoMatch(conn, user);
  await connections.log(conn, { action: 'auto_match', message: `${matched} item${matched === 1 ? '' : 's'} matched automatically`, count: matched, user });
  if (matched && def.capabilities.includes('stock_push')) await scheduler.enqueueTask(conn, 'stock_push', { trigger: 'mapping' });
  return { matched };
}

async function listWebhooks(id, query) {
  return webhooks.list((await loadApi(id)).conn, query);
}

async function retryWebhook(id, inboxId, user) {
  return webhooks.retry((await loadApi(id)).conn, inboxId, user);
}

// This connection's background jobs (newest first), for the Activity tab.
async function jobs(id, tenant) {
  const conn = await connections.load(id);
  const { items: list } = await queue.listForTenant(tenant, { type: 'integration.sync', limit: 50, payload: { connectionId: String(conn._id) } });
  return list.map((j) => ({ _id: j._id, task: j.payload.task, trigger: j.payload.trigger, state: j.state, attempts: j.attempts, maxAttempts: j.maxAttempts, runAt: j.runAt, lastError: j.lastError, result: j.result, createdAt: j.createdAt, finishedAt: j.finishedAt }));
}

// ------------------------------------------------------------------ simulated mode

async function loadSimulated(id) {
  const { conn, def } = await loadApi(id);
  if (!def.simulator) throw AppError.badRequest(`${def.label} has no simulator`, 'NOT_SUPPORTED');
  if (conn.mode !== 'simulated') throw AppError.conflict('The simulator is only used in Simulated mode', 'SIMULATED_ONLY');
  return { conn, def };
}

async function simulatorView(id) {
  const { conn, def } = await loadSimulated(id);
  return simulator.view(conn._id, def);
}

// Makes something happen on the simulated shop (a new order, a shipment...)
// and delivers it the way the real shop would: a signed webhook through the
// public receiver when the connector has webhooks, else the next order fetch.
async function simulate(id, event, user) {
  const { conn, def } = await loadSimulated(id);
  if (!conn.enabled) throw AppError.conflict('This connection is switched off', 'CONNECTION_DISABLED');
  const happened = await simulator.simulate(conn._id, event, def);
  let delivered = null;
  let receipt;
  if (happened.order) {
    if (def.capabilities.includes('webhooks') && conn.webhookKey) {
      receipt = await webhooks.receive({ provider: conn.provider, key: conn.webhookKey, ...simulator.webhookRequest(conn._id, happened, def) });
      delivered = 'webhook';
    } else {
      delivered = 'next_fetch';
    }
  }
  const what = happened.order ? `${happened.topic} ${happened.order.externalOrderId}` : `${happened.topic} ${happened.listing.externalId}`;
  await connections.log(conn, { action: 'simulator', message: `Simulated ${def.label}: ${what}${delivered === 'webhook' ? ' (sent as a webhook)' : ''}`, user });
  return { ...happened, delivered, receipt };
}

// ------------------------------------------------------------------ "Connect with ..." (OAuth)
// See core/oauth.js for the whole flow.

// Step 1: an admin presses the button. Returns the address the browser opens.
async function oauthStart(id, user) {
  const { conn, def } = await loadApi(id);
  if (!conn.enabled) throw AppError.conflict('This connection is switched off', 'CONNECTION_DISABLED');
  oauth.assertReady(def, conn.mode);
  const { state, stateHash } = oauth.newState(conn);
  // Built once now so a missing shop domain etc. is reported on the screen,
  // not after a trip to the provider.
  def.oauth.authorizeUrl({ state, redirectUri: oauth.redirectUri(def.id), mode: conn.mode, account: conn.external?.account, settings: conn.settings || {} });
  const before = conn.oauth?.toObject?.() || conn.oauth || {};
  conn.oauth = { ...before, stateHash, startedAt: clock.now(), startedBy: user._id };
  await conn.save();
  await connections.log(conn, { action: 'oauth', message: `Sent to ${def.label} to approve StockFlow`, user });
  // The controller also puts the state in a cookie on this (logged-in) answer,
  // which ties the rest of the trip to the admin's own browser.
  return { url: oauth.beginUrl(def.id, state), state };
}

// Step 2: the browser arrives with the state; returns the consent page.
async function oauthBegin(provider, state, cookieState) {
  const { conn, problem: invalid } = await oauth.findPending(provider, state);
  const problem = invalid || oauth.browserProblem(state, cookieState);
  if (problem) throw Object.assign(AppError.badRequest(problem, 'OAUTH_STATE_INVALID'), { connectionId: conn?._id });
  const def = registry.get(provider);
  return { connectionId: conn._id, url: def.oauth.authorizeUrl({ state, redirectUri: oauth.redirectUri(provider), mode: conn.mode, account: conn.external?.account, settings: conn.settings || {} }) };
}

// Amazon only: its log-in hop, answered with our state from the cookie.
async function oauthLogin(provider, query, state) {
  const def = registry.has(provider) ? registry.get(provider) : null;
  if (!def?.oauth?.loginStep) throw AppError.notFound('Page');
  const { conn, problem } = await oauth.findPending(provider, state);
  if (problem) throw Object.assign(AppError.badRequest(state ? problem : `Start from StockFlow: open the ${def.label} connection and press "${def.oauth.label}".`, 'OAUTH_STATE_INVALID'), { connectionId: conn?._id });
  return { connectionId: conn._id, url: def.oauth.loginStep({ query, state, redirectUri: oauth.redirectUri(provider), mode: conn.mode }) };
}

// Last step: the provider sends the browser back. Never throws - returns
// { connectionId, problem } for the redirect to the screen.
async function oauthFinish(provider, query, cookieState) {
  const { conn, problem: invalid } = await oauth.findPending(provider, query.state);
  if (!conn) return { connectionId: null, problem: invalid };
  // Another browser than the one that pressed the button (for example a
  // consent link someone was sent) must not attach its store here. The
  // state stays usable for the admin's own browser.
  const problem = invalid || oauth.browserProblem(query.state, cookieState);
  return withTenant(conn.tenant, async () => {
    const def = registry.get(provider);
    const user = conn.oauth?.startedBy ? { _id: conn.oauth.startedBy } : undefined;
    if (problem) {
      await connections.log(conn, { action: 'oauth', status: 'warning', message: `Authorisation refused: ${problem}` });
      return { connectionId: conn._id, problem };
    }
    // One use only, whatever happens next.
    conn.oauth.stateHash = undefined;
    await conn.save();
    const fail = async (reason) => {
      await connections.log(conn, { action: 'oauth', status: 'error', message: `${def.oauth.label} failed: ${reason}`, user });
      return { connectionId: conn._id, problem: reason };
    };
    if (query.error) return fail(`${def.label} said: ${query.error_description || query.error}`);
    let result;
    try {
      result = await def.oauth.exchange({ query, redirectUri: oauth.redirectUri(provider), mode: conn.mode, account: conn.external?.account, http: providerRequest });
    } catch (err) {
      return fail(err.message);
    }
    if (result.account && conn.external?.account && result.account !== conn.external.account) await forgetShop(conn);
    if (result.account) conn.external = { ...(conn.external?.toObject?.() || conn.external || {}), account: result.account };
    connections.setCredentials(conn, result.credentials);
    conn.oauth = { connectedAt: clock.now(), connectedBy: conn.oauth?.startedBy, refreshExpiresAt: result.refreshExpiresAt || undefined };
    if (conn.status === 'error' || conn.status === 'connected') conn.status = 'pending_configuration';
    conn.health = { ...(conn.health?.toObject?.() || conn.health || {}), consecutiveFailures: 0, lastError: undefined };
    await conn.save();
    await audit.record({ user, action: 'integration.credentials', entity: 'IntegrationConnection', entityId: conn._id, summary: `${def.label} "${conn.name}": connected through ${def.label}'s consent screen` });
    await connections.log(conn, { action: 'oauth', message: `${def.label} approved StockFlow${result.account ? ` for ${result.account}` : ''}`, user });
    await queueTest(conn, user);
    return { connectionId: conn._id, problem: null };
  });
}

module.exports = {
  oauthStart,
  oauthBegin,
  oauthLogin,
  oauthFinish,
  simulatorView,
  simulate,
  providers, overview, get, create, update, setCredentials, runNow, remove, rotateWebhook,
  history, itemMap, externalItems, setLink, autoMatch, listWebhooks, retryWebhook, jobs, cleanSettings,
};
