module.exports = {
  testEnvironment: 'node',
  roots: ['<rootDir>/tests'],
  globalSetup: '<rootDir>/tests/helpers/globalSetup.js',
  globalTeardown: '<rootDir>/tests/helpers/globalTeardown.js',
  testTimeout: 60000,
  // One test file at a time (they share one in-memory MongoDB), in a worker
  // that is replaced once it passes 300 MB. Jest keeps a little memory from
  // every file it loads; on a small machine running everything in one process
  // ends in swapping and timeouts. Don't add --runInBand: it disables this.
  maxWorkers: 1,
  workerIdleMemoryLimit: '300MB',
  collectCoverageFrom: ['backend/src/**/*.js', '!backend/src/scripts/**', '!backend/src/server.js'],
};
