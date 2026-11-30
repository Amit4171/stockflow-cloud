# Stage 2 report: warehouses, company SKUs, warehouse-aware ledger

Date: 13 Nov 2026 · Decisions used: **D1** (several warehouses per unit,
existing stock to a default warehouse, history kept) and **D2** (items stay
per unit, plus a company-level SKU).

## In one paragraph

Every business unit now has warehouses. Stock is stored per warehouse and
every stock movement records its warehouse. Each unit has one default
warehouse, `MAIN`. Anything that doesn't pick a warehouse uses MAIN, so
purchases, production, transfers and sales behave exactly as before. All 186
tests from Stage 1 still pass with no changes to them. A new migration moves
existing databases across safely, taking a backup first. Company SKUs give each
product one code across all units. New screens: **Warehouses** and **Company
SKUs**. The Inventory screen can filter by warehouse, show stock split by
warehouse, and move stock between warehouses.

## What was built

| Area | What | Where |
|---|---|---|
| Data | `Warehouse` model: one default per unit, enforced by a database index | `backend/src/models/Warehouse.js` |
| Data | `CompanySku` model, linked to items by `catalogKey` | `backend/src/models/CompanySku.js` |
| Data | `warehouse` added to stock rows (unique per warehouse + item) and to ledger lines; new movement types `WAREHOUSE_OUT` / `WAREHOUSE_IN` | `models/Inventory.js`, `models/StockMovement.js` |
| Engine | Every stock function takes an optional warehouse and falls back to the default; it refuses a warehouse from another unit and stops switched-off warehouses receiving stock; new `moveBetweenWarehouses` | `backend/src/inventory/inventoryService.js` |
| Engine | Shared steps that add warehouse rows back up to "item in unit" (weighted cost; a unit with one warehouse passes through unchanged) | `backend/src/inventory/stockAggregation.js` |
| Screens/API | Stock list, low stock, valuation report, dashboard and item page all use the warehouse totals | `stockService.js`, `reportService.js`, `productService.js` |
| API | `/api/warehouses`, `/api/skus`, `/api/inventory/move`; a `warehouse` option on stock list, ledger and adjust | `routes/index.js`, new controllers, services and validators |
| Permissions | `warehouses:manage` and `skus:write` (admin, manager), `inventory:move` (admin, manager, operator) | `config/permissions.js` and the frontend copy |
| Automatic | New unit → MAIN warehouse. New item → stock row in the default warehouse + company SKU. Changing an item's catalog key → SKU created if missing | `unitService.js`, `productService.js` |
| Migration | `0002-warehouses-and-company-skus` (details below) | `backend/src/migrations/` |
| Migration runner | Migrations marked `backupFirst` get a full backup automatically when the database has data | `migrations/index.js` |
| Screens | Warehouses page, Company SKUs page, Inventory warehouse filter / split / Move / warehouse picker in Adjust, warehouse column in the ledger, warehouse split on the item page | `frontend/src/pages/WarehousesPage.jsx`, `CompanySkusPage.jsx`, `InventoryPage.jsx`, `ProductsPage.jsx` |
| Demo data | Each demo unit has MAIN; U1 also has an empty "Back godown, Peenya" (GD2) | `backend/src/scripts/seed.js` |

### Migration 0002, step by step

1. Writes a full backup to `backups/pre-0002-…/` (only when there is data).
2. Creates a `MAIN` default warehouse for every unit in every company.
3. Puts every existing stock row and every past movement into its unit's MAIN.
   Quantities, reservations, costs and history are not changed (the test
   compares them before and after).
4. If any stock row points at a unit that doesn't exist, it **stops** and
   changes nothing more, so a person can look at it.
5. Only then drops the old "one row per (unit, item)" unique index. This
   removes no data. The new unique index is (warehouse, item).
6. Creates company SKUs from existing catalog keys, separately for each company.

It is safe to run twice. It runs on its own when the server starts, or with
`npm run migrate`.

**Startup order (checked):** the server builds indexes before it runs
migrations. The new indexes were chosen so they build fine on an old database
(a different key, not the old key with new options), so startup can't fail
before the migration has run.

## Changed behaviour (please read)

- **Stock list rows:** still one row per item per unit, with a new
  `warehouses` split. `_id` and `avgCost` are unchanged for units with one
  warehouse. With two or more warehouses, `avgCost` is the quantity-weighted
  average.
- **Low stock:** always judged on the unit total, because the reorder level is
  set per item per unit. I found and fixed this during the browser check: a
  small second godown was wrongly marked "LOW".
- **`INSUFFICIENT_STOCK` errors** now name the warehouse, for example
  "… in MAIN: 3 available".
