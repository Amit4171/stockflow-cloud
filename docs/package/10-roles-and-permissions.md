# 10. Roles and permissions

Source of truth: `backend/src/config/permissions.js` (server). It is mirrored
in `frontend/src/utils/permissions.js` only to hide buttons. Detailed
documents: [../api/README.md](../api/README.md) (Roles) and
[../user-guides/business-workflows.md](../user-guides/business-workflows.md)
(What each role does day to day).

## Three layers

1. **Role:** `admin`, `manager`, `operator` or `viewer`. Each company has its
   own users and roles.
2. **Units, and optionally brands:** non-admins work only in the units given
   to them. A user tied to brands sees only those brands' units.
3. **Plan modules:** even an admin can't use a module the company hasn't
   bought (402).

The **platform owner** is separate: a login whose email is in
`PLATFORM_ADMINS` opens the Platform pages across companies.

## Role table

✓ = allowed. Viewers can read what their units allow and nothing else.

| Permission | Admin | Manager | Operator | What it covers |
|---|---|---|---|---|
| `users:manage`, `units:manage` | ✓ | | | users, units |
| `brands:manage` | ✓ | | | brands |
| `billing:manage` | ✓ | | | plan, payments, quotes |
| `settings:stock` | ✓ | | | stock rules (reserve on confirm, buffers, returns) |
| `inventory:reconcile_fix` | ✓ | | | applying a stock-check fix |
| `integrations:manage` | ✓ | | | connecting, pairing, credentials, mapping |
| `integrations:read`, `integrations:operate` | ✓ | ✓ | | watching syncs, retrying, fixing postings |
| `audit:read` | ✓ | ✓ | | audit log |
| `products:write`, `skus:write`, `bom:write` | ✓ | ✓ | | items, company SKUs, BOMs |
| `inventory:adjust`, `inventory:hold`, `inventory:reconcile` | ✓ | ✓ | | adjustments, holds, safety stock, stock checks |
| `warehouses:manage` | ✓ | ✓ | | warehouses in their units |
| `imports:write`, `channels:allocate` | ✓ | ✓ | | stock import, channel shares |
| `jobs:manage` | ✓ | ✓ | | background jobs screen |
| `partners:write` | ✓ | ✓ | | suppliers, customers |
| `invoices:write` | ✓ | ✓ | | invoices |
| `jobwork:close` | ✓ | ✓ | | closing job work, writing off material |
| `inventory:move` | ✓ | ✓ | ✓ | moves between warehouses of one unit |
| `purchases:write`, `receipts:write` | ✓ | ✓ | ✓ | POs, GRNs |
| `production:write` | ✓ | ✓ | ✓ | production orders |
| `transfers:write` | ✓ | ✓ | ✓ | transfers |
| `sales:write` | ✓ | ✓ | ✓ | sales orders, dispatch |
| `channel_orders:write` | ✓ | ✓ | ✓ | channel order actions |
| `jobwork:write` | ✓ | ✓ | ✓ | job work orders, send, receive |

## Behaviour to know

- **Admins see every unit.** Others get 403 for a unit outside their list,
  not an empty list.
- **Transfers:** only the destination unit can receive.
- **Hidden screens:** Stock import, Tally and Billing are hidden for
  operators, and opening their address directly lands on the Dashboard
  (checked in the Stage 11 browser run).
- **Signing out other devices:** deactivating a user locks out their
  existing session at once. A password change or reset signs out every other
  device.
- **Temporary passwords:** a person given a password by an admin or the
  owner must choose their own first.

## Demo logins (only with demo data)

| Email | Password | Role |
|---|---|---|
| `admin@stockflow.dev` | `Admin@123` | admin (Aqualine, Growth) |
| `manager.u1@stockflow.dev` | `Manager@123` | manager, U1 |
| `operator.u2@stockflow.dev` | `Operator@123` | operator, U2 |
| `viewer@stockflow.dev` | `Viewer@123` | viewer |
| `owner@stockflow.dev` | `Owner@123` | platform owner (needs `PLATFORM_ADMINS`) |
