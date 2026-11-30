# API documentation

Base URL: `http://localhost:4000/api`

Interactive docs (Swagger UI) are served at **`/api/docs`** when the server is
running, and the raw OpenAPI spec is at `/api/docs.json`. This page is the
human-readable version, with the parts that matter when you integrate.

## Conventions

**Auth.** Everything except `/health`, `/auth/register`, `/auth/login` and
`/auth/logout` needs a login token. Tokens are JWTs and expire after 8h by
default (`JWT_EXPIRES_IN`). Two ways to send it:

- **API clients and scripts:** `Authorization: Bearer <token>`, with the token
  from the login answer. If a proxy strips the `Authorization` header (some
  hosted previews and gateways do), send it as `X-Access-Token: <token>`.
- **The web app (Stage 11):** login, sign-up and password change also set an
  `sf_session` cookie (HttpOnly, SameSite=Strict, Path=/api, Secure on https),
  so the browser sends the token by itself and page scripts never see it.
  A request authenticated only by that cookie must send
  `X-Requested-With: StockFlow` on anything but GET/HEAD/OPTIONS, otherwise
  `403 CSRF_CHECK_FAILED`. `POST /auth/logout` clears the cookie.

A header token wins over the cookie when both are present.

**Unit scoping.** Most list endpoints accept `?unit=<unitId>`. Leave it out and
you get every unit you have access to. Pass a unit you *don't* have access to and
you get a `403`, not an empty list.

**Responses.**

```jsonc
// single resource
{ "data": { ... } }

// list
{ "data": [ ... ], "pagination": { "page": 1, "limit": 20, "total": 57, "pages": 3 } }

// error
{ "error": { "code": "INSUFFICIENT_STOCK", "message": "Insufficient stock for U2-R001: 4 available, 10 requested",
             "details": { "product": "U2-R001", "available": 4, "requested": 10 } } }
```

**Pagination.** `page` (default 1) and `limit` (default 20, max 100). A
`limit` above 100 is rejected with `400`.

**Quantities** allow up to 3 decimal places (`12.5` kg is fine). Money allows up
to 4.

### Error codes you'll actually see

| status | code | when |
|---|---|---|
| 400 | `VALIDATION_ERROR` | Zod rejected the body/query; `details` lists each field |
| 400 | `INVALID_ID` | malformed ObjectId |
| 400 | `INVALID_STATUS` | e.g. receiving a transfer that's still pending |
| 400 | `UNIT_MISMATCH` / `CATALOG_MISMATCH` / `NO_DESTINATION_ITEM` | transfer line mapping problems |
| 400 | `OVER_RECEIPT` / `NOT_ON_ORDER` / `OVER_PRODUCTION` / `NOT_IN_BOM` / `BOM_CYCLE` / `DUPLICATE_LINE` | business rule violations |
| 401 | `UNAUTHORIZED` | missing/expired/invalid token, or deactivated user |
| 403 | `FORBIDDEN` | wrong role, or a unit you don't belong to |
| 404 | `NOT_FOUND` / `ROUTE_NOT_FOUND` | |
| 409 | `INSUFFICIENT_STOCK` | not enough *available* stock (on hand minus reserved minus on hold; sales also keep safety stock back) |
| 409 | `INSUFFICIENT_BLOCKED` | releasing or writing off more held stock than there is |
| 400 | `UNKNOWN_SKU` / `UNKNOWN_LINE` / `RETURN_TOO_LARGE` / `ALREADY_DISPATCHED` | channel order problems (see Stock engine) |
| 400 | `ALREADY_FIXED` | a stock check that was already fixed |
| 400 / 409 / 422 | `BAD_IDEMPOTENCY_KEY` / `REQUEST_IN_PROGRESS` / `IDEMPOTENCY_KEY_REUSED` | see Idempotency-Key |
| 409 | `DUPLICATE_KEY` | unique index hit, e.g. item code already used in that unit |
| 409 | `EMAIL_TAKEN` | |
| 400 | `WAREHOUSE_MISMATCH` / `WAREHOUSE_INACTIVE` / `SAME_WAREHOUSE` | warehouse belongs to another unit, is switched off, or a move has the same source and destination |
| 400 | `WAREHOUSE_NOT_EMPTY` / `DEFAULT_WAREHOUSE` | switching off a warehouse that still holds stock, or the default one |
| 409 | `DUPLICATE_CODE` / `DUPLICATE_BARCODE` | warehouse code already used in that unit; SKU code or barcode already used |
| 429 | `RATE_LIMITED` | more than 30 auth attempts in 15 minutes from one IP |

## Roles

| capability | admin | manager | operator | viewer |
|---|:-:|:-:|:-:|:-:|
| read anything in own units | ✓ | ✓ | ✓ | ✓ |
| purchases, receipts, production orders, transfers, sales orders | ✓ | ✓ | ✓ | |
| moving stock between warehouses of a unit | ✓ | ✓ | ✓ | |
| items, BOMs, stock adjustments, suppliers/customers, invoices | ✓ | ✓ | | |
| warehouses (in own units), company SKUs | ✓ | ✓ | | |
| audit log | ✓ | ✓ | | |
| users, business units | ✓ | | | |

Admins can access every unit. Everyone else only sees the units listed on
their user record.

---

## Auth

### `POST /auth/register`
```json
{ "name": "Priya Shah", "email": "priya@example.com", "password": "at-least-8-chars" }
```
Optional: `companyName`, `state` (GST state code), `gstin`.
Returns `201 {data: {user, token}}`. Every sign-up creates a **new company** on
a 14-day trial with this person as its admin. Colleagues are added by that
admin through `POST /users`.

### `POST /auth/login`
```json
{ "email": "manager.u2@stockflow.dev", "password": "Manager@123" }
```
Returns `{data: {user, token}}`. A wrong password and an unknown email give the
same `401`, so the endpoint can't be used to check which emails exist.

### `GET /auth/me`
Current user with `units` populated, plus `company` and `subscription`.

### `POST /auth/change-password` (signed in)
```json
{ "currentPassword": "...", "newPassword": "at-least-8-chars" }
```
Returns `{data: {token}}` - a new token. Every older token for this user stops
working (other devices are signed out). Wrong current password: `400 WRONG_PASSWORD`.

### `POST /auth/forgot-password`
`{ "email": "..." }`. Always `200` with the same message, whether or not the
email has an account. If it does, a one-time link `/reset-password?token=...`
is emailed; it expires after `PASSWORD_RESET_MINUTES` (30).

### `POST /auth/reset-password`
`{ "token": "...", "password": "..." }`. Bad, used or expired link:
`400 RESET_TOKEN_INVALID`. Signs out every existing session.

### Forced password change
A user whose password was set by the owner or an admin gets
`403 PASSWORD_CHANGE_REQUIRED` on every call except `GET /auth/me` and
`POST /auth/change-password` until they choose their own.

---

## Business units

