// `npm run restore -- <backup folder> --yes` - replaces the data in MONGO_URI
// with a backup. Stop the API first, and take a fresh backup before restoring.

const path = require('path');
const mongoose = require('mongoose');
const env = require('../config/env');
const { restoreDatabase } = require('./backupTools');

(async () => {
  const from = process.argv.slice(2).find((a) => !a.startsWith('--'));
  if (!env.mongoUri || !from) throw new Error('Usage: MONGO_URI=... npm run restore -- <backup folder> --yes');
  await mongoose.connect(env.mongoUri);
  const { restored } = await restoreDatabase(mongoose.connection.db, path.resolve(from), { confirm: process.argv.includes('--yes') });
  console.table(restored);
  await mongoose.disconnect();
})().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