- **Stock rows created directly:** item creation no longer writes the stock
  row itself; it goes through the engine. This is internal only.

## Tests actually run

All run in this sandbox on 13 Nov 2026:

| Command | Result |
|---|---|
| `npx jest` (full backend, with coverage) | **23 suites passed, 212 tests passed**, 94.6 s |
| Coverage | statements 88.36%, branches 71.6%, functions 88.43%, lines 92.3% (Stage 1: 87.57 / 70.66 / 87.35 / 91.63) |
| `npm run test:frontend` | 3/3 passed |
| `npm run build` (frontend) | OK |
| ESLint `no-undef` / `jsx-no-undef` on all changed frontend files | 0 errors (I made sure it can fail by testing a file with a planted mistake) |
| Proof the new tests can fail | Made the engine ignore the chosen warehouse on purpose: 10 of 21 warehouse tests failed. Then restored the code. |

New tests (26):

- `tests/integration/warehouses.test.js` (22):
  - default warehouse for new items and units;
  - old callers land in the default;
  - separate balances per warehouse;
  - wrong-unit and switched-off warehouses are refused;
  - **8 parallel issues from one warehouse never oversell it**;
  - unit totals with weighted cost and the warehouse split;
  - the stock report and item page agree with the list;
  - unchanged numbers for single-warehouse units;
  - moves (cost carried, totals unchanged, ledger lines, nothing half-done on failure, **6 parallel moves**);
  - permissions (viewer, operator, manager of another unit);
  - default switching;
  - switch-off rules;
  - adjusting a chosen warehouse;
  - company SKU create, link and visibility per unit;
  - **company isolation** (another company's warehouse or SKU gives 404; it can't adjust stock into another company's warehouse);
  - low stock judged on the unit total.
- `tests/integration/migration-0002.test.js` (4):
  - a Stage-1-shaped database (old index, rows with no warehouse, two companies) migrated with the backup check;
  - re-run does nothing;
  - safe stop on bad data (the index is kept);
  - an empty database gets no backup.

### Live check on the preview (seeded demo data)

- **API:** I moved 5 × U1-A001 from MAIN to GD2 through the API. The stock
  valuation was ₹2,36,313.71 before and after. The ledger shows
  `WAREHOUSE_IN 5 GD2`. The dashboard returned 200.
- **Browser:** headless Chromium opened Warehouses, Company SKUs, Inventory,
  the split view and the Move dialog with **no console errors**. These are
  the screenshots where I found the "LOW" problem described above.

## Still open / not in Stage 2

- **Purchases, production, transfers and sales don't ask for a warehouse yet.**
  They use the default warehouse. Picking a warehouse on those documents fits
  best with Stage 3 (reservations at order confirmation, D4), so it is planned
  there.
- **Per-plan warehouse limits** (Part 6, the owner sets limits) are not
  enforced yet. Warehouses are unlimited on every plan. This belongs to the
  Owner Control Centre (Stage 10). I didn't add a limit, because that would
  quietly change what customers get.
- **Blocked, safety, in-transit and channel-allocation quantities** (Part 2)
  are Stage 3.
- **Mapping warehouses to Tally godowns or marketplace locations** is planned
  for Stages 5 and 7. Warehouse codes can't be changed, so they are ready to
  map.
- **On Render the disk is temporary.** The automatic pre-migration backup is
  written to the server's disk. Before deploying Stage 2 on real data, also run
  `npm run backup` (or `scripts/backup.ps1`) to storage you control.
- The new screens were checked in headless Chromium only, not on a phone.

## Credentials or approvals needed for Stage 2

None. Stage 2 uses no outside service.

## Commits (in order)

```
bec3b1e Keep stock per warehouse inside each unit
cafc2b6 Migration 0002: default warehouse per unit and company SKUs
305d281 Warehouse and company SKU APIs
0767ea0 Tests for warehouses, company SKUs and migration 0002
daae32c Judge low stock on the unit total in the per-warehouse view
b7bc985 Warehouse and company SKU screens
6da23b9 Docs for Stage 2: warehouses, company SKUs, migration 0002
2023632 Document MIGRATION_BACKUP_DIR in the backend env example
```

## Next: Stage 3 (reservations, concurrency, reconciliation)

- Quantities: physical, reserved, blocked, safety, available
  (= physical − reserved − blocked − safety), and in-transit.
- Reserve stock atomically when a sales order is confirmed (D4).
- Idempotency keys and external order ID mapping, to protect against
  duplicate webhooks.
- Cancel and return flows.
- Reconciliation reports.
- Choosing a warehouse on sales, purchase and production documents.
