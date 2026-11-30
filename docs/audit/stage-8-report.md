# Stage 8 report - WhatsApp Business automation

Date: 13 Nov 2026. Status: **complete, Pending External Configuration.**
Built on Meta's WhatsApp Cloud API (Graph API v26.0) and tested in Simulated
mode and against recorded Graph API answers. No real Meta app, test number
or business number has been connected.

User and developer detail: [../integrations/whatsapp.md](../integrations/whatsapp.md).

## What was built

| Part | Where |
|---|---|
| Connector definition: modes, credentials (WABA ID, access token, app secret), settings, live requirements, Live-safe defaults | `integrations/whatsapp/index.js` |
| Graph API client: send template, read templates (paged), test the number, error mapping (190/10/200 auth; 4/80007/130429/131048/131056 rate limit), webhook parsing, verify handshake, `X-Hub-Signature-256` | `integrations/whatsapp/client.js` |
| Simulator: pretend number, 4 templates (one pending), fake delivered/read/failed/STOP through the real webhook receiver | `integrations/whatsapp/simulator.js` |
| Messages: queue with dedupe key, consent, allowance and template checks, `whatsapp.send` job (5 attempts, consent re-checked before sending), forward-only status from receipts, STOP opt-out | `integrations/whatsapp/messages.js` |
| Automations: dispatch notice on `sales.dispatched`, 3-hour catch-up (never before the notices were switched on), payment reminders on chosen days, daily stock alert, hourly `whatsapp.automations` job | `integrations/whatsapp/automations.js`, `services/salesService.js` |
| Contacts: number normalisation, opt-in rules (a changed number clears the opt-in), audit notes | `integrations/whatsapp/contacts.js`, `services/partnerService.js`, `models/{Customer,Supplier}.js`, `validators/masterValidators.js` |
| API: 7 routes; module enforced on the server | `whatsappService.js`, `controllers/integrationController.js`, `routes/index.js`, `validators/integrationValidators.js`, `middleware/auth.js` (`requireModule`), `billing/entitlementService.js` (`assertModule`) |
| Plan: ₹499 module, monthly allowance (Business 3,000, others 1,000) | `config/pricing.js`, `billing/pricingService.js` |
| Engine additions: `offWhenLive`, `prepareSettings`, connector-owned jobs | `integrations/integrationService.js`, `core/{registry,scheduler,syncEngine,connections}.js` |
| Collections | `models/WhatsAppMessage.js` (`whatsappMessages`, 1-year TTL), `models/WhatsAppTemplate.js` (`whatsappTemplates`) |
| Screens: Overview automations card and webhook setup, Messages tab, Templates tab, Send dialog, consent on customers and suppliers, WhatsApp column | `components/integrations/WhatsAppPanels.jsx`, `pages/IntegrationDetailPage.jsx`, `pages/PartnersPage.jsx`, `features/integrations/integrationsApi.js`, `utils/format.js` |
| Docs | `docs/integrations/whatsapp.md` (new), integrations README, credentials checklist F (rewritten to match), API and database docs, `.env.example`, billing guide |

### Decisions

- **Consent is enforced, not advised.** No opt-in, no message. Automations
  keep a **Skipped** row with the reason, so "why did they not get it?" has
  an answer. A STOP reply removes the opt-in at once. Changing the number
  clears it. Consent is checked again just before sending.
- **Each company brings its own Meta account.** There are no server
  environment variables. Embedded Signup (StockFlow as a Meta Tech Provider)
  would remove the manual set-up but needs Meta's approval first. It is
  documented as not built.
- **Nothing real starts by itself.** Every automation is off at creation, and
  moving to Live switches them off again. The hourly catch-up of dispatch
  notices never looks at orders dispatched before notices were switched on.
- **Templates only.** WhatsApp only allows a business to start a
  conversation with an approved template. Free text needs an open 24-hour
  window and a chat inbox, which StockFlow does not have.
- **The allowance is a fair-use cap, not a resale of messages.** Meta bills
  the company directly per template message.

## Bugs found and fixed during the stage