| method | path | notes |
|---|---|---|
| GET | `/units` | units you can access. `?directory=true` lists **all** active units (code, name, type only), which is what the transfer screen uses to pick a destination. It grants no access to their data |
| POST | `/units` | admin. `{code, name, type?, address?, description?}` |
| GET | `/units/:id` | |
| PATCH | `/units/:id` | admin |
| GET | `/units/:id/members` | admin. Users assigned to the unit |

A new unit automatically gets its default warehouse `MAIN`.

## Warehouses (Stage 2)

| method | path | notes |
|---|---|---|
| GET | `/warehouses` | warehouses in your units, each with `stock {items, quantity, reserved, value}`. Query: `unit`, `includeInactive=true` |
| POST | `/warehouses` | admin/manager of that unit. `{unit, code, name, kind?, address?, isDefault?}` |
| GET | `/warehouses/:id` | |
| PATCH | `/warehouses/:id` | `{name?, kind?, address?, active?, isDefault: true?}`. `code` and `unit` are fixed. Switching off needs an empty, non-default warehouse |

## Company SKUs (Stage 2)

| method | path | notes |
|---|---|---|
| GET | `/skus` | each SKU with `items` (one per unit you can see: quantity, reserved, available, warehouse split) and `totals`. Query: `search`, `page`, `limit` |
| POST | `/skus` | admin/manager. `{code, name, uom?, category?, barcode?, description?}`. Code is normalised (`premium faucet` -> `PREMIUM-FAUCET`) |
| GET | `/skus/:id` | |
| PATCH | `/skus/:id` | everything except `code` |

Items link to a SKU through their `catalogKey`; creating an item or changing
its catalog key creates the SKU if it doesn't exist yet.

## Users (admin)

| method | path | notes |
|---|---|---|
| GET | `/users?search&role` | |
| POST | `/users` | `{name, email, password, role, units[]}` |
| PATCH | `/users/:id` | `{name?, role?, units?, active?, password?}`. Admins can't demote or deactivate themselves (`SELF_LOCKOUT`) |

Changes to `units` and `active` apply on the user's next request. No re-login
is needed, because the user is reloaded on every request.

## Products (items)

### `POST /products`
```json
{
  "unit": "<U2 id>",
  "name": "Premium Faucet",
  "type": "finished_good",
  "codePrefix": "F",
  "catalogKey": "PREMIUM-FAUCET",
  "uom": "pcs",
  "costPrice": 1450,
  "sellingPrice": 3200,
  "reorderLevel": 5
}
```
Leave `code` out and it's generated: `U2-F001`, `U2-F002`, ... per unit and
prefix. You can pass a `code` explicitly, but it must be unique within the unit
(`409 DUPLICATE_KEY` otherwise). `unit`, `code` and `type` can't be changed later.

### `GET /products`
Query: `unit`, `type`, `search` (code or name), `catalogKey`, `active`.

### `GET /products/:id/equivalents`
The same catalogue item in the other units you can see, e.g. `U2-F001` returns
`U1-F001`.

### `PATCH /products/:id`

## Inventory

### `GET /inventory`
Query: `unit`, `type`, `search`, `lowStock=true`, `warehouse`, `byWarehouse=true`.

By default there is one row per item per unit: the sum of its warehouses,
with `warehouses[] {warehouse, code, name, quantity, reserved, avgCost}` showing
the split and a quantity-weighted `avgCost`. With `warehouse` or
`byWarehouse=true` the rows are per warehouse and carry `warehouse{code,name}`.
`lowStock` is always judged on the unit total, because the reorder level
belongs to the item in its unit.

Each row has `unit{code,name}`, `product{code,name,uom,type,reorderLevel}`,
`quantity`, `reserved`, `blocked`, `safetyStock`, `available`, `sellable`,
`avgCost`, `value`, `lowStock`. In the unit view (not per warehouse) rows also
carry `inTransit`: quantity dispatched to this unit on transfers not yet received.

- `available = quantity - reserved - blocked`
- `sellable = max(0, available - safetyStock)` - what sales orders and channels may use The
response also carries `totals.value` for the filtered set.

### `GET /inventory/low-stock`
Rows where `available <= reorderLevel`.

### `GET /inventory/movements`
The ledger. Query: `unit`, `warehouse`, `product`, `type`, `from`, `to` (`YYYY-MM-DD`). Each
movement carries its `warehouse{code,name}`. Each
movement has a signed `quantity`, `balanceAfter`, `unitCost`, `value`, and a
`reference {kind, number}` pointing at the document that caused it.

### `POST /inventory/adjust` (manager)
```json
{ "unit": "...", "product": "...", "quantity": -2, "reason": "Damaged in storage" }
```
Positive adds stock, negative removes it. Pass `opening: true` and a `unitCost`
when loading opening balances. Removing more than is available is a `409`.
To write off stock that is on hold (damaged goods), send `fromBlocked: true`
with a negative quantity; it comes out of the held quantity.
Add `warehouse` to adjust a specific warehouse; without it the unit's default
warehouse is used.

### `POST /inventory/move` (admin, manager, operator)
```json
{ "unit": "...", "product": "...", "fromWarehouse": "...", "toWarehouse": "...", "quantity": 4, "note": "Shelf space" }
```
Moves stock between two warehouses of the same unit at once, at the source's
average cost. Writes a `WAREHOUSE_OUT` and a `WAREHOUSE_IN` ledger line; the
unit's total quantity and value don't change. Moving more than the source has
available is a `409 INSUFFICIENT_STOCK` and nothing is changed.

### `POST /inventory/hold`, `POST /inventory/release` (admin, manager)
```json
{ "unit": "...", "warehouse": "...", "product": "...", "quantity": 3, "reason": "Box crushed in transit" }
```
Puts free stock on hold, or releases it. Held stock stays on hand (and in the
stock value) but can't be sold, reserved, issued or moved. Writes a
`STOCK_BLOCK` / `STOCK_UNBLOCK` ledger line with quantity 0 and the change in
`blockedChange`, so the quantity sum still equals on-hand. Holding more than is
free is `409 INSUFFICIENT_STOCK`; releasing more than is held is
`409 INSUFFICIENT_BLOCKED`. `warehouse` is optional (default warehouse).

### `POST /inventory/safety` (admin, manager)
`{ unit, warehouse?, product, safetyStock }`. Safety stock is per warehouse. It
is hidden from sales orders and sales channels, but production can still use
it. Setting it never fails, even above what is on hand (then sellable is 0).

### `GET /inventory/availability`
Query: `unit`, `sku` (exact company SKU code). One row per company SKU:
`{sku, name, types[], quantity, reserved, blocked, safetyStock, buffer, available}`.
`available` is what we would offer to sales channels:
sum of `sellable` over active items linked to the SKU in active warehouses,
minus the company `channelBuffer`, never below 0. The buffer only applies here,
not to sales orders entered in StockFlow.

## Stock engine (Stage 3)

StockFlow keeps the one master stock balance. Sales channels (Shopify, Amazon,
Flipkart, a website, phone orders) only ever *ask* it to reserve, ship, cancel
or take back stock; they never hold their own balance.

