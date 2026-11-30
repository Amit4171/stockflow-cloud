// Runs connector tasks for API connectors (Shopify, Amazon, Flipkart,
// WhatsApp) the same way every time:
//
//   1. checks the connection is switched on and fully configured
//   2. takes a per-task lock, so a scheduled run and a "Sync now" press never
//      overlap (the lock expires by itself if a server dies mid-run)
//   3. builds the provider client with decrypted credentials
//   4. runs the task, then records the outcome on the connection
//      (sync.<task>, health) and as one line of sync history
//
// Failures are re-thrown so the job queue can retry them with growing waits;
// auth failures mark the connection "error" and are not retried.
//
// Tasks:
//   test        - can we reach the provider with these credentials?
//   items       - read their item list, save it, match it to our items
//   stock_push  - tell them how much of each mapped item can be sold
//   orders      - fetch new and changed orders and apply them to stock

const { IntegrationConnection, ExternalItem, ExternalItemLink } = require('../../models');
const availability = require('../../inventory/availabilityService');
const AppError = require('../../utils/AppError');
const clock = require('../../utils/clock');
const { request } = require('./http');
const registry = require('./registry');
const connections = require('./connections');
const items = require('./items');
const { applyOrder } = require('./orderSync');

const TASKS = ['test', 'items', 'stock_push', 'orders'];
const LOCK_MS = 10 * 60 * 1000;
// A failed order is fetched again on the next run (it may only need an item
// mapped), but not forever: after this long the cursor moves past it.
const ORDER_RETRY_WINDOW_MS = 3 * 24 * 3600 * 1000;
const DEFAULT_ORDER_LOOKBACK_HOURS = 48;

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

function permanent(err) {
  err.permanent = true;
  return err;
}

function settingsOf(conn, def) {
  return { ...def.defaultSettings, ...(conn.settings || {}) };
}

function buildClient(conn, def) {
  return def.createClient({
    connectionId: String(conn._id),
    tenant: String(conn.tenant),
    mode: conn.mode,
    account: conn.external?.account,
    settings: settingsOf(conn, def),
    credentials: connections.readCredentials(conn),
    cursors: conn.cursors || {},
    // Where the provider should send webhooks (null without the capability).
    webhookUrl: def.capabilities.includes('webhooks') ? connections.webhookUrl(conn) : null,
    http: request,
    now: () => clock.now(),
  });
}

// Returns the start time when the lock was taken, null when the task is
// already running.
async function acquire(conn, task) {
  const now = clock.now();
  const lock = `sync.${task}.lockedUntil`;
  const res = await IntegrationConnection.updateOne(
    { _id: conn._id, $or: [{ [lock]: { $exists: false } }, { [lock]: null }, { [lock]: { $lt: now } }] },
    { $set: { [lock]: new Date(now.getTime() + LOCK_MS), [`sync.${task}.lastRunAt`]: now } },
  );
  return res.modifiedCount === 1 ? now : null;
}

// ------------------------------------------------------------------ tasks

