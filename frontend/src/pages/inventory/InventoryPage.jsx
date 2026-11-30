// Stock screen: balances, low-stock filter, movement history and adjustments.
// Rows are per item per unit (the sum of its warehouses) unless a warehouse is
// picked or "split by warehouse" is ticked.

import { useState } from 'react';
import { useSearchParams } from 'react-router';
import { Search, SlidersHorizontal, History, ArrowRightLeft, ShieldAlert } from 'lucide-react';
import { useAdjustStockMutation, useHoldStockMutation, useInventoryQuery, useMovementsQuery, useReleaseStockMutation, useSetSafetyMutation } from '../../features/inventory/inventoryApi';
import { useSession } from '../../hooks/useSession';
import { useDebounce } from '../../hooks/useDebounce';
import { useNotify } from '../../hooks/useNotify';
import { canUseUnit } from '../../utils/permissions';
import { Badge, Button, Card, ErrorNote, Field, Input, PageHeader, Select, Tabs, Toolbar } from '../../components/ui';
import DataTable, { Pagination } from '../../components/common/DataTable';
import Modal from '../../components/common/Modal';
import { MovementBadge, TypeBadge } from '../../components/common/StatusBadge';
import { formatDateTime, humanize, money, moneyExact, quantity } from '../../utils/format';
import { MOVEMENT_TYPES, PRODUCT_TYPES } from '../../constants';
import { useWarehousesQuery } from '../../features/warehouses/warehousesApi';
import { MoveStockModal } from './WarehousesPage';

const whLabel = (w) => `${w.unit?.code} / ${w.code}`;

function AdjustModal({ row, warehouses, onClose }) {
  const notify = useNotify();
  const [adjust, { isLoading }] = useAdjustStockMutation();
  const inUnit = warehouses.filter((w) => w.unit?._id === row.unit._id && w.active);
  const [form, setForm] = useState({
    direction: 'in', quantity: '', unitCost: '', reason: '', opening: false, fromBlocked: false,
    warehouse: row.warehouse?._id || inUnit.find((w) => w.isDefault)?._id || '',
  });

  const submit = async () => {
    const qty = Number(form.quantity);
    if (!(qty > 0) || form.reason.trim().length < 3) return notify.error('Enter a quantity and a short reason');
    const ok = await notify.run(adjust({
      unit: row.unit._id,
      warehouse: form.warehouse || undefined,
      product: row.product._id,
      quantity: form.direction === 'in' ? qty : -qty,
      unitCost: form.direction === 'in' && form.unitCost !== '' ? Number(form.unitCost) : undefined,
      reason: form.reason,
      opening: form.direction === 'in' && form.opening,
      fromBlocked: form.direction === 'out' && form.fromBlocked ? true : undefined,
    }), `Stock for ${row.product.code} updated`);
    if (ok) onClose();
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={`Adjust ${row.product.code}`}
      subtitle={`${row.product.name} · ${row.unit.code} · on hand ${quantity(row.quantity)} ${row.product.uom}, available ${quantity(row.available)}`}
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={isLoading} onClick={submit}>Save adjustment</Button></>}
    >
      <div className="grid grid-cols-2 gap-4">
        {inUnit.length > 1 && (
          <Field label="Warehouse" className="col-span-2">
            <Select value={form.warehouse} onChange={(e) => setForm({ ...form, warehouse: e.target.value })}>
              {inUnit.map((w) => <option key={w._id} value={w._id}>{w.code} · {w.name}{w.isDefault ? ' (default)' : ''}</option>)}
            </Select>
          </Field>
        )}
        <Field label="Direction">
          <Select value={form.direction} onChange={(e) => setForm({ ...form, direction: e.target.value })}>
            <option value="in">Add stock</option>
            <option value="out">Remove stock</option>
          </Select>
        </Field>
        <Field label={`Quantity (${row.product.uom})`}>
          <Input type="number" min="0" step="any" value={form.quantity} onChange={(e) => setForm({ ...form, quantity: e.target.value })} />
        </Field>
        {form.direction === 'in' && (
          <Field label="Unit cost" hint={`Current average ${moneyExact(row.avgCost)}`}>
            <Input type="number" min="0" step="any" value={form.unitCost} onChange={(e) => setForm({ ...form, unitCost: e.target.value })} />
          </Field>
        )}
        {form.direction === 'in' && (
          <label className="mt-6 flex items-center gap-2 text-sm text-slate-600">
            <input type="checkbox" checked={form.opening} onChange={(e) => setForm({ ...form, opening: e.target.checked })} className="rounded border-slate-300" />
            This is an opening balance
          </label>
        )}
        {form.direction === 'out' && row.blocked > 0 && (
          <label className="mt-6 flex items-center gap-2 text-sm text-slate-600">
            <input type="checkbox" checked={form.fromBlocked} onChange={(e) => setForm({ ...form, fromBlocked: e.target.checked })} className="rounded border-slate-300" />
            Write off stock on hold ({quantity(row.blocked)})
          </label>
        )}
        <Field label="Reason" className="col-span-2">
          <Input value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} placeholder="e.g. Cycle count correction, damaged in storage" />
        </Field>
      </div>
      <p className="mt-4 text-xs text-slate-500">Adjustments are recorded in the movement ledger and the audit log with your name.</p>
    </Modal>
  );
}

