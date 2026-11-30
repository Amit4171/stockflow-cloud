# Flipkart (Marketplace Seller API)

**Status: built and tested in Simulated mode and against recorded answers in
the shape of Flipkart's own Java SDK models. Pending External
Configuration:** StockFlow is not yet a registered Flipkart API partner, and
some return details must be confirmed with live data (listed below).

Read [engine.md](engine.md) first. This page only covers what is special
about Flipkart.

## What it does

| Direction | What |
|---|---|
| StockFlow → Flipkart | Sets each mapped listing's inventory at one Flipkart location (warehouse) |
| Flipkart → StockFlow | New order items reserve stock; dispatched items are dispatched; cancelled items release stock; returns that have arrived back bring stock back |
| Item list | Listings for StockFlow's own company SKUs (see "Items" below) |

Flipkart has no order webhooks to a web address, so **orders are fetched
every 15 minutes**. Stock is pushed a few seconds after any change and every
30 minutes.

### Order items, not orders

Flipkart ships, cancels and returns each **order item** on its own. So each
Flipkart order item becomes one StockFlow channel order, whose id is the
order item id. A Flipkart order with three different products shows as three
channel orders in StockFlow.

### Fulfilment profiles

| `fulfillment_profile` | Stock is | StockFlow |
|---|---|---|
| `NON_FBF` | With the seller; the seller ships | Synced |
| `FBF_LITE` | In the seller's own warehouse, shipped through Flipkart's logistics | Synced (the stock is the seller's) |
| `FBF` | In Flipkart's warehouses | **Left alone**: not pushed, flagged on the mapping screen |

The comparison is exact. A loose match on "FBF" would also catch `NON_FBF`,
which was a real bug found and fixed in testing.

## Modes

| Mode | Means |
|---|---|
| Simulated | StockFlow's pretend seller account |
| Sandbox | `sandbox-api.flipkart.net`, with **separate** sandbox app keys. Flipkart requires a passing sandbox run before it approves production access |
| Live | `api.flipkart.net` |

## Connecting a seller account

Under **Credentials**, either:

1. **Connect with Flipkart** (the only allowed way for a multi-company
   service). This needs StockFlow's Flipkart partner app on the server. The
   seller approves StockFlow on Flipkart and comes back. StockFlow stores the
   seller's **refresh token**, encrypted, with its expiry date.
2. **Their own self-access app.** Only for a single-company install run by
   that seller themselves. Flipkart's terms do not allow a seller's
   self-access app to be shared with a third party, and doing so can get the
   seller account deactivated. Paste its Application ID and secret.

There is no seller ID to type in: the token already belongs to one seller,
so the connection form has no account field for Flipkart (Shopify asks for
the shop domain and Amazon for the seller ID).

If the seller ships from more than one Flipkart location, set **Flipkart
location ID** (LOC...) under Settings. Otherwise each listing's first enabled
location is used.

Then **Test connection**, **Sync items**, check the **Item mapping**, and
switch on stock updates and order import.

### Reconnect every 180 days

Flipkart's refresh token lasts **180 days**; the access token lasts 60.
Approving again in the last 21 days renews it. StockFlow keeps the expiry
date (`oauth.refreshExpiresAt`). From three weeks before it, the connection
screen shows a warning, which turns red once it has passed. An admin then
presses **Connect again**. After expiry, syncs fail with an auth error until
then.

## StockFlow's own Flipkart app (one-time, for the company running StockFlow)

1. Register as a Flipkart **API partner** (third-party application) in the
   seller API partner portal. Verification takes about 72 hours.
2. Register the redirect URL `<APP_URL>/api/oauth/flipkart/callback`. It must
   be **https**.
3. Server settings: `FLIPKART_SANDBOX_APP_ID` and `FLIPKART_SANDBOX_APP_SECRET`
   for the sandbox app, `FLIPKART_APP_ID` and `FLIPKART_APP_SECRET` for
   production. The button is offered per mode, only where that mode's app is
   set.
4. Run a sandbox seller through the whole flow (Flipkart asks for this
   before production approval).

### The authorisation in detail

1. Browser → `https://<api|sandbox-api>.flipkart.net/oauth-service/oauth/authorize?client_id&redirect_uri&response_type=code&scope=Seller_Api&state`.
2. Flipkart → our callback with `code` and `state`.
3. StockFlow swaps the code at once:
   `GET /oauth-service/oauth/token?redirect_uri&grant_type=authorization_code&state&code`
   with HTTP Basic (app id : app secret). The answer has `access_token`,
   `refresh_token` and `refresh_token_expires_in`.

## How the requests work

- **Tokens:** `GET /oauth-service/oauth/token` with HTTP Basic using the app's
  ID and secret. Sellers connected with the button use
  `grant_type=refresh_token&refresh_token=...` with StockFlow's partner app;
  own apps use `grant_type=client_credentials&scope=Seller_Api`. Tokens are
  cached until shortly before they expire.
- **Items:** Flipkart has no "list all my listings" call, only "look these
  SKUs up". So StockFlow asks about its own company SKUs:
  `GET /sellers/listings/v3/{sku1,sku2,...}`, 10 SKUs per call. A listing whose
  SKU is not a StockFlow company SKU cannot be found; give it one or map it by
  hand.
- **Stock:** `POST /sellers/listings/v3/update/inventory`, 10 SKUs per call,
  `{ "<sku>": { product_id, locations: [{ id, inventory }] } }`. Per-SKU
  errors are recorded for that listing only.
- **Orders:** `POST /sellers/v3/shipments/filter/` for each type:
  `preDispatch` (APPROVED, PACKING_IN_PROGRESS, FORM_FAILED, PACKED,
  READY_TO_DISPATCH → open), `postDispatch` (PICKUP_COMPLETE, SHIPPED,
  DELIVERED → shipped) and `cancelled`, following `nextPageUrl` while
  `hasMore`, at most 20 pages per type per run. Each run re-reads the last 2
  minutes; repeats are harmless.
- **Returns:** `GET /sellers/v2/returns?source=...&modifiedAfter=...&modifiedBefore=...`
  for `customer_return` and `courier_return`.

### Returns: the arrived rule

A return only puts stock back once the goods are **back with the seller**.
StockFlow treats a return as arrived when its `status` contains "complete" or
its `shipmentStatus` contains "deliver". Returns still on the way are
skipped. They are read again when Flipkart next changes them (returns are
searched by modified date, and arriving changes the status). A return only
applies to an order item StockFlow already has.

**To confirm with live data:** Flipkart's documentation does not list the
exact `source` values or return status strings. The values above are the ones
used in its seller panel and SDK examples. The first live account should be
checked, and the two constants (`RETURN_SOURCES` and `returnArrived` in
`flipkart/client.js`) adjusted if needed.

## Troubleshooting

| You see | Usually |
|---|---|
| Amber "approval runs out in N days" | Press **Connect again** under Credentials |
| Auth error after 180 days | The refresh token expired; **Connect again** |
| A listing never appears in the item list | Its seller SKU is not a StockFlow company SKU |
| "fulfilled by Flipkart" on a listing | FBF stock is in Flipkart's warehouse; StockFlow leaves it alone |
| Stock set at the wrong warehouse | Set **Flipkart location ID** |

## What still needs a real account

- API partner registration and a full sandbox run (connect, items, push,
  order from approved to delivered, a cancellation, a customer return and a
  courier return).
- Confirm the return `source` values and the arrived rule above, and that a
  return's modified date changes when it arrives (StockFlow relies on that to
  see it again).
- Confirm `FBF_LITE` stock is set by the seller (not Flipkart) on that
  account.

## Current limitations

- One Flipkart location per connection.
- Orders arrive by polling, not instantly.
- Order items over 20 pages per shipment type in one run (about 400) are
  picked up on the next run.
