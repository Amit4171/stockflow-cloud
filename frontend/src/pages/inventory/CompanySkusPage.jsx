// Company SKUs: one code for "the same thing" across all business units.
// Each unit keeps its own item (own code, cost, stock); the SKU ties them
// together and shows the company-wide total. Later stages map these SKUs to
// Tally items and marketplace listings.
//
// An item joins a SKU through its catalog key - edit it on the Items screen.

import { Fragment, useState } from 'react';
import { ChevronDown, ChevronRight, Plus, Search } from 'lucide-react';
import { useCreateSkuMutation, useSkusQuery, useUpdateSkuMutation } from '../../features/warehouses/warehousesApi';
import { useSession } from '../../hooks/useSession';
import { useDebounce } from '../../hooks/useDebounce';
import { useNotify } from '../../hooks/useNotify';
import { Badge, Button, Card, ErrorNote, Field, Input, PageHeader, Textarea, Toolbar } from '../../components/ui';
import { Pagination } from '../../components/common/DataTable';
import Modal from '../../components/common/Modal';
import BrandSelect, { BrandField } from '../../components/common/BrandSelect';
import { quantity } from '../../utils/format';

function SkuModal({ sku, onClose }) {
  const notify = useNotify();
  const [create, { isLoading: creating }] = useCreateSkuMutation();
  const [update, { isLoading: updating }] = useUpdateSkuMutation();
  const [form, setForm] = useState({
    code: sku?.code || '', name: sku?.name || '', uom: sku?.uom || 'pcs', category: sku?.category || '',
    barcode: sku?.barcode || '', description: sku?.description || '', brand: sku?.brand?._id || '',
  });
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });

  const submit = async () => {
    // Empty optional fields are left out rather than sent as "".
    const body = Object.fromEntries(Object.entries(form).filter(([, v]) => v !== ''));
    // Clearing the brand on an existing SKU takes it out of the brand catalogue.
    if (sku && !form.brand && sku.brand) body.brand = null;
    const ok = sku
      ? await notify.run(update({ id: sku._id, ...body, code: undefined }), 'SKU updated')
      : await notify.run(create(body), (r) => `SKU ${r.data.code} created`);
    if (ok) onClose();
  };

  return (
    <Modal open onClose={onClose} title={sku ? `Edit ${sku.code}` : 'New company SKU'}
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={creating || updating} onClick={submit}>Save</Button></>}>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <Field label="SKU code" hint={sku ? 'Cannot be changed' : 'Spaces become dashes, e.g. PREMIUM-FAUCET'}>
          <Input value={form.code} disabled={Boolean(sku)} onChange={set('code')} />
        </Field>
        <Field label="Name" className="sm:col-span-2"><Input value={form.name} onChange={set('name')} /></Field>
        <Field label="Unit of measure"><Input value={form.uom} onChange={set('uom')} /></Field>
        <Field label="Category"><Input value={form.category} onChange={set('category')} /></Field>
        <Field label="Barcode"><Input value={form.barcode} onChange={set('barcode')} /></Field>
        <BrandField value={form.brand} onChange={(brand) => setForm({ ...form, brand })} hint="Brand catalogue" />
        <Field label="Description" className="sm:col-span-3"><Textarea value={form.description} onChange={set('description')} /></Field>
      </div>
      <p className="mt-4 text-xs text-slate-500">To link an item in a unit to this SKU, set the item's catalog key to the SKU code on the Items screen.</p>
    </Modal>
  );
}

