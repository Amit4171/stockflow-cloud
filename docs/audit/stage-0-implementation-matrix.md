# StockFlow Cloud – Stage 0: Audit and Baseline

| | |
|---|---|
| Repository | `stockflow-cloud` (the only project being changed; the original `stockflow` submission repo is untouched) |
| Audited at | commit `ee39757`, 13 Nov 2026 |
| Audited by | reading every backend and frontend source file, running tests, build and `npm audit`, plus earlier hands-on use of every screen in a browser |

---

## 1. Baseline results (actually executed)

| Check | Command | Result |
|---|---|---|
| Automated tests | `npx jest --runInBand` | **16 of 16 suites passed, 153 of 153 tests passed** (run 3 times today, same result) |
| Code coverage | `npx jest --coverage` | Statements **87.04%**, branches **71.49%**, functions **85.63%**, lines **91.01%** |
| Frontend production build | `npm run build` | **Passed** (built in about 5 seconds, no warnings that block it) |
| Server start | production mode, in-memory DB | **Starts**, seeds demo data, serves the API and the built frontend |
| Dependency security | `npm audit` | ⚠️ **1 high** in production code: `nodemailer 7.0.13` (SMTP/header injection advisories, fixed in 10.x). 1 moderate in test-only code (`deepmerge` via Jest). Not fixed yet – planned for Stage 1. |
| Real external services | – | **Never tested with live Razorpay keys or a real SMTP server.** Both have only been exercised with the built-in test gateway and the email log. |

Two non-destructive housekeeping commits were made during Stage 0 at the owner's request:

1. `d4f634e`: `client/` was renamed to `frontend/` and `server/` to `backend/`. Scripts, paths, tests and docs were updated to match.
2. `ee39757`: header comments were added to all 151 source files, plus a README in every main folder.

Neither commit changed any behaviour. The tests and the build pass after each one.

---

## 2. Status labels

| # | Label | Meaning |
|---|---|---|
| 1 | ✅ **Completed and verified** | Backend + frontend + passing automated tests + checked in the browser |
| 2 | 🧪 **Implemented, needs testing** | The code is complete, but it has not been run against the real thing (live gateway, real mail server, real load) |
| 3 | 🟡 **Partially implemented** | Works, but parts the specification requires are missing |
| 4 | 🖥️ **UI only / mock** | A screen or mock exists without the real backend behaviour |
| 5 | ❌ **Not implemented** | No code |
| 6 | 🔒 **Requires external approval** | It can't go live until a third party (Shopify, Amazon, Flipkart, Meta, Razorpay, Tally) approves an account, an app or templates |

---

## 3. Summary

| Area | ✅ | 🧪 | 🟡 | 🖥️ | ❌ | 🔒 |
|---|---|---|---|---|---|---|
| Existing modules (15, §4.1–4.15) | 15 | 2 of these have live parts untested (Razorpay, SMTP) | 0 | 0 | 0 | 1 (Razorpay KYC) |
| Platform plumbing (8 rows, §4.16) | 2 | 0 | 1 | 0 | 5 | 0 |
| Inventory ledger requirements (§5.2, 15 rows) | 6 | 0 | 3 | 0 | 6 | 0 |
| Multi-channel engine (§5.3, 13 components) | 0 | 0 | 2 | 0 | 11 | 0 |
| Integrations (§5.4, 5 platforms) | 0 | 0 | 0 | 0 | 5 | 4 (all except Tally) |
| Organisation hierarchy (§5.5, 9 rows) | 1 | 0 | 2 | 0 | 6 | 0 |
| Job Work and advanced warehouse (§5.6, 17 features) | 0 | 0 | 0 | 0 | 17 | 0 |
| Hybrid billing and owner control (§5.7, 12 rows) | 3 | 0 | 4 | 0 | 5 | 0 |
| Integration Control Centre (§5.8) | 0 | 0 | 0 | 0 | 2 | 0 |
| AI features (§5.9, 8 rows) | 0 | 0 | 1 | 0 | 7 | 0 |

**In plain words:**
- **The core operations are solid and tested.** Stock, purchasing, sales, transfers, manufacturing, reports, roles, isolation between companies and subscription billing all work.
- **The stock engine is the strongest part.** It already does atomic updates, transactions, a ledger, reservations and concurrency protection.
- **Most of the new specification is not built yet:**
  - warehouses as separate stock locations;
  - blocked, safety and channel stock;
  - the integration engine and all five integrations;
  - brands;
  - Job Work;
  - advanced warehouse features;
  - owner approval of modules;
  - configurable prices;
  - the Integration Control Centre;
  - AI.

---

## 4. Existing modules – repository matrix

**Path prefixes:**
- **B** = `backend/src/`
- **F** = `frontend/src/`
- **T** = `tests/`

**"Decision"** says whether to *reuse* the code as it is, *modify* (extend) it, or *create* new code.

