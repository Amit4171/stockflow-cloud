# Stage 3 report: central stock engine (reservations, holds, concurrency, reconciliation)

Date: 13 Nov 2026 · Decisions used: **D3** (job queue in MongoDB) and **D4**
(sales orders reserve stock at confirmation).

## In one paragraph

StockFlow now keeps the single master stock figure that every sales channel
will read from. Stock can be put on hold (damaged, QC) and given a safety
cushion, and the system works out what is really sellable. Sales orders can
hold stock the moment they are confirmed. Orders from sales channels are
reserved, shipped, cancelled and returned against central stock, and the same
order or webhook arriving twice never reserves twice. Twenty orders racing for
ten units: exactly ten win. A stock check compares every balance with its
history and with open orders, runs every night by itself, and an admin can fix
what it finds. A small job queue with retries runs this and will run the syncs
in later stages. New screen: **Stock control**.

## What was built

| Area | What | Where |
|---|---|---|
| Engine | `blocked` and `safetyStock` on each stock row. Two shared checks used inside every atomic update: FREE (on hand − reserved − on hold) and SELLABLE (FREE − safety). Hold / release / safety / write-off from hold | `inventory/inventoryService.js`, `models/Inventory.js` |
| Ledger | `blockedChange` on ledger lines; new types `STOCK_BLOCK`, `STOCK_UNBLOCK`, `CHANNEL_DISPATCH`, `CHANNEL_RETURN`, `RECONCILIATION` | `models/StockMovement.js` |
| Stock rules | Per company: reserve on confirm / on dispatch, channel buffer, returns restock / block. Old companies keep old behaviour | `models/Tenant.js`, `inventory/stockPolicy.js` |
| Sales | Reserve on confirm, use the reservation at dispatch, release on cancel; switching the rule reserves or releases open orders and flags short ones | `services/salesService.js` |
| Documents | Warehouse on goods receipts, sales orders, production orders and transfers (both ends, including at receive) | models + services for each |
| Channel orders | Ingest (reserve, or keep as `short`), dispatch, cancel, return (good / damaged); unique per channel + order id; repeated event ids ignored | `models/ChannelOrder.js`, `inventory/channelOrderService.js` |
| Duplicates | `Idempotency-Key` header for any write, 24 h memory, body hash check | `middleware/idempotency.js`, `models/IdempotencyRecord.js` |
| Availability | Per company SKU, over active warehouses, minus buffer - the figure channels will be sent | `inventory/availabilityService.js` |
| Stock check | Ledger, hold and reservation differences; fix inside a transaction with a visible ledger line | `inventory/reconciliationService.js`, `models/ReconciliationRun.js` |
| Job queue | Atomic claim, back-off 30 s → 1 h, 5 tries then dead, `permanent` errors, stuck-job recovery, dedupe, nightly stock check | `queues/`, `jobs/`, `models/Job.js`, `server.js` |
| API | `/inventory/{hold,release,safety,availability}`, `/settings/stock-policy`, `/channel-orders…`, `/reconciliation…`, `/jobs…` | `routes/index.js`, `controllers/stockEngineController.js`, validators, `config/openapi.js` |
| Permissions | `inventory:hold`, `inventory:reconcile` (admin, manager); `inventory:reconcile_fix`, `settings:stock` (admin); `channel_orders:write` (admin, manager, operator); `jobs:manage` (admin, manager) | `config/permissions.js` + frontend copy |
| Migration | `0003-stock-holds-and-reservations` (below) | `migrations/` |
| Screens | Stock control page (5 tabs); Inventory: On hold, Sellable, In transit columns, Hold dialog, write-off from hold; warehouse pickers on Purchases, Sales, Manufacturing, Transfers (incl. "Receive into"); Sales shows "stock reserved" / "not enough stock to reserve" | `pages/StockControlPage.jsx`, `InventoryPage.jsx`, `components/WarehouseSelect.jsx`, others |
| Demo data | Demo company reserves on confirm; safety 2 on U1 faucets; 3 U1 angle valves on hold; two channel orders; one stock check | `scripts/seed.js` |

