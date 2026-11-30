// Editable item lines (item, quantity, price) shared by purchase orders,
// sales orders and transfers.

import { Plus, Trash2 } from 'lucide-react';
import { Button, Input, Select } from '../ui';
import { useProductsQuery } from '../../features/catalog/catalogApi';
import { useInventoryQuery } from '../../features/inventory/inventoryApi';
import { quantity as fmtQty } from '../../utils/format';

// Shared editor for document lines (PO, sales order, transfer, BOM).
// `priceField` adds a price column, prefilled from the item via `defaultPrice`.
export default function LineItemsEditor({ unit, lines, onChange, types, priceField, priceLabel = 'Unit price', defaultPrice, showStock = false, qtyLabel = 'Quantity' }) {
  const { data: products } = useProductsQuery({ unit, limit: 100, active: true }, { skip: !unit });
  const { data: stock } = useInventoryQuery({ unit, limit: 100 }, { skip: !unit || !showStock });

  const items = (products?.data || []).filter((p) => !types || types.includes(p.type));
  const available = Object.fromEntries((stock?.data || []).map((r) => [r.product._id, r.available]));
  const used = new Set(lines.map((l) => l.product));

  const update = (index, patch) => onChange(lines.map((l, i) => (i === index ? { ...l, ...patch } : l)));
  const remove = (index) => onChange(lines.filter((_, i) => i !== index));
  const add = () => onChange([...lines, { product: '', quantity: '', ...(priceField && { [priceField]: '' }) }]);

  const pickProduct = (index, productId) => {
    const product = items.find((p) => p._id === productId);
    const patch = { product: productId };
    if (priceField && product && defaultPrice) patch[priceField] = defaultPrice(product) ?? '';
    update(index, patch);
  };

  if (!unit) return <p className="rounded-lg border border-dashed border-slate-300 px-4 py-6 text-center text-sm text-slate-500">Choose a unit first to pick its items.</p>;

  return (
    <div className="space-y-2">
      <div className="grid grid-cols-12 gap-2 px-1 text-xs font-medium text-slate-500">
        <span className={priceField ? 'col-span-6' : 'col-span-8'}>Item</span>
        <span className="col-span-2">{qtyLabel}</span>
        {priceField && <span className="col-span-3">{priceLabel}</span>}
        <span className={priceField ? 'col-span-1' : 'col-span-2'} />
      </div>
      {lines.map((line, i) => {
        const product = items.find((p) => p._id === line.product);
        return (
          <div key={i} className="grid grid-cols-12 items-start gap-2">
            <div className={priceField ? 'col-span-6' : 'col-span-8'}>
              <Select value={line.product} onChange={(e) => pickProduct(i, e.target.value)} placeholder="Select item">
                {items.map((p) => (
                  <option key={p._id} value={p._id} disabled={used.has(p._id) && p._id !== line.product}>
                    {p.code} · {p.name}
                  </option>
                ))}
              </Select>
              {showStock && product && (
                <p className="mt-0.5 px-1 text-xs text-slate-500">
                  Available: {fmtQty(available[product._id] ?? 0)} {product.uom}
                </p>
              )}
            </div>
            <Input className="col-span-2" type="number" min="0" step="any" value={line.quantity} onChange={(e) => update(i, { quantity: e.target.value })} placeholder="0" />
            {priceField && (
              <Input className="col-span-3" type="number" min="0" step="any" value={line[priceField]} onChange={(e) => update(i, { [priceField]: e.target.value })} placeholder="0.00" />
            )}
            <button type="button" onClick={() => remove(i)} className={`${priceField ? 'col-span-1' : 'col-span-2'} mt-2 justify-self-center text-slate-400 hover:text-rose-600`} aria-label="Remove line">
              <Trash2 className="h-4 w-4" />
            </button>
          </div>
        );
      })}
      <Button variant="ghost" size="sm" icon={Plus} onClick={add}>Add line</Button>
    </div>
  );
}

// Converts editor state to API payload; returns null if a line is incomplete.
export function toPayloadLines(lines, priceField) {
  const out = [];
  for (const l of lines) {
    if (!l.product && !l.quantity) continue;
    if (!l.product || !(Number(l.quantity) > 0)) return null;
    const line = { product: l.product, quantity: Number(l.quantity) };
    if (priceField && l[priceField] !== '' && l[priceField] !== undefined) line[priceField] = Number(l[priceField]);
    out.push(line);
  }
  return out.length ? out : null;
}
