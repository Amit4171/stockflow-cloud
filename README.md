# StockFlow

**Multi-Unit Inventory & Manufacturing Management System**

![Dashboard](docs/screenshots/dashboard.png)

## Overview

StockFlow is a MERN-stack inventory and manufacturing system for a business that
runs more than one operating unit, for example a trading/showroom unit alongside a
separate manufacturing and assembly unit. Each unit keeps its own stock, its own
item codes and its own documents, and the system tracks how goods move between
them: raw materials come in, get turned into finished goods, get transferred to
another unit and finally get sold.

It covers purchasing, goods receipts, bills of materials, production orders,
inter-unit stock transfers, sales orders and invoicing, with a dashboard and
reports on top.

## Problem Statement

Small and mid-sized manufacturers often start with one location and one
spreadsheet. When a second unit appears (a workshop, a warehouse, an assembly
line) the spreadsheet starts lying:

- stock from both units gets added together, so nobody knows what's actually
  on the shelf *here*
- the same product has different codes in different places and gets mapped by
  name, which goes wrong sooner or later
- goods "in transit" between units disappear or get counted twice
- raw material consumption isn't recorded properly, so finished goods have no
  real cost
- two people updating the same stock at the same time quietly overwrite each
  other

StockFlow treats each unit as its own inventory, makes every stock change go
through one audited path, and uses database transactions wherever a single
business action touches more than one record.

## Core Features

**1. Dashboard**
Inventory value, item counts, low-stock alerts, 30-day purchase and sales
summaries, production planned / in progress / completed, receivables, a
six-month sales trend per unit, and a side-by-side performance panel for each
unit.

**2. Multi-Unit, Multi-Warehouse Inventory**
Separate stock per business unit, and per warehouse inside a unit (main store,
godown, shop, 3PL). Item codes are unique per unit (`U1-F001`, `U2-F001`), and
the same product is linked across units by its company SKU (catalogue key).
On-hand, reserved, on-hold, safety and sellable quantities, in-transit stock,
moving average cost, moves between warehouses, and a full movement ledger with
balance-after for every item.