export default function CompanySkusPage() {
  const { can } = useSession();
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState({});
  const [editing, setEditing] = useState(null);
  const [brand, setBrand] = useState('');
  const debounced = useDebounce(search);
  const { data, isFetching, error } = useSkusQuery({ search: debounced, brand, page, limit: 25 });

  return (
    <>
      <PageHeader title="Company SKUs" description="One code per product across all business units. Stock shown is the total of the units you can see.">
        {can('skus:write') && <Button icon={Plus} onClick={() => setEditing('new')}>New SKU</Button>}
      </PageHeader>
      <Toolbar>
        <div className="relative w-72">
          <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
          <Input value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} placeholder="Search SKU, name or barcode" className="pl-9" />
        </div>
        <BrandSelect filter allowNone value={brand} onChange={(v) => { setBrand(v); setPage(1); }} className="w-48" />
      </Toolbar>
      <ErrorNote error={error} />
      <Card padded={false}>
        <div className="overflow-x-auto">
          <table className="min-w-full text-sm">
            <thead className="bg-slate-50 text-left text-xs font-medium uppercase tracking-wide text-slate-500">
              <tr>
                <th className="w-8 px-3 py-2" />
                <th className="px-3 py-2">SKU</th>
                <th className="px-3 py-2">Name</th>
                <th className="px-3 py-2 text-right">Items</th>
                <th className="px-3 py-2 text-right">On hand</th>
                <th className="px-3 py-2 text-right">Reserved</th>
                <th className="px-3 py-2 text-right">Available</th>
                <th className="px-3 py-2" />
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {isFetching && !data && <tr><td colSpan={8} className="px-3 py-6 text-center text-slate-400">Loading…</td></tr>}
              {data?.data.length === 0 && <tr><td colSpan={8} className="px-3 py-6 text-center text-slate-400">No SKUs match</td></tr>}
              {data?.data.map((s) => {
                const isOpen = open[s._id];
                const Chevron = isOpen ? ChevronDown : ChevronRight;
                return (
                  <Fragment key={s._id}>
                    <tr className="hover:bg-slate-50">
                      <td className="px-3 py-2">
                        <button type="button" onClick={() => setOpen({ ...open, [s._id]: !isOpen })} className="text-slate-400 hover:text-slate-700" aria-label="Show items">
                          <Chevron className="h-4 w-4" />
                        </button>
                      </td>
                      <td className="px-3 py-2 font-mono text-xs font-semibold text-slate-700">{s.code}{s.brand && <Badge tone="violet" className="ml-2">{s.brand.code}</Badge>}{!s.active && <Badge className="ml-2">Off</Badge>}</td>
                      <td className="px-3 py-2"><p className="font-medium text-slate-800">{s.name}</p><p className="text-xs text-slate-400">{[s.category, s.barcode].filter(Boolean).join(' · ')}</p></td>
                      <td className="tabular px-3 py-2 text-right">{s.totals.items}</td>
                      <td className="tabular px-3 py-2 text-right">{quantity(s.totals.quantity)} <span className="text-xs text-slate-400">{s.uom}</span></td>
                      <td className="tabular px-3 py-2 text-right text-violet-600">{s.totals.reserved ? quantity(s.totals.reserved) : <span className="text-slate-300">0</span>}</td>
                      <td className="tabular px-3 py-2 text-right font-semibold">{quantity(s.totals.available)}</td>
                      <td className="px-3 py-2 text-right">{can('skus:write') && <Button size="sm" variant="ghost" onClick={() => setEditing(s)}>Edit</Button>}</td>
                    </tr>
                    {isOpen && (
                      <tr className="bg-slate-50/60">
                        <td />
                        <td colSpan={7} className="px-3 py-3">
                          {s.items.length === 0 ? <p className="text-xs text-slate-500">No item in your units uses this SKU yet.</p> : (
                            <table className="w-full text-xs">
                              <tbody>
                                {s.items.map((i) => (
                                  <tr key={i.product._id}>
                                    <td className="py-1 pr-3"><Badge tone="indigo">{i.unit.code}</Badge></td>
                                    <td className="py-1 pr-3 font-mono">{i.product.code}</td>
                                    <td className="py-1 pr-3 text-slate-600">{i.product.name}</td>
                                    <td className="py-1 pr-3 text-slate-500">{i.warehouses.filter((x) => x.quantity).map((x) => `${x.code} ${quantity(x.quantity)}`).join(' · ')}</td>
                                    <td className="tabular py-1 text-right font-medium">{quantity(i.available)} free of {quantity(i.quantity)}</td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          )}
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
        <Pagination pagination={data?.pagination} onPage={setPage} />
      </Card>
      {editing && <SkuModal sku={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
    </>
  );
}
