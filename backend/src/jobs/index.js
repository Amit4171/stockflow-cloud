// Registers every background job type with the queue, and the small
// scheduler that adds the regular ones (nightly stock check).
//
// Connector work (integration.sync, integration.webhook) is registered by
// integrations/core/scheduler.js, which also queues it on a timer and when
// stock changes.

const queue = require('../queues');
const clock = require('../utils/clock');
const logger = require('../utils/logger');
const { Tenant } = require('../models');
const { runAsSystem } = require('../security/tenantContext');
const reconciliation = require('../inventory/reconciliationService');
const imports = require('../inventory/importService');
require('../integrations');
const integrationScheduler = require('../integrations/core/scheduler');

function registerAll() {
  // Nightly stock check per company. Read-only: it records differences, a
  // person decides whether to fix them.
  queue.register('inventory.reconcile', async (payload) => {
    const run = await reconciliation.runCheck({ unit: payload.unit, trigger: 'scheduled' });
    return { runId: String(run._id), rowsChecked: run.rowsChecked, issues: run.issues.length };
  }, { maxAttempts: 3 });

  // Big stock files are applied here instead of inside the upload request.
  // Each row is applied exactly once, so a retry just carries on.
  queue.register('import.apply', async (payload) => {
    const user = payload.userId ? { _id: payload.userId } : undefined;
    return imports.applyImport(payload.importId, user);
  }, { maxAttempts: 5 });

  integrationScheduler.registerJobs();
}

// Next 02:00 India time (20:30 UTC), when nobody is entering stock.
function nextNightlyRun(now = clock.now()) {
  const next = new Date(now);
  next.setUTCHours(20, 30, 0, 0);
  if (next <= now) next.setUTCDate(next.getUTCDate() + 1);
  return next;
}

// Makes sure every active company has its next nightly check waiting.
// The dedupe key means calling this every hour adds nothing new.
async function scheduleNightly() {
  const tenants = await runAsSystem(() => Tenant.find({ active: true }).select('_id').lean());
  const runAt = nextNightlyRun();
  let queued = 0;
  // One company failing to queue must not stop the rest; the dedupe key makes
  // the next hourly tick retry it without adding duplicates.
  for (const t of tenants) {
    try {
      await queue.enqueue('inventory.reconcile', {}, { tenant: t._id, runAt, dedupeKey: `inventory.reconcile:${t._id}` });
      queued += 1;
    } catch (err) {
      logger.error(`[jobs] could not schedule the nightly check for company ${t._id}: ${err.message}`);
    }
  }
  return queued;
}

let timer = null;
function startScheduler({ everyMs = 60 * 60 * 1000 } = {}) {
  if (timer) return;
  const tick = () => scheduleNightly().catch((err) => console.error('[jobs] scheduling failed:', err.message));
  tick();
  timer = setInterval(tick, everyMs);
  timer.unref?.();
  integrationScheduler.start();
}
function stopScheduler() {
  if (timer) clearInterval(timer);
  timer = null;
  integrationScheduler.stop();
}

module.exports = { registerAll, scheduleNightly, nextNightlyRun, startScheduler, stopScheduler };
