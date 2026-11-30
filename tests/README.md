# tests

Jest + Supertest against a real (in-memory) MongoDB replica set, so
transactions behave exactly as in production. No setup needed.

- `unit/` - small pure functions (pricing, rounding, access rules, timers)
- `integration/` - real HTTP calls through the whole stack, one file per area
- `helpers/` - start/stop the database, build test data
- `end-to-end/` - `smoke.py`, a browser smoke test run against a live server with demo data (see its README; not part of `npm test`)
- frontend helpers have small tests next to the code (`frontend/src/**/*.test.mjs`): `npm run test:frontend`

Run everything: `npm test` (from the repo root). Coverage: `npx jest --coverage`.
One file runs at a time in a worker that is replaced above 300 MB (see
`jest.config.js`); don't add `--runInBand`, it turns that off.

## The test database

- One in-memory replica set for the whole run (`helpers/globalSetup.js`), and
  one database per Jest worker slot (`stockflow_test_<worker>`), reused by
  every file that slot runs. Making a new database per file grew mongod by
  about 15 MB a file until small machines ran out of memory.
- Each file starts clean: `connect()` empties every collection and runs
  `syncIndexes()` on every model. That builds the declared indexes and
  **drops any index a model does not declare**, so a test that recreates an
  old index (the migration tests do) must do it after `connect()`, inside
  the test.
- `useDatabase()` creates the default company, "Test Industries" on a large
  paid plan, before each test and empties every collection after it. A file
  that builds its data once in `beforeAll` instead shares that data between
  its tests, so a test that counts across the company (jobs, payments,
  tenants) should first delete what earlier tests left, or count only its
  own records.
- Billing tests create their own companies; most others run inside the
  default one through the tenant fallback (`setTestFallback`).

When you change business logic, add a test that would have failed before the
change. Every stage of work must finish with the full suite green.