// Put stock on hold (damaged, QC, disputed), release it, or set safety stock.
// Works on one warehouse: in the per-unit view it uses the default one
// unless another is picked.
function HoldModal({ row, warehouses, onClose }) {
  const notify = useNotify();
  const [hold, { isLoading: holding }] = useHoldStockMutation();
  const [release, { isLoading: releasing }] = useReleaseStockMutation();
  const [setSafety, { isLoading: saving }] = useSetSafetyMutation();
  const inUnit = warehouses.filter((w) => w.unit?._id === row.unit._id);
  const startWarehouse = row.warehouse?._id || inUnit.find((w) => w.isDefault)?._id || '';
  const [form, setForm] = useState({ action: 'hold', warehouse: startWarehouse, quantity: '', reason: '', safetyStock: row.warehouse ? row.safetyStock : '' });
  const here = row.warehouses?.find((x) => x.warehouse === form.warehouse) || (row.warehouse ? row : null);

  const submit = async () => {
    const base = { unit: row.unit._id, warehouse: form.warehouse || undefined, product: row.product._id };
    let ok;
    if (form.action === 'safety') {
      if (form.safetyStock === '' || Number(form.safetyStock) < 0) return notify.error('Enter a safety stock of zero or more');
      ok = await notify.run(setSafety({ ...base, safetyStock: Number(form.safetyStock) }), `Safety stock for ${row.product.code} saved`);
    } else {
      const qty = Number(form.quantity);
      if (!(qty > 0) || form.reason.trim().length < 3) return notify.error('Enter a quantity and a short reason');
      const run = form.action === 'hold' ? hold : release;
      ok = await notify.run(run({ ...base, quantity: qty, reason: form.reason }), form.action === 'hold' ? `${qty} ${row.product.uom} put on hold` : `${qty} ${row.product.uom} released`);
    }
    if (ok) onClose();
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={`Hold / safety stock · ${row.product.code}`}
      subtitle={`${row.product.name} · on hand ${quantity(row.quantity)}, on hold ${quantity(row.blocked || 0)}, safety ${quantity(row.safetyStock || 0)}`}
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={holding || releasing || saving} onClick={submit}>Save</Button></>}
    >
      <div className="grid grid-cols-2 gap-4">
        <Field label="What do you want to do?" className="col-span-2">
          <Select value={form.action} onChange={(e) => setForm({ ...form, action: e.target.value })}>
            <option value="hold">Put stock on hold (damaged, QC, disputed)</option>
            <option value="release">Release stock from hold</option>
            <option value="safety">Set safety stock (kept back from sales channels)</option>
          </Select>
        </Field>
        {inUnit.length > 1 && (
          <Field label="Warehouse" className="col-span-2">
            <Select value={form.warehouse} onChange={(e) => setForm({ ...form, warehouse: e.target.value })}>
              {inUnit.map((w) => <option key={w._id} value={w._id}>{w.code} · {w.name}{w.isDefault ? ' (default)' : ''}</option>)}
            </Select>
          </Field>
        )}
        {form.action === 'safety' ? (
          <Field label={`Safety stock (${row.product.uom})`} hint={here ? `Now ${quantity(here.safetyStock || 0)} in this warehouse` : undefined} className="col-span-2">
            <Input type="number" min="0" step="any" value={form.safetyStock} onChange={(e) => setForm({ ...form, safetyStock: e.target.value })} />
          </Field>
        ) : (
          <>
            <Field label={`Quantity (${row.product.uom})`}>
              <Input type="number" min="0" step="any" value={form.quantity} onChange={(e) => setForm({ ...form, quantity: e.target.value })} />
            </Field>
            <Field label="Reason">
              <Input value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} placeholder={form.action === 'hold' ? 'e.g. Water damage, QC pending' : 'e.g. QC passed'} />
            </Field>
          </>
        )}
      </div>
      <p className="mt-4 text-xs text-slate-500">
        Stock on hold stays on hand but can't be sold, reserved or issued. Safety stock can still be used by production; it is only hidden from sales orders and sales channels.
      </p>
    </Modal>
  );
}

