// Sales orders and invoices: create, dispatch, invoice, mark paid, print.

import { useState } from 'react';
import { FileText, Plus, Printer, Truck, XCircle, BadgeCheck } from 'lucide-react';
import {
  useCreateSalesOrderMutation, useInvoiceQuery, useInvoicesQuery, usePayInvoiceMutation, useSalesActionMutation, useSalesOrdersQuery,
} from '../../features/sales/salesApi';
import { useCustomersQuery } from '../../features/catalog/catalogApi';
import { useSession } from '../../hooks/useSession';
import { useNotify } from '../../hooks/useNotify';
import { canUseUnit } from '../../utils/permissions';
import { Badge, Button, Card, ErrorNote, Field, Input, PageHeader, Select, Spinner, Tabs, Textarea, Toolbar } from '../../components/ui';
import DataTable, { Pagination } from '../../components/common/DataTable';
import Modal from '../../components/common/Modal';
import UnitSelect from '../../components/common/UnitSelect';
import WarehouseSelect from '../../components/common/WarehouseSelect';
import { useStockPolicyQuery } from '../../features/inventory/stockEngineApi';
import StatusBadge from '../../components/common/StatusBadge';
import LineItemsEditor, { toPayloadLines } from '../../components/common/LineItemsEditor';
import { formatDate, humanize, money, moneyExact, quantity } from '../../utils/format';

function NewOrderModal({ onClose, defaultUnit }) {
  const notify = useNotify();
  const [create, { isLoading }] = useCreateSalesOrderMutation();
  // Company stock rule (Stock control → Stock rules) decides when stock is held.
  const reserveNow = useStockPolicyQuery().data?.data?.salesReservation === 'on_confirm';
  const { data: customers } = useCustomersQuery({ limit: 100, active: true });
  const [form, setForm] = useState({ unit: defaultUnit, customer: '', taxRate: 18, notes: '' });
  const [lines, setLines] = useState([{ product: '', quantity: '', unitPrice: '' }]);

  const subtotal = lines.reduce((s, l) => s + (Number(l.quantity) || 0) * (Number(l.unitPrice) || 0), 0);
  const tax = (subtotal * (Number(form.taxRate) || 0)) / 100;

  const submit = async () => {
    const payload = toPayloadLines(lines, 'unitPrice');
    if (!form.unit || !form.customer || !payload) return notify.error('Choose a unit and customer, and complete every line');
    const ok = await notify.run(create({ ...form, taxRate: Number(form.taxRate), notes: form.notes || undefined, lines: payload }), (r) => `${r.data.number} confirmed`);
    if (ok) onClose();
  };

  return (
    <Modal open size="lg" onClose={onClose} title="New sales order" subtitle={reserveNow
      ? 'Stock is reserved as soon as you confirm, and leaves the warehouse at dispatch. If there is not enough sellable stock the order is not saved.'
      : 'Stock is checked and deducted at dispatch, not when the order is confirmed.'}
      footer={(
        <>
          <span className="mr-auto self-center text-sm text-slate-600">
            {moneyExact(subtotal)} + GST {moneyExact(tax)} = <span className="tabular font-semibold">{moneyExact(subtotal + tax)}</span>
          </span>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button loading={isLoading} onClick={submit}>Confirm order</Button>
        </>
      )}>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-4">
        <Field label="Selling unit" className="sm:col-span-2"><UnitSelect value={form.unit} onChange={(unit) => { setForm({ ...form, unit, warehouse: undefined }); setLines([{ product: '', quantity: '', unitPrice: '' }]); }} /></Field>
        <Field label="Customer">
          <Select value={form.customer} onChange={(e) => setForm({ ...form, customer: e.target.value })} placeholder="Select customer">
            {customers?.data.map((c) => <option key={c._id} value={c._id}>{c.name}</option>)}
          </Select>
        </Field>
        <Field label="GST %"><Input type="number" min="0" max="100" step="any" value={form.taxRate} onChange={(e) => setForm({ ...form, taxRate: e.target.value })} /></Field>
        <WarehouseSelect unit={form.unit} value={form.warehouse} onChange={(warehouse) => setForm({ ...form, warehouse })} label="Ship from" className="sm:col-span-2" />
      </div>
      <div className="mt-5">
        <LineItemsEditor unit={form.unit} lines={lines} onChange={setLines} types={['finished_good', 'component']} priceField="unitPrice" defaultPrice={(p) => p.sellingPrice || ''} showStock />
      </div>
      <Field label="Notes" className="mt-4"><Textarea value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} /></Field>
    </Modal>
  );
}

