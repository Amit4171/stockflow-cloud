# Stage 5 report - TallyPrime Bridge

Date: 13 Nov 2026. Status: **complete, Pending External Configuration**
(no real TallyPrime available; everything is tested against a simulator that
speaks Tally's XML).

## What was asked

A TallyPrime integration with full architecture and code, a simulated
connection, secure credentials, a configuration screen, error handling,
retries, sync history and connection status, marked "Pending External
Configuration", with exact documentation of what a live connection needs.

## What was built

| Part | Where |
|---|---|
| Tally Bridge for the customer's PC (CLI, sync loop, Tally client, cloud client, DPAPI token store, rolling log, simulator, packager, Windows Task Scheduler scripts) | `tally-bridge/` |
| Tally XML, shared by cloud and bridge | `shared/utilities/tallyXml.js` |
| Generic integration models and helpers (reused by Stages 6-8) | `models/IntegrationConnection`, `IntegrationLog`, `ExternalItem`, `ExternalItemLink`; `integrations/core/connections.js` |
| Connections, pairing, mapping, stock comparison, bridge reports | `integrations/tally/tallyService.js` |
| Outbox: ledger -> vouchers, lease, results, retries | `integrations/tally/postingService.js`, `models/TallyPosting.js` |
| Bridge authentication and API | `integrations/tally/bridgeAuth.js`, `routes/tallyBridge.js` |
| Screen API, validation, permissions, OpenAPI | `controllers/tallyController.js`, `validators/integrationValidators.js`, `routes/index.js`, `config/permissions.js`, `config/openapi.js` |
| Screen: Integrations > Tally (connect, pairing code, status, commands, postings, mapping, stock vs Tally, settings, history) | `frontend/src/pages/TallyPage.jsx`, `features/integrations/tallyApi.js` |
| Demo connection in the seed | `scripts/seed.js` |
| Docs | `docs/integrations/tally.md`, `tally-bridge/README.md`, API/database/architecture docs, credentials checklist section B |

How it fits together, the posting rules and the full API are in
[docs/integrations/tally.md](../integrations/tally.md).

### Safety properties and how they are enforced

| Property | Enforced by |
|---|---|
| A ledger line reaches Tally at most once | unique index on `tallyPostings.movements`; posting key unique per connection; REMOTEID fixed per posting so a re-send alters in Tally |
| Reservations, holds and stock read from Tally are never posted | `POSTABLE_TYPES` list; imports with source `tally` are skipped as `FROM_TALLY` and cannot be retried |
| A unit's movements go to one Tally company only | `409 UNIT_ALREADY_LINKED`; `COMPANY_MISMATCH` if the bridge reads another company |
| History before connecting is not back-posted | `postFrom` + `postFromId` (exact ledger position) |
| Quantities are not posted into a Tally item kept in another unit by accident | `409 UNIT_DIFFERS` unless confirmed; never auto-matched; excluded from stock counts |
| Secrets | pairing code and bridge token stored as SHA-256 only; pairing code single-use, 15 minutes; token encrypted with DPAPI on Windows; revoke takes effect on the next call |
| Tenant isolation | connection loaded through the tenant-scoped models; the bridge token resolves to exactly one tenant and connection; tested with a second company |
| Tally overload / outages | 300 ms between vouchers; stop posting while Tally is unreachable (does not use up tries); back-off 30 s doubling to 1 h; parked after 8 tries; 5-minute lease returns abandoned vouchers |

## Migrations

None. Stage 5 adds five new collections and changes no existing document
(the ledger is only read). Mongoose builds the new indexes at start-up. The
preview start-up ran migrations 0001-0003 as no-ops and seeded the new demo
connection without errors.

## Tests and checks (all run, results real)

| Check | Result |
|---|---|
| Full Jest suite (`npx jest --coverage`) | **29 suites, 323 tests passed** (Stage 4: 27 / 290). Coverage: statements 88.61%, branches 73.33%, functions 89.6%, lines 92.72% |
| `tests/integration/tally.test.js` | 15 tests: pairing, permissions, auto/manual mapping and unit checks, grouping and exactly-once posting, post-from, retries/dead/line errors, lease expiry, blocked postings and godowns, warehouse moves, stock comparison and stock count, skip/preview/commands, paused/offline, tenant isolation, disconnect, and an end-to-end run of the real bridge against the simulator over HTTP |
| `tests/unit/tallyXml.test.js` | 18 tests |
| `npm run test:bridge` | 10/10 |
| `npm run test:frontend` | 3/3 |
| ESLint (backend, shared, bridge, tests, frontend) | 0 errors; 7 warnings - the same 7 that existed before Stage 5 |
| `vite build` | OK |
| OpenAPI | loads, 117 paths (25 new) |
| Coverage of the new code | postingService 94% statements, tallyService 87%, bridgeAuth 96%, tallyController 88%, connections.js 64% |
| Regression check for the same-second bug | the post-from test was run with the fix removed and failed, then passed with it |
| Packaged bridge | `node scripts/package.js` built `dist/stockflow-tally-bridge`; its `status` command and its simulator ran from the packaged folder |
| Docker runtime layout | no Docker in the sandbox; the runtime image layout (`backend/src` + `shared`) was recreated and `app.js` loaded from it |

### Verified by hand on the running app (staging mode, simulator + real bridge)

- Paired the bridge with a pairing code from the API; `status`, `once` and
  `run` worked; items, godowns and closing stock arrived; the single open
  company was selected automatically.
- An adjustment, an Amazon order dispatch and an opening count of an unmapped
  item: the first two were posted as Stock Journal and Delivery Note within
  about 20 seconds; the third waited as "Item not mapped", showed its
  movements and reason in the detail view, and was posted automatically after
  the item was mapped.
- The unit check: mapping a pcs item to the Kg item showed the warning in the
  dialog; "map anyway" saved it; the mapping and stock tabs flagged it.
- Stock vs Tally showed all six Tally items; "Make StockFlow match Tally"
  opened a stock import ready for review.
- Settings and Sync history tabs rendered with real data.
- Roles: a manager sees the page and the sync buttons but not Connect or
  Disconnect; a viewer and an operator get no Tally menu entry.
- After the fix, a fresh seed plus pairing posted only the three new
  movements and none of the seeded history.
- No browser errors other than the expected 409 from the unit check.

Screenshots: `docs/screenshots/tally-postings.png`, `tally-stock.png`,
`tally-unit-check.png`.

## Bugs found and fixed in this stage

1. **Seeded history was posted to Tally.** Movements recorded in the same
   second as the connection (ObjectIds carry whole seconds) passed the
   post-from check. Fixed with `postFromId`; the test now creates history in
   the same second on purpose.
2. **pcs could be posted into a Kg item.** Added `sameUnit` and the
   `UNIT_DIFFERS` confirmation, the flags on screen, and the exclusion from
   stock counts.
3. **Generic voucher numbers.** Labels like `ADJUSTMENT` were sent as the
   Tally voucher number on every adjustment. Now only real document numbers
   are used; the movement note goes into the narration.
4. **`req.connection` overwritten.** The bridge middleware stored the
   connection on `req.connection` (Node's alias for the socket). Renamed to
   `req.integration`.
5. **List responses** for items, postings and history did not follow the
   project's `{data, pagination}` shape. Aligned.
6. **Self-closing XML tags** (`<COMPANY NAME="x"/>`) were not parsed. Fixed in
   the list parser, with a test.
7. Messages and the install guide said "Settings > Tally"; corrected to
   Integrations > Tally.

## Decisions made

- **No background job for collecting movements.** Collection runs when the
  bridge asks for work, when someone opens Postings (throttled to once per 15
  s per connection) and on demand. While the bridge is off nothing needs to
  happen: movements wait in the ledger and are collected when it returns.
- **Inventory-only vouchers.** No ledgers, parties or GST: those stay with the
  accountant, and a wrong accounting entry is far harder to undo than a
  quantity.
- **No pricing module** for integrations yet; access is by permission. The
  Owner Control Centre (Stage 10) decides module pricing.
- **Stock read never changes StockFlow directly**; it becomes a reviewed
  stock count, and only for a one-unit connection (Tally has one figure per
  company).
- **Disconnect keeps** posted vouchers and history, removes mappings and
  unposted vouchers, and is refused while a voucher is being sent.

## Known limits

- Not run against a real TallyPrime or on Windows. The checklist for the
  first pilot is in `docs/integrations/tally.md`.
- One Tally company per connection; one connection per unit.
- Items with alternate units in Tally are posted in the base unit only.
- The bridge needs Node.js on the Tally PC (no single-file executable yet).
- `integrations/core/connections.js` is at 64% statement coverage; its
  untested branches are for providers that arrive in Stages 6-8.
- Carried over from Stage 4 (to Stage 11): StockImportPage banner wording;
  an `events/` unit test; three extra import integration tests.

## Next

Stage 6: the shared integration engine and the Integration Control Centre,
built on the generic connection, log and item-link models from this stage.