function MovementsTable({ unit, product, compact, warehouses = [] }) {
  const [page, setPage] = useState(1);
  const [type, setType] = useState('');
  const [warehouse, setWarehouse] = useState('');
  const { data, isFetching, error } = useMovementsQuery({ unit, product, type, warehouse, page, limit: compact ? 10 : 25 });

  const columns = [
    { key: 'date', header: 'When', render: (m) => <span className="whitespace-nowrap text-slate-600">{formatDateTime(m.occurredAt)}</span> },
    !product && { key: 'item', header: 'Item', render: (m) => <span><span className="font-medium">{m.product?.code}</span> <span className="text-slate-500">{m.product?.name}</span></span> },
    { key: 'type', header: 'Movement', render: (m) => <MovementBadge type={m.type} /> },
    { key: 'wh', header: 'Warehouse', render: (m) => <span className="text-xs text-slate-500">{m.warehouse?.code || '-'}</span> },
    { key: 'ref', wrap: true, header: 'Reference', render: (m) => <span className="text-slate-600">{m.reference?.number}{m.note && <span className="block text-xs text-slate-400">{m.note}</span>}</span> },
    { key: 'qty', header: 'Qty', align: 'right', render: (m) => <span className={m.quantity < 0 ? 'text-rose-600' : 'text-emerald-600'}>{m.quantity > 0 ? '+' : ''}{quantity(m.quantity)}</span> },
    { key: 'bal', header: 'Balance', align: 'right', render: (m) => quantity(m.balanceAfter) },
    !compact && { key: 'cost', header: 'Unit cost', align: 'right', render: (m) => moneyExact(m.unitCost) },
    !compact && { key: 'user', header: 'By', render: (m) => <span className="text-slate-500">{m.user?.name || 'System'}</span> },
  ].filter(Boolean);

  return (
    <>
      {!compact && (
        <Toolbar>
          <Select value={type} onChange={(e) => { setType(e.target.value); setPage(1); }} className="w-56" placeholder="All movement types">
            {MOVEMENT_TYPES.map((t) => <option key={t} value={t}>{humanize(t)}</option>)}
          </Select>
          {warehouses.length > 1 && (
            <Select value={warehouse} onChange={(e) => { setWarehouse(e.target.value); setPage(1); }} className="w-56" placeholder="All warehouses">
              {warehouses.map((w) => <option key={w._id} value={w._id}>{whLabel(w)}</option>)}
            </Select>
          )}
        </Toolbar>
      )}
      <ErrorNote error={error} />
      <Card padded={false}>
        <DataTable columns={columns} rows={data?.data} loading={isFetching && !data} empty="No movements recorded" />
        <Pagination pagination={data?.pagination} onPage={setPage} />
      </Card>
    </>
  );
}

export { MovementsTable };

