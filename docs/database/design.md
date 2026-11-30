# Database design

MongoDB with Mongoose. There are 15 business collections plus one internal
`counters` collection. Schemas live in `backend/src/models/`.

The single rule that shapes the whole schema:

> **Every stock-bearing record has a `unit` field, and stock is never summed
> across units unless a report explicitly groups by unit.**

That's why `products` is per unit rather than a global catalogue. "Premium
Faucet" exists twice, as `U1-F001` and `U2-F001`, and the two records are linked
by a shared `catalogKey` (`PREMIUM-FAUCET`). It costs a little duplication, but
it means each unit can have its own code, reorder level and selling price, and
it's impossible to accidentally read U2's stock while working in U1.

## Collections

### users
| field | notes |
|---|---|
| name, email | email is unique and lowercased |
| passwordHash | bcrypt, `select: false` so it never leaks into responses |
| role | `admin` \| `manager` \| `operator` \| `viewer` |
| units | `[ObjectId -> businessUnits]`, the units this user may work in. Admins ignore it |
| active, lastLoginAt | |
| tenant | the company this user belongs to (every company collection has this field) |
| passwordChangedAt | last password change; its timestamp is the "password version" in login tokens, so older tokens stop working |
| mustChangePassword | `true` when the owner or an admin chose the password; the user must pick their own first |
| passwordReset | `{ tokenHash, expiresAt }` for a pending reset link - only a SHA-256 hash, `select: false` |

Every sign-up creates a new company with that person as its admin. Colleagues
are added by the admin from the Users page. Emails are unique across all
companies because the email alone decides which company you sign in to.

### businessUnits
`code` (unique, `^[A-Z0-9]{1,6}$`, e.g. `U1`), `name`, `type`
(`trading` / `manufacturing` / `mixed`), `address`, `active`.

### warehouses (Stage 2)
A store, godown, shop or 3PL inside one business unit (decision D1).

| field | notes |
|---|---|
| unit | owner unit |
| code | 1-12 letters, digits or dashes, e.g. `MAIN`, `GD2`. Fixed after creation (outside systems will map by it) |
| name, kind, address | kind: `store`, `godown`, `shop`, `production`, `third_party`, `other` |
| isDefault | exactly one per unit. Anything that doesn't name a warehouse uses it |
| active | switched-off warehouses keep history but can't take new stock. Only allowed when empty and not the default |

Indexes: `{tenant, unit, code}` **unique**; `{tenant, unit, isDefault}`
**unique, partial** (only `isDefault: true`), so a unit can never have two defaults.

### companySkus (Stage 2)
One code for "the same thing" across the company (decision D2). An item
belongs to a SKU when `product.catalogKey == companySku.code`; creating or
re-keying an item creates the SKU if it's missing.

Fields: `code` (normalised like catalogKey: upper case, dashes), `name`, `uom`,
`category`, `barcode`, `description`, `active`. Indexes: `{tenant, code}`
**unique**, `{tenant, barcode}` **unique, partial**. The code is fixed once created.

### products
| field | notes |
|---|---|
| unit | owner unit, required |
| code | `U1-F001`, auto-generated from unit code + `codePrefix` + per-unit sequence. Can also be given manually |
| codePrefix | 1-3 letters, e.g. `F` faucets, `R` raw materials |
| catalogKey | links the "same" item across units and to its company SKU. Defaults to the name |
| type | `raw_material` \| `component` \| `finished_good` |
| uom, category, costPrice, sellingPrice | |
| reorderLevel, reorderQuantity | drive low-stock alerts |
| preferredSupplier | -> suppliers |

Indexes:
- `{unit, code}` **unique**: the "unique per unit" rule. `U1-F001` and
  `U2-F001` can coexist, but two `U1-F001`s can't.
- `{unit, catalogKey}` **unique, partial** (only when `catalogKey` is set): a
  unit can't have two items claiming to be the same catalogue item, which would
  make transfer mapping ambiguous.
- `{unit, type, active}` for the item pickers, `{catalogKey}` for equivalents.

`unit`, `code` and `type` are immutable after creation. Changing them would
silently rewrite history.

### inventory
One row per `(warehouse, product)` since Stage 2 (before that: per `(unit, product)`).
`unit` is copied from the warehouse so unit-level screens stay one indexed match.
A unit's stock of an item is the sum of its warehouse rows
(`inventory/stockAggregation.js`); for a unit with one warehouse that sum is the
row itself, unchanged.

