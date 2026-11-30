// Purchase orders and goods receipts.

import { useState } from 'react';
import { PackageCheck, Plus, XCircle, Lock } from 'lucide-react';
import {
  useCreatePurchaseMutation, useCreateReceiptMutation, usePurchaseActionMutation, usePurchasesQuery, useReceiptsQuery,
} from '../../features/purchasing/purchasingApi';
import { useSuppliersQuery } from '../../features/catalog/catalogApi';
import { useSession } from '../../hooks/useSession';
import WarehouseSelect from '../../components/common/WarehouseSelect';
import { useNotify } from '../../hooks/useNotify';
import { canUseUnit } from '../../utils/permissions';
import { Badge, Button, Card, ErrorNote, Field, Input, PageHeader, Select, Tabs, Textarea, Toolbar } from '../../components/ui';
import DataTable, { Pagination } from '../../components/common/DataTable';
import Modal from '../../components/common/Modal';
import UnitSelect from '../../components/common/UnitSelect';
import StatusBadge from '../../components/common/StatusBadge';
import LineItemsEditor, { toPayloadLines } from '../../components/common/LineItemsEditor';
import { formatDate, money, moneyExact, quantity } from '../../utils/format';

function NewPurchaseModal({ onClose, defaultUnit }) {
  const notify = useNotify();
  const [create, { isLoading }] = useCreatePurchaseMutation();
  const { data: suppliers } = useSuppliersQuery({ limit: 100, active: true });
  const [form, setForm] = useState({ unit: defaultUnit, supplier: '', expectedDate: '', notes: '' });
  const [lines, setLines] = useState([{ product: '', quantity: '', unitPrice: '' }]);

  const total = lines.reduce((s, l) => s + (Number(l.quantity) || 0) * (Number(l.unitPrice) || 0), 0);

  const submit = async () => {
    const payload = toPayloadLines(lines, 'unitPrice');
    if (!form.unit || !form.supplier || !payload) return notify.error('Choose a unit and supplier, and complete every line');
    if (payload.some((l) => l.unitPrice === undefined)) return notify.error('Every line needs a unit price');
    const ok = await notify.run(create({ ...form, expectedDate: form.expectedDate || undefined, notes: form.notes || undefined, lines: payload }), (r) => `${r.data.number} created`);
    if (ok) onClose();
  };

  return (
    <Modal open size="lg" onClose={onClose} title="New purchase order"
      footer={<><span className="mr-auto self-center text-sm text-slate-600">Total <span className="tabular font-semibold">{moneyExact(total)}</span></span><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={isLoading} onClick={submit}>Create PO</Button></>}>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <Field label="Buying unit"><UnitSelect value={form.unit} onChange={(unit) => { setForm({ ...form, unit }); setLines([{ product: '', quantity: '', unitPrice: '' }]); }} /></Field>
        <Field label="Supplier">
          <Select value={form.supplier} onChange={(e) => setForm({ ...form, supplier: e.target.value })} placeholder="Select supplier">
            {suppliers?.data.map((s) => <option key={s._id} value={s._id}>{s.name}</option>)}
          </Select>
        </Field>
        <Field label="Expected by"><Input type="date" value={form.expectedDate} onChange={(e) => setForm({ ...form, expectedDate: e.target.value })} /></Field>
      </div>
      <div className="mt-5">
        <LineItemsEditor unit={form.unit} lines={lines} onChange={setLines} priceField="unitPrice" defaultPrice={(p) => p.costPrice || ''} />
      </div>
      <Field label="Notes" className="mt-4"><Textarea value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} /></Field>
    </Modal>
  );
}

