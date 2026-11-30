// Business units screen (admins): create, edit, deactivate.

import { useState } from 'react';
import { Building2, Factory, Plus, Store } from 'lucide-react';
import { useCreateUnitMutation, useUnitsQuery, useUpdateUnitMutation } from '../../features/catalog/catalogApi';
import { useSession } from '../../hooks/useSession';
import { useNotify } from '../../hooks/useNotify';
import { Badge, Button, ErrorNote, Field, Input, PageHeader, Select, Spinner, Textarea } from '../../components/ui';
import Modal from '../../components/common/Modal';
import { BrandField } from '../../components/common/BrandSelect';

const ICONS = { trading: Store, manufacturing: Factory, mixed: Building2 };

function UnitModal({ unit, onClose }) {
  const notify = useNotify();
  const [create, { isLoading: creating }] = useCreateUnitMutation();
  const [update, { isLoading: updating }] = useUpdateUnitMutation();
  const [form, setForm] = useState({ code: unit?.code || '', name: unit?.name || '', type: unit?.type || 'trading', description: unit?.description || '', address: unit?.address || '', brand: unit?.brand?._id || '' });
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });

  const submit = async () => {
    const { brand } = form;
    // The code can't change after creation, so an edit doesn't send it.
    const rest = Object.fromEntries(Object.entries(form).filter(([k]) => k !== 'code' && k !== 'brand'));
    // On edit, null takes the unit out of its brand; on create no brand is simply left out.
    const ok = unit
      ? await notify.run(update({ id: unit._id, ...rest, brand: brand || null }), 'Unit updated')
      : await notify.run(create({ ...form, brand: brand || undefined }), (r) => `Unit ${r.data.code} created`);
    if (ok) onClose();
  };

  return (
    <Modal open onClose={onClose} title={unit ? `Edit ${unit.code}` : 'New business unit'}
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={creating || updating} onClick={submit}>Save</Button></>}>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <Field label="Code" hint={unit ? 'Cannot be changed' : 'Prefix for item codes, e.g. U3'}>
          <Input value={form.code} disabled={Boolean(unit)} onChange={(e) => setForm({ ...form, code: e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6) })} />
        </Field>
        <Field label="Name" className="sm:col-span-2"><Input value={form.name} onChange={set('name')} /></Field>
        <Field label="Type">
          <Select value={form.type} onChange={set('type')}>
            <option value="trading">Trading</option>
            <option value="manufacturing">Manufacturing</option>
            <option value="mixed">Mixed</option>
          </Select>
        </Field>
        <Field label="Address" className="sm:col-span-2"><Input value={form.address} onChange={set('address')} /></Field>
        <BrandField value={form.brand} onChange={(brand) => setForm({ ...form, brand })} hint="People given this brand can work here" />
        <Field label="Description" className="sm:col-span-3"><Textarea value={form.description} onChange={set('description')} /></Field>
      </div>
    </Modal>
  );
}

export default function UnitsPage() {
  const { can } = useSession();
  const { data, isLoading, error } = useUnitsQuery({ includeInactive: can('units:manage') ? 'true' : '' });
  const [editing, setEditing] = useState(null);

  return (
    <>
      <PageHeader title="Business units" description="Each unit keeps its own item codes, stock, document numbering and users.">
        {can('units:manage') && <Button icon={Plus} onClick={() => setEditing('new')}>New unit</Button>}
      </PageHeader>
      <ErrorNote error={error} />
      {isLoading ? <Spinner /> : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
          {data?.data.map((u) => {
            const Icon = ICONS[u.type] || Building2;
            return (
              <button type="button" key={u._id} disabled={!can('units:manage')} onClick={() => setEditing(u)}
                className="rounded-xl border border-slate-200 bg-white p-5 text-left shadow-sm transition enabled:hover:border-brand-500 enabled:hover:shadow">
                <div className="flex items-start justify-between">
                  <span className="rounded-lg bg-brand-50 p-2 text-brand-600"><Icon className="h-5 w-5" /></span>
                  <div className="flex gap-1.5">{u.brand && <Badge tone="violet">{u.brand.code}</Badge>}<Badge tone="indigo">{u.code}</Badge>{!u.active && <Badge>Inactive</Badge>}</div>
                </div>
                <p className="mt-4 font-semibold text-slate-900">{u.name}</p>
                <p className="text-xs capitalize text-slate-500">{u.type} unit</p>
                {u.description && <p className="mt-2 text-sm text-slate-600">{u.description}</p>}
                {u.address && <p className="mt-2 text-xs text-slate-400">{u.address}</p>}
              </button>
            );
          })}
        </div>
      )}
      {editing && <UnitModal unit={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
    </>
  );
}