| Bug | Found by | Fix |
|---|---|---|
| A STOP reply processed by the webhook job failed with "tenant: Path `tenant` is required" when saving the customer | Integration test | Opt-out written with a conditional `updateOne` instead of loading and saving the document |
| Indian landline numbers were treated as mobiles | Unit test | Only `0?[6-9]` followed by 9 digits becomes `+91…`; other numbers need `+` |
| Switching dispatch notices on made the hourly catch-up message customers about orders dispatched up to 3 hours **before** that (seen on the preview with seed data) | Preview check | `dispatchEnabledAt` is set when notices are switched on, and the catch-up starts there. Regression test added |
| Moving a WhatsApp connection to Live left the automations on, and added irrelevant `stockPushEnabled`/`orderImportEnabled` keys | Code review | Connector-declared `offWhenLive`. Regression test added |
| The suggested reminder template said "was due on", which is wrong for reminders sent before the due date | Doc review | Tense-neutral wording ("…, due on {{5}}") |
| The Pending banner said "nothing reaches a real shop" for WhatsApp | Preview check | Names the provider's account; sandbox text made generic |
| The team number showed twice in stock-alert rows, and the four simulate buttons pushed the table sideways | Screenshots | Number shown once; simulate buttons are icon-only with tooltips and accessible names (the table no longer scrolls: 1110 of 1110 px) |
| The credentials checklist and `.env.example` described server-wide `WHATSAPP_*` variables and Embedded Signup that the design does not use | Doc review | Rewritten to the per-company design |
| Random test files timed out in full runs (a different one each time) | Full test runs | See "Test infrastructure" below |

## Test infrastructure fix

Full runs failed with one random timeout: `passwords.test.js` in one run,
`tenancy.test.js` in the next. Both pass alone in about 4 seconds.
Sampling memory during a run showed the test mongod growing steadily until
the 2 GB sandbox had under 50 MB free and thrashed.

A stand-alone reproduction (`create database, build all models, write, drop`
× 41) showed the cause:

| Setup | mongod after 41 files | Open data handles |
|---|---|---|
| New database per file (old helper) | 871 MB | 17,298 |
| + WiredTiger cache capped at 256 MB | 871 MB (cache held only 25 MB) | 17,298 |
| + idle handle sweep every 2 s | 712 MB | 12,527 |
| + no snapshot history, 1 s checkpoints | 715-902 MB | 12,099-17,438 |
| **One shared database, emptied and re-indexed per file (new helper)** | **279 MB** | **501** |

MongoDB keeps a handle to every collection and index ever created in the run,
and each new test database adds about 420 of them. The helper
(`tests/helpers/db.js`) now uses one database per Jest worker slot. At the
start of every file it empties every collection and runs `syncIndexes()` for
every model. Each file therefore starts exactly like a new database, and any
index a previous file added (the migration tests recreate an old one) is
removed. The tuning flags were reverted because they did not help.

## Verification

### Automated

- **Full Jest run: 41 suites, 473 tests, all passing** (196.5 s; Stage 7 was
  39 suites / 421 tests in 308.6 s). 52 of the new tests are WhatsApp tests.
  The test mongod peaked at 302 MB, and free memory never fell below
  389 MB. Before the helper fix, the two previous full runs each had one
  random timeout (463/471 and 472/473).

- Frontend unit tests 3/3; Tally Bridge tests 10/10.
- ESLint: 0 errors on all changed backend, test and frontend files (one old
  warning in `partnerService.js`, `code` unused, from Stage 3).
- `npm run build` (frontend): succeeds. The only warning is the existing
  616 kB main chunk.

New tests:

- `tests/unit/whatsapp.test.js` (37): number rules, opt-in rules, template
  parsing, Graph error mapping, webhook parsing and signature, verify token,
  settings cleaning, the low-stock text.
- `tests/integration/whatsapp.test.js` (15):
  - plan gating (402);
  - consent (skipped rows, 409 `NO_OPT_IN`);
  - dispatch notice from a real dispatch;
  - dedupe;
  - reminders on the right days;
  - stock alert;
  - allowance;
  - receipts (forward only);
  - STOP opt-out (audit-logged);
  - verify handshake (403 on a bad token) and signature (401);
  - retry rules;
  - the catch-up start;
  - Live switching the automations off.

