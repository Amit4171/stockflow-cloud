// Home screen: key numbers and charts for the selected unit (or all units).

import { useState } from 'react';
import { Link } from 'react-router';
import { Bar, BarChart, CartesianGrid, Cell, Legend, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { AlertTriangle, ArrowLeftRight, Boxes, Factory, IndianRupee, Package, ShoppingCart, Wallet } from 'lucide-react';
import { useDashboardQuery } from '../../features/reports/reportsApi';
import { useSession } from '../../hooks/useSession';
import { Badge, Card, ErrorNote, PageHeader, Spinner } from '../../components/ui';
import StatCard from '../../components/common/StatCard';
import { MovementBadge } from '../../components/common/StatusBadge';
import { compactMoney, formatDateTime, humanize, money, monthLabel, quantity } from '../../utils/format';
import { CHART_COLORS } from '../../constants';
import BrandSelect from '../../components/common/BrandSelect';

export default function DashboardPage() {
  const { activeUnit, units, user } = useSession();
  const [brand, setBrand] = useState('');
  const { data, isLoading, error } = useDashboardQuery({ unit: activeUnit, brand });

  if (isLoading) return <Spinner label="Loading dashboard…" />;
  if (error) return <ErrorNote error={error} />;
  const d = data.data;
  const unitCodes = units.map((u) => u.code);
  const scopeLabel = `${activeUnit ? units.find((u) => u._id === activeUnit)?.name : 'all your units'}${brand ? ' in the chosen brand' : ''}`;

  return (
    <>
      <PageHeader title={`Good to see you, ${user.name.split(' ')[0]}`} description={`Here is what is happening across ${scopeLabel}.`}>
        <BrandSelect filter value={brand} onChange={setBrand} className="w-48" />
      </PageHeader>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard label="Inventory value" value={money(d.totals.inventoryValue)} hint={`${d.totals.products} active items`} icon={IndianRupee} />
        <StatCard label="Sales · 30 days" value={money(d.sales.last30Days)} hint={`${d.sales.orders30d} orders dispatched · ${d.sales.outstandingOrders} outstanding`} icon={Wallet} tone="teal" />
        <StatCard label="Purchases · 30 days" value={money(d.purchases.last30Days)} hint={`${d.purchases.pendingOrders} POs awaiting receipt`} icon={ShoppingCart} tone="sky" />
        <StatCard
          label="Low stock alerts"
          value={d.totals.lowStockCount}
          hint={d.totals.pendingTransfers ? `${d.totals.pendingTransfers} transfer(s) in flight` : 'No transfers in flight'}
          icon={AlertTriangle}
          tone={d.totals.lowStockCount ? 'rose' : 'teal'}
        />
      </div>

      <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard label="Production planned" value={d.manufacturing.planned} icon={Factory} tone="violet" />
        <StatCard label="In production" value={d.manufacturing.inProgress} hint="materials reserved" icon={Factory} tone="violet" />
        <StatCard label="Produced · 30 days" value={quantity(d.manufacturing.produced30d)} hint={`${d.manufacturing.completed30d} orders completed`} icon={Package} tone="indigo" />
        <StatCard label="Receivables" value={money(d.sales.receivables)} hint={`${d.sales.unpaidInvoices} unpaid invoices`} icon={Wallet} tone="amber" />
      </div>

      <div className="mt-6 grid grid-cols-1 gap-6 xl:grid-cols-3">
        <Card title="Sales by unit · last 6 months" className="xl:col-span-2">
          {d.salesTrend.length ? (
            <ResponsiveContainer width="100%" height={260}>
              <BarChart data={d.salesTrend} margin={{ left: 0, right: 8 }}>
                <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#e2e8f0" />
                <XAxis dataKey="month" tickFormatter={monthLabel} tick={{ fontSize: 12, fill: '#64748b' }} axisLine={false} tickLine={false} />
                <YAxis tickFormatter={compactMoney} tick={{ fontSize: 12, fill: '#64748b' }} axisLine={false} tickLine={false} width={56} />
                <Tooltip formatter={(v) => money(v)} labelFormatter={monthLabel} />
                <Legend wrapperStyle={{ fontSize: 12 }} />
                {unitCodes.map((code, i) => (
                  <Bar key={code} dataKey={code} stackId="sales" fill={CHART_COLORS[i % CHART_COLORS.length]} radius={i === unitCodes.length - 1 ? [4, 4, 0, 0] : 0} />
                ))}
              </BarChart>
            </ResponsiveContainer>
          ) : <p className="py-16 text-center text-sm text-slate-500">No dispatched sales yet.</p>}
        </Card>

        <Card title="Stock value by type">
          <ResponsiveContainer width="100%" height={200}>
            <PieChart>
              <Pie data={d.stockByType} dataKey="value" nameKey="type" innerRadius={52} outerRadius={80} paddingAngle={2}>
                {d.stockByType.map((entry, i) => <Cell key={entry.type} fill={CHART_COLORS[i % CHART_COLORS.length]} />)}
              </Pie>
              <Tooltip formatter={(v, name) => [money(v), humanize(name)]} />
            </PieChart>
          </ResponsiveContainer>
          <ul className="mt-2 space-y-1.5 text-sm">
            {d.stockByType.map((t, i) => (
              <li key={t.type} className="flex items-center justify-between">
                <span className="flex items-center gap-2 text-slate-600">
                  <span className="h-2.5 w-2.5 rounded-full" style={{ background: CHART_COLORS[i % CHART_COLORS.length] }} />
                  {humanize(t.type)}
                </span>
                <span className="tabular font-medium text-slate-800">{money(t.value)}</span>
              </li>
            ))}
          </ul>
        </Card>
      </div>

      <Card title="Unit performance · last 30 days" className="mt-6" padded={false}>
        <div className="grid grid-cols-1 divide-y divide-slate-100 md:grid-cols-2 md:divide-x md:divide-y-0">
          {d.unitPerformance.map((u) => (
            <div key={u.code} className="p-5">
              <div className="flex items-center justify-between">
                <div>
                  <p className="font-semibold text-slate-900">{u.code} · {u.name}</p>
                  <p className="text-xs capitalize text-slate-500">{u.type} unit · {u.items} items</p>
                </div>
                {u.lowStock > 0 ? <Badge tone="red">{u.lowStock} low</Badge> : <Badge tone="green">Stock healthy</Badge>}
              </div>
              <dl className="mt-4 grid grid-cols-3 gap-3 text-sm">
                <div><dt className="text-xs text-slate-500">Stock value</dt><dd className="tabular font-medium">{money(u.stockValue)}</dd></div>
                <div><dt className="text-xs text-slate-500">Revenue</dt><dd className="tabular font-medium">{money(u.revenue30d)}</dd></div>
                <div><dt className="text-xs text-slate-500">Produced</dt><dd className="tabular font-medium">{u.type === 'trading' && !u.produced30d ? '—' : quantity(u.produced30d)}</dd></div>
              </dl>
            </div>
          ))}
        </div>
      </Card>

      <div className="mt-6 grid grid-cols-1 gap-6 xl:grid-cols-2">
        <Card title="Reorder alerts" action={<Link to="/inventory?low=1" className="text-xs font-medium text-brand-600 hover:underline">View all</Link>} padded={false}>
          {d.lowStock.length ? (
            <ul className="divide-y divide-slate-100">
              {d.lowStock.map((row) => (
                <li key={row._id} className="flex items-center justify-between px-5 py-2.5 text-sm">
                  <div>
                    <p className="font-medium text-slate-800">{row.code} · {row.name}</p>
                    <p className="text-xs text-slate-500">Reorder level {quantity(row.reorderLevel)} {row.uom}</p>
                  </div>
                  <span className={`tabular font-semibold ${row.available <= 0 ? 'text-rose-600' : 'text-amber-600'}`}>{quantity(row.available)} {row.uom}</span>
                </li>
              ))}
            </ul>
          ) : <p className="px-5 py-10 text-center text-sm text-slate-500">Everything is above its reorder level.</p>}
        </Card>

        <Card title="Latest stock movements" action={<Link to="/inventory?tab=ledger" className="text-xs font-medium text-brand-600 hover:underline">Open ledger</Link>} padded={false}>
          <ul className="divide-y divide-slate-100">
            {d.recentMovements.map((m) => (
              <li key={m._id} className="flex items-center justify-between gap-3 px-5 py-2.5 text-sm">
                <div className="min-w-0">
                  <p className="truncate font-medium text-slate-800">{m.product?.code} · {m.product?.name}</p>
                  <p className="text-xs text-slate-500">{m.reference?.number} · {formatDateTime(m.occurredAt)}</p>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <MovementBadge type={m.type} />
                  <span className={`tabular w-14 text-right font-semibold ${m.quantity < 0 ? 'text-rose-600' : 'text-emerald-600'}`}>
                    {m.quantity > 0 ? '+' : ''}{quantity(m.quantity)}
                  </span>
                </div>
              </li>
            ))}
          </ul>
        </Card>
      </div>

      {d.totals.pendingTransfers > 0 && (
        <Link to="/transfers" className="mt-6 flex items-center gap-3 rounded-xl border border-violet-200 bg-violet-50 px-5 py-3 text-sm text-violet-800 hover:bg-violet-100">
          <ArrowLeftRight className="h-4 w-4" />
          {d.totals.pendingTransfers} stock transfer(s) waiting to be dispatched or received.
          <Boxes className="ml-auto h-4 w-4" />
        </Link>
      )}
    </>
  );
}
