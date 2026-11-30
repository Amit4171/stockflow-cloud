# 11. Security

Detailed document: [../security/README.md](../security/README.md).
Audit trail of decisions: Stage 0 matrix §5.10, and the Stage 1 and Stage 11
reports.

## Summary of controls

| Area | Control |
|---|---|
| Company isolation | `tenantScope` plugin on every company model, including joins and bulk writes; a query with no company throws ([section 4](04-multi-tenancy.md)) |
| Passwords | bcrypt; reset links one-time, 30 minutes, stored as a SHA-256 hash; the same answer for unknown emails; forced change for given passwords |
| Login token | JWT, 8 h, carries only the user id and a password version. Role and access are re-read on every request. A password change revokes all older tokens |
| Browser session (Stage 11) | `sf_session` cookie: HttpOnly, SameSite=Strict, Path=/api, Secure when `APP_URL` is https, expires with the token. Page scripts can't read it, and localStorage holds no token. `SESSION_COOKIE_SAMESITE=none` (preview inside another site's frame only) makes it SameSite=None; Secure; Partitioned and needs an https `APP_URL`; the CSRF header rule still applies. Where a browser refuses the cookie anyway (cross-site frame), the web app sends the login token as `X-Access-Token` (preview proxies strip `Authorization`), held in page memory only (`services/sessionToken.js`), never in browser storage |
| CSRF (Stage 11) | cookie-only writes must send `X-Requested-With: StockFlow`; other sites can't add it without a preflight that production refuses; `403 CSRF_CHECK_FAILED` |
| Sign-out | `POST /auth/logout` clears the cookie |
| Rate limits | API 1200 / 5 min / IP; sign-in 30 / 15 min; reset 5 / 15 min; payments 20 / 10 min; webhooks their own |
| Headers | Helmet; strict CSP (own site plus Razorpay checkout); HSTS in production; `frame-ancestors` from `FRAME_ANCESTORS` (default: nobody) |
| CORS | same site only in production unless `CORS_ORIGIN` lists more |
| Input | zod on every write route; unknown fields dropped |
| Uploads | judged by bytes, not name; CSV must be UTF-8 text, Excel a real `.xlsx`; `.xls`, macro files and scripts refused; 10 MB, 20,000 rows, 60 columns, 60 MB unpacked; parsed in memory, never saved |
| Exports | CSV cells starting with `= + - @` get an apostrophe (no spreadsheet formulas) |
| Secrets | none in the repo or browser; host environment only. Customer integration credentials encrypted with AES-256-GCM (`ENCRYPTION_KEY`) |
| Production guard | refuses to start without `JWT_SECRET` or `MONGO_URI`, or with test payments on |
| Payments | server-side prices; HMAC signature checks with a constant-time compare; webhook dedupe |
| Webhooks in | provider signatures checked; stored once; processed in the queue |
| Tally | bridge makes only outgoing HTTPS calls with its own `Bridge` token; Tally's port never exposed |
| Audit | customer `AuditLog`; owner `PlatformAuditLog`; `entitlementChanges`; emails stored with secrets masked |
| Owner access | `PLATFORM_ADMINS` required in production; health view hides error texts and business data |

## Stage 11 browser check (production build)

- Sign-in set `sf_session` as HttpOnly, Strict, `/api`, and `document.cookie`
  could not see it.
- Sign-out removed the cookie, and `/api/auth/me` then answered 401.
- A cookie-only POST without the header got 403 `CSRF_CHECK_FAILED`.

Automated tests: `tests/integration/auth.test.js` (cookie, CSRF, logout, a
password change replacing the cookie), plus `security.test.js`,
`passwords.test.js`, `tenancy.test.js` and `uploads.test.js`.

## Rules for every change

- Never use `Model.collection.*` in app code.
- Every new route needs `authorize`, `requireModule` where relevant, and
  `validate`.
- Keys and passwords go only in the host's environment screen, never in chat
  or email.
- Keep `ENCRYPTION_KEY` in a password manager. If it is lost, saved
  integration credentials can't be read.

## Open items

- **No two-factor sign-in.** It needs enrolment, recovery codes and a
  lost-phone process. Until then, use strong unique passwords for admins and
  `PLATFORM_ADMINS`.
- **Sign-out does not cancel copied tokens.** A token copied out of a login
  answer for API use stays valid until it expires (8 h) or the password
  changes.
- **Reset links depend on email.** They travel by email; whoever reads the
  mailbox can reset the password.
- **No outside penetration test yet.** It is recommended before larger
  customers.
