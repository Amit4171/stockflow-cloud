// Reports: stock valuation, movements, manufacturing, purchases, sales,
// with charts and CSV export.

import { useState } from 'react';
import BrandSelect from '../../components/common/BrandSelect';
import { Link } from 'react-router';
import { Area, AreaChart, Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { Download } from 'lucide-react';
import { useReportQuery } from '../../features/reports/reportsApi';
import { useSession } from '../../hooks/useSession';
import { Button, Card, ErrorNote, Field, Input, PageHeader, Spinner, Tabs } from '../../components/ui';
import DataTable from '../../components/common/DataTable';
import { MovementBadge, TypeBadge } from '../../components/common/StatusBadge';
import { compactMoney, money, moneyExact, monthLabel, quantity } from '../../utils/format';
import { CHART_COLORS } from '../../constants';
import { downloadCsv } from '../../utils/csv';

const axis = { tick: { fontSize: 12, fill: '#64748b' }, axisLine: false, tickLine: false };

function StockReport({ params }) {
  const { data, isLoading, error } = useReportQuery({ name: 'stock', ...params });
  if (isLoading) return <Spinner />;
  if (error) return <ErrorNote error={error} />;
  const r = data.data;

  const exportCsv = () => downloadCsv('stock-valuation.csv', r.items, [
    { header: 'Unit', value: (x) => x.unitCode }, { header: 'Code', value: (x) => x.code }, { header: 'Item', value: (x) => x.name },
    { header: 'Type', value: (x) => x.type }, { header: 'Quantity', value: (x) => x.quantity }, { header: 'UoM', value: (x) => x.uom },
    { header: 'Avg cost', value: (x) => x.avgCost }, { header: 'Value', value: (x) => x.value },
  ]);

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
        {r.byUnit.map((u) => (
          <Card key={u.unitCode}>
            <p className="text-xs uppercase tracking-wide text-slate-500">{u.unitCode} · {u.unitName}</p>
            <p className="tabular mt-1 text-2xl font-semibold">{money(u.value)}</p>
            <p className="text-xs text-slate-500">{u.items} items</p>
          </Card>
        ))}
        <div className="rounded-xl bg-slate-900 p-5 text-white shadow-sm">
          <p className="text-xs uppercase tracking-wide text-slate-400">Total stock value</p>
          <p className="tabular mt-1 text-2xl font-semibold">{money(r.totalValue)}</p>
          <p className="text-xs text-slate-400">at moving average cost</p>
        </div>
      </div>
      <Card title="Valuation by item" padded={false} action={<Button size="sm" variant="secondary" icon={Download} onClick={exportCsv}>CSV</Button>}>
        <DataTable rows={r.items} columns={[
          { key: 'unitCode', header: 'Unit' },
          { key: 'code', header: 'Code', render: (x) => <span className="font-mono text-xs font-semibold">{x.code}</span> },
          { key: 'name', header: 'Item' },
          { key: 'type', header: 'Type', render: (x) => <TypeBadge type={x.type} /> },
          { key: 'quantity', header: 'Qty', align: 'right', render: (x) => `${quantity(x.quantity)} ${x.uom}` },
          { key: 'avgCost', header: 'Avg cost', align: 'right', render: (x) => moneyExact(x.avgCost) },
          { key: 'value', header: 'Value', align: 'right', render: (x) => <span className="font-medium">{money(x.value)}</span> },
        ]} />
      </Card>
    </div>
  );
}

function ManufacturingReport({ params }) {
  const { data, isLoading, error } = useReportQuery({ name: 'manufacturing', ...params });
  if (isLoading) return <Spinner />;
  if (error) return <ErrorNote error={error} />;
  const r = data.data;
  return (
    <div className="space-y-6">
      <Card title="Output and material cost by month">
        <ResponsiveContainer width="100%" height={260}>
          <BarChart data={r.byMonth}>
            <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#e2e8f0" />
            <XAxis dataKey="month" tickFormatter={monthLabel} {...axis} />
            <YAxis yAxisId="qty" {...axis} width={40} />
            <YAxis yAxisId="cost" orientation="right" tickFormatter={compactMoney} {...axis} width={56} />
            <Tooltip labelFormatter={monthLabel} formatter={(v, n) => (n === 'Material cost' ? money(v) : quantity(v))} />
            <Legend wrapperStyle={{ fontSize: 12 }} />
            <Bar yAxisId="qty" dataKey="produced" name="Units produced" fill={CHART_COLORS[0]} radius={[4, 4, 0, 0]} />
            <Bar yAxisId="cost" dataKey="cost" name="Material cost" fill={CHART_COLORS[1]} radius={[4, 4, 0, 0]} />
          </BarChart>
        </ResponsiveContainer>
      </Card>
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
        <Card title="Finished goods produced" padded={false}>
          <DataTable rows={r.byProduct} rowKey={(x) => x.code} columns={[
            { key: 'code', header: 'Item', render: (x) => `${x.code} · ${x.name}` },
            { key: 'orders', header: 'Orders', align: 'right' },
            { key: 'produced', header: 'Produced', align: 'right', render: (x) => quantity(x.produced) },
            { key: 'avgUnitCost', header: 'Avg unit cost', align: 'right', render: (x) => moneyExact(x.avgUnitCost) },
          ]} />
        </Card>
        <Card title="Raw material consumption" padded={false}>
          <DataTable rows={r.consumption} rowKey={(x) => x.code} columns={[
            { key: 'code', header: 'Material', render: (x) => `${x.code} · ${x.name}` },
            { key: 'quantity', header: 'Consumed', align: 'right', render: (x) => `${quantity(x.quantity)} ${x.uom}` },
            { key: 'value', header: 'Value', align: 'right', render: (x) => money(x.value) },
          ]} />
        </Card>
      </div>
    </div>
  );
}

