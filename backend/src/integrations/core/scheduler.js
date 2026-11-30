// When connector tasks run, apart from someone pressing "Sync now":
//
//   - on a timer: every minute we look for connected API connections whose
//     task is due (each task has its own interval, see registry `schedule`,
//     overridable per connection in settings.schedule) and queue it;
//   - on stock changes: inventory rows announce "stock.changed"; we queue a
//     stock push for the connections that sell from that unit, a little
//     later, so a burst of changes becomes one push.
//
// Both only add jobs ('integration.sync'); the job queue runs them, retries
// them and shows them on the Jobs screen. Dedupe keys keep one job per
// connection and task waiting at a time.

const { IntegrationConnection } = require('../../models');
const { runAsSystem } = require('../../security/tenantContext');
const queue = require('../../queues');
const events = require('../../events');
const clock = require('../../utils/clock');
const logger = require('../../utils/logger');
const registry = require('./registry');
const engine = require('./syncEngine');
const webhooks = require('./webhooks');

const SCHEDULED_TASKS = ['items', 'stock_push', 'orders'];
const STOCK_PUSH_DELAY_MS = 15 * 1000;
// One lookup per unit per this long, however many rows change.
const STOCK_EVENT_DEBOUNCE_MS = 5 * 1000;

const dedupeKey = (connId, task) => `integration.sync:${connId}:${task}`;

function apiProviders(capability) {
  return registry.catalogue().filter((p) => p.kind === 'api' && (!capability || p.capabilities.includes(capability))).map((p) => p.id);
}

async function enqueueTask(conn, task, { trigger = 'schedule', delayMs = 0, userId, force } = {}) {
  return queue.enqueue(
    'integration.sync',
    { connectionId: String(conn._id), task, trigger, ...(userId && { userId: String(userId) }), ...(force && { force: true }) },
    { tenant: conn.tenant, runAt: new Date(clock.now().getTime() + delayMs), dedupeKey: dedupeKey(conn._id, task) },
  );
}

function intervalMinutes(conn, def, task) {
  const own = conn.settings?.schedule?.[task];
  return own !== undefined && own !== null ? Number(own) : Number(def.schedule[task] || 0);
}

function switchedOff(conn, def, task) {
  const settings = engine.settingsOf(conn, def);
  return (task === 'stock_push' && settings.stockPushEnabled === false) || (task === 'orders' && settings.orderImportEnabled === false);
}

// Queues every task that is due. Returns how many jobs were added.
async function scheduleDue(now = clock.now()) {
  const providers = apiProviders();
  if (!providers.length) return 0;
  const conns = await runAsSystem(() => IntegrationConnection.find({ provider: { $in: providers }, enabled: true, status: 'connected' })
    .select('tenant provider settings sync units').lean());
  let added = 0;
  for (const conn of conns) {
    const def = registry.get(conn.provider);
    for (const task of SCHEDULED_TASKS) {
      if (!def.capabilities.includes(task) || switchedOff(conn, def, task)) continue;
      const every = intervalMinutes(conn, def, task);
      if (!(every > 0)) continue;
      const last = conn.sync?.[task]?.lastRunAt;
      if (last && now - new Date(last) < every * 60 * 1000) continue;
      if (await queue.isPending(dedupeKey(conn._id, task))) continue;
      // Each enqueue is atomic on its own (dedupe key), so one failing
      // connection must not stop the others from being scheduled this tick.
      try {
        await enqueueTask(conn, task, { trigger: 'schedule' });
        added += 1;
      } catch (err) {
        logger.error(`[integrations] could not schedule ${task} for connection ${conn._id}: ${err.message}`);
      }
    }
  }
  return added;
}

// Connectors with background work of their own (WhatsApp's automations).
const ownJobDefs = () => registry.catalogue().map((p) => registry.get(p.id)).filter((d) => d.scheduleDue);

async function scheduleConnectorJobs(now = clock.now()) {
  let n = 0;
  for (const def of ownJobDefs()) n += (await def.scheduleDue(now)) || 0;
  return n;
}

// ---- stock.changed -> stock push ----
const recent = new Map();

async function onStockChanged({ tenant, unit } = {}) {
  if (!tenant) return;
  const providers = apiProviders('stock_push');
  if (!providers.length) return;
  const k = `${tenant}:${unit || '*'}`;
  const now = Date.now();
  if (recent.get(k) > now - STOCK_EVENT_DEBOUNCE_MS) return;
  recent.set(k, now);
  if (recent.size > 5000) recent.clear();

  const filter = { tenant, provider: { $in: providers }, enabled: true, status: 'connected', ...(unit && { units: unit }) };
  const conns = await runAsSystem(() => IntegrationConnection.find(filter).select('tenant provider settings').lean());
  for (const conn of conns) {
    if (switchedOff(conn, registry.get(conn.provider), 'stock_push')) continue;
    await enqueueTask(conn, 'stock_push', { trigger: 'stock_change', delayMs: STOCK_PUSH_DELAY_MS });
  }
}

// ---- job handlers ----
let subscribed = false;
function registerJobs() {
  queue.register('integration.sync', async (payload) => {
    const result = await engine.runTask(payload.connectionId, payload.task, {
      trigger: payload.trigger || 'schedule',
      force: payload.force,
      user: payload.userId ? { _id: payload.userId } : undefined,
    });
    // e.g. newly matched items get their stock sent straight away.
    if (result?.followUp?.length) {
      const conn = await IntegrationConnection.findById(payload.connectionId).select('tenant').lean();
      for (const task of result.followUp) await enqueueTask(conn, task, { trigger: 'follow_up' });
    }
    return { count: result?.count, message: result?.message, skipped: result?.skipped };
  }, { maxAttempts: 6 });

  queue.register('integration.webhook', async (payload) => webhooks.processInbox(payload.inboxId), { maxAttempts: 8 });
  for (const def of registry.catalogue().map((p) => registry.get(p.id))) def.registerJobs?.();

  if (!subscribed) events.subscribe('stock.changed', onStockChanged);
  subscribed = true;
}

let timer = null;
function start({ everyMs = 60 * 1000 } = {}) {
  if (timer) return;
  const tick = () => Promise.all([scheduleDue(), scheduleConnectorJobs()]).catch((err) => logger.error(`[integrations] scheduling failed: ${err.message}`));
  timer = setInterval(tick, everyMs);
  timer.unref?.();
}

function stop() {
  if (timer) clearInterval(timer);
  timer = null;
}

module.exports = { registerJobs, scheduleDue, scheduleConnectorJobs, onStockChanged, enqueueTask, start, stop, dedupeKey, _recent: recent };
