# Plans, Billing and Multi-Company Hosting

This document covers the hosted (SaaS) version of StockFlow: how many companies share one deployment, what each plan includes, how a plan is enforced, and how money is collected through Razorpay.

## 1. In one paragraph

Each customer company is a **tenant**. When someone signs up, they get a 14-day trial of the Growth plan with every module. After that they pick one of four ready-made plans or build their own from modules. They pay through Razorpay (UPI, card or netbanking) or by bank transfer. The server checks the company's plan on **every request**:
- A module outside the plan returns `402 PLAN_REQUIRED`.
- Going over a limit returns `402 LIMIT_REACHED`.
- An unpaid account gets 7 days of grace, then becomes read-only (`402 SUBSCRIPTION_INACTIVE`).

Data is never deleted because of billing.

## 2. Price list

All prices are per month, before GST (18%). These are the prices of price
book **version 1**, which is the built-in list in `backend/src/config/pricing.js`
saved to the database by migration 0005. From Stage 10 the StockFlow team
changes prices on the Platform page (§9, Price book), not in code.

| Plan | Price | Units | Users | Warehouses | Integrations | Modules |
|---|---|---|---|---|---|---|
| Free | ₹0 | 1 | 3 | 2 | 1 | Inventory, Purchasing, Sales (100 invoices/month) |
| Starter | ₹1,499 | 2 | Unlimited | 6 | 3 | + Stock transfers |
| **Growth** | ₹3,999 | 5 | Unlimited | 20 | 10 | Everything (adds Manufacturing, Advanced reports, Job work, WhatsApp) |
| Business (id `business`, was "Pro") | ₹7,999 | 10 | Unlimited | 50 | 25 | Everything, 3,000 WhatsApp messages a month, priority support and guided onboarding |
| Enterprise (id `enterprise`, was "Custom") | Built from modules, or an agreed price | as bought | Unlimited | 3 per unit | 5 | Pick-your-own modules below; bigger deals go through a quote (§9) |

Job worker warehouses (Stage 9) never count against the warehouse limit.
"Integrations" means switched-on connections (Tally, Shopify, Amazon,
Flipkart, WhatsApp). Companies that already had more when the limits arrived
keep everything; they just cannot add more until they are under the limit.

> **Plan rename (Stage 1, decision D7).** "Pro" became **Business** and "Custom" became **Enterprise**. Prices did not change. Migration `0001-rename-plans` updates each company's current and scheduled plan. Old payments and invoices keep the id they were billed under (`pro` / `custom`); the code reads those as the new names, and the API still accepts the old ids.

**Build your own plan (Enterprise, id `enterprise`)**

Customers can pay only for the modules they use:

| Module | ₹/month |
|---|---|
| Inventory core (always included; 1 unit) | 599 |
| Purchasing | 299 |
| Sales & invoicing | 399 |
| Stock transfers | 249 |
| Manufacturing | 999 |
| Advanced reports | 299 |
| Job work | 399 |
| WhatsApp automation (1,000 messages a month) | 499 |
| Extra business unit (any paid plan) | 699 each |

**Add-ons (Stage 10).** On Starter, Growth or Business a company can add
single modules from this table on top of the plan, at these prices, instead of
moving to a bigger plan (for example Starter + Manufacturing = ₹2,498 a
month). A module the plan already has can't be added. Free has no add-ons.

**Rules**
- **Yearly billing** charges 10 months for 12 (2 months free).
- **Users are unlimited** on every paid plan. We charge per company and per unit, not per login, so the owner never has to share one password with the whole shop floor.
- **Bundles are always cheaper** than buying the same modules one by one. A unit test checks this, so a future price change can't break it by accident.

## 3. Which module guards which screen

