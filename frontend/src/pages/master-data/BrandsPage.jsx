// Brands (Stage 9): a company that sells under several brands groups its
// business units (and company SKUs) by brand. Everyone sees the overview of
// the units they can work in; admins also set brands up.

import { useState } from 'react';
import { Pencil, Plus } from 'lucide-react';
import { useBrandOverviewQuery, useBrandsQuery, useCreateBrandMutation, useUpdateBrandMutation } from '../../features/brands/brandsApi';
import { useSession } from '../../hooks/useSession';
import { useNotify } from '../../hooks/useNotify';
import { Badge, Button, Card, ErrorNote, Field, Input, PageHeader, Spinner, Textarea } from '../../components/ui';
import Modal from '../../components/common/Modal';
import { money } from '../../utils/format';

function BrandModal({ brand, onClose }) {
  const notify = useNotify();
  const [create, { isLoading: creating }] = useCreateBrandMutation();
  const [update, { isLoading: updating }] = useUpdateBrandMutation();
  const [form, setForm] = useState({
    code: brand?.code || '', name: brand?.name || '', legalName: brand?.legalName || '', gstin: brand?.gstin || '', description: brand?.description || '',
  });
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });

  const submit = async () => {
    if (form.name.trim().length < 2) return notify.error('Brand name is required');
    const body = { name: form.name.trim(), legalName: form.legalName.trim(), gstin: form.gstin.trim().toUpperCase(), description: form.description.trim() };
    // Optional text is left out when empty, except GSTIN on edit: '' clears it.
    for (const k of ['legalName', 'description']) if (!body[k]) delete body[k];
    if (!brand && !body.gstin) delete body.gstin;
    const ok = brand
      ? await notify.run(update({ id: brand._id, ...body }), 'Brand updated')
      : await notify.run(create({ ...body, code: form.code.trim().toUpperCase() }), (r) => `Brand ${r.data.code} created`);
    if (ok) onClose();
  };

  const toggle = async () => {
    const off = brand.active;
    if (off && !window.confirm(`Switch ${brand.code} off? People given access through this brand lose it, and it can't be put on more units. Its units keep working.`)) return;
    if (await notify.run(update({ id: brand._id, active: !off }), off ? 'Brand switched off' : 'Brand switched on')) onClose();
  };

  return (
    <Modal open onClose={onClose} title={brand ? `Edit ${brand.code}` : 'New brand'}
      subtitle="Put units into a brand from Business units, and give people a whole brand from Users."
      footer={(
        <>
          {brand && <Button variant="secondary" className="mr-auto" onClick={toggle}>{brand.active ? 'Switch off' : 'Switch on'}</Button>}
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button loading={creating || updating} onClick={submit}>Save</Button>
        </>
      )}>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <Field label="Code" hint={brand ? 'Cannot be changed' : '2-12 letters or digits'}>
          <Input value={form.code} disabled={Boolean(brand)} onChange={(e) => setForm({ ...form, code: e.target.value.toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 12) })} aria-label="Brand code" />
        </Field>
        <Field label="Brand name" className="sm:col-span-2"><Input value={form.name} onChange={set('name')} aria-label="Brand name" /></Field>
        <Field label="Legal name" hint="Printed on challans" className="sm:col-span-2"><Input value={form.legalName} onChange={set('legalName')} /></Field>
        <Field label="GSTIN" hint="If it has its own"><Input value={form.gstin} onChange={(e) => setForm({ ...form, gstin: e.target.value.toUpperCase() })} maxLength={15} aria-label="GSTIN" /></Field>
        <Field label="Description" className="sm:col-span-3"><Textarea value={form.description} onChange={set('description')} /></Field>
      </div>
    </Modal>
  );
}

const Stat = ({ label, value, tone }) => (
  <div>
    <p className="text-xs text-slate-500">{label}</p>
    <p className={`tabular text-lg font-semibold ${tone || 'text-slate-900'}`}>{value}</p>
  </div>
);

