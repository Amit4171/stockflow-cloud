// Job work (Stage 9): material sent to an outside job worker for processing.
// Orders, delivery challans, receipts with wastage, returns, closing, and a
// per-job-worker view of what they hold and the GST one-year return date.

import { useState } from 'react';
import { CheckCircle2, PackageCheck, Plus, Printer, Search, Send, Undo2, XCircle } from 'lucide-react';
import {
  useChallanQuery, useCreateJobWorkMutation, useJobWorkActionMutation, useJobWorkOrderQuery, useJobWorkOrdersQuery, useJobWorkersQuery,
} from '../../features/job-work/jobWorkApi';
import { useProductsQuery, useSuppliersQuery } from '../../features/catalog/catalogApi';
import { useBomsQuery } from '../../features/manufacturing/manufacturingApi';
import { useSession } from '../../hooks/useSession';
import { useDebounce } from '../../hooks/useDebounce';
import { useNotify } from '../../hooks/useNotify';
import { canUseUnit } from '../../utils/permissions';
import { Badge, Button, Card, ErrorNote, Field, Input, PageHeader, Select, Spinner, Tabs, Textarea, Toolbar } from '../../components/ui';
import DataTable, { Pagination } from '../../components/common/DataTable';
import Modal from '../../components/common/Modal';
import UnitSelect from '../../components/common/UnitSelect';
import WarehouseSelect from '../../components/common/WarehouseSelect';
import StatusBadge from '../../components/common/StatusBadge';
import LineItemsEditor, { toPayloadLines } from '../../components/common/LineItemsEditor';
import { formatDate, money, moneyExact, quantity } from '../../utils/format';

const STATUSES = ['open', 'at_worker', 'partially_received', 'received', 'completed', 'cancelled'];
const OPEN_STATES = ['at_worker', 'partially_received', 'received'];
const round3 = (n) => Math.round(n * 1000) / 1000;
const atWorker = (m) => round3(m.issuedQuantity - m.returnedQuantity - m.consumedQuantity - m.scrapQuantity);
const itemLabel = (p) => (p ? `${p.code} · ${p.name}` : '');

// Turns a {productId: "12"} map into API lines, leaving out blanks and zeros.
const linesFrom = (values) => Object.entries(values).filter(([, v]) => Number(v) > 0).map(([product, v]) => ({ product, quantity: Number(v) }));

// ------------------------------------------------------------------ create

