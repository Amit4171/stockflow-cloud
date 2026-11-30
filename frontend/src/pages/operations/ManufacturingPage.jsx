// BOMs and production orders: create, start, complete, cancel.

import { useMemo, useState } from 'react';
import { CheckCircle2, Play, Plus, XCircle, Ban } from 'lucide-react';
import {
  useBomsQuery, useCreateBomMutation, useCreateProductionOrderMutation, useDeactivateBomMutation, useProductionActionMutation, useProductionOrdersQuery,
} from '../../features/manufacturing/manufacturingApi';
import { useProductsQuery } from '../../features/catalog/catalogApi';
import { useInventoryQuery } from '../../features/inventory/inventoryApi';
import { useSession } from '../../hooks/useSession';
import { useNotify } from '../../hooks/useNotify';
import { canUseUnit } from '../../utils/permissions';
import { Badge, Button, Card, ErrorNote, Field, Input, PageHeader, Select, Tabs, Textarea, Toolbar } from '../../components/ui';
import DataTable, { Pagination } from '../../components/common/DataTable';
import Modal from '../../components/common/Modal';
import UnitSelect from '../../components/common/UnitSelect';
import WarehouseSelect from '../../components/common/WarehouseSelect';
import StatusBadge from '../../components/common/StatusBadge';
import LineItemsEditor, { toPayloadLines } from '../../components/common/LineItemsEditor';
import { formatDate, moneyExact, money, quantity } from '../../utils/format';

function NewBomModal({ onClose, defaultUnit }) {
  const notify = useNotify();
  const [create, { isLoading }] = useCreateBomMutation();
  const [form, setForm] = useState({ unit: defaultUnit, product: '', outputQuantity: 1, notes: '' });
  const [components, setComponents] = useState([{ product: '', quantity: '' }]);
  const { data: products } = useProductsQuery({ unit: form.unit, limit: 100, active: true }, { skip: !form.unit });
  const outputs = (products?.data || []).filter((p) => p.type !== 'raw_material');

  const submit = async () => {
    const lines = toPayloadLines(components);
    if (!form.unit || !form.product || !lines) return notify.error('Pick the output item and add at least one component');
    const ok = await notify.run(create({ ...form, outputQuantity: Number(form.outputQuantity) || 1, notes: form.notes || undefined, components: lines }), (r) => `BOM v${r.data.version} saved`);
    if (ok) onClose();
  };

  return (
    <Modal open size="lg" onClose={onClose} title="New bill of materials" subtitle="Saving a BOM for an item that already has one creates a new version and retires the old one."
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={isLoading} onClick={submit}>Save BOM</Button></>}>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <Field label="Unit"><UnitSelect value={form.unit} onChange={(unit) => { setForm({ ...form, unit, product: '' }); setComponents([{ product: '', quantity: '' }]); }} /></Field>
        <Field label="Produces">
          <Select value={form.product} onChange={(e) => setForm({ ...form, product: e.target.value })} placeholder="Select item">
            {outputs.map((p) => <option key={p._id} value={p._id}>{p.code} · {p.name}</option>)}
          </Select>
        </Field>
        <Field label="Output per run" hint="Usually 1"><Input type="number" min="0" step="any" value={form.outputQuantity} onChange={(e) => setForm({ ...form, outputQuantity: e.target.value })} /></Field>
      </div>
      <p className="mb-2 mt-5 text-sm font-medium text-slate-700">Components per run</p>
      <LineItemsEditor unit={form.unit} lines={components} onChange={setComponents} types={['raw_material', 'component']} qtyLabel="Qty per run" />
      <Field label="Notes" className="mt-4"><Textarea value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} /></Field>
    </Modal>
  );
}

