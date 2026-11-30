# Architecture

StockFlow is a fairly ordinary MERN app. The interesting part is not the stack but
the rule that sits underneath everything: **stock belongs to a business unit, and
it only ever changes through one code path.** Most of the decisions below come
back to that.

## Layout

```
frontend/  React + Vite SPA (Redux Toolkit / RTK Query, Tailwind, Recharts)
backend/   Express API on MongoDB via Mongoose
tests/     Jest + Supertest, runs against an in-memory replica set
docs/      you are here
scripts/   one-off maintenance scripts (migrations, backups) - filled in Stage 1
deploy/    hosting config (Render, environment templates) - filled in Stage 1
```

The root `package.json` uses npm workspaces, so `npm install` once at the root
covers both apps. `npm run dev` starts the API on :4000 and Vite on :5173 (Vite
proxies `/api` to the API, so the browser only ever talks to one origin).

## Request flow on the server

```
route  ->  authenticate  ->  authorize(permission)  ->  validate(zod)  ->  controller  ->  service  ->  models
                                                                                            |
                                                                                   inventoryService
```

- **routes/** wires paths to middleware and controllers. All routes live in a
  single `routes/index.js` on purpose: you can see the whole API surface and
  its permission requirements on one screen.
- **middleware/**
  - `auth.js`: verifies the JWT, loads the user and rejects deactivated accounts.
    `authorize()` checks the role against `config/permissions.js`.
  - `validate.js`: parses `body`/`query`/`params` with Zod and replaces them with
    the parsed values, so coercion (`"20"` -> `20`) happens in one place.
  - `errorHandler.js`: turns `AppError`, Zod errors, Mongo duplicate-key errors
    and transaction write conflicts into the standard error envelope.
- **controllers/** are thin. They pull things off `req`, call a service and
  shape the response. No business rules live here.
- **services/** hold the actual logic. Each service function that writes takes
  the current `user` so it can check unit access and write the audit log.

### Two layers of access control

1. **Role -> capability** (`config/permissions.js`). A viewer can't create a
   PO no matter which unit it's for.
2. **User -> unit** (`services/accessService.js`). Non-admin users have a list
   of units. Every service resolves the unit of the document it's touching and
   calls `assertUnitAccess`. List endpoints get a unit filter injected via
   `unitScope()`, so a U2 operator asking for `/api/inventory` simply never sees
   U1 rows. If they pass `?unit=<U1 id>` explicitly, they get a 403 rather
   than an empty list. That makes mistakes visible.

Transfers are the one place where a document is relevant to two units: the
source unit can dispatch or cancel, and only the destination unit can receive.

## The inventory engine

`inventory/inventoryService.js` is the only module that writes to `inventory`
or `stockMovements`. It exposes:

| function             | used by                                    |
|----------------------|--------------------------------------------|
| `receiveStock`       | GRNs, production output, transfer receipt, adjustments in |
| `issueStock`         | sales dispatch, transfer dispatch, adjustments out (`fromBlocked` for write-offs of held stock) |
| `reserveStock`       | starting production; confirming a sales order (on_confirm); channel orders - the last two with `respectSafety` |
| `releaseReservation` | cancelling production, sales or channel orders |
| `consumeReserved`    | completing production; dispatching reserved sales / channel orders |
| `blockStock`         | hold / release (Stage 3) |
| `setSafetyStock`     | safety stock per warehouse (Stage 3) |
| `moveBetweenWarehouses` | moving stock inside one unit (Stage 2)  |
| `defaultWarehouse`   | new units, items, and any call with no warehouse |

Since Stage 2 balances are kept per **(warehouse, item)**. Every function takes
an optional `warehouseId`; without one it uses the unit's default warehouse
(`MAIN` unless changed). That fallback is why documents written before
warehouses existed - and services that don't ask yet (purchases, production,
transfers, sales) - work unchanged. A warehouse from another unit is refused
(`WAREHOUSE_MISMATCH`), and a switched-off one can't receive stock.

Screens that show "stock of an item in a unit" add the warehouse rows back up
with the shared stages in `inventory/stockAggregation.js` (quantity-weighted
average cost; a single-warehouse unit passes through untouched).

Every function does a **single atomic `findOneAndUpdate`**, and the availability
check is part of the filter:

```js
// issueStock, simplified
Inventory.findOneAndUpdate(
  { warehouse, product, $expr: { $gte: [{ $subtract: ['$quantity', '$reserved'] }, qty] } },
  [{ $set: { quantity: { $subtract: ['$quantity', qty] } } }],
)
```

Since Stage 3 the filter uses one of two shared expressions:
`FREE = quantity - reserved - blocked` (production, transfers, adjustments,
moves) or `SELLABLE = FREE - safetyStock` (sales orders and channel orders).

If two requests race for the last 5 units, MongoDB serialises the updates on
that document. The second one no longer matches the filter, gets `null` back and
we throw `INSUFFICIENT_STOCK`. There is no read-then-write window.
`tests/integration/inventory.test.js` fires 10 concurrent withdrawals of 3
at a balance of 10. It checks that exactly 3 succeed, the rest fail with
`INSUFFICIENT_STOCK`, and the ledger still sums to the final balance of 1.

Weighted average cost is computed inside the same update pipeline, so it can't
drift from the quantity either.

As a backstop, `models/index.js` installs a collection validator on
`inventory` (`quantity >= 0`, `reserved >= 0`, `reserved <= quantity`). If
someone adds a code path later that forgets the filter, Mongo still refuses to
write negative stock.

### Central stock engine (Stage 3)

StockFlow is the master balance; sales channels never hold one. Around the
engine above sit:

- `inventory/stockPolicy.js` - the company's rules (reserve on confirm or on
  dispatch, channel buffer, what to do with returns), with old-behaviour
  defaults for companies that never set them.
- `inventory/channelOrderService.js` - channel orders: ingest (reserve, or
  save as `short`), dispatch, cancel, return. A unique
  `(tenant, channel, externalOrderId)` index plus remembered event ids make
  repeated webhooks harmless. Tested with five identical webhooks at once and 20
  orders racing for 10 units.
- `middleware/idempotency.js` - `Idempotency-Key` for any write.
- `inventory/availabilityService.js` - the per-SKU figure channels will be sent.
- `inventory/reconciliationService.js` - balance vs ledger vs open orders, and
  the fix.
- `queues/` + `jobs/` - Mongo-backed job queue with retries; nightly stock check.

**Tally posting rule (built in Stage 5):** only real stock movements are posted -
`PURCHASE_RECEIPT`, `SALES_DISPATCH`, `CHANNEL_DISPATCH`, `CHANNEL_RETURN`,
adjustments - each once, keyed by its movement id. Reservations and holds are
never posted, because no goods moved. That is what stops a sale being deducted
in Tally twice (once on order, once on dispatch).

Stage 4 adds `STOCK_IMPORT`: a correction from a CSV/Excel file is posted to
Tally like an adjustment. A stock read that came *from* Tally (Stage 5) is
never posted back - Tally already has those figures.

### Stock files and channel shares (Stage 4)

```
upload (raw body) -> security/uploads.checkUpload (bytes decide the type)
  -> utils/spreadsheet (own CSV + xlsx reader, no formulas, size limits)
  -> stockImports + stockImportRows (status: mapping)
preview -> inventory/importService.evaluateRows   (nothing written to stock)
confirm -> atomic previewed->applying claim
  -> <=300 lines inline | more: job import.apply (queues/)
  -> per line: runInTransaction( re-check, receiveStock/issueStock STOCK_IMPORT,
                                 mark row applied )
  -> finish: summary, audit, events.publish('import.completed', {skus})
     (each stock write has already published 'stock.changed')
```

- A stock count is "as of" a time. The change is worked out against the
  ledger at that time, so later movements survive, and a newer applied count
  blocks an older one (`NEWER_COUNT`). Corrections made by newer counts are
  left out of "later movements" so a person forcing an older count gets the
  number they expect.
- `events/` is a small in-process event bus. `stock.changed` lets Stage 6
  connectors push quickly; their timed sync jobs remain the safety net, so a
  lost event only means a slower update.
- `inventory/availabilityService` adds `channelStock` / `distribution`:
  the Stage 3 sellable figure, then each channel's share
  (`channelAllocations`). Shares cap what is advertised; reservations still
  come from the one central balance.
- No new dependencies: the xlsx reader uses Node's `zlib`.

### TallyPrime bridge (Stage 5)

```
ledger (stockMovements)
  -> integrations/tally/postingService.collect   (by _id, from postFromId / last look - 10 min)
  -> tallyPostings (pending | blocked UNMAPPED_ITEM | skipped)
Tally Bridge (customer PC) --HTTPS--> /api/tally-bridge/postings/lease
  -> voucher XML (shared/utilities/tallyXml, REMOTEID per posting)
  -> TallyPrime :9000 on localhost -> result -> posted | failed (back-off) | dead
Bridge also sends: heartbeat (30 s), stock items + godowns (6 h), closing stock (1 h)
```

- The bridge only makes outgoing calls; TallyPrime's port is never exposed.
- The outbox is the only path to Tally, and a unique index on
  `tallyPostings.movements` means a ledger line can be in one posting only.
- `integrations/core/connections.js` holds what every integration shares
  (loading a connection, presenting it, health, sync history), so Stage 6-8
  connectors reuse it.
- Details: [docs/integrations/tally.md](../integrations/tally.md).

### Transactions

`utils/transaction.js` exports `runInTransaction(fn)`. It starts a session, runs
`fn(session)` inside `withTransaction` (which retries on transient write
conflicts), and passes the session down through every service call. These run
inside a transaction:

- receiving a GRN (stock + PO received quantities + receipt document)
- starting / completing / cancelling production
- dispatching / receiving / cancelling a transfer
- confirming / dispatching / cancelling a sales order, creating an invoice
- every channel order action, holds, and fixing a stock check

Production completion and transfer receipt were the ones the brief called out
explicitly. In practice anything that touches more than one document needs it,
so they all go through the same helper.

Transactions need a replica set. In dev and tests we start
`mongodb-memory-server` as a single-node replica set (`config/db.js`). In
production, point `MONGO_URI` at Atlas or any replica set.

## Document numbers

`models/Counter.js` holds one sequence per key, e.g. `PO:U2` for documents or
`ITEM:<unitId>:F` for item codes. `services/numberingService.js` increments it
atomically with `$inc` inside the caller's transaction. That gives
`PO-U2-00012`, `GRN-U2-00031`, and so on. If the transaction aborts, the
increment rolls back with it, so numbers don't get skipped on failures. The
same mechanism is why 20 concurrent item creates in one unit can't produce a
duplicate code (`tests/integration/products.test.js`).

## Client

- **store/**: Redux Toolkit store with two small slices (`auth`, `ui`) plus the
  RTK Query API slice. `auth` keeps the profile and a `signedIn` flag in
  localStorage, never the token.
- **services/api.js** is the base API. Since Stage 11 the login lives in an
  HttpOnly cookie the browser sends by itself; the client only adds the
  `X-Requested-With: StockFlow` header the server's CSRF check wants. It logs
  out on 401 and defines the cache tags. Each `features/*/...Api.js` file injects its
  endpoints. Any mutation that moves stock invalidates `STOCK_TAGS`, so
  inventory, dashboard and reports refetch on their own without manual wiring.
- **layouts/AppLayout.jsx** holds the sidebar and the unit switcher. The active
  unit lives in the `ui` slice and every page passes it as `?unit=`. "All my
  units" just omits the param and lets the server scope it.
- **utils/permissions.js** mirrors the server's role map, so buttons a user
  can't use are hidden. The server is still the authority; the client copy is
  only there for UX.

The production build splits React, Redux and Recharts into separate chunks,
and since Stage 11 every page except sign-in is loaded on first use
(`React.lazy` in `routes/AppRoutes.jsx`, a `Suspense` around the layout's
outlet). The first load is about 404 kB of script; charts, Billing and the
Platform console only load for people who open them.

## Things deliberately left out (for now)

- No soft deletes. Items, partners and units get deactivated, never deleted,
  because historical movements reference them.
- Reorder alerts are still computed on read (`available <= reorderLevel`),
  not by a background job. The job queue (Stage 3) is used for the nightly stock
  check and later for syncs.
- No multi-currency. Everything is INR.
