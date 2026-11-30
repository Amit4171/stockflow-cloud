# Stage 11 report - Production readiness and clean-up

Date: 14 Nov 2026. Status: **complete.** No migration. Everyone signs in once
after this update, because sessions saved by older versions are dropped.

API detail: [../api/README.md](../api/README.md) (Conventions > Auth).
Security: [../security/README.md](../security/README.md) (Sign-in and
passwords, Known open items). Deployment:
[../deployment/README.md](../deployment/README.md) (Background worker).

Scope came from the items earlier reports left for this stage:

- Stage 1: the token in localStorage, two-factor sign-in, the Dockerfile.
- Stage 4/5: the StockImportPage wording, an `events/` test, three import tests.
- Stage 6: the coverage-run flake and the separate worker.
- Stage 8: the testing guide's shared database and the lint warning.
- Stages 9/10: the main chunk and the lint warnings.

Two further items were added: a read-through of the docs against the code,
and resilience for the schedulers.

## What was built

| Part | Where |
|---|---|
| Route-level code splitting: every page is lazy except sign-in, password reset, the layout and the locked-module screen; vendor chunks `react`, `state`, `charts` | `frontend/src/routes/AppRoutes.jsx`, `layouts/AppLayout.jsx` (Suspense around the outlet), `frontend/vite.config.js` |
| HttpOnly session cookie and CSRF header check | `backend/src/security/sessionCookie.js` (new), `middleware/auth.js` (`readToken`), `controllers/authController.js` (sets cookie; new `logout`), `routes/index.js` |
| Web client on the cookie: no token in localStorage, `X-Requested-With` on every call, server sign-out, downloads without a token | `frontend/src/features/auth/{authSlice,authApi}.js`, `services/api.js`, `utils/download.js`, `layouts/AppLayout.jsx`, `pages/{AccountPage,StockImportPage}.jsx` |
| Separate worker process and graceful queue stop | `backend/src/worker.js` (new), `queues/index.js` (`stop()` waits for the running job), `server.js`, `npm run worker` in both `package.json`, `render.yaml` (commented example) |
| Scheduler resilience: one failing item no longer stops the rest | `integrations/core/scheduler.js`, `integrations/whatsapp/automations.js`, `jobs/index.js` |
| Partner code loop bounded (`CODE_TAKEN` after 1000 tries) | `services/partnerService.js` |
| Quote payment: reused-order notice; quote list reloads after a 400/409 | `components/billing/usePayment.jsx`, `features/billing/billingApi.js` |
| Clean-up: empty `shared/` folders removed, 7 lint warnings fixed | `shared/README.md`, `README.md`, the files listed under Verification |
| New tests (11) | `tests/integration/auth.test.js` (3), `tests/unit/events.test.js` (3), `tests/integration/imports.test.js` (3), `reconciliation-queue.test.js` (1), `purchasing.test.js` (1), plus an operator check in `tally.test.js` |

### Decisions

- **Cookie and header, not a CSRF token.** The cookie is SameSite=Strict, so
  browsers don't send it on requests from other sites. On top of that, any
  cookie-only request other than GET/HEAD/OPTIONS must carry
  `X-Requested-With: StockFlow`. Another site can only add that header after
  a CORS preflight, which production refuses. This covers neighbours on the
  same site (other subdomains) without the server keeping a token store.
- **API clients keep Bearer.** The login answer still contains the token, and
  a header token wins over the cookie. Scripts, the Tally bridge (its own
  `Bridge` token) and integrations are unchanged.
- **Logout clears the cookie only.** A copied API token stays valid until it
  expires (8 h) or the password changes, which already revokes every token
  through the password version. A server-side deny list was not worth a
  database read on every request.
- **Old saved sessions are dropped.** Sessions saved before Stage 11 held the
  token. They are deleted when the app loads, and the user signs in once.
  Keeping them would have left the old token readable by page scripts.
- **The worker stays built in by default** (`JOB_WORKER=true`). One server
  is the normal set-up and needs no extra service. The separate worker is
  for more API servers or heavy imports. Running two workers is safe: jobs
  are claimed atomically and schedules are deduplicated.
- **The worker needs a real database.** It refuses to start without
  `MONGO_URI`, because an in-memory database would be a separate, empty
  database.
- **Two-factor sign-in was not built.** It needs enrolment, recovery codes
  and a support process for lost phones. It is listed as a known limit
  instead of being rushed.
- **Code splitting by page, not by feature folder.** This was the smallest
  change that removes the warning, and the first load fell from 720 kB to
  about 404 kB.

## Bugs found and fixed

- **The scheduler stopped at the first error.** A single connection, unit or
  tenant that failed to enqueue (for example a bad document) made
  `scheduleDue` / `scheduleNightly` throw, and every item after it was
  skipped until the next tick. Each item is now enqueued on its own, and
  errors are logged. A test covers it.
