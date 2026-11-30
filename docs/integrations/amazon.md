# Amazon (Selling Partner API)

**Status: built and tested in Simulated mode and against recorded answers in
the shape of Amazon's published API models. Pending External
Configuration:** it has not run against a real seller account, and a few
request details are marked below as still to be confirmed live.

Read [engine.md](engine.md) first. This page only covers what is special
about Amazon.

## What it does

| Direction | What |
|---|---|
| StockFlow → Amazon | Sets the merchant-fulfilled quantity of each mapped listing |
| Amazon → StockFlow | Merchant-fulfilled orders: new orders reserve stock, shipped orders are dispatched, cancelled or unfulfillable orders release stock |
| Item list | The seller's listings on the chosen marketplace, with SKU, ASIN and product type |

Amazon does not send webhooks to a web address; its notifications go only to
Amazon SQS or EventBridge. So StockFlow **fetches orders every 15 minutes**
instead. Stock is pushed a few seconds after any change and every 30
minutes.

**Fulfilled by Amazon (FBA) listings are left alone.** Their stock is in
Amazon's warehouses, so StockFlow neither sets it nor imports those orders
(`fulfilledBy=MERCHANT`).

Returns are not imported: Amazon has no simple returns feed in these APIs.
Record returned goods with a normal return in StockFlow (see
[Current limitations](#current-limitations)).

## Modes

| Mode | Means |
|---|---|
| Simulated | StockFlow's pretend seller account |
| Sandbox | Amazon's **static** sandbox (`sandbox.sellingpartnerapi-*.amazon.com`). It only answers the example requests in Amazon's API models, with canned data. That proves credentials and plumbing, not real listings |
| Live | The real seller account |

## Connecting a seller account

Choose the **Marketplace** under Settings (default Amazon.in). Then, under
**Credentials**, either:

1. **Connect with Amazon** (recommended). This needs StockFlow's public
   SP-API app on the server (below). The seller is sent to *their* Seller
   Central (for India, `sellercentral.amazon.in`), approves StockFlow, and
   comes back. StockFlow stores the seller's **refresh token**, encrypted,
   and the Seller ID Amazon sends back (`selling_partner_id`).
2. **Their own private app** (single-company installs). Paste the app's LWA
   client ID and secret and the refresh token from self-authorising it, and
   type the Seller ID (merchant token) under Settings.

Then **Test connection**. It gets a token and checks the seller really sells
on the chosen marketplace (`marketplaceParticipations`). Next run
**Sync items**, check the **Item mapping**, and switch on stock updates and
order import.

## StockFlow's own Amazon app (one-time, for the company running StockFlow)

1. Register as a **public developer** in the Solution Provider Portal
   (identity checks; 1–2 weeks).
2. Roles: **Product Listing** and **Inventory and Order Tracking**. Restricted
   roles (buyer names and addresses) are *not* needed, because StockFlow does
   not read buyer data.
3. Create the app and register:
   - **Log-in URI:** `<APP_URL>/api/oauth/amazon/login`
   - **Redirect URI:** `<APP_URL>/api/oauth/amazon/callback`
4. Server settings: `AMAZON_SP_APP_ID` (amzn1.sellerapps.app...),
   `AMAZON_LWA_CLIENT_ID`, `AMAZON_LWA_CLIENT_SECRET`. While the app is a
   **Draft** (test sellers only) set `AMAZON_SP_APP_DRAFT=true`, which adds
   `version=beta` to the consent links.
5. Diary dates: the LWA client secret must be rotated every **180 days**,
   each seller must re-approve every **365 days** (an expired approval shows
   as an auth error), and an unlisted public app is limited to 25 sellers
   until it is listed on the Appstore.

### The authorisation in detail

Amazon's website authorisation workflow, with one extra hop compared to
Shopify and Flipkart:

1. Browser → `https://<seller central>/apps/authorize/consent?application_id=<app id>&state=<ours>`
   (+ `&version=beta` for a Draft app).
2. Amazon → our **log-in URI** with `amazon_callback_uri`, `amazon_state` and
   `selling_partner_id`. We accept only an https Amazon address, take our
   state from the cookie StockFlow set when the admin pressed the button, and
   redirect to
   `amazon_callback_uri?redirect_uri=<ours>&amazon_state=...&state=...`.
3. Amazon → our **redirect URI** with `state`, `selling_partner_id` and
   `spapi_oauth_code`. The code lasts 5 minutes; StockFlow swaps it at once:
   `POST https://api.amazon.com/auth/o2/token` with
   `grant_type=authorization_code`.

## How the requests work

- **Tokens:** Login with Amazon, `grant_type=refresh_token`, giving a 1-hour
  access token sent as `x-amz-access-token`. SP-API calls no longer need AWS
  request signing. A refresh token from "Connect with Amazon" is used with
  StockFlow's app keys; one from an own app is used with that app's keys.
- **Hosts** by marketplace region: `sellingpartnerapi-eu` (India, UAE, Saudi
  Arabia, UK, Germany), `-na` (USA, Canada), `-fe` (Singapore, Australia,
  Japan).
- **Items:** Listings Items API 2021-08-01,
  `GET /listings/2021-08-01/items/{sellerId}` with `includedData=summaries,fulfillmentAvailability`.
- **Stock:** one `PATCH /listings/2021-08-01/items/{sellerId}/{sku}` per
  listing (10 per batch), with
  `{ op: "replace", path: "/attributes/fulfillment_availability", value: [{ fulfillment_channel_code: "DEFAULT", quantity }] }`.
  A refused listing is recorded for that listing only.
- **Orders:** Orders API **v2026-01-01**,
  `GET /orders/2026-01-01/orders?lastUpdatedAfter=...&fulfilledBy=MERCHANT`,
  100 per page. (The old v0 `getOrders` is removed on 27 March 2027.)

Status mapping: `PENDING`, `PENDING_AVAILABILITY`, `UNSHIPPED`,
`PARTIALLY_SHIPPED` → open; `SHIPPED` → shipped; `CANCELLED`, `UNFULFILLABLE`
→ cancelled.

## Troubleshooting

| You see | Usually |
|---|---|
| `MARKETPLACE_NOT_JOINED` | The seller does not sell on the chosen marketplace; change it under Settings |
| Auth error months after connecting | The yearly re-approval is due; press **Connect again** |
| Auth error for everyone at once | StockFlow's LWA client secret expired (180-day rotation); update `AMAZON_LWA_CLIENT_SECRET` |
| Listing refused: product type | Amazon wants the listing's real product type; run **Sync items** so StockFlow knows it |
| '"Connect with Amazon" is not set up on this StockFlow server yet' | One of `AMAZON_SP_APP_ID`, `AMAZON_LWA_CLIENT_ID`, `AMAZON_LWA_CLIENT_SECRET` is empty on the server (the server log names which) |

## What still needs a real seller account

- Confirm the listings patch path `/attributes/fulfillment_availability` and
  `fulfillment_channel_code: DEFAULT` change the merchant quantity as
  expected on Amazon.in.
- Confirm the `sandbox.` host prefix answers the static sandbox calls.
- One full run: connect through Seller Central (Draft app), items, push, an
  order from new to shipped, a cancellation.

## Current limitations

- Returns are not imported from Amazon.
- One marketplace per connection; create a second connection for a second
  marketplace.
- FBA stock is not shown in StockFlow.
- Orders arrive by polling (15 minutes by default), not instantly.
