# Changelog

What changed, stage by stage, in plain words. Newest first.

## Preview fix - sign-in inside an embedded preview (27 Nov 2026)

Status: done. Normal installs need no change; the default is unchanged.

### Fixed

- **Signing in did nothing when the app was shown inside another site's
  frame (a hosted preview panel).** Sign-in succeeded, but the browser
  refused the `SameSite=Strict` session cookie inside a cross-site frame, so
  every following request was "not signed in" and the login screen came
  back.

### Under the hood

- New optional setting **`SESSION_COOKIE_SAMESITE`**: `strict` (default),
  `lax` or `none`. `none` makes the cookie `SameSite=None; Secure;
  Partitioned`, so it works only inside the one site that embeds the app.
  The server refuses to start with `none` unless `APP_URL` is https, and
  refuses unknown values.
- Use it only together with `FRAME_ANCESTORS` for a preview. The CSRF header
  rule (`X-Requested-With: StockFlow`) applies in every mode.
- `tests/unit/sessionCookie.test.js`: 7 new tests (attributes per mode,
  sign-out, CSRF, start-up validation).
- **Sign-in no longer depends on the cookie alone.** If a browser throws the
  cookie away (seen in a real preview panel even with `none`), the web app
  sends the login token as `X-Access-Token`. It keeps the token in
  memory only, never in localStorage or sessionStorage.
  - The token comes from the login, sign-up and password-change answers, and
    is cleared on sign-out and on any 401.
  - Downloads send it too.
  - Where the cookie works, nothing changes.
  - In a cookie-less frame, a full page reload asks for sign-in again.
- `tests/end-to-end/embedded-frame.py`: 11 checks with the cookie completely
  blocked (sign-in, screens, save, download, sign-out).
- `smoke.py` takes `EXPECT_SAMESITE` for servers on `none`.
- **Checked:**
  - In Chromium inside a cross-site frame, the old setting reproduces the
    bug (stays on Login, `/api/auth/me` 401).
  - With `none`, sign-in opens the Dashboard and Inventory.
  - Cookie fully blocked + token fallback: `embedded-frame.py` 11/11.
  - Normal top-level browser: `smoke.py` 18/18.

## Folder restructure (16 Nov 2026)

Status: done. Nothing to configure; screens and the API are unchanged.

### Under the hood

- **Frontend pages grouped like the sidebar.** The 27 screens moved from
  one flat `pages/` folder into `pages/auth`, `dashboard`, `inventory`,
  `operations`, `reports`, `integrations`, `master-data`, `account`,
  `platform` and `errors`.
- **Shared components** moved into `components/common/`, next to the
  existing `ui/`, `billing/`, `integrations/` and `platform/`.
- `features/jobwork` was renamed to `features/job-work`, so every
  multi-word folder is kebab-case.
- Every relative import was recomputed by a script from the real file
  paths.
- **Removed** the empty backend folders `services/mail` and
  `services/payments`, the unused `repositories/` placeholder, and the
  `tests/performance` placeholder.
- **`tests/end-to-end/smoke.py`**, a browser smoke test with 18 checks
  (cookie session, CSRF, screens, download, sign-out, operator redirects,
  owner console). It replaces the empty placeholder.
- The backend and frontend READMEs now list every folder and the naming
  rules.
- **Checked after the move:**
  - the build passes and lint is clean;
  - all 27 screens open in a browser with no page errors;
  - the smoke test passes 18/18;
  - the Jest suite passes.

## Stage 11 - Production readiness and clean-up (14 Nov 2026)

Status: built and tested. No migration. **Everyone signs in once after this
update** (old saved sessions are dropped). For more than one API server, see
"Background worker" in `docs/deployment/README.md`.

### New for users

- **Faster first load.** Each screen is now loaded when it is first opened.
  The first visit downloads about 404 kB of script (132 kB compressed)
  instead of one 720 kB file; charts, Billing and the Platform page come
  later, only for the people who open them.
- **Safer sign-in.** The browser keeps the login in a protected cookie that
  page scripts can't read, so a script slipped into a page can't steal it.
  **Sign out** now ends the session on the server too.
- Paying for a quote twice (double click, second tab) now says "Continuing
  your earlier payment - you will only be charged once". A quote that turns
  out to be already paid or expired disappears from the list, so its **Pay**
  button goes away.
- Stock import explains that rows counted earlier than the last stock
  movement are handled differently ("Counted on").

### Under the hood

- **Cookie sessions with a CSRF check.** Login, sign-up and password change
  set `sf_session` (HttpOnly, SameSite=Strict, Path=/api, Secure on https).
  Cookie-only writes must send `X-Requested-With: StockFlow`, otherwise the
  server answers `403 CSRF_CHECK_FAILED`. There is a new `POST /api/auth/logout`. API clients keep
  using `Authorization: Bearer` (or `X-Access-Token`) as before.
