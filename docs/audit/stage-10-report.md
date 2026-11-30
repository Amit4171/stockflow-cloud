# Stage 10 report - Owner Control Centre

Date: 14 Nov 2026. Status: **complete.** Nothing external to configure, but
`PLATFORM_ADMINS` must list the StockFlow team's emails in production (it
always had to; Stage 10 makes a missing value show a clear message instead of
a blank page).

API detail: [../api/README.md](../api/README.md) (Selections and add-ons,
Quotes, Owner Control Centre). Collections: [../database/design.md](../database/design.md)
(`priceBooks`, `quotes`, `entitlementChanges`, `tenant.contract`, migration
0005). For people: [../user-guides/billing-and-plans.md](../user-guides/billing-and-plans.md)
§2, §5 and §9.

Scope came from the Stage 0 matrix §5.7 (hybrid billing and owner control),
§5.8 (owner health view) and the "Missing" rows of §4.13 and §4.14. It also
took two items earlier reports left for this stage: the warehouse plan limit
(Stages 2 and 3) and module prices set by the owner (Stage 5). The matrix's §7
stage numbering is older than the current plan, so it was not followed
literally.

## What was built

| Part | Where |
|---|---|
| Versioned price book: the built-in list is version 0; versions 1+ live in the database, drafts are editable, published ones are frozen, and a version can take effect from a later date | `models/PriceBook.js`, `billing/priceBook.js` (cache, reload at most once a minute), `billing/priceBookService.js` |
| Prices read from the version a subscription was bought under; trials and Free follow the current one | `billing/pricingService.js`, `billing/entitlementService.js` |
| Add-on modules on standard plans; a module already in the plan is refused (`ALREADY_INCLUDED`) | `pricingService.resolveSelection`, `validators/billingValidators.js` |
| Quotes: request → quote (revisions) → accept → pay online / record offline payment / activate without payment; decline, withdraw, reject, cancel; expiry | `models/Quote.js`, `billing/quoteService.js`, `billing/quoteTerms.js` |
| Per-company contract: agreed price per period, extra modules, limits (-1 unlimited), start and end, notes; guard against cutting below usage; ends by itself | `models/Tenant.js` (`contract`), `services/platformService.js`, `entitlementService` |
| Entitlement history with before/after snapshots, for customer and owner | `models/EntitlementChange.js`, `billing/historyService.js` |
| Warehouse and integration limits (402 `LIMIT_REACHED`); job worker warehouses excluded | `services/warehouseService.js`, `integrations/integrationService.js`, `integrations/tally/tallyService.js` |
| Owner integration health across companies, counts and states only | `integrationService.healthAcrossCompanies` |
| No double charge (order reuse for 24 h, `ALREADY_ACTIVE`, second capture adds a period, stale-order flag) | `billing/billingService.js` |
| Reminder emails and "next payment" use the price book or the contract | `billing/reminderService.js`, `notifications/mail/templates.js` |
| Migration 0005 | `migrations/0005-price-book.js` |
| Owner screens: Quotes, Price book, Integration health tabs; Company details (usage, contract, quotes, payments, history) | `pages/PlatformPage.jsx`, `components/platform/*` |
| Customer screens: Add-ons, Quotes and custom deals, Your agreement, Plan history, warehouse/integration usage bars, "new prices from" banner | `pages/BillingPage.jsx`, `components/billing/*` |
| `FieldGroup` for groups of labelled controls (a `<label>` must not wrap other labels) | `components/ui/index.jsx` |

### Decisions

- **Rupees in the price book, paise in payments.** The book is what people
  edit; payments keep the exact charged amount, as before.
- **A paid period keeps its price version until it ends.** The prices,
  modules and limits of the version it was bought under apply until the
  next payment (renewal or plan change), which is priced from the version
  in force then and records that version. This is §5.7's "running
  subscription keeps its price until renewal". A company that should keep
  an old price longer gets a contract with an agreed price.
- **Contract limits replace, not add to, the plan's.** It is simpler to
  read on both screens ("Warehouses 40" is the number they get) and it
  matches how quotes are written.
- **Quote expiry is computed, not stored.** `effectiveStatus` becomes
  `expired` after `validUntil`; no job is needed, and the owner can revise
  an expired quote back to life.
- **One draft price book at a time.** It avoids two people preparing
  conflicting price lists.
- **Health view shows no error texts.** They can contain the customer's
  item names, order numbers or URLs; the owner sees counts, states and
  times, and calls the company.
- **`paid` and `expired` are not stored quote statuses** (the plan listed
  them). Payment is recorded on the quote (`payment`, `activation`) and it
  moves straight to `active`, which keeps "paid but not active" from
  existing.

## Bugs found and fixed

