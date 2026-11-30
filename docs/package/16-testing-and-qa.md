# 16. Testing and QA results

Detailed document: [../../tests/README.md](../../tests/README.md). Per-stage
verification is in `docs/audit/stage-N-report.md`.

## How to run

```bash
npm test                 # all tests (Jest + Supertest)
npx jest tests/integration/imports.test.js     # one file
npx jest --coverage      # with coverage
npm run build            # production frontend build
```

- **Database:** tests use one in-memory MongoDB replica set for the whole run
  (`tests/helpers/globalSetup.js`), with one database per Jest worker slot,
  reused file after file. `connect()` empties every collection and syncs
  indexes. `useDatabase()` (`tests/helpers/db.js`) creates the default
  company "Test Industries" before each test and empties everything after
  it. A file that builds its data in `beforeAll` shares it between its
  tests, so counts across the company must ignore what earlier tests left.
- **External services:** there is no real one. Payments use the test gateway;
  marketplaces use Simulated mode and recorded API answers; Tally uses a
  simulator; WhatsApp uses Simulated mode through the real webhook receiver.

## Result at handover (Stage 11, 14 Nov 2026)

| Check | Result |
|---|---|
| Jest with coverage | **528 / 528 tests passed, 47 suites**, 286 s |
| Statement coverage | 91.1% |
| Branch coverage | 76.4% |
| Function coverage | 93.4% |
| Line coverage | 95.3% |
| Backend lint | 0 problems |
| Frontend lint | 0 problems |
| Production build | passes, no chunk-size warning |
| OpenAPI completeness | every route documented (191 paths) |

**Growth by stage:**

| Stage | Tests |
|---|---|
| 8 | 473 |
| 9 | 496 |
| 10 | 517 |
| 11 | 528 |

## What the suites cover (tests per file, largest first)

| Area | Files (tests) |
|---|---|
| Stock engine | stock-engine (32), warehouses (22), reconciliation-queue (14), inventory (10), transfers (12), manufacturing (13), sales (8), purchasing (10), products (9), calculations (9) |
| Imports | imports (24), spreadsheet (11), uploads (7) |
| Integrations | channelConnectors (25), integration-engine (23), whatsapp (23 integration + 15 unit), tally (16), tallyXml (10), order-sync (8), oauth (8), integrationHttp (8), shopify-compliance (5), oauthHelpers (5), integrationSettings (5), integration-simulator (5), channel-connectors (4) |
| Billing and owner | billing (26), owner-control (16), pricing (11), reminders (12), reminderJob (2), platform-audit (3) |
| Security and access | auth (11, including cookie and CSRF), security (9), passwords (8), tenancy (7), access (5), brands (8) |
| Job work | jobwork (10) |
| Platform | migrations (6), migration-0002 (4), migration-0004 (1), openapi (3), events (3), reports (4) |
| End to end | business-scenario (1): buy, produce, transfer and sell across two units, checking every balance and cost |

These counts are `test(...)` blocks; a few use `test.each`, so Jest's total
of 528 is a little higher.

## Scenarios from the specification (§16)

| Scenario | Test |
|---|---|
| Simultaneous withdrawals | `inventory.test.js` (10 concurrent withdrawals of 3 at a balance of 10) |
| Reservation conflicts | `manufacturing.test.js`, `stock-engine.test.js` (20 orders racing for 10 units) |
| Partial goods receipts | `purchasing.test.js` |
| Another company tries to access stock | `tenancy.test.js` |
| Failed payment webhook | `billing.test.js` |
| Marketplace order, duplicate webhook, deducted once, cancel, restore, failure, retry | `stock-engine.test.js`, `channelConnectors.test.js`, `integration-engine.test.js` |
| Job work full cycle with costing | `jobwork.test.js` |

## Manual and browser checks

Each stage ended with a Playwright run against a production build in
staging mode. The screenshots are in `docs/screenshots/`. The Stage 11 check
is kept in the repo as `tests/end-to-end/smoke.py` (18 checks; run it against
a server with demo data, see its README). It passed again after the folder
restructure.

The Stage 11 run checked:

- the cookie session, CSRF and sign-out;
- that each page loads its own chunk;
- downloads;
- the operator redirects;
- the owner console.

The only console errors were the two the test caused on purpose.

## Known gaps

- **Low-coverage files.** These need real outside services, so staging
  checks cover them:
  - `monitoring.js` (Sentry) 20%;
  - the live Razorpay gateway 29%;
  - `logger.js` 63%;
  - `errorHandler.js` 64%.
- **The Stage 6 flake.** One `business-scenario` failure in Stage 6 was not
  reproduced in later runs.
- **No CI.** Run `npm test` before every deploy. A GitHub Actions workflow is
  a recommended next step.
- **No load tests.** Concurrency correctness is tested; speed under heavy
  load is not measured.
