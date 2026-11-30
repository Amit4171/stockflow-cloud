// The background job queue (decision D3). Jobs live in the `jobs` collection.
// Callers only use enqueue / register / the listing helpers; how jobs are
// stored and claimed stays in this file, so a Redis queue can replace it.
//
// Rules:
// - A handler may run more than once (crash after the work, before we mark
//   it done), so handlers must be safe to repeat.
// - Failed jobs are retried with growing waits; after maxAttempts they go
//   "dead" and wait for a person to press Retry.
// - Each job runs inside its company's tenant context.

const os = require('node:os');
const mongoose = require('mongoose');
const { Job } = require('../models');
const clock = require('../utils/clock');
const AppError = require('../utils/AppError');
const { withTenant, runAsSystem } = require('../security/tenantContext');

const handlers = new Map();
const WORKER_ID = `${os.hostname()}:${process.pid}`;
// A job "running" for longer than this is assumed lost (server restarted).
const STALE_MS = 10 * 60 * 1000;
const BASE_DELAY_MS = 30 * 1000;
const MAX_DELAY_MS = 60 * 60 * 1000;

// 30s, 1m, 2m, 4m ... capped at an hour.
function retryDelay(attempts) {
  return Math.min(MAX_DELAY_MS, BASE_DELAY_MS * 2 ** Math.max(0, attempts - 1));
}

function register(type, handler, { maxAttempts } = {}) {
  handlers.set(type, { handler, maxAttempts });
}

function registeredTypes() {
  return [...handlers.keys()];
}

// Adds a job. With a dedupeKey, a job that is already waiting with that key
// is returned instead of adding a second one.
async function enqueue(type, payload = {}, { tenant, runAt, dedupeKey, maxAttempts, session } = {}) {
  if (!handlers.has(type)) throw new Error(`No handler registered for job type "${type}"`);
  const doc = {
    type,
    tenant: tenant ? new mongoose.Types.ObjectId(String(tenant)) : undefined,
    payload,
    state: 'queued',
    runAt: runAt || clock.now(),
    maxAttempts: maxAttempts || handlers.get(type).maxAttempts || 5,
    dedupeKey,
  };
  if (!dedupeKey) {
    const [job] = await Job.create([doc], { session });
    return job;
  }
  // Atomic: two callers racing with the same key end up with one job. When
  // two upserts insert at the same instant, the unique index refuses the
  // loser (E11000); its retry then finds the winner's job. Inside a
  // transaction the error has already aborted it, so it goes to the caller.
  const upsert = () => Job.findOneAndUpdate(
    { dedupeKey, state: 'queued' },
    { $setOnInsert: doc },
    { upsert: true, new: true, session, setDefaultsOnInsert: true },
  );
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await upsert();
    } catch (err) {
      if (err?.code !== 11000 || session || attempt >= 3) throw err;
    }
  }
}

// Takes the next due job and marks it running, atomically, so two workers
// never get the same one.
async function claimNext(workerId = WORKER_ID) {
  const now = clock.now();
  await Job.updateMany(
    { state: 'running', lockedAt: { $lt: new Date(now.getTime() - STALE_MS) } },
    { $set: { state: 'failed', lastError: 'Worker stopped while running this job', runAt: now } },
  );
  return Job.findOneAndUpdate(
    { state: { $in: ['queued', 'failed'] }, runAt: { $lte: now }, type: { $in: registeredTypes() } },
    { $set: { state: 'running', lockedAt: now, lockedBy: workerId }, $inc: { attempts: 1 } },
    { sort: { runAt: 1, _id: 1 }, new: true },
  );
}

async function execute(job) {
  const { handler } = handlers.get(job.type);
  const run = () => handler(job.payload || {}, job);
  try {
    const result = job.tenant ? await withTenant(job.tenant, run) : await runAsSystem(run);
    await Job.updateOne({ _id: job._id }, { $set: { state: 'succeeded', result: result ?? null, finishedAt: clock.now(), lastError: null }, $unset: { lockedAt: 1, lockedBy: 1 } });
    return { id: job._id, type: job.type, ok: true, result };
  } catch (err) {
    const dead = job.attempts >= job.maxAttempts || err.permanent === true;
    const update = dead
      ? { state: 'dead', finishedAt: clock.now() }
      // A provider that said how long to wait (HTTP Retry-After) is obeyed.
      : { state: 'failed', runAt: new Date(clock.now().getTime() + Math.max(retryDelay(job.attempts), Number(err.retryAfterMs) || 0)) };
    await Job.updateOne({ _id: job._id }, { $set: { ...update, lastError: String(err.message || err).slice(0, 2000) }, $unset: { lockedAt: 1, lockedBy: 1 } });
    return { id: job._id, type: job.type, ok: false, error: err.message, dead };
  }
}