1. **Double charge on double click / two tabs.** Every checkout created a
   new gateway order, so two could be paid. Now an open order for the same
   selection, amount and price version is reused for 24 hours
   (`reused: true`). A second payment that is still captured adds a
   period. A quote already active refuses checkout (409).
2. **Tally connection over the limit said "unit clash".** The connector
   limit is now checked first.
3. **Circular require** between billingService and reminderService left
   one of them half-loaded at start-up; the reminder service now requires
   billing lazily.
4. **Reminder emails used built-in prices** after a price change. They read
   the current book and the contract now.
5. **Blank owner console** (found in the browser run): in production with
   `PLATFORM_ADMINS` unset, the owner login bounced between `/` and
   `/platform` forever. Home now shows an "add this email to
   PLATFORM_ADMINS" notice.
6. **Duplicate OpenAPI path key**: a second entry for the same path silently
   replaced the first, so one of its operations vanished from the spec. The
   two were merged; the spec test caught it.
7. **Nested labels** in the quote editor, contract form and quote request (a
   `<label>` wrapping checkboxes that have their own labels, which is invalid
   HTML and confuses clicks and screen readers). Replaced with `FieldGroup`.

## Verification

- `npx jest`: **46 suites, 517 tests, all pass** (Stage 9 had 496). New:
  `tests/integration/owner-control.test.js` (16) covering price book
  versions and announcements, owner-only access, add-ons and
  `ALREADY_INCLUDED`, the full quote path with the agreed price reused at
  renewal, expiry/decline/withdraw/reject, offline payment and activation,
  another company not seeing a quote, order reuse and `ALREADY_ACTIVE`, a
  second capture adding a period, contracts (grant, `BELOW_USAGE`, end,
  self-expiry), warehouse and connection limits, health counts with no
  error texts, history snapshots, and migration 0005 re-run safety.
  `tests/unit/pricing.test.js` gained add-on and price-version cases
  (11). The existing `billing.test.js` covers the `payment.failed` webhook.
- Lint: backend 0 errors, 4 older warnings; frontend 0 errors, 3 older
  warnings. `vite build` passes.
- OpenAPI: 190 paths (169 in Stage 9), every route documented (the spec test
  enforces it).
- Browser run (production build, staging mode, fresh seeded database),
  scripted with Playwright, two logins side by side:
  - customer (Aqualine, Growth): the Starter add-ons list marks "In Starter
    already: Inventory core, Purchasing, Sales & invoicing, Stock
    transfers"; asking for 40 warehouses and 15 integrations yearly gave
    "Request Q/2026-27/00001 sent";
  - owner: the request appeared under Quotes; the editor showed list price
    ₹39,990/year and "5% above list" for ₹42,000; "Quote sent";
  - customer: "Quote accepted"; the payment dialog showed the quote; paying
    gave "Payment received - invoice SF/2026-27/00005"; Billing then showed
    "Your agreement with StockFlow (Q/2026-27/00001) · ₹42,000 per year +
    GST · until 14 Nov 2027", usage Warehouses 3 / 40, Integrations 1 / 15,
    and the history entry "Quote activated";
  - owner: New draft → Starter ₹1,499 → ₹1,599 → Save → Publish. The dialog
    listed the change and "New sign-ups and the 1 company on trial get these
    prices and limits straight away. Paying companies keep what they bought
    until renewal: 1 on Starter, 1 on Growth, 1 on Enterprise. 1 on an agreed
    contract price keep that price." → "v2 is now in force";
  - owner: Integration health and Company details (usage table against
    limits, "price list v2" for a Free company) loaded without errors.
  - No console errors on either page.

## Migrations

`0005-price-book` (backup first). It saves the built-in list as version 1
(in force from the start of time, so no price changes) and pins every active
paid subscription that has no `priceVersion` to version 1. Re-running finds
nothing to do. Tested in `owner-control.test.js`. `quotes` and
`entitlementChanges` need no migration; `tenant.contract` is empty until set.

## Known limits

- Renewal reminders still go by email only; WhatsApp reminders from
  StockFlow to its customers are not built (unchanged from Stage 8).
- No automatic recurring debit (Razorpay Subscriptions / UPI AutoPay) and no
  refunds from the Platform page; both unchanged.
- A contract's agreed price is charged on online renewal only for the same
  package; changing the package online leaves the contract's limits running
  but charges list prices. The owner should end or edit the contract when
  that happens (history shows it).
- The history keeps changes from Stage 10 on. Earlier plan changes are only in
  payments and the owner activity log.
- Price book drafts can't add new modules or plans (the code must know what a
  module unlocks); they change prices, limits and which modules a plan has.

## Carried to Stage 11

- The main frontend chunk is now 720 kB; split it by route.
- The seven older lint warnings (4 backend, 3 frontend).
- The other leftovers listed in the earlier reports.