function ReceiveModal({ po, onClose }) {
  const notify = useNotify();
  const [receive, { isLoading }] = useCreateReceiptMutation();
  const outstanding = po.lines.map((l) => ({ ...l, outstanding: Math.round((l.quantity - l.receivedQuantity) * 1000) / 1000 }));
  const [qty, setQty] = useState(Object.fromEntries(outstanding.map((l) => [l.product._id, l.outstanding])));
  const [notes, setNotes] = useState('');
  const [warehouse, setWarehouse] = useState();

  const submit = async () => {
    const lines = outstanding
      .filter((l) => Number(qty[l.product._id]) > 0)
      .map((l) => ({ product: l.product._id, quantity: Number(qty[l.product._id]) }));
    if (!lines.length) return notify.error('Enter at least one received quantity');
    const ok = await notify.run(receive({ purchaseOrder: po._id, warehouse, lines, notes: notes || undefined }), (r) => `${r.data.number} posted, stock updated`);
    if (ok) onClose();
  };

  return (
    <Modal open size="lg" onClose={onClose} title={`Receive against ${po.number}`} subtitle={`${po.supplier.name} → ${po.unit.code}`}
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button icon={PackageCheck} loading={isLoading} onClick={submit}>Post receipt</Button></>}>
      <table className="w-full text-sm">
        <thead><tr className="text-left text-xs text-slate-500"><th className="pb-2">Item</th><th className="pb-2 text-right">Ordered</th><th className="pb-2 text-right">Received</th><th className="pb-2 text-right">Receiving now</th></tr></thead>
        <tbody className="divide-y divide-slate-100">
          {outstanding.map((l) => (
            <tr key={l.product._id}>
              <td className="py-2"><span className="font-medium">{l.product.code}</span> <span className="text-slate-500">{l.product.name}</span></td>
              <td className="tabular py-2 text-right">{quantity(l.quantity)}</td>
              <td className="tabular py-2 text-right">{quantity(l.receivedQuantity)}</td>
              <td className="py-2 pl-4">
                <Input type="number" min="0" max={l.outstanding} step="any" disabled={l.outstanding <= 0} value={qty[l.product._id]} onChange={(e) => setQty({ ...qty, [l.product._id]: e.target.value })} className="ml-auto w-28 text-right" />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <WarehouseSelect unit={po.unit._id} value={warehouse} onChange={setWarehouse} label="Receive into" className="mt-4" />
      <Field label="Notes (delivery challan no., condition…)" className="mt-4"><Input value={notes} onChange={(e) => setNotes(e.target.value)} /></Field>
    </Modal>
  );
}

function OrdersTab({ onReceive }) {
  const { activeUnit, user, can } = useSession();
  const notify = useNotify();
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const { data, isFetching, error } = usePurchasesQuery({ unit: activeUnit, status: status === 'pending' ? '' : status, pending: status === 'pending', page, limit: 20 });
  const [action] = usePurchaseActionMutation();

  const doAction = (po, act) => {
    const verb = act === 'cancel' ? 'Cancel' : 'Close';
    if (window.confirm(`${verb} ${po.number}?`)) notify.run(action({ id: po._id, action: act }), `${po.number} ${act === 'cancel' ? 'cancelled' : 'closed'}`);
  };

  const columns = [
    { key: 'number', header: 'PO', render: (po) => <span className="font-medium text-slate-800">{po.number}</span> },
    { key: 'unit', header: 'Unit', render: (po) => <Badge tone="indigo">{po.unit.code}</Badge> },
    { key: 'supplier', header: 'Supplier', render: (po) => po.supplier.name },
    { key: 'date', header: 'Ordered', render: (po) => formatDate(po.orderDate) },
    { key: 'expected', header: 'Expected', render: (po) => formatDate(po.expectedDate) },
    {
      key: 'progress', header: 'Received',
      render: (po) => {
        const ordered = po.lines.reduce((s, l) => s + l.quantity, 0);
        const got = po.lines.reduce((s, l) => s + l.receivedQuantity, 0);
        const pct = ordered ? Math.round((got / ordered) * 100) : 0;
        return (
          <div className="flex items-center gap-2">
            <div className="h-1.5 w-20 rounded-full bg-slate-100"><div className="h-1.5 rounded-full bg-emerald-500" style={{ width: `${pct}%` }} /></div>
            <span className="text-xs text-slate-500">{pct}%</span>
          </div>
        );
      },
    },
    { key: 'total', header: 'Value', align: 'right', render: (po) => money(po.subtotal) },
    { key: 'status', header: 'Status', render: (po) => <StatusBadge status={po.status} /> },
    {
      key: 'actions', header: '', align: 'right',
      render: (po) => {
        const mine = canUseUnit(user, po.unit._id);
        const openish = ['open', 'partially_received'].includes(po.status);
        return (
          <div className="flex justify-end gap-1">
            {mine && openish && can('receipts:write') && <Button size="sm" variant="secondary" icon={PackageCheck} onClick={() => onReceive(po)}>Receive</Button>}
            {mine && po.status === 'open' && can('purchases:write') && <Button size="sm" variant="ghost" icon={XCircle} onClick={() => doAction(po, 'cancel')}>Cancel</Button>}
            {mine && po.status === 'partially_received' && can('purchases:write') && <Button size="sm" variant="ghost" icon={Lock} onClick={() => doAction(po, 'close')}>Close</Button>}
          </div>
        );
      },
    },
  ];

  return (
    <>
      <Toolbar>
        <Select value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }} className="w-52" placeholder="All statuses">
          <option value="pending">Awaiting receipt</option>
          {['open', 'partially_received', 'received', 'closed', 'cancelled'].map((s) => <option key={s} value={s}>{s.replace('_', ' ')}</option>)}
        </Select>
      </Toolbar>
      <ErrorNote error={error} />
      <Card padded={false}>
        <DataTable columns={columns} rows={data?.data} loading={isFetching && !data} empty="No purchase orders" />
        <Pagination pagination={data?.pagination} onPage={setPage} />
      </Card>
    </>
  );
}

