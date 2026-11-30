// Items screen: list, search, create and edit items per unit.

import { useEffect, useState } from 'react';
import { Plus, Search, Link2 } from 'lucide-react';
import {
  useCreateProductMutation, useEquivalentsQuery, useProductQuery, useProductsQuery, useSuppliersQuery, useUpdateProductMutation,
} from '../../features/catalog/catalogApi';
import { useSession } from '../../hooks/useSession';
import { useDebounce } from '../../hooks/useDebounce';
import { useNotify } from '../../hooks/useNotify';
import { Badge, Button, Card, ErrorNote, Field, Input, PageHeader, Select, Spinner, Textarea, Toolbar } from '../../components/ui';
import DataTable, { Pagination } from '../../components/common/DataTable';
import Modal from '../../components/common/Modal';
import UnitSelect from '../../components/common/UnitSelect';
import { TypeBadge } from '../../components/common/StatusBadge';
import { MovementsTable } from './InventoryPage';
import { money, quantity } from '../../utils/format';
import { PRODUCT_TYPES } from '../../constants';

const EMPTY = {
  unit: '', type: 'finished_good', name: '', category: '', codePrefix: '', catalogKey: '', uom: 'pcs',
  costPrice: '', sellingPrice: '', reorderLevel: '', reorderQuantity: '', preferredSupplier: '', description: '',
};

const numberOrUndefined = (v) => (v === '' || v === null || v === undefined ? undefined : Number(v));

function ProductForm({ form, setForm, editing }) {
  // Preferred supplier only makes sense with the Purchasing module.
  const { has } = useSession();
  const { data: suppliers } = useSuppliersQuery({ limit: 100, active: true }, { skip: !has('purchasing') });
  const set = (key) => (e) => setForm({ ...form, [key]: e.target.value });
  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
      {!editing && (
        <>
          <Field label="Business unit"><UnitSelect value={form.unit} onChange={(unit) => setForm({ ...form, unit })} /></Field>
          <Field label="Type">
            <Select value={form.type} onChange={set('type')}>
              {PRODUCT_TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
            </Select>
          </Field>
        </>
      )}
      <Field label="Name" className="sm:col-span-2"><Input value={form.name} onChange={set('name')} placeholder="e.g. Premium Faucet" /></Field>
      <Field label="Category"><Input value={form.category} onChange={set('category')} placeholder="e.g. Faucets" /></Field>
      <Field label="Unit of measure"><Input value={form.uom} onChange={set('uom')} placeholder="pcs, kg, m" /></Field>
      {!editing && (
        <Field label="Code prefix" hint="1-3 letters. Defaults to the category's first letter.">
          <Input value={form.codePrefix} onChange={(e) => setForm({ ...form, codePrefix: e.target.value.toUpperCase().replace(/[^A-Z]/g, '').slice(0, 3) })} placeholder="F" />
        </Field>
      )}
      <Field label="Catalog key / company SKU" hint="Links the same product across units and to its company SKU. Defaults to the name.">
        <Input value={form.catalogKey} onChange={set('catalogKey')} placeholder="PREMIUM-FAUCET" />
      </Field>
      <Field label="Standard cost"><Input type="number" min="0" step="any" value={form.costPrice} onChange={set('costPrice')} /></Field>
      <Field label="Selling price"><Input type="number" min="0" step="any" value={form.sellingPrice} onChange={set('sellingPrice')} /></Field>
      <Field label="Reorder level"><Input type="number" min="0" step="any" value={form.reorderLevel} onChange={set('reorderLevel')} /></Field>
      <Field label="Reorder quantity"><Input type="number" min="0" step="any" value={form.reorderQuantity} onChange={set('reorderQuantity')} /></Field>
      <Field label="Preferred supplier" className="sm:col-span-2">
        <Select value={form.preferredSupplier} onChange={set('preferredSupplier')} placeholder="None">
          {suppliers?.data.map((s) => <option key={s._id} value={s._id}>{s.code} · {s.name}</option>)}
        </Select>
      </Field>
      <Field label="Description" className="sm:col-span-2"><Textarea value={form.description} onChange={set('description')} /></Field>
    </div>
  );
}

