# features

One folder per business area: its API calls (RTK Query) and state. Screens
live in `src/pages` and use these.

| Folder | Area |
|---|---|
| `auth/` | sign-in, session (cookie), passwords |
| `billing/` | plans, checkout, quotes, owner Platform page |
| `brands/` | brands inside a company |
| `catalog/` | products, units, suppliers, customers, users |
| `integrations/` | Control Centre, connections, Tally, WhatsApp |
| `inventory/` | stock, movements, adjustments, holds, stock checks, imports |
| `job-work/` | job work orders and job workers |
| `purchasing/`, `sales/`, `transfers/`, `manufacturing/` | the four workflows |
| `reports/` | reports and dashboard |
| `warehouses/` | warehouses inside a unit |
| `ui/` | toasts and small UI state |
