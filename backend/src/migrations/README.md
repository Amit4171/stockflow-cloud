# migrations

Database changes that must run once on every existing database - for example
renaming the Pro plan to Business (`0001-rename-plans.js`).

- They run automatically when the API starts (`RUN_MIGRATIONS_ON_START=false`
  turns that off) or by hand: `npm run migrate`, `npm run migrate -- --status`.
- Each one runs once; finished ones are recorded in the `migrations` collection.
- **Back up first** on real data: `npm run backup`.
- Write them additive and safe to re-run. Never delete customer data in a
  migration; mark it inactive instead.

Current migrations: `0001-rename-plans`, `0002-warehouses-and-company-skus`,
`0003-stock-holds-and-reservations`, `0004-brands-and-job-work`,
`0005-price-book`. What each one
does is in `docs/database/design.md` (Migrations).

How to add one: create the next number (`0006-<name>.js`; files are found by
name, there is no list to register in) exporting `description`, optional
`backupFirst: true` and an idempotent `up({ db, log })`. Add a test next to
`tests/integration/migration-0004.test.js` (0005 is tested in
`tests/integration/owner-control.test.js`).
