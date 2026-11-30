# 1. Executive summary

## What StockFlow Cloud is

An inventory and manufacturing system for Indian small and mid-sized
manufacturers with more than one unit (a showroom and a factory, several
godowns, a brand per firm). It is sold as a hosted subscription: many
customer companies share one deployment, each sees only its own data, and
each pays for the plan or modules it uses.

It started as **StockFlow**, a single-company MERN app (the original repo,
`stockflow`, HEAD `3a64efa`). Stages 0-11 turned it into **StockFlow Cloud**
(`stockflow-cloud`). The original repo is untouched.

## What was delivered (Stages 0-11)

| Stage | Delivered |
|---|---|
| 0 | Audit of the original app against the SaaS specification; the implementation matrix |
| 1 | Security and stability: strict headers, CSP, rate limits, password resets, forced password change, owner audit log, backups, Render blueprint |
| 2 | Warehouses inside a unit; company SKUs across units; warehouse-aware stock ledger |
| 3 | Central stock engine: reservations, holds, safety stock, channel orders, idempotent writes, nightly stock check, job queue |
| 4 | Stock import from CSV/Excel with preview and "as of" counts; channel stock shares |
| 5 | TallyPrime Bridge: every real stock movement posted to Tally exactly once |
| 6 | Integration engine and Integration Control Centre, with Simulated mode |
| 7 | Shopify, Amazon and Flipkart connectors with "Connect with ..." sign-in |
| 8 | WhatsApp Business automation: dispatch notices, payment reminders, stock alerts |
| 9 | Job work (material sent to processors) and brands inside one company |
| 10 | Owner Control Centre: price book, add-on modules, quotes, contracts, plan history, integration health |
| 11 | Production readiness: code splitting, HttpOnly cookie sessions with a CSRF check, separate worker, scheduler resilience, clean lint, docs checked against the code |

## State at handover

- **Tests:** 528 automated tests in 47 suites, all passing with coverage on.
  Statement coverage is 91%, line coverage 95%.
- **Quality checks:** lint is clean on the backend and frontend, and the
  production build passes.
- **API:** 191 documented API paths. A test fails if a route is missing from
  the docs.
- **Migrations:** five, all idempotent. Each backs up first and runs on its
  own at start-up.
- **External services:** every integration is built and verified in
  Simulated mode. Each one stays **Pending External Configuration** until its
  real account keys are entered and a live sync succeeds.

## What is needed to go live

The software is ready. The open items are accounts, keys and decisions only
you can make:

- Atlas, Render, the domain, SMTP and Razorpay KYC;
- the `PLATFORM_ADMINS` emails;
- the marketplace app registrations, if you want those connectors on day one.

See [section 19](19-go-live-checklist.md).

## Main limits to know about

The full list is in [section 18](18-known-limits-and-roadmap.md):

- no two-factor sign-in;
- no automatic recurring debit (customers renew by paying);
- no refunds from the Platform page;
- the Dockerfile has never been built;
- the Tally bridge needs Node.js on the Tally PC.