- **Separate worker (optional).** `npm run worker` runs the job queue,
  schedules and reminders without the API. Set `JOB_WORKER=false` and
  `AUTO_REMINDERS=false` on the API servers when you use it. A commented
  example is at the end of `render.yaml`. On shutdown the API and the worker
  both wait up to 30 s for the running job to finish.
- One failing connection, unit or tenant no longer stops the others being
  scheduled (channel syncs, WhatsApp automations, nightly stock checks).
- Partner codes: if 1000 tries in a row are already taken, the server says so
  (`CODE_TAKEN`) instead of looping without end.
- Removed the empty `shared/schemas`, `shared/types` and `shared/constants`
  folders.
- Lint is clean (it had 7 old warnings). 11 new tests: cookie sessions and
  CSRF (3), stock events (3), import template, rows and history (3), a
  scheduler fault (1), partner codes (1).
- Docs corrected against the code: WhatsApp, the integration engine,
  Flipkart, Tally, the API guide, the testing guide and the Stage 4 report.

### Fixed

- Every test now passes with coverage turned on (528/528). The one-off
  `business-scenario` failure from Stage 6 did not come back.

## Stage 10 - Owner Control Centre: price book, quotes, contracts (14 Nov 2026)

Status: built and tested. Nothing external to configure. Migration 0005 runs
by itself at start-up (it backs up first).

### New for users

- **Add-on modules.** On **Plan & billing**, keep your plan and add only the
  modules you need (for example Starter + Manufacturing), instead of moving to
  a bigger plan. A module your plan already has can't be picked, and the
  server refuses it too (`ALREADY_INCLUDED`), so nothing is charged twice.
- **Ask for a quote.** For more modules, units, users, warehouses,
  integrations or WhatsApp messages, or a yearly deal. The offer appears on
  the Billing page with the package, the list price, the agreed price and how
  long it is valid. **Accept**, then **Pay** online (the agreed price, minus
  credit for unused paid days, plus GST), or decline. Requests not yet priced
  can be withdrawn. Up to three open requests at a time.
- **Your agreement** box on Billing when StockFlow has agreed a contract
  with you: the agreed price per month or year, the end date, and the
  limits and modules it gives. Renewing the same package charges the agreed
  price.
- **Plan history** on Billing: every change to your plan, modules and
  limits, made by your team or by StockFlow, with who made it and a
  before/after.
- **Warehouse and integration limits** per plan: Free 2 warehouses and 1
  integration; Starter 6 and 3; Growth 20 and 10; Business 50 and 25;
  Enterprise 3 warehouses per unit and 5 integrations. Job worker
  warehouses never count. Billing shows usage against both. Existing
  companies keep everything they already have; the limit only stops adding
  more.
- When StockFlow announces a price change, the price list says from when,
  and that a plan you already pay for keeps its price until its renewal.

### For the StockFlow team (Platform page)

- **Quotes** tab: requests and quotes across companies. **Write quote** opens
  an editor that starts from what the customer asked for. You pick the
  package, add-ons, extra units and higher limits; it shows the list price
  live, and you set the agreed price, how long the quote is valid and how
  long the deal runs. Then revise, cancel or turn down. **Activate** records
  a bank transfer, UPI, cheque or cash payment, or activates without a
  payment when it is billed outside StockFlow (a reason is required).
- **Price book** tab: versions of the price list. **New draft** copies the
  prices in force. Edit plan prices, units, users, invoices, warehouses,
  integrations and modules, module prices, the extra unit price, how many
  months a yearly plan charges, and Enterprise limits. The draft lists what
  it changes. **Publish** now or from a later date; the publish dialog says
  who is affected (trials and new sign-ups at once; paying companies at
  renewal; contract prices stay). Published versions never change.
- **Company details** (click a company): usage against every limit, the
  contract, quotes, payments and history. **Set up contract** sets an
  agreed price, extra modules, limits (or unlimited) and start and end
  dates. Setting a limit below what the company already uses needs a
  second confirmation. **End now** returns the company to its plan.
  Contracts also end by themselves on their end date. **New quote** writes a
  quote without a request.
