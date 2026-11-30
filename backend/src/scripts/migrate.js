// `npm run migrate` - runs pending database migrations against MONGO_URI.
// `npm run migrate -- --status` lists them without running anything.

const env = require('../config/env');
const { connectDatabase, disconnectDatabase } = require('../config/db');
const migrations = require('../migrations');

(async () => {
  if (!env.mongoUri) throw new Error('Set MONGO_URI - migrations are for a real database');
  await connectDatabase(env.mongoUri);
  if (process.argv.includes('--status')) {
    console.table(await migrations.status());
  } else {
    const ran = await migrations.runPending({ log: console.log });
    console.log(ran.length ? `Ran ${ran.length} migration(s).` : 'Nothing to run - database is up to date.');
  }
  await disconnectDatabase();
})().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