| Module | API routes | Pages |
|---|---|---|
| Inventory core | units, users, products, inventory, dashboard, stock report, audit log | Dashboard, Inventory, Items, Units, Users, Audit |
| Purchasing | suppliers, purchases, receipts | Purchasing, Suppliers |
| Sales | customers, sales, invoices | Sales & invoices, Customers |
| Transfers | transfers | Stock transfers |
| Manufacturing | bom, production | Manufacturing |
| Advanced reports | movements / purchases / sales / manufacturing reports | Extra report tabs |
| Job work (Stage 9) | job work orders, job workers; suppliers with Purchasing **or** Job Work | Job work, Suppliers |
| WhatsApp (Stage 8) | sending, template sync, automations, retry (reading the log stays open after a downgrade) | Integrations > Control Centre > the WhatsApp connection |

**Server.** `requireModule('manufacturing')` sits next to `authorize(...)` in `routes/index.js`.

**Client.** Locked menu items stay visible with a lock icon, so users know the feature exists. Opening one shows an "Add this module" card instead of the page. Any 402 from the API, from any screen, opens one shared upgrade prompt.

## 4. Subscription states

Stored on the tenant: `status`, `plan`, `trialEndsAt`, `currentPeriodStart`, `currentPeriodEnd`, `nextSelection`.

The *effective* state is calculated on every request by `entitlementService.evaluate()`. Because it is calculated rather than stored, a trial ends at exactly the right moment and no cron job is needed.

```
sign-up ──► trialing (14 days, Growth) ──pay──► active ──period ends──► past_due (7 days, works + banner)
                 │                                ▲                          │
                 │ trial ends                     └──────── pay ─────────────┤
                 ▼                                                           ▼
              expired (read-only) ◄───────────────────────────────── expired (read-only)
                 │ "continue on Free"                                        │ pay
                 ▼                                                           ▼
                free                                                       active
```

**Read-only** means every GET still works and the customer can see and export all their data. Only new transactions are blocked. Two kinds of request still go through:
- billing endpoints, so the customer can pay;
- deactivating units or users, so they can shrink to fit a smaller plan.

## 5. How changing plans works

| Situation | What happens | Money |
|---|---|---|
| Trial / Free / lapsed → paid | New period starts today | Full price |
| Same plan, paid early (renewal) | New period added on top of remaining days | Full price, no days lost |
| Upgrade (more expensive) | Switches today | New price minus credit for unused days of the old plan |
| Downgrade (cheaper) | Scheduled for the next renewal; current plan kept until then | Nothing now |
| Cancel | Keeps the plan to the end of the period, then moves to Free | Nothing |
| Plan smaller than current usage | Refused (`409 DOWNGRADE_BLOCKED`), with what to deactivate first | – |
| Pay twice by mistake (double click, two tabs) | The same unpaid order is reused for 24 hours | Charged once |
| Accepted quote paid | The quote's package starts today and its agreed price becomes the contract | Agreed price − unused days + GST |

**Price changes.** A payment is priced from the price book version in force
when it is made, and the subscription saves that version (`priceVersion`).
Its modules and limits stay as bought until the next payment (renewal or a
plan change), which uses the version in force at that time. Trials and Free
follow the version in force. A company on a contract renews the same package
at the agreed price.

**Example.** A customer paid ₹1,499 for Starter covering 2 Nov–2 Dec. On 12 Nov they upgrade to Growth. Twenty of the 30 days are unused, so the credit is ₹999.33. They pay (₹3,999 − ₹999.33) + 18% GST = **₹3,539.61**, and the new period runs from 12 Nov to 12 Dec.

## 6. How a payment flows

```
Browser                         Our server                              Razorpay
  │ choose plan                    │                                       │
  ├──── POST /billing/quote ──────►│ price it (server-side only)           │
  ├──── POST /billing/checkout ───►│ save BillingPayment(created) ────────►│ create order (amount in paise)
  │◄─────────── orderId, keyId ────┤                                       │
  ├──── Razorpay Checkout window (UPI / card / netbanking) ───────────────►│
  │◄────────────── payment_id, order_id, signature ───────────────────────-┤
  ├──── POST /billing/verify ─────►│ 1. HMAC(order|payment, secret) == signature?
  │                                │ 2. GET /payments/:id → captured, same amount?
  │                                │ 3. activate (transaction): paid + new period + GST invoice no.
  │                                │◄──── webhook payment.captured ────────┤ (also, server-to-server)
  │                                │      same activate() → no-op if already paid
```

