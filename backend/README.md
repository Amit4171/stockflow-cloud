# backend

Express 5 API on MongoDB (Mongoose 8). Serves `/api/*` and, in production,
the built frontend.

## Folders (`src/`)

Layers first (how a request is handled), then business areas (big topics
with their own folder), then plumbing.

| Folder | What lives there | Rule of thumb |
|---|---|---|
| **Layers** | | |
| `routes/` | `index.js` (every endpoint with its guards), plus `webhooks.js`, `oauth.js`, `tallyBridge.js` | Add new endpoints here, same pattern; add each one to `config/openapi.js` |
| `middleware/` | login check (token or session cookie + CSRF), read-only guard, idempotency, plan check, role check, validation, errors | Order matters - see `routes/index.js` |
| `controllers/` | thin HTTP layer: read the request, call a service, send the response | No business rules here |
| `validators/` | Zod input rules | Every write endpoint validates its body |
| `services/` | business rules for units, users, items, partners, purchases, production, transfers, sales, job work, brands, reports, audit | Each writing function takes the current `user` |
| `models/` | Mongoose schemas; `models/plugins/tenantScope.js` | Every company model uses the tenant plugin |
| **Business areas** | | |
| `inventory/` | the stock engine: `inventoryService.js` (the only code that changes stock), availability, channel orders, stock import, stock check, stock policy | Never write `inventory` or `stockMovements` anywhere else |
| `billing/` | plans, entitlements, pricing, price book, quotes, payments (`billing/payments/`: Razorpay, test gateway, signatures), reminders | The server sets every price |
| `integrations/` | `core/` (shared engine, scheduler, webhooks, item mapping, OAuth, simulator), `tally/`, `shopify/`, `amazon/`, `flipkart/`, `whatsapp/` | Credentials encrypted; Simulated mode first |
| `notifications/` | `mail/`: email sending and templates | Secrets are masked in saved copies |
| **Plumbing** | | |
| `config/` | env settings, DB connection, permissions, price list, OpenAPI spec | Settings only, no business logic |
| `security/` | tenant context, encryption, headers/CSP, rate limits, uploads, session cookie | Read `docs/security/README.md` before changing |
| `queues/` | MongoDB-backed job queue (retries, atomic claims) | Handlers must be safe to run twice |
| `jobs/` | regular jobs (nightly stock check) and reminder timer | Deduplicated schedules |
| `events/` | small in-process event bus (`stock.changed`, `import.completed`) | Listeners must not throw |
| `migrations/` | numbered database changes, run once each | Idempotent; next is 0006 |
| `scripts/` | seed, migrate, backup, restore | |
| `utils/` | errors, logger, monitoring, dates, numbers, pagination, spreadsheet reader, transactions | |
| `app.js`, `server.js`, `worker.js` | Express app; API process; optional separate job worker (`npm run worker`) | |

## Request flow

```
route -> authenticate -> writeGuard -> idempotency -> requireModule / authorize -> validate -> controller -> service -> model
```

## Rules that keep customer data safe

1. Never query a tenant model outside a request without `withTenant()` or `runAsSystem()`.
2. Never write to the `inventory` collection directly - use `inventory/inventoryService.js`.
3. Never accept a price from the browser - `billing/pricingService.js` decides.
4. Multi-record changes go through `utils/transaction.js`.

## Run

From the repo root: `npm run dev:backend` (port 4000). Settings: copy
`.env.example` to `.env`. Tests live in `../tests`.