export default function InventoryPage() {
  const { activeUnit, user, can } = useSession();
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') || 'stock';
  const [search, setSearch] = useState('');
  const [type, setType] = useState('');
  const [lowOnly, setLowOnly] = useState(params.get('low') === '1');
  const [page, setPage] = useState(1);
  const [adjusting, setAdjusting] = useState(null);
  const [history, setHistory] = useState(null);
  const [moving, setMoving] = useState(null);
  const [holdingRow, setHoldingRow] = useState(null);
  const [warehouse, setWarehouse] = useState('');
  const [split, setSplit] = useState(false);
  const debounced = useDebounce(search);

  const { data: whData } = useWarehousesQuery({ unit: activeUnit || undefined });
  const warehouses = whData?.data || [];
  // A warehouse from another unit makes no sense once the unit picker changes.
  const selectedWarehouse = warehouses.some((w) => w._id === warehouse) ? warehouse : '';
  const perWarehouse = Boolean(selectedWarehouse || split);
  const activeIn = (unitId) => warehouses.filter((w) => w.unit?._id === unitId && w.active).length;

  const { data, isFetching, error } = useInventoryQuery({
    unit: activeUnit, warehouse: selectedWarehouse || undefined, byWarehouse: split || undefined,
    search: debounced, type, lowStock: lowOnly, page, limit: 25,
  });
  const anyAtJobWorker = (data?.data || []).some((r) => r.jobWorkQuantity > 0);

  const columns = [
    { key: 'unit', header: 'Unit', render: (r) => <Badge tone="indigo">{r.unit.code}</Badge> },
    perWarehouse && { key: 'wh', header: 'Warehouse', render: (r) => <span className="text-xs font-medium text-slate-600">{r.warehouse?.code}</span> },
    { key: 'code', header: 'Code', render: (r) => <span className="font-mono text-xs font-semibold text-slate-700">{r.product.code}</span> },
    { key: 'name', header: 'Item', render: (r) => <div><p className="font-medium text-slate-800">{r.product.name}</p><p className="text-xs text-slate-400">{r.product.category}</p></div> },
    { key: 'type', header: 'Type', render: (r) => <TypeBadge type={r.product.type} /> },
    {
      key: 'qty', header: 'On hand', align: 'right',
      render: (r) => (
        <span>
          {quantity(r.quantity)} <span className="text-xs text-slate-400">{r.product.uom}</span>
          {/* Where it sits, when it sits in more than one place */}
          {r.warehouses?.filter((x) => x.quantity).length > 1 && (
            <span className="block text-[11px] text-slate-400">{r.warehouses.filter((x) => x.quantity).map((x) => `${x.code} ${quantity(x.quantity)}`).join(' · ')}</span>
          )}
        </span>
      ),
    },
    { key: 'res', header: 'Reserved', align: 'right', render: (r) => (r.reserved ? <span className="text-violet-600">{quantity(r.reserved)}</span> : <span className="text-slate-300">0</span>) },
    { key: 'blk', header: 'On hold', align: 'right', render: (r) => (r.blocked ? <span className="text-amber-700">{quantity(r.blocked)}</span> : <span className="text-slate-300">0</span>) },
    // Stage 9: our stock at outside job workers - owned and valued, not available.
    anyAtJobWorker && { key: 'jw', header: 'At job worker', align: 'right', render: (r) => (r.jobWorkQuantity ? <span className="text-violet-700" title="Sent for job work: still yours, not available to sell">{quantity(r.jobWorkQuantity)}</span> : <span className="text-slate-300">0</span>) },
    {
      key: 'avail', header: 'Available', align: 'right',
      render: (r) => (
        <span className={r.lowStock ? 'font-semibold text-rose-600' : 'font-medium'}>
          {quantity(r.available)}
          {r.lowStock && <span className="ml-1 text-[10px] uppercase">low</span>}
        </span>
      ),
    },
    {
      key: 'sell', header: 'Sellable', align: 'right',
      render: (r) => (
        <span title="Available minus safety stock - what sales channels are offered">
          {quantity(r.sellable ?? r.available)}
          {r.safetyStock > 0 && <span className="block text-[11px] text-slate-400">safety {quantity(r.safetyStock)}</span>}
        </span>
      ),
    },
    !perWarehouse && { key: 'transit', header: 'In transit', align: 'right', render: (r) => (r.inTransit ? <span className="text-sky-700">{quantity(r.inTransit)}</span> : <span className="text-slate-300">-</span>) },
    { key: 'cost', header: 'Avg cost', align: 'right', render: (r) => moneyExact(r.avgCost) },
    { key: 'value', header: 'Value', align: 'right', render: (r) => <span className="font-medium">{money(r.value)}</span> },
    {
      key: 'actions', header: '', align: 'right',
      render: (r) => (
        <div className="flex justify-end gap-1">
          <Button size="sm" variant="ghost" icon={History} onClick={() => setHistory(r)}>History</Button>
          {can('inventory:adjust') && canUseUnit(user, r.unit._id) && <Button size="sm" variant="ghost" icon={SlidersHorizontal} onClick={() => setAdjusting(r)}>Adjust</Button>}
          {can('inventory:hold') && canUseUnit(user, r.unit._id) && <Button size="sm" variant="ghost" icon={ShieldAlert} onClick={() => setHoldingRow(r)}>Hold</Button>}
          {can('inventory:move') && canUseUnit(user, r.unit._id) && activeIn(r.unit._id) > 1 && r.available > 0 && (
            <Button size="sm" variant="ghost" icon={ArrowRightLeft} onClick={() => setMoving(r)}>Move</Button>
          )}
        </div>
      ),
    },
  ].filter(Boolean);

  return (
    <>
      <PageHeader title="Inventory" description="Stock per business unit and warehouse. Available = on hand − reserved − on hold. Sellable = available − safety stock (what sales channels see)." />
      <div className="mb-4">
        <Tabs value={tab} onChange={(t) => setParams(t === 'stock' ? {} : { tab: t })} tabs={[{ value: 'stock', label: 'Stock on hand' }, { value: 'ledger', label: 'Movement ledger' }]} />
      </div>

      {tab === 'ledger' ? <MovementsTable unit={activeUnit} warehouses={warehouses} /> : (
        <>
          <Toolbar>
            <div className="relative w-72">
              <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
              <Input value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} placeholder="Search code or name" className="pl-9" />
            </div>
            <Select value={type} onChange={(e) => { setType(e.target.value); setPage(1); }} className="w-44" placeholder="All types">
              {PRODUCT_TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
            </Select>
            {warehouses.length > 1 && (
              <Select value={selectedWarehouse} onChange={(e) => { setWarehouse(e.target.value); setPage(1); }} className="w-52" placeholder="All warehouses">
                {warehouses.map((w) => <option key={w._id} value={w._id}>{whLabel(w)}</option>)}
              </Select>
            )}
            {warehouses.length > 1 && !selectedWarehouse && (
              <label className="flex items-center gap-2 text-sm text-slate-600">
                <input type="checkbox" checked={split} onChange={(e) => { setSplit(e.target.checked); setPage(1); }} className="rounded border-slate-300" />
                Split by warehouse
              </label>
            )}
            <label className="flex items-center gap-2 text-sm text-slate-600">
              <input type="checkbox" checked={lowOnly} onChange={(e) => { setLowOnly(e.target.checked); setPage(1); }} className="rounded border-slate-300" />
              Low stock only
            </label>
            {data && <span className="ml-auto text-sm text-slate-500">Total value <span className="tabular font-semibold text-slate-800">{money(data.totals.value)}</span></span>}
          </Toolbar>
          <ErrorNote error={error} />
          <Card padded={false}>
            <DataTable columns={columns} rows={data?.data} loading={isFetching && !data} rowKey={(r) => r._id} empty="No stock rows match your filters" />
            <Pagination pagination={data?.pagination} onPage={setPage} />
          </Card>
        </>
      )}

      {holdingRow && <HoldModal row={holdingRow} warehouses={warehouses} onClose={() => setHoldingRow(null)} />}
      {adjusting && <AdjustModal row={adjusting} warehouses={warehouses} onClose={() => setAdjusting(null)} />}
      {moving && (
        <MoveStockModal
          unit={moving.unit}
          warehouses={warehouses}
          initial={{ product: moving.product, fromWarehouse: moving.warehouse?._id || moving.warehouses?.find((x) => x.quantity > 0)?.warehouse }}
          onClose={() => setMoving(null)}
        />
      )}
      {history && (
        <Modal open size="lg" onClose={() => setHistory(null)} title={`${history.product.code} · ${history.product.name}`} subtitle={`Movement history in ${history.unit.code}`}>
          <MovementsTable unit={history.unit._id} product={history.product._id} compact />
        </Modal>
      )}
    </>
  );
}
