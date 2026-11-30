// Stock control: the central stock engine's screens in one place.
//   Channel stock  - what every sales channel is told it can sell, per SKU,
//                    and each channel's share (Stage 4)
//   Channel orders - orders from marketplaces / API / typed in: reserve,
//                    dispatch, cancel, return
//   Stock check    - balances vs ledger vs open orders, with a fix button
//   Background jobs- queued / failed / dead jobs with retry
//   Stock rules    - when sales reserve, channel buffer, how returns come back
// Tabs the user can't use are hidden; the backend checks again anyway.

import { useState } from 'react';
import { useSearchParams } from 'react-router';
import { CheckCircle2, ClipboardCheck, Plus, RotateCcw, Send, SlidersHorizontal, Undo2, Wrench, XCircle } from 'lucide-react';
import { useSession } from '../../hooks/useSession';
import { useNotify } from '../../hooks/useNotify';
import { canUseUnit } from '../../utils/permissions';
import { useChannelStockQuery, useSetAllocationMutation } from '../../features/inventory/importsApi';
import {
  useCancelChannelOrderMutation, useChannelOrdersQuery, useCreateChannelOrderMutation, useDispatchChannelOrderMutation,
  useFixReconciliationMutation, useJobsQuery, useReconciliationRunsQuery, useRetryJobMutation, useReturnChannelOrderMutation,
  useRunReconciliationMutation, useStockPolicyQuery, useUpdateStockPolicyMutation,
} from '../../features/inventory/stockEngineApi';
import { Badge, Button, Card, ErrorNote, Field, Input, PageHeader, Select, Tabs, Toolbar } from '../../components/ui';
import DataTable, { Pagination } from '../../components/common/DataTable';
import Modal from '../../components/common/Modal';
import StatusBadge, { TypeBadge } from '../../components/common/StatusBadge';
import UnitSelect from '../../components/common/UnitSelect';
import WarehouseSelect from '../../components/common/WarehouseSelect';
import { formatDateTime, humanize, quantity } from '../../utils/format';
import { CHANNELS, CHANNEL_ORDER_STATUSES } from '../../constants';

const channelLabel = (c) => CHANNELS.find((x) => x.value === c)?.label || c;

const SHARE_CHANNELS = CHANNELS.filter((c) => c.value !== 'manual');
const ruleText = (rule) => {
  if (!rule) return 'All';
  if (rule.mode === 'off') return 'Off';
  return rule.mode === 'percent' ? `${rule.value}%` : `Max ${quantity(rule.value)}`;
};

