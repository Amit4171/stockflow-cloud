# TallyPrime integration

**Status: built and tested against a TallyPrime simulator. Pending External
Configuration.** No real TallyPrime has been connected yet; the last section
lists exactly what has to be checked on the first real one.

This page explains how StockFlow and TallyPrime work together, what moves in
each direction, and where the code lives.

![Postings screen](../screenshots/tally-postings.png)

## The idea in one paragraph

StockFlow stays the place where stock is managed. Every real stock movement
(goods received, goods dispatched, a correction, production, a transfer) is
turned into an **inventory voucher** and posted to the customer's TallyPrime,
so the accountant sees the same quantities without re-typing anything. In the
other direction StockFlow reads Tally's stock item list (for mapping) and
Tally's closing stock (for comparison). Reading stock never changes StockFlow
on its own: a person reviews it as a normal stock count first.

## Pieces

```
 Customer's PC                                StockFlow Cloud
┌─────────────────────────────┐              ┌──────────────────────────────────────┐
│ TallyPrime  :9000 (local)   │              │ /api/tally-bridge/*  (bridge token)   │
│     ▲  XML over HTTP        │   HTTPS out  │    pair, heartbeat, masters, stock,   │
│     │                       │ ───────────▶ │    postings/lease, postings/:id/result│
│ Tally Bridge (tally-bridge/)│              │                                       │
└─────────────────────────────┘              │ /api/integrations/tally/* (users)     │
                                             │    the Integrations > Tally screen    │
                                             │                                       │
                                             │ postingService: ledger ──▶ outbox     │
                                             └──────────────────────────────────────┘
```

- **Tally Bridge** - a dependency-free Node.js program on the Tally PC. See
  [tally-bridge/README.md](../../tally-bridge/README.md).
- **Bridge API** - `backend/src/routes/tallyBridge.js`, authenticated with
  `Authorization: Bridge sfb_…` (`integrations/tally/bridgeAuth.js`). A bridge
  token can only touch its own connection.
- **Screen API** - `/api/integrations/tally/*` in `routes/index.js`, guarded
  by the `integrations:*` permissions.
- **Services** - `integrations/tally/tallyService.js` (connections, pairing,
  mapping, stock comparison, bridge reports) and
  `integrations/tally/postingService.js` (the outbox).
- **Shared XML** - `shared/utilities/tallyXml.js` builds and parses every Tally
  XML message. The cloud and the bridge use the same file, so they cannot
  drift apart.
- **Screen** - `frontend/src/pages/integrations/TallyPage.jsx` (Integrations > Tally).

## Connecting

1. An admin opens **Integrations > Tally > Connect Tally**, names the
   connection and picks the business units whose stock goes to this Tally
   company. A unit can belong to only one Tally connection (otherwise its
   movements would be posted twice).
2. StockFlow shows a **pairing code** (for example `E8Y2-RQ22`). It is shown
   once, works once and expires after 15 minutes. Only its SHA-256 hash is
   stored.
3. On the Tally PC: `node src\index.js pair --server <address> --code <code>`.
   The bridge receives a long random token (`sfb_…`). StockFlow stores only
   the token's hash; on Windows the bridge encrypts it with DPAPI.
4. The first heartbeat reports which companies are open in Tally. If exactly
   one is open it is chosen automatically; otherwise the admin picks one on
   the screen. A bridge that later reads a different company is refused with
   `COMPANY_MISMATCH`.

**New pairing code** replaces the bridge (for a new PC). The old token keeps
working until the new bridge actually pairs, so syncing does not stop while
someone walks to the other PC. **Revoke bridge** stops the current token on
its next call. **Disconnect** switches the connection off: posted vouchers and
the sync history are kept, item mappings and unposted vouchers are removed,
and it is refused while a voucher is being sent.

### Connection states

