# 15. Monitoring and incident runbook

## What exists

| Signal | Where |
|---|---|
| Health | `GET /api/health` gives `{status:"ok", time}`; Render restarts the service if it fails. It shows the process is up; it does not test the database (sign-in does) |
| Errors | `SENTRY_DSN` sends server errors to Sentry (email alerts); without it they go to the log |
| Request id | every response has `X-Request-Id`; the same id is in the log line and in the owner audit log |
| Logs | Render > Logs. Prefixes: `[api]`, `[db]`, `[migrate]`, `[queue]`, `[jobs]`, `[integrations]`, `[whatsapp]`, `[reminders]`, `[mail]` |
| Background work | Stock control > Background jobs (per company); Integration Control Centre (per connection) |
| Across companies | Platform > Integration health (counts and states), Follow-ups, Emails & reminders, Payments |
| Stock correctness | the nightly stock check per company; results under Stock control > Stock check |

## Daily and weekly routine

- **Daily (2 min):** check Sentry for new errors; look at Platform >
  Integration health for connections in Error; look at Payments for failed
  payments.
- **Weekly:** confirm that a backup ran and was copied off the server; look
  at dead jobs; check that reminder emails are sending (Platform > Emails).
- **Monthly:** restore the latest backup on staging.

## Runbook

**The site is down, or `/api/health` fails**

1. Render > Events: did a deploy just happen? If so, **Rollback**.
2. Render > Logs. Look for `refuses to start` (a missing `JWT_SECRET` or
   `MONGO_URI`, or test payments on in production) or a migration error.
3. Atlas status: is the cluster up? Is the Render IP allowed in Network
   Access?

**People can't sign in**

1. Did everyone get signed out at once? That is expected after the Stage 11
   update, or if `JWT_SECRET` changed.
2. Does a 403 `CSRF_CHECK_FAILED` show in the logs? The browser is calling
   from another origin. Check `APP_URL`, `CORS_ORIGIN` and the proxy.
3. Is there a 429? The sign-in limit (30 per 15 min per IP) was hit, often a
   whole office behind one IP. Wait, or raise the limit in code.

**Owner screens show 403**

- The login's email is not in `PLATFORM_ADMINS`.

**Payments are not activating plans**

1. Razorpay Dashboard > Webhooks: are deliveries failing? The address must be
   `https://<app>/api/billing/webhook`, and the secret must match
   `RAZORPAY_WEBHOOK_SECRET`.
2. Platform > Payments: is the order still `created`? The customer can press
   Pay again; the same order is reused within 24 h, so there is no double
   charge.

**A channel is not updating, or orders are missing**

1. Integration Control Centre > the connection: its state, last sync and
   error text.
2. Is it Error with a token or permission message? The customer reconnects
   (Flipkart needs it every 180 days).
3. Webhooks tab: retry failed events. Background jobs: retry dead jobs.

**Tally postings are stuck**

1. Tally screen: when was the bridge's last heartbeat? If it is more than a
   few minutes old, the bridge PC is off, or Tally is closed or not in server
   mode.
2. Postings blocked `UNMAPPED_ITEM`: map the item and the posting continues.

**Stock looks wrong**

1. Stock control > Stock check: run it. It compares balance, ledger and
   orders.
2. An admin applies the fix, which is recorded as a `RECONCILIATION`
   movement. Report anything the check can't explain as a bug, with the item
   and a request id.

**The queue is backing up**

1. Background jobs: are many jobs failed for one connection? Fix that
   connection.
2. Is the server busy all the time? Move the queue to a separate worker
   ([section 12](12-background-jobs-and-worker.md)).

**Data loss or a bad migration**

1. Suspend the service.
2. Follow [section 14](14-backup-restore-rollback.md): restore, roll back
   the code, check.

## After an incident

Write down five things: what happened, when, who was affected (companies),
the cause, and what changes so it can't happen again. If customer data was
exposed, tell the affected companies; under India's DPDP Act a personal-data
breach must also be reported.
