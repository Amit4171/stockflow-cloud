# Stage 1 report - Security, stability and project layout

Date: 13 Nov 2026 · Commits `6875960` to the commit that adds this file · Author Amit4171

## 1. What was built

| Area | What now works | Where |
|---|---|---|
| Production safety | `APP_ENV` (development / staging / production). Production refuses to start without `JWT_SECRET` or `MONGO_URI`, or with test payments on | `backend/src/config/env.js` |
| Security headers | CSP (own site + Razorpay only), HSTS, frame-ancestors, CORS limited in production | `backend/src/security/headers.js` |
| Rate limits | API 1200/5 min, sign-in 30/15 min, reset 5/15 min, payments 20/10 min (per IP) | `backend/src/security/rateLimits.js` |
| Password change | My account page; new token returned; every other device signed out | `AccountPage.jsx`, `authService.changePassword` |
| Forgot / reset password | One-time emailed link, 30 minutes, only a hash stored, same answer for unknown emails | `LoginPage.jsx`, `ResetPasswordPage.jsx`, `authService` |
| Forced first change | Users given a password by the owner/admin must choose their own (API answers `403 PASSWORD_CHANGE_REQUIRED` until then) | `middleware/auth.js`, `routes/AppRoutes.jsx` |
| Secrets in email log | Reset tokens and temporary passwords replaced with •••••••• in saved emails | `notifications/mail/index.js` |
| Owner activity log | Every owner action on a customer (new company, payment, trial, suspend, reminders, test email) with who, when, IP, request id. Platform > Owner activity | `PlatformAuditLog`, `platformAuditService`, `PlatformPage.jsx` |
| Plan rename (D7) | Pro → Business, Custom → Enterprise. Prices and modules unchanged; old ids still accepted; payment history untouched | `config/pricing.js`, migration `0001-rename-plans` |
| Migrations | Numbered, run once each, on start or `npm run migrate`; a failed one is released for retry; two servers can't run the same one | `backend/src/migrations` |
| Backup / restore | `npm run backup` / `restore`, `scripts/backup.sh`, `restore.sh`, `backup.ps1`; exact types kept | `backend/src/scripts/backupTools.js` |
| Tenant isolation | Joins (`$lookup`, `$unionWith`, `$graphLookup`), `bulkWrite` and `insertMany` now scoped too | `models/plugins/tenantScope.js` |
| CSV export | Formula-injection guard, UTF-8 BOM for Excel | `frontend/src/utils/csv.js` |
| Uploads | Checker for Stage 4 import: type from bytes, size limit, safe names, macro files refused | `backend/src/security/uploads.js` |
| Encryption | AES-256-GCM helper for integration secrets (`ENCRYPTION_KEY`) | `backend/src/security/crypto.js` |
| Monitoring | Request id on every response and log line; optional Sentry | `middleware/requestId.js`, `utils/monitoring.js` |
| Deployment | `render.yaml`, `Dockerfile`, complete `.env.example` files, deployment guide | repo root, `docs/deployment` |
| Layout (Part 7) | `inventory/`, `billing/`, `security/`, `notifications/`, `migrations/`, `integrations/*`, `queues/`, `events/`, `repositories/`, `tally-bridge/`, `shared/`, docs subfolders, `tests/end-to-end`, `tests/performance` - each with a README | see README "Project structure" |

### Bug found and fixed

**A successful payment after a failed attempt was refused.** Razorpay lets a
customer retry on the same order (card declined, then UPI). After the
`payment.failed` webhook the order was marked failed, and the later capture
was rejected with "This payment failed and cannot be activated" - the
customer paid but did not get the plan. Fixed in `billingService.activate`; a
test reproduces it (it failed before the fix).

## 2. Tests actually run

| Run | Command | Result |
|---|---|---|
| Backend, full | `npm test` | **21 of 21 suites, 186 of 186 tests passed** (78 s) |
| Coverage | `npx jest --coverage` | statements 87.57%, branches 70.66%, functions 87.35%, lines 91.63% (Stage 0: 87.04 / 71.49 / 85.63 / 91.01) |
| Frontend helpers | `npm run test:frontend` | 3 of 3 passed |
| Frontend build | `npm run build` | OK |
| Migrations CLI | `npm run migrate -- --status`, `npm run migrate` twice, on a fresh database | listed, ran once, second run "Nothing to run" |
| Backup CLI | `scripts/backup.sh` then `npm run restore -- <dir> --yes` | 2 documents back, dates still dates |
| Live preview smoke test | curl against the staging server on :4100 | health OK; CSP/HSTS/request id present; change password → old token 401, new 200; forgot-password message; reset email saved with token hidden; owner trial extension logged; quote for `pro` = quote for `business` |
| Proof the join guard matters | tenancy test with the guard switched off | fails (data leaks); with guard: passes |

New tests in this stage: passwords 8, owner activity 3, migrations/backup 6,
tenant isolation +3, reports 4, Razorpay failed/unknown 2, uploads 7, CSV 3.
One old test changed on purpose: the owner "send login" test now checks that
the customer's inbox gets the password and our saved copy does not.

## 3. Changed behaviour you should know about

- People added by an admin, or companies created by the owner, must choose a
  new password on first sign-in.
- Changing a password signs the user out on other devices. If an admin resets
  their *own* password from the Users page they are signed out too.
- The live server will not start without `MONGO_URI` and `JWT_SECRET`.
- `npm test` no longer uses `--runInBand` (see `jest.config.js`).

## 4. Not done / still open

| Item | Why | When |
|---|---|---|
| Dockerfile not built | Docker isn't available in this sandbox; the file follows the standard pattern but has never been built | try `docker build .` on your PC, or Stage 11 |
| render.yaml not deployed | needs your Render and Atlas accounts | when you create them |
| Login token in localStorage | moving to http-only cookies touches every API call; planned with the full security review | Stage 11 |
| Two-factor sign-in | not in Stage 1 scope | Stage 11 |
| CI pipeline (GitHub Actions) | repo has no remote yet | after you push |
| Frontend screens not checked in a real browser this stage | no browser here; build passes and the API behind each screen is tested | please click through: Forgot password, My account, Platform > Owner activity |
| `shared/` holds READMEs only | first shared code arrives with warehouses and import rules | Stages 2-4 |

## 5. Credentials and approvals needed

Nothing is needed to continue development. For go-live and integrations see
`docs/integrations/credentials-checklist.md` - in short:
Atlas (Flex/M10), Render, domain, SMTP mailbox, Razorpay live keys + webhook,
`ENCRYPTION_KEY` (you generate it), and later Shopify Partner, Amazon SP-API
developer registration, Flipkart API Partner, Meta Business verification.

## 6. Next: Stage 2

Warehouses inside each business unit (existing stock moved into a default
warehouse with full history - D1), company-level SKU linking units and
warehouses (D2), and the warehouse-aware stock ledger. Plan: migration
`0002-default-warehouses` with a backup step, engine changes behind the
existing inventory service, warehouse screens, and tests for migration
compatibility and concurrency.