### 4.1 Authentication (JWT)
| | |
|---|---|
| Existing implementation | Sign-up creates a company on a 14-day trial with the person as admin. Login returns a JWT (8 hours). `/auth/me` returns user, company and subscription. The user and their role are re-read from the database on every request, so disabling a user takes effect immediately. |
| Frontend | F `pages/LoginPage.jsx`, `features/auth/authApi.js`, `features/auth/authSlice.js`, `hooks/useSession.js`, `services/api.js` |
| Backend | B `controllers/authController.js`, `services/authService.js`, `middleware/auth.js`, `validators/authValidators.js` |
| Models | `User`, `Tenant` |
| APIs | `POST /auth/register`, `POST /auth/login`, `GET /auth/me` |
| Business logic | bcrypt hashing. An email is unique across all companies. Inactive users are blocked. The welcome email is logged. |
| Permissions | Public: register and login (rate-limited to 30 per 15 minutes). `/me` needs a token. |
| Tests | T `integration/auth.test.js` (8), `integration/security.test.js` (9) |
| Status | ✅ Completed and verified |
| Missing | Change password, forgot/reset password, forced change of temporary passwords, email verification, 2FA for platform admins, ending all sessions after a password change |
| Security risks | The token is stored in `localStorage`, so any XSS bug could steal it. Tokens can't be revoked before they expire. Temporary passwords are sent by email, but no screen exists to change them. |
| Decision | **Modify.** Add password change/reset with `passwordChangedAt` so older tokens stop working. |

