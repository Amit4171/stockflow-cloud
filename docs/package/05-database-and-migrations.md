# 5. Database and migrations

Detailed document: [../database/design.md](../database/design.md). It covers
every collection, its fields, indexes and relationships.

## Requirements

- MongoDB **replica set**: Atlas always is; locally the in-memory server
  starts as one. Stock movements use multi-document transactions.
- Atlas **Flex or M10** for real customers. The free M0 tier has no backups.

## Collections by area

| Area | Collections |
|---|---|
| People and organisation | `tenants`, `users`, `brands`, `businessUnits`, `warehouses` |
| Catalogue | `products`, `companySkus`, `billsOfMaterials` |
| Stock | `inventory` (balance per warehouse and item), `stockMovements` (the ledger), `reconciliationRuns`, `stockImports`, `stockImportRows`, `channelAllocations` |
| Documents | `purchaseOrders`, `materialReceipts`, `productionOrders`, `stockTransfers`, `salesOrders`, `invoices`, `jobWorkOrders`, `channelOrders` |
| Partners | `suppliers` (with `jobWorker`), `customers` |
| Integrations | `integrationConnections` (credentials encrypted), `externalItems`, `externalItemLinks`, `webhookInbox`, `integrationLogs`, `tallyPostings`, `whatsappMessages`, `whatsappTemplates`, `simulatedChannels` |
| Platform and billing | subscription and contract on `tenants`, `billingPayments` (amounts in paise), `priceBooks`, `quotes`, `entitlementChanges`, `webhookEvents` (Razorpay events already handled), `emailLogs` (secrets masked), `platformAuditLogs` |
| Plumbing | `jobs` (queue), `idempotencyRecords`, `counters` (document numbers), `auditLogs`, `migrations` |

## Safety nets in the database itself

- `inventory` has a collection validator: `quantity >= 0`, `reserved >= 0`,
  `reserved <= quantity`. Even a future bug can't write negative stock.
- Unique indexes:
  - `(tenant, channel, externalOrderId)` on channel orders, so a repeated
    webhook can't create an order twice;
  - `tallyPostings.movements`, so a ledger line can be in only one Tally
    posting;
  - document numbers per tenant.
- `counters` are incremented inside the caller's transaction. An aborted
  action does not skip a number (for example `PO-U2-00012`).

## Migrations

Migrations live in `backend/src/migrations/`. They are numbered, and each is
an idempotent `up({ db, log })`. They run on start-up when
`RUN_MIGRATIONS_ON_START=true` (the default), or with `npm run migrate`. They
run in order, once each, and are recorded in `migrations`. A migration marked
`backupFirst` first writes a full backup to `backups/pre-<name>-<time>/`
(change the folder with `MIGRATION_BACKUP_DIR`). This is skipped on an empty
database.

| # | What it does |
|---|---|
| 0001 | Renames plans: Pro becomes Business and Custom becomes Enterprise (current and scheduled plans; old payments keep their id) |
| 0002 | Warehouses and company SKUs: a `MAIN` warehouse per unit; every stock row and past movement put in it (history unchanged); the old `{unit, product}` unique index dropped only after every row has a warehouse; company SKUs from existing catalog keys |
| 0003 | Stock holds and reservations: `blocked` and `safetyStock` set to 0 on old stock rows, `reservedQuantity` to 0 on old sales lines; stock policy left unset so nothing behaves differently |
| 0004 | Brands and job work: sets `jobWorker: false` on old suppliers (so "not a job worker" searches find them) and builds the new indexes; never drops one |
| 0005 | Price book: saves the built-in prices as price book version 1 (published), and pins every active paid subscription to version 1, so a later price change waits for its renewal |

Stage 11 added no migration. The next number is **0006**.

**Writing a new one:**

- copy the pattern;
- make it safe to run twice;
- set `backupFirst` if it changes existing data;
- add a test in `tests/integration/migrations.test.js`.

**On Render the disk is temporary.** Before a deploy with a data migration,
take your own backup to safe storage ([section 14](14-backup-restore-rollback.md)).

## Pagination and money

- Lists: `?page=&limit=`, with a default of 20 and a maximum of 100. The
  answer carries `pagination`.
- Stock values are in rupees. **Payments are stored in paise**, while price
  book and quote prices are in rupees.
- Everything is INR; there is no multi-currency.