- **Integration health** tab: connections per provider and state, failures
  in the last 24 hours, failed webhooks and the background job queue across
  companies, with the ones needing attention first. It shows no error
  messages, orders or items (those are the customer's data).
- The Companies list shows add-ons, a contract badge and open quotes. MRR
  uses the contract price when there is one.
- Price book, quote and contract actions are in **Owner activity**.

### Under the hood

- Prices live in a `priceBooks` collection with numbered versions. Migration
  0005 saves the built-in list (`config/pricing.js`, now "version 0") as
  version 1. Every paid subscription records the version it was bought
  under (`subscription.priceVersion`) and keeps those prices and limits
  until renewal. Servers reload the price book at start-up and check for a
  newer one at most once a minute.
- New collections: `quotes` (numbered `Q/2026-27/00001`, with an event log)
  and `entitlementChanges` (before/after snapshots).
- `tenant.contract` (number, quote, agreed price per period, extra modules,
  limits where -1 means unlimited, start, end, notes). While it runs, its
  limits and modules replace the plan's.
- 26 new API operations (21 paths); the OpenAPI document has 190 paths.

### Fixed

- **Double charges.** Pressing Pay twice, or paying in two tabs, now
  reuses the same unpaid order instead of creating a second one. If two
  payments for a quote are still captured, the second adds one more period
  instead of restarting the first one's period. A quote already paid can't
  be paid again (`ALREADY_ACTIVE`). If the owner revises a quote while an
  older order is open, paying that order still applies the quote, and the
  history notes the amount to check.
- **Tally connection limit.** A Tally connection over the plan's limit now
  says so (402) instead of reporting a unit clash first.
- **Blank owner page.** A StockFlow team login not listed in
  `PLATFORM_ADMINS` used to get a blank page (a redirect loop). It now gets
  a message saying what to set.
- Reminder emails and the "next payment" amount use the current price
  book or the contract price, not the built-in list.

## Stage 9 - Job work, and brands inside a company (14 Nov 2026)

Status: built and tested. Nothing external to configure.

### New for users

- **Job work** (new menu item; paid module, ₹399/month). Send your material
  to an outside processor (plating, coating, machining) and track it until
  the finished goods come back:
  - tick **Job worker** on a supplier, then create a job work order: the
    item you will get back, the process, the quantity, the rate per piece
    and the materials (typed in, or taken from a BOM);
  - **Send material** prints a GST **delivery challan** (`DC-U2-00001`) with
    values, GSTINs, vehicle number and the section 143 / Rule 45 wording;
  - **Receive goods** books good and rejected pieces, the material used
    (worked out from the plan if you don't enter it) and any scrap. The
    finished item's cost includes the material, the scrap and the job
    worker's charge;
  - **Material back** for what the worker did not use. **Close order** (managers
    and admins) refuses while material is still out, unless it is written
    off with a reason;
  - a **Job workers** tab shows, per worker, open and late orders, the value
    of your material they hold and the date by which GST needs it back
    (365 days from sending; late ones turn red).
- Each job worker's stock shows on **Inventory** in an **At job worker**
  column. It counts in stock quantity and value, but not in available stock,
  low stock or what is offered on sales channels.
- **Brands** (under Master data; only admins add or edit them). A company
  can group its units into brands, each with its own legal name and GSTIN.
  Then:
  - the **Brands** page compares brands side by side: stock value, 30-day
    sales, low stock, open sales orders, purchase orders and job work per
    unit;
  - a **brand filter** on the Dashboard, Reports and Company SKUs;
  - **brand access** on users: someone given brand AQUA only sees AQUA's
    units;
  - transfers between brands with different GSTINs are flagged as a taxable
    supply.
  Companies without brands see no brand fields or filters, so nothing
  changes for them. Their Brands page shows company totals and a
  **New brand** button for admins.
- A supplier cannot stop being a job worker while one of its orders is still
  open.

### Under the hood

- New collections `brands` and `jobWorkOrders`. Optional `brand` on units
  and company SKUs and `brands` on users; `jobWorker` on suppliers. Each job
  worker gets its own warehouse per unit (`kind: job_worker`), which only
  accepts the five new `JOB_WORK_*` movement types. Tally posts issue and
  return as godown transfers and the rest as production.
- **Migration 0004-brands-and-job-work** (backup first): sets
  `jobWorker: false` on existing suppliers and builds the new indexes. It
  changes no stock, document or user.
- New permissions `brands:manage` (admin), `jobwork:write` (admin, manager,
  operator) and `jobwork:close` (admin, manager). Suppliers can now be used
  with either the Purchasing or the Job Work module (`requireAnyModule`).
- 15 new API routes (5 brands, 10 job work). A new test checks that the API
  document lists every route the server has, and nothing else. It found 15
  older routes missing (`GET /health`, the `GET/PATCH /:id` routes of
  suppliers, customers, BOMs, production, transfers and sales, platform
  tenant edits, `POST /billing/mock/pay` and others), and they are now
  documented. OpenAPI now lists 169 paths (was 144).
- The demo data has brands AQUA (unit U2) and LUXE (unit U1, Luxe Bath LLP),
  job worker Sai Chrome Platers and a half-received job work order
  `JW-U2-00001`.
- Tests: 23 new (brands 8, job work 10, migration 1, API document 3, Tally
  ledger 1). Full run: 45 suites, 496 tests, all passing.

### Fixed

- **A queued WhatsApp message could be left with no job to send it.** The
  message was saved first and its send job added afterwards. A crash in
  between left it "queued" for ever, and a full test run caught it in the
  gap (495/496). The message and its job are now written in one
  transaction. Three other places had the same gap and got the same fix:
  WhatsApp **Retry**, incoming webhooks (and webhook retry), and confirming
  a large stock import.
- The Brands page unit table had its column headers squeezed onto several
  lines. They are now short, with the full name on hover.

## Stage 8 - WhatsApp Business automation (13 Nov 2026)

Status: built, and tested in Simulated mode and against recorded WhatsApp
Cloud API answers. **Pending External Configuration**: no real Meta app or
number has been connected yet. What a live connection needs is in
`docs/integrations/whatsapp.md` and `credentials-checklist.md` F.

### New for users

- **WhatsApp Business connection** under Integrations. It sends approved
  WhatsApp templates from the company's own number:
  - a **dispatch notice** to the customer the moment a sales order is
    dispatched;
  - **payment reminders** for unpaid invoices on chosen days around the due
    date (default 3 days before, on the day and a week late);
  - a **daily stock alert** to up to five team numbers listing items at or
    below their reorder level.
  Each is off until an admin switches it on, and reminders and alerts go out
  at a chosen hour between 7 and 21, India time.
- **Messages** tab: every message with its status (queued, sent, delivered,
  read, failed or skipped, with the reason), this month's usage, filters,
  search, **Send a message** and **Retry**. **Templates** tab: what Meta has
  approved. **Run now** on Overview.
- **Consent on customers and suppliers**: a WhatsApp number, an opt-in tick
  box and how they agreed. Nothing is sent without it. Changing the number
  clears the opt-in, and a **STOP** reply removes it at once (audit-logged).
- In Simulated mode, buttons fake delivery, read, failure and STOP replies,
  through the real webhook receiver.
- WhatsApp is a paid module (₹499/month) with a monthly fair-use allowance
  (Business 3,000 messages, other plans with the module 1,000). Meta bills
  its own message charges to the company.

### Under the hood

- `integrations/whatsapp/`: connector definition, Graph API v26.0 client
  with error mapping, simulator, messages (queue, consent, allowance, send,
  webhook), automations (hourly job plus the new `sales.dispatched` event),
  contacts (number rules), service.
- New collections `whatsappMessages` (unique dedupe key per company, deleted
  after a year) and `whatsappTemplates`; optional `whatsapp` subdocument on
  customers and suppliers. No migration needed.
- Webhook verify handshake (token derived from `ENCRYPTION_KEY`) and
  `X-Hub-Signature-256` check with the app secret.
- `requireModule()` route guard and `assertModule()` in the entitlement
  service, so paid modules are enforced on the server.
- Engine: connectors can now declare which settings are switched off when a
  connection goes Live (`offWhenLive`) and derive hidden settings on save
  (`prepareSettings`). WhatsApp uses them so going Live never starts
  messaging customers, and the hourly catch-up never sends notices for
  orders dispatched before notices were switched on.
- 7 new API routes (OpenAPI now lists 144 paths).
- Tests: 52 new (37 unit, 15 integration). Full run: 41 suites, 473 tests,
  all passing. Frontend 3/3, Tally Bridge 10/10, frontend build OK.

### Fixed

- The "Pending external configuration" banner said "nothing reaches a real
  shop" for every connector; it now names the provider's account.
- Tests: a random test file sometimes timed out on small machines (a
  different one each run). The cause was the test helper creating a new
  database for every test file: MongoDB kept a handle to each of its ~420
  dropped collections and indexes, so mongod grew by about 15 MB per file
  (871 MB after 41 files) until a 2 GB machine ran out of memory. Test files
  now share one database per Jest worker, emptied and re-indexed from the
  models at the start of each file. mongod stays under 300 MB.

## Stage 7 - Shopify, Amazon and Flipkart (13 Nov 2026)

Status: built, and tested in Simulated mode and against recorded answers in
each platform's documented format. **Pending External Configuration** for all
three: no real store or seller account has been connected yet. What each one
needs is in `docs/integrations/{shopify,amazon,flipkart}.md` and
`credentials-checklist.md`.

### New for users

- **Shopify, Amazon and Flipkart connections** under Menu > Integrations.
  Each one pushes the sellable stock of mapped items to the channel (only
  figures that changed, a few seconds after a change and on a schedule), and
  imports orders: a new order reserves stock, shipping dispatches it,
  cancelling releases it, and a return that has arrived brings it back.
- **"Connect with Shopify / Amazon / Flipkart"**: the seller approves
  StockFlow on the platform's own site and comes straight back, with no keys
  to copy. This works once StockFlow's own app keys are set on the server.
  Until then, the screen offers the seller's own app keys and explains why.
- Flipkart approvals last 180 days. From 21 days before the end, the screen
  warns and offers "Connect again".
- Listings stocked by Amazon (FBA) or Flipkart (FBF) are recognised and left
  alone, because that stock is not in the seller's warehouse.
- Connect results show as a toast (screen readers announce it) once, and the
  address is cleaned up afterwards.

### Under the hood

- `integrations/{shopify,amazon,flipkart}/`: a connector definition, a live
  client and an OAuth module each.
  - Shopify: GraphQL Admin API 2026-10, `inventorySetQuantities` with
    compare-and-set, signed order webhooks registered automatically.
  - Amazon: Listings Items 2021-08-01 and Orders v2026-01-01, with tokens
    from Login with Amazon.
  - Flipkart: listings v3, the shipments filter and returns v2.
- `core/oauth.js` and `/api/oauth/*`:
  - the state is single use, expires in 15 minutes, and only its hash is
    stored;
  - it is tied to the admin's browser by a cookie set on the logged-in
    start call;
  - responses send `Referrer-Policy: no-referrer`;
  - when the connected account changes, the old shop's data is forgotten.
- **Shopify's mandatory privacy webhooks** at `/api/webhooks/shopify/compliance`:
  - customer data is removed on `customers/redact`;
  - everything for the shop is removed on `shop/redact`;
  - data requests are logged for the operator to answer.
- New server settings (all optional; see `backend/.env.example`):
  - `SHOPIFY_API_KEY`, `SHOPIFY_API_SECRET`, `SHOPIFY_SCOPES`;
  - `AMAZON_LWA_CLIENT_ID`, `AMAZON_LWA_CLIENT_SECRET`, `AMAZON_SP_APP_ID`,
    `AMAZON_SP_APP_DRAFT`;
  - `FLIPKART_APP_ID`, `FLIPKART_APP_SECRET`, `FLIPKART_SANDBOX_APP_ID`,
    `FLIPKART_SANDBOX_APP_SECRET`.
  - The variable names are never shown to tenant admins.
- 138 API paths in `/api/docs`.

### Fixed while testing

- A Flipkart "fulfilled by Flipkart" check matched `NON_FBF` too. It now
  compares exactly.
- "Still needed" offered "Connect with Amazon" on a server without Amazon's
  app. It now names only what can actually be done there.
- The connection screen showed the reconnect warning twice.
- The account name field was asked for even when connecting fills it in.
- Found during the final review: the browser cookie was set on the public
  `/begin` page and never checked at the callback. A consent link sent to
  someone else could have attached their store to the sender's company. The
  cookie now comes from the logged-in start call and is required at both
  steps.

## Stage 6 - Integration engine and Integration Control Centre (13 Nov 2026)

### New for users

- **Menu > Integrations**: every connection, its status, health and
  "Pending External Configuration" badge. Admins manage; managers see and
  operate; viewers and operators do not see integrations.
- **One screen per connection** with these tabs:
  - **Overview**: status, what is still needed, the last run of each task,
    and Sync now;
  - **Item mapping**: automatic matching by code, SKU or name, plus manual
    links;
  - **Events**: webhooks received;
  - **Background runs**: queued and failed jobs, with retry;
  - **Credentials**: stored encrypted, never shown back;
  - **Settings**: per-task switches and schedules;
  - **Sync history**.
- **Simulated mode**: every new connection starts against a pretend shop.
  You can create orders, ship, cancel, return and archive listings, and watch
  the whole sync work before any real account exists.
- Sandbox and Live modes, pausing, removal, and webhook address rotation.

### Under the hood

- `integrations/core/`:
  - registry, connections, the sync engine (one run per task at a time, with
    a 10-minute lock), the scheduler, webhooks, item matching, order sync,
    the simulator, a token cache and an HTTP helper;
  - provider errors carry a code (auth, rate limit, unreachable, rejected),
    so retries only happen when they can help.
- The queue retries after 30 s, doubling up to 1 hour, and honours the
  provider's "retry after". A sync task gets up to 6 attempts and a webhook
  up to 8.
- **Webhooks:**
  - stored first in `webhookInbox` (30-day TTL), then processed;
  - a repeat delivery is a no-op;
  - each connection has its own unguessable address;
  - the webhook route is mounted before the general rate limiter and gets its
    own limit.
- **Order sync:**
  - one channel order per platform order, so replays are idempotent;
  - returns are tracked as running totals, so a repeated or partial return is
    never counted twice.
- Tally now runs on the same engine (`integrations/tally/index.js`), with no
  change in behaviour.
- New collections `webhookInbox` and `simulatedChannels`, plus optional
  fields on `integrationConnections` and `externalItemLinks`. No migration is
  needed.

### Fixed while testing

- Stock files no longer announce a stock change twice. The single
  `stock.changed` signal now comes from the inventory write itself.
- Two callers queueing the same job at the same instant no longer fail with
  a duplicate-key error. The second retries and gets the first one's job
  (outside a transaction).
- When a provider was down, its gateway's HTML error page showed up in the
  message. Only its text is shown now (found by pressing Connect with
  Flipkart against the real sandbox, which answered 503).

## Stage 5 - TallyPrime Bridge (13 Nov 2026)

Status: built and tested against a TallyPrime simulator. **Pending External
Configuration** - no real TallyPrime has been connected yet (see
`docs/integrations/tally.md`, "What still needs a real TallyPrime").

### New for users

- **Menu > Integrations > Tally** (admins manage; managers see and operate).
  Connect a Tally company in four steps: name it, pick the units, copy a
  one-time pairing code, run one command on the Tally PC.
- Every real stock movement reaches Tally as an inventory voucher: goods
  received (Receipt Note), dispatches and marketplace orders (Delivery Note),
  customer returns (Rejections In), corrections, stock files, production and
  transfers (Stock Journal). Reservations and holds are never posted, so a
  sale is never deducted twice. History from before connecting is not
  back-posted unless you ask for it.
- **Postings** tab: every voucher with its status (waiting, item not mapped,
  will retry, needs attention, posted, skipped), the exact XML sent, retry and
  skip-with-reason.
- **Item mapping**: items are matched to Tally stock items automatically by
  code, SKU or unique name; the rest are mapped by hand. A mapping between
  different units (pcs vs Kg) has to be confirmed and stays flagged.
- **Stock vs Tally**: Tally's closing stock next to StockFlow's, and "Make
  StockFlow match Tally", which prepares a normal stock count to review (never
  posted back to Tally).
- **Settings**: warehouse-to-godown map, voucher type names, pause posting,
  post-from date. **Sync history** shows everything the bridge did.
- The demo company comes with a "Head office Tally" connection that has
  already read the simulator's items and stock.

### Under the hood

- `tally-bridge/`: dependency-free Node.js bridge for the Tally PC (pair,
  run, once, status, test-tally), DPAPI token storage on Windows, Task
  Scheduler install scripts, a TallyPrime simulator (`scripts/fake-tally.js`)
  and a packager (`scripts/package.js`). It only makes outgoing HTTPS calls.
- `shared/utilities/tallyXml.js`: one implementation of Tally's XML for both
  the cloud and the bridge. Every voucher has a fixed REMOTEID so a re-send
  alters instead of duplicating; any LINEERROR counts as a failure.
- New collections `integrationConnections`, `integrationLogs` (90-day TTL),
  `externalItems`, `externalItemLinks`, `tallyPostings`. The first four are
  generic and will be reused by Stages 6-8. No migration needed - nothing
  existing changes.
- The outbox (`integrations/tally/postingService.js`) reads the ledger, groups
  lines per document, and leases vouchers to the bridge with retries (30 s
  doubling to 1 hour, parked after 8 tries). A unique index guarantees each
  ledger line is in at most one voucher.
- Bridge API `/api/tally-bridge/*` with its own token (only a SHA-256 hash is
  stored); screen API `/api/integrations/tally/*`; new permissions
  `integrations:read`, `integrations:operate`, `integrations:manage`. 25 new
  API paths in `/api/docs`.
- Warehouse-to-warehouse moves now carry a reference id so both ledger lines
  form one Stock Journal.
- Docker image now includes `shared/`.

### Fixed while testing

- Movements recorded in the same second as connecting were back-posted
  (ObjectIds only carry whole seconds). The start is now pinned with an id
  made at the moment of connecting.
- An item counted in pieces could be mapped to a Tally item kept in Kg, and
  quantities would have gone across one-for-one. Now refused unless
  confirmed, never automatic, and left out of stock counts from Tally.
- Generic labels such as "ADJUSTMENT" were used as Tally voucher numbers;
  only real document numbers are used now, and the movement's note goes into
  the narration.
- The bridge request handler stored the connection on `req.connection`,
  which in Node is an alias for the socket. Renamed to `req.integration`.
- Messages pointed users to "Settings > Tally"; the screen is under
  Integrations > Tally.

## Stage 4 - Stock import from CSV / Excel, and channel shares (13 Nov 2026)

### New for users

- **Menu > Stock import** (admins and managers): upload a CSV or Excel file,
  check the columns StockFlow guessed, check every line, then apply. Works with
  Tally's *Stock Summary* export as it is (title line, "Name of Item",
  "Closing Quantity", "Godown").