### Retries and duplicates: `Idempotency-Key`

Any `POST`/`PATCH` can carry an `Idempotency-Key` header (8-200 characters:
letters, digits, `- _ : .`). The first successful (2xx) reply is kept for 24
hours. Sending the same key again to the same method and path returns that
reply with header `Idempotent-Replayed: true`, and nothing runs twice.

| status | code | when |
|---|---|---|
| 400 | `BAD_IDEMPOTENCY_KEY` | key has the wrong length or characters |
| 409 | `REQUEST_IN_PROGRESS` | the first request with this key hasn't finished yet - try again shortly |
| 422 | `IDEMPOTENCY_KEY_REUSED` | same key, different request body |

Failed replies are not stored, so a request that failed can be retried with the same key.

### `GET|PATCH /settings/stock-policy`
```json
{ "salesReservation": "on_confirm", "channelBuffer": 0, "returnHandling": "restock" }
```
- `salesReservation`: `on_confirm` holds stock as soon as a sales order is
  confirmed; `on_dispatch` (the old behaviour) only checks at dispatch.
  Companies that existed before Stage 3 stay on `on_dispatch` until they switch.
  New sign-ups start on `on_confirm`. Switching to `on_confirm` reserves every
  open order it can, and marks the rest `stockShort: true`; switching back
  releases those holds.
- `channelBuffer`: units kept back from every channel per SKU.
- `returnHandling`: `restock` puts good returns back on sale; `block` puts every
  return on hold for checking.

Reading needs any signed-in user; changing needs `settings:stock` (admin).

### Channel orders: `/channel-orders`

| method | path | who | what |
|---|---|---|---|
| GET | `/channel-orders?unit&channel&status&page&limit` | any role | list |
| POST | `/channel-orders` | admin, manager, operator | take in an order and reserve stock |
| GET | `/channel-orders/:id` | any role | one order with its event history |
| POST | `/channel-orders/:id/dispatch` | admin, manager, operator | ship it |
| POST | `/channel-orders/:id/cancel` | admin, manager, operator | cancel before dispatch |
| POST | `/channel-orders/:id/return` | admin, manager, operator | goods came back |

Needs the `sales` module.

```json
POST /channel-orders
{ "channel": "shopify", "externalOrderId": "#1050", "eventId": "evt_abc", "unit": "<U1>",
  "warehouse": "<optional>", "customerName": "R. Iyer",
  "lines": [{ "sku": "PREMIUM-FAUCET", "quantity": 2, "unitPrice": 2450 }] }
```

- `channel`: `shopify`, `amazon`, `flipkart`, `api` or `manual`.
- Lines are matched by company SKU (catalog key), then by item code, inside the
  given unit. An unknown SKU is `400 UNKNOWN_SKU`.
- `(channel, externalOrderId)` is unique per company. Sending the same order
  again returns the stored order with `200` and `duplicate: true` - no second
  reservation. The same goes for an `eventId` already seen on that order
  (marketplaces resend webhooks).
- **It never fails for lack of stock.** The channel has already sold the goods,
  so the order is saved as `short` with nothing reserved, and the reply has
  `short: true`. Staff then decide what to do. A `short` order can still be
  dispatched once stock arrives (dispatch checks sellable stock then).
- New orders answer `201`.

Statuses: `reserved`, `short`, `dispatched`, `cancelled`, `returned`, `partially_returned`.

**Dispatch** turns the reservation into a `CHANNEL_DISPATCH` ledger line
(reference `SHOPIFY-#1050` style). This is the one event a Tally posting will
be made from, keyed by the movement id - reservations are never posted.

**Cancel** releases the reservation. After dispatch it is
`400 ALREADY_DISPATCHED` (record a return instead). Cancelling twice is a no-op.

**Return**: `{ lines: [{ sku | product | lineId, quantity, condition: "good" | "damaged" }], note?, eventId? }`.
Writes `CHANNEL_RETURN` at the cost the goods left at. Damaged goods (or all
goods when `returnHandling` is `block`) go straight on hold. Returning more than
was shipped and not yet returned is `400 RETURN_TOO_LARGE`; a line not on the
order is `400 UNKNOWN_LINE`.

### Stock checks: `/reconciliation`

| method | path | who |
|---|---|---|
| GET | `/reconciliation?unit` | admin, manager (`inventory:reconcile`) |
| POST | `/reconciliation` `{unit?}` | admin, manager |
| GET | `/reconciliation/:id` | admin, manager |
| POST | `/reconciliation/:id/fix` | admin (`inventory:reconcile_fix`) |

A check compares, for every stock row:

- `ledger_mismatch`: on-hand quantity vs the sum of its ledger lines
- `blocked_mismatch`: held quantity vs the sum of `blockedChange` on its ledger lines
- `reserved_mismatch`: reserved quantity vs what open production orders, sales
  orders (when reserving on confirm) and channel orders say should be held

Managers check their own units; admins can check the whole company. **Fix**
re-reads each row inside a transaction (things may have moved since the
check) and then:

- ledger and held differences: writes a `RECONCILIATION` ledger line so the
  history matches the balance. The balance itself is trusted and not changed.
- reserved differences: sets `reserved` on the row to what the open orders say,
  unless that would hold more than is physically there (then it is left for a person).

Differences that sorted themselves out are just marked fixed. Fixing the same
check twice is `400 ALREADY_FIXED`.

A check also runs by itself every night around 2 am IST for each active company.

### Background jobs: `/jobs` (admin, manager)

`GET /jobs?state=queued|running|succeeded|failed|dead` returns
`{ items, counts }` for your company. `POST /jobs/:id/retry` queues a failed or
dead job again (`409 JOB_ALREADY_QUEUED` if the same job is already waiting).
See `backend/src/queues/README.md` for retry timing.

## Stock import and channel shares (Stage 4)

Stock files (CSV or Excel) update **central stock only**. Sales channels hear
about it through the normal sync, never directly from the file. All import
routes need `imports:write` (admin, manager) and access to the file's unit.

| method | path | what it does |
|---|---|---|
| GET | `/imports/template.csv` | blank CSV with the expected columns |
| POST | `/imports?unit=<id>` | upload a file (raw bytes as the body) |
| GET | `/imports?unit&status&page&limit` | earlier files, newest first |
| GET | `/imports/:id` | one import: status, mapping, settings, first 5 lines, counts |
| GET | `/imports/:id/rows?status&search&page&limit` | checked lines (`status` may be a list: `error,review`) |
| POST | `/imports/:id/preview` | choose columns and settings; every line is checked |
| POST | `/imports/:id/confirm` | apply the ok and warning lines |
| POST | `/imports/:id/review` | decide lines waiting for a person |
| POST | `/imports/:id/cancel` | drop an import that has not been applied |
| GET | `/imports/:id/problems.csv` | the lines that were not applied, with reasons |
| GET | `/channel-stock?unit&channel&sku` | sellable stock and what each channel is shown |
| PUT | `/channel-stock/allocation` | set one channel's share of a SKU (`channels:allocate`) |

