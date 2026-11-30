// Starts one in-memory MongoDB replica set for the whole test run.

const { MongoMemoryReplSet } = require('mongodb-memory-server');

// One single-node replica set for the whole run (transactions need a replica
// set). Each test file uses its own database on it.
module.exports = async () => {
  const replSet = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } });
  globalThis.__MONGO_REPLSET__ = replSet;
  process.env.MONGO_TEST_URI = replSet.getUri();
  process.env.NODE_ENV = 'test';
  process.env.JWT_SECRET = 'test-secret';
};