| field | notes |
|---|---|
| unit, warehouse, product | |
| quantity | on hand |
| reserved | held for in-progress production orders, confirmed sales orders (when the company reserves on confirm) and open channel orders |
| blocked | on hold: damaged, QC, disputed. Still on hand and valued, but can't be sold, reserved or issued (Stage 3) |
| safetyStock | kept back from sales orders and channels; production may still use it (Stage 3) |
| avgCost | moving weighted average, 4 dp |
| lastMovementAt | |

`available = quantity - reserved - blocked` and
`sellable = max(0, available - safetyStock)` are computed rather than stored,
so they can never disagree with the fields above. Every write that takes stock
out checks the right one inside the update itself (`$expr` on the row), so two
requests racing for the last units can't both win.

- `{warehouse, product}` **unique**. `{unit, product, warehouse}` for unit views.
  The old unique `{unit, product}` index is dropped by migration 0002.
- A collection-level validator (`collMod`) rejects
  `quantity < 0`, `reserved < 0` and `reserved > quantity`. Mongoose also
  rejects `blocked < 0` and `safetyStock < 0`. It's installed in
  `models/index.js#initModels`.

### stockMovements
Append-only ledger. Nothing updates or deletes these.

| field | notes |
|---|---|
| unit, warehouse, product | `warehouse` filled in by migration 0002 for older rows |
| type | `OPENING`, `ADJUSTMENT_IN/OUT`, `PURCHASE_RECEIPT`, `PRODUCTION_CONSUMPTION`, `PRODUCTION_OUTPUT`, `TRANSFER_OUT`, `TRANSFER_IN`, `TRANSFER_RETURN`, `SALES_DISPATCH`, `WAREHOUSE_OUT`, `WAREHOUSE_IN` (move inside one unit), `STOCK_BLOCK`, `STOCK_UNBLOCK` (quantity 0), `CHANNEL_DISPATCH`, `CHANNEL_RETURN`, `RECONCILIATION` |
| blockedChange | Stage 3: change to the held quantity (holds, releases, damaged returns, write-offs from hold). Summing it gives the row's `blocked` |
| quantity | **signed**: positive in, negative out |
| balanceAfter | on-hand quantity right after this movement |
| unitCost, value | value = quantity x unitCost (signed) |
| reference | `{kind, id, number}`, e.g. `{kind: 'StockTransfer', number: 'TR-U2-00008'}` |
| user, occurredAt, note | |

For any item in a warehouse, summing `quantity` over its movements there equals
that row's `inventory.quantity`.
Several tests assert exactly that.

Indexes: `{unit, occurredAt:-1}` (ledger page), `{product, occurredAt:-1}`
(item history), `{unit, type, occurredAt:-1}` (movement report),
`{'reference.id'}` (find everything a document caused), `{warehouse, occurredAt:-1}`.

### suppliers / customers
Global rather than per unit, since the same supplier often serves several units.
`code` is unique and auto-generated (`SUP-0001`, `CUS-0001`). Customers carry
`billingAddress` and `taxId` (GSTIN) for invoices.
Both have an optional `whatsapp` subdocument (Stage 8): `number` (digits with
country code, or null), `optIn`, `optInAt`, `optInBy` (user), `optInSource`,
`optedOutAt` (set by a STOP reply).

### purchaseOrders
`number` (`PO-U2-00012`), `unit`, `supplier`, `status`
(`open` -> `partially_received` -> `received`, or `closed` / `cancelled`),
`orderDate`, `expectedDate`, `lines[{product, quantity, unitPrice,
receivedQuantity}]`, `subtotal`.

Indexes: `{unit, status, orderDate:-1}` (pending orders), `{supplier, orderDate:-1}`.

### materialReceipts (GRNs)
`number` (`GRN-U2-00031`), `unit`, `purchaseOrder` (optional), `supplier`,
`lines[{product, quantity, unitCost}]`, `totalValue`, `receivedAt`, `receivedBy`.

A receipt is created in the same transaction that bumps
`purchaseOrders.lines.receivedQuantity` and adds stock. The outstanding quantity
is checked against the PO as read *inside* the transaction. If two clerks
receive the same PO at once, both transactions write the same PO document, one
of them hits a write conflict, and `withTransaction` retries it against the
fresh numbers, so the PO can't be over-received. There's a test for exactly
this in `purchasing.test.js`.