function toPayload(form) {
  return {
    name: form.name.trim(),
    category: form.category || undefined,
    uom: form.uom || undefined,
    catalogKey: form.catalogKey || undefined,
    costPrice: numberOrUndefined(form.costPrice),
    sellingPrice: numberOrUndefined(form.sellingPrice),
    reorderLevel: numberOrUndefined(form.reorderLevel),
    reorderQuantity: numberOrUndefined(form.reorderQuantity),
    preferredSupplier: form.preferredSupplier || undefined,
    description: form.description || undefined,
  };
}

function CreateProductModal({ onClose, defaultUnit }) {
  const notify = useNotify();
  const [create, { isLoading }] = useCreateProductMutation();
  const [form, setForm] = useState({ ...EMPTY, unit: defaultUnit });

  const submit = async () => {
    if (!form.unit || form.name.trim().length < 2) return notify.error('Pick a unit and enter a name');
    const created = await notify.run(
      create({ unit: form.unit, type: form.type, codePrefix: form.codePrefix || undefined, ...toPayload(form) }),
      (res) => `Created ${res.data.code}`,
    );
    if (created) onClose();
  };

  return (
    <Modal open onClose={onClose} size="lg" title="New item" subtitle="The item code is generated per unit, e.g. U1-F001 and U2-F001 for the same product."
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={isLoading} onClick={submit}>Create item</Button></>}>
      <ProductForm form={form} setForm={setForm} />
    </Modal>
  );
}

function ProductDetailModal({ id, onClose }) {
  const notify = useNotify();
  const { can } = useSession();
  const { data, isLoading } = useProductQuery(id);
  const { data: equivalents } = useEquivalentsQuery(id);
  const [update, { isLoading: saving }] = useUpdateProductMutation();
  const [form, setForm] = useState(null);
  const product = data?.data;

  useEffect(() => {
    if (product) {
      setForm({
        ...EMPTY,
        ...Object.fromEntries(Object.keys(EMPTY).map((k) => [k, product[k] ?? EMPTY[k]])),
        preferredSupplier: product.preferredSupplier?._id || '',
      });
    }
  }, [product]);

  const save = async () => {
    const ok = await notify.run(update({ id, ...toPayload(form) }), 'Item updated');
    if (ok) onClose();
  };
  const toggleActive = async () => {
    const ok = await notify.run(update({ id, active: !product.active }), product.active ? 'Item deactivated' : 'Item reactivated');
    if (ok) onClose();
  };

  return (
    <Modal open size="xl" onClose={onClose}
      title={product ? `${product.code} · ${product.name}` : 'Item'}
      subtitle={product && `${product.unit.code} · ${product.unit.name}`}
      footer={can('products:write') && product && (
        <>
          <Button variant="secondary" onClick={toggleActive}>{product.active ? 'Deactivate' : 'Reactivate'}</Button>
          <Button loading={saving} onClick={save}>Save changes</Button>
        </>
      )}>
      {isLoading || !form ? <Spinner /> : (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-5">
          <div className="lg:col-span-3">
            {can('products:write') ? <ProductForm form={form} setForm={setForm} editing /> : (
              <dl className="grid grid-cols-2 gap-3 text-sm">
                {[['Type', <TypeBadge key="t" type={product.type} />], ['Category', product.category], ['UoM', product.uom], ['Selling price', money(product.sellingPrice)], ['Reorder level', product.reorderLevel], ['Company SKU', product.catalogKey]].map(([k, v]) => (
                  <div key={k}><dt className="text-xs text-slate-500">{k}</dt><dd className="font-medium">{v || '-'}</dd></div>
                ))}
              </dl>
            )}
          </div>
          <div className="space-y-4 lg:col-span-2">
            <div className="rounded-lg border border-slate-200 p-4">
              <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Stock in {product.unit.code}</p>
              <div className="mt-3 grid grid-cols-3 gap-2 text-center">
                <div><p className="tabular text-lg font-semibold">{quantity(product.stock?.quantity)}</p><p className="text-xs text-slate-500">On hand</p></div>
                <div><p className="tabular text-lg font-semibold text-violet-600">{quantity(product.stock?.reserved)}</p><p className="text-xs text-slate-500">Reserved</p></div>
                <div><p className="tabular text-lg font-semibold">{quantity(product.stock?.available)}</p><p className="text-xs text-slate-500">Available</p></div>
              </div>
              {product.stock?.warehouses?.length > 1 && (
                <ul className="mt-3 space-y-1 border-t border-slate-100 pt-2 text-xs text-slate-600">
                  {product.stock.warehouses.map((w) => (
                    <li key={w.warehouse} className="flex justify-between"><span>{w.code} · {w.name}</span><span className="tabular">{quantity(w.quantity)}{w.reserved ? ` (${quantity(w.reserved)} reserved)` : ''}</span></li>
                  ))}
                </ul>
              )}
            </div>
            <div className="rounded-lg border border-slate-200 p-4">
              <p className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-slate-500"><Link2 className="h-3.5 w-3.5" /> Same item in other units</p>
              {equivalents?.data?.length ? (
                <ul className="mt-2 space-y-1.5 text-sm">
                  {equivalents.data.map((e) => (
                    <li key={e._id} className="flex items-center justify-between">
                      <span className="font-mono text-xs font-semibold">{e.code}</span>
                      <span className="text-slate-500">{e.unit.name}</span>
                    </li>
                  ))}
                </ul>
              ) : <p className="mt-2 text-sm text-slate-500">Not linked to any item you can see in another unit.</p>}
            </div>
          </div>
          <div className="lg:col-span-5">
            <p className="mb-2 text-sm font-semibold text-slate-700">Recent movements</p>
            <MovementsTable unit={product.unit._id} product={product._id} compact />
          </div>
        </div>
      )}
    </Modal>
  );
}

