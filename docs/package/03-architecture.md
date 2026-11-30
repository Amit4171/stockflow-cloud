# 3. Architecture

Detailed document: [../architecture/overview.md](../architecture/overview.md).

## Stack

| Layer | Technology |
|---|---|
| Frontend | React + Vite single-page app, Redux Toolkit / RTK Query, Tailwind, Recharts |
| Backend | Node.js, Express, Mongoose |
| Database | MongoDB **replica set** (Atlas in production; transactions are required) |
| Tests | Jest + Supertest on an in-memory replica set (`mongodb-memory-server`) |
| Hosting | Render web service (API serves the built frontend), optional Render worker |
| Tally | Tally Bridge: a small Node.js program on the customer's Tally PC (`tally-bridge/`) |

npm workspaces: one `npm install` at the root. `npm run dev` starts the API on
:4000 and Vite on :5173 (Vite proxies `/api`). In production one Express
process serves both `/api` and the built app, so the browser talks to one
origin.

## Repository layout

```
backend/src/
  app.js, server.js, worker.js    Express app, API process, separate worker (Stage 11)
  routes/index.js                 every route, with its permission and module guard
  middleware/                     auth (token/cookie, CSRF), authorize, validate (zod), idempotency, errors
  controllers/                    thin: request -> service -> response
  services/                       business rules (units, users, purchases, sales, job work, brands ...)
  inventory/                      the stock engine (only writer of inventory and movements)
  billing/                        plans, entitlements, payments, price book, quotes, contracts, history
  integrations/                   core engine, tally, shopify, amazon, flipkart, whatsapp, simulator
  queues/, jobs/                  Mongo-backed job queue and the regular jobs
  events/                         in-process event bus (stock.changed, import.completed)
  security/                       tenant context, crypto, headers, uploads, session cookie
  models/, migrations/            Mongoose models (47 files), numbered migrations
  config/                         env, permissions, pricing, OpenAPI spec
frontend/src/
  routes/AppRoutes.jsx            lazy-loaded pages, guards for role and module
  layouts/AppLayout.jsx           sidebar, unit switcher, sign-out
  pages/<area>/                   screens grouped like the sidebar: auth, dashboard, inventory,
                                  operations, reports, integrations, master-data, account, platform, errors
  components/common|ui|billing|integrations|platform/   shared UI
  features/<area>/                RTK Query endpoints and slices per business area (job-work, brands ...)
tally-bridge/                     the Tally Bridge program
tests/                            unit and integration tests, shared helpers, end-to-end smoke test
docs/                             this package and the detailed docs
scripts/, deploy/, render.yaml    backup/restore, hosting
```

## Request flow

```
route -> authenticate -> writeGuard -> idempotency -> requireModule / authorize -> validate(zod) -> controller -> service -> models
                                                                                          |
                                                                                  inventoryService
```

- `authenticate` reads the token (Bearer header, `X-Access-Token`, or the
  `sf_session` cookie with the CSRF header). It re-loads the user, checks
  the password version and sets the **tenant context** for the request.
- `authorize` checks the role against `config/permissions.js`. Services also
  check **unit access** (`accessService`) and **brand access**.
- `requireModule` checks the company's plan. It answers `402 PLAN_REQUIRED`,
  `LIMIT_REACHED` or `SUBSCRIPTION_INACTIVE`.
- Errors come back as one envelope: `{ error: { code, message, details } }`.
  Lists come back as `{ data, pagination }`.

## Key design rules

1. **One writer for stock.** `inventory/inventoryService.js` is the only
   module that writes `inventory` or `stockMovements`. Each change is a
   single atomic `findOneAndUpdate`, with the availability check inside the
   filter ([section 7](07-inventory-ledger.md)).
2. **Transactions for multi-record actions.** `runInTransaction` covers GRNs,
   production, transfers, sales, invoices, channel orders, job work, imports,
   and a job written together with its message.
3. **The tenant is enforced in the database layer**, not in each query
   ([section 4](04-multi-tenancy.md)).
4. **Outbox pattern for external systems.** Tally postings and WhatsApp
   messages are written first, then delivered by the queue with retries.
5. **Background work runs on a database-backed queue** with atomic claims, so
   it is safe with several servers ([section 12](12-background-jobs-and-worker.md)).
6. **The server is the authority.** The client hides buttons a user can't
   use, but every rule is checked again on the server.

## Frontend

- Every page except sign-in, password reset, the layout and the locked-module
  card is loaded on first use. First load is about 404 kB of script (132 kB
  compressed). Charts (401 kB) load only with Dashboard and Reports.
- The login token is held in an HttpOnly cookie, never in page storage
  ([section 11](11-security.md)).
- Mutations that move stock refresh the inventory, dashboard and reports on
  their own (shared cache tags).
