// Suppliers and customers screen (same page, switched by the route).

import { useState } from 'react';
import { Plus, Search } from 'lucide-react';
import {
  useCreateCustomerMutation, useCreateSupplierMutation, useCustomersQuery, useSuppliersQuery, useUpdateCustomerMutation, useUpdateSupplierMutation,
} from '../../features/catalog/catalogApi';
import { useSession } from '../../hooks/useSession';
import { useDebounce } from '../../hooks/useDebounce';
import { useNotify } from '../../hooks/useNotify';
import { Badge, Button, Card, ErrorNote, Field, Input, PageHeader, Select, Textarea, Toolbar } from '../../components/ui';
import DataTable, { Pagination } from '../../components/common/DataTable';
import Modal from '../../components/common/Modal';
import { formatDate, formatWhatsApp } from '../../utils/format';

const OPT_IN_SOURCES = [
  { value: 'written', label: 'In writing (order form, email, letter)' },
  { value: 'verbal', label: 'Told us (phone or in person)' },
  { value: 'website', label: 'Ticked a box on our website' },
  { value: 'whatsapp', label: 'Messaged us on WhatsApp first' },
  { value: 'other', label: 'Other' },
];

// Only the WhatsApp fields that changed are sent. Consent belongs to a
// number: a new number needs the box ticked again.
function whatsappChanges(saved = {}, wa) {
  const out = {};
  const numberChanged = wa.number.trim() !== formatWhatsApp(saved.number);
  if (numberChanged) out.whatsappNumber = wa.number.trim() || null;
  if (wa.optIn !== Boolean(saved.optIn) || (numberChanged && wa.optIn)) out.whatsappOptIn = wa.optIn;
  if (wa.optIn && (out.whatsappOptIn || wa.source !== saved.optInSource)) out.whatsappOptInSource = wa.source;
  return out;
}

function WhatsAppConsent({ saved = {}, wa, onChange }) {
  const numberChanged = wa.number.trim() !== formatWhatsApp(saved.number);
  return (
    <div className="space-y-3 rounded-lg border border-slate-200 p-3 sm:col-span-2">
      <div className="text-sm font-medium text-slate-800">WhatsApp</div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="WhatsApp number" hint="With country code; a 10-digit Indian mobile is fine as it is.">
          <Input value={wa.number} placeholder="+91 98765 43210" aria-label="WhatsApp number"
            onChange={(e) => onChange({ ...wa, number: e.target.value, ...(e.target.value.trim() !== formatWhatsApp(saved.number) && { optIn: false }) })} />
        </Field>
        <Field label="How they agreed">
          <Select value={wa.source} disabled={!wa.optIn} onChange={(e) => onChange({ ...wa, source: e.target.value })} aria-label="How they agreed">
            {OPT_IN_SOURCES.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </Select>
        </Field>
      </div>
      <label className="flex items-start gap-2 text-sm text-slate-700">
        <input type="checkbox" className="mt-0.5" checked={wa.optIn} disabled={!wa.number.trim()} onChange={(e) => onChange({ ...wa, optIn: e.target.checked })} aria-label="WhatsApp opt-in" />
        <span>They agreed to receive order updates and reminders from us on WhatsApp. <span className="text-slate-500">WhatsApp requires this before a business messages anyone; who ticked it and when is recorded.</span></span>
      </label>
      <p className="text-xs text-slate-500">
        {numberChanged && saved.number ? 'A new number needs its own consent - tick the box again if they agreed for this number.'
          : saved.optIn ? `Opted in on ${formatDate(saved.optInAt)}.`
            : saved.optedOutAt ? `Opted out on ${formatDate(saved.optedOutAt)} - nothing is sent until they agree again.`
              : 'No opt-in recorded - no WhatsApp messages are sent to them.'}
      </p>
    </div>
  );
}

// Suppliers and customers share one screen; only a few fields differ.
const CONFIG = {
  supplier: {
    title: 'Suppliers',
    description: 'Shared across all units. Lead time drives expected dates on purchase orders.',
    useList: useSuppliersQuery, useCreate: useCreateSupplierMutation, useUpdate: useUpdateSupplierMutation,
    addressField: 'address',
  },
  customer: {
    title: 'Customers',
    description: 'Shared across all units. Each unit invoices customers under its own numbering.',
    useList: useCustomersQuery, useCreate: useCreateCustomerMutation, useUpdate: useUpdateCustomerMutation,
    addressField: 'billingAddress',
  },
};

function PartnerModal({ kind, partner, onClose }) {
  const cfg = CONFIG[kind];
  const notify = useNotify();
  const [create, { isLoading: creating }] = cfg.useCreate();
  const [update, { isLoading: updating }] = cfg.useUpdate();
  const [form, setForm] = useState({
    name: partner?.name || '', contactPerson: partner?.contactPerson || '', email: partner?.email || '', phone: partner?.phone || '',
    [cfg.addressField]: partner?.[cfg.addressField] || '', taxId: partner?.taxId || '',
    ...(kind === 'supplier' && { leadTimeDays: partner?.leadTimeDays ?? 7, paymentTerms: partner?.paymentTerms || '' }),
  });
  const [jobWorker, setJobWorker] = useState(Boolean(partner?.jobWorker));
  const saved = partner?.whatsapp || {};
  const [wa, setWa] = useState({ number: formatWhatsApp(saved.number), optIn: Boolean(saved.optIn), source: saved.optInSource || 'written' });
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });

  const submit = async () => {
    if (form.name.trim().length < 2) return notify.error('Name is required');
    const body = { ...Object.fromEntries(Object.entries(form).filter(([, v]) => v !== '')), ...whatsappChanges(partner ? saved : {}, wa) };
    if (body.leadTimeDays !== undefined) body.leadTimeDays = Number(body.leadTimeDays);
    if (kind === 'supplier' && jobWorker !== Boolean(partner?.jobWorker)) body.jobWorker = jobWorker;
    const ok = partner
      ? await notify.run(update({ id: partner._id, ...body }), 'Saved')
      : await notify.run(create(body), (r) => `${r.data.code} created`);
    if (ok) onClose();
  };

  return (
    <Modal open onClose={onClose} title={partner ? `${partner.code} · ${partner.name}` : `New ${kind}`}
      footer={(
        <>
          {partner && <Button variant="secondary" className="mr-auto" onClick={async () => (await notify.run(update({ id: partner._id, active: !partner.active }), partner.active ? 'Deactivated' : 'Reactivated')) && onClose()}>{partner.active ? 'Deactivate' : 'Reactivate'}</Button>}
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button loading={creating || updating} onClick={submit}>Save</Button>
        </>
      )}>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Field label="Name" className="sm:col-span-2"><Input value={form.name} onChange={set('name')} /></Field>
        <Field label="Contact person"><Input value={form.contactPerson} onChange={set('contactPerson')} /></Field>
        <Field label="Phone"><Input value={form.phone} onChange={set('phone')} /></Field>
        <Field label="Email"><Input type="email" value={form.email} onChange={set('email')} /></Field>
        <Field label="GSTIN"><Input value={form.taxId} onChange={set('taxId')} /></Field>
        {kind === 'supplier' && <Field label="Lead time (days)"><Input type="number" min="0" value={form.leadTimeDays} onChange={set('leadTimeDays')} /></Field>}
        {kind === 'supplier' && <Field label="Payment terms"><Input value={form.paymentTerms} onChange={set('paymentTerms')} placeholder="Net 30" /></Field>}
        <Field label="Address" className="sm:col-span-2"><Textarea value={form[cfg.addressField]} onChange={set(cfg.addressField)} /></Field>
        {kind === 'supplier' && (
          <label className="flex items-start gap-2 text-sm text-slate-700 sm:col-span-2">
            <input type="checkbox" className="mt-0.5" checked={jobWorker} onChange={(e) => setJobWorker(e.target.checked)} aria-label="Job worker" />
            <span>Job worker <span className="text-slate-500">- we send them our material to process (plating, coating, machining) and they send it back. Needed for job work orders; the address and GSTIN go on delivery challans.</span></span>
          </label>
        )}
        <WhatsAppConsent saved={saved} wa={wa} onChange={setWa} />
      </div>
    </Modal>
  );
}