function NewOrderModal({ onClose, defaultUnit }) {
  const notify = useNotify();
  const { has } = useSession();
  const [create, { isLoading }] = useCreateJobWorkMutation();
  const [form, setForm] = useState({ unit: defaultUnit, jobWorker: '', process: '', product: '', bom: '', quantity: '', ratePerUnit: '', expectedDate: '', warehouse: undefined, notes: '' });
  const [materials, setMaterials] = useState([{ product: '', quantity: '' }]);
  const useBom = Boolean(form.bom);
  const { data: workers } = useSuppliersQuery({ jobWorker: true, active: true, limit: 100 });
  const { data: products } = useProductsQuery({ unit: form.unit, limit: 100, active: true }, { skip: !form.unit });
  const { data: boms } = useBomsQuery({ unit: form.unit, active: true, limit: 100 }, { skip: !form.unit || !has('manufacturing') });
  const outputs = (products?.data || []).filter((p) => p.type !== 'raw_material');
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });

  const submit = async () => {
    const lines = useBom ? undefined : toPayloadLines(materials);
    if (!form.unit || !form.jobWorker) return notify.error('Choose the unit and the job worker');
    if (form.process.trim().length < 2) return notify.error('Describe the process, for example "Chrome plating"');
    if (!(Number(form.quantity) > 0)) return notify.error('Enter how many pieces should come back');
    if (!useBom && (!form.product || !lines)) return notify.error('Pick the item that comes back and the materials you send');
    const body = {
      unit: form.unit, jobWorker: form.jobWorker, process: form.process.trim(), quantity: Number(form.quantity),
      ...(useBom ? { bom: form.bom } : { product: form.product, materials: lines }),
      ...(form.ratePerUnit !== '' && { ratePerUnit: Number(form.ratePerUnit) }),
      ...(form.expectedDate && { expectedDate: form.expectedDate }),
      ...(form.warehouse && { warehouse: form.warehouse }),
      ...(form.notes.trim() && { notes: form.notes.trim() }),
    };
    const ok = await notify.run(create(body), (r) => `${r.data.number} created. Send the material when it leaves.`);
    if (ok) onClose();
  };

  return (
    <Modal open size="lg" onClose={onClose} title="New job work order"
      subtitle="Nothing moves yet. Stock leaves your warehouse when you send material, with a delivery challan."
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={isLoading} onClick={submit}>Create order</Button></>}>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-4">
        <Field label="Unit" className="sm:col-span-2">
          <UnitSelect value={form.unit} onChange={(unit) => { setForm({ ...form, unit, product: '', bom: '', warehouse: undefined }); setMaterials([{ product: '', quantity: '' }]); }} />
        </Field>
        <Field label="Job worker" className="sm:col-span-2" hint={workers?.data.length === 0 ? 'Tick "Job worker" on a supplier first.' : undefined}>
          <Select value={form.jobWorker} onChange={set('jobWorker')} placeholder="Select job worker" aria-label="Job worker">
            {workers?.data.map((s) => <option key={s._id} value={s._id}>{s.code} · {s.name}</option>)}
          </Select>
        </Field>
        <Field label="Process" className="sm:col-span-2"><Input value={form.process} onChange={set('process')} placeholder="Chrome plating" aria-label="Process" /></Field>
        <Field label="Pieces to come back"><Input type="number" min="0" step="any" value={form.quantity} onChange={set('quantity')} aria-label="Quantity" /></Field>
        <Field label="Rate per piece (₹)" hint="Before GST"><Input type="number" min="0" step="any" value={form.ratePerUnit} onChange={set('ratePerUnit')} aria-label="Rate per piece" /></Field>
        <Field label="Expected back by"><Input type="date" value={form.expectedDate} onChange={set('expectedDate')} /></Field>
        <WarehouseSelect unit={form.unit} value={form.warehouse} onChange={(warehouse) => setForm({ ...form, warehouse })} label="Send from / receive into" className="sm:col-span-3" />
        {has('manufacturing') && boms?.data.length > 0 && (
          <Field label="Materials from a BOM (optional)" className="sm:col-span-4">
            <Select value={form.bom} onChange={set('bom')}>
              <option value="">No - list the materials myself</option>
              {boms.data.map((b) => <option key={b._id} value={b._id}>{itemLabel(b.product)} (BOM v{b.version})</option>)}
            </Select>
          </Field>
        )}
        {!useBom && (
          <Field label="Item that comes back" className="sm:col-span-4">
            <Select value={form.product} onChange={set('product')} placeholder="Select item" aria-label="Item that comes back">
              {outputs.map((p) => <option key={p._id} value={p._id}>{itemLabel(p)}</option>)}
            </Select>
          </Field>
        )}
      </div>
      {!useBom && (
        <>
          <p className="mb-2 mt-5 text-sm font-medium text-slate-700">Materials for the whole order</p>
          <LineItemsEditor unit={form.unit} lines={materials} onChange={setMaterials} types={['raw_material', 'component']} qtyLabel="Planned qty" showStock />
        </>
      )}
      <Field label="Notes" className="mt-4"><Textarea value={form.notes} onChange={set('notes')} /></Field>
    </Modal>
  );
}

// ------------------------------------------------------------------ issue

