# The integration engine and the Integration Control Centre

Stage 6 built one engine that every outside system plugs into: Shopify,
Amazon and Flipkart (Stage 7), WhatsApp (Stage 8) and, for history, status
and item mapping, Tally (Stage 5). This page explains how it works. The
pages for each provider ([shopify.md](shopify.md), [amazon.md](amazon.md),
[flipkart.md](flipkart.md), [tally.md](tally.md)) only cover what is special
about that provider.

## The idea in one paragraph

A **connection** is one company's link to one outside account (one Shopify
store, one Amazon seller account). Each provider has a **connector**: a small
module that knows that provider's API and translates it into StockFlow's
shapes. Everything else is shared: storing credentials encrypted, deciding
when to sync, retrying failures, taking webhooks in safely, matching their
items to ours, applying orders to stock, and keeping a sync history. The
central inventory stays the only place a stock balance is kept. Sales
channels are told how much they may sell and send orders back; they never
change stock themselves.

## Pieces

| Piece | File | Job |
|---|---|---|
| Registry | `backend/src/integrations/core/registry.js` | The list of connectors and the shape every connector definition follows (documented at the top of the file) |
| Connections | `core/connections.js`, `models/IntegrationConnection.js` | Loading, credentials (encrypted with `ENCRYPTION_KEY`), what is still missing, what the screen may see |
| Sync engine | `core/syncEngine.js` | Runs a task (`test`, `items`, `stock_push`, `orders`) the same way for every connector |
| Scheduler | `core/scheduler.js` | Queues tasks when they are due and after stock changes |
| Job queue | `backend/src/queues/index.js`, `models/Job.js` | Runs the queued tasks with retries; MongoDB-backed, no Redis |
| Webhook inbox | `core/webhooks.js`, `models/WebhookInbox.js`, `routes/webhooks.js` | Checks signatures, stores each event once, processes it in the queue |
| Item mapping | `core/items.js`, `models/ExternalItem.js`, `models/ExternalItemLink.js` | Their items, our items, and the links between them |
| Order sync | `core/orderSync.js` → `inventory/channelOrderService.js` | Turns a channel order into a reservation, dispatch, cancellation or return |
| Simulator | `core/simulator.js`, `models/SimulatedChannel.js` | The pretend shop behind Simulated mode |
| "Connect with ..." | `core/oauth.js`, `routes/oauth.js`, `<provider>/oauth.js` | Provider consent screens (OAuth) |
| HTTP | `core/http.js`, `core/tokens.js`, `core/errors.js` | Timeouts, error classification, short-lived token caching |
| Screens | `frontend/src/pages/integrations/IntegrationsPage.jsx`, `IntegrationDetailPage.jsx`, `components/integrations/*` | The Control Centre and the connection screens |

## Modes

Every API connector has three modes. A new connection starts in
**Simulated** mode.

| Mode | Talks to | Use |
|---|---|---|
| Simulated | StockFlow's own pretend shop | Trying everything without any account; demos; tests |
| Sandbox | The provider's official test system | Proving credentials and requests before going live |
| Live | The real account | Real stock, real orders |

Changing the mode or the account (shop domain, seller id) clears the item
list, the mapping, the sync cursors and the last-run figures, and puts the
connection back to "pending configuration", because they belong to the old
account. Going live also switches stock updates and order import **off**
(unless the same request sets them explicitly), so nothing reaches a real
shop until an admin has checked the mapping and switched them on.

### Pending External Configuration

A connection shows **Pending External Configuration** (badge and banner)
unless all of these are true: it is in Live mode, it is not waiting for
set-up, and it has had at least one successful sync with the provider. So a
connection is never called live just because someone typed in keys.

## Connection states

| State | Meaning |
|---|---|
| `pending_configuration` | Something is missing (the screen lists exactly what), or the first test has not passed yet |
| `connected` | The last connection test passed |
| `error` | The provider refused the credentials. Not retried until someone fixes them |
| `disabled` | Switched off by an admin |
| `awaiting_bridge` | Tally only: waiting for the Tally Bridge to pair |

