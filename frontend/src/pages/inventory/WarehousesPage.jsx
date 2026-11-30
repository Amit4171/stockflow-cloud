// Warehouses screen: the stores, godowns and shops inside each business unit,
// how much stock each one holds, and moving stock between them.
//
// Every unit has one default warehouse (MAIN). Anything that doesn't pick a
// warehouse - purchases, production, transfers, sales today - uses the default.

import { useMemo, useState } from 'react';
import { ArrowRightLeft, Plus, Star, Warehouse as WarehouseIcon } from 'lucide-react';
import { useCreateWarehouseMutation, useUpdateWarehouseMutation, useWarehousesQuery } from '../../features/warehouses/warehousesApi';
import { useInventoryQuery, useMoveStockMutation } from '../../features/inventory/inventoryApi';
import { useSession } from '../../hooks/useSession';
import { useNotify } from '../../hooks/useNotify';
import { canUseUnit } from '../../utils/permissions';
import { Badge, Button, ErrorNote, Field, Input, PageHeader, Select, Spinner } from '../../components/ui';
import Modal from '../../components/common/Modal';
import { money, quantity } from '../../utils/format';
import { WAREHOUSE_KINDS } from '../../constants';

const kindLabel = (k) => WAREHOUSE_KINDS.find((x) => x.value === k)?.label || k;

function WarehouseModal({ warehouse, units, defaultUnit, onClose }) {
  const notify = useNotify();
  const [create, { isLoading: creating }] = useCreateWarehouseMutation();
  const [update, { isLoading: updating }] = useUpdateWarehouseMutation();
  const [form, setForm] = useState({
    unit: warehouse?.unit?._id || defaultUnit || units[0]?._id || '',
    code: warehouse?.code || '',
    name: warehouse?.name || '',
    kind: warehouse?.kind || 'store',
    address: warehouse?.address || '',
  });
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });

  const submit = async () => {
    const ok = warehouse
      ? await notify.run(update({ id: warehouse._id, name: form.name, kind: form.kind, address: form.address || undefined }), 'Warehouse updated')
      : await notify.run(create({ ...form, address: form.address || undefined }), (r) => `Warehouse ${r.data.code} created`);
    if (ok) onClose();
  };

  return (
    <Modal open onClose={onClose} title={warehouse ? `Edit ${warehouse.unit?.code} / ${warehouse.code}` : 'New warehouse'}
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={creating || updating} onClick={submit}>Save</Button></>}>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <Field label="Business unit">
          <Select value={form.unit} disabled={Boolean(warehouse)} onChange={set('unit')}>
            {units.map((u) => <option key={u._id} value={u._id}>{u.code} · {u.name}</option>)}
          </Select>
        </Field>
        <Field label="Code" hint={warehouse ? 'Cannot be changed' : 'Short, e.g. GD2 or SHOP'}>
          <Input value={form.code} disabled={Boolean(warehouse)} onChange={(e) => setForm({ ...form, code: e.target.value.toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 12) })} />
        </Field>
        <Field label="Kind">
          <Select value={form.kind} onChange={set('kind')}>
            {WAREHOUSE_KINDS.map((k) => <option key={k.value} value={k.value}>{k.label}</option>)}
          </Select>
        </Field>
        <Field label="Name" className="sm:col-span-3"><Input value={form.name} onChange={set('name')} placeholder="e.g. Back godown, Peenya" /></Field>
        <Field label="Address" className="sm:col-span-3"><Input value={form.address} onChange={set('address')} /></Field>
      </div>
    </Modal>
  );
}

// Move stock of one item from one warehouse to another in the same unit.
export function MoveStockModal({ unit, warehouses, initial = {}, onClose }) {
  const notify = useNotify();
  const [move, { isLoading }] = useMoveStockMutation();
  const inUnit = warehouses.filter((w) => w.unit?._id === unit._id && w.active);
  const [form, setForm] = useState({
    product: initial.product?._id || '',
    fromWarehouse: initial.fromWarehouse || inUnit.find((w) => w.isDefault)?._id || '',
    toWarehouse: inUnit.find((w) => w._id !== (initial.fromWarehouse || inUnit.find((x) => x.isDefault)?._id))?._id || '',
    quantity: '',
    note: '',
  });
  // Items that actually have stock in the source warehouse.
  const { data: stock } = useInventoryQuery({ warehouse: form.fromWarehouse || undefined, limit: 100 }, { skip: !form.fromWarehouse });
  const options = (stock?.data || []).filter((r) => r.available > 0);
  const picked = options.find((r) => r.product._id === form.product);

  const submit = async () => {
    const qty = Number(form.quantity);
    if (!form.product || !(qty > 0)) return notify.error('Pick an item and enter a quantity');
    const ok = await notify.run(move({ unit: unit._id, ...form, quantity: qty, note: form.note || undefined }), 'Stock moved');
    if (ok) onClose();
  };

  return (
    <Modal open onClose={onClose} title={`Move stock inside ${unit.code}`}
      subtitle="Moves happen at once and at the current average cost. The unit's total stock and value stay the same."
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={isLoading} onClick={submit}>Move stock</Button></>}>
      {inUnit.length < 2 ? (
        <p className="text-sm text-slate-600">{unit.code} has only one active warehouse. Add another warehouse first.</p>
      ) : (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label="From">
            <Select value={form.fromWarehouse} onChange={(e) => setForm({ ...form, fromWarehouse: e.target.value, product: '' })}>
              {inUnit.map((w) => <option key={w._id} value={w._id}>{w.code} · {w.name}</option>)}
            </Select>
          </Field>
          <Field label="To">
            <Select value={form.toWarehouse} onChange={(e) => setForm({ ...form, toWarehouse: e.target.value })}>
              {inUnit.filter((w) => w._id !== form.fromWarehouse).map((w) => <option key={w._id} value={w._id}>{w.code} · {w.name}</option>)}
            </Select>
          </Field>
          <Field label="Item" className="sm:col-span-2" hint={options.length ? undefined : 'Nothing available to move in this warehouse'}>
            <Select value={form.product} onChange={(e) => setForm({ ...form, product: e.target.value })} placeholder="Choose an item">
              {options.map((r) => <option key={r.product._id} value={r.product._id}>{r.product.code} · {r.product.name} ({quantity(r.available)} {r.product.uom} free)</option>)}
            </Select>
          </Field>
          <Field label={`Quantity${picked ? ` (max ${quantity(picked.available)})` : ''}`}>
            <Input type="number" min="0" step="any" value={form.quantity} onChange={(e) => setForm({ ...form, quantity: e.target.value })} />
          </Field>
          <Field label="Note"><Input value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} placeholder="optional" /></Field>
        </div>
      )}
    </Modal>
  );
}