### Upload

The body is the file itself, so no multipart library is involved. The file
name goes in a header (URI-encoded):

```bash
curl -X POST "https://<host>/api/imports?unit=<U1>" \
  -H "Authorization: Bearer <token>" \
  -H "Content-Type: application/octet-stream" \
  -H "X-File-Name: stock-summary.xlsx" \
  --data-binary @stock-summary.xlsx
```

- Accepted: `.csv` / `.txt` (comma, semicolon or tab) and `.xlsx`. The bytes
  decide the type, not the name. Macro files (`.xlsm`), old `.xls`,
  executables and zips that are not workbooks are `400 FILE_TYPE`.
- Limits: 10 MB, 20,000 lines, 60 columns. Formulas are never run; cached
  values are read.
- The header is the line among the first 10 that names the most known
  columns, so a title line like "Stock Summary - 1 Nov" is skipped.
- Known header names include `sku`, `item code`, `name of item`, `qty`,
  `closing quantity`, `godown`, `warehouse`, `rate`, `unit cost`.
- The same bytes as an earlier applied file set `duplicateOf`.

Reply `201`: `{ data: { _id, number: "IMP-00002", status: "mapping", headers, headerRow, mapping: {sku: 0, quantity: 2, warehouse: 3, unitCost: 4}, sample, duplicateOf? } }`.

### Preview

```json
POST /imports/:id/preview
{ "mapping": { "sku": 0, "quantity": 2, "warehouse": 3, "unitCost": 4 },
  "mode": "set", "asOf": "2026-11-10", "warehouse": "<optional default>" }
```

- `mode: "set"` (default) - the file is a **stock count** as of `asOf`. For
  each line: `books then = current - net movements after asOf`,
  `change = counted - books then`. Sales and receipts after the count are kept.
- `mode: "add"` - the file lists quantities received; `change = quantity`.
- `asOf`: a date means the end of that day in India time (for today: now). A
  future date is `400 INVALID_DATE`. Leave it out for "now".
- Lines are matched by item code, then company SKU, then the exact item name
  if only one item in the unit has it. The warehouse comes from the column,
  else `warehouse`, else the unit's default.
- Can be repeated until confirmed. Reply: the import with `summary`
  `{ total, ok, warning, error, review, unchanged, quantityIn, quantityOut }`.

Line statuses and codes:

| status | codes | applied? |
|---|---|---|
| `error` | `MISSING_SKU`, `MISSING_QUANTITY`, `INVALID_QUANTITY`, `NEGATIVE_QUANTITY`, `INVALID_COST`, `UNKNOWN_SKU`, `UNKNOWN_WAREHOUSE`, `WAREHOUSE_INACTIVE`, `DUPLICATE_ROW` (both lines) | no |
| `review` | `NEWER_COUNT` (a count dated after this one was already applied), `BELOW_COMMITTED` (would go below reserved + on hold), `NEGATIVE_RESULT` | no, until decided |
| `warning` | `LATER_MOVEMENTS`, `ITEM_INACTIVE` | yes |
| `ok` / `unchanged` | - | yes / nothing to do |

### Confirm, review, cancel

`POST /imports/:id/confirm` `{ allowDuplicate? }`

- `400 PREVIEW_REQUIRED`, `400 NOTHING_TO_APPLY`, `409 DUPLICATE_FILE` (same
  file applied before; send `allowDuplicate: true` to apply again).
- Pressing it twice is safe: only one request wins; the others get
  `400 INVALID_STATUS`.
- Up to 300 lines are applied in the request; bigger files reply with status
  `applying` and the background job `import.apply` finishes them. Poll
  `GET /imports/:id`.
- Each line is checked again and applied in its own transaction as a
  `STOCK_IMPORT` ledger line (reference `IMP-00002`), marked applied in the
  same transaction. A retried job never applies a line twice.
- Ends as `completed` or `completed_with_issues`.

`POST /imports/:id/review` `{ decisions: [{ line: 7, action: "skip" | "apply" }] }`
- `apply` is only allowed for `NEWER_COUNT` lines (`400 CANNOT_APPLY`
  otherwise, and nothing in the batch is done).

`POST /imports/:id/cancel` works only before confirming.

### Channel shares

`GET /channel-stock` returns, per company SKU, the Stage 3 figures plus
`channels: { shopify|amazon|flipkart|api: { rule, offered } }`. With
`?channel=amazon` each row has `rule` and `offered` for that channel only -
this is the number a connector sends.

```json
PUT /channel-stock/allocation
{ "sku": "SHOWER-SET", "channel": "amazon", "mode": "percent", "value": 50, "note": "Keep half for the showroom" }
```

| mode | channel is shown |
|---|---|
| `all` | everything sellable (removes the rule) |
| `percent` | `floor(sellable × value / 100)`, value 0-100 |
| `cap` | `min(sellable, value)` |
| `off` | 0 |

Shares only limit what is advertised. Every order still reserves from the one
central balance, so shares may add up to more than 100% without overselling.
Each change is in the audit log (`channels.allocation`).

## TallyPrime (Stage 5)

Screens use `/integrations/tally/*` with the normal login token; the Tally
Bridge on the customer's PC uses `/tally-bridge/*` with its own
`Authorization: Bridge sfb_…` token. The full list, with permissions and the
posting rules, is in [docs/integrations/tally.md](../integrations/tally.md).
List endpoints (`items`, `postings`, `history`) use the standard
`{data, pagination}` shape plus `counts`.

```http
POST /api/integrations/tally
{ "name": "Head office Tally", "units": ["6af7…"] }
```
```json
{ "data": { "connection": { "_id": "6af7…", "state": "awaiting_bridge", "units": ["6af7…"] },
            "pairingCode": "E8Y2-RQ22", "pairingExpiresAt": "2026-11-13T15:32:05.000Z" } }
```

```http
GET /api/integrations/tally/6af7…/postings?status=blocked
```
```json
{ "data": [ { "_id": "…", "family": "adjustment", "voucherType": "Stock Journal", "status": "blocked",
              "code": "UNMAPPED_ITEM", "attempts": 0, "reference": { "number": "OPENING" },
              "lastError": "Not mapped to a Tally stock item: U1-W001. Map them under Tally > Item mapping." } ],
  "pagination": { "page": 1, "limit": 50, "total": 1, "pages": 1 },
  "counts": { "posted": 2, "blocked": 1 } }
```

Errors worth handling: `409 UNIT_ALREADY_LINKED` (unit already posts to
another Tally company), `409 UNIT_DIFFERS` (mapping between different units;
send `allowUnitDifference: true` after the user confirms), `409
TALLY_ITEM_TAKEN`, `400 UNKNOWN_TALLY_ITEM`, `400 UNKNOWN_TALLY_COMPANY`,
`400 MULTI_UNIT_CONNECTION` (stock count from Tally needs a one-unit
connection), `400 FROM_TALLY` (a stock read from Tally is never posted back).

## Integration Control Centre, Shopify, Amazon, Flipkart (Stages 6-7)