- Two kinds of file: a **stock count** ("make our stock match this, as of the
  day we counted") or **quantities received** ("add these").
- **Old counts never wipe out newer sales.** A count only applies the
  difference from what the books said on the count date. A count older than
  one already applied waits for a person.
- Every line is checked first: missing or unknown SKU, repeated lines,
  negative or broken numbers, unknown warehouse, going below reserved or held
  stock. Problem lines are skipped and can be downloaded as a CSV with the
  reason. The same file twice needs an explicit "import again".
- Big files (over 300 lines) are applied in the background; the page updates
  by itself. Full history of every file.
- **Channel shares** on Stock control > Channel stock: show each sales channel
  everything, a percentage, at most N, or nothing - per SKU. Orders still take
  stock from the one central balance, so shares can't cause overselling.
- Channel stock table: reserved / on hold / safety now sit in one
  "Held back" column so the table fits on a laptop screen.

### Under the hood

- New collections `stockImports`, `stockImportRows`, `channelAllocations`;
  new ledger type `STOCK_IMPORT`; new permissions `imports:write` and
  `channels:allocate` (admin, manager). No migration needed - nothing existing
  changes.
- `utils/spreadsheet.js`: our own CSV and xlsx reader/writer (Node `zlib`
  only, no new dependency). Formulas are never run; cells that look like
  formulas are escaped in files we write.
- `inventory/importService.js`: each line is re-checked and applied in its own
  transaction and marked applied in the same transaction, so a crash or a
  retried job never applies a line twice. A double "Apply" click is stopped by
  an atomic status change.
- `events/`: small in-process event bus; imports publish `stock.changed` with
  the SKUs that changed, for Stage 6 connectors. Timed syncs stay the safety net.
- Background job `import.apply` (5 tries).
- Channel stock for a manager of several units is now one row per SKU, summed
  over their units (before, a SKU appeared once per unit with no unit label).
- Request bodies over the size limit now get `413 PAYLOAD_TOO_LARGE` instead
  of a 500 (this also affected JSON bodies over 1 MB).
- 11 new API routes, in `docs/api/README.md` and `/api/docs`.
- Demo data: one applied shelf count with an error line, and two channel shares.
- Sample file: `docs/user-guides/samples/stock-count-sample.csv`.

### Fixed while testing

- Preview read the column mapping back from the saved Map instead of the
  plain object, so every line looked like it had no SKU.
- Counting "today" in the evening was refused as a future date (end of the
  day hadn't come yet). Today now means "now".
- Applying an older count by hand after a newer one counted the newer count's
  correction as a "later movement", giving the wrong result.
- A review batch with one bad decision stopped half-way with the summary not
  updated; all decisions are now checked before any is applied.

## Stage 3 - Central stock engine: reservations, holds, channel orders, stock checks (13 Nov 2026)

### New for users

- **Five stock numbers.** Inventory now shows on hand, reserved, **on hold**,
  available and **sellable** (available minus safety stock), plus **in transit**
  for goods on the way from another unit.
- **Hold and safety stock.** Inventory > Hold: put damaged or QC stock on hold
  with a reason, release it, or set a safety stock per warehouse. Adjust can
  write off held stock.
- **Sales orders can reserve stock when confirmed** (new companies and the
  demo do this). Not enough sellable stock = the order isn't saved. Companies
  from before Stage 3 keep "check at dispatch" until an admin switches.
- **Menu > Stock control** with five tabs:
  - *Channel stock*: what each company SKU can be offered to sales channels.
  - *Channel orders*: record orders from Shopify / Amazon / Flipkart / WhatsApp /
    phone, then dispatch, cancel or take returns. Out-of-stock orders are kept
    as "Short", never lost.
  - *Stock check*: compare balances with history and open orders; admins can fix.
    Also runs every night around 2 am.
  - *Background jobs*: see and retry failed jobs.
  - *Stock rules*: when sales orders hold stock, channel buffer, returns handling.
- **Warehouse pickers** on purchase receipts, sales orders, production orders
  and transfers (both "from" and "receive into").

### Under the hood

- `inventory`: new `blocked` and `safetyStock` fields; every withdrawal checks
  free or sellable stock inside the atomic update. Ledger lines carry
  `blockedChange`; new movement types `STOCK_BLOCK`, `STOCK_UNBLOCK`,
  `CHANNEL_DISPATCH`, `CHANNEL_RETURN`, `RECONCILIATION`.
- New collections: `channelOrders` (unique per channel + order id),
  `idempotencyRecords` (24 h), `jobs`, `reconciliationRuns`.
- `Idempotency-Key` header on any write; repeated webhooks and events are
  ignored.
- Mongo-backed job queue with retries (30 s doubling to 1 h, 5 tries, then
  dead), stuck-job recovery, and a nightly stock check per company.
  `JOB_WORKER=false` turns the worker off on extra servers.
- Migration `0003-stock-holds-and-reservations` (backup first): fills the new
  fields with 0 on old rows. Changes no quantity and no company's rules.
- Tally posting rule written down: post real movements once, by movement id;
  never post reservations or holds.
- New APIs documented in `docs/api/README.md` and `/api/docs`.
- `backend/.env.example`: the `JOB_WORKER` block had landed in the middle of
  the reminder settings; moved below them.

### Tests

- 25 suites, 258 tests, all passing (46 new). New: `stock-engine.test.js`
  (channel availability example 100 → 70, holds, safety, reservation rules,
  channel orders, five identical webhooks at once, 20 orders racing for 10
  units, dispatch vs cancel race, idempotency, warehouse on documents) and
  `reconciliation-queue.test.js` (stock check and fix, queue retries, dead jobs,
  two workers, stuck jobs, nightly schedule, migration 0003).
- A deliberate bug was put into the engine and the queue to check the tests
  notice; they did (8 failures), and the code was restored.

## Stage 2 - Warehouses, company SKUs, warehouse-aware ledger (13 Nov 2026)

### New for users

- **Warehouses inside a unit.** Menu > Warehouses. Each unit can have several
  warehouses (store, godown, shop, 3PL). Every unit has one default warehouse,
  MAIN, and all existing stock was moved into it with its full history.
- **Move stock between warehouses** of the same unit, at once and at average
  cost (Warehouses > Move stock, or Move on an Inventory row). Operators can do this.
- **Inventory screen:** one line per item per unit as before, with the
  warehouse split under the quantity; filter by warehouse or tick
  "Split by warehouse". The ledger shows the warehouse of every movement.
  Adjust asks which warehouse when the unit has more than one.
- **Company SKUs.** Menu > Company SKUs. One code per product across the
  company, with total stock over the units you can see. Every existing item's
  catalog key became its SKU.

### Under the hood

- Stock rows are per (warehouse, item); every ledger line has a warehouse.
  All stock functions take an optional warehouse and fall back to the unit's
  default, so purchases, production, transfers and sales behave exactly as
  before (all 186 earlier tests pass unchanged).
- Migration `0002-warehouses-and-company-skus`, with an automatic backup first
  when the database has data. It drops the old (unit, item) unique index only
  after every row has a warehouse, and stops safely if a row points at a
  missing unit.
- New APIs: `/api/warehouses`, `/api/skus`, `/api/inventory/move`; `warehouse`
  option on stock list, ledger and adjust. Documented in `docs/api/README.md`
  and `/api/docs`.
- Low-stock is judged on the unit total even when rows are split by warehouse.
- README plan list said "Pro"; now "Business" / "Enterprise" (missed in Stage 1).

### Tests

- 23 suites, 212 tests, all passing; coverage 88.4% of statements, 92.3% of lines.
- New: warehouses, moves, concurrency per warehouse, permissions, company
  isolation and company SKUs (22); migration 0002 on a Stage 1-shaped database,
  re-run, safe stop and backup (4).

## Stage 1 - Security, stability and project layout (13 Nov 2026)

### New for users

- **Forgot password.** "Forgot password?" on the sign-in page emails a one-time
  link that works for 30 minutes.
- **My account page.** Click your name (top right) to change your password.
  Changing it signs you out on every other device.
- **Choose your own password.** People whose password was set by the StockFlow
  owner or their admin are asked to pick their own the first time they sign in.
- **Owner activity log.** Platform > Owner activity lists every change the
  StockFlow team made to a customer account: who, when, what.
- **Plan names.** "Pro" is now **Business** and "Custom" is now **Enterprise**.
  Prices, modules and existing subscriptions are unchanged; old invoices keep
  the name they were billed under.

### Security

- Production refuses to start without `JWT_SECRET` and `MONGO_URI`, or with
  test payments switched on. New `APP_ENV` (development / staging / production).
- Security headers (CSP, HSTS, frame-ancestors), CORS limited in production,
  rate limits on the API, sign-in, password reset and payments.
- Company isolation now also covers database joins, bulk writes and
  `insertMany`; tests try to leak data across companies on purpose.
- Saved copies of emails never contain reset tokens or temporary passwords.
- CSV exports are protected against spreadsheet formula injection.
- Upload checker for the coming CSV/Excel import (type decided from the
  file's bytes, size limit, safe names).
- AES-256-GCM helper for storing integration credentials (`ENCRYPTION_KEY`).
- Request id on every response and log line; optional Sentry error reports.
- nodemailer upgraded to 10; `npm audit --omit=dev` reports 0 vulnerabilities.

### Fixes

- A successful payment after a failed attempt on the same Razorpay order was
  refused ("This payment failed and cannot be activated"), so the customer
  could be charged without getting the plan. A verified payment now always
  activates.

### For running the service

- Database migrations: `backend/src/migrations`, run on start or with
  `npm run migrate`. First one renames the plans.
- Backups: `npm run backup` / `npm run restore`, plus `scripts/backup.sh`,
  `restore.sh` and `backup.ps1` for Windows.
- `render.yaml`, `Dockerfile`, complete `.env.example` files.
- Guides: `docs/deployment`, `docs/security`,
  `docs/integrations/credentials-checklist.md`.

### Project layout

- Backend code grouped into `inventory/`, `billing/`, `security/`,
  `notifications/`, `migrations/`; folders with READMEs for integrations,
  queues, events and repositories.
- Frontend: `routes/`, `constants/`, `styles/`.
- New top-level `tally-bridge/` and `shared/`; docs split into subfolders.

### Tests

- 21 suites, 186 tests, all passing; coverage 87.6% of statements, 91.6% of lines.
- The suite now runs in one worker that is replaced when it passes 300 MB, so
  it no longer slows down and times out on small machines (about 1.5 minutes
  instead of 10). Use `npm test` - don't add `--runInBand`.
- New: passwords (8), owner activity log (3), migrations and backup (6),
  tenant isolation (3 more), reports (4), Razorpay failed payments (2),
  uploads (7), CSV export (3, `npm run test:frontend`).

## Stage 0 - Audit (13 Nov 2026)

- Implementation matrix of every requirement with its real status:
  `docs/audit/stage-0-implementation-matrix.md`.
- Folders renamed `client` -> `frontend`, `server` -> `backend`.
- Header comment on every source file and a README in every folder.

## Before Stage 0 (12 Nov 2026)

- Hosted version: companies (tenants), plans and module access, Razorpay
  billing with GST invoices, owner Platform page, reminder emails.
- Original StockFlow: business units, products, inventory ledger, purchasing,
  manufacturing, transfers, sales and invoices, reports, audit log.