function IssueModal({ order, onClose }) {
  const notify = useNotify();
  const [action, { isLoading }] = useJobWorkActionMutation();
  const [values, setValues] = useState(() => Object.fromEntries(order.materials.map((m) => [m.product._id, String(Math.max(0, round3(m.plannedQuantity - m.issuedQuantity)))])));
  const [vehicleNumber, setVehicle] = useState('');
  const [note, setNote] = useState('');

  const submit = async () => {
    const lines = linesFrom(values);
    if (!lines.length) return notify.error('Enter a quantity for at least one material');
    const ok = await notify.run(
      action({ id: order._id, action: 'issue', body: { lines, ...(vehicleNumber.trim() && { vehicleNumber: vehicleNumber.trim() }), ...(note.trim() && { note: note.trim() }) } }),
      (r) => `Challan ${r.challan} created. Print it to go with the goods.`,
    );
    if (ok) onClose(ok.challan);
  };

  return (
    <Modal open size="lg" onClose={() => onClose()} title={`Send material · ${order.number}`} subtitle={`To ${order.jobWorker.name}. The stock stays yours: it moves to their warehouse (${order.workerWarehouse.code}) and a delivery challan is numbered.`}
      footer={<><Button variant="secondary" onClick={() => onClose()}>Cancel</Button><Button icon={Send} loading={isLoading} onClick={submit}>Send and create challan</Button></>}>
      <table className="w-full text-sm">
        <thead className="text-xs text-slate-500"><tr><th className="pb-2 text-left">Material</th><th className="pb-2 text-right">Planned</th><th className="pb-2 text-right">Already sent</th><th className="pb-2 text-right">Send now</th></tr></thead>
        <tbody className="divide-y divide-slate-100">
          {order.materials.map((m) => (
            <tr key={m.product._id}>
              <td className="py-2">{itemLabel(m.product)}</td>
              <td className="tabular py-2 text-right">{quantity(m.plannedQuantity)} {m.product.uom}</td>
              <td className="tabular py-2 text-right">{quantity(m.issuedQuantity)}</td>
              <td className="py-2 pl-4">
                <Input type="number" min="0" step="any" value={values[m.product._id]} onChange={(e) => setValues({ ...values, [m.product._id]: e.target.value })} className="ml-auto w-28 text-right" aria-label={`Send ${m.product.code}`} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-3">
        <Field label="Vehicle number"><Input value={vehicleNumber} onChange={(e) => setVehicle(e.target.value.toUpperCase())} placeholder="KA01AB1234" maxLength={20} /></Field>
        <Field label="Note" className="sm:col-span-2"><Input value={note} onChange={(e) => setNote(e.target.value)} /></Field>
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------- receive

function ReceiveModal({ order, onClose }) {
  const notify = useNotify();
  const [action, { isLoading }] = useJobWorkActionMutation();
  const pending = order.summary.pendingQuantity;
  const [good, setGood] = useState(String(pending));
  const [rejected, setRejected] = useState('');
  const [consumed, setConsumed] = useState({});
  const [scrap, setScrap] = useState({});
  const [workerChallan, setWorkerChallan] = useState('');
  const [note, setNote] = useState('');
  const processed = (Number(good) || 0) + (Number(rejected) || 0);
  const standard = (m) => round3((m.plannedQuantity / order.quantity) * processed);

  const submit = async () => {
    if (!(processed > 0)) return notify.error('Enter the good or rejected pieces');
    const consumption = linesFrom(consumed);
    const scrapLines = linesFrom(scrap);
    const body = {
      quantity: Number(good) || 0,
      ...(Number(rejected) > 0 && { rejectedQuantity: Number(rejected) }),
      ...(consumption.length && { consumption }),
      ...(scrapLines.length && { scrap: scrapLines }),
      ...(workerChallan.trim() && { workerChallan: workerChallan.trim() }),
      ...(note.trim() && { note: note.trim() }),
    };
    const ok = await notify.run(action({ id: order._id, action: 'receive', body }), (r) => `Receipt ${r.receipt} recorded`);
    if (ok) onClose();
  };

  return (
    <Modal open size="lg" onClose={onClose} title={`Receive goods · ${order.number}`} subtitle={`${itemLabel(order.product)} from ${order.jobWorker.name}. ${quantity(pending)} still due.`}
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button variant="success" icon={PackageCheck} loading={isLoading} onClick={submit}>Record receipt</Button></>}>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <Field label="Good pieces" hint="Go into stock"><Input type="number" min="0" step="any" value={good} onChange={(e) => setGood(e.target.value)} aria-label="Good pieces" /></Field>
        <Field label="Rejected pieces" hint="Spoiled by the job worker"><Input type="number" min="0" step="any" value={rejected} onChange={(e) => setRejected(e.target.value)} aria-label="Rejected pieces" /></Field>
        <Field label="Their challan no."><Input value={workerChallan} onChange={(e) => setWorkerChallan(e.target.value)} maxLength={40} /></Field>
      </div>
      <p className="mb-1 mt-5 text-sm font-medium text-slate-700">Material used</p>
      <p className="mb-3 text-xs text-slate-500">Leave blank to use the standard for the pieces processed. Wastage is material spoiled on top; it is costed into the good pieces.</p>
      <table className="w-full text-sm">
        <thead className="text-xs text-slate-500"><tr><th className="pb-2 text-left">Material</th><th className="pb-2 text-right">At worker</th><th className="pb-2 text-right">Used</th><th className="pb-2 text-right">Wastage</th></tr></thead>
        <tbody className="divide-y divide-slate-100">
          {order.materials.map((m) => (
            <tr key={m.product._id}>
              <td className="py-2">{itemLabel(m.product)}</td>
              <td className="tabular py-2 text-right">{quantity(atWorker(m))} {m.product.uom}</td>
              <td className="py-2 pl-3">
                <Input type="number" min="0" step="any" placeholder={String(standard(m))} value={consumed[m.product._id] ?? ''} onChange={(e) => setConsumed({ ...consumed, [m.product._id]: e.target.value })} className="ml-auto w-24 text-right" aria-label={`Used ${m.product.code}`} />
              </td>
              <td className="py-2 pl-3">
                <Input type="number" min="0" step="any" placeholder="0" value={scrap[m.product._id] ?? ''} onChange={(e) => setScrap({ ...scrap, [m.product._id]: e.target.value })} className="ml-auto w-24 text-right" aria-label={`Wastage ${m.product.code}`} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <Field label="Note" className="mt-4"><Input value={note} onChange={(e) => setNote(e.target.value)} /></Field>
    </Modal>
  );
}

// ----------------------------------------------------------------- return

function ReturnModal({ order, onClose }) {
  const notify = useNotify();
  const [action, { isLoading }] = useJobWorkActionMutation();
  const out = order.materials.filter((m) => atWorker(m) > 0);
  const [values, setValues] = useState(() => Object.fromEntries(out.map((m) => [m.product._id, String(atWorker(m))])));
  const [note, setNote] = useState('');

  const submit = async () => {
    const lines = linesFrom(values);
    if (!lines.length) return notify.error('Enter a quantity for at least one material');
    const ok = await notify.run(action({ id: order._id, action: 'return', body: { lines, ...(note.trim() && { note: note.trim() }) } }), (r) => `Return ${r.return} recorded`);
    if (ok) onClose();
  };

  return (
    <Modal open onClose={onClose} title={`Material back · ${order.number}`} subtitle="Unused material the job worker sent back. It goes into your warehouse at the cost it left with."
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button icon={Undo2} loading={isLoading} onClick={submit}>Record return</Button></>}>
      <table className="w-full text-sm">
        <thead className="text-xs text-slate-500"><tr><th className="pb-2 text-left">Material</th><th className="pb-2 text-right">At worker</th><th className="pb-2 text-right">Returned</th></tr></thead>
        <tbody className="divide-y divide-slate-100">
          {out.map((m) => (
            <tr key={m.product._id}>
              <td className="py-2">{itemLabel(m.product)}</td>
              <td className="tabular py-2 text-right">{quantity(atWorker(m))} {m.product.uom}</td>
              <td className="py-2 pl-4">
                <Input type="number" min="0" max={atWorker(m)} step="any" value={values[m.product._id]} onChange={(e) => setValues({ ...values, [m.product._id]: e.target.value })} className="ml-auto w-28 text-right" aria-label={`Return ${m.product.code}`} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <Field label="Note" className="mt-4"><Input value={note} onChange={(e) => setNote(e.target.value)} /></Field>
    </Modal>
  );
}

// ------------------------------------------------------------------ close

function CloseModal({ order, onClose }) {
  const notify = useNotify();
  const [action, { isLoading }] = useJobWorkActionMutation();
  const out = order.materials.filter((m) => atWorker(m) > 0);
  const [writeOff, setWriteOff] = useState(false);
  const [note, setNote] = useState('');
  const short = order.summary.pendingQuantity > 0;

  const submit = async () => {
    if (out.length && !writeOff) return notify.error('Record the return of the material first, or tick "write it off"');
    if (writeOff && !note.trim()) return notify.error('Say why the material is being written off');
    const ok = await notify.run(action({ id: order._id, action: 'close', body: { ...(writeOff && { writeOff: true }), ...(note.trim() && { note: note.trim() }) } }), `${order.number} closed`);
    if (ok) onClose();
  };

  return (
    <Modal open onClose={onClose} title={`Close ${order.number}`}
      subtitle={short ? `${quantity(order.summary.pendingQuantity)} pieces never came back. Closing marks the order as short-closed.` : 'Every planned piece is back.'}
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button variant={writeOff ? 'danger' : 'primary'} icon={CheckCircle2} loading={isLoading} onClick={submit}>Close order</Button></>}>
      {out.length > 0 ? (
        <>
          <p className="text-sm text-slate-700">Still at {order.jobWorker.name}:</p>
          <ul className="my-2 divide-y divide-slate-100 text-sm">
            {out.map((m) => <li key={m.product._id} className="flex justify-between py-1.5"><span>{itemLabel(m.product)}</span><span className="tabular">{quantity(atWorker(m))} {m.product.uom}</span></li>)}
          </ul>
          <label className="mt-3 flex items-start gap-2 text-sm text-slate-700">
            <input type="checkbox" className="mt-0.5" checked={writeOff} onChange={(e) => setWriteOff(e.target.checked)} aria-label="Write off" />
            <span>It won&apos;t come back: write it off as a loss. <span className="text-slate-500">This removes it from stock and is recorded in the audit log.</span></span>
          </label>
        </>
      ) : <p className="text-sm text-slate-600">No material is left at the job worker.</p>}
      <Field label={writeOff ? 'Reason (required)' : 'Note'} className="mt-4"><Textarea value={note} onChange={(e) => setNote(e.target.value)} /></Field>
    </Modal>
  );
}

// ---------------------------------------------------------------- challan

function ChallanModal({ order, number, onClose }) {
  const { data, isLoading, error } = useChallanQuery({ id: order._id, number });
  const c = data?.data;
  return (
    <Modal open size="lg" onClose={onClose} title={`Delivery challan ${number}`}
      footer={<Button variant="secondary" icon={Printer} onClick={() => window.print()} disabled={!c}>Print</Button>}>
      <ErrorNote error={error} />
      {isLoading || !c ? (!error && <Spinner />) : (
        <div className="text-sm">
          <p className="text-center text-xs font-semibold uppercase tracking-widest text-slate-500">Delivery challan · goods sent for job work</p>
          <div className="mt-4 flex justify-between gap-6">
            <div>
              <p className="text-xs uppercase tracking-wide text-slate-500">From</p>
              <p className="font-semibold text-slate-900">{c.from.name}</p>
              {c.from.brand && c.from.brand !== c.from.name && <p className="text-slate-500">{c.from.brand}</p>}
              <p className="text-slate-500">{c.from.unit}</p>
              {c.from.address && <p className="whitespace-pre-line text-slate-500">{c.from.address}</p>}
              {c.from.gstin && <p className="text-slate-600">GSTIN {c.from.gstin}</p>}
            </div>
            <div className="text-right">
              <p className="font-semibold">{c.number}</p>
              <p className="text-slate-500">Date {formatDate(c.date)}</p>
              <p className="text-slate-500">Order {c.order}</p>
              {c.vehicleNumber && <p className="text-slate-500">Vehicle {c.vehicleNumber}</p>}
            </div>
          </div>
          <div className="mt-5">
            <p className="text-xs uppercase tracking-wide text-slate-500">To (job worker)</p>
            <p className="font-medium">{c.to.name} <span className="text-slate-400">({c.to.code})</span></p>
            {c.to.address && <p className="whitespace-pre-line text-slate-500">{c.to.address}</p>}
            {c.to.gstin && <p className="text-slate-600">GSTIN {c.to.gstin}</p>}
            {c.to.phone && <p className="text-slate-500">{c.to.phone}</p>}
          </div>
          <p className="mt-4"><span className="text-slate-500">Process:</span> {c.process}</p>
          <table className="mt-4 w-full">
            <thead className="border-b border-slate-200 text-xs text-slate-500"><tr><th className="pb-2 text-left">Item</th><th className="pb-2 text-right">Qty</th><th className="pb-2 text-right">Rate</th><th className="pb-2 text-right">Value</th></tr></thead>
            <tbody className="divide-y divide-slate-100">
              {c.lines.map((l) => (
                <tr key={l.code}>
                  <td className="py-2"><span className="font-mono text-xs font-semibold">{l.code}</span> {l.name}</td>
                  <td className="tabular py-2 text-right">{quantity(l.quantity)} {l.uom}</td>
                  <td className="tabular py-2 text-right">{moneyExact(l.rate)}</td>
                  <td className="tabular py-2 text-right">{moneyExact(l.value)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <dl className="ml-auto mt-3 w-64 space-y-1">
            <div className="flex justify-between border-t border-slate-200 pt-1 font-semibold"><dt>Total value</dt><dd className="tabular">{moneyExact(c.totalValue)}</dd></div>
          </dl>
          {c.note && <p className="mt-3 text-slate-600">Note: {c.note}</p>}
          <p className="mt-5 rounded-md bg-slate-50 p-3 text-xs text-slate-600">{c.purpose} The goods must come back, or be supplied from the job worker&apos;s place, within one year of this challan.</p>
          <div className="mt-10 flex justify-between text-xs text-slate-500">
            <span>Received by (job worker)</span><span>For {c.from.name}</span>
          </div>
        </div>
      )}
    </Modal>
  );
}

// ----------------------------------------------------------- order detail

function OrderDetail({ id, onChallan }) {
  const { data, isLoading } = useJobWorkOrderQuery(id);
  const o = data?.data;
  if (isLoading || !o) return <Spinner />;
  const { costing, materials } = o.summary;
  return (
    <div className="space-y-4 text-sm">
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <dl className="space-y-1">
          <div className="flex justify-between"><dt className="text-slate-500">Process</dt><dd>{o.process}</dd></div>
          <div className="flex justify-between"><dt className="text-slate-500">Warehouse</dt><dd>{o.warehouse.code}</dd></div>
          <div className="flex justify-between"><dt className="text-slate-500">Rate per piece</dt><dd>{moneyExact(o.ratePerUnit)}</dd></div>
          <div className="flex justify-between"><dt className="text-slate-500">Material cost</dt><dd>{moneyExact(costing.materialCost)}</dd></div>
          {costing.scrapCost > 0 && <div className="flex justify-between"><dt className="text-slate-500">Wastage cost</dt><dd>{moneyExact(costing.scrapCost)}</dd></div>}
          <div className="flex justify-between"><dt className="text-slate-500">Job work charges</dt><dd>{moneyExact(costing.charges)}</dd></div>
          {o.receivedQuantity > 0 && <div className="flex justify-between font-medium"><dt>Cost per good piece</dt><dd>{moneyExact(costing.averageUnitCost)}</dd></div>}
          {o.summary.gstDueBy && (
            <div className="flex justify-between"><dt className="text-slate-500">GST: material back by</dt><dd className={o.summary.gstOverdue ? 'font-semibold text-rose-600' : ''}>{formatDate(o.summary.gstDueBy)}</dd></div>
          )}
          {o.notes && <p className="whitespace-pre-line pt-1 text-xs text-slate-500">{o.notes}</p>}
        </dl>
        <table className="lg:col-span-2">
          <thead className="text-xs text-slate-500">
            <tr><th className="text-left">Material</th><th className="text-right">Planned</th><th className="text-right">Sent</th><th className="text-right">Used</th><th className="text-right">Wastage</th><th className="text-right">Back</th><th className="text-right">At worker</th><th className="text-right" title="Used + wastage minus the standard for the pieces processed">Variance</th></tr>
          </thead>
          <tbody>
            {materials.map((m) => (
              <tr key={m.product._id}>
                <td className="py-0.5">{itemLabel(m.product)}</td>
                <td className="tabular text-right">{quantity(m.plannedQuantity)}</td>
                <td className="tabular text-right">{quantity(m.issuedQuantity)}</td>
                <td className="tabular text-right">{quantity(m.consumedQuantity)}</td>
                <td className="tabular text-right">{quantity(m.scrapQuantity)}</td>
                <td className="tabular text-right">{quantity(m.returnedQuantity)}</td>
                <td className="tabular text-right font-medium text-violet-700">{quantity(m.atWorker)}</td>
                <td className={`tabular text-right ${m.variance > 0 ? 'text-rose-600' : 'text-slate-500'}`}>{m.variance > 0 ? '+' : ''}{quantity(m.variance)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
        <div>
          <p className="mb-1 text-xs font-medium uppercase tracking-wide text-slate-500">Delivery challans</p>
          {o.issues.length === 0 && <p className="text-xs text-slate-400">Nothing sent yet.</p>}
          {o.issues.map((i) => (
            <div key={i.number} className="flex items-center justify-between py-0.5">
              <span>{i.number} <span className="text-xs text-slate-500">{formatDate(i.at)}{i.vehicleNumber && ` · ${i.vehicleNumber}`}</span></span>
              <button type="button" className="text-slate-400 hover:text-indigo-600" title={`Print challan ${i.number}`} aria-label={`Print challan ${i.number}`} onClick={() => onChallan(o, i.number)}><Printer className="h-4 w-4" /></button>
            </div>
          ))}
        </div>
        <div>
          <p className="mb-1 text-xs font-medium uppercase tracking-wide text-slate-500">Receipts</p>
          {o.receipts.length === 0 && <p className="text-xs text-slate-400">No goods back yet.</p>}
          {o.receipts.map((r) => (
            <p key={r.number} className="py-0.5">
              {r.number} <span className="text-xs text-slate-500">{formatDate(r.at)} · {quantity(r.quantity)} good{r.rejectedQuantity > 0 && `, ${quantity(r.rejectedQuantity)} rejected`} · {moneyExact(r.unitCost)}/pc{r.workerChallan && ` · their ${r.workerChallan}`}</span>
            </p>
          ))}
        </div>
        <div>
          <p className="mb-1 text-xs font-medium uppercase tracking-wide text-slate-500">Returns and write-offs</p>
          {o.returns.length === 0 && <p className="text-xs text-slate-400">None.</p>}
          {o.returns.map((r) => (
            <p key={r.number} className="py-0.5">
              {r.number} {r.writtenOff && <Badge tone="red">Written off</Badge>} <span className="text-xs text-slate-500">{formatDate(r.at)} · {r.lines.map((l) => `${quantity(l.quantity)} ${l.product.code}`).join(', ')}</span>
            </p>
          ))}
        </div>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------- tabs

function OrdersTab({ onChallan }) {
  const { activeUnit, user, can } = useSession();
  const notify = useNotify();
  const [status, setStatus] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [expanded, setExpanded] = useState(null);
  const [dialog, setDialog] = useState(null);
  const debounced = useDebounce(search);
  const { data, isFetching, error } = useJobWorkOrdersQuery({ unit: activeUnit, status, search: debounced, page, limit: 20 });
  const [action] = useJobWorkActionMutation();

  const cancel = (o) => window.confirm(`Cancel ${o.number}? Nothing has been sent yet.`) && notify.run(action({ id: o._id, action: 'cancel' }), `${o.number} cancelled`);
  const closeDialog = (challan) => {
    const { order } = dialog;
    setDialog(null);
    if (challan) onChallan(order, challan);
  };

  const icon = (title, Icon, onClick, tone = 'hover:text-indigo-600') => (
    <button type="button" title={title} aria-label={title} onClick={onClick} className={`rounded p-1 text-slate-400 ${tone}`}><Icon className="h-4 w-4" /></button>
  );

  const columns = [
    { key: 'number', header: 'Order', render: (o) => <span className="font-medium">{o.number}</span> },
    { key: 'unit', header: 'Unit', render: (o) => <Badge tone="indigo">{o.unit.code}</Badge> },
    { key: 'worker', header: 'Job worker', render: (o) => o.jobWorker.name },
    { key: 'item', header: 'Item', wrap: true, render: (o) => <span><span className="font-mono text-xs font-semibold">{o.product.code}</span> {o.product.name}<span className="block text-xs text-slate-500">{o.process}</span></span> },
    { key: 'qty', header: 'Back / ordered', align: 'right', render: (o) => <span className="tabular">{quantity(o.receivedQuantity)} / {quantity(o.quantity)}{o.rejectedQuantity > 0 && <span className="block text-xs text-rose-600">{quantity(o.rejectedQuantity)} rejected</span>}</span> },
    { key: 'expected', header: 'Expected', render: (o) => <span className={o.summary.overdue ? 'font-medium text-rose-600' : ''}>{formatDate(o.expectedDate)}</span> },
    { key: 'status', header: 'Status', render: (o) => <span className="flex flex-wrap gap-1"><StatusBadge status={o.status} />{o.shortClosed && <Badge tone="amber">Short</Badge>}{o.summary.gstOverdue && <Badge tone="red">GST 1 yr passed</Badge>}</span> },
    {
      key: 'actions', header: '', align: 'right',
      render: (o) => {
        if (!can('jobwork:write') || !canUseUnit(user, o.unit._id)) return null;
        const out = o.materials.some((m) => atWorker(m) > 0);
        return (
          <div className="flex justify-end gap-0.5" onClick={(e) => e.stopPropagation()}>
            {['open', 'at_worker', 'partially_received'].includes(o.status) && icon('Send material', Send, () => setDialog({ kind: 'issue', order: o }))}
            {['at_worker', 'partially_received'].includes(o.status) && out && icon('Receive goods', PackageCheck, () => setDialog({ kind: 'receive', order: o }), 'hover:text-emerald-600')}
            {OPEN_STATES.includes(o.status) && out && icon('Material back', Undo2, () => setDialog({ kind: 'return', order: o }))}
            {OPEN_STATES.includes(o.status) && can('jobwork:close') && icon('Close order', CheckCircle2, () => setDialog({ kind: 'close', order: o }), 'hover:text-emerald-600')}
            {o.status === 'open' && icon('Cancel order', XCircle, () => cancel(o), 'hover:text-rose-600')}
          </div>
        );
      },
    },
  ];

  return (
    <>
      <Toolbar>
        <div className="relative w-64">
          <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
          <Input value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} placeholder="Order, challan or process" className="pl-9" aria-label="Search job work" />
        </div>
        <Select value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }} className="w-48" placeholder="All statuses" aria-label="Status">
          {STATUSES.map((s) => <option key={s} value={s}>{s.replace('_', ' ')}</option>)}
        </Select>
        <span className="text-xs text-slate-500">Click a row for materials, challans and costing.</span>
      </Toolbar>
      <ErrorNote error={error} />
      <Card padded={false}>
        <DataTable
          columns={columns}
          rows={data?.data}
          loading={isFetching && !data}
          empty="No job work orders"
          onRowClick={(o) => setExpanded(expanded === o._id ? null : o._id)}
          expandedKey={expanded}
          renderExpanded={(o) => <OrderDetail id={o._id} onChallan={onChallan} />}
        />
        <Pagination pagination={data?.pagination} onPage={setPage} />
      </Card>
      {dialog?.kind === 'issue' && <IssueModal order={dialog.order} onClose={closeDialog} />}
      {dialog?.kind === 'receive' && <ReceiveModal order={dialog.order} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'return' && <ReturnModal order={dialog.order} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'close' && <CloseModal order={dialog.order} onClose={() => setDialog(null)} />}
    </>
  );
}

function WorkersTab() {
  const { activeUnit } = useSession();
  const { data, isFetching, error } = useJobWorkersQuery({ unit: activeUnit });
  const columns = [
    { key: 'code', header: 'Code', render: (w) => <span className="font-mono text-xs font-semibold">{w.code}</span> },
    { key: 'name', header: 'Job worker', render: (w) => <span className="font-medium text-slate-800">{w.name}{!w.active && <Badge className="ml-2">Inactive</Badge>}</span> },
    { key: 'phone', header: 'Phone', render: (w) => w.phone },
    { key: 'open', header: 'Open orders', align: 'right', render: (w) => <span className="tabular">{w.openOrders}{w.overdueOrders > 0 && <span className="ml-1 text-xs text-rose-600">({w.overdueOrders} late)</span>}</span> },
    { key: 'items', header: 'Items held', align: 'right', render: (w) => w.itemsHeld },
    { key: 'value', header: 'Our stock there', align: 'right', render: (w) => <span className="tabular font-medium">{money(w.valueHeld)}</span> },
    { key: 'gst', header: 'GST: back by', render: (w) => (w.gstDueBy ? <span className={w.gstOverdue ? 'font-semibold text-rose-600' : ''}>{formatDate(w.gstDueBy)}{w.gstOverdue && ' (passed)'}</span> : '-') },
  ];
  return (
    <>
      <p className="mb-3 text-xs text-slate-500">
        Material at a job worker is still your stock: it counts in stock value but not in what you can sell. Under GST (CGST Act s.143) it must come back within a year of its challan.
      </p>
      <ErrorNote error={error} />
      <Card padded={false}>
        <DataTable columns={columns} rows={data?.data} loading={isFetching && !data} empty='No job workers yet. Tick "Job worker" on a supplier.' />
      </Card>
    </>
  );
}

export default function JobWorkPage() {
  const { activeUnit, units, can } = useSession();
  const [tab, setTab] = useState('orders');
  const [creating, setCreating] = useState(false);
  const [challan, setChallan] = useState(null);
  const defaultUnit = activeUnit || units.find((u) => u.type === 'manufacturing')?._id || units[0]?._id || '';

  return (
    <>
      <PageHeader title="Job work" description="Send material to outside job workers with a delivery challan, receive the processed goods, and track what they still hold.">
        {can('jobwork:write') && <Button icon={Plus} onClick={() => setCreating(true)}>New job work order</Button>}
      </PageHeader>
      <div className="mb-4"><Tabs value={tab} onChange={setTab} tabs={[{ value: 'orders', label: 'Orders' }, { value: 'workers', label: 'Job workers' }]} /></div>
      {tab === 'orders' ? <OrdersTab onChallan={(order, number) => setChallan({ order, number })} /> : <WorkersTab />}
      {creating && <NewOrderModal onClose={() => setCreating(false)} defaultUnit={defaultUnit} />}
      {challan && <ChallanModal order={challan.order} number={challan.number} onClose={() => setChallan(null)} />}
    </>
  );
}