All under `/integrations` with the normal login token. The full list, rules
and permissions are in
[docs/integrations/engine.md](../integrations/engine.md#api).

```http
POST /api/integrations
{ "provider": "flipkart", "name": "Flipkart", "units": ["6af7…"], "mode": "sandbox" }
```
```json
{ "data": { "_id": "6af7…", "provider": "flipkart", "mode": "sandbox", "status": "pending_configuration",
            "pendingExternalConfiguration": true,
            "configuration": { "ready": false, "missing": ["\"Connect with Flipkart\", or your own app's ID and secret"] },
            "credentials": { "appId": { "set": false }, "appSecret": { "set": false }, "refreshToken": { "set": false } },
            "oauth": null } }
```

Start "Connect with Flipkart" and send the browser to the returned address:

```http
POST /api/integrations/6af7…/oauth/start
```
```json
{ "data": { "url": "https://app.example.in/api/oauth/flipkart/begin?state=6af7….Kq3…" } }
```

The browser comes back to `/integrations/6af7…?oauth=connected` (or
`?oauth=failed&reason=…`) and a connection test is queued.

Simulated mode:

```http
POST /api/integrations/6af7…/simulate      (a Shopify connection in Simulated mode)
{ "event": "new_order" }
```
```json
{ "data": { "topic": "orders/create",
            "order": { "externalOrderId": "6000001001", "status": "open", "customerName": "Vikram Shetty",
                       "lines": [ { "externalId": "gid://shopify/ProductVariant/46000000002", "sku": "KITCHEN-MIXER", "quantity": 1, "unitPrice": 399 } ] },
            "delivered": "webhook", "receipt": { "received": true } } }
```

Errors worth handling: `409 OAUTH_APP_NOT_CONFIGURED` (StockFlow's
marketplace app is not set up on this server - offer the own-app fields),
`409 OAUTH_NEEDS_REAL_MODE` (switch to Sandbox or Live first),
`400 SHOP_DOMAIN_REQUIRED` (Shopify: save the shop domain first),
`409 CONNECTION_DISABLED`, `409 SIMULATED_ONLY` (simulator calls on a
Sandbox or Live connection), `502` with `code` `PROVIDER_AUTH`, `PROVIDER_RATE_LIMIT`,
`PROVIDER_UNREACHABLE` or `PROVIDER_ERROR` from **Sync now** (the provider
failed; the message says how).

## WhatsApp Business (Stage 8)

A WhatsApp connection is created like any other (`POST /integrations` with
`"provider": "whatsapp"`; the account field is the phone number ID). Its own
routes are under `/integrations/:id/whatsapp`. Reading (`GET templates`,
`GET messages`) needs integration read permission (admin, manager) and works
without the module, so past messages stay readable after a downgrade.
Everything else needs operate permission (admin, manager) **and** the
WhatsApp module, otherwise `402 PLAN_REQUIRED`. The connection's webhook
address is returned as `webhookUrl` on `GET /integrations/:id`.

| Route | What |
|---|---|
| `GET templates` | Templates read from Meta: `name`, `language`, `category`, `status`, `body`, `variableCount`, `lastSyncedAt` |
| `POST templates/sync` | Read them again: `{ count, approved }` |
| `GET messages` | Query `status`, `purpose` (`order_dispatched`, `payment_reminder`, `low_stock`, `manual`, `test`), `search` (phone number, contact name or document number, up to 60 characters), `page`, `limit` (default 20, at most 100). Returns `data`, `pagination`, `counts` per status and `usage: { used, allowance, inPlan, monthStart }` |
| `POST messages` | `{ template, language?, variables[], customer \| supplier \| to }`, exactly one recipient. 201 with the queued message |
| `POST messages/:messageId/retry` | Only a failed message that never reached Meta |
| `POST messages/:messageId/simulate` | Simulated mode only: `{ "event": "deliver" \| "read" \| "fail" \| "reply_stop" }` |
| `POST run` | Run the automations now: `{ dispatch, reminders, lowStock }` (how many were queued) |

```bash
curl -X POST "$API/api/integrations/$CONN/whatsapp/messages" \
  -H "Authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"customer":"<customer id>","template":"stockflow_order_dispatched","variables":["BuildMart Retail","SO-U1-00014","Aqualine Bath Fittings Pvt Ltd"]}'
```

Errors: `409 NO_OPT_IN` (no WhatsApp opt-in on the record),
`400 WHATSAPP_NUMBER_REQUIRED`, `400 TEMPLATE_UNKNOWN`,
`400 TEMPLATE_NOT_APPROVED`, `400 TEMPLATE_VALUES` (wrong number of values),
`409 MESSAGE_NOT_SENT` (kept as skipped, e.g. the monthly allowance is used
up; the message says why), `409 SIMULATED_ONLY`. Meta's webhook arrives at
`/api/webhooks/whatsapp/<webhook key>` (GET for the verify handshake, POST
signed with `X-Hub-Signature-256`). Details:
[../integrations/whatsapp.md](../integrations/whatsapp.md).

## Brands (Stage 9)

A company can group its business units (and company SKUs) into **brands**.
Brands are optional; a company with none works exactly as before and sees no
brand controls.

| Route | Who | What |
|---|---|---|
| `GET /brands` | everyone | Active brands; `?includeInactive=true` adds the rest. Each has `counts: { units, skus, users }` |
| `GET /brands/overview` | everyone | Company and per-brand totals over the units the caller can see: `{ company: { units, stockValue, sales30, lowStock }, brands: [{ brand \| null, units: [{ ..., stockValue, lowStock, sales30, openSalesOrders, openPurchaseOrders, openJobWork }], totals }] }`. `brand: null` is the group of units with no brand |
| `POST /brands` | admin (`brands:manage`) | `{ code, name, legalName?, gstin?, description? }`. Code: 2-12 of `A-Z 0-9 -`, unique per company, **cannot be changed later** |
| `GET /brands/:id`, `PATCH /brands/:id` | admin | Any field except `code` (`400 IMMUTABLE_FIELD`); `active: false` hides it from pickers |

Where brands appear elsewhere:

- `PATCH /units/:id` takes `brand` (an id, or `null` to take the unit out).
- Company SKUs take `brand`; `GET /company-skus?brand=<id>|none`.
- Users take `brands: [ids]`. A user with brands only sees units of those
  brands (on top of their unit access). Empty means "no brand limit".
- `GET /reports/*` and `GET /dashboard` take `?brand=<id>`.
- Transfers record `fromBrand`, `toBrand` and `crossGstin` (true when the two
  sides have different GSTINs, i.e. a taxable supply, not a stock movement).

Errors: `409 DUPLICATE_CODE`, `400 IMMUTABLE_FIELD`, `400 BRAND_NOT_FOUND`
(assigning a brand that does not exist), `400 BRAND_INACTIVE` (assigning an
inactive brand).

## Job work (Stage 9)

Sending your material to an outside processor (plating, powder coating,
machining) and getting finished goods back. Needs the **Job Work** module
(`402 PLAN_REQUIRED` otherwise). A job worker is a supplier with
`jobWorker: true` (`GET /suppliers?jobWorker=true`). Reading is open to
anyone with unit access; changes need `jobwork:write` (admin, manager,
operator); closing needs `jobwork:close` (admin, manager).

| Route | What |
|---|---|
| `GET /job-work` | Query `unit`, `status`, `jobWorker`, `product`, `open=true`, `search`, `page`, `limit` |
| `GET /job-work/workers` | Every job worker with `openOrders`, `overdueOrders`, `itemsHeld`, `valueHeld` (our material with them), `gstDueBy` (earliest 365-day return date) and `gstOverdue`. `?unit=` |
| `POST /job-work` | `{ unit, jobWorker, process, quantity, product + materials[] \| bom, warehouse?, ratePerUnit?, expectedDate?, notes? }`. 201, status `open`, number `JW-<unit>-00001` |
| `GET /job-work/:id` | The order with its issues, receipts and returns, and per material: issued, returned, consumed, scrap and **at worker** |
| `POST /job-work/:id/issue` | Send material: `{ lines: [{ product, quantity }], vehicleNumber?, note? }`. Creates delivery challan `DC-<unit>-00001` |
| `GET /job-work/:id/challans/:number` | The challan as data for printing: `from` (the brand's legal name and GSTIN, else the company's), `to` (worker, GSTIN), `lines` with rate and value, totals, vehicle, and the section 143 / Rule 45 purpose line |
| `POST /job-work/:id/receive` | Goods back: `{ quantity, rejectedQuantity?, consumption?, scrap?, workerChallan?, note? }`. Receipt `JR-<unit>-00001`. Without `consumption` the BOM ratio is used |
| `POST /job-work/:id/return` | Unused material back: `{ lines, note? }`. Number `JRN-<unit>-00001` |
| `POST /job-work/:id/close` | `{ writeOff?, note? }`. If material is still with the worker, `409 MATERIAL_AT_JOB_WORKER` unless `writeOff: true` with a note |
| `POST /job-work/:id/cancel` | Only while `open` (nothing sent yet) |

Status: `open` > `at_worker` > `partially_received` > `received` >
`completed`, or `cancelled`. Closing before everything is received sets
`shortClosed: true`.

Stock: each job worker gets its own warehouse per unit (`kind: job_worker`,
code `JW-<supplier code>`), created with the first order for that
worker in that unit. It is hidden from
`GET /warehouses` unless `includeJobWorkers=true`. It only takes job work
movements. Its stock counts in quantity and value, but not in available stock,
low stock or channel availability. Movement types: `JOB_WORK_ISSUE`,
`JOB_WORK_RETURN`, `JOB_WORK_CONSUMPTION`, `JOB_WORK_SCRAP`,
`JOB_WORK_OUTPUT`. Unit cost of the goods received =
(material consumed + scrap + rate x good quantity) / good quantity.

```bash
curl -X POST "$API/api/job-work/$JW/receive" \
  -H "Authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"quantity":10,"rejectedQuantity":0,"workerChallan":"SCP/118"}'
```

Errors: `400 NOT_A_JOB_WORKER`, `400 JOB_WORKER_NOT_FOUND`, `400 OVER_RECEIPT` ("Only 4 piece(s) are
still due on JW-U2-00001"), `400 EXCEEDS_AT_WORKER` / `SHORT_AT_WORKER`,
`400 NOT_IN_ORDER`, `400 SAME_ITEM`, `400 BOM_MISMATCH`, `400 NOTE_REQUIRED`,
`409 MATERIAL_AT_JOB_WORKER`, `400 INVALID_STATUS`. Un-ticking `jobWorker` on
a supplier that still has an unfinished order gives `409 OPEN_JOB_WORK`.

## Suppliers & customers

`GET|POST /suppliers`, `GET|PATCH /suppliers/:id`, and the same under
`/customers`. Codes (`SUP-0001`, `CUS-0001`) are generated if omitted. Query:
`search`, `active`.

WhatsApp fields (Stage 8), on create and update: `whatsappNumber` (any common
format; a 10-digit Indian mobile is fine; `null` removes it),
`whatsappOptIn` (boolean) and `whatsappOptInSource` (`verbal`, `written`,
`website`, `whatsapp`, `other`). Responses carry
`whatsapp: { number, optIn, optInAt, optInSource, optedOutAt }`, with the
number as digits (`919876543210`). Changing the number clears the opt-in
unless a new one is sent in the same request. Errors:
`400 INVALID_WHATSAPP_NUMBER`, `400 WHATSAPP_NUMBER_REQUIRED` (opt-in without
a number).

## Purchases

### `POST /purchases`
```json
{
  "unit": "<U2>", "supplier": "<id>", "expectedDate": "2026-11-20",
  "lines": [{ "product": "<U2-R001>", "quantity": 100, "unitPrice": 540 }]
}
```
Every line must be an item of the same unit. Returns the PO with `number`
(`PO-U2-00036`) and `subtotal`.

### `GET /purchases`
Query: `unit`, `status`, `supplier`, `pending=true` (open + partially received).

### `POST /purchases/:id/cancel`, `POST /purchases/:id/close`
Cancel works only before anything has been received. Close is for a partly
received PO where the rest isn't coming.

### `POST /receipts`
Goods receipt (GRN). Against a PO:
```json
{ "purchaseOrder": "<id>", "lines": [{ "product": "<U2-R001>", "quantity": 60 }] }
```
`unitCost` defaults to the PO price. Receiving more than is outstanding on a
line is rejected and nothing is written. All lines succeed or none do.

Without a PO (e.g. a cash purchase), send `unit`, `supplier` and `unitCost` on
each line instead.

`GET /receipts?unit&purchaseOrder&supplier`

## Manufacturing

### `POST /bom`
```json
{ "unit": "<U2>", "product": "<U2-F001>", "outputQuantity": 1,
  "components": [{ "product": "<U2-R001>", "quantity": 2 }] }
```
Creating a BOM for a product that already has one creates version n+1 and
deactivates the old one. Components must belong to the same unit, raw materials
can't have a BOM, and cycles are rejected.

`GET /bom?unit&product&active`, `GET /bom/:id`, `POST /bom/:id/deactivate`

### `POST /production`
```json
{ "unit": "<U2>", "bom": "<id>", "quantity": 10, "plannedDate": "2026-11-14" }
```
(or `product` instead of `bom` to use its active BOM). Materials are calculated
from the BOM and stored on the order as `materials[].requiredQuantity`.

### `POST /production/:id/start`
Reserves every material. If any one is short, nothing is reserved and you get
`409 INSUFFICIENT_STOCK` naming the item.

### `POST /production/:id/complete`
```json
{ "producedQuantity": 10, "consumption": [{ "product": "<U2-R001>", "quantity": 21 }] }
```
Both fields are optional. By default it produces the planned quantity and
consumes exactly the BOM amounts. In one transaction it:
1. consumes materials (from the reservation, topping up from available stock
   if actual consumption is higher)
2. books the finished goods at **actual material cost / produced quantity**
3. releases any leftover reservation

A partial `producedQuantity` scales the standard consumption down. Producing
more than planned, or listing consumption for an item that isn't in the BOM, is a
`400`. Consuming more than exists is a `409`, and the whole completion rolls back.

Completing a `planned` order directly (without `start`) also works; it just
skips the reservation step.

### `POST /production/:id/cancel`
Releases reservations. Not allowed once completed.

`GET /production?unit&status&product`, `GET /production/:id`

## Stock transfers

### `POST /transfers`
```json
{ "fromUnit": "<U2>", "toUnit": "<U1>", "dispatch": true,
  "lines": [{ "product": "<U2-F001>", "quantity": 5 }] }
```
The destination item is found by `catalogKey` (U2-F001 -> U1-F001). If the
destination has no matching item you get `400 NO_DESTINATION_ITEM`. We never
guess by name or create items on the fly. You can pass `toProduct` explicitly,
but it must be in the destination unit and share the catalogue key.

You must have access to `fromUnit`. `dispatch: true` creates and dispatches in
one go. Otherwise the transfer stays `pending` until you call `/dispatch`.

### `POST /transfers/:id/dispatch` (source unit)
Stock leaves the source (`TRANSFER_OUT`) at its current average cost. Status
becomes `in_transit`.

### `POST /transfers/:id/receive` (destination unit only)
Body (optional): `{ note, warehouse }` - `warehouse` picks which of the
receiving unit's warehouses gets the goods (default warehouse otherwise).

Stock enters the destination (`TRANSFER_IN`) at the cost it left with. Status
becomes `received`. Runs in a transaction. Receiving twice, even concurrently,
fails cleanly the second time.

### `POST /transfers/:id/cancel` (source unit)
From `pending`: just cancelled. From `in_transit`: goods go back into the
source unit's stock (`TRANSFER_RETURN`).

All three actions take an optional `{ "note": "..." }`, which is stored in the
transfer's `history`.

`GET /transfers?unit&status&pending=true`: both the sending and the receiving
unit see the transfer.

## Sales

### `POST /sales`
```json
{ "unit": "<U1>", "customer": "<id>", "taxRate": 18,
  "lines": [{ "product": "<U1-F001>", "quantity": 3 }] }
```
`unitPrice` defaults to the item's selling price. Raw materials can't be sold.
Optional `warehouse` picks where it ships from (default warehouse otherwise).

Whether stock is checked here depends on the company stock rule
(`/settings/stock-policy`). With `on_confirm`, each line reserves sellable stock
(safety stock is not used) and too little stock is `409 INSUFFICIENT_STOCK` -
the order is not saved. With `on_dispatch` (older companies until they switch)
stock is **not** checked here.

### `POST /sales/:id/dispatch`
Deducts stock for every line or none (`409 INSUFFICIENT_STOCK`). Reserved
lines use their reservation; others need sellable stock at that moment.
Cancelling a confirmed order releases its reservation. Records the
cost of goods per line for margin reporting.

### `POST /sales/:id/invoice`
`{ "dueInDays": 30 }`. Only for dispatched orders, and only once (a unique index
backs this up). The invoice has `subtotal`, `taxRate`, `taxAmount` and `total`.

### `POST /sales/:id/cancel`
Only before dispatch.

`GET /sales?unit&status&customer&outstanding=true` (outstanding = confirmed or
dispatched but not yet invoiced)

### Invoices
`GET /invoices?unit&status&customer`, `GET /invoices/:id`, `POST /invoices/:id/pay`

## Dashboard & reports

All of these take `unit` (optional). The report endpoints also take `from` / `to`
(`YYYY-MM-DD`, default last 6 months). Months are bucketed in `Asia/Kolkata` time
(`REPORT_TIMEZONE`).

| path | returns |
|---|---|
| `GET /dashboard` | `totals`, `sales`, `purchases`, `manufacturing` summaries, `salesTrend`, `stockByType`, `unitPerformance`, `lowStock`, `recentMovements` |
| `GET /reports/stock` | valuation per item (`items[]`), per unit (`byUnit[]`), `totalValue`. Optional `type` filter |
| `GET /reports/movements` | movement counts / quantity / value grouped by type |
| `GET /reports/manufacturing` | output and cost by month, by product, material consumption |
| `GET /reports/purchases` | received value by month and by supplier, pending orders |
| `GET /reports/sales` | revenue, cost and margin by month; by product, by customer; paid vs unpaid invoices |

## Audit log (admin, manager)

`GET /audit-logs?unit&entity&action`. Each entry has `user`, `action`,
`entity`, `entityId`, `unit`, `summary` and `createdAt`. Managers only see entries for
their own units.

## Billing and platform owner

Billing (`/billing/*`) and the owner screens (`/platform/*`) are described in
`docs/user-guides/billing-and-plans.md` and the live spec at `/api/docs`.
Plan ids are `free`, `starter`, `growth`, `business`, `enterprise`; the old ids
`pro` and `custom` are still accepted and mean `business` and `enterprise`.

### `GET /platform/audit-logs` (platform owners only)
Owner actions on customer accounts, newest first. Query: `page`, `limit`
(max 100), `tenant` (company id), `action` (e.g. `tenant.suspend`).
Actions recorded: `tenant.create`, `tenant.extend_trial`, `tenant.suspend`,
`tenant.reactivate`, `payment.record`, `tenant.remind`, `reminders.run`, `email.test`,
and from Stage 10 `quote.create`, `quote.send`, `quote.close`, `quote.payment`,
`quote.activate`, `contract.update`, `contract.end`, `price_book.draft`,
`price_book.edit`, `price_book.publish`, `price_book.discard`.

### Selections and add-ons (Stage 10)

A selection (used by `/billing/quote`, `/billing/checkout`, `/billing/change`
and quote offers) is `{ plan, cycle, extraUnits, addOns, modules }`:

- `addOns`: modules on top of a standard plan (starter, growth, business).
  A module the plan already includes gives **400 `ALREADY_INCLUDED`**. It is
  never silently charged twice. Free cannot have add-ons or extra units.
- `modules`: only for `enterprise` (pick-your-own); Inventory core is always in.
- Responses from `/billing/quote` add `priceVersion` and, when a running
  contract has an agreed price for the same package, `contractPrice: true`
  (the line is the agreed price).

`/billing/checkout` returns the **same unpaid order** (`reused: true`) if one
for the same selection, amount and price version was opened in the last 24
hours, so a double click or a second tab can't create two payable orders.

`GET /billing/catalog` adds `priceVersion` (the version in force),
`nextPriceChange` (`{version, effectiveFrom}` or null), `custom` (Enterprise
limits) and per-plan `warehouses` and `connectors`.

`GET /auth/me` and `GET /billing/subscription` add to `subscription`:
`addOns`, `priceVersion`, `planLimits` and `planModules` (what the plan
gives), `contract` (`{number, quote, periodPrice, cycle, modules, limits,
startsAt, endsAt}` while one runs) and `contractEndedAt`. `limits` gains
`warehouses` and `connectors` (null = unlimited); `usage` gains
`warehouses` (active, excluding job worker warehouses) and `connectors`
(enabled connections).

Creating or re-enabling a warehouse or an integration connection over the
limit gives **402 `LIMIT_REACHED`** with `details: {limit, allowed, used}`.

### Quotes: customer side (`billing:manage`, i.e. admins)

| Method | Path | What it does |
|---|---|---|
| GET | `/billing/quotes?open=true` | Your requests and quotes, newest first. Each has `effectiveStatus` (adds `expired`), `package` (name, modules, add-ons, units, cycle, limits), `discount` (% below list) and, for quoted/accepted ones, `payable` `{lines, subtotal, credit, taxable, gst, gstTotal, total}` in paise |
| POST | `/billing/quotes` | Ask for a quote. Body: `modules[]`, `extraUnits`, `limits{users, warehouses, connectors, whatsappMessagesPerMonth}`, `cycle`, `message`. 201. `400 ALREADY_INCLUDED` for a module you have; `400 EMPTY_REQUEST` if nothing is asked; `409 TOO_MANY_OPEN_REQUESTS` after three open ones |
| GET | `/billing/quotes/:id` | One of your quotes (404 for another company's) |
| POST | `/billing/quotes/:id/accept` | `quoted` → `accepted`. `409 QUOTE_EXPIRED` after `offer.validUntil` |
| POST | `/billing/quotes/:id/decline` | Body `{reason?}` → `declined` |
| POST | `/billing/quotes/:id/withdraw` | A request not yet priced → `withdrawn` |
| POST | `/billing/quotes/:id/checkout` | 201, a payment order for an accepted quote (same shape as `/billing/checkout`; then `/billing/verify`). Amount = agreed price − credit for unused paid days + GST. Reuses an open order for the same quote. `400 INVALID_STATUS` before accepting; `409 ALREADY_ACTIVE` once paid; `400 NOT_PAYABLE` if nothing is due |
| GET | `/billing/history?page&limit` | Your entitlement history: `{side: customer/owner, actorEmail, action, summary, before, after, reference, createdAt}` |

Paying applies the quote: its selection becomes the subscription (a new
period from today), its price version is kept, and its price, limits and
length become the company's contract. If a second payment for an
already-active quote is captured, it adds one more period on top.

History actions: `plan.new`, `plan.upgrade`, `plan.renewal`, `plan.renewed`
(an extra period from a second payment), `plan.scheduled`, `plan.free`,
`plan.change_cancelled`, `quote.activated`, `contract.created`,
`contract.updated`, `contract.ended`, `trial.extended`, `company.suspended`,
`company.reactivated`.

Quote statuses: `requested`, `quoted`, `accepted` (these three are "open"),
`active`, `rejected` (owner turned the request down), `declined`
(customer), `withdrawn`, `cancelled` (owner cancelled a quote). Numbers are
`Q/<financial year>/<#####>`, e.g. `Q/2026-27/00001`.

### Owner Control Centre (platform owners only)

| Method | Path | What it does |
|---|---|---|
| GET | `/platform/tenants/:id` | `{company, admins, subscription, mrr, usage, contract, payments, quotes, history}` |
| GET | `/platform/tenants/:id/history` | Entitlement history, paginated |
| PATCH | `/platform/tenants/:id/contract` | Set or change the contract. Only the fields sent change; `null` clears one. Body: `number`, `periodPrice` (rupees per period, before GST), `cycle`, `modules[]` (extra modules), `limits{units, users, warehouses, connectors, invoicesPerMonth, whatsappMessagesPerMonth}` (-1 unlimited, null = plan), `startsAt`, `endsAt`, `notes`, `reason`, `allowBelowUsage`. `409 BELOW_USAGE` (with details) if a limit is under current usage, unless `allowBelowUsage: true`; `400 INVALID_DATES` if it ends before it starts. Returns the company detail |
| POST | `/platform/tenants/:id/contract/end` | Body `{reason?}`. Ends it now: `endsAt` becomes now and the rest is kept for the record; the subscription then shows `contractEndedAt`. `404 NO_CONTRACT` |
| POST | `/platform/tenants/:id/quotes` | Write a quote without a request (sales-led). Body as for `/quote` below. 201 |
| GET | `/platform/quotes?status&tenant` | Across companies (`status=open` for the three open ones); each row has `company {_id, name, plan, cycle}` |
| GET | `/platform/quotes/:id` | One quote |
| POST | `/platform/quotes/:id/quote` | Price a request, or revise a quote (`offer.revision` + 1; the customer accepts again). Body: `selection`, `limits{}` (-1 unlimited), `periodPrice`, `validDays` (1-90, default 14), `contractMonths` (1-60), `note`. Priced from the version in force; `400 ALREADY_INCLUDED` applies here too |
| POST | `/platform/quotes/:id/close` | Body `{reason}` (required). A request → `rejected`; a quote → `cancelled` |
| POST | `/platform/quotes/:id/payments` | Body `{method: bank_transfer/upi/cheque/cash, reference}`. Records the payment (GST invoice) and activates the quote (`activation: offline`). 201 `{quote, payment}` |
| POST | `/platform/quotes/:id/activate` | Body `{note}` (at least 5 characters). Activates without a payment in StockFlow (`activation: without_payment`) |
| GET | `/platform/price-books` | `{current, upcoming[], builtIn, versions[]}` |
| POST | `/platform/price-books` | Body `{from?, notes?}`. A draft copied from the version in force (or `from`). 201. `409 DRAFT_EXISTS` if a draft already exists |
| GET | `/platform/price-books/:version` | The version in full plus `changes[]` against the version in force and `subscribers` `{renewing: {plan: n}, trialing, free, onContractPrice}`. Version 0 is the built-in list |
| PATCH | `/platform/price-books/:version` | Edit a draft: `modules[]`, `plans[]`, `custom`, `extraUnitPrice`, `yearlyMonthsCharged`, `notes`. `400 PUBLISHED` for a published version; `400 INVALID_PRICE_BOOK` (with `details`) if a plan or module is missing, Free costs money, a plan lacks Inventory core, or warehouses < units |
| DELETE | `/platform/price-books/:version` | Discard a draft |
| POST | `/platform/price-books/:version/publish` | Body `{effectiveFrom?}` (default now; `400 BACKDATED` for more than a minute in the past). Published versions never change |
| GET | `/platform/integrations/health` | `{generatedAt, totals, byProvider[], queue[], connections[]}`. Per connection: company name, provider, name, mode, state, last success/error/seen times, consecutive failures, failures in 24 h, failed webhooks, `needsAttention`. No error texts or business data. Internal (StockFlow) companies are left out |

A connection needs attention when it is switched on and its state is
`error`, or it failed 3 times in a row, or 5 times in 24 hours, or it has
failed webhooks.

## Health

`GET /health` -> `{ "status": "ok", "time": "..." }`