function PurchasesReport({ params }) {
  const { data, isLoading, error } = useReportQuery({ name: 'purchases', ...params });
  if (isLoading) return <Spinner />;
  if (error) return <ErrorNote error={error} />;
  const r = data.data;
  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <Card><p className="text-xs uppercase text-slate-500">Received value</p><p className="tabular mt-1 text-2xl font-semibold">{money(r.receivedValue)}</p></Card>
        <Card><p className="text-xs uppercase text-slate-500">Goods receipts</p><p className="tabular mt-1 text-2xl font-semibold">{r.receipts}</p></Card>
        <Card><p className="text-xs uppercase text-slate-500">POs awaiting receipt</p><p className="tabular mt-1 text-2xl font-semibold">{r.pendingOrders}</p></Card>
      </div>
      <Card title="Ordered value by month">
        <ResponsiveContainer width="100%" height={240}>
          <AreaChart data={r.byMonth}>
            <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#e2e8f0" />
            <XAxis dataKey="month" tickFormatter={monthLabel} {...axis} />
            <YAxis tickFormatter={compactMoney} {...axis} width={56} />
            <Tooltip labelFormatter={monthLabel} formatter={(v) => money(v)} />
            <Area type="monotone" dataKey="value" name="Ordered" stroke={CHART_COLORS[4]} fill={CHART_COLORS[4]} fillOpacity={0.15} strokeWidth={2} />
          </AreaChart>
        </ResponsiveContainer>
      </Card>
      <Card title="By supplier" padded={false}>
        <DataTable rows={r.bySupplier} rowKey={(x) => x.code} columns={[
          { key: 'name', header: 'Supplier' },
          { key: 'orders', header: 'Orders', align: 'right' },
          { key: 'value', header: 'Value', align: 'right', render: (x) => money(x.value) },
        ]} />
      </Card>
    </div>
  );
}

function SalesReport({ params }) {
  const { data, isLoading, error } = useReportQuery({ name: 'sales', ...params });
  if (isLoading) return <Spinner />;
  if (error) return <ErrorNote error={error} />;
  const r = data.data;
  const revenue = r.byMonth.reduce((s, m) => s + m.revenue, 0);
  const margin = r.byMonth.reduce((s, m) => s + m.margin, 0);
  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-4">
        <Card><p className="text-xs uppercase text-slate-500">Revenue</p><p className="tabular mt-1 text-2xl font-semibold">{money(revenue)}</p></Card>
        <Card><p className="text-xs uppercase text-slate-500">Gross margin</p><p className="tabular mt-1 text-2xl font-semibold">{money(margin)}</p><p className="text-xs text-slate-500">{revenue ? Math.round((margin / revenue) * 100) : 0}% of revenue</p></Card>
        <Card><p className="text-xs uppercase text-slate-500">Unpaid invoices</p><p className="tabular mt-1 text-2xl font-semibold">{money(r.invoices.unpaid?.total)}</p><p className="text-xs text-slate-500">{r.invoices.unpaid?.count || 0} invoices</p></Card>
        <Card><p className="text-xs uppercase text-slate-500">Collected</p><p className="tabular mt-1 text-2xl font-semibold">{money(r.invoices.paid?.total)}</p><p className="text-xs text-slate-500">{r.invoices.paid?.count || 0} invoices</p></Card>
      </div>
      <Card title="Revenue and cost of goods sold">
        <ResponsiveContainer width="100%" height={260}>
          <BarChart data={r.byMonth}>
            <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#e2e8f0" />
            <XAxis dataKey="month" tickFormatter={monthLabel} {...axis} />
            <YAxis tickFormatter={compactMoney} {...axis} width={56} />
            <Tooltip labelFormatter={monthLabel} formatter={(v) => money(v)} />
            <Legend wrapperStyle={{ fontSize: 12 }} />
            <Bar dataKey="revenue" name="Revenue" fill={CHART_COLORS[0]} radius={[4, 4, 0, 0]} />
            <Bar dataKey="cost" name="COGS" fill={CHART_COLORS[2]} radius={[4, 4, 0, 0]} />
          </BarChart>
        </ResponsiveContainer>
      </Card>
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
        <Card title="Top products" padded={false}>
          <DataTable rows={r.byProduct} rowKey={(x) => x.code} columns={[
            { key: 'code', header: 'Item', render: (x) => `${x.code} · ${x.name}` },
            { key: 'quantity', header: 'Qty', align: 'right', render: (x) => quantity(x.quantity) },
            { key: 'revenue', header: 'Revenue', align: 'right', render: (x) => money(x.revenue) },
            { key: 'margin', header: 'Margin', align: 'right', render: (x) => money(x.margin) },
          ]} />
        </Card>
        <Card title="Top customers" padded={false}>
          <DataTable rows={r.byCustomer} rowKey={(x) => x.code} columns={[
            { key: 'name', header: 'Customer' },
            { key: 'orders', header: 'Orders', align: 'right' },
            { key: 'revenue', header: 'Revenue', align: 'right', render: (x) => money(x.revenue) },
          ]} />
        </Card>
      </div>
    </div>
  );
}

