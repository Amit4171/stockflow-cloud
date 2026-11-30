// `npm run backup` - writes a full backup of MONGO_URI to backups/<timestamp>/
// (or the folder given with --out). Keep backups OFF the server too: copy the
// folder to cloud storage. See docs/deployment/README.md.

const path = require('path');
const mongoose = require('mongoose');
const env = require('../config/env');
const { backupDatabase } = require('./backupTools');

(async () => {
  if (!env.mongoUri) throw new Error('Set MONGO_URI to the database you want to back up');
  const outArg = process.argv.indexOf('--out');
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const outDir = path.resolve(outArg > -1 ? process.argv[outArg + 1] : path.join(process.cwd(), 'backups', stamp));
  await mongoose.connect(env.mongoUri);
  const manifest = await backupDatabase(mongoose.connection.db, outDir);
  console.log(`Backup written to ${outDir}`);
  console.table(manifest.collections);
  await mongoose.disconnect();
})().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
