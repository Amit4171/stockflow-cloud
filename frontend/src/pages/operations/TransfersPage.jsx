// Stock transfers between units: create, dispatch, receive, cancel.

import { useState } from 'react';
import { ArrowRight, PackageCheck, Plus, Send, XCircle } from 'lucide-react';
import { useCreateTransferMutation, useTransferActionMutation, useTransfersQuery } from '../../features/transfers/transfersApi';
import { useSession } from '../../hooks/useSession';
import { useNotify } from '../../hooks/useNotify';
import { canUseUnit } from '../../utils/permissions';
import { Badge, Button, Card, ErrorNote, Field, PageHeader, Select, Textarea, Toolbar } from '../../components/ui';
import DataTable, { Pagination } from '../../components/common/DataTable';
import Modal from '../../components/common/Modal';
import UnitSelect from '../../components/common/UnitSelect';
import WarehouseSelect from '../../components/common/WarehouseSelect';
import StatusBadge from '../../components/common/StatusBadge';
import LineItemsEditor, { toPayloadLines } from '../../components/common/LineItemsEditor';
import { formatDate, formatDateTime, humanize, quantity } from '../../utils/format';
import { useUnitsQuery } from '../../features/catalog/catalogApi';

function NewTransferModal({ onClose, defaultUnit }) {
  const notify = useNotify();
  const [create, { isLoading }] = useCreateTransferMutation();
  // Destination can be any active unit, not only the ones the user works in.
  const { data: allUnits } = useUnitsQuery({ directory: true });
  const [form, setForm] = useState({ fromUnit: defaultUnit, toUnit: '', notes: '', dispatch: true });
  const [lines, setLines] = useState([{ product: '', quantity: '' }]);

  const submit = async () => {
    const payload = toPayloadLines(lines);
    if (!form.fromUnit || !form.toUnit || !payload) return notify.error('Choose both units and add at least one line');
    const ok = await notify.run(create({ ...form, notes: form.notes || undefined, lines: payload }), (r) => `${r.data.number} ${form.dispatch ? 'dispatched' : 'created'}`);
    if (ok) onClose();
  };

  return (
    <Modal open size="lg" onClose={onClose} title="New stock transfer" subtitle="Goods go out at the sender's average cost and are received into the matching item of the destination unit (linked by catalog key)."
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button icon={form.dispatch ? Send : Plus} loading={isLoading} onClick={submit}>{form.dispatch ? 'Create and dispatch' : 'Create transfer'}</Button></>}>
      <div className="grid grid-cols-1 items-end gap-4 sm:grid-cols-[1fr_auto_1fr]">
        <Field label="From"><UnitSelect value={form.fromUnit} onChange={(fromUnit) => { setForm({ ...form, fromUnit, fromWarehouse: undefined, toUnit: form.toUnit === fromUnit ? '' : form.toUnit }); setLines([{ product: '', quantity: '' }]); }} /></Field>
        <ArrowRight className="mb-2.5 hidden h-5 w-5 text-slate-400 sm:block" />
        <Field label="To">
          <Select value={form.toUnit} onChange={(e) => setForm({ ...form, toUnit: e.target.value })} placeholder="Select destination">
            {allUnits?.data.filter((u) => u._id !== form.fromUnit).map((u) => <option key={u._id} value={u._id}>{u.code} · {u.name}</option>)}
          </Select>
        </Field>
      </div>
      <WarehouseSelect unit={form.fromUnit} value={form.fromWarehouse} onChange={(fromWarehouse) => setForm({ ...form, fromWarehouse })} label="Send from" className="mt-4 sm:w-1/2" />
      <div className="mt-5">
        <LineItemsEditor unit={form.fromUnit} lines={lines} onChange={setLines} showStock types={['finished_good', 'component', 'raw_material']} />
      </div>
      <Field label="Notes (vehicle, driver, e-way bill…)" className="mt-4"><Textarea value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} /></Field>
      <label className="mt-4 flex items-center gap-2 text-sm text-slate-600">
        <input type="checkbox" checked={form.dispatch} onChange={(e) => setForm({ ...form, dispatch: e.target.checked })} className="rounded border-slate-300" />
        Dispatch immediately (deduct from source stock now)
      </label>
    </Modal>
  );
}

