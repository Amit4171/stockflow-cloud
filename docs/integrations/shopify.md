# Shopify

**Status: built and tested against Shopify's documented API, in Simulated
mode and with recorded answers. Pending External Configuration:** it has not
yet run against a real store with StockFlow's own Shopify app.

Read [engine.md](engine.md) first. This page only covers what is special
about Shopify.

## What it does

| Direction | What |
|---|---|
| StockFlow → Shopify | Sets the "available" quantity of each mapped variant at one Shopify location |
| Shopify → StockFlow | New orders reserve stock; fulfilled orders are dispatched; cancelled orders release stock; refunds with restock type "return" bring stock back |
| Item list | Every product variant, with its SKU and inventory item id |

Orders arrive by **webhook** within seconds, and are also fetched every 15
minutes as a safety net. Stock is pushed a few seconds after any change and
every 30 minutes.

## Modes

| Mode | Means |
|---|---|
| Simulated | StockFlow's pretend store. Orders arrive through the real webhook receiver |
| Sandbox | A Shopify **development store** (free from the Dev Dashboard); same API as live |
| Live | A real store |

## Connecting a store

The admin first enters the store's `my-store.myshopify.com` domain under
**Settings** and saves. Then, under **Credentials**, either:

1. **Connect with Shopify** (recommended). This needs StockFlow's own app on
   the server (below). The merchant approves StockFlow in their Shopify admin
   and comes back. StockFlow stores an **offline access token** for that
   store, encrypted.
2. **Their own app** (single-company installs). The merchant creates an app
   in the Shopify Dev Dashboard for their own organization, installs it on
   the store, and pastes its Client ID and Client secret. StockFlow exchanges
   them for a 24-hour token (client credentials grant) whenever needed. This
   works only for stores in the app's own organization; Shopify answers
   `shop_not_permitted` for others.
3. **Older custom app** made in the store admin before 2026: paste its
   `shpat_` token in "Admin API access token" (and the app's secret, which
   signs webhooks).

Then: **Test connection** checks the token, reads the locations and registers
StockFlow's webhooks. Next, **Sync items** and check the **Item mapping**.
Finally switch on stock updates and order import (they are off after going
live).

If the store has more than one location, set **Location name** under
Settings. StockFlow refuses to guess which location's stock to set.

## StockFlow's own Shopify app (one-time, for the company running StockFlow)

1. Shopify Partner account, then **Dev Dashboard → Create app**.
2. **Access scopes:** `read_products, read_inventory, write_inventory,
   read_locations, read_orders` (the `SHOPIFY_SCOPES` default).
3. **Redirect URL:** `<APP_URL>/api/oauth/shopify/callback`.
4. **Compliance webhooks** (required for any app installed on more than one
   store): `<APP_URL>/api/webhooks/shopify/compliance` for customer data
   request, customer redact and shop redact.
5. **Protected customer data access**, level 1. Order data and order webhooks
   need it.
6. Put the Client ID and secret in `SHOPIFY_API_KEY` and `SHOPIFY_API_SECRET`.
   The secret also checks the webhooks of every store connected this way.
7. Distribution: **custom distribution** for a handful of known merchants, or
   **public** (App Store review, 1–3 weeks). A public app must charge through
   Shopify's Billing API rather than Razorpay. That is decision D6: not built
   yet, see [Current limitations](#current-limitations).

## How the requests work

- **API:** GraphQL Admin API, version `2026-10`
  (`/admin/api/2026-10/graphql.json`), with the token in
  `X-Shopify-Access-Token`.
- **Items:** `productVariants`, 250 per page, with `inventoryItem { id tracked }`.
  Variants without "Track quantity" cannot be set and are reported.
- **Stock:** one `inventorySetQuantities` call per batch of up to 100
  variants, name `available`, at the chosen location, with
  `changeFromQuantity: null` ("set it, whatever it is now", right because
  StockFlow is the source of truth) and an `@idempotent` key. `userErrors`
  are matched back to the variant they belong to.
- **Orders:** `orders(query: "updated_at:>'<cursor>'")` with line items and
  refunds. On the first run it looks back 48 hours.
- **Webhooks:** StockFlow registers `ORDERS_CREATE`, `ORDERS_UPDATED` and
  `ORDERS_CANCELLED` to the connection's address during the connection test.
  It accepts any `orders/*` topic, verifies `X-Shopify-Hmac-Sha256` (base64
  HMAC-SHA256 of the raw body with the app secret), and uses
  `X-Shopify-Webhook-Id` as the event id, so redeliveries are ignored.

Status mapping: `cancelled_at` set → cancelled; fulfilment status fulfilled →
shipped; otherwise open. Refund lines with restock type `return` are returns,
summed per SKU.

Errors: `THROTTLED` → retried after the wait time; `ACCESS_DENIED` or 401 →
auth error (connection goes to `error`); other `userErrors` → that variant
only.

## Privacy (compliance) webhooks

`POST /api/webhooks/shopify/compliance` is one address for every store,
signed with `SHOPIFY_API_SECRET`. A bad signature gets 401. It finds every
StockFlow connection for the `shop_domain`, then:

| Topic | What StockFlow does |
|---|---|
| `customers/redact` | Removes that customer's orders from stored webhook bodies and clears the customer name on those orders |
| `shop/redact` (48 h after uninstall) | Deletes the store's stored webhooks, listings and mapping, removes its credentials and switches the connection off; clears customer names on its orders. Stock and order history stay, because they are the tenant's own records |
| `customers/data_request` | Records what StockFlow holds for those orders (sync history warning, audit log, server log). **The operator must send this to the store owner within 30 days**; it is not automatic |

What StockFlow holds about a store's customers is small: the raw order
webhooks (deleted after 30 days) and a customer name on orders when the
connector provides one. Stock movements carry no personal data.

## Troubleshooting

| You see | Usually |
|---|---|
| "The store did not grant: ..." after Connect | The app's scopes changed; update the app version, then connect again |
| "Shopify answered for X, but this connection is for Y" | The merchant approved on a different store; fix the shop domain or log in to the right store |
| `LOCATION_REQUIRED` | The store has several locations; set **Location name** |
| Variants "not tracked" | Turn on **Track quantity** for those variants in Shopify |
| Webhooks 401 in the Events tab | The secret changed. For own apps, save the new Client secret; for StockFlow's app, check `SHOPIFY_API_SECRET` |

## What still needs a real store

- One full run on a development store with StockFlow's app: connect, items,
  push, an order through webhook, fulfil, cancel, refund with return.
- Confirm the scopes are enough for `inventorySetQuantities` on the 2026-10
  API, and that protected customer data approval covers the order webhooks.
- App Store review, if StockFlow is listed publicly.

## Current limitations

- One location per connection.
- Partial fulfilments are kept open until the order is fully fulfilled.
- Shopify Billing API (needed for a public App Store listing) is not built.
- The `app/uninstalled` webhook is not used. An uninstalled store shows up as
  an auth error on the next sync, and its data is erased when Shopify sends
  `shop/redact`.
