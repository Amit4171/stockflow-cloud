# 12. Background jobs and the worker

Detailed documents:

- [../deployment/README.md](../deployment/README.md) (Background worker);
- [../integrations/engine.md](../integrations/engine.md) (scheduling,
  retries);
- [../user-guides/business-workflows.md](../user-guides/business-workflows.md)
  §8 (Background jobs).

## The queue

`backend/src/queues/index.js` is a job queue kept in MongoDB (collection
`jobs`). It needs no Redis.

| Property | Behaviour |
|---|---|
| Claiming | atomic: a job is changed from queued to running in one update, so two workers never run the same job |
| Company | each job runs inside its company's tenant context |
| Retries | waits of 30 s, 1 min, 2 min, 4 min ..., capped at 1 h; or the provider's `Retry-After` if longer; 5 attempts by default |
| Dead jobs | after the last attempt, or a permanent error, the job is `dead` until a person presses **Retry** (Stock control > Background jobs, or the connection screen) |
| Lost jobs | a job "running" for more than 10 minutes is taken again (the server restarted mid-job) |
| Duplicates | `dedupeKey` keeps one waiting job per connection and task |
| Writes together | a job and the record it belongs to (WhatsApp message, webhook, big import) are written in one transaction |
| Shutdown (Stage 11) | on SIGTERM the queue stops taking jobs and waits up to 30 s for the running one |

## Job types

| Type | What it does | Who adds it |
|---|---|---|
| `inventory.reconcile` | nightly stock check per company, at 02:00 India time | jobs scheduler (hourly tick, deduplicated) |
| `import.apply` | applies stock imports over 300 lines | confirming an import |
| `integration.sync` | test, items, stock push, orders for a connection | integration scheduler (when due, and after `stock.changed`) |
| `integration.webhook` | processes a stored webhook event | webhook receiver |
| `whatsapp.send` | sends one WhatsApp message | queueing a message |
| `whatsapp.automations` | dispatch notices, payment reminders, stock alerts | WhatsApp scheduler |

Reminder emails to StockFlow's own customers run on a separate timer, every
60 minutes (`AUTO_REMINDERS`, `REMINDER_EVERY_MINUTES`).

**Stage 11 fix:** one failing connection, unit or company no longer stops the
schedulers from adding the rest. Each item is added on its own, and errors
are logged.

## Where it runs

**Default (one server):** the API process runs the queue, the schedulers
and the reminders. That is `JOB_WORKER=true` and `AUTO_REMINDERS=true`, and
nothing more is needed.

**Separate worker (Stage 11):** use it for more than one API server, or when
big imports and syncs slow the screens down.

1. Run `npm run worker` (`backend/src/worker.js`) as its own service with the
   same environment. It needs `MONGO_URI` and refuses to start without it.
   It loads the price book and refreshes it every 60 s.
2. Set `JOB_WORKER=false` and `AUTO_REMINDERS=false` on the API servers.
3. On Render, add a Background Worker service. A commented example is at the
   end of `render.yaml`.

Two workers at once are safe (atomic claims, deduplicated schedules), just
wasteful. Migrations stay with the web service.

## Watching it

- **Stock control > Background jobs** (admins, managers): queued, running,
  failed and dead jobs, with **Retry**.
- **Integration Control Centre:** sync history and failures per connection.
- **Logs:** `[queue]`, `[jobs]`, `[integrations]`, `[whatsapp]` and
  `[reminders]` lines. On start the log lists the job types the worker
  handles.