**Security choices, and why**
- **The browser never sends a price.** It sends `{ plan, modules, extraUnits, cycle }`. Zod drops any other field, and the server computes the amount. Tampering with the JavaScript can't buy Business for ₹1.
- **The signature is checked with `crypto.timingSafeEqual`.** Then the payment is fetched from Razorpay, because a valid signature proves the ids are genuine but not that the money was captured.
- **Activation is idempotent.** `findOneAndUpdate({ orderId, status: 'created' })` means exactly one caller wins. The browser's verify and the webhook can arrive in any order, or twice, and the customer is never charged or extended twice.
- **The webhook uses the raw body.** `express.raw()` is mounted on `/api/billing/webhook` *before* `express.json()`, because the HMAC covers the exact bytes. Duplicate deliveries are stopped by inserting `X-Razorpay-Event-Id` into `webhookEvents`, which has a unique `_id` and a 30-day TTL.
- **Checkout and verify are rate-limited.** Only the company admin (`billing:manage`) can buy.
- **Secrets stay on the server.** `RAZORPAY_KEY_SECRET` never leaves the server; the browser only gets the public `key_id`.

**Test gateway.** With no Razorpay keys, a built-in test gateway signs payments exactly the way Razorpay does, so the real verify path still runs. It is on by default locally and in tests, and off in production unless `ALLOW_MOCK_PAYMENTS=true` is set.

## 7. GST on our own invoices

- **Which tax.** If the customer's state (picked at sign-up) matches `SELLER_STATE`, the invoice shows CGST 9% + SGST 9%. Otherwise it shows IGST 18%.
- **Rounding.** CGST and SGST are split so that the two halves always add up to the total, down to the paisa.
- **Numbering.** Invoice numbers run per financial year (`SF/2026-27/00001`) from one global sequence, the same for every company.
- **Contents.** Each invoice stores the billed-to snapshot, the line items, any credit and the service period. It is printable from Plan & billing, with SAC code 997331.

## 8. Multi-company isolation

- **The `tenant` field.** `models/plugins/tenantScope.js` adds a `tenant` field to all 16 tenant-owned collections. It also adds the current tenant to every find, update, delete, count and aggregate, and stamps it on every new document. Writing a document that belongs to another company throws an error.
- **Where the tenant comes from.** The current tenant lives in `AsyncLocalStorage` (`security/tenantContext.js`). `authenticate` sets it from the logged-in user. Services never pass a tenant id around, so they can't forget to filter by it.
- **Code with no company.** A query with no tenant context **throws**, instead of quietly returning everyone's data. Cross-company code (login, sign-up, webhooks, the Platform page) has to opt in with `runAsSystem()`.
- **Unique rules.** Unit codes, partner codes and document numbers are unique *per company*, so `PO-U1-00001` can exist in every company. Counters are prefixed with the tenant id. Emails stay globally unique because they are the login.
- **Tests.** `tests/integration/tenancy.test.js` proves that two companies can't see or change each other's data, even with the record id.

## 9. Platform page (for the StockFlow team)

The StockFlow team signs in with its own account (seeded as `owner@stockflow.dev`), which belongs to an *internal* tenant. That account is not a customer: it is left out of the company list and revenue figures, and its menu shows only this page.

There are two ways a customer gets an account:
1. **Self sign-up.** They click "Start a free trial" on the login page.
2. **Added by us.** Click *Add customer* on this page, then send them the generated login message on WhatsApp or by email.

