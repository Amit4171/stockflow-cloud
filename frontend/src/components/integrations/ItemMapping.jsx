// Which StockFlow item is which item in the outside system - shared by Tally
// and the sales channels. The parent passes the connector's API hooks and
// words, so one table serves every connector.
//
//   hooks: { useMap, useExternal, useSetLink, useAutoMatch }
//   words: { system: 'Tally', item: 'stock item', syncHint: 'Sync items now' }

import { useEffect, useState } from 'react';
import { Ban, CheckCircle2, Link2, Search, Wand2 } from 'lucide-react';
import { useSession } from '../../hooks/useSession';
import { useNotify } from '../../hooks/useNotify';
import { useDebounce } from '../../hooks/useDebounce';
import { Badge, Button, Card, ErrorNote, Input, Select, Spinner, Toolbar } from '../ui';
import DataTable, { Pagination } from '../common/DataTable';
import Modal from '../common/Modal';
import { formatDateTime, humanize, quantity } from '../../utils/format';

function LinkModal({ connection, row, hooks, words, onClose }) {
  const [search, setSearch] = useState(row.product.catalogKey || row.product.name);
  const debounced = useDebounce(search, 300);
  const { data, isFetching } = hooks.useExternal({ id: connection._id, search: debounced, limit: 30 });
  const [save, { isLoading }] = hooks.useSetLink();
  const notify = useNotify();
  // The server refuses an item kept in another unit of measure until
  // someone confirms both really mean the same thing.
  const [unitQuestion, setUnitQuestion] = useState(null);
  const pick = async (item, allowUnitDifference = false) => {
    try {
      await save({ id: connection._id, product: row.product._id, externalId: item?.externalId ?? null, ...(allowUnitDifference && { allowUnitDifference }) }).unwrap();
      notify.success(item ? `Mapped to "${item.name || item.externalId}"` : 'Unmapped');
      onClose();
    } catch (err) {
      if (err?.data?.error?.code === 'UNIT_DIFFERS') setUnitQuestion({ item, message: err.data.error.message });
      else notify.error(err);
    }
  };
  return (
    <Modal open onClose={onClose} title={`${words.system} ${words.item} for ${row.product.code}`} subtitle={row.product.name}>
      <div className="space-y-3">
        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
          <Input className="pl-9" value={search} onChange={(e) => setSearch(e.target.value)} placeholder={`Search ${words.system} ${words.item}s`} autoFocus />
        </div>
        {unitQuestion && (
          <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
            <p>{unitQuestion.message}</p>
            <div className="mt-2 flex justify-end gap-2">
              <Button size="sm" variant="ghost" onClick={() => setUnitQuestion(null)}>Pick another item</Button>
              <Button size="sm" variant="secondary" loading={isLoading} onClick={() => pick(unitQuestion.item, true)}>They are the same unit - map anyway</Button>
            </div>
          </div>
        )}
        {isFetching && !data ? <Spinner /> : (
          <div className="max-h-80 divide-y divide-slate-100 overflow-y-auto rounded-lg border border-slate-200">
            {(data?.data || []).map((t) => (
              <button key={t.externalId} type="button" disabled={isLoading} onClick={() => pick(t)} className="flex w-full items-center justify-between px-3 py-2 text-left text-sm hover:bg-slate-50">
                <span>
                  <span className="font-medium text-slate-800">{t.name || t.externalId}</span>
                  {t.sku && <span className="ml-2 font-mono text-xs text-slate-500">{t.sku}</span>}
                  {t.group && <span className="ml-2 text-xs text-slate-500">{t.group}</span>}
                </span>
                <span className="text-xs text-slate-500">{t.baseUnit}{row.link?.externalId === t.externalId && <CheckCircle2 className="ml-2 inline h-4 w-4 text-emerald-600" />}</span>
              </button>
            ))}
            {!data?.data?.length && <p className="px-3 py-6 text-center text-sm text-slate-500">No {words.system} {words.item} matches. If it was just created there, use “{words.syncHint}”.</p>}
          </div>
        )}
        {row.link && <div className="flex justify-end"><Button size="sm" variant="ghost" icon={Ban} onClick={() => pick(null)}>Remove mapping</Button></div>}
      </div>
    </Modal>
  );
}

