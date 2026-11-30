# Stage 4 report - CSV/Excel import and stock distribution preparation

Date: 13 Nov 2026 · Repo: `stockflow-cloud`

## What was asked

From Part 3 of the brief: upload → auto-detect columns → mapping → preview →
validation (missing SKU, duplicates, negatives, invalid values) → confirm →
central inventory → sync → history. Older files must not overwrite newer
movements, there must be a way to sort out conflicts, and CSV stays as a backup
after Tally is connected. Stock distribution preparation: decide what each
sales channel is offered, without channels ever holding the master balance.

## What was built

| Area | Files |
|---|---|
| Spreadsheet reading/writing (no new dependency) | `backend/src/utils/spreadsheet.js` |
| Import models | `models/StockImport.js`, `models/StockImportRow.js` |
| Import logic | `inventory/importService.js` |
| Channel shares | `models/ChannelAllocation.js`, `inventory/availabilityService.js` (`channelStock`, `distribution`, `applyRule`) |
| Event bus | `events/index.js` |
| HTTP | `controllers/importController.js`, `routes/index.js`, `validators/operationValidators.js`, `config/openapi.js` |
| Background job | `jobs/index.js` (`import.apply`) |
| Screens | `frontend/src/pages/StockImportPage.jsx`, channel shares in `pages/StockControlPage.jsx`, `features/inventory/importsApi.js`, `utils/download.js` |
| Permissions | `imports:write`, `channels:allocate` (admin, manager) - backend and frontend |
| Demo data | one applied shelf count with an error line; shares for SHOWER-SET (Amazon 50%) and KITCHEN-MIXER (Flipkart max 2) |
| Sample | `docs/user-guides/samples/stock-count-sample.csv` |

### How the "older file" rule works

A stock count is dated (`asOf`). For each line:

```
books then = current balance - net ledger movements after asOf
change     = counted - books then
```

So sales and receipts after the count are kept. A line for an item whose
newer count was already applied goes to **review** (`NEWER_COUNT`). A person
can skip it or apply it anyway; applying it ignores the newer count's own
correction so the result is what the person expects (this was a bug found by
the tests, see below). Lines that would go below reserved + on hold, or below
zero, also go to review and can only be skipped.

### Safety

- Each line is checked again inside its own transaction, applied through
  `inventoryService` (the only stock writer) as `STOCK_IMPORT`, and marked
  applied in that same transaction. A retried background job or a crash
  half-way never applies a line twice (tested).
- `previewed → applying` is one atomic update, so three "Apply" clicks at the
  same moment apply the file once (tested).
- The same bytes as an earlier applied file need `allowDuplicate` (409 otherwise).
- Uploads: the bytes decide the type; macro files and executables are
  refused; 10 MB / 20,000 lines / 60 columns; formulas are never evaluated;
  cells that look like formulas are escaped in files we write (CSV injection).
- Unit access is checked on every route; the tests cover a manager of
  another unit, an operator and a viewer.
- Imports write central stock only. Every stock row they change publishes
  `stock.changed` (unit and item) from the `Inventory` model hook, like any
  other stock change; timed syncs remain the safety net. *(Wording corrected
  in Stage 11: the event is not import-specific and carries no SKU list.)*

### Channel shares

The per-channel figure = the Stage 3 sellable figure, then the channel's
share: none = everything, `percent` = rounded down, `cap` = at most N, `off` = 0.
Shares only cap what is advertised; every order still reserves from the one
central balance, so shares adding up to over 100% cannot oversell.

## Migrations

None needed. Stage 4 adds three new collections and one movement type;
no existing document changes. Mongoose creates the new indexes at start-up.
The start-up run against the seeded database showed migrations 0001-0003
still finishing as no-ops.

## Tests and checks (all run, results real)

| Check | Result |
|---|---|
| Full Jest with coverage | **27 suites, 290 tests, all passing** (Stage 3: 25 / 258) |
| Coverage | statements 88.45%, branches 73.49%, functions 89.46%, lines 92.74% (all up from Stage 3) |
| New: `tests/integration/imports.test.js` | 21 tests: CSV with a title line, xlsx, every error code, count with later sales, newer-count conflict and forced apply, reserved stock between preview and apply, add mode with cost, duplicate file, triple confirm, background job + re-run, bad files and 413, settings errors, name matching, event, unit access and roles, shares (percent/cap/off/all), multi-unit manager, permission checks |
| New: `tests/unit/spreadsheet.test.js` | 11 tests: CSV quoting/BOM/delimiters/line numbers/limits, xlsx round trip, Excel dates, formula escaping, number and date parsing, column guessing |
| Frontend unit tests | 3/3 |
| ESLint (backend, frontend, tests) | 0 errors; only the 7 warnings that were already there |
| Production build (Vite) | OK |
| Live app (port 4100, production mode) | seed ran; API walk-through with the sample file: upload → header found on line 2 → preview (2 ok, 4 errors) → apply → `STOCK_IMPORT` lines `IMP-00002` → problems CSV |
| Browser (Playwright) | upload → mapping → preview → Errors filter → apply → problems download → history; shares modal (30% of 111 = 33 shown); viewer sees no Stock import menu, no Shares buttons, and `/imports` sends them away. No console errors |

## Bugs found and fixed in this stage

1. Preview read the mapping back from the saved Mongoose Map, so every line
   looked like it had no SKU (found by the first test run).
2. Applying an older count by hand counted the newer count's correction as a
   "later movement" (wrong result, found by a test).
3. A review batch with one invalid decision stopped half-way and left the
   summary stale; decisions are now all checked first.
4. Choosing today's date in the evening was refused as "in the future"
   (found in the browser check at 8 pm IST).
5. A file over 10 MB (or JSON over 1 MB anywhere) returned 500; now 413
   `PAYLOAD_TOO_LARGE`.
6. A manager with two units saw each SKU twice on Channel stock with no unit
   label; figures are now summed over their units.
7. The Channel stock table got too wide with the four channel columns and cut
   off the SKU; reserved / on hold / safety now share one column.

## Decisions made

- No new npm package: the xlsx reader is about 150 lines on Node's `zlib`.
  Old `.xls` is refused with a clear message (save as `.xlsx` or CSV).
- The uploaded file is not stored, only its lines (smaller, nothing to clean up).
- Item names are matched only when exactly one item in the unit has that
  name - never a guess.
- Import routes are not behind a module check, the same as the other
  inventory routes (inventory is in every plan).
- Tally rule extended: `STOCK_IMPORT` from a CSV is posted to Tally like an
  adjustment; a stock read that came from Tally (Stage 5) is never posted back.

## Known limits

- Channel stock still lists raw materials that have a company SKU. Which SKUs
  go to which channel is decided by the channel SKU mapping in Stage 6.
- Nothing listens to `stock.changed` yet (connectors arrive in Stages 6-7).
  *(Since Stage 6 the integration scheduler listens and queues a stock push.)*
- The in-process event bus works within one server; with several servers the
  timed sync jobs cover the gap.
- Only the first sheet of a workbook is read.

## Next

Stage 5 - TallyPrime Bridge.
