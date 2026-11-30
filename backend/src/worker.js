// Background worker entry point (Stage 11): the job queue, its schedulers
// (nightly stock checks, channel syncs, WhatsApp automations) and the
// reminder emails, without the HTTP server.
//
// By default the API process runs all of this itself (JOB_WORKER=true), which
// is right for one server. When you run more than one API server, run this
// once (`npm run worker`) and set JOB_WORKER=false and AUTO_REMINDERS=false on
// the API servers, so that schedules are not checked twice and the API stays
// responsive during big imports or syncs. Running two workers is safe (jobs
// are claimed atomically and schedules are deduplicated), just wasteful.
//
// Migrations are left to the API (or `npm run migrate`); the worker waits
// for none and never seeds.

const env = require('./config/env');
const { connectDatabase, disconnectDatabase } = require('./config/db');
const reminderJob = require('./jobs/reminderJob');
const jobs = require('./jobs');
const queue = require('./queues');
const priceBook = require('./billing/priceBook');
const { initMonitoring } = require('./utils/monitoring');

const PRICE_BOOK_REFRESH_MS = 60 * 1000;

async function main() {
  initMonitoring();
  if (!env.mongoUri) {
    // An in-memory database belongs to one process; a separate worker would
    // only see an empty database of its own.
    throw new Error('The worker needs MONGO_URI (a real database shared with the API). Without one, run only the API: it has the worker built in.');
  }
  await connectDatabase(env.mongoUri);

  // Reminder emails and renewal amounts read the price book. The API reloads
  // it on requests; the worker has none, so it checks once a minute.
  await priceBook.load();
  const refresh = setInterval(() => {
    priceBook.refreshIfStale().catch((err) => console.error('[pricing] refresh failed:', err.message));
  }, PRICE_BOOK_REFRESH_MS);
  refresh.unref?.();

  jobs.registerAll();
  queue.start();
  jobs.startScheduler();
  console.log(`[worker] running (${queue.registeredTypes().join(', ')}) [${env.appEnv}]`);

  if (env.autoRemindersEnabled) {
    reminderJob.start();
    const how = env.smtpHost ? `via ${env.smtpHost}` : 'saved only - set SMTP_HOST to really send';
    console.log(`[reminders] checking every ${env.reminderEveryMinutes} min (${how})`);
  }

  const shutdown = async (signal) => {
    console.log(`[worker] ${signal} received, finishing the current job and stopping`);
    clearInterval(refresh);
    reminderJob.stop();
    jobs.stopScheduler();
    await queue.stop();
    await disconnectDatabase();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error('[worker] Failed to start:', err.message);
  process.exit(1);
});