| State | Meaning |
|---|---|
| `awaiting_bridge` | Created, no bridge has paired yet |
| `connected` | The bridge called in within the last 3 minutes and Tally answers |
| `error` | The bridge is running but cannot reach Tally (Tally closed, company not loaded) |
| `offline` | No call from the bridge for more than 3 minutes (worked out when read, not stored) |
| `disabled` | Disconnected |

`mode` is `simulated` while the bridge reports the StockFlow simulator, and
the screen then shows **Pending external configuration**.

## What is posted to Tally

Only movements where goods really moved. Each ledger line is posted exactly
once.

| StockFlow movement | Family | Default Tally voucher |
|---|---|---|
| `PURCHASE_RECEIPT` | purchase | Receipt Note |
| `SALES_DISPATCH`, `CHANNEL_DISPATCH` | sale | Delivery Note |
| `CHANNEL_RETURN` | sales_return | Rejections In |
| `OPENING`, `ADJUSTMENT_IN/OUT`, `STOCK_IMPORT`, `RECONCILIATION` | adjustment | Stock Journal |
| `PRODUCTION_CONSUMPTION`, `PRODUCTION_OUTPUT` | production | Stock Journal |
| `WAREHOUSE_OUT/IN` | godown_transfer | Stock Journal |
| `TRANSFER_OUT/IN/RETURN` | unit_transfer | Stock Journal |

**Never posted:** reservations, `STOCK_BLOCK`/`STOCK_UNBLOCK` (no goods
moved), and anything that came *from* Tally (a stock count made from Tally's
figures is marked `FROM_TALLY` and skipped). That is what keeps Tally from
counting a sale twice.

Voucher type names can be changed per family under **Settings** (for
customers who created their own voucher types in Tally). Vouchers are
**inventory only**: quantities, godowns and cost rates. Accounting entries,
ledgers and GST stay with the accountant.

**History is not back-posted.** A connection posts movements recorded after
it was created (`postFrom`). An admin can move "post movements from" earlier
under Settings to include older movements on purpose.

## How a movement becomes a voucher (the outbox)

```
StockMovement (ledger) ──collect──▶ TallyPosting (pending | blocked)
                                        │ bridge asks: POST postings/lease
                                        ▼
                                    sending (5-minute lease) ──▶ Tally import
                                        │ bridge reports: POST postings/:id/result
                         ┌──────────────┼───────────────────────────┐
                         ▼              ▼                           ▼
                      posted     failed (retry with back-off)   dead (after 8 tries)
```

- **Collect** (`postingService.collect`) scans the ledger by `_id` from where
  it last looked (minus 10 minutes, to catch slow transactions), never before
  `postFrom`. It groups lines into one posting per document
  (`family:unit:reference`). It runs when the bridge asks for work, when
  someone opens the Postings tab (at most once every 15 seconds per
  connection), or from **Look for new movements**. No background job is
  needed: while the bridge is off, movements simply wait in the ledger.
- **One voucher per document.** Lines for the same item and godown are merged.
  If a document nets to zero in Tally (for example a move between two
  warehouses that share one godown) it is skipped as `NO_CHANGE_IN_TALLY`.
- **REMOTEID.** Every voucher carries `SF-<connectionId>-<firstMovementId>`.
  Tally is documented to treat a second import with the same REMOTEID as an
  alteration, so a voucher re-sent after a timeout should not duplicate. The
  simulator behaves that way and the tests rely on it; on a real TallyPrime
  it is point 3 of "What still needs a real TallyPrime" below.
- **Unmapped items** park the posting as `blocked` (`UNMAPPED_ITEM`) instead
  of failing. Mapping the item releases it automatically.
- **Results.** A Tally response is a success only if it has no `LINEERROR`,
  no errors and created or altered something. `TALLY_UNREACHABLE` does not
  use up a try. Other failures retry after 30 s, 1 min, 2 min … up to 1 hour,
  and become `dead` after 8 tries. A lease the bridge never answers comes back
  after 5 minutes.