- **The partner code loop had no end.** `freeCode` looped until it found a
  free code, so a full code space would have hung the request. It now stops
  after 1000 tries with `CODE_TAKEN`.
- **Shutdown cut jobs short.** `queue.stop()` returned at once, so a job
  could be killed mid-way. It now waits up to 30 s, and the server awaits it
  after closing HTTP.
- **Docs that did not match the code** (each fixed after reading the code):
  - `whatsapp.md`: template values, retries (Graph rate limits: fixed 60 s;
    HTTP 429 honours `Retry-After`), and two connections on one unit (the
    oldest is used).
  - `engine.md`: OAuth step 4, modes and accounts.
  - `flipkart.md`: there is no seller-ID field.
  - `tally.md`: the operator row and the REMOTEID wording.
  - `docs/api/README.md`: WhatsApp and Auth.
  - `tests/README.md`: the shared test database.
  - `stage-4-report.md`: `stock.changed` does have a listener (the
    integration scheduler).
- **Earlier report error, corrected in Stage 10:** the Stage 9 summary said
  "today (12 Nov)". The docs were already corrected to 14 Nov 2026.

## Verification

- **Jest with coverage, full log kept:** 528/528 tests in 47 suites, in
  286 s. Up from 517 in Stage 10. `business-scenario` passed.
- **Coverage:** statements 91.1%, branches 76.4%, functions 93.4%, lines
  95.3%. `sessionCookie.js` is at 100% of statements.
- **Lint:** backend and frontend both 0 problems (from 4 + 3 warnings).
  - Fixed in `migrations.test.js`, `authController.me`, `partnerService`,
    `seed.js`, `LineItemsEditor`, `TransfersPage` and `UnitsPage`.
- **Build:** passes with no chunk-size warning.
  - First load: `index` 56 kB, `react` 262 kB, `state` 86 kB.
  - Loaded on demand: `charts` 401 kB, `PlatformPage` 69 kB, `BillingPage`
    32 kB, `StockImportPage` 15 kB.
- **OpenAPI:** 191 paths (`/auth/logout` added). The route-coverage test
  passes.
- **Browser run** (Playwright, production build, staging mode):
  - Sign-in sets `sf_session` (HttpOnly, Strict, `/api`), and
    `document.cookie` can't see it.
  - localStorage holds only `signedIn` and the profile.
  - Dashboard, Inventory, Reports, Billing, Job work and Stock import each
    load their own chunk.
  - The template download works through the cookie.
  - **Sign out** removes the cookie, and `/api/auth/me` then answers 401.
  - A cookie-only POST without the header gets 403 `CSRF_CHECK_FAILED`.
  - The operator (U2) has no Stock import, Tally or Billing in the menu.
    Opening `/imports` or `/integrations/tally` directly lands on the
    Dashboard, which confirms the `tally.md` wording.
  - The owner console loads.
  - The only console errors were the two the test caused on purpose (401
    and 403).
- **Worker smoke test** against a local MongoDB:
  - It started with the 6 job types and the reminders.
  - It stopped cleanly on SIGTERM.
  - Without `MONGO_URI` it exits with a message.
  - The smoke database was dropped afterwards.

## Migrations

None.

## Known limits

- **No two-factor sign-in.** Admins and `PLATFORM_ADMINS` logins should use
  strong, unique passwords.
- **Sign-out does not cancel copied tokens.** API tokens copied out of a
  login answer stay valid until they expire (8 h) or the password changes.
- **The Dockerfile has never been built.** Docker is not available in this
  sandbox. Render uses `npm start` and doesn't need it. Run `docker build .`
  on a PC before relying on it.
- **Low-coverage files.** These depend on external services and are covered
  by staging checks instead:
  - `monitoring.js` (Sentry) 20%;
  - the real Razorpay gateway 29%;
  - `logger.js` 63%;
  - `errorHandler.js` 64%.
- **The Stage 6 flake.** The single `business-scenario` failure was not
  reproduced, so its cause is still unknown.
- **Unchanged from Stage 10:**
  - no automatic recurring debit;
  - no refunds from the Platform page;
  - renewal reminders by email only.
- **The bridge needs Node.js** on the Tally PC (unchanged from Stage 5).

## Next

The 11 build stages are finished. The documentation package followed
(`docs/package/`: 19 sections plus `StockFlow-Cloud-Documentation.docx`,
built by `scripts/build-docs-package.py`). Writing it also fixed these docs
to match the code:

- the architecture overview (client auth, code splitting);
- the security guide (uploads were described in the future tense);
- the module table in billing-and-plans (Job work and WhatsApp were
  missing);
- business-workflows, which gained §10 Brands and §11 Job work.

Next is go-live:

1. Atlas.
2. Render with `PLATFORM_ADMINS`, `APP_URL` on https and the Razorpay live
   keys.
3. The webhook.
4. A staging copy first.
