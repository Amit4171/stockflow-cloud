# Stage 7 report - Shopify, Amazon and Flipkart

Date: 13 Nov 2026. Status: **complete, Pending External Configuration** for
all three. Each one is built, tested in Simulated mode, and tested against
recorded answers in the platform's documented format. No real store or
seller account has been connected.

Engine and screens: [stage-6-report.md](stage-6-report.md). Per-platform
detail: `docs/integrations/{shopify,amazon,flipkart}.md`.

## What was built

| Part | Where |
|---|---|
| Shopify: GraphQL Admin API 2026-10, `inventorySetQuantities` (compare-and-set, idempotency key), orders, signed webhooks registered automatically | `integrations/shopify/{index,client}.js` |
| Shopify: Connect with Shopify (authorization code grant, hmac, shop and scope checks) | `integrations/shopify/oauth.js` |
| Shopify: mandatory privacy webhooks (`customers/data_request`, `customers/redact`, `shop/redact`) | `integrations/shopify/compliance.js`, `routes/webhooks.js` |
| Amazon: Login with Amazon tokens, Listings Items 2021-08-01, Orders v2026-01-01, FBA left alone | `integrations/amazon/{index,client}.js` |
| Amazon: Connect with Amazon (website authorisation workflow with the log-in URI step, Draft-app support) | `integrations/amazon/oauth.js` |
| Flipkart: tokens, listings v3 by SKU, inventory per location, shipments filter, returns v2, FBF left alone | `integrations/flipkart/{index,client}.js` |
| Flipkart: Connect with Flipkart (third-party application, 180-day refresh token) | `integrations/flipkart/oauth.js` |
| Shared OAuth: state, cookie, callback, account change | `integrations/core/oauth.js`, `routes/oauth.js`, `controllers/oauthController.js`, `integrationService.js` |
| Screens: Connect card, own-app card, reconnect warning, toast | `IntegrationDetailPage.jsx`, `ConnectionStatus.jsx`, `hooks/useOAuthOutcome.js`, `components/Toaster.jsx` |
| Config | `backend/.env.example`, `config/env.js`, `render.yaml` (keys with `sync: false`) |
| Docs | `docs/integrations/{shopify,amazon,flipkart}.md`, `credentials-checklist.md` C-E, API and database docs |

### Security decisions

- **OAuth state:**
  - `<connection id>.<24 random bytes>`;
  - only its SHA-256 is stored;
  - single use, 15 minutes;
  - tied to the admin's browser: the logged-in start call sets an HttpOnly,
    SameSite=Lax cookie on `/api/oauth`, and `/begin` and the callback
    refuse a state without it. A consent link sent to someone else cannot
    attach their store to the sender's company.
- OAuth responses send `Referrer-Policy: no-referrer`, so codes never leak.
- If the connected account changes, the old shop's items, links and inbox are
  forgotten before the new credentials are saved.
- Server variable names for StockFlow's own apps are never shown to tenant
  admins. They go to the server log and the docs.
- Flipkart self-access apps are documented as single-company only, as
  Flipkart's terms require.
- Shopify's privacy webhooks are verified with the app secret (base64
  HMAC-SHA256) and answered within Shopify's rules.

## Migrations

None (see the Stage 6 report).

## Tests and checks

| Check | Result |
|---|---|
| Full Jest | 39 suites, 421 tests passed after the final fixes (one earlier coverage-only failure in an older test, see the Stage 6 report) |
| `tests/unit/channelConnectors.test.js` | 25 tests: every client against recorded answers (paging, status mapping, FBA/FBF, returns, partial failures, rate limits, auth errors, webhook signatures) |
| `tests/integration/channel-connectors.test.js` | 3 tests: each connector end to end through the engine with recorded answers |
| `tests/integration/oauth.test.js` | 8 tests: start (permissions, mode, missing app), consent and callback for each provider, a reply for another shop, provider refusal, expired and reused state, a link opened in another browser (shown to fail when the check is switched off), a different seller account clearing the old items and links |
| `tests/unit/oauthHelpers.test.js` | 5 tests |
| `tests/integration/shopify-compliance.test.js` | 5 tests: bad signature, unknown shop, customers/redact, shop/redact, data request |

### Checked in a running app (production build, demo app keys)

- Shopify shows "Connect with Shopify". Pressing it reaches Shopify's real
  consent address; Shopify's bot check then stops the headless browser.
- Amazon (no app on that server) explains Connect is not set up and shows no
  button.
- Flipkart, with an expiry within 21 days, shows one "approval runs out"
  warning and "Connect again".
- The manager sees no Connect button (admins only).
- A failed connect (`?oauth=failed&reason=...`) shows one toast, cleans the
  address and opens the Credentials tab.
- **Browser check (after the cookie fix):**
  - Connect with Shopify and Connect with Flipkart reached the real Shopify
    log-in and the real Flipkart sandbox consent page, so the cookie from the
    start call was kept and accepted;
  - the same `/begin` link and the same callback opened in a fresh browser
    were refused with "This approval was not started in this browser";
  - the callback in the admin's browser passed the check and StockFlow called
    Flipkart's real sandbox token endpoint. That endpoint answered 503 at the
    time, and the toast now shows the outage as plain text.
- The "Still needed" fix and the compliance webhook route are covered by the
  tests above but were not re-checked on screen.

## What still needs real accounts

See each platform page's "What still needs a real account".

- **Shopify:** a Partner account, the app, and protected customer data
  access.
- **Amazon:** Solution Provider Portal approval for the Product Listing,
  Inventory and Order Tracking roles. The Listings PATCH path and the
  sandbox host are still unconfirmed.
- **Flipkart:** API partner registration and a sandbox run. The return
  `source` values and statuses are not documented by Flipkart and must be
  confirmed.

## Limitations

- Amazon: returns are not imported. Amazon has no simple returns API for
  merchant-fulfilled orders (it is a report), so returned stock is booked
  with a normal stock correction.
- Amazon and Flipkart orders are polled every 15 minutes. Shopify's arrive by
  webhook, with a poll as backup.
- One location (Shopify, Flipkart) or marketplace (Amazon) per connection.
- Public Shopify apps must bill through Shopify (decision D6, not built).
