// Backup and restore of the whole database as compressed EJSON files - one
// file per collection - using only the MongoDB driver, so it works with Atlas
// and any other host without installing mongodump.
//
// EJSON keeps types exact (ObjectId, Date, Decimal), so a restore gives back
// the same data, not an approximation. Indexes are rebuilt by the app on start.

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
// The driver's own BSON build, so ObjectIds etc. are the exact classes it expects.
const { EJSON } = require('mongoose').mongo.BSON;

async function backupDatabase(db, outDir) {
  fs.mkdirSync(outDir, { recursive: true });
  const collections = (await db.listCollections({}, { nameOnly: true }).toArray())
    .map((c) => c.name)
    .filter((name) => !name.startsWith('system.'));
  const manifest = { createdAt: new Date().toISOString(), database: db.databaseName, collections: {} };

  for (const name of collections) {
    const gzip = zlib.createGzip();
    const file = fs.createWriteStream(path.join(outDir, `${name}.ejson.gz`));
    const done = new Promise((resolve, reject) => { file.on('finish', resolve); file.on('error', reject); });
    gzip.pipe(file);
    let count = 0;
    for await (const doc of db.collection(name).find({}, { batchSize: 500 })) {
      if (!gzip.write(`${EJSON.stringify(doc, { relaxed: false })}\n`)) await new Promise((r) => gzip.once('drain', r));
      count += 1;
    }
    gzip.end();
    await done;
    manifest.collections[name] = count;
  }
  fs.writeFileSync(path.join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2));
  return manifest;
}

// Replaces each collection's content with the backup copy. Refuses to run
// unless `confirm` is true - restoring over a live database loses whatever
// happened since the backup.
async function restoreDatabase(db, fromDir, { confirm = false } = {}) {
  if (!confirm) throw new Error('Restore overwrites data. Pass --yes to confirm.');
  const manifest = JSON.parse(fs.readFileSync(path.join(fromDir, 'manifest.json'), 'utf8'));
  const restored = {};
  for (const name of Object.keys(manifest.collections)) {
    const lines = zlib.gunzipSync(fs.readFileSync(path.join(fromDir, `${name}.ejson.gz`))).toString('utf8').split('\n').filter(Boolean);
    const docs = lines.map((line) => EJSON.parse(line, { relaxed: false }));
    // deleteMany (not drop) keeps the collection's validator and indexes.
    await db.collection(name).deleteMany({});
    for (let i = 0; i < docs.length; i += 1000) {
      // bypassDocumentValidation: the data was valid when it was saved.
      await db.collection(name).insertMany(docs.slice(i, i + 1000), { ordered: false, bypassDocumentValidation: true });
    }
    restored[name] = docs.length;
  }
  return { manifest, restored };
}

module.exports = { backupDatabase, restoreDatabase };