function NewOrderModal({ onClose, defaultUnit }) {
  const notify = useNotify();
  const [create, { isLoading }] = useCreateProductionOrderMutation();
  const [form, setForm] = useState({ unit: defaultUnit, bom: '', quantity: '', plannedDate: '', notes: '' });
  const { data: boms } = useBomsQuery({ unit: form.unit, active: true, limit: 100 }, { skip: !form.unit });
  const { data: stock } = useInventoryQuery({ unit: form.unit, limit: 100 }, { skip: !form.unit });
  const bom = boms?.data.find((b) => b._id === form.bom);
  const available = Object.fromEntries((stock?.data || []).map((r) => [r.product._id, r.available]));
  const qty = Number(form.quantity) || 0;

  const submit = async () => {
    if (!form.bom || !(qty > 0)) return notify.error('Choose a BOM and a quantity');
    const ok = await notify.run(create({ unit: form.unit, bom: form.bom, warehouse: form.warehouse, quantity: qty, plannedDate: form.plannedDate || undefined, notes: form.notes || undefined }), (r) => `${r.data.number} planned`);
    if (ok) onClose();
  };

  return (
    <Modal open size="lg" onClose={onClose} title="New production order"
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={isLoading} onClick={submit}>Create order</Button></>}>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-4">
        <Field label="Unit" className="sm:col-span-2"><UnitSelect value={form.unit} onChange={(unit) => setForm({ ...form, unit, bom: '', warehouse: undefined })} /></Field>
        <Field label="Quantity"><Input type="number" min="0" step="any" value={form.quantity} onChange={(e) => setForm({ ...form, quantity: e.target.value })} /></Field>
        <Field label="Planned date"><Input type="date" value={form.plannedDate} onChange={(e) => setForm({ ...form, plannedDate: e.target.value })} /></Field>
        <WarehouseSelect unit={form.unit} value={form.warehouse} onChange={(warehouse) => setForm({ ...form, warehouse })} label="Materials from / output to" className="sm:col-span-4" />
        <Field label="What to make" className="sm:col-span-4">
          <Select value={form.bom} onChange={(e) => setForm({ ...form, bom: e.target.value })} placeholder={boms?.data.length === 0 ? 'No active BOMs in this unit' : 'Select item'}>
            {boms?.data.map((b) => <option key={b._id} value={b._id}>{b.product.code} · {b.product.name} (BOM v{b.version})</option>)}
          </Select>
        </Field>
      </div>

      {bom && (
        <div className="mt-5 overflow-hidden rounded-lg border border-slate-200">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-xs text-slate-500"><tr><th className="px-3 py-2 text-left">Material</th><th className="px-3 py-2 text-right">Needed</th><th className="px-3 py-2 text-right">Available</th></tr></thead>
            <tbody className="divide-y divide-slate-100">
              {bom.components.map((c) => {
                const needed = Math.round(((c.quantity * qty) / bom.outputQuantity) * 1000) / 1000;
                const have = available[c.product._id] ?? 0;
                return (
                  <tr key={c.product._id}>
                    <td className="px-3 py-2">{c.product.code} · {c.product.name}</td>
                    <td className="tabular px-3 py-2 text-right">{quantity(needed)} {c.product.uom}</td>
                    <td className={`tabular px-3 py-2 text-right ${have < needed ? 'font-semibold text-rose-600' : 'text-emerald-700'}`}>{quantity(have)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <Field label="Notes" className="mt-4"><Textarea value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} /></Field>
    </Modal>
  );
}

function CompleteModal({ order, onClose }) {
  const notify = useNotify();
  const [action, { isLoading }] = useProductionActionMutation();
  const [produced, setProduced] = useState(order.quantity);
  const ratio = (Number(produced) || 0) / order.quantity;
  const standard = useMemo(() => Object.fromEntries(order.materials.map((m) => [m.product._id, Math.round(m.requiredQuantity * ratio * 1000) / 1000])), [order, ratio]);
  const [overrides, setOverrides] = useState({});

  const submit = async () => {
    const consumption = Object.entries(overrides).filter(([, v]) => v !== '').map(([product, v]) => ({ product, quantity: Number(v) }));
    const ok = await notify.run(
      action({ id: order._id, action: 'complete', body: { producedQuantity: Number(produced), ...(consumption.length && { consumption }) } }),
      (r) => `${r.data.number} completed · ${quantity(r.data.producedQuantity)} added to stock`,
    );
    if (ok) onClose();
  };

  return (
    <Modal open size="lg" onClose={onClose} title={`Complete ${order.number}`} subtitle={`${order.product.code} · ${order.product.name}`}
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button variant="success" icon={CheckCircle2} loading={isLoading} onClick={submit}>Complete production</Button></>}>
      <Field label={`Good units produced (planned ${quantity(order.quantity)})`} className="max-w-xs">
        <Input type="number" min="0" max={order.quantity} step="any" value={produced} onChange={(e) => setProduced(e.target.value)} />
      </Field>
      <p className="mb-2 mt-5 text-sm font-medium text-slate-700">Material consumption</p>
      <p className="mb-3 text-xs text-slate-500">Defaults to the BOM standard for the quantity produced. Override if actual usage differed (scrap, savings). Any unused reservation is released.</p>
      <table className="w-full text-sm">
        <thead className="text-xs text-slate-500"><tr><th className="pb-2 text-left">Material</th><th className="pb-2 text-right">Reserved</th><th className="pb-2 text-right">Standard</th><th className="pb-2 text-right">Actual</th></tr></thead>
        <tbody className="divide-y divide-slate-100">
          {order.materials.map((m) => (
            <tr key={m.product._id}>
              <td className="py-2">{m.product.code} · {m.product.name}</td>
              <td className="tabular py-2 text-right text-violet-600">{quantity(m.reservedQuantity)}</td>
              <td className="tabular py-2 text-right">{quantity(standard[m.product._id])}</td>
              <td className="py-2 pl-4">
                <Input type="number" min="0" step="any" placeholder={String(standard[m.product._id])} value={overrides[m.product._id] ?? ''} onChange={(e) => setOverrides({ ...overrides, [m.product._id]: e.target.value })} className="ml-auto w-28 text-right" />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </Modal>
  );
}

function OrderDetail({ order }) {
  return (
    <div className="grid grid-cols-1 gap-4 text-sm md:grid-cols-3">
      <dl className="space-y-1">
        <div className="flex justify-between"><dt className="text-slate-500">Planned</dt><dd>{formatDate(order.plannedDate)}</dd></div>
        <div className="flex justify-between"><dt className="text-slate-500">Started</dt><dd>{formatDate(order.startedAt)}</dd></div>
        <div className="flex justify-between"><dt className="text-slate-500">Completed</dt><dd>{formatDate(order.completedAt)}</dd></div>
        {order.status === 'completed' && <div className="flex justify-between"><dt className="text-slate-500">Cost per unit</dt><dd className="font-medium">{moneyExact(order.unitCost)}</dd></div>}
      </dl>
      <table className="md:col-span-2">
        <thead className="text-xs text-slate-500"><tr><th className="text-left">Material</th><th className="text-right">Required</th><th className="text-right">Reserved</th><th className="text-right">Consumed</th></tr></thead>
        <tbody>
          {order.materials.map((m) => (
            <tr key={m.product._id}>
              <td className="py-0.5">{m.product.code} · {m.product.name}</td>
              <td className="tabular text-right">{quantity(m.requiredQuantity)}</td>
              <td className="tabular text-right text-violet-600">{quantity(m.reservedQuantity)}</td>
              <td className="tabular text-right">{quantity(m.consumedQuantity)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function OrdersTab() {
  const { activeUnit, user, can } = useSession();
  const notify = useNotify();
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const [completing, setCompleting] = useState(null);
  const [expanded, setExpanded] = useState(null);
  const { data, isFetching, error } = useProductionOrdersQuery({ unit: activeUnit, status, page, limit: 20 });
  const [action] = useProductionActionMutation();

  const start = (o) => notify.run(action({ id: o._id, action: 'start' }), `${o.number} started · materials reserved`);
  const cancel = (o) => window.confirm(`Cancel ${o.number}? Reserved materials will be released.`) && notify.run(action({ id: o._id, action: 'cancel' }), `${o.number} cancelled`);

  const columns = [
    { key: 'number', header: 'Order', render: (o) => <span className="font-medium">{o.number}</span> },
    { key: 'unit', header: 'Unit', render: (o) => <Badge tone="indigo">{o.unit.code}</Badge> },
    { key: 'product', header: 'Item', render: (o) => <span><span className="font-mono text-xs font-semibold">{o.product.code}</span> {o.product.name}</span> },
    { key: 'qty', header: 'Qty', align: 'right', render: (o) => (o.status === 'completed' ? `${quantity(o.producedQuantity)} / ${quantity(o.quantity)}` : quantity(o.quantity)) },
    { key: 'date', header: 'Planned', render: (o) => formatDate(o.plannedDate) },
    { key: 'cost', header: 'Material cost', align: 'right', render: (o) => (o.status === 'completed' ? money(o.materialCost) : '-') },
    { key: 'status', header: 'Status', render: (o) => <StatusBadge status={o.status} /> },
    {
      key: 'actions', header: '', align: 'right',
      render: (o) => {
        if (!can('production:write') || !canUseUnit(user, o.unit._id)) return null;
        return (
          <div className="flex justify-end gap-1" onClick={(e) => e.stopPropagation()}>
            {o.status === 'planned' && <Button size="sm" variant="secondary" icon={Play} onClick={() => start(o)}>Start</Button>}
            {['planned', 'in_progress'].includes(o.status) && <Button size="sm" variant="secondary" icon={CheckCircle2} onClick={() => setCompleting(o)}>Complete</Button>}
            {['planned', 'in_progress'].includes(o.status) && <Button size="sm" variant="ghost" icon={XCircle} onClick={() => cancel(o)}>Cancel</Button>}
          </div>
        );
      },
    },
  ];

  const rows = data?.data;
  return (
    <>
      <Toolbar>
        <Select value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }} className="w-48" placeholder="All statuses">
          {['planned', 'in_progress', 'completed', 'cancelled'].map((s) => <option key={s} value={s}>{s.replace('_', ' ')}</option>)}
        </Select>
        <span className="text-xs text-slate-500">Click a row to see materials.</span>
      </Toolbar>
      <ErrorNote error={error} />
      <Card padded={false}>
        <DataTable
          columns={columns}
          rows={rows}
          loading={isFetching && !data}
          empty="No production orders"
          onRowClick={(o) => setExpanded(expanded === o._id ? null : o._id)}
          expandedKey={expanded}
          renderExpanded={(o) => <OrderDetail order={o} />}
        />
        <Pagination pagination={data?.pagination} onPage={setPage} />
      </Card>
      {completing && <CompleteModal order={completing} onClose={() => setCompleting(null)} />}
    </>
  );
}

function BomsTab() {
  const { activeUnit, user, can } = useSession();
  const notify = useNotify();
  const [showInactive, setShowInactive] = useState(false);
  const { data, isFetching, error } = useBomsQuery({ unit: activeUnit, active: showInactive ? undefined : true, limit: 50 });
  const [deactivate] = useDeactivateBomMutation();

  return (
    <>
      <Toolbar>
        <label className="flex items-center gap-2 text-sm text-slate-600">
          <input type="checkbox" checked={showInactive} onChange={(e) => setShowInactive(e.target.checked)} className="rounded border-slate-300" /> Include retired versions
        </label>
      </Toolbar>
      <ErrorNote error={error} />
      {isFetching && !data ? null : (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {data?.data.map((b) => (
            <Card key={b._id}
              title={<span>{b.product.code} · {b.product.name} <span className="ml-1 text-xs font-normal text-slate-500">v{b.version}</span></span>}
              action={(
                <div className="flex items-center gap-2">
                  <Badge tone="indigo">{b.unit.code}</Badge>
                  {b.active ? <Badge tone="green">Active</Badge> : <Badge>Retired</Badge>}
                  {b.active && can('bom:write') && canUseUnit(user, b.unit._id) && (
                    <button type="button" title="Retire this BOM" className="text-slate-400 hover:text-rose-600" onClick={() => window.confirm('Retire this BOM?') && notify.run(deactivate(b._id), 'BOM retired')}>
                      <Ban className="h-4 w-4" />
                    </button>
                  )}
                </div>
              )}>
              <p className="mb-2 text-xs text-slate-500">Per {quantity(b.outputQuantity)} {b.product.uom} produced{b.notes && ` · ${b.notes}`}</p>
              <ul className="divide-y divide-slate-100 text-sm">
                {b.components.map((c) => (
                  <li key={c.product._id} className="flex justify-between py-1.5">
                    <span><span className="font-mono text-xs font-semibold">{c.product.code}</span> {c.product.name}</span>
                    <span className="tabular text-slate-700">{quantity(c.quantity)} {c.product.uom}</span>
                  </li>
                ))}
              </ul>
            </Card>
          ))}
          {data?.data.length === 0 && <p className="text-sm text-slate-500">No bills of materials yet.</p>}
        </div>
      )}
    </>
  );
}

export default function ManufacturingPage() {
  const { activeUnit, units, can } = useSession();
  const [tab, setTab] = useState('orders');
  const [creating, setCreating] = useState(null);
  const defaultUnit = activeUnit || units.find((u) => u.type === 'manufacturing')?._id || units[0]?._id || '';

  return (
    <>
      <PageHeader title="Manufacturing" description="Plan production, reserve materials on start, and book finished goods at actual material cost on completion.">
        {tab === 'boms' && can('bom:write') && <Button icon={Plus} onClick={() => setCreating('bom')}>New BOM</Button>}
        {tab === 'orders' && can('production:write') && <Button icon={Plus} onClick={() => setCreating('order')}>New production order</Button>}
      </PageHeader>
      <div className="mb-4"><Tabs value={tab} onChange={setTab} tabs={[{ value: 'orders', label: 'Production orders' }, { value: 'boms', label: 'Bills of materials' }]} /></div>
      {tab === 'orders' ? <OrdersTab /> : <BomsTab />}
      {creating === 'bom' && <NewBomModal onClose={() => setCreating(null)} defaultUnit={defaultUnit} />}
      {creating === 'order' && <NewOrderModal onClose={() => setCreating(null)} defaultUnit={defaultUnit} />}
    </>
  );
}
