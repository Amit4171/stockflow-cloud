// Users screen (admins): add people, set role and units, deactivate.

import { useState } from 'react';
import { Plus } from 'lucide-react';
import { useCreateUserMutation, useUnitsQuery, useUpdateUserMutation, useUsersQuery } from '../../features/catalog/catalogApi';
import { useNotify } from '../../hooks/useNotify';
import { useBrandsQuery } from '../../features/brands/brandsApi';
import { Badge, Button, Card, ErrorNote, Field, Input, PageHeader, Select } from '../../components/ui';
import DataTable, { Pagination } from '../../components/common/DataTable';
import Modal from '../../components/common/Modal';
import { formatDateTime } from '../../utils/format';
import { ROLES } from '../../constants';

const ROLE_HELP = {
  admin: 'Everything, in every unit',
  manager: 'All operations and master data in assigned units',
  operator: 'Day-to-day transactions in assigned units',
  viewer: 'Read-only access to assigned units',
};

function UserModal({ user, onClose }) {
  const notify = useNotify();
  const { data: units } = useUnitsQuery({ includeInactive: 'true' });
  const { data: brands } = useBrandsQuery();
  const [create, { isLoading: creating }] = useCreateUserMutation();
  const [update, { isLoading: updating }] = useUpdateUserMutation();
  const [form, setForm] = useState({
    name: user?.name || '', email: user?.email || '', password: '', role: user?.role || 'operator',
    units: user?.units?.map((u) => u._id) || [], brands: user?.brands?.map((b) => b._id) || [], active: user?.active ?? true,
  });

  const toggle = (key, id) => setForm({ ...form, [key]: form[key].includes(id) ? form[key].filter((x) => x !== id) : [...form[key], id] });
  const toggleUnit = (id) => toggle('units', id);

  const submit = async () => {
    const body = { name: form.name, role: form.role, units: form.units, brands: form.brands, active: form.active, ...(form.password && { password: form.password }) };
    const ok = user
      ? await notify.run(update({ id: user._id, ...body }), 'User updated')
      : await notify.run(create({ ...body, email: form.email }), 'User created');
    if (ok) onClose();
  };

  return (
    <Modal open onClose={onClose} title={user ? user.email : 'New user'}
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={creating || updating} onClick={submit}>Save</Button></>}>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Field label="Name"><Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
        {!user && <Field label="Email"><Input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></Field>}
        <Field label={user ? 'New password (optional)' : 'Password'} hint="At least 8 characters">
          <Input type="password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} />
        </Field>
        <Field label="Role" hint={ROLE_HELP[form.role]}>
          <Select value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })}>
            {ROLES.map((r) => <option key={r} value={r}>{r}</option>)}
          </Select>
        </Field>
        <div className="sm:col-span-2">
          <p className="mb-1.5 text-xs font-medium text-slate-600">Unit access {form.role === 'admin' && <span className="font-normal text-slate-400">(admins see all units anyway)</span>}</p>
          <div className="flex flex-wrap gap-2">
            {units?.data.map((u) => (
              <label key={u._id} className={`flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-1.5 text-sm ${form.units.includes(u._id) ? 'border-brand-500 bg-brand-50' : 'border-slate-200'}`}>
                <input type="checkbox" checked={form.units.includes(u._id)} onChange={() => toggleUnit(u._id)} className="rounded border-slate-300" />
                {u.code} · {u.name}
              </label>
            ))}
          </div>
        </div>
        {brands?.data.length > 0 && (
          <div className="sm:col-span-2">
            <p className="mb-1.5 text-xs font-medium text-slate-600">Brand access <span className="font-normal text-slate-400">(every unit of the brand, including units added later)</span></p>
            <div className="flex flex-wrap gap-2">
              {brands.data.map((b) => (
                <label key={b._id} className={`flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-1.5 text-sm ${form.brands.includes(b._id) ? 'border-brand-500 bg-brand-50' : 'border-slate-200'}`}>
                  <input type="checkbox" checked={form.brands.includes(b._id)} onChange={() => toggle('brands', b._id)} className="rounded border-slate-300" />
                  {b.code} · {b.name}
                </label>
              ))}
            </div>
          </div>
        )}
        {user && (
          <label className="flex items-center gap-2 text-sm text-slate-600">
            <input type="checkbox" checked={form.active} onChange={(e) => setForm({ ...form, active: e.target.checked })} className="rounded border-slate-300" /> Account active
          </label>
        )}
      </div>
    </Modal>
  );
}

export default function UsersPage() {
  const [page, setPage] = useState(1);
  const [editing, setEditing] = useState(null);
  const { data, isFetching, error } = useUsersQuery({ page, limit: 25 });

  const columns = [
    { key: 'name', header: 'Name', render: (u) => <div><p className="font-medium text-slate-800">{u.name}</p><p className="text-xs text-slate-500">{u.email}</p></div> },
    { key: 'role', header: 'Role', render: (u) => <Badge tone={u.role === 'admin' ? 'violet' : 'gray'}>{u.role}</Badge> },
    { key: 'units', header: 'Units', render: (u) => (u.role === 'admin' ? <span className="text-xs text-slate-500">All units</span> : <div className="flex gap-1">{(u.brands || []).map((b) => <Badge key={b._id} tone="violet">{b.code}</Badge>)}{u.units.map((x) => <Badge key={x._id} tone="indigo">{x.code}</Badge>)}</div>) },
    { key: 'last', header: 'Last sign-in', render: (u) => <span className="text-slate-500">{formatDateTime(u.lastLoginAt)}</span> },
    { key: 'status', header: '', render: (u) => !u.active && <Badge tone="red">Disabled</Badge> },
  ];

  return (
    <>
      <PageHeader title="Users" description="Roles decide what someone can do; unit and brand access decide where. Changes apply on the user's next request.">
        <Button icon={Plus} onClick={() => setEditing('new')}>New user</Button>
      </PageHeader>
      <ErrorNote error={error} />
      <Card padded={false}>
        <DataTable columns={columns} rows={data?.data} loading={isFetching && !data} onRowClick={setEditing} />
        <Pagination pagination={data?.pagination} onPage={setPage} />
      </Card>
      {editing && <UserModal user={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
    </>
  );
}