### billsOfMaterials
`unit`, `product` (the output), `version`, `outputQuantity`,
`components[{product, quantity}]`, `active`.

- `{unit, product, version}` unique. Creating a new BOM for a product bumps the
  version and deactivates the previous one.
- Components must be in the same unit as the BOM. Cycles (A needs B needs A)
  are rejected at creation with `BOM_CYCLE`.

### productionOrders
| field | notes |
|---|---|
| number | `MO-U2-00020` |
| unit, bom, product | |
| quantity, producedQuantity | planned vs actual |
| status | `planned` -> `in_progress` -> `completed` (or `cancelled`) |
| materials | `[{product, requiredQuantity, reservedQuantity, consumedQuantity, unitCost}]`, a snapshot of the BOM scaled to the order quantity |
| materialCost, unitCost | actual cost of what was consumed / produced quantity |
| plannedDate, startedAt, completedAt, cancelledAt | |

Materials are snapshotted on the order, so editing the BOM later doesn't change
orders already in flight.

Indexes: `{unit, status, plannedDate:-1}`, `{unit, completedAt:-1}` (reports).

### stockTransfers
| field | notes |
|---|---|
| number | `TR-U2-00008`, numbered by the **source** unit |
| fromUnit, toUnit | must differ |
| status | `pending` -> `in_transit` -> `received` (or `cancelled`) |
| lines | `[{fromProduct, toProduct, quantity, unitCost}]` |
| history | `[{status, at, by, note}]`, the audit trail of the transfer itself |
| requestedAt, dispatchedAt, receivedAt | |

`fromProduct` and `toProduct` are different records (`U2-F001` -> `U1-F001`).
`toProduct` is resolved by `catalogKey` when the transfer is created and stored,
so the mapping that was used is visible forever. `unitCost` is the sender's
average cost at dispatch, and it becomes the receiving cost on the other side.

Indexes: `{fromUnit, status, requestedAt:-1}` and `{toUnit, status, requestedAt:-1}`,
so both sides can list "my pending transfers" cheaply.

### salesOrders
`number` (`SO-U1-00014`), `unit`, `customer`, `status`
(`confirmed` -> `dispatched` -> `invoiced`, or `cancelled`),
`lines[{product, quantity, unitPrice, unitCost}]`, `subtotal`, `taxRate`
(default 18), `dispatchedAt`, `invoice`.

Since Stage 3 there is also `warehouse` (where it ships from), `stockShort`
(the company switched to reserving on confirm but this order couldn't be
covered) and `lines.reservedQuantity`.

When stock is held depends on `tenant.settings.stockPolicy.salesReservation`:
`on_confirm` reserves on confirmation, `on_dispatch` (the old behaviour, and
what companies from before Stage 3 keep until they switch) only checks at
dispatch. `lines.unitCost` is captured at dispatch so the sales report can show margin.

### channelOrders (Stage 3)
Orders that came from a sales channel (Shopify, Amazon, Flipkart, API, manual).
`channel`, `externalOrderId`, `unit`, `warehouse`, `status`
(`reserved`, `short`, `dispatched`, `cancelled`, `returned`, `partially_returned`),
`lines[{product, sku, quantity, reservedQuantity, dispatchedQuantity, returnedQuantity, unitCost, unitPrice}]`,
`events[{type, eventId, at, user, note}]`.

`{tenant, channel, externalOrderId}` is **unique**, which is what stops a
resent webhook from creating a second order. Event ids already in `events`
are ignored for the same action.

### idempotencyRecords (Stage 3)
One row per `Idempotency-Key`: scope (method + path), a hash of the request
body, the stored 2xx reply (plain JSON), and `expiresAt` (24 h, TTL index
removes it).

### jobs (Stage 3)
The background queue (see `backend/src/queues/README.md`). Not tenant-scoped;
each job carries `tenant`. `type`, `payload`, `state`
(`queued`, `running`, `succeeded`, `failed`, `dead`), `attempts`, `maxAttempts`,
`runAt`, `lockedBy`, `lockedAt`, `lastError`, `dedupeKey`.

### reconciliationRuns (Stage 3)
One row per stock check: `unit` (empty = whole company), `trigger`
(`manual`/`scheduled`), `rowsChecked`, `issues[{kind, unit, warehouse, product, expected, actual, difference, fixed}]`,
`fixedAt`, `fixedBy`.