### 4.2 Role-based access control
| | |
|---|---|
| Existing implementation | 4 fixed roles (admin, manager, operator, viewer) × 14 permissions. Users are restricted to their assigned units. The frontend hides actions the user can't take, and the backend enforces the same rules. |
| Frontend | F `utils/permissions.js`, `App.jsx` (route guards), `layouts/AppLayout.jsx` (menu) |
| Backend | B `config/permissions.js`, `middleware/auth.js` (`authorize`), `services/accessService.js` |
| Models | `User.role`, `User.units` |
| Tests | T `integration/security.test.js`, `unit/access.test.js` (5) |
| Status | ✅ Completed and verified |
| Missing | Brand-level and warehouse-level permissions. Custom roles. Platform staff roles (support, finance). |
| Security risks | Low today. Risk rises when brands and warehouses arrive unless `accessService` is extended in the same way. |
| Decision | **Modify** (extend scopes; don't replace) |

### 4.3 Multi-tenant foundation
| | |
|---|---|
| Existing implementation | Shared database. The `tenantScope` Mongoose plugin adds a tenant filter to every find, update, delete and aggregate, stamps the tenant on every insert, and **throws an error if no tenant context is set**. Cross-company code must explicitly call `runAsSystem()`. |
| Backend | B `models/plugins/tenantScope.js`, `security/tenantContext.js`, `middleware/auth.js` |
| Tests | T `integration/tenancy.test.js` (4), `billing.test.js` ("one company cannot complete another company's order") |
| Status | ✅ Completed and verified |
| Missing | Parent organisation → brand hierarchy |
| Security risks | `bulkWrite` and raw `Model.collection` calls are **not** covered by the plugin. None exist today; future code must not use them without a tenant filter. `$lookup` inside aggregations isn't filtered, but today it only joins by `_id`. |
| Decision | **Reuse.** This is the base for everything else. |

### 4.4 Business units
| | |
|---|---|
| Existing implementation | Units have a code (used as the prefix on item and document numbers), a name, a type (trading / manufacturing / mixed), an address and an active flag. The plan limits how many units a company can create. |
| Frontend | F `pages/UnitsPage.jsx`, `components/UnitSelect.jsx`, unit switcher in `layouts/AppLayout.jsx` |
| Backend | B `services/unitService.js`, `controllers/unitController.js`, `validators/masterValidators.js` |
| Models | `BusinessUnit` |
| APIs | `GET/POST /units`, `GET/PATCH /units/:id`, `GET /units/:id/members` |
| Permissions | List: everyone (only their own units). Create, update, members: `units:manage` (admin). |
| Tests | Covered across tenancy, security and billing (limits) tests |
| Status | ✅ Completed and verified |
| Missing | **A unit is also the stock location today. There is no separate Warehouse or Store, and no Brand.** |
| Decision | **Modify.** The unit stays; warehouses are added beneath it (see §6, decision D1). |

### 4.5 Products and catalogue
| | |
|---|---|
| Existing implementation | **Items belong to one unit.** Codes are created automatically (e.g. `U1-RM001`) and can't be duplicated, even with 20 simultaneous creates. A `catalogKey` links the same item across units. Each item has a type, category, unit of measure (UOM) and reorder level/quantity. |
| Frontend | F `pages/ProductsPage.jsx`, `features/catalog/catalogApi.js` |
| Backend | B `services/productService.js`, `controllers/productController.js` |
| Models | `Product` |
| APIs | `GET/POST /products`, `GET/PATCH /products/:id`, `GET /products/:id/equivalents` |
| Permissions | Read: all. Write: `products:write` (admin, manager). |
| Tests | T `integration/products.test.js` (9) |
| Status | ✅ Completed and verified |
| Missing | Company- or brand-level SKU master, barcode, HSN code, batch/serial flags, images, custom fields, Excel import, marketplace SKU mapping |
| Decision | **Modify.** Needs an architectural decision (§6, D2). |

### 4.6 Inventory engine and movement ledger
| | |
|---|---|
| Existing implementation | `inventoryService` is the **only** code that changes stock. Each change is one conditional atomic update (the stock check happens inside the database update itself) plus one append-only ledger row, inside the caller's transaction. Stock can't go negative: there is a `min: 0` rule plus the conditional update. Cost is a moving average. Stock can be reserved, released and consumed. |
| Frontend | F `pages/InventoryPage.jsx`, `features/inventory/inventoryApi.js` |
| Backend | B `inventory/inventoryService.js`, `inventory/stockService.js`, `controllers/inventoryController.js`, `utils/transaction.js` |
| Models | `Inventory` (unit, product, quantity, reserved, avgCost), `StockMovement` (10 types, signed quantity, balanceAfter, reference, user, time) |
| APIs | `GET /inventory`, `/inventory/low-stock`, `/inventory/movements`, `POST /inventory/adjust` |
| Permissions | Read: all, within their units. Adjust: `inventory:adjust`. |
| Tests | T `integration/inventory.test.js` (10, including "concurrent withdrawals never oversell"), `unit/calculations.test.js` (9) |
| Status | ✅ Completed and verified, **for what it covers.** It does not yet meet the full ledger specification (§5.2). |
| Missing | Warehouse dimension; blocked, safety, in-transit and channel quantities; 8 movement types; a controlled negative-stock exception; protection against processing the same external event twice |
| Security risks | None found. Concurrency is tested. |
| Decision | **Modify carefully.** Extend this service; never replace it. |

### 4.7 Purchasing and goods receipts
| | |
|---|---|
| Existing implementation | Purchase order statuses: open → partially received → received → closed, or cancelled. A goods receipt (GRN) can be raised against a PO or directly. Receiving more than ordered is blocked, even with two simultaneous receipts. Each receipt updates the item's cost. |
| Frontend | F `pages/PurchasesPage.jsx`, `pages/PartnersPage.jsx` (suppliers), `features/purchasing/purchasingApi.js` |
| Backend | B `services/purchaseService.js`, `services/receiptService.js`, `services/partnerService.js`, `controllers/purchaseController.js`, `controllers/partnerController.js` |
| Models | `Supplier`, `PurchaseOrder`, `MaterialReceipt` |
| APIs | `/suppliers` (4), `/purchases` (5), `/receipts` (2) |
| Permissions | Purchasing plan module. `purchases:write` and `receipts:write` (admin, manager, operator). |
| Tests | T `integration/purchasing.test.js` (9, including partial and simultaneous receipts) |
| Status | ✅ Completed and verified |
| Missing | Receiving into a chosen warehouse, rejected or damaged quantity at receipt, purchase returns, approval of purchase requests, supplier GSTIN and state |
| Decision | **Modify** |

### 4.8 Sales and invoices
| | |
|---|---|
| Existing implementation | Sales order statuses: confirmed → dispatched (stock leaves) → invoiced, or cancelled. One invoice per order, enforced by a unique index and a concurrency test. Invoices can be marked paid and printed. The Free plan has a monthly invoice cap. |
| Frontend | F `pages/SalesPage.jsx`, `pages/PartnersPage.jsx` (customers), `features/sales/salesApi.js` |
| Backend | B `services/salesService.js`, `controllers/salesController.js` |
| Models | `Customer`, `SalesOrder`, `Invoice` |
| APIs | `/customers` (4), `/sales` (6), `/invoices` (3) |
| Permissions | Sales plan module. `sales:write`; `invoices:write` (admin, manager). |
| Tests | T `integration/sales.test.js` (8) |
| Status | ✅ Completed and verified |
| Missing | **No stock is reserved when an order is confirmed** (stock only checks out at dispatch, so two orders can promise the same stock). Missing: one tax rate per invoice with no CGST/SGST/IGST split, no HSN, no customer GSTIN/state, no returns or credit notes, no sales channel field (needed for marketplace orders) |
| Decision | **Modify** |

### 4.9 Transfers
| | |
|---|---|
| Existing implementation | Statuses: pending → in transit → received, or cancelled (stock returns to the source). Each step runs in one transaction. Receiving twice is blocked, even when two requests arrive at once. |
| Frontend | F `pages/TransfersPage.jsx`, `features/transfers/transfersApi.js` |
| Backend | B `services/transferService.js`, `controllers/transferController.js` |
| Models | `StockTransfer` (with status history) |
| APIs | `/transfers` (6) |
| Permissions | Transfers plan module. `transfers:write`. Must have access to the source and destination units. |
| Tests | T `integration/transfers.test.js` (11) |
| Status | ✅ Completed and verified |
| Missing | Transfers between warehouses inside one unit. Partial receipt with a reason for the shortage. In-transit stock is only a document status, not a stock quantity. |
| Decision | **Modify** |

### 4.10 Manufacturing and BOM
| | |
|---|---|
| Existing implementation | BOMs are versioned and circular recipes are detected. Production statuses: planned → in progress (materials reserved, all-or-nothing) → completed (materials consumed, output costed at actual cost; partial output releases the rest), or cancelled. |
| Frontend | F `pages/ManufacturingPage.jsx`, `features/manufacturing/manufacturingApi.js` |
| Backend | B `services/bomService.js`, `services/productionService.js`, `controllers/manufacturingController.js` |
| Models | `BillOfMaterials`, `ProductionOrder` |
| APIs | `/bom` (4), `/production` (6) |
| Permissions | Manufacturing plan module. `bom:write`, `production:write`. |
| Tests | T `integration/manufacturing.test.js` (13), `integration/business-scenario.test.js` (1, full flow) |
| Status | ✅ Completed and verified |
| Missing | Scrap and wastage, routing (operations and work centres), **Job Work** |
| Decision | **Reuse.** Add scrap. Job Work is a new module. |

### 4.11 Reports and dashboard
| | |
|---|---|
| Existing implementation | Dashboard plus 5 reports (stock valuation, movements, manufacturing, purchases, sales). Data can be filtered by unit and combined for permitted users. CSV export on 2 reports. Charts. |
| Frontend | F `pages/DashboardPage.jsx`, `pages/ReportsPage.jsx`, `features/reports/reportsApi.js` |
| Backend | B `services/reportService.js`, `controllers/reportController.js` |
| APIs | `GET /dashboard`, `/reports/{stock,movements,manufacturing,purchases,sales}` |
| Permissions | Read for everyone in their own units. Some reports are limited by plan module. |
| Tests | Indirect only (the business scenario test). **There is no dedicated reports test file.** |
| Status | ✅ Completed and verified (manually) |
| Missing | Brand-, warehouse- and channel-level views, organisation-wide dashboard, Excel/PDF export, saved and scheduled reports |
| Decision | **Modify.** Add report tests in Stage 1. |

### 4.12 Audit logs
| | |
|---|---|
| Existing implementation | Every business action by a customer user is recorded: who, what, unit, summary and time. |
| Frontend | F `pages/AuditLogPage.jsx` |
| Backend | B `services/auditService.js`, `models/AuditLog.js`, the handler in `controllers/reportController.js` |
| APIs | `GET /audit-logs` |
| Permissions | `audit:read` (admin, manager) |
| Tests | T `integration/security.test.js` ("audit log records who did what"), `tenancy.test.js` |
| Status | ✅ Completed and verified |
| Missing | **Platform-owner actions are not recorded** (suspend, extend trial, record payment, add customer). No integration or system actor. No export. |
| Decision | **Modify** |

### 4.13 Subscription plans and billing
| | |
|---|---|
| Existing implementation | Plans: Free, Starter, Growth, Pro, plus a Custom plan (pick modules and extra units). Monthly or yearly (yearly = 10 months' price). Lifecycle: 14-day trial → 7-day grace → read-only. Upgrades get credit for unused days; downgrades take effect at renewal. Prices are calculated on the server only. Bills include CGST+SGST or IGST. Razorpay order, signature and webhook handling with duplicate protection. Limits: units, users and invoices per month. |
| Frontend | F `pages/BillingPage.jsx`, `components/billing/*`, `utils/plans.js`, `features/billing/billingApi.js` |
| Backend | B `config/pricing.js`, `billing/pricingService.js`, `billing/entitlementService.js`, `billing/billingService.js`, `billing/payments/*`, `controllers/billingController.js`, `validators/billingValidators.js` |
| Models | `Tenant.subscription`, `BillingPayment`, `WebhookEvent` |
| APIs | `/billing/*` (9 routes plus the webhook) |
| Permissions | Viewing: all users. Buying and changing: `billing:manage` (admin), rate-limited. |
| Tests | T `integration/billing.test.js` (24), `unit/pricing.test.js` (6) |
| Status | ✅ Completed and verified **with the test gateway.** 🧪 **Live Razorpay has never been tested.** 🔒 Going live needs Razorpay KYC. |
| Missing | Plans and prices are **written in code** (`config/pricing.js`), with no database or owner screen. There are no add-ons except extra units. Missing: owner approval, quotes, custom contracts, per-customer limits or prices, entitlement history, connector and warehouse limits. GST is always added at 18%. There is **no automated test for the `payment.failed` webhook** (the code handles it). |
| Security risks | `ALLOW_MOCK_PAYMENTS=true` turns on free test payments even in production. It must never be set on the real server. |
| Decision | **Modify.** Keep the price calculation, GST and payment checks; move the price list into the database (Stage 8). |

### 4.14 Platform administration (owner console)
| | |
|---|---|
| Existing implementation | Separate owner login. All customers grouped by what needs attention. MRR/ARR. Add customer (with a login email). Record bank payments. Extend trials. Suspend or reactivate. Reminder emails and an email log. |
| Frontend | F `pages/PlatformPage.jsx`, `features/billing/billingApi.js` |
| Backend | B `services/platformService.js`, `controllers/billingController.js` (`platform.*`), `billing/reminderService.js`, `jobs/reminderJob.js`, `notifications/mail/*` |
| APIs | `/platform/*` (11 routes) |
| Permissions | `requirePlatformAdmin`: the email must be listed in `PLATFORM_ADMINS` |
| Tests | T `billing.test.js` (platform part), `reminders.test.js` (12), `unit/reminderJob.test.js` (2) |
| Status | ✅ Completed and verified. 🧪 **Sending email through a real mail server has never been tested.** |
| Missing | Owner audit log, 2FA, staff roles, module approval queue, integration health view, support access |
| Security risks | Owner access is a single factor (password only), and owner actions aren't recorded |
| Decision | **Modify** |

### 4.15 Users (customer admin)
| | |
|---|---|
| Existing implementation | Add users (within plan limits), set role and units, deactivate. Admins can't lock themselves out. |
| Frontend | F `pages/UsersPage.jsx` |
| Backend | B `services/userService.js`, `controllers/userController.js` |
| Tests | T `security.test.js`, `billing.test.js` (limits) |
| Status | ✅ Completed and verified |
| Missing | Invite by email link, password reset by admin, brand and warehouse scopes |
| Decision | **Modify** |

### 4.16 Platform plumbing
| Item | Status | Notes |
|---|---|---|
| API docs (Swagger at `/api/docs`) | ✅ | Hand-maintained; must be updated in every stage |
| Health endpoint and graceful shutdown | ✅ | |
| Real database | 🟡 | Works with `MONGO_URI`; there is no hosted database yet |
| Database migrations | ❌ | Needed **before** Stage 2 changes any schema |
| Staging and production environments, CI/CD, rollback | ❌ | |
| Error reporting (Sentry), uptime alerts, metrics | ❌ | |
| Backups and restore test | ❌ | |
| Incident procedure | ❌ | |

---

## 5. Specification requirements – status

### 5.1 Core architecture decisions (spec §5)
| Requirement | Status | Notes |
|---|---|---|
| A. StockFlow is the stock master | 🟡 | True inside StockFlow today. No outside system exists yet that could overwrite stock. |
| B. Multiple warehouses | ❌ | The unit is the only location (decision D1) |
| C. Two-way sync | ❌ | |
| D. Webhooks, queues, retry, dedupe, reconciliation | ❌ | Patterns to reuse: `WebhookEvent` (dedupe), `EmailLog` unique key (at most once), `reminderJob` (catch-up timer) |

### 5.2 Inventory ledger (spec §6)
| Requirement | Status | Notes |
|---|---|---|
| Physical stock | ✅ | `Inventory.quantity` |
| Reserved stock | ✅ | `Inventory.reserved`, used by production. **Sales doesn't reserve yet.** |
| Available = physical − reserved − blocked | 🟡 | `available` = quantity − reserved; blocked is missing |
| Blocked stock | ❌ | |
| Safety stock | ❌ | Only `reorderLevel` on the item |
| In-transit stock | 🟡 | A transfer document status only, not a quantity |
| Channel allocation | ❌ | |
| Types: opening, purchase receipt, sales dispatch, adjustment, production consumption, finished goods receipt, transfer | ✅ | `OPENING`, `PURCHASE_RECEIPT`, `SALES_DISPATCH`, `ADJUSTMENT_IN/OUT`, `PRODUCTION_CONSUMPTION/OUTPUT`, `TRANSFER_OUT/IN/RETURN` |
| Types: marketplace order, offline sale, warehouse issue, return, damage, scrap, job work issue, job work return | ❌ | 8 new types |
| Each movement has tenant, product, warehouse, quantity, type, reference, actor, time, audit info | 🟡 | All present **except warehouse**. The actor is a user only, with no system or integration actor. |
| No negative stock | ✅ | Enforced in the database |
| Controlled negative-stock exception | ❌ | Should be off by default and allowed per company only |
| Transactions for multi-record operations | ✅ | `runInTransaction` |
| Concurrency safe | ✅ | Tested |
| Same marketplace order never processed twice | ❌ | No external orders yet; the dedupe pattern exists for payments |

### 5.3 Multi-channel engine (spec §7)
| Component | Status |
|---|---|
| Connection registry | ❌ |
| Credential storage (encrypted) | ❌ |
| Product/SKU mapping | ❌ |
| Warehouse mapping | ❌ |
| Channel allocation | ❌ |
| Event processing | ❌ |
| Background job queue | 🟡 Only a reminder timer, no general queue |
| Retry and backoff | ❌ |
| Idempotency | 🟡 Payments only |
| Sync logs | ❌ |
| Error handling with statuses (pending, processing, successful, failed, retry scheduled, needs customer action) | ❌ |
| Reconciliation | ❌ |
| Health monitoring | ❌ |

### 5.4 Integrations (spec §8)

Facts were checked against current public sources in November 2026. The requirements of each platform will be re-checked against its official docs at the start of its stage.

| Platform | Status | What the platform requires |
|---|---|---|
| **Shopify** | ❌ 🔒 | A Shopify Partner account. A public app is needed to serve many merchants. New public apps must use the **GraphQL Admin API only**, OAuth straight after install, session tokens, the 3 mandatory privacy webhooks, minimal scopes and HTTPS. **Charges for the app must go through Shopify's own billing**, not Razorpay. Protected customer data access must be requested before submission. Review takes about 1–3 weeks; since November 2026, only one new app can be in review at a time. ([5](https://luseri.com/shopify-app-review-process), [1](https://eseospace.com/blog/shopify-app-store-approval/)) |
| **TallyPrime** | ❌ | No approval needed. TallyPrime runs a local XML-over-HTTP server (default port 9000) for importing and exporting masters and vouchers. ([1](https://perimattic.com/products/erpplugs/learn/tally-api-integration/)) The bridge must connect **outbound** to StockFlow and never expose port 9000 to the internet. ⚠️ Earlier you said "StockFlow does not offer Tally integration"; this specification reverses that. |
| **Amazon SP-API** | ❌ 🔒 | Developer registration in the Solution Provider Portal with ID and video verification. A public developer needs a public HTTPS website with a privacy policy and terms. Standard review takes about 1–2 weeks. **Buyer names and addresses (PII) need restricted roles with a 3-stage security review.** ([1](https://verapli.com/guides/amazon/selling-partner-api)) Until the app is listed in the Appstore, it is capped at 25 seller authorisations. Client secrets must be rotated every 180 days. ([3](https://ecomsellertool.com/glossary/sp-api)) |
| **Flipkart** | ❌ 🔒 | To serve many sellers: register on the Partner Dashboard as an API Partner; Flipkart verifies within about 72 hours. Uses the OAuth authorisation-code flow. **Sharing a seller's self-access keys with a third party is forbidden**, so we can't ask customers for their own keys. ([2](https://flipkart.github.io/fk-api-platform-docs/docs/intro)) |
| **WhatsApp (Meta Cloud API)** | ❌ 🔒 | Needs a Meta Business account, business verification, a phone number not already used on WhatsApp, and pre-approved templates. Pricing is per message; since 1 October 2026 service replies are also charged after 1,000 free per month. ([5](https://sendseven.com/en/blog/whatsapp-business-api-complete-guide-2026), [2](https://www.intelliconcierge.com/whatsapp-api)) Must decide: become a Meta Tech Provider (embedded sign-up) or use a BSP. |

### 5.5 Organisation hierarchy (spec §9)
| Requirement | Status |
|---|---|
| Parent organisation | 🟡 The tenant can act as the parent |
| Brands | ❌ |
| Business units | ✅ (counted in §4) |
| Warehouses | ❌ |
| Stores and branches | 🟡 A unit with type "trading" works as a store; there is no separate type |
| Brand catalogues and SKU mapping | ❌ |
| Brand reports, organisation dashboard | ❌ |
| Brand-level permissions | ❌ |
| Inter-brand transfers | ❌ |

### 5.6 Job Work and advanced warehouse (spec §10)
| Feature | Status |
|---|---|
| Job workers, job work orders, material issue, delivery challan, partial returns, scrap/wastage, finished receipt, reconciliation, costing, history | ❌ (10 items) |
| Bins, putaway, picking, packing, barcode scanning, stock counting, batch/serial | ❌ (7 items) |

### 5.7 Hybrid billing and owner control (spec §11, §13)
| Requirement | Status |
|---|---|
| Standard plans | ✅ |
| Prices calculated on the server, GST, monthly/yearly | ✅ |
| Plan + add-ons | 🟡 Extra units only |
| Custom module packages | 🟡 Self-service only |
| Usage limits | 🟡 Units, users, invoices only |
| Prices configurable by the owner (database + screen) | ❌ Written in code |
| Free / Starter / Growth / Business / Enterprise names | 🟡 Today: Free / Starter / Growth / Pro / Custom |
| Workflow: request → review → quote → accept → pay → activate | ❌ |
| Owner controls approval, final price, limits, warehouses, connectors, contracts | ❌ |
| No double charge for modules already included | ❌ (comes with add-ons) |
| Entitlement history and billing audit | ❌ |
| Turning a module off keeps its data | ✅ Data is never deleted; access is blocked (402) |

### 5.8 Integration Control Centre (spec §12)
| Requirement | Status |
|---|---|
| Customer screen (connections, last sync, failures, mapping errors, mismatches, retry, reconciliation) | ❌ |
| Owner health view across companies (without showing customer data) | ❌ |

### 5.9 AI (spec §14)
| Feature | Status |
|---|---|
| Low-stock alerts | 🟡 A rule-based list exists (reorder level), with no AI |
| Forecasting, reorder suggestions, slow-moving stock, unusual movement alerts, sales summaries, sync-issue explanations, questions in plain language | ❌ (7 items) |

### 5.10 Security and reliability audit (spec §15)
| Area | Finding | Risk | Fix in |
|---|---|---|---|
| Tenant isolation | Enforced in the database layer and tested | Low (watch `bulkWrite` and raw collection calls) | – |
| RBAC | Enforced on the server and tested | Low | Stage 2/7 extend |
| API authentication | JWT for 8 hours; the user is re-checked on every request | Medium: no revocation, token stored in `localStorage` | Stage 1 |
| Input validation | Zod on every write route | Low | – |
| Rate limits | Only login/sign-up and payments | Medium: no general API limit | Stage 1 |
| Secrets | `.env` is git-ignored; production refuses to start without `JWT_SECRET` | Low | – |
| Webhook signatures | Razorpay: raw body, HMAC, constant-time compare, dedupe | Low | – |
| Payment verification | Amount set by the server; signature and capture checked | Low; live gateway untested | Stage 10 |
| Transactions | Used for every multi-record stock change | Low | – |
| Aggregations | Tenant `$match` added automatically | Low | – |
| Background jobs | Reminder job only; at most one email per period | Low | Stage 3 (queue) |
| File access and exports | No uploads yet. CSV export happens in the browser and isn't protected against spreadsheet formula injection. | Low → Medium when imports arrive | Stage 1 |
| Audit logging | Customer actions yes; owner actions no | Medium | Stage 1 |
| Security headers | Helmet is on, but **content security policy and frame protection are off** (they were turned off so previews work) | Medium in production | Stage 1 |
| CORS | **All origins are allowed when `CORS_ORIGIN` is empty** | Medium in production | Stage 1 (production requires it) |
| Dependencies | nodemailer high advisory | Medium | Stage 1 |
| Test payments | `ALLOW_MOCK_PAYMENTS=true` would allow free plans in production | High if set by mistake | Stage 1 (block in production unless staging) |
| Environments, CI/CD, monitoring, backups, restore test, incidents, rollback | None exist | High before launch | Stage 1 + 10 |

### 5.11 Spec test scenarios (spec §16)
| Scenario | Covered today? |
|---|---|
| Simultaneous sales / withdrawals | ✅ `inventory.test.js`, `sales.test.js` (invoice once) |
| Reservation conflicts | ✅ `manufacturing.test.js` ("reserved stock cannot be sold elsewhere") |
| Partial goods receipts | ✅ `purchasing.test.js` |
| Another company tries to access stock | ✅ `tenancy.test.js` |
| Failed payment webhook | ❌ Code exists, no test (add in Stage 1) |
| Partial production returns | 🟡 Partial *output* is tested; returning materials to stock is not a feature yet |
| Warehouse issue → marketplace update → order arrives → duplicate webhook → deducted once → cancel → restore → integration fails → retry | ❌ Built and tested in Stages 2–4 |

---

## 6. Decisions I need from you before Stage 2

These change how stock is stored, so I won't make them alone.

| # | Decision | My recommendation | Why |
|---|---|---|---|
| **D1** | Where does stock live? | Add a **Warehouse** model under each business unit. Every existing unit gets one default warehouse automatically, and all its current stock moves there through a one-time migration that is tested and can be undone. | Keeps all current data and code working; a unit can then have many warehouses |
| **D2** | Where do items (SKUs) live? | Keep items per unit for now, and add a **company-level SKU** that links them (built on the `catalogKey` that already exists). Marketplace listings map to that SKU. | Moving items to the company level would rewrite item codes and every document. Linking is safer and backward compatible. |
| **D3** | Job queue technology | A **MongoDB-backed queue** at first (no new server to pay for), behind a small interface so it can move to Redis/BullMQ later | Keeps the hosting cost near today's |
| **D4** | Should sales orders reserve stock when confirmed? | **Yes.** It's required for marketplace orders and stops two orders promising the same stock. | It changes current behaviour, so it needs your OK |
| **D5** | Tally | Confirm we now build the Tally Bridge (this reverses your earlier decision) | |
| **D6** | Shopify billing rule | A public Shopify app must charge through Shopify billing. Options: (a) Shopify connector free inside StockFlow plans; (b) a small Shopify-billed fee. | Avoids rejection from the Shopify App Store |
| **D7** | Plan names | Rename Pro → Business and Custom → Enterprise? Prices stay the same until you change them. | |

---

## 7. Stage plan

| Stage | Content | Depends on you for |
|---|---|---|
| **0** ✅ | This audit; folder rename; comments | – |
| **1** | **Stabilise:** password change/reset; owner audit log; production-safe security headers, CORS and mock-payment block; general rate limit; nodemailer upgrade; CSV formula protection; migration framework (`scripts/migrate.js`); report tests and `payment.failed` test; staging/production configs (`deploy/`); backup script; Sentry hook (needs a DSN) | Sentry account (optional) |
| **2** | **Ledger and warehouses:** Warehouse model and migration (D1); company-level SKU (D2); blocked, safety and in-transit quantities; 8 new movement types; a negative-stock exception setting; sales reservation (D4); warehouse permissions; consolidated reports | D1, D2, D4 |
| **3** | **Integration engine and Control Centre:** connection registry, encrypted credentials, SKU and warehouse mapping, channel allocation, queue (D3), retry with backoff, idempotency, sync logs and statuses, reconciliation, customer and owner screens | D3 |
| **4** | **Shopify** | Partner account, D6 |
| **5** | **Tally Local Bridge** (`tally-bridge/` folder) | D5; a Windows code-signing certificate (recommended) |
| **6** | **Amazon, then Flipkart** | Developer registrations (start early: approvals take weeks) |
| **7** | **Job Work and multi-brand** | – |
| **8** | **Configurable plans, add-ons, owner approval workflow, quotes, entitlement history** | Final prices, D7 |
| **9** | **Migration centre (Excel import), onboarding, advanced reports, WhatsApp, AI assistant** | Meta verification; choice of AI provider |
| **10** | **Production readiness:** live Razorpay test, load test, restore drill, incident and rollback runbooks, launch | Razorpay KYC, hosting, domain |

Note: the earlier plan did subscriptions first. This plan follows **your new order** (subscriptions in Stage 8). If you sell before Stage 8, today's billing already works.

---

## 8. Stage 0 completion report

1. **Features completed:** audit and implementation matrix. Folder rename (`frontend/`, `backend/`). Header comments on all 151 source files. READMEs in `backend/`, `frontend/`, `tests/`, `docs/`, `scripts/`, `deploy/`.
2. **Existing files reused:** everything. No logic was changed.
3. **Files created:**
   - `docs/audit/stage-0-implementation-matrix.md`
   - `backend/README.md`, `frontend/README.md`, `tests/README.md`, `docs/README.md`
   - `scripts/README.md`, `deploy/README.md`
4. **Files modified:**
   - Paths: root `package.json`, `package-lock.json`, `backend/package.json`, `frontend/package.json`, `jest.config.js`, `.gitignore`, `backend/src/app.js` (built-frontend path), `backend/.env.example` (one comment), test imports, `README.md`, `docs/*.md`
   - Comment lines added at the top of 151 source files; one duplicate comment removed in `inventoryService.js`
5. **Database changes:** none.
6. **APIs created or changed:** none.
7. **Security changes:** none in code. The findings are listed in §5.10.
8. **Tests executed:**
   - Full suite 3 times: 16/16 suites and 153/153 tests passed each time.
   - Coverage: 87.04% statements and 91.01% lines.
   - Frontend build passed.
   - `npm audit`: 1 high (nodemailer) and 1 moderate (test-only).
9. **Known issues:**
   - The nodemailer advisory.
   - Live Razorpay and real SMTP have never been tested.
   - No reports test file and no `payment.failed` test.
   - Content security policy, frame protection and the CORS default all need production settings.
   - Sales doesn't reserve stock.
10. **Manual setup required:** none for Stage 0. Your local copy needs `npm install` again after pulling (the workspace folder names changed).
11. **External approvals and accounts** (start early, they take weeks):
    - Shopify Partner
    - Amazon Solution Provider Portal
    - Flipkart Partner Dashboard
    - Meta Business verification
    - Razorpay KYC
12. **Deployment:** unchanged. From the repo root run `npm install`, `npm run build`, then `npm start` (set `NODE_ENV=production`, `JWT_SECRET`, `MONGO_URI`, `PLATFORM_ADMINS`, `CORS_ORIGIN`).
13. **Remaining work:** Stages 1–10 above, starting with Stage 1 once you approve the plan and decisions D1–D7.

---

## 9. Not in the specification, but needed (please confirm)

| # | Item | Why it matters |
|---|---|---|
| 1 | **GST on sales invoices:** HSN codes, customer GSTIN and state, CGST/SGST/IGST split, credit notes | Indian customers can't use the invoices for GST filing without these. Tally vouchers need them too. |
| 2 | **e-Invoice (IRN) and e-Way bill** | Required for businesses above the government turnover limits and for moving goods; marketplace and B2B sellers will ask for it |
| 3 | **Sales and purchase returns** | The spec lists "Return" as a movement type, but there's no returns document or workflow |
| 4 | **Unit-of-measure conversion** (buy in boxes, sell in pieces) | Common for distributors and marketplace sellers |
| 5 | **India's data protection law (DPDP Act 2023)** | Customer and buyer personal data from marketplaces needs consent records, retention limits and breach procedures. Check with a lawyer or CA. |
| 6 | **Legal pages:** terms, privacy policy, refund policy | Required by Razorpay, Shopify, Amazon and Meta before approval |
| 7 | **Public HTTPS website** | Amazon and Shopify reject developer applications without one |
| 8 | **Full data export for customers** | Builds trust; often required in contracts |
| 9 | **Mobile-friendly warehouse screens / phone camera barcode scanning** | Warehouse staff work on phones, not desktops |
| 10 | **In-app notifications** (sync failures, low stock, approvals) | The spec asks for "failure alerts" but doesn't say where |
| 11 | **AI provider, cost and privacy** | Choose a provider, cap the monthly cost, and don't send customer data without consent |
| 12 | **Hindi / regional languages** | Many target customers prefer them |
| 13 | **Code-signing certificate for the Tally Bridge** | Without it, Windows shows "unknown publisher" warnings when customers install it |
| 14 | **Amazon secret rotation every 180 days** | Calls fail if the secret isn't rotated in time; needs a reminder |