// Edits how much of one SKU a channel is shown. Shares are ceilings on what is
// advertised; every order still reserves from the one central balance, so
// they may add up to more than 100%.
function ShareModal({ row, onClose }) {
  const [channel, setChannel] = useState(SHARE_CHANNELS[0].value);
  const current = row.channels[channel]?.rule;
  const [form, setForm] = useState({ mode: current?.mode || 'all', value: current?.value ?? '', note: current?.note || '' });
  const [save, { isLoading }] = useSetAllocationMutation();
  const notify = useNotify();
  const pick = (c) => {
    const r = row.channels[c]?.rule;
    setChannel(c);
    setForm({ mode: r?.mode || 'all', value: r?.value ?? '', note: r?.note || '' });
  };
  const submit = async (e) => {
    e.preventDefault();
    const needsValue = ['percent', 'cap'].includes(form.mode);
    if (needsValue && (form.value === '' || Number(form.value) < 0)) return notify.error('Enter a number');
    if (form.mode === 'percent' && Number(form.value) > 100) return notify.error('A share can be at most 100%');
    const ok = await notify.run(save({ sku: row.sku, channel, mode: form.mode, ...(needsValue && { value: Number(form.value) }), note: form.note || undefined }), 'Channel share saved');
    if (ok) onClose();
  };
  return (
    <Modal open onClose={onClose} title={`Channel share · ${row.sku}`}>
      <form onSubmit={submit} className="space-y-4">
        <p className="text-sm text-slate-600">Sellable now: <b>{quantity(row.available)}</b>. Every order still reserves from the one central stock, so nothing can be oversold even if shares add up to more than 100%.</p>
        <Field label="Channel">
          <Select value={channel} onChange={(e) => pick(e.target.value)}>
            {SHARE_CHANNELS.map((c) => <option key={c.value} value={c.value}>{c.label} - now {ruleText(row.channels[c.value]?.rule)}</option>)}
          </Select>
        </Field>
        <Field label="Show this channel">
          <Select value={form.mode} onChange={(e) => setForm({ ...form, mode: e.target.value })}>
            <option value="all">Everything sellable</option>
            <option value="percent">A percentage of sellable stock</option>
            <option value="cap">At most a fixed quantity</option>
            <option value="off">Nothing (stop selling here)</option>
          </Select>
        </Field>
        {['percent', 'cap'].includes(form.mode) && (
          <Field label={form.mode === 'percent' ? 'Percent (0-100)' : 'Maximum quantity'}>
            <Input type="number" min="0" max={form.mode === 'percent' ? 100 : undefined} step="any" value={form.value} onChange={(e) => setForm({ ...form, value: e.target.value })} />
          </Field>
        )}
        {form.mode !== 'all' && <Field label="Note (optional)"><Input value={form.note} maxLength={200} onChange={(e) => setForm({ ...form, note: e.target.value })} /></Field>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>Close</Button>
          <Button type="submit" loading={isLoading}>Save</Button>
        </div>
      </form>
    </Modal>
  );
}

function ChannelStockTab() {
  const { activeUnit, can } = useSession();
  const [sku, setSku] = useState('');
  const [editing, setEditing] = useState(null);
  const { data, isFetching, error } = useChannelStockQuery({ unit: activeUnit, sku: sku.trim() || undefined });
  const columns = [
    { key: 'sku', header: 'Company SKU', render: (r) => <div><span className="font-mono text-xs font-semibold">{r.sku}</span><p className="text-xs text-slate-400">{r.name}</p></div> },
    { key: 'type', header: 'Type', render: (r) => <span className="flex gap-1">{r.types.map((t) => <TypeBadge key={t} type={t} />)}</span> },
    { key: 'phys', header: 'On hand', align: 'right', render: (r) => quantity(r.physical) },
    {
      key: 'held', header: 'Held back', align: 'right',
      render: (r) => (
        <div title={`Reserved ${r.reserved} · on hold ${r.blocked} · safety ${r.safetyStock} · buffer ${r.channelBuffer}`}>
          {quantity(r.physical - r.available)}
          <p className="whitespace-nowrap text-xs text-slate-400">R {quantity(r.reserved)} · H {quantity(r.blocked)} · S {quantity(r.safetyStock)}{r.channelBuffer ? ` · B ${quantity(r.channelBuffer)}` : ''}</p>
        </div>
      ),
    },
    { key: 'avail', header: 'Sellable', align: 'right', render: (r) => <span className="font-semibold text-emerald-700">{quantity(r.available)}</span> },
    ...SHARE_CHANNELS.map((c) => ({
      key: c.value,
      header: c.label,
      align: 'right',
      render: (r) => {
        const { rule, offered } = r.channels[c.value];
        return <div><span className={rule?.mode === 'off' ? 'text-slate-400' : 'font-medium'}>{quantity(offered)}</span>{rule && <p className="text-xs text-indigo-600">{ruleText(rule)}</p>}</div>;
      },
    })),
    can('channels:allocate') && { key: 'edit', header: '', align: 'right', render: (r) => <Button size="sm" variant="ghost" icon={SlidersHorizontal} onClick={() => setEditing(r)}>Shares</Button> },
  ].filter(Boolean);
  return (
    <>
      <Toolbar>
        <Input value={sku} onChange={(e) => setSku(e.target.value)} placeholder="Exact SKU (optional)" className="w-60" />
        <span className="text-sm text-slate-500">Sellable = on hand − reserved (R) − on hold (H) − safety stock (S) over active warehouses, minus the company buffer (B). Each channel is then shown its share.</span>
      </Toolbar>
      <ErrorNote error={error} />
      <Card padded={false}><DataTable columns={columns} rows={data?.data} loading={isFetching && !data} rowKey={(r) => r.sku} empty="No items with a company SKU" /></Card>
      <p className="mt-3 text-xs text-slate-500">Sales channels (Shopify, Amazon, Flipkart) will be sent these numbers once they are connected. Every channel shows Pending External Configuration until then.</p>
      {editing && <ShareModal row={data?.data?.find((r) => r.sku === editing.sku) || editing} onClose={() => setEditing(null)} />}
    </>
  );
}

function NewChannelOrderModal({ onClose }) {
  const { activeUnit, units } = useSession();
  const notify = useNotify();
  const [create, { isLoading }] = useCreateChannelOrderMutation();
  const [form, setForm] = useState({ channel: 'manual', externalOrderId: '', unit: activeUnit || units[0]?._id || '', warehouse: undefined, customerName: '' });
  const [lines, setLines] = useState([{ sku: '', quantity: '' }]);

  const submit = async () => {
    const clean = lines.filter((l) => l.sku.trim() && Number(l.quantity) > 0).map((l) => ({ sku: l.sku.trim(), quantity: Number(l.quantity) }));
    if (!form.externalOrderId.trim() || !form.unit || !clean.length) return notify.error('Enter the order number, a unit and at least one SKU line');
    const ok = await notify.run(
      create({ ...form, customerName: form.customerName || undefined, lines: clean }),
      (r) => (r.duplicate ? 'This order was already recorded - nothing changed' : r.short ? 'Saved, but there is not enough stock - marked short' : 'Order saved and stock reserved'),
    );
    if (ok) onClose();
  };

  return (
    <Modal open size="lg" onClose={onClose} title="Record a channel order" subtitle="For orders from a channel that isn't connected yet. Stock is reserved straight away."
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={isLoading} onClick={submit}>Save order</Button></>}>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Field label="Channel">
          <Select value={form.channel} onChange={(e) => setForm({ ...form, channel: e.target.value })}>
            {CHANNELS.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
          </Select>
        </Field>
        <Field label="Order number on that channel"><Input value={form.externalOrderId} onChange={(e) => setForm({ ...form, externalOrderId: e.target.value })} placeholder="e.g. #1042 or 403-1234567-1234567" /></Field>
        <Field label="Fulfil from unit"><UnitSelect value={form.unit} onChange={(unit) => setForm({ ...form, unit, warehouse: undefined })} /></Field>
        <WarehouseSelect unit={form.unit} value={form.warehouse} onChange={(warehouse) => setForm({ ...form, warehouse })} label="Ship from" />
        <Field label="Customer (optional)" className="sm:col-span-2"><Input value={form.customerName} onChange={(e) => setForm({ ...form, customerName: e.target.value })} /></Field>
      </div>
      <div className="mt-5 space-y-2">
        <p className="text-sm font-medium text-slate-700">Lines (company SKU or item code)</p>
        {lines.map((l, i) => (
          <div key={i} className="flex gap-2">
            <Input value={l.sku} onChange={(e) => setLines(lines.map((x, j) => (j === i ? { ...x, sku: e.target.value } : x)))} placeholder="SKU" className="flex-1" />
            <Input type="number" min="0" step="any" value={l.quantity} onChange={(e) => setLines(lines.map((x, j) => (j === i ? { ...x, quantity: e.target.value } : x)))} placeholder="Qty" className="w-28 text-right" />
          </div>
        ))}
        <Button size="sm" variant="ghost" icon={Plus} onClick={() => setLines([...lines, { sku: '', quantity: '' }])}>Add line</Button>
      </div>
    </Modal>
  );
}

function ReturnModal({ order, onClose }) {
  const notify = useNotify();
  const [ret, { isLoading }] = useReturnChannelOrderMutation();
  const open = order.lines.map((l) => ({ ...l, left: Math.round((l.dispatchedQuantity - l.returnedQuantity) * 1000) / 1000 }));
  const [qty, setQty] = useState(Object.fromEntries(open.map((l) => [l._id, ''])));
  const [condition, setCondition] = useState(Object.fromEntries(open.map((l) => [l._id, 'good'])));
  const [note, setNote] = useState('');
  const submit = async () => {
    const lines = open.filter((l) => Number(qty[l._id]) > 0).map((l) => ({ lineId: l._id, quantity: Number(qty[l._id]), condition: condition[l._id] }));
    if (!lines.length) return notify.error('Enter what came back');
    const ok = await notify.run(ret({ id: order._id, lines, note: note || undefined }), 'Return recorded');
    if (ok) onClose();
  };
  return (
    <Modal open size="lg" onClose={onClose} title={`Return for ${channelLabel(order.channel)} order ${order.externalOrderId}`}
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button icon={Undo2} loading={isLoading} onClick={submit}>Record return</Button></>}>
      <table className="w-full text-sm">
        <thead><tr className="text-left text-xs text-slate-500"><th className="pb-2">Item</th><th className="pb-2 text-right">Can return</th><th className="pb-2 text-right">Came back</th><th className="pb-2">Condition</th></tr></thead>
        <tbody className="divide-y divide-slate-100">
          {open.map((l) => (
            <tr key={l._id}>
              <td className="py-2"><span className="font-medium">{l.product?.code}</span> <span className="text-slate-500">{l.sku}</span></td>
              <td className="tabular py-2 text-right">{quantity(l.left)}</td>
              <td className="py-2 pl-4"><Input type="number" min="0" max={l.left} step="any" disabled={l.left <= 0} value={qty[l._id]} onChange={(e) => setQty({ ...qty, [l._id]: e.target.value })} className="ml-auto w-24 text-right" /></td>
              <td className="py-2 pl-3">
                <Select value={condition[l._id]} onChange={(e) => setCondition({ ...condition, [l._id]: e.target.value })} className="w-32">
                  <option value="good">Good</option>
                  <option value="damaged">Damaged</option>
                </Select>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <Field label="Note" className="mt-4"><Input value={note} onChange={(e) => setNote(e.target.value)} /></Field>
      <p className="mt-3 text-xs text-slate-500">Returns go back at the cost they left at. Damaged goods (or all returns, if your stock rules say so) go on hold until someone checks them.</p>
    </Modal>
  );
}

function ChannelOrdersTab() {
  const { activeUnit, user, can } = useSession();
  const notify = useNotify();
  const [filters, setFilters] = useState({ channel: '', status: '', search: '' });
  const [page, setPage] = useState(1);
  const [creating, setCreating] = useState(false);
  const [returning, setReturning] = useState(null);
  const { data, isFetching, error } = useChannelOrdersQuery({ unit: activeUnit, ...filters, page, limit: 20 });
  const [dispatch] = useDispatchChannelOrderMutation();
  const [cancel] = useCancelChannelOrderMutation();
  const canWrite = can('channel_orders:write');

  const columns = [
    { key: 'ch', header: 'Channel', render: (o) => <Badge tone="indigo">{channelLabel(o.channel)}</Badge> },
    { key: 'id', header: 'Order', render: (o) => <span className="font-medium">{o.externalOrderId}{o.customerName && <span className="block text-xs text-slate-400">{o.customerName}</span>}</span> },
    { key: 'wh', header: 'From', render: (o) => <span className="text-xs text-slate-500">{o.unit?.code} / {o.warehouse?.code}</span> },
    { key: 'lines', wrap: true, header: 'Items', render: (o) => <span className="text-slate-600">{o.lines.map((l) => `${l.product?.code || l.sku} × ${quantity(l.quantity)}`).join(', ')}</span> },
    { key: 'when', header: 'Received', render: (o) => <span className="whitespace-nowrap text-slate-500">{formatDateTime(o.createdAt)}</span> },
    { key: 'status', header: 'Status', render: (o) => <span><StatusBadge status={o.status} />{o.shortReason && <span className="block max-w-56 truncate text-[11px] text-amber-700" title={o.shortReason}>{o.shortReason}</span>}</span> },
    {
      key: 'act', header: '', align: 'right',
      render: (o) => (canWrite && canUseUnit(user, o.unit?._id) ? (
        <div className="flex justify-end gap-1">
          {['reserved', 'short'].includes(o.status) && <Button size="sm" variant="secondary" icon={Send} onClick={() => notify.run(dispatch({ id: o._id }), `Order ${o.externalOrderId} dispatched`)}>Dispatch</Button>}
          {['reserved', 'short'].includes(o.status) && (
            <Button size="sm" variant="ghost" icon={XCircle} onClick={() => window.confirm(`Cancel order ${o.externalOrderId}? Reserved stock is released.`) && notify.run(cancel({ id: o._id }), 'Order cancelled')}>Cancel</Button>
          )}
          {['dispatched', 'partially_returned'].includes(o.status) && <Button size="sm" variant="ghost" icon={Undo2} onClick={() => setReturning(o)}>Return</Button>}
        </div>
      ) : null),
    },
  ];

  const set = (k) => (e) => { setFilters({ ...filters, [k]: e.target.value }); setPage(1); };
  return (
    <>
      <Toolbar>
        <Select value={filters.channel} onChange={set('channel')} className="w-44" placeholder="All channels">
          {CHANNELS.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
        </Select>
        <Select value={filters.status} onChange={set('status')} className="w-44" placeholder="All statuses">
          {CHANNEL_ORDER_STATUSES.map((s) => <option key={s} value={s}>{humanize(s)}</option>)}
        </Select>
        <Input value={filters.search} onChange={set('search')} placeholder="Order number" className="w-48" />
        {canWrite && <Button className="ml-auto" icon={Plus} onClick={() => setCreating(true)}>Record order</Button>}
      </Toolbar>
      <ErrorNote error={error} />
      <Card padded={false}>
        <DataTable columns={columns} rows={data?.data} loading={isFetching && !data} empty="No channel orders yet" />
        <Pagination pagination={data?.pagination} onPage={setPage} />
      </Card>
      {creating && <NewChannelOrderModal onClose={() => setCreating(false)} />}
      {returning && <ReturnModal order={returning} onClose={() => setReturning(null)} />}
    </>
  );
}

function StockCheckTab() {
  const { activeUnit, can } = useSession();
  const notify = useNotify();
  const { data, isFetching, error } = useReconciliationRunsQuery({ unit: activeUnit, limit: 20 });
  const [run, { isLoading: running }] = useRunReconciliationMutation();
  const [fix, { isLoading: fixing }] = useFixReconciliationMutation();
  const [openId, setOpenId] = useState(null);
  const runs = data?.data || [];
  const current = runs.find((r) => r._id === openId) || runs[0];

  const issueCols = [
    { key: 'kind', header: 'Difference', render: (i) => <Badge tone={i.kind === 'reserved_mismatch' ? 'violet' : 'amber'}>{humanize(i.kind)}</Badge> },
    { key: 'item', header: 'Item', render: (i) => <span className="font-mono text-xs">{i.productCode}</span> },
    { key: 'wh', header: 'Warehouse', render: (i) => <span className="text-xs text-slate-500">{i.warehouseCode}</span> },
    { key: 'exp', header: 'Should be', align: 'right', render: (i) => quantity(i.expected) },
    { key: 'act', header: 'Is', align: 'right', render: (i) => quantity(i.actual) },
    { key: 'diff', header: 'Difference', align: 'right', render: (i) => <span className={i.difference < 0 ? 'text-rose-600' : 'text-emerald-700'}>{i.difference > 0 ? '+' : ''}{quantity(i.difference)}</span> },
    { key: 'fixed', header: '', render: (i) => (i.fixed ? <Badge tone="green">Fixed</Badge> : null) },
  ];

  return (
    <>
      <Toolbar>
        <Button icon={ClipboardCheck} loading={running} onClick={() => notify.run(run({ unit: activeUnit || undefined }), (r) => (r.data.issues.length ? `${r.data.issues.length} difference(s) found` : 'Everything agrees'))}>Run stock check</Button>
        <span className="text-sm text-slate-500">Compares every balance with its movement history and with the open orders that should be holding stock. Runs by itself every night at 2 am.</span>
      </Toolbar>
      <ErrorNote error={error} />
      <div className="grid gap-4 lg:grid-cols-[18rem_1fr]">
        <Card padded={false}>
          {isFetching && !data && <p className="p-4 text-sm text-slate-500">Loading…</p>}
          {!runs.length && data && <p className="p-4 text-sm text-slate-500">No checks yet.</p>}
          <ul className="divide-y divide-slate-100">
            {runs.map((r) => (
              <li key={r._id}>
                <button type="button" onClick={() => setOpenId(r._id)} className={`w-full px-4 py-3 text-left text-sm hover:bg-slate-50 ${current?._id === r._id ? 'bg-indigo-50' : ''}`}>
                  <span className="flex items-center justify-between">
                    <span className="font-medium text-slate-700">{formatDateTime(r.createdAt)}</span>
                    {r.issues.length ? <Badge tone={r.fixedAt ? 'green' : 'amber'}>{r.fixedAt ? 'fixed' : `${r.issues.length} found`}</Badge> : <CheckCircle2 className="h-4 w-4 text-emerald-600" />}
                  </span>
                  <span className="text-xs text-slate-400">{r.trigger === 'scheduled' ? 'Nightly' : r.user?.name || 'Manual'} · {r.rowsChecked} rows</span>
                </button>
              </li>
            ))}
          </ul>
        </Card>
        {current && (
          <Card
            title={current.issues.length ? `${current.issues.length} difference(s)` : 'No differences'}
            action={current.issues.length > 0 && !current.fixedAt && can('inventory:reconcile_fix') && (
              <Button size="sm" icon={Wrench} loading={fixing} onClick={() => window.confirm('Fix these differences? The ledger gets correction lines; reservations are set to what open orders hold. Physical stock is not changed.') && notify.run(fix(current._id), 'Differences corrected')}>Fix</Button>
            )}
            padded={!current.issues.length}
          >
            {current.issues.length ? <DataTable columns={issueCols} rows={current.issues} rowKey={(i) => i._id} /> : <p className="text-sm text-slate-600">Every balance matches its history and the open orders.</p>}
            {current.issues.length > 0 && <p className="border-t border-slate-100 px-4 py-3 text-xs text-slate-500">A real count difference should be entered through Inventory → Adjust. Fix only lines the books up with the balance the business has been using.</p>}
          </Card>
        )}
      </div>
    </>
  );
}

function JobsTab() {
  const notify = useNotify();
  const [state, setState] = useState('');
  const { data, isFetching, error } = useJobsQuery({ state: state || undefined });
  const [retry] = useRetryJobMutation();
  const counts = data?.data?.counts || {};
  const columns = [
    { key: 'type', header: 'Job', render: (j) => <span className="font-mono text-xs">{j.type}</span> },
    { key: 'state', header: 'State', render: (j) => <StatusBadge status={j.state} /> },
    { key: 'tries', header: 'Attempts', align: 'right', render: (j) => `${j.attempts} / ${j.maxAttempts}` },
    { key: 'when', header: 'Next / finished', render: (j) => <span className="whitespace-nowrap text-slate-500">{formatDateTime(j.finishedAt || j.runAt)}</span> },
    { key: 'err', wrap: true, header: 'Last error', render: (j) => <span className="text-xs text-rose-600">{j.lastError}</span> },
    { key: 'act', header: '', align: 'right', render: (j) => (['failed', 'dead'].includes(j.state) ? <Button size="sm" variant="ghost" icon={RotateCcw} onClick={() => notify.run(retry(j._id), 'Job queued again')}>Retry</Button> : null) },
  ];
  return (
    <>
      <Toolbar>
        <Select value={state} onChange={(e) => setState(e.target.value)} className="w-44" placeholder="All states">
          {['queued', 'running', 'succeeded', 'failed', 'dead'].map((s) => <option key={s} value={s}>{humanize(s)}{counts[s] ? ` (${counts[s]})` : ''}</option>)}
        </Select>
        <span className="text-sm text-slate-500">Failed jobs are retried automatically with longer waits; after the last try they stop ("dead") until you press Retry.</span>
      </Toolbar>
      <ErrorNote error={error} />
      <Card padded={false}><DataTable columns={columns} rows={data?.data?.items} loading={isFetching && !data} rowKey={(j) => j._id} empty="No background jobs" /></Card>
    </>
  );
}

function RulesTab() {
  const { can } = useSession();
  const notify = useNotify();
  const { data, error } = useStockPolicyQuery();
  const [update, { isLoading }] = useUpdateStockPolicyMutation();
  const [draft, setDraft] = useState(null);
  const policy = draft || data?.data;
  const editable = can('settings:stock');
  if (!policy) return <ErrorNote error={error} />;

  const save = async () => {
    const changes = Object.fromEntries(Object.entries(draft || {}).filter(([k, v]) => v !== data.data[k]));
    if (!Object.keys(changes).length) return notify.error('Nothing changed');
    if (changes.channelBuffer !== undefined) changes.channelBuffer = Number(changes.channelBuffer) || 0;
    const ok = await notify.run(update(changes), (r) => (r.salesOrders ? `Saved. Open sales orders: ${r.salesOrders.reserved} reserved, ${r.salesOrders.released} released, ${r.salesOrders.short.length} short` : 'Stock rules saved'));
    if (ok) setDraft(null);
  };
  const set = (k) => (e) => setDraft({ ...policy, [k]: e.target.value });

  return (
    <Card title="Stock rules for the whole company">
      <div className="grid max-w-2xl gap-5">
        <Field label="When does a sales order take stock?" hint="Reserving at confirmation stops two orders promising the same stock. Switching reserves all open orders now; any that can't be covered are flagged.">
          <Select value={policy.salesReservation} onChange={set('salesReservation')} disabled={!editable}>
            <option value="on_confirm">When the order is confirmed (recommended)</option>
            <option value="on_dispatch">Only when it is dispatched (older behaviour)</option>
          </Select>
        </Field>
        <Field label="Channel buffer (units per SKU)" hint="Kept back from every sales channel on top of safety stock, to cover orders that arrive before the next stock update.">
          <Input type="number" min="0" step="any" value={policy.channelBuffer} onChange={set('channelBuffer')} disabled={!editable} className="w-40" />
        </Field>
        <Field label="Returned goods from channels">
          <Select value={policy.returnHandling} onChange={set('returnHandling')} disabled={!editable}>
            <option value="restock">Go straight back into sellable stock</option>
            <option value="block">Go on hold until someone checks them</option>
          </Select>
        </Field>
        {editable ? (
          <div><Button loading={isLoading} onClick={save} disabled={!draft}>Save rules</Button></div>
        ) : <p className="text-sm text-slate-500">Only an admin can change these.</p>}
      </div>
    </Card>
  );
}

export default function StockControlPage() {
  const { can, has } = useSession();
  const [params, setParams] = useSearchParams();
  const tabs = [
    { value: 'availability', label: 'Channel stock' },
    has('sales') && { value: 'orders', label: 'Channel orders' },
    can('inventory:reconcile') && { value: 'check', label: 'Stock check' },
    can('jobs:manage') && { value: 'jobs', label: 'Background jobs' },
    { value: 'rules', label: 'Stock rules' },
  ].filter(Boolean);
  const wanted = params.get('tab');
  const tab = tabs.some((t) => t.value === wanted) ? wanted : 'availability';

  return (
    <>
      <PageHeader title="Stock control" description="The central stock engine: what channels can sell, orders from channels, stock checks and background jobs." />
      <div className="mb-4"><Tabs value={tab} onChange={(t) => setParams(t === 'availability' ? {} : { tab: t })} tabs={tabs} /></div>
      {tab === 'availability' && <ChannelStockTab />}
      {tab === 'orders' && <ChannelOrdersTab />}
      {tab === 'check' && <StockCheckTab />}
      {tab === 'jobs' && <JobsTab />}
      {tab === 'rules' && <RulesTab />}
    </>
  );
}
