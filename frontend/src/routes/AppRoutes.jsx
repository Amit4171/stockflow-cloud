// All screens and their URLs (moved here from App.jsx in Stage 1). Route guards hide pages the user's role or the
// company's plan doesn't allow - the backend enforces the same rules anyway.

import { lazy } from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router';
import { useSelector } from 'react-redux';
import { selectSignedIn, selectUser } from '../features/auth/authSlice';
import { useSession } from '../hooks/useSession';
import AppLayout from '../layouts/AppLayout';
import LoginPage from '../pages/auth/LoginPage';
const DashboardPage = lazy(() => import('../pages/dashboard/DashboardPage'));
const InventoryPage = lazy(() => import('../pages/inventory/InventoryPage'));
const ProductsPage = lazy(() => import('../pages/inventory/ProductsPage'));
const PurchasesPage = lazy(() => import('../pages/operations/PurchasesPage'));
const ManufacturingPage = lazy(() => import('../pages/operations/ManufacturingPage'));
const TransfersPage = lazy(() => import('../pages/operations/TransfersPage'));
const JobWorkPage = lazy(() => import('../pages/operations/JobWorkPage'));
const BrandsPage = lazy(() => import('../pages/master-data/BrandsPage'));
const SalesPage = lazy(() => import('../pages/operations/SalesPage'));
const ReportsPage = lazy(() => import('../pages/reports/ReportsPage'));
const PartnersPage = lazy(() => import('../pages/master-data/PartnersPage'));
const UnitsPage = lazy(() => import('../pages/master-data/UnitsPage'));
const WarehousesPage = lazy(() => import('../pages/inventory/WarehousesPage'));
const CompanySkusPage = lazy(() => import('../pages/inventory/CompanySkusPage'));
const StockControlPage = lazy(() => import('../pages/inventory/StockControlPage'));
const StockImportPage = lazy(() => import('../pages/inventory/StockImportPage'));
const TallyPage = lazy(() => import('../pages/integrations/TallyPage'));
const IntegrationsPage = lazy(() => import('../pages/integrations/IntegrationsPage'));
const IntegrationDetailPage = lazy(() => import('../pages/integrations/IntegrationDetailPage'));
const UsersPage = lazy(() => import('../pages/master-data/UsersPage'));
const AuditLogPage = lazy(() => import('../pages/master-data/AuditLogPage'));
const BillingPage = lazy(() => import('../pages/account/BillingPage'));
const PlatformPage = lazy(() => import('../pages/platform/PlatformPage'));
const NotFoundPage = lazy(() => import('../pages/errors/NotFoundPage'));
const AccountPage = lazy(() => import('../pages/account/AccountPage'));
import ResetPasswordPage from '../pages/auth/ResetPasswordPage';
import LockedModule from '../components/billing/LockedModule';

// Every page except Login is loaded on first visit (Stage 11), so the first
// download is the shell only. AppLayout shows a spinner while a page loads.

function RequireAuth({ children }) {
  const token = useSelector(selectSignedIn);
  const user = useSelector(selectUser);
  const { pathname } = useLocation();
  if (!token) return <Navigate to="/login" replace />;
  // A password someone else chose (owner set-up, admin invite) must be replaced
  // first. The API enforces this too; this just takes the user to the right page.
  if (user?.mustChangePassword && pathname !== '/account') return <Navigate to="/account" replace />;
  return children;
}

function RequirePermission({ permission, children }) {
  const { can } = useSession();
  return can(permission) ? children : <Navigate to="/" replace />;
}

// Pages for modules outside the company's plan show an upgrade card instead.
function RequireModule({ module, children }) {
  const { has } = useSession();
  return has(module) ? children : <LockedModule module={[].concat(module)[0]} />;
}

// The StockFlow team's own login has no stock of its own - send it to Platform.
function Home() {
  const { company, user } = useSession();
  if (!company?.internal) return <DashboardPage />;
  if (user?.platformAdmin) return <Navigate to="/platform" replace />;
  // An internal login that is not in PLATFORM_ADMINS: sending it to /platform
  // would bounce straight back here (a blank page), so say what's wrong.
  return (
    <div className="mx-auto mt-16 max-w-md rounded-xl border border-amber-200 bg-amber-50 p-6 text-sm text-amber-900">
      <p className="font-semibold">This StockFlow team login has no owner access</p>
      <p className="mt-2">Add this email to PLATFORM_ADMINS on the server (comma-separated) and restart it, then sign in again.</p>
    </div>
  );
}

function RequirePlatformAdmin({ children }) {
  const { user } = useSession();
  return user?.platformAdmin ? children : <Navigate to="/" replace />;
}

export default function AppRoutes() {
  const token = useSelector(selectSignedIn);
  return (
    <Routes>
      <Route path="/login" element={token ? <Navigate to="/" replace /> : <LoginPage />} />
      <Route path="/reset-password" element={<ResetPasswordPage />} />
      <Route element={<RequireAuth><AppLayout /></RequireAuth>}>
        <Route index element={<Home />} />
        <Route path="account" element={<AccountPage />} />
        <Route path="inventory" element={<InventoryPage />} />
        <Route path="products" element={<ProductsPage />} />
        <Route path="warehouses" element={<WarehousesPage />} />
        <Route path="skus" element={<CompanySkusPage />} />
        <Route path="stock-control" element={<StockControlPage />} />
        <Route path="imports" element={<RequirePermission permission="imports:write"><StockImportPage /></RequirePermission>} />
        <Route path="imports/:id" element={<RequirePermission permission="imports:write"><StockImportPage /></RequirePermission>} />
        <Route path="integrations" element={<RequirePermission permission="integrations:read"><IntegrationsPage /></RequirePermission>} />
        <Route path="integrations/tally" element={<RequirePermission permission="integrations:read"><TallyPage /></RequirePermission>} />
        <Route path="integrations/:id" element={<RequirePermission permission="integrations:read"><IntegrationDetailPage /></RequirePermission>} />
        <Route path="purchases" element={<RequireModule module="purchasing"><PurchasesPage /></RequireModule>} />
        <Route path="manufacturing" element={<RequireModule module="manufacturing"><ManufacturingPage /></RequireModule>} />
        <Route path="transfers" element={<RequireModule module="transfers"><TransfersPage /></RequireModule>} />
        <Route path="job-work" element={<RequireModule module="jobwork"><JobWorkPage /></RequireModule>} />
        <Route path="brands" element={<BrandsPage />} />
        <Route path="sales" element={<RequireModule module="sales"><SalesPage /></RequireModule>} />
        <Route path="reports" element={<ReportsPage />} />
        <Route path="suppliers" element={<RequireModule module={['purchasing', 'jobwork']}><PartnersPage kind="supplier" /></RequireModule>} />
        <Route path="customers" element={<RequireModule module="sales"><PartnersPage kind="customer" /></RequireModule>} />
        <Route path="units" element={<UnitsPage />} />
        <Route path="users" element={<RequirePermission permission="users:manage"><UsersPage /></RequirePermission>} />
        <Route path="audit" element={<RequirePermission permission="audit:read"><AuditLogPage /></RequirePermission>} />
        <Route path="billing" element={<RequirePermission permission="billing:manage"><BillingPage /></RequirePermission>} />
        <Route path="platform" element={<RequirePlatformAdmin><PlatformPage /></RequirePlatformAdmin>} />
        <Route path="*" element={<NotFoundPage />} />
      </Route>
    </Routes>
  );
}