### tenants.settings.stockPolicy (Stage 3)
`{salesReservation: on_confirm|on_dispatch, channelBuffer, returnHandling: restock|block}`.
Not set on companies from before Stage 3; missing values mean the old behaviour
(`inventory/stockPolicy.js` fills the defaults).

### stockImports (Stage 4)
One row per uploaded stock file: `number` (`IMP-00001`), `unit`, `fileName`,
`source` (`csv`/`xlsx`), `fileHash` (sha256, finds repeated files),
`duplicateOf`, `headers`, `headerRow`, `mapping` (field -> column index),
`mode` (`set`/`add`), `asOf`, `defaultWarehouse`, `status`
(`mapping`, `previewed`, `applying`, `completed`, `completed_with_issues`,
`cancelled`), `summary` counts, `affectedSkus`, `user`, `confirmedBy`,
`completedAt`, `job`. The file itself is not kept - only its lines.

### stockImportRows (Stage 4)
One row per line of a file, kept apart so a 20,000-line file doesn't make a
huge document: `import`, `line` (line number in the file), `raw` (the cells),
the parsed `sku`, `warehouseCode`, `quantity`, `unitCost`, the matched
`product` and `warehouse`, the figures `current`, `ledgerAtAsOf`,
`laterMovements`, `change`, and `status`, `code`, `message`, `decidedBy`,
`appliedAsOf`.

Indexes: `{import, line}` unique; `{import, status, line}` for the filters;
`{tenant, product, warehouse, appliedAsOf: -1}` to find a newer count of the
same item quickly.

### channelAllocations (Stage 4)
A channel's share of a company SKU: `sku`, `channel` (`shopify`, `amazon`,
`flipkart`, `api`), `mode` (`off`/`percent`/`cap`), `value`, `note`,
`updatedBy`. Unique `{tenant, sku, channel}`. No row = the channel sees
everything sellable.

