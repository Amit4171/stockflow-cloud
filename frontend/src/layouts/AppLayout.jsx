// App shell: sidebar menu (filtered by role and plan), unit switcher,
// subscription banner, and the page area.

import { Suspense, useEffect, useState } from 'react';
import { NavLink, Outlet, useLocation } from 'react-router';
import { useDispatch } from 'react-redux';
import {
  LayoutDashboard, Boxes, Package, Factory, ShoppingCart, ArrowLeftRight, Receipt, BarChart3,
  Building2, Users, Truck, Contact, ScrollText, LogOut, Menu, X, Lock, CreditCard, Globe, Warehouse, Barcode, FileUp, Gauge, Calculator, PlugZap, Hammer, Tags } from 'lucide-react';
import { logout, profileLoaded } from '../features/auth/authSlice';
import { unitSelected } from '../features/ui/uiSlice';
import { useLogoutMutation, useMeQuery } from '../features/auth/authApi';
import { api } from '../services/api';
import { useSession } from '../hooks/useSession';
import { Select, Spinner, cx } from '../components/ui';
import Toaster from '../components/common/Toaster';
import UpgradePrompt from '../components/billing/UpgradePrompt';
import SubscriptionBanner from '../components/billing/SubscriptionBanner';
import { STATE_LABELS } from '../utils/plans';

const NAV = [
  { section: 'Overview', items: [{ to: '/', label: 'Dashboard', icon: LayoutDashboard, end: true }] },
  {
    section: 'Operations',
    items: [
      { to: '/inventory', label: 'Inventory', icon: Boxes },
      { to: '/products', label: 'Items', icon: Package },
      { to: '/skus', label: 'Company SKUs', icon: Barcode },
      { to: '/warehouses', label: 'Warehouses', icon: Warehouse },
      { to: '/stock-control', label: 'Stock control', icon: Gauge },
      { to: '/imports', label: 'Stock import', icon: FileUp, permission: 'imports:write' },
      { to: '/purchases', label: 'Purchasing', icon: ShoppingCart, module: 'purchasing' },
      { to: '/manufacturing', label: 'Manufacturing', icon: Factory, module: 'manufacturing' },
      { to: '/job-work', label: 'Job work', icon: Hammer, module: 'jobwork' },
      { to: '/transfers', label: 'Stock transfers', icon: ArrowLeftRight, module: 'transfers' },
      { to: '/sales', label: 'Sales & invoices', icon: Receipt, module: 'sales' },
    ],
  },
  {
    section: 'Insights',
    items: [{ to: '/reports', label: 'Reports', icon: BarChart3 }],
  },
  {
    section: 'Integrations',
    items: [
      { to: '/integrations', label: 'Control Centre', icon: PlugZap, permission: 'integrations:read', end: true },
      { to: '/integrations/tally', label: 'Tally', icon: Calculator, permission: 'integrations:read' },
    ],
  },
  {
    section: 'Master data',
    items: [
      { to: '/suppliers', label: 'Suppliers', icon: Truck, module: ['purchasing', 'jobwork'] },
      { to: '/customers', label: 'Customers', icon: Contact, module: 'sales' },
      { to: '/brands', label: 'Brands', icon: Tags },
      { to: '/units', label: 'Business units', icon: Building2 },
      { to: '/users', label: 'Users', icon: Users, permission: 'users:manage' },
      { to: '/audit', label: 'Audit log', icon: ScrollText, permission: 'audit:read' },
    ],
  },
  {
    section: 'Account',
    items: [
      { to: '/billing', label: 'Plan & billing', icon: CreditCard, permission: 'billing:manage' },
      { to: '/platform', label: 'Platform', icon: Globe, platformOnly: true },
    ],
  },
];

// What the StockFlow team sees: only the Platform page, no customer screens.
const OWNER_NAV = [
  { section: 'StockFlow team', items: [{ to: '/platform', label: 'Customers & revenue', icon: Globe }] },
];

function Sidebar({ onNavigate }) {
  const { can, has, user, company } = useSession();
  const nav = company?.internal ? OWNER_NAV : NAV;
  return (
    <nav className="flex h-full flex-col bg-slate-900 text-slate-300">
      <div className="flex items-center gap-2.5 px-5 py-5">
        <img src="/favicon.svg" alt="" className="h-8 w-8" />
        <div>
          <p className="text-sm font-semibold text-white">StockFlow</p>
          <p className="text-[11px] text-slate-400">{company?.internal ? 'Owner console' : 'Inventory & manufacturing'}</p>
        </div>
      </div>
      <div className="flex-1 space-y-5 overflow-y-auto px-3 pb-6">
        {nav.map((group) => {
          // Modules outside the plan stay visible with a lock, so people know
          // they exist; the page itself explains how to get them.
          const items = group.items.filter((i) => (!i.permission || can(i.permission)) && (!i.platformOnly || user?.platformAdmin));
          if (!items.length) return null;
          return (
            <div key={group.section}>
              <p className="px-2 pb-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-500">{group.section}</p>
              {items.map(({ to, label, icon: Icon, end, module }) => (
                <NavLink
                  key={to}
                  to={to}
                  end={end}
                  onClick={onNavigate}
                  className={({ isActive }) => cx(
                    'flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm transition-colors',
                    isActive ? 'bg-slate-800 text-white' : 'hover:bg-slate-800/60 hover:text-white',
                  )}
                >
                  <Icon className="h-4 w-4" />
                  <span className="flex-1">{label}</span>
                  {module && !has(module) && <Lock className="h-3.5 w-3.5 text-slate-500" />}
                </NavLink>
              ))}
            </div>
          );
        })}
      </div>
    </nav>
  );
}