- **People** can retry a `failed`, `dead` or `skipped` posting, or skip one
  with a reason. Both are written to the audit log. Every posting's movements
  and exact XML can be opened from the Postings tab.

## Item mapping

Each StockFlow item that should reach Tally is linked to one Tally stock
item (`ExternalItemLink`). When the bridge sends the item list, StockFlow
matches automatically by item **code**, then **catalog key (SKU)**, then a
**unique name**, only when the match is unambiguous on both sides. Everything
else is mapped by hand on the **Item mapping** tab.

**Units must agree.** Quantities are posted one-for-one, so 7 pcs mapped to
an item Tally keeps in Kg would arrive as 7 Kg. Common spellings are treated
as the same unit (`pcs` = `Nos` = `pieces`, `kg` = `Kgs`, `ltr` = `Litre`, …;
see `sameUnit` in `tallyXml.js`). A mapping between different units is
refused with `409 UNIT_DIFFERS` until someone confirms it, is never made
automatically, is flagged **Units differ** on the screens, and is left out of
stock counts made from Tally.

![Unit check](../screenshots/tally-unit-check.png)

## Godowns

Each StockFlow warehouse posts into one Tally godown (Settings tab). Unmapped
warehouses use the default godown (Tally's own default is `Main Location`).
The godown list comes from Tally, so only real godowns can be chosen.

## Reading stock from Tally

The bridge reads Tally's closing stock every hour (or on **Read stock now**).
The **Stock vs Tally** tab shows Tally's figure next to StockFlow's total over
every warehouse of the linked units.

![Stock vs Tally](../screenshots/tally-stock.png)

**Make StockFlow match Tally** prepares an ordinary stock count import (the
Stage 4 import screen) for the items that differ. Nothing changes until a
person reviews and confirms it. Because Tally gives one company-wide figure,
the chosen warehouse receives "Tally total minus what the other warehouses
hold", and this is only offered when the connection covers exactly one unit.
Movements created by that import are never posted back to Tally.

## Permissions

| Permission | Roles | Allows |
|---|---|---|
| `integrations:read` | admin, manager | See the Tally screen, postings, mapping, stock, history |
| `integrations:operate` | admin, manager | **Sync items now**, **Read stock now**, **Test connection**, look for movements, retry or skip postings |
| `integrations:manage` | admin | Connect, pair, revoke, disconnect, settings, item mapping |
| `imports:write` (+ read) | admin, manager | Make a stock count from Tally's figures |

Operators and viewers have none of these: the Tally menu item is hidden for
them, opening `/integrations/tally` directly sends them to the Dashboard, and
the API answers 403.

## API

Screen API (user JWT), all under `/api/integrations/tally`:

| Method and path | What |
|---|---|
| `GET /` | List connections |
| `POST /` | Create `{name, units[]}` → `{connection, pairingCode, pairingExpiresAt}` |
| `GET /:id` | One connection |
| `PATCH /:id` | Settings: `company`, `postingEnabled`, `voucherTypes`, `godowns`, `defaultGodown`, `postFrom` |
| `DELETE /:id` | Disconnect |
| `POST /:id/pairing` | New pairing code |
| `POST /:id/revoke` | Revoke the bridge token |
| `POST /:id/commands` | `{command: sync_masters \| read_stock \| test_tally}` for the bridge |
| `GET /:id/items` | Our items with their mapping (`status=mapped\|unmapped`, `search`, paging) |
| `GET /:id/tally-items` | Tally's stock items (`search`) |
| `PUT /:id/items` | Map `{product, externalId, allowUnitDifference?}`; `externalId: null` unmaps |
| `POST /:id/items/auto-match` | Match again automatically |
| `GET /:id/stock` | Stock comparison |
| `POST /:id/stock/count` | `{warehouse, onlyDifferent?}` → a stock import to review |
| `GET /:id/postings` | Outbox (`status`, paging) with counts per status |
| `POST /:id/postings/collect` | Look for new movements now |
| `GET /:id/postings/:postingId` | Posting, its movements and the voucher XML |
| `POST /:id/postings/:postingId/retry` | Send again |
| `POST /:id/postings/:postingId/skip` | `{reason}` - never send |
| `GET /:id/history` | Sync history (`status=ok\|warning\|error`, paging) |

Bridge API (`Authorization: Bridge sfb_…`), under `/api/tally-bridge`:
`POST /pair` (public, rate-limited), `/heartbeat`, `/masters`, `/stock`,
`/postings/lease`, `/postings/:id/result`, `/log`. Full request bodies are
in the OpenAPI document at `/api/docs`.

Example - map an item whose units differ, after the user confirmed:

```http
PUT /api/integrations/tally/6af7…/items
Authorization: Bearer <token>
Content-Type: application/json

{ "product": "6af7…", "externalId": "BRASS-ROD-12MM", "allowUnitDifference": true }
```

```json
{ "data": { "product": "6af7…", "link": { "externalId": "BRASS-ROD-12MM", "matchedBy": "manual", "tallyUnit": "Kg", "unitDiffers": true } } }
```

## Data

| Collection | Holds |
|---|---|
| `integrationConnections` | One per connection: units, company, settings, bridge (token hash, machine, last seen), `postFrom`/`postFromId`, health |
| `externalItems` | Tally's stock items: name, group, base unit, last closing quantity |
| `externalItemLinks` | Our item ↔ Tally item, per connection and unit |
| `tallyPostings` | The outbox: one row per voucher, with status, tries, last error, REMOTEID |
| `integrationLogs` | Sync history (kept 90 days by a TTL index) |

The connection, log, external item and link collections are generic
(`provider` field) and will be reused by the marketplace and WhatsApp
integrations.

## Testing it

- `tests/unit/tallyXml.test.js` - XML building and parsing, dates, units.
- `tests/integration/tally.test.js` - pairing, mapping, unit checks,
  collection, retries, leases, blocked postings, godowns, stock comparison,
  stock counts, disconnect, tenant isolation, and an end-to-end run of the
  real bridge against the simulator over HTTP.
- `tally-bridge/tests/` - the bridge's loop and Tally client (`npm run test:bridge`).

To try it by hand, see "Trying it without TallyPrime" in the bridge README.
The seeded demo company already has a "Head office Tally" connection with
Tally's items and stock read in; click **New pairing code** and pair a bridge
with the simulator to see vouchers flow.

## What still needs a real TallyPrime

Everything above works against the simulator, which answers the same XML
requests as TallyPrime. These points can only be proven on a real
installation, and should be checked on the first pilot (copy of the
customer's company, never the live one):

1. **Export requests** - the inline TDL collections for companies, stock
   items, godowns and closing stock return what the parser expects
   (especially `CLOSINGBALANCE` and `BASEUNITS` formats, and items with
   alternate units).
2. **Voucher import** - Receipt Note, Delivery Note, Rejections In and Stock
   Journal import without errors in TallyPrime 4.x and later, with
   inventory-only voucher types (no accounting allocations). Some companies
   configure these voucher types to require a party ledger; such companies
   will need custom voucher types (set them under Settings).
3. **REMOTEID behaviour** - re-sending the same voucher alters it instead of
   creating a second one.
4. **Dates and numbering** - vouchers land on the right day (IST), and
   Tally's own voucher numbering is not disturbed.
5. **Godowns** - companies without "Maintain multiple godowns" accept the
   `Main Location` default.
6. **Speed** - posting 300 ms apart keeps Tally responsive with a large
   backlog.
7. **Windows** - the Task Scheduler scripts and DPAPI token storage
   (`installer/`) work on Windows 10/11 with a normal and an administrator
   account.

Accounts and access to get are in
[credentials-checklist.md](credentials-checklist.md), section B.