### On the running app (staging-mode preview, seeded data)

API (curl), with a simulated connection on unit U1 and team number
+91 98450 12345:

- The connection test passed: "Simulated WhatsApp number +91 80000 12345 is
  ready …; 4 templates read, 3 approved".
- BuildMart (opted in, written) and Sharma (number, no opt-in) each had
  orders dispatched.
  - BuildMart's notices were sent.
  - Sharma's was **Skipped**: "This contact has not agreed to WhatsApp
    messages (no opt-in recorded)".
- **Run now** returned `{dispatch: 0, reminders: 0, lowStock: 1}`. No notices
  went out for the seed's older orders (after the fix; before it, one did).
- Simulated read and deliver moved the rows to Read and Delivered.
- STOP reply:
  - BuildMart's opt-in was removed and `optedOutAt` set;
  - the audit log showed "CUS-0001 BuildMart Retail replied STOP on WhatsApp
    - opt-out recorded";
  - a new send gave `409 NO_OPT_IN`;
  - the webhook inbox row had `result.custom = {statusesApplied: 0, optedOut: 1}`.
- The messages endpoint returned `usage: {used, allowance: 1000, inPlan: true,
  monthStart: "2026-10-31T18:30:00.000Z"}` on Growth. That is 1 Nov 00:00
  IST, as intended.

Browser (Playwright, 1400×1000, admin), with **no console errors**:

- **Overview**: the automations card, the webhook address and the verify
  token. Tabs: Overview, Messages, Templates, Events, Background runs,
  Credentials, Settings, Sync history.
- **Messages**:
  - "3 of 1000";
  - 4 rows;
  - the Read button showed the toast "Read receipt sent as a webhook", and
    within the 10-second poll the row read **Read**.
- **Send dialog**: customer, template and three values gave the live preview
  "Hello BuildMart Retail, your order SO-U1-00099 from Aqualine Bath
  Fittings has been dispatched today…". Sending showed the toast "Queued - it
  shows in the list below in a moment".
- **Templates**: 3 Approved (Utility) and the seasonal offer Pending
  (Marketing).
- **Customers**:
  - the WhatsApp column showed "+91 98765 43210 Opted in" and
    "+91 99000 11223 No opt-in";
  - recording Urban Homes' number and a verbal opt-in saved, then showed
    "Opted in on 13 Nov 2026";
  - editing the number again unticked the box and showed "A new number
    needs its own consent".

Screenshots: `s10-overview.png`, `s10-messages.png`, `s10-send.png`,
`s10-templates.png`, `s10-settings.png`, `s10-customer.png` (kept in the
sandbox, not in the repository).

## Migrations

None. Stage 8 adds two collections and an optional `whatsapp` subdocument on
customers and suppliers. A record without it reads as "no number, no
opt-in", which is the safe default. Existing data is untouched.

## Pending External Configuration

Everything in "What a live connection needs" in
[whatsapp.md](../integrations/whatsapp.md):

- Meta Business account and app;
- a registered number;
- a system-user token;
- the three templates approved;
- the webhook configured, with `messages` subscribed;
- a payment method;
- HTTPS `APP_URL`.

Not verified, because it needs those:

- a real send;
- a real receipt or STOP webhook signed by Meta;
- reading real templates.

The request and response shapes follow Meta's documentation and are covered
by the recorded-answer unit tests.

## Known limits

- No chat inbox. Replies other than STOP stay in the webhook inbox.
- Body values only. Templates whose header or buttons need parameters are
  not supported.
- One template language per connection.
- No Embedded Signup.
- The quality rating and messaging tier are not shown.
- The dispatch event bus is in memory. The 3-hour catch-up covers a restart
  at the moment of dispatch.

## Carried to Stage 11

- Testing guide: describe the shared test database (`tests/helpers/db.js`)
  and why files must not rely on a new database.
- The old lint warning (`partnerService.js:54`) and the 616 kB chunk.
