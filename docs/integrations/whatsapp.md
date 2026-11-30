# WhatsApp Business

**Status: built and tested in Simulated mode against Meta's documented WhatsApp
Cloud API (Graph API v26.0). Pending External Configuration:** it has not yet
sent a message through a real Meta app, test number or business number.

Read [engine.md](engine.md) first. This page only covers what is special about
WhatsApp.

## What it does

StockFlow sends **approved WhatsApp template messages** when something happens
in the business, and follows each message until it is delivered and read.

| Automation | Who gets it | When |
|---|---|---|
| Dispatch notice | The customer of a sales order | The moment the order is dispatched |
| Payment reminder | The customer of an unpaid invoice | On chosen days around the due date (default: 3 days before, on the day, 7 days late) at the send hour |
| Daily stock alert | Up to 5 team numbers | Once a day at the send hour, per business unit, if any item is at or below its reorder level |
| Manual message | Any opted-in customer or supplier, or any number (to test a template) | When someone presses **Send a message** |

WhatsApp only lets a business *start* a conversation with a template that Meta
has approved, so every automation uses a template. Free-text messages are not
supported (they are only allowed inside the 24 hours after the contact writes
to you, and StockFlow does not run a chat inbox).

All automations are **off** when a connection is created. An admin switches
each one on under **Settings**.

## Modes

| Mode | Means |
|---|---|
| Simulated | A pretend business number (+91 80000 12345). Nothing leaves StockFlow. Sent messages can be marked delivered, read or failed, or answered with STOP, from the Messages tab; those events go through the real webhook receiver |
| Sandbox | Meta's free **test number** from the developer dashboard. Real messages, but only to up to five recipient numbers you verify there |
| Live | The business's own WhatsApp number |

Moving a connection to **Live** switches all three automations off again, so a
real number never starts messaging customers until someone deliberately turns
the automations on.

## Consent (opt-in) comes first

WhatsApp's Business Messaging Policy requires a contact's agreement before a
business messages them. StockFlow enforces it:

- Each customer and supplier has a **WhatsApp** section: the number, an
  **opt-in** tick box and **how they agreed** (verbal, written, website,
  "messaged us on WhatsApp first", other). Who ticked it and when is recorded
  and shown, and the change is in the audit log.
- Without an opt-in, no message is sent. Automations still write a row in the
  Messages list with status **Skipped** and the reason, so it is clear why a
  customer heard nothing. Sending by hand is refused with `NO_OPT_IN`.
- **Changing the number clears the opt-in**, unless a new opt-in is recorded
  in the same save. Consent belongs to a number, not to a company.
- If the contact replies **STOP** (or "unsubscribe", "stop all", "opt out",
  "cancel", "band karo" or "बंद", as the whole message, any capitals), the opt-in is removed at once, the opt-out time is stored, and the audit log
  says so. Nothing more is sent until someone records a new opt-in.
- Consent is checked again just before each message leaves, so a message
  queued before an opt-out is not sent after it.
- Team numbers for the stock alert are staff, entered by the admin. The admin
  is responsible for their agreement; the help text says so.

### Phone numbers

Numbers are stored as digits with the country code (`919876543210`) and shown
as `+91 98765 43210`. Accepted input:

- `+` and the country code: any country (8 to 15 digits).
- `00` and the country code: same as `+`.
- A 10-digit Indian mobile, with or without a leading 0: becomes `+91…`.
- Anything else without a `+` (for example a landline such as `080 2345 6789`)
  is refused with `INVALID_WHATSAPP_NUMBER`. Write such numbers with `+91`.

## Templates

Create these in **WhatsApp Manager > Message templates**, category **Utility**,
in the language set under Settings (default `en`). The names can be changed in
Settings; the **order of the values cannot**.

**stockflow_order_dispatched**

```
Hello {{1}}, your order {{2}} from {{3}} has been dispatched today. Thank you for your business.
```
{{1}} customer name, {{2}} sales order number, {{3}} your company name.

**stockflow_payment_reminder**