### integrationConnections (Stages 5-7)
One row per connection to an outside system (`provider`: `tally`, `shopify`,
`amazon`, `flipkart`). `name`, `units` (a unit can be in only one Tally
connection), `status` (`pending_configuration`, `awaiting_bridge`,
`connected`, `error`, `disabled`), `mode` (`simulated`/`sandbox`/`live`),
`external.account` (Tally company, shop domain or Amazon seller id),
`settings` (provider settings such as voucher types, godown map, location,
marketplace, `schedule` overrides, stock push / order import switches),
`credentials` (each value encrypted with `ENCRYPTION_KEY`, AES-256-GCM),
`health` (last seen, last success, last error, consecutive failures),
`sync` (per task: last run, outcome, lock), `cursors` (per task: where the
next fetch starts), `webhookKey` (random, the last part of the webhook
address), `oauth` ("Connect with ...": `stateHash` - SHA-256 of the one-time
state, never the state itself - `startedAt`, `startedBy`, `connectedAt`,
`connectedBy`, `refreshExpiresAt` for Flipkart's 180-day token), `bridge`
(Tally only: token hash, pairing code hash and expiry, machine, versions,
Tally reachability, open companies, waiting commands), `postFrom` +
`postFromId`, `outboxCheckedAt`, `enabled`. Secrets are stored encrypted or
only as SHA-256 hashes; the API never returns them (credentials show as
`{ set, preview }`). Indexes: `{provider, createdAt}`, unique partial
`bridge.tokenHash`, unique partial `webhookKey`, partial
`bridge.pairingCodeHash`.

### externalItems / externalItemLinks (Stages 5-7)
`externalItems`: the outside system's items as last read (`externalId` = the
Tally stock item name, Shopify variant id, Amazon or Flipkart seller SKU;
`name`, `sku`, `group`, `baseUnit`, `quantity`, `rate`, `quantityAt`,
`lastSeenAt`, `active` - false once gone from the outside system; `meta` -
provider details such as Shopify's inventory item id, Amazon's product type,
Flipkart's product id and location, FBA/FBF flags). Unique
`{connection, externalId}`.
`externalItemLinks`: our `product` <-> `externalId` for one `connection` and
`unit`, with `matchedBy` (`code`/`sku`/`name`/`manual`), and for sales
channels the last stock sent (`lastPushedQty`, `lastPushedAt`) or the
listing's refusal (`pushError`, `pushErrorAt`), so unchanged figures are not
re-sent. Unique `{connection, product}` and `{connection, unit, externalId}`.

### webhookInbox (Stage 6)
Every webhook received, stored before it is processed: `connection`,
`provider`, `eventId` (the provider's delivery id, or a hash of the body),
`topic`, `status` (`received`, `processed`, `ignored`, `failed`), `payload`,
`result`, `error`, `attempts`, `receivedAt`, `processedAt`. Unique
`{connection, eventId}` makes repeated deliveries no-ops; index
`{connection, receivedAt}`; TTL deletes rows after 30 days. Shopify's
`customers/redact` removes the `payload` of that customer's orders early.

### simulatedChannels (Stage 6)
The pretend shop behind a connection in Simulated mode: `connection`
(unique), `listings` (`externalId`, `name`, `sku`, `baseUnit`, `quantity` last
sent, `archived`), `orders` (`externalOrderId`, `status`, `lines`,
`customerName`, `placedAt`, `updatedAt`), `nextOrderNo`. Not business data:
deleting it only resets the simulation.

### tallyPostings (Stage 5)
The outbox: one voucher per document. `connection`, `unit`, `key`
(`family:referenceId:firstMovementId`, unique per connection), `family`,
`voucherType`, `reference`, `movements` (unique across all postings, so a
ledger line can never be posted twice), `occurredAt`, `remoteId`
(`SF-<connection>-<firstMovement>`), `status` (`pending`, `blocked`,
`sending`, `posted`, `failed`, `dead`, `skipped`), `code`, `attempts`,
`nextAttemptAt`, `leasedUntil`, `lastError`, `tallyVoucherId`, `postedAt`,
`skippedReason`, `decidedBy`. Index `{connection, status, nextAttemptAt}`
serves the bridge's lease.

### integrationLogs (Stages 5-7)
Sync history per connection (`action`: e.g. `test`, `items`, `stock_push`,
`orders`, `credentials`, `oauth`, `privacy`, `simulator`, and Tally's
`pair`, `post`...): `status` (`ok`/`warning`/`error`),
`message`, `count`, `details`, `user`, `createdAt`. Deleted after 90 days by
a TTL index.

### whatsappMessages (Stage 8)
One row per WhatsApp message StockFlow sent or decided not to send:
`connection`, `purpose`, `to` (digits), `contact` (`kind`: customer, supplier,
staff, or manual for a typed number; `id`; `name`), `template` (`name`, `language`), `variables`,
`related` (`kind`, `id`, `number`: the order, invoice or unit), `status`
(`queued` > `sending` > `sent` > `delivered` > `read`, or `failed` /
`skipped`; never moves backwards), `skipReason`, `error`, `waMessageId`
(Meta's id, indexed for receipts), `sentAt`, `deliveredAt`, `readAt`,
`dedupeKey`. Unique `{tenant, dedupeKey}` so a notice is never queued twice.
Deleted after one year by a TTL index on `createdAt`.

### whatsappTemplates (Stage 8)
Templates read from Meta per connection: `name`, `language`, `category`,
`status`, `body`, `variableCount`, `lastSyncedAt`. Unique
`{connection, name, language}`.

### brands (Stage 9)
Optional grouping of units and company SKUs inside a company: `code` (2-12 of
`A-Z0-9-`, unique `{tenant, code}`, never changed), `name`, `legalName`,
`gstin`, `description`, `active`. Referenced by `businessUnits.brand`,
`companySkus.brand` and `users.brands[]` (all optional); transfers copy
`fromBrand`, `toBrand` and `crossGstin` at creation.

### jobWorkOrders (Stage 9)
`number` (`JW-U2-00001`, unique per company), `unit`, `jobWorker` (a supplier
with `jobWorker: true`), `warehouse` (ours) and `workerWarehouse` (the
worker's, `kind: job_worker`), `process`, `product`, `quantity`,
`receivedQuantity`, `rejectedQuantity`, `ratePerUnit`, `materials[]`
(`plannedQuantity`, `issuedQuantity`, `returnedQuantity`, `consumedQuantity`,
`scrapQuantity`), and the documents: `issues[]` (challan `DC-`), `receipts[]`
(`JR-`, with consumed and scrap lines, costs and the worker's own challan
number) and `returns[]` (`JRN-`, `writtenOff` for a write-off at close).
`status`, `shortClosed`, `firstIssuedAt` (the GST 365-day clock),
`totalMaterialCost`, `totalCharges`. Indexes: `{unit, status, createdAt}`,
`{jobWorker, status}`, `{tenant, issues.number}` for challan lookup.

Related changes: `suppliers.jobWorker` (boolean); `warehouses.kind` gains
`job_worker` and `warehouses.jobWorker`, with a unique partial index
`{tenant, unit, jobWorker}`; stock rows in such a warehouse carry
`atJobWorker: true`; five `JOB_WORK_*` movement types.

### invoices
`number` (`INV-U1-00013`), `unit`, `salesOrder` (**unique**: one invoice per
order, enforced by the DB so a double-click can't create two), `customer`,
`issueDate`, `dueDate`, `lines`, `subtotal`, `taxRate`, `taxAmount`, `total`,
`status` (`unpaid` / `paid` / `void`), `paidAt`.

### auditLogs
`user`, `action` (`transfer.receive`, `production.complete`, ...), `entity`,
`entityId`, `unit`, `summary`, `metadata`, `createdAt`.

Written inside the same transaction as the change it describes, so a rolled-back
operation leaves no audit entry claiming it happened.

Indexes: `{createdAt:-1}`, `{unit, createdAt:-1}`, `{entity, entityId}`.

### counters (internal)
`{_id: 'PO:U2', seq: 12}`. Sequences for document numbers, item codes and
partner codes. See `services/numberingService.js`.

### SaaS and platform collections

These belong to the hosted service rather than to one company's stock.

| collection | scoped to a company? | what it holds |
|---|---|---|
| `tenants` | it *is* the company | name, GST state/GSTIN, contact, `active`, `internal` (our own account), `subscription` {status, plan, modules, addOns, extraUnits, cycle, trial and period dates, nextSelection, priceVersion, quote}, `contract` (Stage 10: number, quote, periodPrice in rupees per period, cycle, modules, limits {units, users, warehouses, connectors, invoicesPerMonth, whatsappMessagesPerMonth; -1 unlimited, missing = plan}, startsAt, endsAt, notes, updatedBy/Email/At; ending a contract early sets `endsAt` to now and keeps the rest for the record) |
| `billingPayments` | yes | one row per payment order: selection (with `addOns`), `priceVersion`, `quote` (Stage 10, when paying a quote), price lines, GST split, amount (paise), status `created`/`paid`/`failed`, invoice number `SF/<FY>/<#####>`. Kept exactly as billed - old plan ids `pro`/`custom` stay as they were |
| `priceBooks` | no | Stage 10. Unique `version`; `status` draft/published (published ones are never changed); `effectiveFrom`; `modules[]` {id, name, price, summary, core, includedMessagesPerMonth}; `plans[]` {id, name, price, modules, units, users, invoicesPerMonth, warehouses, connectors, whatsappMessagesPerMonth, blurb, popular, extras, available}; `custom` {name, warehousesPerUnit, connectors, available}; `extraUnitPrice`; `yearlyMonthsCharged`; who created and published it. Version 0 is the built-in list in `config/pricing.js` and is not stored. Index `{status, effectiveFrom}` |
| `quotes` | yes | Stage 10. `number` (`Q/<FY>/<#####>`, unique), `status`, `request` {modules, extraUnits, limits, cycle, message, requestedBy/Name/At}, `offer` {selection, limits, lines, listPrice, periodPrice, contractMonths, validUntil, note, priceVersion, revision, quotedBy/Email/At}, `acceptedBy/At`, `payment`, `activation` (payment/offline/without_payment), `activatedAt`, `closedReason`, `events[]` {at, side, by, byEmail, action, note}. Indexes `{number}` unique, `{status, createdAt}`, `{tenant}` |
| `entitlementChanges` | yes | Stage 10. One row per change to plan, modules or limits: `side` customer/owner, `actor`, `actorEmail`, `action`, `summary`, `before`/`after` snapshots {state, plan, planName, cycle, modules, addOns, limits, priceVersion, periodEnd, trialEndsAt, contract}, `reference` {kind, id, number}. Index `{tenant, createdAt}` |
| `webhookEvents` | no | Razorpay event ids already processed, so a repeated webhook is ignored |
| `emailLogs` | yes | every email sent or saved; secrets (reset tokens, temporary passwords) are replaced with •••••••• |
| `platformAuditLogs` | no | owner actions on customer accounts: who, what, which company, IP, request id |
| `migrations` | no | database migrations that have run (name, status, when, result) |

### Migrations

Schema and data changes that existing databases need are written as numbered
files in `backend/src/migrations/` and run once each, automatically on start
or with `npm run migrate`. Take a backup first (`npm run backup`). Migrations
that change existing rows set `backupFirst`, and the runner then writes a full
backup to `backups/pre-<name>-<time>/` by itself (skipped on an empty database;
folder can be changed with `MIGRATION_BACKUP_DIR`).

| # | what it does |
|---|---|
| 0001-rename-plans | plan ids `pro` -> `business` and `custom` -> `enterprise` on each company's current and scheduled plan (decision D7). Payment history is not touched |
| 0003-stock-holds-and-reservations | backup first; sets `blocked` and `safetyStock` to 0 on old stock rows and `reservedQuantity` to 0 on old sales order lines. Changes no quantity, and leaves each company's stock policy unset so nothing behaves differently until they choose. It does **not** fill `warehouse` on open documents - those use the unit's default warehouse when they are acted on, exactly as before |
| 0002-warehouses-and-company-skus | backup first; a `MAIN` default warehouse per unit; every stock row and past movement put in it (quantities, costs, history unchanged); old unique `{unit, product}` index dropped only after every row has a warehouse; company SKUs created from existing catalog keys. Stops without dropping anything if a stock row points at a missing unit |
| (none for Stage 4) | Stage 4 only adds the three new collections above and a new movement type. No existing document changes, and Mongoose builds the new indexes at start-up, so no migration was needed |
| (none for Stage 5) | Stage 5 only adds the five integration collections above. Existing documents are untouched (movements are read, never changed), so no migration was needed |
| (none for Stages 6-7) | Two new collections (`webhookInbox`, `simulatedChannels`) and optional fields on `integrationConnections` and `externalItemLinks`. Existing Tally connections keep working unchanged (missing fields read as empty), so no migration was needed |
| (none for Stage 8) | Two new collections (`whatsappMessages`, `whatsappTemplates`) and an optional `whatsapp` subdocument on customers and suppliers. Records without it read as "no number, no opt-in", which is the safe default, so no migration was needed |
| 0004-brands-and-job-work | backup first; sets `jobWorker: false` on suppliers that have no such field (MongoDB does not match a missing field against `false`), and builds the new indexes for brands, job work orders, job worker warehouses and units by brand. Only adds indexes, never drops one. Units, SKUs and users simply have no brand until one is set |
| 0005-price-book | backup first; if there is no price book, saves the built-in list (`config/pricing.js`) as version 1, published, in force from the start of time, so prices do not change. Then pins every active paid subscription without a `priceVersion` to version 1, so a later price change waits for its renewal. Trials and free companies follow the version in force and need nothing. `quotes` and `entitlementChanges` are created on first write. Safe to re-run (finds nothing to do) |

## Relationships at a glance

```
businessUnits 1--* warehouses 1--* inventory *--1 products *--1 businessUnits
                         |                         |
                         *-- stockMovements -------*   (ledger, per warehouse)

companySkus.code 1--* products.catalogKey (one item per unit)

suppliers 1--* purchaseOrders 1--* materialReceipts
customers 1--* salesOrders 1--1 invoices

products 1--* billsOfMaterials 1--* productionOrders

businessUnits (from) 1--* stockTransfers *--1 businessUnits (to)

integrationConnections *--* businessUnits (a unit in at most one Tally connection)
integrationConnections 1--* externalItems 1--* externalItemLinks *--1 products
integrationConnections 1--* tallyPostings *--* stockMovements (each movement in at most one posting)
integrationConnections 1--* integrationLogs
integrationConnections 1--* webhookInbox
integrationConnections 1--1 simulatedChannels (Simulated mode only)
integrationConnections 1--* whatsappMessages *--1 customers / suppliers (or a team number)
integrationConnections 1--* whatsappTemplates
channelOrders (channel, externalOrderId) <-- orders from Shopify / Amazon / Flipkart connections
```

## Pagination

All list endpoints take `page` and `limit` (default 20, max 100) and return
`{data, pagination: {page, limit, total, pages}}`. The max is enforced in the
Zod schema: `?limit=5000` is a 400, not a silent dump of the collection. Every list query has an index that starts with `unit`, so the
unit-scoped filter plus sort can be served from the index.