function MovementsReport({ params }) {
  const { data, isLoading, error } = useReportQuery({ name: 'movements', ...params });
  if (isLoading) return <Spinner />;
  if (error) return <ErrorNote error={error} />;
  return (
    <Card title="Inventory movement summary" padded={false}>
      <DataTable rows={data.data} rowKey={(x) => x.type} columns={[
        { key: 'type', header: 'Movement', render: (x) => <MovementBadge type={x.type} /> },
        { key: 'count', header: 'Entries', align: 'right' },
        { key: 'quantity', header: 'Net qty', align: 'right', render: (x) => quantity(x.quantity) },
        { key: 'value', header: 'Value', align: 'right', render: (x) => money(x.value) },
      ]} />
      <p className="border-t border-slate-100 px-5 py-3 text-xs text-slate-500">Quantities mix units of measure; use the movement ledger for item-level detail. Default range is the last 90 days.</p>
    </Card>
  );
}

// `needs` = plan modules the report depends on. Stock valuation is part of
// inventory core; the rest come with Advanced reports (+ their own module).
const REPORTS = {
  stock: { label: 'Stock valuation', component: StockReport, dated: false, needs: [] },
  manufacturing: { label: 'Manufacturing', component: ManufacturingReport, dated: true, needs: ['reports', 'manufacturing'] },
  purchases: { label: 'Purchases', component: PurchasesReport, dated: true, needs: ['reports', 'purchasing'] },
  sales: { label: 'Sales', component: SalesReport, dated: true, needs: ['reports', 'sales'] },
  movements: { label: 'Movements', component: MovementsReport, dated: true, needs: ['reports'] },
};

export default function ReportsPage() {
  const { activeUnit, has, can } = useSession();
  const [tab, setTab] = useState('stock');
  const available = Object.entries(REPORTS).filter(([, r]) => r.needs.every(has));
  const [range, setRange] = useState({ from: '', to: '' });
  const [brand, setBrand] = useState('');
  const Report = REPORTS[tab].component;
  const params = { unit: activeUnit, brand, ...(REPORTS[tab].dated && { from: range.from, to: range.to ? `${range.to}T23:59:59` : '' }) };

  return (
    <>
      <PageHeader title="Reports" description={`Figures for ${activeUnit ? 'the selected unit' : 'all your units'}. Change the unit in the top bar.`}>
        <BrandSelect filter value={brand} onChange={setBrand} className="w-48 self-end" />
        {REPORTS[tab].dated && (
          <div className="flex items-end gap-2">
            <Field label="From"><Input type="date" value={range.from} onChange={(e) => setRange({ ...range, from: e.target.value })} /></Field>
            <Field label="To"><Input type="date" value={range.to} onChange={(e) => setRange({ ...range, to: e.target.value })} /></Field>
          </div>
        )}
      </PageHeader>
      <div className="mb-5"><Tabs value={tab} onChange={setTab} tabs={available.map(([value, r]) => ({ value, label: r.label }))} /></div>
      <Report params={params} />
      {available.length < Object.keys(REPORTS).length && (
        <p className="mt-6 text-sm text-slate-500">
          {`${Object.keys(REPORTS).length - available.length} more report${Object.keys(REPORTS).length - available.length > 1 ? 's' : ''} (purchases, sales, manufacturing, movements) come with the Advanced reports module. `}
          {can('billing:manage') && <Link to="/billing?add=reports" className="font-medium text-brand-700 underline">Add it</Link>}
        </p>
      )}
      <p className="mt-6 text-xs text-slate-400">{REPORTS[tab].dated && !range.from && 'No start date: showing the last 6 months (90 days for movements). '}All amounts in INR.</p>
    </>
  );
}
