# 18. Known limits and roadmap

Collected from the stage reports (`docs/audit/stage-1` to `stage-11`, "Known
limits"), and still true after Stage 11.

## Known limits

### Security and accounts

- **No two-factor sign-in.** Use strong unique passwords for admins and
  `PLATFORM_ADMINS`.
- **Sign-out does not cancel copied tokens.** A token copied for API use
  stays valid until it expires (8 h) or the password changes.
- **No outside penetration test yet.**

### Billing

- **No automatic recurring debit** (Razorpay Subscriptions / UPI AutoPay).
  Customers renew by paying, with banners and emails from 7 days before.
- **No refunds from the Platform page.** Refund in the Razorpay Dashboard.
- **Renewal reminders go by email only**, not WhatsApp.
- **Contracts and package changes.** A contract's agreed price applies to
  online renewal of the same package only. Changing the package online
  charges list prices, so the owner should end or edit the contract.
- **Plan history starts at Stage 10.** Earlier changes are only in payments
  and the owner log.
- **Price book drafts** can change prices, limits and plan contents, but
  can't invent new modules (code must know what a module unlocks).

### Stock and operations

- **Everything is INR.** There is no multi-currency.
- **Reorder alerts are worked out on read.** No job sends them, except
  WhatsApp stock alerts.
- **Transfers between brands with different GSTINs** are flagged; StockFlow
  does not raise the tax invoice.
- **Job work and ITC-04.** The 365-day GST date is shown; ITC-04 is not
  filed.

### Integrations

- **Not yet live with real accounts.** All five are built and simulated, and
  each stays "Pending External Configuration" until its keys are in and a
  live sync succeeds.
- **The Tally Bridge needs Node.js** on the Tally PC. There is no
  single-file installer yet, and code signing is recommended.
- **Amazon returns are not imported**, and FBA listings are left alone.
- **Flipkart** needs reconnecting every 180 days.
- **Simulated mode** imitates the platforms' behaviour, not their exact
  error texts.

### Platform

- **The Dockerfile has never been built.** Render does not need it.
- **No CI pipeline.** Run `npm test` before deploys.
- **No load tests** (speed under heavy load is not measured).
- **The health check** shows the process is up but does not test the
  database.
- **A one-off Stage 6 test failure** (`business-scenario` under coverage) was
  not reproduced, and its cause is unknown.
- **Low coverage** on code that needs live services (Sentry, the live
  Razorpay gateway, the logger, the error handler).

## Roadmap (suggested order)

| # | Item | Why | Size |
|---|---|---|---|
| 1 | Go live: accounts, keys, staging, first customers ([section 19](19-go-live-checklist.md)) | the software is ready | days, mostly waiting on KYC |
| 2 | First live connections: Tally pilot, then Shopify | proves the integrations with real data | 1-2 weeks each, mostly the customer's time |
| 3 | CI (GitHub Actions: tests, lint, build on every push) | catches mistakes before deploy | small |
| 4 | Two-factor sign-in (authenticator app, recovery codes), at least for admins and the owner | account takeover is the main remaining risk | medium |
| 5 | Recurring debit (UPI AutoPay / Razorpay Subscriptions) | fewer lapsed renewals | medium |
| 6 | Refunds and credit notes from the Platform page | support without the Razorpay dashboard | small to medium |
| 7 | Tally Bridge single-file installer, signed | easier installs at customer sites | medium |
| 8 | WhatsApp renewal reminders from StockFlow | better renewal rate | small (the engine exists) |
| 9 | Health check that pings the database, uptime monitor | earlier warning | small |
| 10 | Outside penetration test | before larger customers | external |
| 11 | Reorder suggestions and auto-POs, multi-currency, e-invoicing / e-way bills | customer requests | larger |
