// Test database helpers: connect to the shared in-memory replica set and
// wipe collections between tests.

const mongoose = require('mongoose');
const { initModels, Tenant } = require('../../backend/src/models');
const { setTestFallback } = require('../../backend/src/security/tenantContext');

// One database per Jest worker slot, reused by every test file that slot
// runs (files in one slot run one after another). A new database per file
// meant MongoDB built ~420 collections and indexes for each file and, once
// they were dropped, kept a handle to every one of them for the rest of the
// run: mongod grew by ~15 MB a file until a small machine ran out of memory
// and a random test timed out. JEST_WORKER_ID stays the same when Jest
// replaces a worker that used too much memory.
const DB_NAME = `stockflow_test_${process.env.JEST_WORKER_ID || '1'}`;

// Empties every collection, including ones a test created directly.
async function wipe() {
  const { db } = mongoose.connection;
  const cols = await db.listCollections({}, { nameOnly: true }).toArray();
  await Promise.all(cols.filter((c) => !c.name.startsWith('system.')).map((c) => db.collection(c.name).deleteMany({})));
}

// Every file starts from the same state as a brand-new database: no data,
// and exactly the indexes the models declare (syncIndexes also removes any a
// previous file added, e.g. the old index the migration tests recreate).
async function connect() {
  await mongoose.connect(process.env.MONGO_TEST_URI, { dbName: DB_NAME });
  await wipe();
  await initModels();
  for (const model of Object.values(mongoose.models)) await model.syncIndexes();
}

// Most tests are about inventory, not billing, so they run inside one company
// on a large paid plan that won't get in the way. Billing tests make their own.
async function defaultTenant() {
  const tenant = await Tenant.create({
    name: 'Test Industries',
    state: 'KA',
    subscription: {
      status: 'active', plan: 'business', extraUnits: 40, cycle: 'yearly',
      currentPeriodStart: new Date('2024-01-01'), currentPeriodEnd: new Date('2099-01-01'),
    },
  });
  setTestFallback(tenant._id);
  return tenant;
}

async function clear() {
  const { collections } = mongoose.connection;
  await Promise.all(Object.values(collections).map((c) => c.deleteMany({})));
}

async function disconnect() {
  await wipe();
  await mongoose.disconnect();
}

// Registers the usual lifecycle hooks for an integration test file.
function useDatabase() {
  beforeAll(connect);
  beforeEach(defaultTenant);
  afterEach(clear);
  afterAll(disconnect);
}

module.exports = { connect, clear, disconnect, useDatabase, defaultTenant };
