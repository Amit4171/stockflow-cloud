# 4. Multi-tenancy and data isolation

Detailed documents: [../security/README.md](../security/README.md) (Company
isolation) and [../user-guides/billing-and-plans.md](../user-guides/billing-and-plans.md)
§8.

## Model

All customers share **one database**. Every company-owned record carries a
`tenant` field. There is no per-customer database, so migrations, backups and
reports cover everyone at once.

## How isolation is enforced

1. **Tenant context.** `authenticate` puts the signed-in user's company in an
   `AsyncLocalStorage` context (`security/tenantContext.js`). Every database
   call during that request runs "as" that company.
2. **The `tenantScope` plugin** (`models/plugins/tenantScope.js`) is on every
   company-owned model. It:
   - adds the company to every find, count, update and delete;
   - adds it to aggregations, **including joins** (`$lookup`, `$unionWith`,
     `$graphLookup`) into other company collections;
   - scopes every `bulkWrite` operation;
   - refuses to save, `insertMany` or `bulkWrite` a record labelled for
     another company;
   - **throws if a query runs with no company at all**, so a forgotten
     context fails loudly instead of leaking data.
3. **Background jobs** run inside the job's own company context (`withTenant`).
   Platform screens and schedulers use `runAsSystem()` on purpose, and must
   set the company explicitly.
4. **Unique indexes include the tenant** (item codes, document numbers,
   SKUs, channel order ids). One company's numbers never clash with
   another's.
5. **Raw driver calls** (`Model.collection.*`) bypass the plugin. They are
   allowed only in migrations and backups.

## Inside a company

- **Units:** non-admin users have a list of units. Lists are filtered to
  them, and naming another unit explicitly gives **403**, not an empty list.
- **Brands:** a user tied to brands only sees units of those brands.
- **Transfers** are the one document two units share. The source dispatches
  or cancels; only the destination receives.

## Platform owner access

- The owner screens need the login's email in `PLATFORM_ADMINS` (there is no
  default in production).
- Each owner action on a customer account is written to `PlatformAuditLog`.
- The integration health view shows counts and states only, never error
  texts, orders or items. Internal StockFlow companies are left out.

## Evidence

- `tests/integration/tenancy.test.js`: another company's stock, documents
  and aggregations can't be reached.
- `tests/integration/access.test.js` and `brands.test.js`: unit and brand
  scoping.
- `tests/integration/platform-audit.test.js`: owner actions are logged.
- Every integration test runs inside a tenant, so a missing context makes it
  fail.

## Data is never deleted because of billing

An unpaid company becomes read-only after 7 days of grace. Its data stays.
Items, partners and units are deactivated, never deleted, because historical
movements refer to them.