**What is still missing** (`configuration.missing`) comes from the connector
definition: required credential fields, the account, and the connector's own
`configurationNeeds()` when there is more than one way in (for example "Connect
with Shopify" *or* your own app's keys). Server setting names such as
`SHOPIFY_API_SECRET` are never shown to customers; they go to the server log.

## Tasks and when they run

| Task | What it does | Default interval |
|---|---|---|
| `test` | Can we reach the provider with these credentials? Queued after credentials are saved | on demand |
| `items` | Read their listings, save them, auto-match by SKU | Shopify 6 h, Amazon and Flipkart 12 h |
| `stock_push` | Send each mapped listing the quantity it may sell | 30 min, plus a few seconds after any stock change |
| `orders` | Fetch new and changed orders and apply them to stock | 15 min |

Intervals can be changed per connection (`settings.schedule`, in minutes).
The scheduler checks every minute. After a stock change it waits a few
seconds (5 s, at most 15 s) so a burst of changes becomes one push. Dedupe
keys keep at most one waiting job per connection and task.

Each task takes a 10-minute lock, so a scheduled run and a "Sync now" press
never overlap. If a server dies mid-run, the lock expires by itself.

**What "available" means for a channel:** physical stock − reserved −
blocked − safety stock, summed over the connection's business units and
filtered by the channel's allocation rules (the inventory engine's
`channelStock`). Pushes are batched per provider (Shopify 100 per call,
Flipkart 50, Amazon 10 listing patches), and only changed figures are sent
unless "Send all" (force) is used.

## Failures and retries

Provider calls fail in four ways, and each is handled differently (`core/errors.js`):

| Kind | Example | What happens |
|---|---|---|
| Retryable | Timeout, 5xx, provider down | The job is retried: 30 s, 1 min, 2 min, 4 min ... at most an hour apart; up to 6 attempts for sync jobs, 8 for webhooks |
| Rate limit | 429, Shopify `THROTTLED` | Retried after the provider's own wait time when it gives one |
| Auth | 401/403, revoked token | Connection goes to `error`; not retried |
| Rejected | One listing refused | Recorded for that listing only; the rest of the push carries on |

After any failed run the connection's health turns to a warning and the
Control Centre shows the last error; the next successful run clears it. A failed order (for example an unmapped SKU) is fetched again
on later runs for up to 3 days, then the cursor moves past it and it stays
listed under "needs attention".

## Webhooks

Webhook address: `<APP_URL>/api/webhooks/<provider>/<key>`. The key is random
and belongs to one connection.

1. The raw body is checked against the provider's signature (for example
   Shopify's HMAC). A bad signature gets **401** and nothing is stored.
2. The event is stored once in the webhook inbox. A unique (connection, event
   id) index turns a provider's repeated deliveries into no-ops.
3. StockFlow answers **200** straight away, and the event is processed in the
   job queue with retries. Failed events can be retried from the **Events** tab.

Inbox bodies are deleted automatically after 30 days.

**The address rule:**
- Pausing a connection keeps the address. Events are answered with 200
  `{ ignored: true, reason: "connection switched off" }` and not stored, so
  the provider does not keep retrying.
- Disconnecting retires the address (it then returns 404).
- Re-enabling a disconnected connection issues a new address.
- **New address** on the Overview tab rotates it at once.

Where the provider supports registering webhooks by API (Shopify), the
connection test registers its address automatically and removes old
StockFlow addresses.

## Item mapping

Their listing and our item are linked per connection and business unit.
Automatic matching only links on an exact, unambiguous key (the listing's SKU
equals our company SKU or item code) and the same unit of measure. Anything
unclear is left for a person on the **Item mapping** tab, because a wrong
match moves the wrong stock. Listings that disappear from the provider are
marked inactive, not deleted, so old links still explain themselves.

## Orders

Connectors translate their orders into one shape (see the top of
`core/orderSync.js`): open, shipped, cancelled or returned, with lines and,
for returns, running totals per SKU. The inventory side reuses
`channelOrderService`:

| Channel order | StockFlow |
|---|---|
| New, open | Channel order created, stock reserved (or recorded as short when stock is missing) |
| Shipped | Dispatched: reservation released, stock leaves the warehouse |
| Cancelled before shipping | Reservation released |
| Returned | Returned quantity back in stock; partial returns give `partially_returned` |

The same order arrives many times (every poll, every webhook, provider
retries). Each step runs only when the StockFlow order is in the state before
it, and each carries an event id made from the channel and order, so repeats
change nothing. Return event ids include the running total, so a second,
separate return is applied but a repeat of the first is not.