function InvoiceModal({ id, onClose }) {
  const { data, isLoading } = useInvoiceQuery(id);
  const inv = data?.data;
  return (
    <Modal open size="lg" onClose={onClose} title={inv ? `Invoice ${inv.number}` : 'Invoice'}
      footer={<Button variant="secondary" icon={Printer} onClick={() => window.print()}>Print</Button>}>
      {isLoading || !inv ? <Spinner /> : (
        <div className="text-sm">
          <div className="flex justify-between">
            <div>
              <p className="text-lg font-semibold text-slate-900">{inv.unit.name}</p>
              <p className="text-slate-500">{inv.unit.address}</p>
            </div>
            <div className="text-right">
              <p className="font-semibold">{inv.number}</p>
              <p className="text-slate-500">Issued {formatDate(inv.issueDate)}</p>
              <p className="text-slate-500">Due {formatDate(inv.dueDate)}</p>
              <div className="mt-1"><StatusBadge status={inv.status} /></div>
            </div>
          </div>
          <div className="mt-6">
            <p className="text-xs uppercase tracking-wide text-slate-500">Bill to</p>
            <p className="font-medium">{inv.customer.name}</p>
            <p className="text-slate-500">{inv.customer.billingAddress}</p>
            {inv.customer.taxId && <p className="text-slate-500">GSTIN {inv.customer.taxId}</p>}
          </div>
          <table className="mt-6 w-full">
            <thead className="border-b border-slate-200 text-xs text-slate-500"><tr><th className="pb-2 text-left">Item</th><th className="pb-2 text-right">Qty</th><th className="pb-2 text-right">Rate</th><th className="pb-2 text-right">Amount</th></tr></thead>
            <tbody className="divide-y divide-slate-100">
              {inv.lines.map((l) => (
                <tr key={l.product}>
                  <td className="py-2">{l.description}</td>
                  <td className="tabular py-2 text-right">{quantity(l.quantity)}</td>
                  <td className="tabular py-2 text-right">{moneyExact(l.unitPrice)}</td>
                  <td className="tabular py-2 text-right">{moneyExact(l.amount)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <dl className="ml-auto mt-4 w-64 space-y-1">
            <div className="flex justify-between"><dt className="text-slate-500">Subtotal</dt><dd className="tabular">{moneyExact(inv.subtotal)}</dd></div>
            <div className="flex justify-between"><dt className="text-slate-500">GST {inv.taxRate}%</dt><dd className="tabular">{moneyExact(inv.taxAmount)}</dd></div>
            <div className="flex justify-between border-t border-slate-200 pt-1 font-semibold"><dt>Total</dt><dd className="tabular">{moneyExact(inv.total)}</dd></div>
          </dl>
          <p className="mt-6 text-xs text-slate-400">Against sales order {inv.salesOrder.number}. Synthetic demo document.</p>
        </div>
      )}
    </Modal>
  );
}

function OrdersTab({ onViewInvoice }) {
  const { activeUnit, user, can } = useSession();
  const notify = useNotify();
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const { data, isFetching, error } = useSalesOrdersQuery({ unit: activeUnit, status: status === 'outstanding' ? '' : status, outstanding: status === 'outstanding', page, limit: 20 });
  const [action] = useSalesActionMutation();

  const run = (o, verb) => {
    if (verb === 'cancel' && !window.confirm(`Cancel ${o.number}?`)) return;
    const msg = { dispatch: `${o.number} dispatched · stock deducted`, invoice: (r) => `${r.data.number} issued`, cancel: `${o.number} cancelled` }[verb];
    notify.run(action({ id: o._id, action: verb }), msg);
  };

  const columns = [
    { key: 'number', header: 'Order', render: (o) => <span className="font-medium">{o.number}</span> },
    { key: 'unit', header: 'Unit', render: (o) => <Badge tone="indigo">{o.unit.code}</Badge> },
    { key: 'customer', header: 'Customer', render: (o) => o.customer.name },
    { key: 'items', wrap: true, header: 'Items', render: (o) => <span className="text-slate-600">{o.lines.map((l) => `${l.product.code} × ${quantity(l.quantity)}`).join(', ')}</span> },
    { key: 'date', header: 'Ordered', render: (o) => formatDate(o.orderDate) },
    { key: 'value', header: 'Value', align: 'right', render: (o) => money(o.subtotal) },
    {
      key: 'status', header: 'Status',
      render: (o) => (
        <span>
          <StatusBadge status={o.status} />
          {o.status === 'confirmed' && o.lines.some((l) => l.reservedQuantity > 0) && <span className="block text-[11px] text-violet-600">stock reserved</span>}
          {o.status === 'confirmed' && o.stockShort && <span className="block text-[11px] text-amber-700">not enough stock to reserve</span>}
        </span>
      ),
    },
    {
      key: 'actions', header: '', align: 'right',
      render: (o) => {
        const mine = canUseUnit(user, o.unit._id);
        return (
          <div className="flex justify-end gap-1">
            {mine && o.status === 'confirmed' && can('sales:write') && <Button size="sm" variant="secondary" icon={Truck} onClick={() => run(o, 'dispatch')}>Dispatch</Button>}
            {mine && o.status === 'dispatched' && can('invoices:write') && <Button size="sm" variant="secondary" icon={FileText} onClick={() => run(o, 'invoice')}>Invoice</Button>}
            {o.invoice && <Button size="sm" variant="ghost" icon={FileText} onClick={() => onViewInvoice(o.invoice._id)}>{o.invoice.number}</Button>}
            {mine && o.status === 'confirmed' && can('sales:write') && <Button size="sm" variant="ghost" icon={XCircle} onClick={() => run(o, 'cancel')}>Cancel</Button>}
          </div>
        );
      },
    },
  ];

  return (
    <>
      <Toolbar>
        <Select value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }} className="w-56" placeholder="All statuses">
          <option value="outstanding">Outstanding (to dispatch or invoice)</option>
          {['confirmed', 'dispatched', 'invoiced', 'cancelled'].map((s) => <option key={s} value={s}>{humanize(s)}</option>)}
        </Select>
      </Toolbar>
      <ErrorNote error={error} />
      <Card padded={false}>
        <DataTable columns={columns} rows={data?.data} loading={isFetching && !data} empty="No sales orders" />
        <Pagination pagination={data?.pagination} onPage={setPage} />
      </Card>
    </>
  );
}

function InvoicesTab({ onView }) {
  const { activeUnit, user, can } = useSession();
  const notify = useNotify();
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const { data, isFetching, error } = useInvoicesQuery({ unit: activeUnit, status, page, limit: 20 });
  const [pay] = usePayInvoiceMutation();

  const columns = [
    { key: 'number', header: 'Invoice', render: (i) => <span className="font-medium">{i.number}</span> },
    { key: 'unit', header: 'Unit', render: (i) => <Badge tone="indigo">{i.unit.code}</Badge> },
    { key: 'customer', header: 'Customer', render: (i) => i.customer.name },
    { key: 'so', header: 'Order', render: (i) => <span className="text-slate-500">{i.salesOrder?.number}</span> },
    { key: 'issued', header: 'Issued', render: (i) => formatDate(i.issueDate) },
    {
      key: 'due', header: 'Due',
      render: (i) => <span className={i.status === 'unpaid' && new Date(i.dueDate) < new Date() ? 'font-medium text-rose-600' : ''}>{formatDate(i.dueDate)}</span>,
    },
    { key: 'total', header: 'Total', align: 'right', render: (i) => moneyExact(i.total) },
    { key: 'status', header: 'Status', render: (i) => <StatusBadge status={i.status} /> },
    {
      key: 'actions', header: '', align: 'right',
      render: (i) => (
        <div className="flex justify-end gap-1">
          <Button size="sm" variant="ghost" icon={FileText} onClick={() => onView(i._id)}>View</Button>
          {i.status === 'unpaid' && can('invoices:write') && canUseUnit(user, i.unit._id) && (
            <Button size="sm" variant="secondary" icon={BadgeCheck} onClick={() => notify.run(pay(i._id), `${i.number} marked paid`)}>Mark paid</Button>
          )}
        </div>
      ),
    },
  ];

  return (
    <>
      <Toolbar>
        <Select value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }} className="w-44" placeholder="All invoices">
          <option value="unpaid">Unpaid</option>
          <option value="paid">Paid</option>
        </Select>
      </Toolbar>
      <ErrorNote error={error} />
      <Card padded={false}>
        <DataTable columns={columns} rows={data?.data} loading={isFetching && !data} empty="No invoices" />
        <Pagination pagination={data?.pagination} onPage={setPage} />
      </Card>
    </>
  );
}

export default function SalesPage() {
  const { activeUnit, units, can } = useSession();
  const [tab, setTab] = useState('orders');
  const [creating, setCreating] = useState(false);
  const [invoiceId, setInvoiceId] = useState(null);

  return (
    <>
      <PageHeader title="Sales & invoices" description="Confirm orders (stock is reserved if your stock rules say so), dispatch to deduct stock, then invoice. Outstanding orders stay visible until invoiced.">
        {can('sales:write') && <Button icon={Plus} onClick={() => setCreating(true)}>New sales order</Button>}
      </PageHeader>
      <div className="mb-4"><Tabs value={tab} onChange={setTab} tabs={[{ value: 'orders', label: 'Sales orders' }, { value: 'invoices', label: 'Invoices' }]} /></div>
      {tab === 'orders' ? <OrdersTab onViewInvoice={setInvoiceId} /> : <InvoicesTab onView={setInvoiceId} />}
      {creating && <NewOrderModal onClose={() => setCreating(false)} defaultUnit={activeUnit || units[0]?._id || ''} />}
      {invoiceId && <InvoiceModal id={invoiceId} onClose={() => setInvoiceId(null)} />}
    </>
  );
}
