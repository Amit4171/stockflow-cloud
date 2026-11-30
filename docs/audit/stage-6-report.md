# Stage 6 report - Integration engine and Integration Control Centre

Date: 13 Nov 2026. Status: **complete.** The engine runs Tally (Stage 5) and
the three marketplaces (Stage 7). Every connection stays "Pending External
Configuration" until it has synced in Live mode with a real account.

Stages 6 and 7 were built together and share one commit. This report covers
the shared engine and the screens. [stage-7-report.md](stage-7-report.md)
covers the marketplaces.

## What was asked

An integration engine and an Integration Control Centre, with:

- secure credential management and configuration screens;
- error handling, retries, sync history and connection status;
- simulated connections, so everything can be tested without accounts.

## What was built

| Part | Where |
|---|---|
| Connector registry and the connector contract | `backend/src/integrations/core/registry.js`, `integrations/index.js` |
| Connections: load, credentials (encrypted), presentation, "still needed", logs | `core/connections.js` |
| Sync engine: test, items, stock push, orders; one run per task (10-minute lock); health | `core/syncEngine.js` |
| Scheduler: queues due tasks per connection schedule | `core/scheduler.js`, `jobs/index.js` |
| Queue: retries 30 s doubling to 1 h, honours "retry after", dedupe | `queues/index.js` |
| Webhooks: per-connection address, inbox first, idempotent | `core/webhooks.js`, `routes/webhooks.js`, `models/WebhookInbox.js` |
| Item matching and mapping | `core/items.js` |
| Order sync: reserve, dispatch, cancel, return (running totals) | `core/orderSync.js` |
| Simulator: a pretend shop per connection | `core/simulator.js`, `models/SimulatedChannel.js` |
| Provider errors, HTTP helper, token cache | `core/errors.js`, `core/http.js`, `core/tokens.js` |
| Service, controller, validation, routes, OpenAPI | `integrations/integrationService.js`, `controllers/integrationController.js`, `validators/integrationValidators.js`, `routes/index.js`, `config/openapi.js` |
| Tally moved onto the engine | `integrations/tally/index.js`, `tallyService.js` |
| Stock change signal from the inventory write | `models/Inventory.js`, `events/index.js` |
| Screens: Control Centre, connection page (Overview, Item mapping, Events, Background runs, Credentials, Settings, Sync history), simulator panel, status banner | `frontend/src/pages/IntegrationsPage.jsx`, `IntegrationDetailPage.jsx`, `components/integrations/*`, `features/integrations/integrationsApi.js` |
| Docs | `docs/integrations/engine.md`, `README.md`; API and database docs |

### Safety properties

| Property | Enforced by |
|---|---|
| Secrets never leave the server | credentials encrypted with AES-256-GCM (`ENCRYPTION_KEY`); the API returns only `{set, preview}`; secrets are never logged |
| One run per task at a time | lock in `sync.<task>` (10 minutes), taken atomically |
| A webhook is processed once | unique `{connection, eventId}` in `webhookInbox`; stored before processing |
| An order affects stock once | one channel order per platform order; returns are running totals |
| Retries only when they can help | provider errors carry a code; auth and rejection errors are not retried |
| Tenant isolation | all models are tenant-scoped; a webhook address resolves to one connection; tested with a second company |
| Permissions | read and operate: admin and manager; manage: admin |

## Migrations

None. Two new collections were added (`webhookInbox`, `simulatedChannels`)
along with optional fields on existing integration collections. Existing Tally
connections keep working unchanged, and the Tally tests pass unmodified.

## Tests and checks (run on 13 Nov 2026 with the Stage 7 code included)

| Check | Result |
|---|---|
| Full Jest (`npx jest`) | **39 suites, 421 tests passed** on the final code (Stage 5: 29 / 323); also 419/419 before the last two fixes |
| Full Jest with coverage | 418 passed, **1 failed** (see "Open issue"). Coverage: statements 90.32%, branches 75.6%, functions 91.99%, lines 94.23% |
| `tests/integration/integration-engine.test.js` | 23 tests: create, modes, permissions, credentials never returned, scheduling, locks, retries, webhooks (signature, duplicates, paused, removed, rotation), item matching, health, tenant isolation |
| `tests/integration/integration-simulator.test.js` | 5 tests, end to end through the simulator |
| `tests/integration/order-sync.test.js` | 8 tests: reserve, ship, cancel, partial and repeated returns, replays |
| `tests/unit/integrationHttp.test.js`, `integrationSettings.test.js` | 8 + 5 |
| `npm run test:frontend` / `test:bridge` | 3/3 and 10/10 |
| ESLint | backend 0 errors (4 old warnings); frontend 0 errors (3 old warnings) |
| Frontend production build | built (2142 modules) |

### Screens checked in a running app (Playwright, production build)

- The Control Centre lists the connections with their status.
- Each connection page shows the simulator panel and what is still needed
  for Live.
- Shopify's "New order" simulator button creates an order and shows a notice.
- Amazon's Settings tab shows the marketplace choice.
- The manager sees the connection page and the simulator buttons; the viewer
  gets no integrations page.
- No console errors other than the expected ones.

### Open issue

`business-scenario.test.js` (a Stage 1 test, untouched since) failed once in
the first full coverage run. The error text was lost because the output was
filtered. It did not fail again:

- one full run without coverage;
- a second coverage run that included it (that run was stopped by its time
  limit near the end, so it gave no totals);
- on its own.

No test starts the background timers, so leftover timers were ruled out.

**Stage 11 follow-up (14 Nov 2026):** the full coverage run was repeated with
the whole log kept: 528/528 tests in 47 suites passed, `business-scenario`
included, in 286 s. The one failure was not reproduced, so its cause is still
unknown; the most likely candidate is a timeout under coverage load on the
busy sandbox. If it comes back, the full log will show it.

## Limitations

- Schedules are checked every minute, so a task runs within a minute of
  being due.
- The queue and scheduler run inside the web process. With several
  instances each one runs the scheduler, but dedupe keys keep one waiting job
  per connection and task, and jobs are handed out atomically, so nothing
  runs twice. Stage 11 added a separate worker process (`npm run worker`,
  see `docs/deployment/README.md`, "Background worker").
- Simulated mode imitates the platforms' behaviour, not their exact errors.
