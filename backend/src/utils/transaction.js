// Wraps several database writes so they all succeed or all roll back.

const mongoose = require('mongoose');

// Runs `work(session)` inside a MongoDB transaction. The driver retries the
// whole callback on transient errors (e.g. write conflicts between two requests
// touching the same inventory row), so `work` must not keep state between runs.
async function runInTransaction(work) {
  const session = await mongoose.startSession();
  try {
    let result;
    await session.withTransaction(async () => {
      result = await work(session);
    });
    return result;
  } finally {
    await session.endSession();
  }
}

module.exports = { runInTransaction };