export default function ItemMapping({ connection, hooks, words, showUnits = false, showPush = false }) {
  const { can } = useSession();
  const notify = useNotify();
  const [status, setStatus] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [editing, setEditing] = useState(null);
  const debounced = useDebounce(search, 300);
  const { data, isFetching, error } = hooks.useMap({ id: connection._id, status, search: debounced, page, limit: 25 });
  const [autoMatch, { isLoading }] = hooks.useAutoMatch();
  const counts = data?.counts;
  useEffect(() => setPage(1), [status, debounced]);

  const columns = [
    { key: 'code', header: 'Item', render: (r) => <div><div className="font-medium text-slate-800">{r.product.code}</div><div className="text-xs text-slate-500">{r.product.name}</div></div> },
    { key: 'sku', header: 'Company SKU', render: (r) => r.product.catalogKey || <span className="text-amber-700">None</span> },
    { key: 'external', header: `${words.system} ${words.item}`, render: (r) => (r.link
      ? (
        <span className="inline-flex flex-wrap items-center gap-1.5">
          <Link2 className="h-3.5 w-3.5 text-emerald-600" />
          {r.link.externalName || r.link.externalId}
          {r.link.externalSku && r.link.externalSku !== r.link.externalName && <span className="font-mono text-xs text-slate-500">{r.link.externalSku}</span>}
          {r.link.missing && <Badge tone="red">No longer in {words.system}</Badge>}
        </span>
      )
      : <Badge tone="amber">Not mapped</Badge>) },
    { key: 'how', header: 'Matched by', render: (r) => (r.link ? humanize(r.link.matchedBy) : '-') },
  ];
  if (showUnits) {
    columns.push({ key: 'uom', header: 'Units', render: (r) => (
      <span className="inline-flex items-center gap-1.5">
        {r.product.uom}{r.link?.externalUnit ? ` / ${words.system} ${r.link.externalUnit}` : ''}
        {r.link?.unitDiffers && <Badge tone="amber">Units differ</Badge>}
      </span>
    ) });
  }
  if (showPush) {
    columns.push({ key: 'push', header: 'Last stock sent', render: (r) => {
      if (!r.link) return '-';
      if (r.link.pushError) return <span className="text-xs text-rose-600" title={r.link.pushError}>Refused: {r.link.pushError}</span>;
      if (r.link.lastPushedQty === undefined || r.link.lastPushedQty === null) return <span className="text-xs text-slate-500">Not sent yet</span>;
      return <span><b className="tabular">{quantity(r.link.lastPushedQty)}</b> <span className="text-xs text-slate-500">{formatDateTime(r.link.lastPushedAt)}</span></span>;
    } });
  }
  columns.push({ key: 'actions', header: '', align: 'right', render: (r) => can('integrations:manage') && <Button size="sm" variant="secondary" onClick={() => setEditing(r)}>{r.link ? 'Change' : 'Map'}</Button> });

  return (
    <>
      <Toolbar>
        <Input className="w-72" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search code, name or SKU" />
        <Select className="w-44" value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Mapping filter">
          <option value="">All items</option>
          <option value="unmapped">Not mapped{counts ? ` (${counts.unmapped})` : ''}</option>
          <option value="mapped">Mapped{counts ? ` (${counts.mapped})` : ''}</option>
        </Select>
        <div className="flex-1" />
        {counts && <span className="text-xs text-slate-500">{counts.externalItems} {words.item}s read from {words.system}</span>}
        {can('integrations:manage') && <Button size="sm" variant="secondary" icon={Wand2} loading={isLoading} onClick={() => notify.run(autoMatch(connection._id), (d) => `${d.data.matched} item${d.data.matched === 1 ? '' : 's'} matched`)}>Match automatically</Button>}
      </Toolbar>
      <ErrorNote error={error} />
      <Card padded={false}>
        <DataTable loading={isFetching && !data} rows={data?.data} rowKey={(r) => r.product._id} empty="No items" columns={columns} />
        <Pagination pagination={data?.pagination} onPage={setPage} />
      </Card>
      {editing && <LinkModal connection={connection} row={editing} hooks={hooks} words={words} onClose={() => setEditing(null)} />}
    </>
  );
}