Either way, the result is the same: a new company on the 14-day trial, with that person as its admin.

![How it works](../screenshots/how-it-works.png)

Only emails listed in `PLATFORM_ADMINS` can open it. It shows:
- **Numbers:** MRR and ARR (a yearly plan counts as 10/12 of its monthly price), money collected this month and the GST in it.
- **Companies:** counts by status, and a **"Need a call this week"** list (with phone numbers) of overdue accounts and trials ending within 3 days.
- **Every company:** plan, follow-up group, next payment (amount and date), paid so far, last email sent. Filter chips show one group at a time (see §10).

**Actions**
- Record a bank transfer, UPI or cheque payment. This activates the plan and issues the invoice.
- Extend a trial by 7 days.
- Suspend or reactivate a company.
- Email a reminder now (the server picks the message that fits).

**Owner Control Centre (Stage 10)**

- **Company details.** Click a company to see usage against every limit
  (units, users, warehouses, integrations, invoices this month), its
  contract, quotes, the last 12 payments and the plan history.
  - **Set up contract / Edit contract:** an agreed price per month or year
    (before GST), extra modules, higher limits (blank = the plan's, -1 =
    unlimited), start and end dates, notes. While it runs its limits and
    modules replace the plan's. Setting a limit below what the company uses
    today asks again; nothing is removed, they just can't add more.
  - **End now** returns them to the plan's limits. A contract also ends by
    itself on its end date.
  - **New quote** writes an offer without waiting for a request.
- **Quotes.** Customers ask from their Billing page. **Write quote** starts
  from their request; the editor shows the list price as you choose the
  package, add-ons, units and limits, and you type the agreed price, how
  many days the quote is valid (1-90) and how many months the deal runs.
  They accept and pay online, or you **Record payment** (bank transfer, UPI,
  cheque, cash) or **Activate** without a payment when billing happens
  elsewhere (a reason is required). You can revise a quote (they accept
  again), cancel it, or turn a request down with a reason.
- **Price book.** **New draft** copies the prices in force. Change plan
  prices and limits, module prices, the extra unit price and the yearly
  months, then **Publish** now or from a later date. Before publishing, the
  dialog lists every change and who it reaches: trials and new sign-ups at
  once, paying companies at their next plan change, contract prices never.
  A published version can't be edited; make a new draft. Until a future
  date arrives, customers see "new prices from …" on their price list.
- **Integration health.** Connections across all customers by provider and
  state, failures in the last 24 hours, failed webhooks and the background
  queue. The ones needing attention are listed first, with the company name
  so you can call them. Error messages and business data are not shown.
- Every one of these actions is in **Owner activity**, and the customer
  sees plan changes in their own **Plan history**.

**If the page is blank or says "no owner access".** The login must be listed
in `PLATFORM_ADMINS` (comma separated). In production there is no default,
so set it before go-live. A StockFlow team login that is not listed sees a
note saying exactly that instead of the owner screens.

## 10. Follow-ups, reminders and email

### Who needs what

Every customer is put in exactly one group (`reminderService.followUpOf`):

| Group | Means | What to do |
|---|---|---|
| **Need a call** | Payment overdue (in the 7 grace days), or trial ends within 3 days | Call them - money is at risk this week |
| **Due in 7 days** | Paid, but the period ends within 7 days | The automatic email is usually enough |
| **Paid up** | Paid, nothing due for more than 7 days | Nothing |
| **Plan closed** | Read-only (trial or plan ran out), or suspended by us | Win-back call, or leave |
| **On trial** | Trial with more than 3 days left | Help them set up |
| **Free plan** | On Free, nothing to collect | Offer an upgrade some day |

![Follow-ups](../screenshots/follow-ups.png)

The top of the page also shows **To collect in 7 days**: what the "due soon" and overdue customers would pay if they all renew (GST included).

### Automatic reminder emails

A job inside the API (`jobs/reminderJob.js`) checks every customer every `REMINDER_EVERY_MINUTES` (default 60) and sends what is due:

| When | Email |
|---|---|
| Trial: 3 days left / 1 day left / ended | `trial_3d` / `trial_1d` / `trial_ended` |
| Paid plan: 7 days / 1 day before the end date | `renew_7d` / `renew_1d` (shows the amount with GST) |
| Grace period: first day / 2 days before read-only | `overdue` / `overdue_final` |
| Account became read-only | `closed` |
| A payment is received (Razorpay or recorded by us) | `payment_received` with the invoice number |
| Self sign-up / company added by us | `welcome` / `login` (login only if "email the login" is ticked) |

Rules:
- **Each reminder goes once per billing period.** Each one is claimed with a unique key such as `<company>:renew_7d:2026-12-12` in the `email_logs` collection before sending. Running the job every minute, or on two servers, still sends it once. After a renewal the end date changes, so the next cycle's reminders start fresh.
- **Only the most urgent one.** A customer who is already at "1 day left" never gets the "3 days left" email afterwards.
- **Failed sends are retried.** If the mail server refuses (wrong password, limit hit), the email is marked *Failed*, the key is released and the next run tries again.
- **Nobody is chased for nothing.** No reminders for Free, suspended, cancelled (moving to Free) accounts, or the owner's own account. Closed accounts older than 30 days are not emailed automatically.
- **Pressing "Email reminder" by hand** sends the matching message straight away, even if it went before. If the job had not sent it yet, it won't send it again later.
- **An email problem never blocks a payment or sign-up.** Those emails go out after the work is saved, and errors only show up in the log.
- Addresses on reserved demo domains (`.example`, `.test`) are never handed to a real mail server.

![Emails and reminders tab](../screenshots/reminder-emails.png)

What a customer receives (overdue reminder):

![Sample reminder](../screenshots/reminder-email-sample.png)

### Setting up email

Without `SMTP_HOST`, every email is still written and shown on the **Emails & reminders** tab as *Saved only*. That is handy for testing the wording. To really send:

1. Pick a sender:
   - **Gmail / Google Workspace:** turn on 2-step verification, then create an *App password*. Use `smtp.gmail.com`, port 465. A free account allows about 500 emails a day.
   - **Zoho Mail:** `smtp.zoho.in`, port 465.
   - **Brevo / Amazon SES:** better once you have hundreds of customers.
2. Put `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `MAIL_FROM` and `APP_URL` in `backend/.env`, then restart.
3. On the Emails tab, click **Test email** and send one to yourself.
4. The email server card turns green. From now on, reminders really go out.

Using an address on your own domain (for example `billing@yourcompany.in`) with SPF/DKIM set up keeps emails out of spam.

## 11. Going live checklist

1. Create a Razorpay account and complete KYC: PAN, bank account, GST certificate and website with pricing, refund and terms pages.
2. Put `RAZORPAY_KEY_ID` / `RAZORPAY_KEY_SECRET` (test keys first) and `RAZORPAY_WEBHOOK_SECRET` in the server environment.
3. In the Razorpay Dashboard, add a webhook to `https://<domain>/api/billing/webhook` for `payment.captured`, `order.paid` and `payment.failed`.
4. Set `SELLER_NAME`, `SELLER_STATE`, `SELLER_GSTIN` and `PLATFORM_ADMINS` (required in production: without it nobody can open the Platform page).
5. Set up email (§10) and send a test email.
6. Make a ₹1 test-mode purchase end to end, then switch to live keys.

**Not built yet (next steps)**
- Automatic recurring debit through Razorpay Subscriptions / UPI AutoPay. Today renewals are paid by the customer, with banners from 7 days before expiry.
- Renewal reminders from StockFlow to its customers on WhatsApp (the same reminder stages as the emails). The WhatsApp module built in Stage 8 is different: it is each customer messaging *their own* customers and team from their own number.
- Refunds from the Platform page.