const run = {
  // Connectors that register their own webhooks (Shopify) do it here, so a
  // passing test also means events will arrive at the current address.
  async test({ conn, def, client }) {
    const res = (await client.testConnection()) || {};
    let message = res.message || `${def.label} answered${res.account ? ` for ${res.account}` : ''}`;
    const details = { ...(res.details || {}) };
    const url = def.capabilities.includes('webhooks') ? connections.webhookUrl(conn) : null;
    if (client.registerWebhooks && url) {
      const hooks = await client.registerWebhooks(url);
      details.webhooks = hooks;
      message += `; webhooks: ${hooks.created} added, ${hooks.existing} already in place${hooks.removed ? `, ${hooks.removed} old removed` : ''}`;
    }
    if (def.afterTest) {
      const more = (await def.afterTest({ conn, def, client })) || {};
      if (more.message) message += `; ${more.message}`;
      Object.assign(details, more.details);
    }
    return { count: 0, message, details };
  },

  async items({ conn, def, client }) {
    const list = await client.fetchItems(def.itemLookup === 'by_sku' ? { skus: await items.candidateSkus(conn) } : {});
    const saved = await items.saveExternalItems(conn, list, { complete: true });
    const matched = await items.autoMatch(conn);
    return {
      count: list.length,
      message: `${plural(list.length, 'item')} read from ${def.label}; ${matched} matched automatically${saved.removed ? `; ${saved.removed} no longer listed` : ''}`,
      details: { matched, removed: saved.removed },
      followUp: matched && def.capabilities.includes('stock_push') ? ['stock_push'] : [],
    };
  },

  // Figures come from the Channel stock rules (availabilityService), summed
  // over the connection's units: physical - reserved - blocked - safety stock
  // - company buffer, then this channel's share. Rounded down to whole units.
  async stock_push({ conn, def, client, force }) {
    const links = await ExternalItemLink.find({ connection: conn._id }).populate('product', 'code catalogKey active').lean();
    const byExternal = new Map();
    for (const l of links) if (!byExternal.has(l.externalId) || !byExternal.get(l.externalId).product?.catalogKey) byExternal.set(l.externalId, l);
    const keys = [...new Set([...byExternal.values()].map((l) => l.product?.catalogKey).filter(Boolean))];
    const rows = keys.length ? await availability.channelStock({ channel: def.allocationChannel, unit: conn.units, skus: keys }) : [];
    const offered = new Map(rows.map((r) => [r.sku, Math.max(0, Math.floor(r.offered + 1e-9))]));

    const updates = [];
    const noSku = [];
    let unchanged = 0;
    for (const [externalId, link] of byExternal) {
      if (!link.product?.catalogKey) {
        noSku.push(externalId);
        continue;
      }
      const quantity = link.product.active === false ? 0 : (offered.get(link.product.catalogKey) ?? 0);
      if (!force && !link.pushError && link.lastPushedQty === quantity) {
        unchanged += 1;
        continue;
      }
      updates.push({ externalId, sku: link.product.catalogKey, quantity });
    }
    if (noSku.length) {
      await ExternalItemLink.updateMany(
        { connection: conn._id, externalId: { $in: noSku } },
        { $set: { pushError: 'The StockFlow item has no company SKU, so its channel stock cannot be worked out', pushErrorAt: clock.now() } },
      );
    }

    // What the connector saved about each listing when it read the item list
    // (Shopify inventory item id, Amazon product type, Flipkart product id).
    const metaOf = new Map();
    if (updates.length) {
      const ext = await ExternalItem.find({ connection: conn._id, externalId: { $in: updates.map((u) => u.externalId) } }).select('externalId meta').lean();
      for (const e of ext) metaOf.set(e.externalId, e.meta || {});
    }
    let sent = 0;
    const refused = [];
    const size = def.pushBatchSize || 50;
    for (let i = 0; i < updates.length; i += size) {
      const batch = updates.slice(i, i + size).map((u) => ({ ...u, meta: metaOf.get(u.externalId) || {} }));
      const results = (await client.pushStock(batch)) || batch.map((u) => ({ externalId: u.externalId, ok: true }));
      const resultOf = new Map(results.map((r) => [r.externalId, r]));
      const now = clock.now();
      const ops = batch.map((u) => {
        const r = resultOf.get(u.externalId) || { ok: false, error: 'No answer for this item' };
        if (r.ok) sent += 1;
        else refused.push({ externalId: u.externalId, sku: u.sku, error: r.error });
        return {
          updateMany: {
            filter: { connection: conn._id, externalId: u.externalId },
            update: r.ok
              ? { $set: { lastPushedQty: u.quantity, lastPushedAt: now }, $unset: { pushError: 1, pushErrorAt: 1 } }
              : { $set: { pushError: String(r.error || 'Refused').slice(0, 300), pushErrorAt: now } },
          },
        };
      });
      if (ops.length) await ExternalItemLink.bulkWrite(ops, { ordered: false });
    }
    const parts = [`${plural(sent, 'stock figure')} sent to ${def.label}`];
    if (unchanged) parts.push(`${unchanged} unchanged`);
    if (refused.length) parts.push(`${refused.length} refused`);
    if (noSku.length) parts.push(`${noSku.length} without a company SKU`);
    return {
      count: sent,
      message: parts.join('; '),
      warning: refused.length > 0 || noSku.length > 0,
      details: { sent, unchanged, refused: refused.slice(0, 20), noSku: noSku.slice(0, 20) },
    };
  },

  async orders({ conn, def, client }) {
    const lookback = (def.initialOrderLookbackHours || DEFAULT_ORDER_LOOKBACK_HOURS) * 3600 * 1000;
    const since = conn.cursors?.ordersUpdatedAfter ? new Date(conn.cursors.ordersUpdatedAfter) : new Date(clock.now().getTime() - lookback);
    const { orders = [], cursor } = (await client.fetchOrders({ since })) || {};
    const counts = {};
    const problems = [];
    let retryFrom = null;
    for (const o of orders) {
      try {
        const res = await applyOrder(conn, o);
        counts[res.outcome] = (counts[res.outcome] || 0) + 1;
        if (res.note) problems.push({ externalOrderId: o.externalOrderId, message: res.note });
      } catch (err) {
        // Anything that isn't a known business rule (database down, a bug)
        // stops the run without moving the cursor, so nothing is skipped.
        if (!(err instanceof AppError)) throw err;
        counts.failed = (counts.failed || 0) + 1;
        problems.push({ externalOrderId: o.externalOrderId, code: err.code, message: err.message });
        const at = o.updatedAt ? new Date(o.updatedAt) : null;
        if (at && clock.now() - at < ORDER_RETRY_WINDOW_MS && (!retryFrom || at < retryFrom)) retryFrom = at;
      }
    }
    let next = cursor ? new Date(cursor) : null;
    if (retryFrom && next && retryFrom <= next) next = new Date(retryFrom.getTime() - 1);
    if (next && (!conn.cursors?.ordersUpdatedAfter || next > new Date(conn.cursors.ordersUpdatedAfter) || retryFrom)) {
      await IntegrationConnection.updateOne({ _id: conn._id }, { $set: { 'cursors.ordersUpdatedAfter': next } });
    }
    const summary = Object.entries(counts).map(([k, n]) => `${n} ${k.replace('_', ' ')}`).join(', ');
    return {
      count: orders.length,
      message: `${plural(orders.length, 'order')} checked on ${def.label}${summary ? ` (${summary})` : ''}`,
      warning: problems.length > 0,
      details: { counts, problems: problems.slice(0, 20), since, cursor: next },
    };
  },
};

