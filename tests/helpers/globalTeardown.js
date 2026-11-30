// Stops the in-memory MongoDB after the test run.

module.exports = async () => {
  await globalThis.__MONGO_REPLSET__?.stop();
};
