# 8. Integrations

Detailed documents in [../integrations/](../integrations/README.md):

- [engine.md](../integrations/engine.md): the shared engine and the Control
  Centre;
- [tally.md](../integrations/tally.md);
- [shopify.md](../integrations/shopify.md),
  [amazon.md](../integrations/amazon.md) and
  [flipkart.md](../integrations/flipkart.md);
- [whatsapp.md](../integrations/whatsapp.md);
- [credentials-checklist.md](../integrations/credentials-checklist.md).

## The core rule

StockFlow's central inventory is the **only** place a stock balance is kept.

- **Tally** is the accounting reference. It receives every real stock
  movement as an inventory voucher.
- **Marketplaces** receive the "available" figure (sellable, capped by the
  channel's share). They send orders, which reserve central stock; they never
  change stock themselves.

## Status

| Integration | Built in | Verified by | Status |
|---|---|---|---|
| TallyPrime | Stage 5 | TallyPrime simulator, bridge tests | Pending External Configuration |
| Shopify | Stage 7 | Simulated mode, recorded API answers | Pending External Configuration |
| Amazon SP-API | Stage 7 | Simulated mode, recorded API answers | Pending External Configuration |
| Flipkart Seller API | Stage 7 | Simulated mode, recorded API answers | Pending External Configuration |
| WhatsApp Business (Cloud API) | Stage 8 | Simulated mode through the real webhook receiver, recorded Graph answers | Pending External Configuration |

"Pending External Configuration" ends for a connection only when it is in
Live mode and has synced successfully with the real account.

## The shared engine (Stage 6)

- **Connection:** one company's link to one outside account. Credentials are
  encrypted with AES-256-GCM (`ENCRYPTION_KEY`), and the screen never shows
  them again.
- **Modes:** Simulated (StockFlow's own pretend shop, the default), Sandbox
  and Live. Changing the mode or the account clears the mapping and cursors.
  Going live switches stock push and order import **off** until an admin
  checks the mapping.
- **Tasks:** `test`, `items`, `stock_push` and `orders`. They run through the
  job queue, with retries, back-off and honouring `Retry-After`.
- **Webhooks:** the signature is checked, each event is stored once in
  `webhookInbox`, then processed in the queue. Failed events can be retried
  from the screen.
- **Item mapping:** their listings are linked to our items. An automatic
  match needs an exact, unambiguous key on both sides (SKU or code) and the
  same unit of measure. Everything else is left for a person, because a
  wrong match moves the wrong stock.
- **"Connect with ..." (OAuth):** the customer approves StockFlow on the
  marketplace's site. This needs StockFlow's own app registration with each
  marketplace (`SHOPIFY_API_KEY`, `AMAZON_*` and `FLIPKART_*` in the
  environment).
- **The Integration Control Centre** lists every connection with its health,
  last sync, errors and pending work.

## TallyPrime (Stage 5)

- The **Tally Bridge** runs on the customer's Tally PC (Node.js 18.17+). It
  makes only outgoing HTTPS calls to StockFlow. TallyPrime's port 9000 is
  never exposed to the internet.
- **Posting rule:** only real stock movements are posted, once each, keyed by
  movement id. These are purchase receipts, dispatches, channel dispatches
  and returns, adjustments, stock imports, and job work (as godown transfers
  and production).
  - Reservations and holds are never posted.
  - Stock read *from* Tally is never posted back.
- **The outbox** (`tallyPostings`) holds each posting as pending, blocked
  (`UNMAPPED_ITEM`), posted, failed (with back-off) or dead.
- **Schedule:** the bridge sends a heartbeat every 30 s. It also sends stock
  items and godowns every 6 h, and closing stock every hour, for comparison.
- **Access:** connecting, pairing and mapping are for admins. Managers can
  watch and fix postings. Operators don't see Tally.

## Marketplaces (Stage 7)

| | Shopify | Amazon | Flipkart |
|---|---|---|---|
| API | GraphQL Admin API | SP-API Listings and Orders (v2026-01-01) | Seller API listings v3, shipments, returns |
| Orders in | webhooks within seconds, plus a fetch every 15 min | fetched every 15 min (Amazon has no web-address webhooks) | fetched every 15 min; each order **item** is one channel order |
| Stock out | "available" at one Shopify location | merchant-fulfilled quantity per listing | inventory per listing at one Flipkart location |
| Cancels / returns | cancel releases; refund with restock "return" brings stock back | cancel releases; returns not imported (record them in StockFlow) | cancel releases; returns that arrive back restock |
| Special | privacy (compliance) webhooks answered | FBA listings left alone | reconnect every 180 days |

Stock is pushed a few seconds after any change, and every 30 minutes as a
safety net.

## WhatsApp Business (Stage 8)

- Each company connects **its own** WhatsApp Business number (Meta Cloud
  API).
- **Template messages:** dispatch notices, payment reminders and low-stock
  alerts to the team.
- **Consent:** opt-in is recorded per customer and supplier; a STOP reply
  opts the contact out.
- **Delivery:** delivery receipts are tracked. Messages go out through the
  queue with retries: Graph rate limits get a fixed 60 s wait, and HTTP 429
  honours `Retry-After`.
- **Units:** if two connections cover one unit, the oldest is used.
- **Module:** WhatsApp automation; 1,000 messages a month alone, 3,000 on
  Business.

## Simulated mode

Every API connector has a pretend shop: items, stock and orders, including
duplicates, cancellations and returns. It lets you demo, train and test with
no account. The automated tests use it end to end.