export default function WarehousesPage() {
  const { can, user, units, activeUnit } = useSession();
  const notify = useNotify();
  const [showInactive, setShowInactive] = useState(false);
  const { data, isLoading, error } = useWarehousesQuery({ unit: activeUnit || undefined, includeInactive: showInactive ? 'true' : undefined });
  const [update] = useUpdateWarehouseMutation();
  const [editing, setEditing] = useState(null);
  const [moving, setMoving] = useState(null);
  const manageable = units.filter((u) => canUseUnit(user, u._id));

  const byUnit = useMemo(() => {
    const groups = new Map();
    for (const w of data?.data || []) {
      const key = w.unit?._id;
      if (!groups.has(key)) groups.set(key, { unit: w.unit, list: [] });
      groups.get(key).list.push(w);
    }
    return [...groups.values()];
  }, [data]);

  const makeDefault = (w) => notify.run(update({ id: w._id, isDefault: true }), `${w.code} is now the default warehouse`);
  const toggle = (w) => notify.run(update({ id: w._id, active: !w.active }), w.active ? `${w.code} switched off` : `${w.code} switched on`);

  return (
    <>
      <PageHeader title="Warehouses" description="Stores, godowns and shops inside each business unit. New stock goes to the default warehouse unless you pick another.">
        <label className="flex items-center gap-2 text-sm text-slate-600">
          <input type="checkbox" checked={showInactive} onChange={(e) => setShowInactive(e.target.checked)} className="rounded border-slate-300" />
          Show switched-off
        </label>
        {can('warehouses:manage') && manageable.length > 0 && <Button icon={Plus} onClick={() => setEditing('new')}>New warehouse</Button>}
      </PageHeader>
      <ErrorNote error={error} />
      {isLoading ? <Spinner /> : byUnit.map(({ unit, list }) => (
        <section key={unit?._id} className="mb-8">
          <div className="mb-3 flex items-center gap-3">
            <Badge tone="indigo">{unit?.code}</Badge>
            <h2 className="font-semibold text-slate-800">{unit?.name}</h2>
            {can('inventory:move') && canUseUnit(user, unit?._id) && list.filter((w) => w.active).length > 1 && (
              <Button size="sm" variant="secondary" icon={ArrowRightLeft} className="ml-auto" onClick={() => setMoving(unit)}>Move stock</Button>
            )}
          </div>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
            {list.map((w) => (
              <div key={w._id} className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
                <div className="flex items-start justify-between">
                  <span className="rounded-lg bg-brand-50 p-2 text-brand-600"><WarehouseIcon className="h-5 w-5" /></span>
                  <div className="flex gap-1.5">
                    <Badge tone="indigo">{w.code}</Badge>
                    {w.isDefault && <Badge tone="green">Default</Badge>}
                    {!w.active && <Badge>Switched off</Badge>}
                  </div>
                </div>
                <p className="mt-4 font-semibold text-slate-900">{w.name}</p>
                <p className="text-xs text-slate-500">{kindLabel(w.kind)}{w.address ? ` · ${w.address}` : ''}</p>
                <dl className="mt-4 grid grid-cols-3 gap-2 text-sm">
                  <div><dt className="text-xs text-slate-400">Items</dt><dd className="tabular font-medium">{w.stock.items}</dd></div>
                  <div><dt className="text-xs text-slate-400">Quantity</dt><dd className="tabular font-medium">{quantity(w.stock.quantity)}</dd></div>
                  <div><dt className="text-xs text-slate-400">Value</dt><dd className="tabular font-medium">{money(w.stock.value)}</dd></div>
                </dl>
                {can('warehouses:manage') && canUseUnit(user, unit?._id) && (
                  <div className="mt-4 flex flex-wrap gap-1 border-t border-slate-100 pt-3">
                    <Button size="sm" variant="ghost" onClick={() => setEditing(w)}>Edit</Button>
                    {!w.isDefault && w.active && <Button size="sm" variant="ghost" icon={Star} onClick={() => makeDefault(w)}>Make default</Button>}
                    {!w.isDefault && <Button size="sm" variant="ghost" onClick={() => toggle(w)}>{w.active ? 'Switch off' : 'Switch on'}</Button>}
                  </div>
                )}
              </div>
            ))}
          </div>
        </section>
      ))}
      {editing && <WarehouseModal warehouse={editing === 'new' ? null : editing} units={manageable} defaultUnit={activeUnit} onClose={() => setEditing(null)} />}
      {moving && <MoveStockModal unit={moving} warehouses={data?.data || []} onClose={() => setMoving(null)} />}
    </>
  );
}