**3. Raw Materials**
Supplier records, goods receipts against purchase orders, consumption through
production orders, and reorder alerts based on *available* stock (reserved
material doesn't count).

**4. Manufacturing**
Versioned bills of materials and production orders that reserve materials on
start. Completion consumes materials (actual consumption can differ from the
BOM, e.g. for scrap) and books finished goods at actual material cost. Partial
output is supported.

**5. Purchases**
Purchase orders, partial and full receiving, pending orders, close/cancel, and
purchase history by supplier.

**6. Stock Transfer**
Dispatch from one unit and receipt by the other, with an explicit *in transit*
state, automatic mapping to the destination unit's item code, cost carried
across, return on cancellation, and a per-transfer audit history.

**7. Sales**
Customer orders that reserve stock on confirmation (or only check at dispatch,
by company choice), GST invoices with a printable view, payment tracking and
outstanding orders.

**Stock control (central stock engine)**
One master stock figure for every sales channel: channel orders with
reserve / dispatch / cancel / return, protection against repeated webhooks and
retried requests, per-SKU channel availability, a nightly stock check with a
fix button, and a background job queue with retries.

**8. Reports**
Stock valuation (per item and per unit, CSV export), manufacturing output and
cost, purchase and sales analysis with margin, and movement summaries, all
filterable by unit and date range.

Plus: role-based access (admin / manager / operator / viewer) combined with
per-user unit access, an audit log, and Swagger API docs.

| | |
|---|---|
| ![Inventory](docs/screenshots/inventory.png) | ![Manufacturing](docs/screenshots/manufacturing.png) |
| ![Transfers](docs/screenshots/transfers.png) | ![Reports](docs/screenshots/reports.png) |

## Tech Stack

| Layer | Tools |
|---|---|
| Frontend | React 19, Vite, Tailwind CSS 4, Redux Toolkit + RTK Query, React Router, Recharts, lucide icons |
| Backend | Node.js, Express 5, Mongoose 8 |
| Database | MongoDB (replica set, needed for transactions) |
| Auth & security | JWT, bcrypt, Helmet, rate-limited auth routes, Zod validation |
| Testing | Jest, Supertest, mongodb-memory-server |
| API docs | OpenAPI 3 / Swagger UI |

## Core Business Logic

- **Every inventory record belongs to a warehouse, and every warehouse to a
  business unit.** A unit's stock is the sum of its warehouses. Stock is never
  summed across units, except on the company SKU screen and in reports that
  explicitly group by unit. Anything that doesn't name a warehouse uses the
  unit's default warehouse.
- **Item codes are unique per unit**, enforced by a unique `(unit, code)` index.
  Codes are generated from an atomic per-unit sequence, so concurrent creates
  can't collide.
- **All stock changes go through one service** (`backend/src/inventory/inventoryService.js`).
  Each change is a single atomic update whose filter includes the availability
  check, so two requests racing for the last units can't both win. A
  collection validator in MongoDB rejects negative stock as a last line of
  defence.
- **Every change writes a ledger entry** (`stockMovements`) with a signed
  quantity, the resulting balance, cost and a reference to the source document.
- **Multi-document operations run in a MongoDB transaction**: goods receipts,
  production start/complete/cancel, transfer dispatch/receive/cancel, sales
  dispatch and invoicing. If any step fails, nothing is written, including the
  audit entry and the document number.
- **Transfers map items by catalogue key, never by name.** If the destination
  unit doesn't stock the item, the transfer is refused.
- **Costing** uses moving weighted average. Finished goods are valued at the
  actual cost of the materials consumed. Transfers carry the sender's cost.

The demo scenario the system was designed around:

> Unit 2 buys 100 raw units → consumes 20 to produce 10 finished goods →
> transfers 5 to Unit 1 → Unit 1 receives them.

This is the first thing in the seed data, and it's covered end to end by
`tests/integration/business-scenario.test.js`.

**Start with the [documentation package](docs/package/README.md)**: 19 short
sections, also as one Word file. More detail lives in [`docs/`](docs):
[architecture](docs/architecture/overview.md) ·
[database design](docs/database/design.md) ·
[API](docs/api/README.md) ·
[business workflows](docs/user-guides/business-workflows.md)

## Hosted Version: Plans & Billing

StockFlow can run as a hosted service for many companies on one deployment. Each company's data is isolated, and access is driven by the plan it pays for.

- **Sign-up** creates a company on a 14-day trial of the Growth plan, with no card needed.
- **Plans:** Free / Starter ₹1,499 / Growth ₹3,999 / Business ₹7,999 per month, or an Enterprise plan built from modules (₹249–₹999 each) plus ₹699 per extra unit. Yearly billing = 2 months free. GST is added at 18%.
- **Enforcement on the server:** a missing module returns `402 PLAN_REQUIRED`, going over the unit/user/invoice limit returns `402 LIMIT_REACHED`, and an unpaid account gets 7 days of grace and is then read-only. Data is never deleted.
- **Payments:**
  - Razorpay Checkout (UPI, cards, netbanking), with server-side pricing, signature and capture checks, and an idempotent webhook.
  - A GST invoice is issued for every payment.
  - Bank transfers can be recorded by the StockFlow team.
  - With no Razorpay keys, a test gateway is used locally.
- **Platform page:** for the people running the service. Shows MRR, collections, every company's status and who to call this week.
  - **Follow-up groups:** need a call / due in 7 days / paid up / plan closed / trial / free, plus the next payment amount and date for each company.
  - **Automatic reminder emails:** trial ending, renewal due, overdue, read-only, and payment receipts, each sent once per billing period. It works with any SMTP server (Gmail app password, Zoho, Brevo), and every email is logged on the page.

![How it works](docs/screenshots/how-it-works.png)

Details: [docs/user-guides/billing-and-plans.md](docs/user-guides/billing-and-plans.md). Razorpay settings are in `backend/.env.example`.

## Getting Started

Requires **Node.js 20.19+ or 22.12+** (the current LTS is fine). Vite 7 and the
MongoDB driver won't run on older 20.x releases. MongoDB is optional for local
development.

```bash
git clone https://github.com/<your-username>/stockflow-cloud.git
cd stockflow-cloud
npm install
npm run dev
```

- Web app: http://localhost:5173
- API: http://localhost:4000/api, with Swagger at http://localhost:4000/api/docs

With no `MONGO_URI` set, the API starts an in-memory MongoDB replica set and
loads demo data. The first run downloads a MongoDB binary (~120 MB), so give it
a minute. Data resets on restart.

To use a real database, copy `backend/.env.example` to `backend/.env` and set
`MONGO_URI` (Atlas or any replica set; standalone `mongod` doesn't support
transactions). Then run `npm run seed -- --reset` once if you want the demo
data.

### Demo accounts

All data is synthetic.

| Role | Email | Password | Units |
|---|---|---|---|
| **StockFlow owner** (you - Platform page only) | owner@stockflow.dev | Owner@123 | - |
| Admin | admin@stockflow.dev | Admin@123 | all |
| Manager | manager.u1@stockflow.dev | Manager@123 | U1 |
| Manager | manager.u2@stockflow.dev | Manager@123 | U2 |
| Operator | operator.u2@stockflow.dev | Operator@123 | U2 |
| Viewer | viewer@stockflow.dev | Viewer@123 | U1, U2 |

The login page has one-click buttons for each. They all belong to the demo company *Aqualine Bath Fittings* (Growth plan, paid yearly). The seed also creates six small sample companies, one per billing situation: trial ending, Starter, Growth due in a few days, overdue, trial ended and Free. Their owners sign in as `owner@saiauto.example`, `owner@mehtaplastics.example`, `owner@patileng.example`, `owner@coastalagro.example`, `owner@sribalajipack.example` and `owner@lakshmitraders.example`, with password `Demo@1234`. The **owner** account is the StockFlow team: it belongs to no customer and only sees the Platform page (all customers, revenue, *Add customer*).

### Scripts

| Command | What it does |
|---|---|
| `npm run dev` | API + web app with hot reload |
| `npm test` | full test suite (in-memory replica set, no setup needed) |
| `npm run seed -- --reset` | wipe the configured DB and load demo data |
| `npm run build` | production build of the web app |
| `npm start` | API in production mode; also serves the built web app |
| `npm run migrate` | run pending database migrations (also runs on start) |
| `npm run backup` / `npm run restore -- <folder> --yes` | full database backup / restore |
| `npm run test:frontend` | small browser-free tests for frontend helpers |

Settings: every environment variable is listed and explained in
`backend/.env.example`. Hosting, backups and rollback are in
[docs/deployment](docs/deployment/README.md); security rules in
[docs/security](docs/security/README.md); what changed in each stage in
[CHANGELOG.md](CHANGELOG.md).

### Project structure

```
stockflow-cloud/
├── frontend/src/
│   ├── pages/        one file per screen, grouped like the sidebar:
│   │                 auth/ dashboard/ inventory/ operations/ reports/
│   │                 integrations/ master-data/ account/ platform/ errors/
│   ├── components/   common/ (tables, modals, badges, pickers, line items),
│   │                 ui/ (buttons, cards, inputs), billing/ integrations/ platform/
│   ├── layouts/      app shell, sidebar, unit switcher
│   ├── features/     RTK Query endpoints + slices, one folder per business area
│   ├── routes/       all URLs, their guards, lazy loading (AppRoutes.jsx)
│   ├── services/     base API client
│   ├── constants/ styles/ hooks/ store/ utils/
│   └── main.jsx
├── backend/src/
│   ├── inventory/    the stock engine - every stock change goes through here
│   ├── billing/      plans, prices, payments, reminders
│   ├── security/     tenant isolation, headers, rate limits, encryption, uploads
│   ├── notifications/ email
│   ├── migrations/   numbered database changes, run once each
│   ├── integrations/ shared engine (core/), Tally, Shopify, Amazon, Flipkart
│   ├── config/ controllers/ middleware/ models/ routes/ services/ validators/
│   ├── jobs/ queues/ events/ scripts/ utils/
│   └── app.js, server.js, worker.js
├── tally-bridge/     Windows bridge to TallyPrime (Stage 5)
├── shared/           Tally XML helpers used by both the backend and the bridge
├── tests/            unit/, integration/, helpers/, end-to-end/ (browser smoke test)
├── scripts/          backup / restore helpers
├── deploy/  render.yaml  Dockerfile
└── docs/             architecture, api, database, integrations, security,
                      deployment, user-guides, audit
```

## Development Approach

The backend came first and is where most of the effort went. The inventory
service was written and tested before any module used it, and every later
module (purchasing, manufacturing, transfers, sales) is built on the same small
set of stock operations: receive, issue, reserve, release, consume.

Tests target the failure modes that actually hurt in inventory systems rather
than chasing coverage numbers:

- **race conditions**: concurrent withdrawals against the same balance,
  concurrent receipts on one PO, double-receiving a transfer, double-invoicing
  an order, concurrent item creation
- **duplicate codes**: per-unit uniqueness at both the API and the index level
- **rollback**: a short line in a transfer, sale or GRN leaves nothing behind;
  a failed production completion consumes nothing
- **consumption validation**: over-consumption, items not in the BOM,
  over-production
- **unit access**: users can't read, write or slip items across units they
  don't belong to
- **pagination and indexing**: page caps, totals, unique indexes enforced by
  the database itself
- **calculations**: moving average cost, production unit cost, invoice
  GST totals, fractional quantities

Tests run against a real MongoDB (in-memory replica set), not mocks, so
transactions and indexes behave exactly as they do in production.

```bash
npm test
# Test Suites: 47 passed, 47 total
# Tests:       528 passed, 528 total   (Stage 11, 14 Nov 2026)
```

## Goals

- Keep each unit's stock accurate and independent, even under concurrent use
- Make every quantity traceable to the document and the person that changed it
- Give manufacturing a real cost per finished unit instead of a guess
- Make inter-unit transfers explicit, including goods that are on the road
- Keep the codebase small enough that the business rules are easy to find
  and change

## Status

🚧 **Actively in development.**

All eight modules work end to end with demo data, and the test suite covers the
core stock logic. Current work is on UI polish and on the enhancements below.

## Future Enhancements

- One-click draft PO from low-stock alerts (using reorder quantity and preferred
  supplier)
- Batch / lot tracking and expiry for raw materials
- Barcode / QR scanning for receipts and dispatch
- Partial transfer receipts with discrepancy notes
- Credit notes and sales returns
- FIFO costing as an alternative to moving average
- Email notifications for low stock and pending transfers
- CI pipeline

## License

TBD
