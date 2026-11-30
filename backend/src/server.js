// Process entry point: connects to MongoDB, loads demo data when the
// in-memory database is used, starts the HTTP server and the reminder job,
// and shuts everything down cleanly on SIGTERM/SIGINT (e.g. during a deploy).

const env = require('./config/env');
const { connectDatabase, disconnectDatabase } = require('./config/db');
const { createApp } = require('./app');
const { User } = require('./models');
const reminderJob = require('./jobs/reminderJob');
const jobs = require('./jobs');
const queue = require('./queues');
const migrations = require('./migrations');
const { initMonitoring } = require('./utils/monitoring');

async function main() {
  initMonitoring();
  const { inMemory } = await connectDatabase(env.mongoUri);

  // Bring the database schema up to date before anything reads it. On an empty
  // database each migration finds nothing to change and is simply recorded.
  if (env.migrationsOnStartEnabled) {
    await migrations.runPending({ log: (line) => console.log(line) });
  }

  // With the in-memory database there is nothing to log in with on a fresh
  // start, so load the demo data unless explicitly turned off.
  const shouldSeed = env.seedOnStart === 'true' || (env.seedOnStart !== 'false' && inMemory);
  if (shouldSeed && (await User.estimatedDocumentCount()) === 0) {
    const { seed } = require('./scripts/seed');
    await seed({ quiet: true });
    console.log('[seed] Demo data loaded. Customer: admin@stockflow.dev / Admin@123 · Owner (Platform): owner@stockflow.dev / Owner@123');
  }

  // Stage 10: the owner's price book (falls back to config/pricing.js when the
  // database has none). Each request also re-checks it at most once a minute.
  const priceBook = require('./billing/priceBook');
  await priceBook.load();
  console.log(`[pricing] price book v${priceBook.current().version} in force`);

  const app = createApp();
  const server = app.listen(env.port, '0.0.0.0', () => {
    console.log(`[api] StockFlow API listening on http://localhost:${env.port} (docs at /api/docs) [${env.appEnv}]`);
  });

  if (env.autoRemindersEnabled) {
    reminderJob.start();
    const how = env.smtpHost ? `via ${env.smtpHost}` : 'saved only - set SMTP_HOST to really send';
    console.log(`[reminders] checking every ${env.reminderEveryMinutes} min (${how})`);
  }

  // Background queue (stock checks now; channel sync, Tally, imports later).
  jobs.registerAll();
  if (env.jobWorkerEnabled) {
    queue.start();
    jobs.startScheduler();
    console.log(`[queue] worker running (${queue.registeredTypes().join(', ')})`);
  }

  const shutdown = async (signal) => {
    console.log(`[api] ${signal} received, shutting down`);
    reminderJob.stop();
    jobs.stopScheduler();
    server.close();
    await queue.stop();
    await disconnectDatabase();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error('[api] Failed to start', err);
  process.exit(1);
});
