# queues

Background job queue (decision D3). Jobs live in the `jobs` collection in
MongoDB, so nothing extra has to be hosted. If we outgrow it, the same small
interface can sit on Redis/BullMQ without touching the code that adds jobs.

## How it works

- `register(type, handler)` - done once at start-up in `jobs/index.js`.
- `enqueue(type, payload, { tenant, dedupeKey, runAt, maxAttempts })` adds a
  job. With a `dedupeKey`, a second enqueue while a job with that key is still
  waiting (`queued`) returns the waiting job instead of adding a copy.
- The worker (`start()`, called from `server.js` when `JOB_WORKER=true`) wakes
  every 5 seconds, claims one due job with an atomic `findOneAndUpdate`, and
  runs its handler. Two API servers can run the worker at once; a job is only
  ever claimed by one of them.
- A failed job is tried again after 30s, 60s, 120s... (doubling, at most 1
  hour). After `maxAttempts` (default 5) it becomes `dead`. A handler can throw
  an error with `permanent = true` to go straight to `dead` - for things a
  retry can't fix, like a deleted unit.
- A job stuck in `running` for more than 10 minutes (the server died mid-job)
  is put back in the queue.
- `retry(id)` puts a failed or dead job back. Admins and managers can do this
  from Stock control > Background jobs (`POST /api/jobs/:id/retry`).

Jobs are **not** tenant-scoped models on purpose: the worker has to see every
company's jobs. Each job carries its `tenant`, and handlers run inside
`runAsSystem` and pass the tenant on explicitly. The API only ever lists a
company's own jobs (`listForTenant`).

## Job types today

| type | what | when |
|---|---|---|
| `inventory.reconcile` | stock check for one company (balances vs ledger vs open orders) | every night around 2 am IST, per active company; `dedupeKey` stops doubles |

Later stages add: channel stock pushes (Stage 6-7), Tally sync (Stage 5),
import processing (Stage 4), WhatsApp sends (Stage 8).

## Tests

`tests/integration/reconciliation-queue.test.js` covers claiming, back-off,
dead jobs, permanent errors, stuck-job recovery, dedupe and retry.