// ------------------------------------------------------------------ runner

// Throws AppErrors for "can't run" (switched off, not configured, task not
// supported) and the provider's error when the run itself fails.
async function runTask(id, task, { user, trigger = 'manual', force = false } = {}) {
  if (!TASKS.includes(task)) throw AppError.badRequest(`Unknown task "${task}"`, 'UNKNOWN_TASK');
  const conn = await connections.load(id);
  const def = registry.get(conn.provider);
  if (def.kind !== 'api') throw AppError.badRequest(`${def.label} is synced by its own bridge, not by this engine`, 'NOT_SUPPORTED');
  if (task !== 'test' && !def.capabilities.includes(task)) throw permanent(AppError.badRequest(`${def.label} does not support "${task}"`, 'NOT_SUPPORTED'));
  if (!conn.enabled || conn.status === 'disabled') throw permanent(AppError.conflict('This connection is switched off', 'CONNECTION_DISABLED'));
  const cfg = connections.configuration(conn, def);
  if (!cfg.ready) throw permanent(AppError.conflict(`Add ${cfg.missing.join(', ')} first`, 'PENDING_CONFIGURATION', { missing: cfg.missing }));
  const settings = settingsOf(conn, def);
  if (task === 'stock_push' && settings.stockPushEnabled === false) {
    throw permanent(AppError.conflict(`Stock updates to ${def.label} are switched off for this connection`, 'STOCK_PUSH_OFF'));
  }
  if (task === 'orders' && settings.orderImportEnabled === false) {
    throw permanent(AppError.conflict(`Order import from ${def.label} is switched off for this connection`, 'ORDER_IMPORT_OFF'));
  }
  const startedAt = await acquire(conn, task);
  if (!startedAt) return { skipped: true, message: 'Already running - try again in a minute' };

  const started = Date.now();
  try {
    const client = buildClient(conn, def);
    const result = await run[task]({ conn, def, client, user, force });
    const now = clock.now();
    await IntegrationConnection.updateOne({ _id: conn._id }, {
      $set: {
        [`sync.${task}`]: { lastRunAt: startedAt, lastOkAt: now, lastCount: result.count, lastMessage: result.message, lastDurationMs: Date.now() - started },
        'health.lastSeenAt': now,
        'health.lastSuccessAt': now,
        'health.consecutiveFailures': 0,
        ...(['error', 'pending_configuration'].includes(conn.status) && { status: 'connected' }),
      },
    });
    await connections.log(conn, {
      action: task,
      status: result.warning ? 'warning' : 'ok',
      message: result.message,
      count: result.count,
      details: { ...result.details, trigger, durationMs: Date.now() - started },
      user,
    });
    return result;
  } catch (err) {
    const now = clock.now();
    const message = String(err.message || err).slice(0, 500);
    await IntegrationConnection.updateOne({ _id: conn._id }, {
      $set: {
        [`sync.${task}.lastError`]: message,
        [`sync.${task}.lastErrorAt`]: now,
        'health.lastErrorAt': now,
        'health.lastError': message,
        ...(err.auth && { status: 'error' }),
      },
      $unset: { [`sync.${task}.lockedUntil`]: 1 },
      $inc: { 'health.consecutiveFailures': 1 },
    });
    await connections.log(conn, { action: task, status: 'error', message, details: { code: err.code, trigger, retryable: Boolean(err.retryable) }, user });
    throw err;
  }
}

module.exports = { TASKS, runTask, buildClient, settingsOf };