## Simulated mode

Every API connector works fully in Simulated mode, without any account. The
connector's client is replaced by a pretend shop (`core/simulator.js`), and
everything else is the real code: the sync engine, mapping, stock push, order
import, webhooks, retries and history.

- **Listings** are made from the connection's own items that have a company
  SKU, so auto-match has something to match, plus one listing that matches
  nothing (real shops always have one).
- **Stock pushes** are stored, so the simulator panel shows what the shop now
  says. An archived listing refuses updates, as a real one does.
- **Orders:** one open order to start with. The simulator panel on the
  Overview tab makes more happen: new order, ship, cancel, return, archive
  listing, restore listing.
- **Delivery:** for connectors with webhooks (Shopify) the event goes through
  the real public webhook receiver, signed with a per-connection secret
  derived from `ENCRYPTION_KEY` (header `x-simulator-signature`). For the
  others it is picked up by the next order fetch, as in real life.

API: `GET /api/integrations/{id}/simulator` and `POST /api/integrations/{id}/simulate { event }`.

## "Connect with Shopify / Amazon / Flipkart"

A multi-company service cannot ask every customer to create their own
marketplace app; Flipkart forbids sharing a seller's own app with a service
at all. So StockFlow has its **own** app with each marketplace, registered
once by the company running StockFlow (server settings in
`backend/.env.example`), and each customer approves it on the marketplace's
own site. Customers can still type in their own app's keys instead, which is
fine for a single-company, self-hosted install.

The flow (`core/oauth.js`):

1. An admin presses **Connect with ...** on the Credentials tab.
   `POST /api/integrations/{id}/oauth/start` makes a one-time **state**
   (`<connection id>.<random>`), stores only its SHA-256 hash on the
   connection, and returns a `/api/oauth/<provider>/begin` address. The same
   (logged-in) answer puts the state in an HttpOnly, SameSite=Lax cookie on
   `/api/oauth` (15 minutes, `Secure` when `APP_URL` is https).
2. `/begin` checks the cookie matches the state and redirects to the
   marketplace's consent page.
3. Amazon only: Amazon first calls our **log-in URI**
   (`/api/oauth/amazon/login`). We check that `amazon_callback_uri` is an
   https Amazon address, then send the browser back with `amazon_state`, our
   state (from the cookie) and our redirect URI.
4. The marketplace sends the browser to `/api/oauth/<provider>/callback`. The
   state must match the stored hash, be under 15 minutes old and unused, and
   match the cookie. Once all of that passes, the stored state is used up
   whatever happens next (even if the token swap fails), so a link works
   once. A failed cookie check does **not** use it up, and the cookie itself
   is cleared on every callback. Shopify's reply
   must also carry a valid `hmac` and be for the same shop.
5. The code is swapped for tokens straight away, the tokens are stored
   encrypted, a connection test is queued, and the browser lands on
   `/integrations/<id>?oauth=connected` (or `failed&reason=...`), where the
   screen shows the outcome.

The OAuth pages are public (no login) but only ever redirect, send
`Referrer-Policy: no-referrer` and `Cache-Control: no-store`, and never
redirect anywhere except our own site, the provider's fixed consent address,
or (Amazon) a checked Amazon address. Only admins (`integrations:manage`) can
start the flow.

**Why the cookie matters.** Without it, someone could press Connect in their
own StockFlow company and send the link to a seller. If the seller approved,
the seller's store would be attached to the sender's company. Because the
cookie only comes from the logged-in start call, such a link fails at
`/begin` or at the callback with "This approval was not started in this
browser", and the state stays usable for the admin's own browser. The test
is in `tests/integration/oauth.test.js`.

Addresses to register with each marketplace:

| Provider | What | Address |
|---|---|---|
| Shopify | Redirect URL | `<APP_URL>/api/oauth/shopify/callback` |
| Shopify | Compliance webhooks | `<APP_URL>/api/webhooks/shopify/compliance` |
| Amazon | Log-in URI | `<APP_URL>/api/oauth/amazon/login` |
| Amazon | Redirect URI | `<APP_URL>/api/oauth/amazon/callback` |
| Flipkart | Redirect URL | `<APP_URL>/api/oauth/flipkart/callback` |

`APP_URL` must be the public **https** address. Marketplaces refuse plain-http
redirect addresses for live apps.