function ReceiptsTab() {
  const { activeUnit } = useSession();
  const [page, setPage] = useState(1);
  const { data, isFetching, error } = useReceiptsQuery({ unit: activeUnit, page, limit: 20 });
  const columns = [
    { key: 'number', header: 'GRN', render: (r) => <span className="font-medium">{r.number}</span> },
    { key: 'unit', header: 'Unit', render: (r) => <Badge tone="indigo">{r.unit.code}</Badge> },
    { key: 'po', header: 'Against', render: (r) => r.purchaseOrder?.number || <span className="text-slate-400">Direct</span> },
    { key: 'supplier', header: 'Supplier', render: (r) => r.supplier?.name },
    { key: 'items', wrap: true, header: 'Items', render: (r) => <span className="text-slate-600">{r.lines.map((l) => `${l.product.code} × ${quantity(l.quantity)}`).join(', ')}</span> },
    { key: 'date', header: 'Received', render: (r) => formatDate(r.receivedAt) },
    { key: 'value', header: 'Value', align: 'right', render: (r) => money(r.totalValue) },
  ];
  return (
    <>
      <ErrorNote error={error} />
      <Card padded={false}>
        <DataTable columns={columns} rows={data?.data} loading={isFetching && !data} empty="No material receipts yet" />
        <Pagination pagination={data?.pagination} onPage={setPage} />
      </Card>
    </>
  );
}

export default function PurchasesPage() {
  const { activeUnit, units, can } = useSession();
  const [tab, setTab] = useState('orders');
  const [creating, setCreating] = useState(false);
  const [receiving, setReceiving] = useState(null);

  return (
    <>
      <PageHeader title="Purchasing" description="Purchase orders and goods receipts. Stock is added only when a receipt is posted.">
        {can('purchases:write') && <Button icon={Plus} onClick={() => setCreating(true)}>New purchase order</Button>}
      </PageHeader>
      <div className="mb-4"><Tabs value={tab} onChange={setTab} tabs={[{ value: 'orders', label: 'Purchase orders' }, { value: 'receipts', label: 'Material receipts' }]} /></div>
      {tab === 'orders' ? <OrdersTab onReceive={setReceiving} /> : <ReceiptsTab />}
      {creating && <NewPurchaseModal onClose={() => setCreating(false)} defaultUnit={activeUnit || units[0]?._id || ''} />}
      {receiving && <ReceiveModal po={receiving} onClose={() => setReceiving(null)} />}
    </>
  );
}
