# frontend

React 19 + Vite single-page app. Redux Toolkit / RTK Query for data, Tailwind
for styles, Recharts for charts.

## Folders (`src/`)

| Folder | What lives there |
|---|---|
| `pages/` | one file per screen, grouped like the sidebar (see below) |
| `layouts/` | app shell - sidebar, unit switcher, banners |
| `routes/` | `AppRoutes.jsx`: every URL, its guards, lazy loading |
| `components/common/` | shared pieces: data table, modal, stat card, status badge, toaster, unit / warehouse / brand pickers, line-item editor |
| `components/ui/` | basic building blocks (Button, Card, Input...) - change styles here |
| `components/billing/` | plan lock screen, upgrade prompt, payment hook, quotes |
| `components/integrations/`, `components/platform/` | pieces of the integration and owner screens |
| `features/` | API calls (RTK Query) and state, one folder per business area |
| `services/api.js` | base API client - adds the CSRF header, handles 401 |
| `hooks/`, `store/`, `utils/`, `constants/`, `styles/` | helpers, Redux store, formatting, constants, Tailwind entry |

### `pages/`

| Folder | Screens |
|---|---|
| `auth/` | LoginPage, ResetPasswordPage |
| `dashboard/` | DashboardPage |
| `inventory/` | InventoryPage, ProductsPage (Items), CompanySkusPage, WarehousesPage, StockControlPage, StockImportPage |
| `operations/` | PurchasesPage, ManufacturingPage, JobWorkPage, TransfersPage, SalesPage |
| `reports/` | ReportsPage |
| `integrations/` | IntegrationsPage (Control Centre), IntegrationDetailPage, TallyPage |
| `master-data/` | PartnersPage (suppliers and customers), BrandsPage, UnitsPage, UsersPage, AuditLogPage |
| `account/` | AccountPage (password), BillingPage (plan and billing) |
| `platform/` | PlatformPage (StockFlow team only) |
| `errors/` | NotFoundPage |

Naming: folders are lowercase kebab-case (`master-data`, `job-work`); React
components and pages are PascalCase files (`JobWorkPage.jsx`); hooks start
with `use`; API files end in `Api.js`, slices in `Slice.js`.

## Notes

- The frontend hides what a user can't use, but the **backend decides**. Never
  rely on a hidden button for security.
- Tailwind needs full class names written out (no `bg-${color}-500`).
- Queries for plan-gated modules use `skip: !has(module)` so a locked module
  doesn't trigger 402 errors.

## Run

From the repo root: `npm run dev:frontend` (port 5173, proxies `/api` to
port 4000). Production build: `npm run build` -> `dist/`.