export default function AppLayout() {
  const dispatch = useDispatch();
  const location = useLocation();
  const { user, units, activeUnit, company, subscription, can } = useSession();
  const [mobileOpen, setMobileOpen] = useState(false);

  // Refresh role and unit access on load, so admin changes show up without re-login.
  const { data: me } = useMeQuery();
  useEffect(() => {
    if (me?.data) dispatch(profileLoaded(me.data));
  }, [me, dispatch]);

  useEffect(() => setMobileOpen(false), [location.pathname]);

  const [endSession] = useLogoutMutation();
  const signOut = async () => {
    // Clear the cookie first; sign out locally even if the server can't be reached.
    await endSession().catch(() => {});
    dispatch(logout());
    dispatch(api.util.resetApiState());
  };

  return (
    <div className="flex h-full">
      <aside className="no-print hidden w-60 shrink-0 lg:block">
        <Sidebar />
      </aside>

      {mobileOpen && (
        <div className="fixed inset-0 z-30 lg:hidden">
          <div className="absolute inset-0 bg-slate-900/50" onClick={() => setMobileOpen(false)} />
          <aside className="relative h-full w-64">
            <Sidebar onNavigate={() => setMobileOpen(false)} />
          </aside>
        </div>
      )}

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="no-print flex h-14 shrink-0 items-center gap-3 border-b border-slate-200 bg-white px-4 lg:px-6">
          <button type="button" className="rounded-md p-1.5 text-slate-500 hover:bg-slate-100 lg:hidden" onClick={() => setMobileOpen((o) => !o)} aria-label="Toggle menu">
            {mobileOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
          </button>

          <div className={cx('flex items-center gap-2', company?.internal && 'hidden')}>
            <Building2 className="hidden h-4 w-4 text-slate-400 sm:block" />
            <Select value={activeUnit} onChange={(e) => dispatch(unitSelected(e.target.value))} className="w-56 py-1.5" aria-label="Business unit">
              <option value="">All my units</option>
              {units.map((u) => (
                <option key={u._id} value={u._id}>{u.code} · {u.name}</option>
              ))}
            </Select>
          </div>

          <div className="ml-auto flex items-center gap-3">
            {company?.internal && <span className="rounded-full bg-slate-900 px-2.5 py-1 text-xs font-semibold text-white">StockFlow owner</span>}
            {subscription && !company?.internal && (
              <NavLink to={can('billing:manage') ? '/billing' : '#'} className="hidden items-center gap-2 rounded-lg border border-slate-200 px-2.5 py-1 text-xs md:flex" title={company?.name}>
                <span className="max-w-[10rem] truncate font-medium text-slate-700">{company?.name}</span>
                <span className={cx('rounded-full px-1.5 py-0.5 font-semibold', subscription.state === 'trialing' ? 'bg-violet-50 text-violet-700' : ['expired', 'suspended'].includes(subscription.state) ? 'bg-rose-50 text-rose-700' : subscription.state === 'past_due' ? 'bg-amber-50 text-amber-800' : 'bg-brand-50 text-brand-700')}>
                  {subscription.state === 'trialing' ? `Trial · ${subscription.daysLeft}d` : subscription.state === 'active' || subscription.state === 'free' ? subscription.planName : STATE_LABELS[subscription.state]?.label}
                </span>
              </NavLink>
            )}
            <NavLink to="/account" className="flex items-center gap-3 rounded-lg px-1 hover:bg-slate-50" title="My account and password">
              <div className="hidden text-right sm:block">
                <p className="text-sm font-medium text-slate-800">{user?.name}</p>
                <p className="text-xs capitalize text-slate-500">{user?.role}</p>
              </div>
              <span className="flex h-8 w-8 items-center justify-center rounded-full bg-brand-100 text-sm font-semibold text-brand-700">
                {user?.name?.charAt(0)}
              </span>
            </NavLink>
            <button type="button" onClick={signOut} className="rounded-md p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-700" title="Sign out">
              <LogOut className="h-4 w-4" />
            </button>
          </div>
        </header>

        <SubscriptionBanner />
        <main className="flex-1 overflow-y-auto">
          <div className="mx-auto max-w-7xl px-4 py-6 lg:px-6">
            <Suspense fallback={<Spinner />}><Outlet /></Suspense>
          </div>
        </main>
      </div>
      <Toaster />
      <UpgradePrompt />
    </div>
  );
}