export default function ProductsPage() {
  const { activeUnit, units, can } = useSession();
  const [search, setSearch] = useState('');
  const [type, setType] = useState('');
  const [page, setPage] = useState(1);
  const [creating, setCreating] = useState(false);
  const [selected, setSelected] = useState(null);
  const debounced = useDebounce(search);
  const { data, isFetching, error } = useProductsQuery({ unit: activeUnit, search: debounced, type, page, limit: 25 });

  const columns = [
    { key: 'code', header: 'Code', render: (p) => <span className="font-mono text-xs font-semibold text-slate-700">{p.code}</span> },
    { key: 'name', header: 'Name', render: (p) => <div><p className="font-medium text-slate-800">{p.name}</p><p className="text-xs text-slate-400">{p.catalogKey}</p></div> },
    { key: 'unit', header: 'Unit', render: (p) => <Badge tone="indigo">{p.unit?.code}</Badge> },
    { key: 'type', header: 'Type', render: (p) => <TypeBadge type={p.type} /> },
    { key: 'category', header: 'Category', render: (p) => <span className="text-slate-600">{p.category || '-'}</span> },
    { key: 'uom', header: 'UoM' },
    { key: 'cost', header: 'Std cost', align: 'right', render: (p) => money(p.costPrice) },
    { key: 'price', header: 'Price', align: 'right', render: (p) => (p.sellingPrice ? money(p.sellingPrice) : '-') },
    { key: 'reorder', header: 'Reorder at', align: 'right', render: (p) => quantity(p.reorderLevel) },
    { key: 'status', header: '', render: (p) => !p.active && <Badge tone="gray">Inactive</Badge> },
  ];

  return (
    <>
      <PageHeader title="Items" description="Item master per business unit. The same product has its own code and stock in every unit.">
        {can('products:write') && <Button icon={Plus} onClick={() => setCreating(true)}>New item</Button>}
      </PageHeader>
      <Toolbar>
        <div className="relative w-72">
          <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
          <Input value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} placeholder="Search code, name or catalog key" className="pl-9" />
        </div>
        <Select value={type} onChange={(e) => { setType(e.target.value); setPage(1); }} className="w-44" placeholder="All types">
          {PRODUCT_TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
        </Select>
      </Toolbar>
      <ErrorNote error={error} />
      <Card padded={false}>
        <DataTable columns={columns} rows={data?.data} loading={isFetching && !data} onRowClick={(p) => setSelected(p._id)} empty="No items found" />
        <Pagination pagination={data?.pagination} onPage={setPage} />
      </Card>
      {creating && <CreateProductModal onClose={() => setCreating(false)} defaultUnit={activeUnit || units[0]?._id || ''} />}
      {selected && <ProductDetailModal id={selected} onClose={() => setSelected(null)} />}
    </>
  );
}
