// Connects Mongoose to MongoDB. Real deployments set MONGO_URI; without it
// we start an in-memory replica set so a laptop needs no database install.

const mongoose = require('mongoose');
const { initModels } = require('../models');
const env = require('./env');

let memoryReplSet = null;

// Transactions need a replica set. When no MONGO_URI is configured we spin up a
// single-node in-memory replica set so the app runs with zero setup locally.
async function connectDatabase(uri) {
  let target = uri;

  if (!target) {
    const { MongoMemoryReplSet } = require('mongodb-memory-server');
    memoryReplSet = await MongoMemoryReplSet.create({
      replSet: { count: 1, storageEngine: 'wiredTiger' },
      // Pin the port when something else needs a predictable one free.
      ...(env.mongoMemoryPort && { instanceOpts: [{ port: env.mongoMemoryPort }] }),
    });
    target = memoryReplSet.getUri('stockflow');
    console.log('[db] MONGO_URI not set - using an in-memory replica set (data is lost on restart)');
  }

  mongoose.set('strictQuery', true);
  await mongoose.connect(target);
  await initModels();

  return { inMemory: Boolean(memoryReplSet) };
}

async function disconnectDatabase() {
  await mongoose.disconnect();
  if (memoryReplSet) {
    await memoryReplSet.stop();
    memoryReplSet = null;
  }
}

module.exports = { connectDatabase, disconnectDatabase };