function BrandCard({ row, onEdit }) {
  const { brand, totals, units } = row;
  return (
    <Card
      title={brand ? <span>{brand.name} <span className="ml-1 font-mono text-xs font-normal text-slate-500">{brand.code}</span></span> : <span className="text-slate-600">No brand</span>}
      action={(
        <div className="flex items-center gap-2">
          {brand?.gstin && <span className="text-xs text-slate-500">GSTIN {brand.gstin}</span>}
          {onEdit && <button type="button" title={`Edit ${brand.code}`} aria-label={`Edit ${brand.code}`} className="text-slate-400 hover:text-indigo-600" onClick={onEdit}><Pencil className="h-4 w-4" /></button>}
        </div>
      )}>
      <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
        <Stat label="Stock value" value={money(totals.stockValue)} />
        <Stat label="Sales, last 30 days" value={money(totals.sales30)} />
        <Stat label="Low stock items" value={totals.lowStock} tone={totals.lowStock ? 'text-amber-600' : undefined} />
        <Stat label="Open job work" value={totals.openJobWork} />
      </div>
      {units.length === 0 ? <p className="mt-4 text-sm text-slate-500">No units yet. Choose this brand on a business unit.</p> : (
        <table className="mt-4 w-full text-sm">
          <thead className="text-xs text-slate-500">
            <tr className="[&>th]:whitespace-nowrap [&>th]:pb-1 [&>th]:pl-3 [&>th]:text-right">
              <th className="!pl-0 !text-left">Unit</th><th>Stock</th><th>Sales 30d</th><th title="Open sales orders">Sales</th><th title="Open purchase orders">POs</th><th title="Open job work orders">Job work</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {units.map((u) => (
              <tr key={u._id}>
                <td className="py-1.5"><Badge tone="indigo">{u.code}</Badge> {u.name}{u.lowStock > 0 && <span className="ml-1 text-xs text-amber-600">({u.lowStock} low)</span>}</td>
                <td className="tabular whitespace-nowrap pl-3 text-right">{money(u.stockValue)}</td>
                <td className="tabular whitespace-nowrap pl-3 text-right">{money(u.sales30)}</td>
                <td className="tabular whitespace-nowrap pl-3 text-right">{u.openSalesOrders}</td>
                <td className="tabular whitespace-nowrap pl-3 text-right">{u.openPurchaseOrders}</td>
                <td className="tabular whitespace-nowrap pl-3 text-right">{u.openJobWork}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Card>
  );
}

export default function BrandsPage() {
  const { can } = useSession();
  const admin = can('brands:manage');
  const { data, isLoading, error } = useBrandOverviewQuery();
  const { data: all } = useBrandsQuery({ includeInactive: true }, { skip: !admin });
  const [editing, setEditing] = useState(null);
  const company = data?.data.company;
  const inactive = (all?.data || []).filter((b) => !b.active);
  const brandById = Object.fromEntries((all?.data || []).map((b) => [b._id, b]));

  return (
    <>
      <PageHeader title="Brands" description="Group business units by brand, see each brand's stock and sales side by side, and give people access to a whole brand.">
        {admin && <Button icon={Plus} onClick={() => setEditing('new')}>New brand</Button>}
      </PageHeader>
      <ErrorNote error={error} />
      {isLoading ? <Spinner /> : company && (
        <>
          <Card className="mb-4">
            <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
              <Stat label="Units you can see" value={company.units} />
              <Stat label="Company stock value" value={money(company.stockValue)} />
              <Stat label="Sales, last 30 days" value={money(company.sales30)} />
              <Stat label="Low stock items" value={company.lowStock} tone={company.lowStock ? 'text-amber-600' : undefined} />
            </div>
          </Card>
          {data.data.brands.length === 0 && <p className="text-sm text-slate-500">No brands yet.</p>}
          <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
            {data.data.brands.map((row) => (
              <BrandCard key={row.brand?._id || 'none'} row={row} onEdit={admin && row.brand && brandById[row.brand._id] ? () => setEditing(brandById[row.brand._id]) : undefined} />
            ))}
          </div>
          {admin && inactive.length > 0 && (
            <p className="mt-4 text-sm text-slate-500">
              Switched off:{' '}
              {inactive.map((b) => <button key={b._id} type="button" className="mr-2 underline hover:text-slate-800" onClick={() => setEditing(b)}>{b.code} · {b.name}</button>)}
            </p>
          )}
        </>
      )}
      {editing && <BrandModal brand={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
    </>
  );
}
