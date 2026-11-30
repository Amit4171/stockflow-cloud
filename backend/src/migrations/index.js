// Database migration runner.
//
// A migration is a file in this folder named NNNN-short-name.js that exports
//   { description: '...', async up({ db, log }) { ... return summary } }
// Files run in name order, each exactly once; finished ones are recorded in
// the `migrations` collection. Rules for writing one:
//   - additive and backward compatible: add fields/collections, fill defaults,
//     never drop customer data
//   - safe to re-run if it crashed half way (use filters like { field: { $exists: false } })
//   - take a backup first on real data: `npm run backup`. A migration that
//     changes existing rows sets `backupFirst: true`; the runner then writes a
//     full backup to backups/pre-<name>-<time>/ before it starts (skipped on
//     an empty database - there is nothing to protect)
//
// Runs automatically when the API starts (RUN_MIGRATIONS_ON_START=false to
// turn off) and by hand with `npm run migrate`.

const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');
const { Migration } = require('../models');
const { runAsSystem } = require('../security/tenantContext');
const { backupDatabase } = require('../scripts/backupTools');

const DIR = __dirname;

function available() {
  return fs.readdirSync(DIR)
    .filter((f) => /^\d{4}-[\w-]+\.js$/.test(f))
    .sort()
    .map((file) => ({ name: file.replace(/\.js$/, ''), ...require(path.join(DIR, file)) }));
}

async function status() {
  const done = new Map((await Migration.find({ status: 'done' }).lean()).map((m) => [m.name, m]));
  return available().map((m) => ({ name: m.name, description: m.description, ranAt: done.get(m.name)?.ranAt || null }));
}

// True when the database holds any business data worth backing up.
async function hasData(db) {
  for (const name of ['businessUnits', 'inventory', 'stockMovements', 'products']) {
    if (await db.collection(name).estimatedDocumentCount()) return true;
  }
  return false;
}

// `list` and `backupRoot` are only passed by tests; normally `list` is every
// file in this folder and backups go to ./backups (or MIGRATION_BACKUP_DIR).
async function runPending({ log = () => {}, list = available(), backupRoot = process.env.MIGRATION_BACKUP_DIR || path.join(process.cwd(), 'backups') } = {}) {
  const db = mongoose.connection.db;
  const results = [];
  for (const migration of list) {
    // Claim it. A duplicate-key error means it already ran or another server is running it.
    try {
      await Migration.create({ name: migration.name, status: 'running' });
    } catch (err) {
      if (err.code === 11000) continue;
      throw err;
    }
    const started = Date.now();
    try {
      if (migration.backupFirst && (await hasData(db))) {
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        const dir = path.join(backupRoot, `pre-${migration.name}-${stamp}`);
        await backupDatabase(db, dir);
        log(`[migrate] ${migration.name}: backup written to ${dir}`);
      }
      const result = await runAsSystem(() => migration.up({ db, log }));
      await Migration.updateOne({ name: migration.name }, { status: 'done', ranAt: new Date(), durationMs: Date.now() - started, result });
      log(`[migrate] ${migration.name}: done ${result ? JSON.stringify(result) : ''}`);
      results.push({ name: migration.name, result });
    } catch (err) {
      // Release the claim so the next start can retry after the bug is fixed.
      await Migration.deleteOne({ name: migration.name, status: 'running' });
      throw new Error(`Migration ${migration.name} failed: ${err.message}`);
    }
  }
  return results;
}

module.exports = { available, status, runPending };