// Runs due jobs until none are left (or `limit` is reached). Tests and the
// "run now" button use this; the timer below calls it too.
async function drain({ limit = 50 } = {}) {
  const out = [];
  for (let i = 0; i < limit; i += 1) {
    const job = await claimNext();
    if (!job) break;
    out.push(await execute(job));
  }
  return out;
}

// ---- worker timer (inside the API process, like the reminder job) ----
const worker = { timer: null, busy: false, everyMs: 5000, lastTickAt: null, lastError: null };

function start({ everyMs = 5000 } = {}) {
  if (worker.timer) return;
  worker.everyMs = everyMs;
  worker.timer = setInterval(async () => {
    if (worker.busy) return;
    worker.busy = true;
    worker.lastTickAt = clock.now();
    try {
      await drain();
      worker.lastError = null;
    } catch (err) {
      worker.lastError = err.message;
      console.error('[queue] tick failed:', err.message);
    } finally {
      worker.busy = false;
    }
  }, everyMs);
  worker.timer.unref?.();
}

// Stops taking new jobs. The returned promise resolves once the job being
// run (if any) has finished, or after `waitMs`; a job cut off by the process
// exiting is picked up again once its lock expires.
function stop({ waitMs = 30 * 1000 } = {}) {
  if (worker.timer) clearInterval(worker.timer);
  worker.timer = null;
  const until = Date.now() + waitMs;
  return new Promise((resolve) => {
    const check = () => (!worker.busy || Date.now() >= until ? resolve() : setTimeout(check, 100));
    check();
  });
}

function status() {
  return { running: Boolean(worker.timer), everyMs: worker.everyMs, lastTickAt: worker.lastTickAt, lastError: worker.lastError, types: registeredTypes() };
}

// ---- helpers for company screens (Job is not tenant-scoped, so filter here) ----
// `payload` narrows by payload fields, e.g. { connectionId } for one
// connection's sync jobs.
async function listForTenant(tenant, { state, type, limit = 50, payload } = {}) {
  const filter = { tenant };
  if (state) filter.state = state;
  if (type) filter.type = type;
  for (const [k, v] of Object.entries(payload || {})) filter[`payload.${k}`] = v;
  const [items, counts] = await Promise.all([
    Job.find(filter).sort({ createdAt: -1, _id: -1 }).limit(Math.min(200, limit)).lean(),
    Job.aggregate([{ $match: { tenant } }, { $group: { _id: '$state', n: { $sum: 1 } } }]),
  ]);
  return { items, counts: Object.fromEntries(counts.map((c) => [c._id, c.n])) };
}

// True while work with this key is waiting, running or waiting to retry -
// schedulers use it so they don't pile up copies behind a failing job.
async function isPending(dedupeKey) {
  return Boolean(await Job.exists({ dedupeKey, state: { $in: ['queued', 'running', 'failed'] } }));
}

// Puts a failed or dead job back in line, with a fresh set of attempts.
async function retry(jobId, tenant) {
  let job;
  try {
    job = await Job.findOneAndUpdate(
      { _id: jobId, tenant, state: { $in: ['failed', 'dead'] } },
      { $set: { state: 'queued', runAt: clock.now(), attempts: 0, finishedAt: null } },
      { new: true },
    );
  } catch (err) {
    // The same work is already waiting in the queue.
    if (err.code === 11000) throw AppError.conflict('The same job is already waiting to run', 'JOB_ALREADY_QUEUED');
    throw err;
  }
  if (!job) throw AppError.notFound('Failed job');
  return job;
}

module.exports = { register, enqueue, isPending, claimNext, drain, retry, retryDelay, listForTenant, start, stop, status, registeredTypes, WORKER_ID };