### The brief's example, checked

100 on hand. Orders of 10, 8, 5 and 7 from different channels → 30 reserved,
**70 available**, and 70 is what the availability API gives for every channel.
This is the first test in `stock-engine.test.js`.

### Migration 0003

1. Backup first (when there is data).
2. Sets `blocked = 0` and `safetyStock = 0` where missing on stock rows, and
   `reservedQuantity = 0` on old sales order lines.
3. Changes no quantity, cost or history. Leaves each company's stock rules
   unset, so existing customers see **no change in behaviour** until an admin
   chooses "reserve when confirmed".
4. Does not fill `warehouse` on open documents; they keep using the unit's
   default warehouse when acted on, which is what they did before.

Safe to run twice; tested on a database with old-shape rows.

### Tally posting rule (for Stage 5)

Post only real movements (receipts, dispatches, channel dispatches and
returns, adjustments), once each, keyed by the StockFlow movement id.
Never post reservations or holds. This is what prevents the "deducted twice"
problem.

## Changed behaviour (please read)

- **New companies** (and the demo) reserve stock when a sales order is
  confirmed, so a sales order can now be refused for lack of stock. Existing
  companies are unchanged until they switch in Stock control > Stock rules.
- "Available" now also subtracts stock on hold. Sales and channels also keep
  safety stock back; production does not.
- Low-stock alerts still use available (now excluding on-hold stock).

## Tests actually run

| What | Result |
|---|---|
| Full backend suite `npx jest --coverage` | **25 suites, 258 tests, all passed**. Coverage 87.8% statements, 92.1% lines |
| New: `stock-engine.test.js` | 32 tests |
| New: `reconciliation-queue.test.js` | 13 tests |
| New in `transfers.test.js` | receive into a chosen warehouse; another unit's warehouse refused |
| Earlier 212 tests | all still pass |
| Mutation check | a bug put into the engine and one into the queue made 8 tests fail; code restored |
| Frontend unit tests `npm run test:frontend` | 3/3 |
| Frontend lint (eslint, all of `src`) | 0 errors (3 old warnings) |
| Backend lint | 0 errors (3 old warnings) |
| Production build `npm run build` | passed |

**Live app (preview, seeded demo) - checked by hand and with a headless browser:**

- Stock rules read back `on_confirm`, buffer 0, restock.
- Channel stock: ANGLE-VALVE 53 on hand, 3 on hold → 50; PREMIUM-FAUCET 37 on
  hand, 3 reserved, safety 2 → 32.
- Shopify order #1050 posted twice with the same `Idempotency-Key`: one order,
  second reply marked `Idempotent-Replayed: true`. Reserved went 3 → 5 and
  offered stock 32 → 30. Dispatch, then return of 1 damaged →
  `partially_returned`, 1 unit on hold.
- Stock check after all that: 0 differences.
- Browser: Inventory (new columns, Hold dialog), all five Stock control tabs,
  recording a channel order from the screen ("Order saved and stock reserved"),
  running a stock check ("Everything agrees"), new sales order dialog. No
  console errors.

## Remaining issues / not done in this stage

- Availability lists raw materials too (they have SKUs). Which SKUs go to which
  channel is part of channel mapping in Stage 6.
- `channelBuffer` applies only to the channel figure, not to sales orders
  entered in StockFlow (by design; documented).
- Channel orders are recorded by hand or through the API for now. The real
  Shopify / Amazon / Flipkart connectors (Stage 7) will call the same service.
  Nothing is pushed to channels yet; the queue is ready for it.
- Reorder alerts are still worked out when a screen is opened, not by a job.
- From earlier stages, still open: no warehouse plan limit (Stage 10), no CI,
  JWT in localStorage, no 2FA, Dockerfile not built.
- Correction to the Stage 2 report: it said the backup script's help pointed to
  the wrong file and was fixed. What was actually done was documenting
  `MIGRATION_BACKUP_DIR`. No other change was made there.

## Credentials needed

None for this stage. Everything runs locally.