export default function PartnersPage({ kind }) {
  const cfg = CONFIG[kind];
  const { can } = useSession();
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [editing, setEditing] = useState(null);
  const [onlyJobWorkers, setOnlyJobWorkers] = useState(false);
  const debounced = useDebounce(search);
  const { data, isFetching, error } = cfg.useList({ search: debounced, page, limit: 25, ...(onlyJobWorkers && { jobWorker: true }) });
  const editable = can('partners:write');

  const columns = [
    { key: 'code', header: 'Code', render: (p) => <span className="font-mono text-xs font-semibold">{p.code}</span> },
    { key: 'name', header: 'Name', render: (p) => <span className="font-medium text-slate-800">{p.name}{p.jobWorker && <Badge tone="violet" className="ml-2">Job worker</Badge>}</span> },
    { key: 'contact', wrap: true, header: 'Contact', render: (p) => <div className="text-slate-600">{p.contactPerson}<p className="text-xs text-slate-400">{p.email}</p></div> },
    { key: 'phone', header: 'Phone', render: (p) => <span className="whitespace-nowrap text-slate-600">{p.phone}</span> },
    { key: 'whatsapp', header: 'WhatsApp', render: (p) => p.whatsapp?.number && (
      <span className="whitespace-nowrap text-slate-600" title={p.whatsapp.optIn ? `Opted in ${formatDate(p.whatsapp.optInAt)}` : 'No opt-in: nothing is sent'}>
        {formatWhatsApp(p.whatsapp.number)} {p.whatsapp.optIn ? <Badge tone="green">Opted in</Badge> : <Badge>No opt-in</Badge>}
      </span>
    ) },
    { key: 'address', wrap: true, header: 'Location', render: (p) => <span className="text-slate-600">{p[cfg.addressField]}</span> },
    kind === 'supplier' && { key: 'lead', header: 'Lead time', align: 'right', render: (p) => `${p.leadTimeDays} d` },
    { key: 'status', header: '', render: (p) => !p.active && <Badge>Inactive</Badge> },
  ].filter(Boolean);

  return (
    <>
      <PageHeader title={cfg.title} description={cfg.description}>
        {editable && <Button icon={Plus} onClick={() => setEditing('new')}>New {kind}</Button>}
      </PageHeader>
      <Toolbar>
        <div className="relative w-72">
          <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
          <Input value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} placeholder="Search" className="pl-9" />
        </div>
        {kind === 'supplier' && (
          <label className="flex items-center gap-2 text-sm text-slate-600">
            <input type="checkbox" checked={onlyJobWorkers} onChange={(e) => { setOnlyJobWorkers(e.target.checked); setPage(1); }} className="rounded border-slate-300" /> Job workers only
          </label>
        )}
      </Toolbar>
      <ErrorNote error={error} />
      <Card padded={false}>
        <DataTable columns={columns} rows={data?.data} loading={isFetching && !data} onRowClick={editable ? setEditing : undefined} empty={`No ${kind}s yet`} />
        <Pagination pagination={data?.pagination} onPage={setPage} />
      </Card>
      {editing && <PartnerModal key={editing._id || 'new'} kind={kind} partner={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
    </>
  );
}