## Permissions

| Permission | Who (default roles) | Can |
|---|---|---|
| `integrations:read` | admin, manager | See connections, history, mapping, jobs, events |
| `integrations:operate` | admin, manager | Sync now, retry events, use the simulator |
| `integrations:manage` | admin | Create, change, disconnect; credentials; mapping; "Connect with ..." |

Viewers and operators do not see integrations. Connections are tenant-scoped like everything else. A connection only sees
and changes stock in the business units it is assigned to, and only users
with access to those units can act on it.

## Sync history

Every task run, credential change, OAuth step, privacy request and simulator
event writes one line of history (`models/IntegrationLog.js`, kept 90 days)
with its outcome and counts. It is shown on the **Sync history** tab.
Business actions also go to the audit log (`integration.*` actions).

## Adding a connector

1. Create `backend/src/integrations/<provider>/index.js` with a definition
   that follows the shape at the top of `core/registry.js`, and a `client.js`
   that implements the client contract (`testConnection`, `fetchItems`,
   `pushStock`, `fetchOrders`, and `verifyWebhook` / `parseWebhook` when the
   provider has webhooks).
2. Register it in `backend/src/integrations/index.js`.
3. Give it a `simulator` block so Simulated mode works on day one.
4. Write unit tests for the client against recorded answers (see
   `tests/unit/channelConnectors.test.js`, which fakes `ctx.http`) and an
   integration test through the engine.
5. Add a page under `docs/integrations/` and its rows in
   [credentials-checklist.md](credentials-checklist.md).

## API

All under `/api`, documented in the OpenAPI file (`/api/docs`).

| Method and path | What |
|---|---|
| `GET /integrations` | Control Centre: every connection with state, mode, gaps and 24-hour problem counts |
| `GET /integrations/providers` | Connectors, their modes, fields, live requirements and `oauth { label, availableIn }` |
| `POST /integrations` | Create a connection |
| `GET / PATCH / DELETE /integrations/{id}` | One connection; change; disconnect |
| `PUT /integrations/{id}/credentials` | Save credentials (write-only; an empty string deletes one) |
| `POST /integrations/{id}/oauth/start` | Start "Connect with ..." |
| `POST /integrations/{id}/webhook-key` | New webhook address |
| `POST /integrations/{id}/run` | Run a task now (`test`, `items`, `stock_push`, `orders`) |
| `GET /integrations/{id}/history`, `/jobs`, `/webhooks` | History, background runs, received events |
| `POST /integrations/{id}/webhooks/{inboxId}/retry` | Process a failed event again |
| `GET / PUT /integrations/{id}/items`, `POST .../items/auto-match`, `GET .../external-items` | Item mapping |
| `GET /integrations/{id}/simulator`, `POST .../simulate` | Simulated mode |
| `POST /webhooks/{provider}/{key}` | Public webhook receiver |
| `POST /webhooks/shopify/compliance` | Shopify privacy webhooks |
| `GET /oauth/{provider}/begin`, `/login`, `/callback` | Browser steps of "Connect with ..." |

Example: create a connection and run its first item sync.

```bash
curl -X POST https://app.example.in/api/integrations \
  -H "Authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"provider":"shopify","name":"Main store","units":["<unit id>"]}'
# -> 201 { "data": { "_id": "...", "mode": "simulated", "status": "pending_configuration", ... } }

curl -X POST https://app.example.in/api/integrations/<id>/run \
  -H "Authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"task":"items"}'
# -> 200 { "data": { "message": "6 items read from Shopify; 5 matched automatically", ... } }
```

## Testing it

- `tests/integration/integration-engine.test.js`: the engine end to end
  (credentials, tasks, locks, retries, webhooks, the address rule).
- `tests/integration/integration-simulator.test.js`: Simulated mode.
- `tests/integration/channel-connectors.test.js` and `order-sync.test.js`:
  the three marketplaces through the engine, and order rules.
- `tests/integration/oauth.test.js`: "Connect with ..." for all three
  providers, with the marketplaces' servers replaced by a stubbed `fetch`.
- `tests/integration/shopify-compliance.test.js`: Shopify privacy webhooks.
- `tests/unit/channelConnectors.test.js`: every request each live client
  sends and how each answer is read, against recorded provider answers.
