# 6. API reference

- **Usage guide:** [../api/README.md](../api/README.md). It has examples
  and error codes, area by area.
- **Live and complete spec:** `/api/docs` (Swagger UI), with JSON at
  `/api/docs.json`. It lists 191 paths.
- **Kept complete:** `tests/unit/openapi.test.js` fails if any route in
  `routes/index.js` is missing from the spec.

## Conventions

| Topic | Rule |
|---|---|
| Base path | `/api` |
| Auth (scripts) | `Authorization: Bearer <token>` from `POST /auth/login`; or `X-Access-Token` if a proxy strips the header. Tokens last 8 h (`JWT_EXPIRES_IN`) |
| Auth (browser) | `sf_session` HttpOnly cookie set by login, sign-up and password change; writes need `X-Requested-With: StockFlow`, otherwise `403 CSRF_CHECK_FAILED`; `POST /auth/logout` clears it |
| Unit scoping | `?unit=<id>` on most lists; leave it out for all your units; another unit gives 403 |
| Lists | `{ data, pagination }`; `page`, `limit` (default 20, max 100) |
| Errors | `{ error: { code, message, details } }`; validation lists `details[].field` |
| Plan checks | `402 PLAN_REQUIRED`, `402 LIMIT_REACHED`, `402 SUBSCRIPTION_INACTIVE` |
| Retries | `Idempotency-Key` header on any write. The same key returns the first answer; the same key with a different body gives 422 |
| Rate limits | 1200 requests / 5 min / IP overall; sign-in 30 / 15 min; password reset 5 / 15 min; payments 20 / 10 min |

## Areas

| Area | Main paths |
|---|---|
| Auth | `/auth/register`, `/auth/login`, `/auth/logout`, `/auth/me`, `/auth/change-password`, `/auth/forgot-password`, `/auth/reset-password` |
| Organisation | `/units`, `/warehouses`, `/users`, `/brands` |
| Catalogue | `/products`, `/skus` (company SKUs), `/bom` |
| Stock | `/inventory` (list, movements, adjust, move, hold, release, safety, availability), `/reconciliation`, `/settings/stock-policy`, `/jobs` |
| Imports | `/imports` (upload, mapping, preview, confirm, rows, problems.csv, cancel), `/imports/template`, `/channel-stock` (channel shares) |
| Operations | `/suppliers`, `/customers`, `/purchases`, `/receipts`, `/production`, `/transfers`, `/sales`, `/invoices`, `/job-work`, `/channel-orders` |
| Reports | `/dashboard`, `/reports/*`, `/audit-logs` |
| Integrations | `/integrations` (connections, test, sync, logs, item links, webhooks, order sync, OAuth start), `/integrations/:id/whatsapp/*`; mounted separately: `/tally-bridge/*` (Bridge token), `/oauth/*` (marketplace callbacks), `/webhooks/:provider/:key` (incoming, own rate limit) |
| Billing (customer) | `/billing/catalog` (public), `/billing/subscription`, `/billing/checkout`, `/billing/verify`, `/billing/invoices`, `/billing/quotes`, `/billing/history`; `/billing/webhook` (Razorpay, raw body, signature-checked) |
| Platform (owner) | `/platform/summary`, `/platform/tenants`, `/platform/payments`, `/platform/quotes`, `/platform/price-books`, `/platform/integrations/health`, `/platform/audit-logs` |
| Health | `GET /health` gives `{ status: "ok", time }` |

## Example

```bash
TOKEN=$(curl -s -X POST https://<app>/api/auth/login \
  -H 'content-type: application/json' \
  -d '{"email":"admin@stockflow.dev","password":"Admin@123"}' | jq -r .data.token)

curl -s "https://<app>/api/inventory?limit=5" -H "Authorization: Bearer $TOKEN"
```

The demo logins exist only where demo data is loaded (locally, or with
`SEED_ON_START=true`), never in production.

## Adding a route

1. Add it in `routes/index.js`, with `authorize`, `requireModule` and
   `validate`.
2. Add it in `config/openapi.js`. Watch for duplicate keys: a second entry
   silently replaces the first.
3. Add an integration test.
4. Describe it in `docs/api/README.md`.