```
Hello {{1}}, this is a reminder about invoice {{2}} for Rs. {{3}} from {{4}}, due on {{5}}. If it has already been paid, please ignore this message.
```
{{1}} customer name, {{2}} invoice number, {{3}} amount (e.g. `48,500.00`),
{{4}} your company name, {{5}} due date (e.g. `20 Nov 2026`). The wording works
both before and after the due date, because the same template is used for
both.

**stockflow_low_stock**

```
Stock alert for {{1}}: {{2}} items are at or below their reorder level. {{3}}
```
{{1}} business unit (e.g. `Main Plant (U1)`), {{2}} number of items, {{3}} the
first five items with what is left, plus "and N more".

The wording above is a suggestion; Meta may ask for changes when reviewing.
StockFlow only depends on the number and order of the values.

StockFlow reads the templates (name, language, category, status, body) from
Meta whenever the connection test passes, and on **Sync templates**. Only
**Approved** templates can be sent; a template that is missing, still pending
or rejected gives `TEMPLATE_UNKNOWN` or `TEMPLATE_NOT_APPROVED`, and a wrong
number of values gives `TEMPLATE_VALUES`. Values must be one line of 1 to 1024
characters, with no tabs and no run of 5 or more spaces (WhatsApp's rules).
A test message from the Send dialog that breaks these is refused (400) and
the dialog says which value. The automations clean their values instead:
line breaks and tabs become spaces, long runs of spaces are shortened, and
customer and company names are cut to 900 characters.

## Screens

On the connection page (**Integrations > Control Centre > the WhatsApp
connection**):

- **Overview**: the three automations, whether each is on, its template and
  when it runs, plus **Run now** (sends what is due today without waiting for
  the send hour). Also the webhook address and the **verify token** to paste
  into Meta.
- **Messages**: this month's usage against the plan allowance, filters by
  status and kind, a search over number, name and document number, **Send a
  message**, **Retry** for messages that failed before reaching WhatsApp, and
  in Simulated mode the buttons that fake delivered, read, failed and STOP.
- **Templates**: every template read from Meta, with its status, category,
  number of values and text.
- **Settings**: language, the three automations and their templates,
  reminder days, team numbers and the send hour (7 to 21, India time; nobody
  is messaged at night).
- **Customers / Suppliers**: the WhatsApp section on each record and a
  WhatsApp column with **Opted in** / **No opt-in**.

## How a message travels

1. Something happens (an order is dispatched, the hourly run finds a due
   invoice, a person presses Send). StockFlow writes a **WhatsAppMessage** row
   with status `queued`, or `skipped` with the reason.
2. A background job (`whatsapp.send`) sends it to
   `POST https://graph.facebook.com/v26.0/<phone number ID>/messages` and
   stores Meta's message id (`wamid…`). Status becomes `sent`.
3. Meta calls the webhook with `delivered`, `read` or `failed`. StockFlow
   moves the row forward (a status never goes backwards, so a late
   "delivered" after "read" changes nothing).
4. A STOP reply arrives on the same webhook and records the opt-out.

Each row has a **dedupe key**, for example `dispatch:<order id>` or
`reminder:<invoice id>:<day offset>`, unique per company. The same notice is
never queued twice, even if the event fires twice or the hourly run repeats.

### Retries and errors

| Problem | What happens |
|---|---|
| Meta unreachable, timeout, 5xx | Retried by the queue: 5 attempts, waiting 30 s, then doubling up to 1 h |
| Rate limit: Graph codes 4, 80007, 130429, 131048, 131056 | Retried after one minute |
| Rate limit: HTTP 429 without a Graph code | Retried when Meta's `Retry-After` header says, or on the normal back-off above if it gives none |
| Token expired or not allowed (Graph codes 190, 10, 200, or HTTP 401/403) | The message fails, and the connection turns **Error** with Meta's message, so it shows in the Control Centre until the credentials are fixed and the test passes |
| Any other Graph error (bad number, template mismatch, not a WhatsApp user…) | Fails at once with Meta's code and text shown on the row; a retry would not help |
| Delivered-then-failed (Meta's `failed` webhook) | Status `failed`, with Meta's error text. Not retryable from StockFlow, because Meta already has the message |

**Retry** is offered only for failed messages that never reached Meta (no
`wamid`).

### Dispatch notices after a restart

The notice is queued from the `sales.dispatched` event the moment an order is
dispatched. The event bus is in memory, so if the server restarts at that
exact moment the notice could be lost. The hourly run therefore also looks at
orders dispatched in the **last 3 hours**, but never at orders dispatched
before the notices were switched on, so turning the automation on does not
message customers about old orders. The dedupe key keeps it to one notice per
order.

## Plan and usage

WhatsApp automation is a paid module (₹499 a month, or included in plans that
include it; see `backend/src/config/pricing.js`). Each plan has a monthly
**fair-use allowance** of messages: Business 3,000; every other plan with the
module 1,000 (`includedMessagesPerMonth`). It exists so one company cannot
flood the shared send queue. Every message that is not skipped counts,
including test messages, per calendar month in India time. Once the
allowance is used up, automations write **Skipped** rows with that reason and
a manual send gets `409 MESSAGE_NOT_SENT`. The Messages tab shows
`used of allowance`.

**Meta charges separately** for template messages, billed to the WhatsApp
Business Account's payment method. StockFlow does not resell Meta's messages.

Companies without the module can still open the screens and read past
messages, but creating a connection, syncing, sending, retrying and running
the automations give `402 PLAN_REQUIRED`.

## API

All routes are under `/api/integrations/:id/whatsapp`, need integration read
permission (admin, manager) to read, and operate permission plus the WhatsApp
module to write. Full schemas are in the OpenAPI document at `/api/docs`.

| Method and path | What |
|---|---|
| `GET templates` | Templates read from Meta |
| `POST templates/sync` | Read them again; returns `{ count, approved }` |
| `GET messages?status=&purpose=&search=&page=&limit=` | Messages, newest first, with `counts` per status and `usage: { used, allowance, inPlan, monthStart }` |
| `POST messages` | Send a template by hand (201) |
| `POST messages/:messageId/retry` | Send a failed message again |
| `POST messages/:messageId/simulate` | Simulated mode only: `{ "event": "deliver" \| "read" \| "fail" \| "reply_stop" }` |
| `POST run` | Run the automations now; returns `{ dispatch, reminders, lowStock }` (how many were queued) |

Example: send a dispatch notice by hand.

```bash
curl -X POST "$API/api/integrations/$CONN/whatsapp/messages" \
  -H "Authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{
        "customer": "6af76bdb7c85d50028ff0836",
        "template": "stockflow_order_dispatched",
        "language": "en",
        "variables": ["BuildMart Retail", "SO-U1-00014", "Aqualine Bath Fittings Pvt Ltd"]
      }'
```

Give exactly one of `customer`, `supplier` or `to` (a number). `to` is for
testing a template; it still counts against the allowance.

Customer and supplier records accept `whatsappNumber` (or `null` to remove),
`whatsappOptIn` and `whatsappOptInSource` on create and update, and return a
`whatsapp` object: `{ number, optIn, optInAt, optInSource, optedOutAt }`.

## Webhook

Meta sends receipts and replies to the connection's webhook address:
`<APP_URL>/api/webhooks/whatsapp/<webhook key>` (copy it from Overview).

- **Verification**: when you save the address in Meta, it calls
  `GET …?hub.mode=subscribe&hub.verify_token=…&hub.challenge=…`. StockFlow
  answers with the challenge if the verify token matches the one shown on
  Overview, otherwise 403. The verify token is derived from the server's
  secret (`ENCRYPTION_KEY`) and the connection id, so it never needs to be
  stored. Meta only uses it when the address is saved, so a changed key
  matters only the next time someone saves the webhook in Meta; copy the new
  token from Overview then.
- **Signature**: every POST must carry `X-Hub-Signature-256: sha256=<HMAC of
  the raw body with the app secret>`. Anything unsigned or wrongly signed is
  refused with 401 and never processed.
- Accepted events are stored in the webhook inbox first and processed by a
  background job, exactly like the shop connectors. The **Events** tab shows
  each one with what it changed (`statusesApplied`, `optedOut`).
- **New address** on Overview replaces the key. Update Meta afterwards.

## What a live connection needs

Everything below is outside StockFlow and needs the business's own Meta
accounts. Until it is done, the connection stays **Pending External
Configuration**.

1. A **Meta Business account** (Business Manager), verified if more than the
   starter sending limit is needed.
2. An app in the **Meta developer dashboard** (type Business) with the
   **WhatsApp** product added.
3. A **phone number** added to the WhatsApp Business Account and registered
   for the Cloud API. It must not be in use in the WhatsApp or WhatsApp
   Business phone app. (For Sandbox, use the free test number and add up to
   five recipient numbers.)
4. A **permanent access token**: Business Settings > System users > add a
   system user, give it the app and the WhatsApp Business Account, and
   generate a token with `whatsapp_business_messaging` and
   `whatsapp_business_management`. (The 24-hour token on the API Setup page
   works for a quick Sandbox try.)
5. In StockFlow, on the connection: **Phone number ID** (the account field),
   and under Credentials the **WhatsApp Business Account ID**, the **access
   token** and the **app secret** (App settings > Basic). Secrets are stored
   encrypted and only shown as "set".
6. The three **templates** above, created and approved in WhatsApp Manager.
7. In Meta: **WhatsApp > Configuration > Webhook**, paste the address and
   verify token from Overview, then **subscribe to the `messages` field**.
8. A **payment method** on the WhatsApp Business Account.
9. StockFlow reachable over **HTTPS** from the internet, with `APP_URL` set,
   so Meta can deliver webhooks.
10. Opt-ins recorded on every customer and supplier who should get messages.

Then switch the connection to Live, press **Test connection** (it checks the
number with `GET /<phone number ID>` and reads the templates), and switch on
the automations you want.

No server environment variables are needed for WhatsApp: each company brings
its own Meta account.

## Code map

| File | What |
|---|---|
| `backend/src/integrations/whatsapp/index.js` | Connector definition: credentials, settings, live requirements, jobs |
| `…/whatsapp/client.js` | Graph API calls, error mapping, webhook signature and verify token |
| `…/whatsapp/simulator.js` | The pretend number, its templates and fake receipts |
| `…/whatsapp/messages.js` | Queueing, consent, allowance, sending, webhook processing |
| `…/whatsapp/automations.js` | Dispatch notices, reminders, stock alerts, the hourly run |
| `…/whatsapp/contacts.js` | Number normalisation and the opt-in rules on customer/supplier saves |
| `…/whatsapp/whatsappService.js` | What the API routes call |
| `backend/src/models/WhatsAppMessage.js`, `WhatsAppTemplate.js` | Collections `whatsappMessages` (rows deleted after one year) and `whatsappTemplates` |
| `frontend/src/components/integrations/WhatsAppPanels.jsx` | Overview cards, Messages and Templates tabs, Send dialog |
| `tests/unit/whatsapp.test.js`, `tests/integration/whatsapp.test.js` | Tests |

## Known limits

- No chat inbox: replies other than STOP stay in the webhook inbox (Events
  tab) but are not shown as a conversation or answered.
- Templates with header media or buttons can be read and sent only if they
  need no extra parameters for those parts; StockFlow fills body values only.
- One language per connection. A company that needs Hindi and English
  messages can create two connections for different units.
- Unlike Tally, two WhatsApp connections may include the same unit. A
  dispatch notice for that unit then goes from the older connection.
  Reminders and stock alerts are still sent once, because their dedupe keys
  are per company, from whichever connection's hourly run gets there first.
  Keep units apart unless that is what you want.
- Each company enters its own Meta app details. Meta's **Embedded Signup**
  (one-click connection through StockFlow as a Tech Provider) is not built;
  it needs StockFlow's own Meta Tech Provider approval first.
- Meta's per-number quality rating and messaging limit tier are not shown in
  StockFlow; check them in WhatsApp Manager.