function TransferDetail({ t }) {
  return (
    <div className="grid grid-cols-1 gap-6 text-sm md:grid-cols-2">
      <table className="w-full">
        <thead className="text-xs text-slate-500"><tr><th className="text-left">Sent as</th><th className="text-left">Received as</th><th className="text-right">Qty</th></tr></thead>
        <tbody>
          {t.lines.map((l) => (
            <tr key={l.fromProduct._id}>
              <td className="py-0.5"><span className="font-mono text-xs font-semibold">{l.fromProduct.code}</span> {l.fromProduct.name}</td>
              <td className="py-0.5 font-mono text-xs font-semibold">{l.toProduct.code}</td>
              <td className="tabular text-right">{quantity(l.quantity)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <ol className="space-y-1.5 border-l border-slate-200 pl-4">
        {t.history.map((h, i) => (
          <li key={i} className="relative">
            <span className="absolute -left-[21px] top-1.5 h-2 w-2 rounded-full bg-brand-500" />
            <span className="font-medium">{humanize(h.status)}</span>
            <span className="text-slate-500"> · {formatDateTime(h.at)} · {h.by?.name || 'System'}</span>
            {h.note && <span className="block text-xs text-slate-500">{h.note}</span>}
          </li>
        ))}
      </ol>
    </div>
  );
}

// Receiving: the destination picks the warehouse (only asked when it has more than one).
function ReceiveModal({ transfer, onClose }) {
  const notify = useNotify();
  const [action, { isLoading }] = useTransferActionMutation();
  const [warehouse, setWarehouse] = useState();
  const submit = async () => {
    const ok = await notify.run(action({ id: transfer._id, action: 'receive', warehouse }), `${transfer.number} received`);
    if (ok) onClose();
  };
  return (
    <Modal open onClose={onClose} title={`Receive ${transfer.number}`} subtitle={`${transfer.fromUnit.code} → ${transfer.toUnit.code}`}
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button icon={PackageCheck} loading={isLoading} onClick={submit}>Confirm receipt</Button></>}>
      <p className="mb-4 text-sm text-slate-600">{transfer.lines.map((l) => `${l.fromProduct.code} × ${quantity(l.quantity)}`).join(', ')}</p>
      <WarehouseSelect unit={transfer.toUnit._id} value={warehouse} onChange={setWarehouse} label="Receive into" />
    </Modal>
  );
}

export default function TransfersPage() {
  const { activeUnit, units, user, can } = useSession();
  const notify = useNotify();
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const [creating, setCreating] = useState(false);
  const [expanded, setExpanded] = useState(null);
  const [receiving, setReceiving] = useState(null);
  const { data, isFetching, error } = useTransfersQuery({ unit: activeUnit, status: status === 'pending' ? '' : status, pending: status === 'pending', page, limit: 20 });
  const [action] = useTransferActionMutation();

  const act = (t, verb) => {
    if (verb === 'cancel' && !window.confirm(`Cancel ${t.number}?${t.status === 'in_transit' ? ' Goods will be returned to the sender.' : ''}`)) return;
    const done = { dispatch: 'dispatched', receive: 'received', cancel: 'cancelled' }[verb];
    notify.run(action({ id: t._id, action: verb }), `${t.number} ${done}`);
  };

  const columns = [
    { key: 'number', header: 'Transfer', render: (t) => <span className="font-medium">{t.number}</span> },
    { key: 'route', header: 'Route', render: (t) => <span className="flex items-center gap-1.5"><Badge tone="indigo">{t.fromUnit.code}</Badge><ArrowRight className="h-3.5 w-3.5 text-slate-400" /><Badge tone="indigo">{t.toUnit.code}</Badge></span> },
    { key: 'items', wrap: true, header: 'Items', render: (t) => <span className="text-slate-600">{t.lines.map((l) => `${l.fromProduct.code} × ${quantity(l.quantity)}`).join(', ')}</span> },
    { key: 'date', header: 'Requested', render: (t) => formatDate(t.requestedAt) },
    { key: 'received', header: 'Received', render: (t) => formatDate(t.receivedAt) },
    { key: 'status', header: 'Status', render: (t) => <StatusBadge status={t.status} /> },
    {
      key: 'actions', header: '', align: 'right',
      render: (t) => {
        if (!can('transfers:write')) return null;
        const atSource = canUseUnit(user, t.fromUnit._id);
        const atDestination = canUseUnit(user, t.toUnit._id);
        return (
          <div className="flex justify-end gap-1" onClick={(e) => e.stopPropagation()}>
            {t.status === 'pending' && atSource && <Button size="sm" variant="secondary" icon={Send} onClick={() => act(t, 'dispatch')}>Dispatch</Button>}
            {t.status === 'in_transit' && atDestination && <Button size="sm" variant="success" icon={PackageCheck} onClick={() => setReceiving(t)}>Receive</Button>}
            {['pending', 'in_transit'].includes(t.status) && atSource && <Button size="sm" variant="ghost" icon={XCircle} onClick={() => act(t, 'cancel')}>Cancel</Button>}
          </div>
        );
      },
    },
  ];

  const rows = data?.data;
  return (
    <>
      <PageHeader title="Stock transfers" description="Move inventory between units. Stock leaves the sender on dispatch and only reaches the receiver once they confirm receipt.">
        {can('transfers:write') && <Button icon={Plus} onClick={() => setCreating(true)}>New transfer</Button>}
      </PageHeader>
      <Toolbar>
        <Select value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }} className="w-48" placeholder="All statuses">
          <option value="pending">Open (pending or in transit)</option>
          {['pending', 'in_transit', 'received', 'cancelled'].map((s) => <option key={s} value={s}>{humanize(s)}</option>)}
        </Select>
        <span className="text-xs text-slate-500">Click a row for the item mapping and audit trail.</span>
      </Toolbar>
      <ErrorNote error={error} />
      <Card padded={false}>
        <DataTable
          columns={columns}
          rows={rows}
          loading={isFetching && !data}
          empty="No transfers"
          onRowClick={(t) => setExpanded(expanded === t._id ? null : t._id)}
          expandedKey={expanded}
          renderExpanded={(t) => <TransferDetail t={t} />}
        />
        <Pagination pagination={data?.pagination} onPage={setPage} />
      </Card>
      {creating && <NewTransferModal onClose={() => setCreating(false)} defaultUnit={activeUnit || units.find((u) => u.type === 'manufacturing')?._id || units[0]?._id || ''} />}
      {receiving && <ReceiveModal transfer={receiving} onClose={() => setReceiving(null)} />}
    </>
  );
}
