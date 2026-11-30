# Security

How customer data is protected, and the rules every change must follow.

## Company (tenant) isolation

All customers share one database. Every company-owned collection uses the
plugin in `backend/src/models/plugins/tenantScope.js`, which:

- adds the company to every find, count, update and delete
- adds it to aggregations, **including joins** (`$lookup`, `$unionWith`,
  `$graphLookup`) into other company collections
- scopes every `bulkWrite` operation
- refuses to save, `insertMany` or `bulkWrite` a record labelled for another company
- throws if a query runs with no company at all

Background jobs and the owner screens use `runAsSystem()` on purpose and
must set the company explicitly. Raw driver calls (`Model.collection.*`)
bypass the plugin - do not use them in app code (migrations and backups only).
Tests: `tests/integration/tenancy.test.js`.

## Sign-in and passwords

- Passwords are hashed with bcrypt. Login tokens (JWT) carry only the user id
  and a password version; role and access are re-read on every request.
- **The web app keeps no token where page scripts can read it** (Stage 11).
  The server sets it in an `sf_session` cookie: HttpOnly, SameSite=Strict (changeable only for an embedded preview with
  `SESSION_COOKIE_SAMESITE=none`, which also makes it Secure and Partitioned),
  Path=/api, Secure when `APP_URL` is https, expiring with the token. Writes
  authenticated by that cookie must carry `X-Requested-With: StockFlow`,
  which another site cannot add without a CORS preflight that production
  refuses (`403 CSRF_CHECK_FAILED`). **Sign out** clears the cookie. Sessions
  saved in localStorage before Stage 11 are dropped, so everyone signs in
  once after that update. API clients keep using `Authorization: Bearer`.
  Code: `backend/src/security/sessionCookie.js`; tests in
  `tests/integration/auth.test.js`.
- Changing or resetting a password signs out every other device.
- Reset links are one-time, expire after 30 minutes (`PASSWORD_RESET_MINUTES`)
  and only a SHA-256 hash is stored. "Forgot password" answers the same for
  unknown emails.
- Someone given a password by the owner or an admin must choose their own
  before they can use the app.
- The saved copy of an email never contains a reset link token or a temporary password.

## Limits and headers

- Rate limits: whole API 1200 per 5 minutes per IP; sign-in 30 per 15 minutes;
  password reset 5 per 15 minutes; payments 20 per 10 minutes.
- Helmet security headers, Content-Security-Policy (only our own site and
  Razorpay checkout), HSTS in production, `frame-ancestors` from `FRAME_ANCESTORS`.
- CORS: same site only in production unless `CORS_ORIGIN` lists more.
- All input is validated with zod; unknown fields are dropped.

## Secrets

- No secret is ever in the repo or the browser. Real values live in the host's
  environment settings; `.env.example` files list the names only.
- Integration credentials saved by customers (Stage 5 onward) are encrypted
  with AES-256-GCM using `ENCRYPTION_KEY` (`backend/src/security/crypto.js`).
- Production refuses to start without `JWT_SECRET` and `MONGO_URI`, or with
  test payments switched on.

## Payments

- The server calculates every price; the browser only sends the plan choice.
- Razorpay checkout signatures and webhooks are checked with HMAC and a
  constant-time compare; webhook events are de-duplicated by event id.
- A captured payment is never turned away, even after an earlier failed try
  on the same order.

## Audit trails

- Customer actions: `AuditLog` (Audit log page).
- Owner actions on customer accounts: `PlatformAuditLog` (Platform > Owner activity).
- Plan, module, limit and contract changes: `entitlementChanges`, visible to the
  company itself (Billing > Plan history) and to the owner (Stage 10).
- The owner's Integration health view (Stage 10) shows counts, states and
  times across companies but never error texts, orders, items or other
  business data. Internal (StockFlow) companies are left out.
- Owner screens need the login's email in `PLATFORM_ADMINS`. In production
  there is no default; without it nobody can open them (403).

## Exports and uploads

- CSV exports put an apostrophe before cells that start with `=`, `+`, `-`
  or `@`, so a spreadsheet can't run them as formulas.
- File uploads (CSV/Excel stock import, Stage 4) are judged by their bytes,
  not their name (`security/uploads.js`): CSV must be valid UTF-8 text, Excel
  must be a real `.xlsx` ZIP; `.xls`, macro files and scripts are refused.
  Limits: 10 MB, 20,000 rows, 60 columns, 60 MB unpacked. Files are parsed
  in memory by our own reader (`utils/spreadsheet.js`, no formulas run) and
  never saved to disk.

## Known open items

- No two-factor sign-in yet. It was planned for the Stage 11 security review
  but needs an enrolment screen, recovery codes and a support process for
  lost phones, so it was left for after go-live. Until then: strong unique
  passwords for admins and especially for `PLATFORM_ADMINS` logins.
- Reset links and owner-made passwords travel by email or WhatsApp; whoever
  can read that mailbox can take over the account (normal for email reset).
