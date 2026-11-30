// Stock import: bring a stock count or a list of received quantities in from
// a CSV or Excel file.
//
//   /imports       - upload a new file, and the history of earlier files
//   /imports/:id   - one file: map columns -> check -> confirm -> result
//
// Nothing changes in stock until "Apply". The server checks every line again
// when applying, so the preview can't go stale in a harmful way.

import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import { ArrowLeft, CheckCircle2, Download, FileSpreadsheet, SkipForward, Upload, XCircle } from 'lucide-react';
import { useSession } from '../../hooks/useSession';
import { useNotify } from '../../hooks/useNotify';
import {
  useCancelImportMutation, useConfirmImportMutation, useImportRowsQuery, useImportsQuery, usePreviewImportMutation,
  useReviewImportMutation, useStockImportQuery, useUploadImportMutation,
} from '../../features/inventory/importsApi';
import { Badge, Button, Card, ErrorNote, Field, Input, PageHeader, Select, Spinner, Tabs, Toolbar } from '../../components/ui';
import DataTable, { Pagination } from '../../components/common/DataTable';
import StatusBadge from '../../components/common/StatusBadge';
import UnitSelect from '../../components/common/UnitSelect';
import WarehouseSelect from '../../components/common/WarehouseSelect';
import { formatDate, formatDateTime, quantity } from '../../utils/format';
import { downloadFromApi } from '../../utils/download';

const FIELDS = [
  { key: 'sku', label: 'SKU or item code', required: true },
  { key: 'quantity', label: 'Quantity', required: true },
  { key: 'warehouse', label: 'Warehouse code', hint: 'Leave out if the whole file is one warehouse' },
  { key: 'unitCost', label: 'Unit cost', hint: 'Used for stock that is added; otherwise the current average cost' },
];
const todayIso = () => new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);

function useDownload() {
  const notify = useNotify();
  return (path, name) => downloadFromApi(path, name).catch((e) => notify.error(e.message));
}

// ---------------------------------------------------------------- list

function UploadCard() {
  const { activeUnit, units } = useSession();
  const [unit, setUnit] = useState(activeUnit || (units.length === 1 ? units[0]._id : ''));
  const [file, setFile] = useState(null);
  const [upload, { isLoading }] = useUploadImportMutation();
  const notify = useNotify();
  const navigate = useNavigate();
  const download = useDownload();

  const submit = async (e) => {
    e.preventDefault();
    if (!unit || !file) return notify.error('Pick the unit and a file');
    if (file.size > 10 * 1024 * 1024) return notify.error('The file is too big. The limit is 10 MB.');
    const res = await notify.run(upload({ unit, file }), 'File read - now check the columns');
    if (res?.data?._id) navigate(`/imports/${res.data._id}`);
  };

  return (
    <Card title="Upload a stock file" action={<Button variant="secondary" size="sm" icon={Download} onClick={() => download('/imports/template.csv', 'stockflow-stock-template.csv')}>Template</Button>}>
      <form onSubmit={submit} className="grid gap-4 md:grid-cols-[1fr_1.4fr_auto] md:items-end">
        <Field label="Business unit"><UnitSelect value={unit} onChange={setUnit} /></Field>
        <Field label="File" hint="CSV or Excel (.xlsx), up to 20,000 lines and 10 MB">
          <Input type="file" accept=".csv,.txt,.xlsx" onChange={(e) => setFile(e.target.files?.[0] || null)} />
        </Field>
        <Button type="submit" icon={Upload} loading={isLoading}>Read file</Button>
      </form>
      <p className="mt-3 text-xs text-slate-500">
        Nothing changes in stock until you check the preview and press Apply. A stock count only applies the
        difference from what the books said on its &quot;Counted on&quot; date (chosen in the next step), so stock moved since
        that date is kept.
      </p>
    </Card>
  );
}

function HistoryTable() {
  const { activeUnit } = useSession();
  const [page, setPage] = useState(1);
  const navigate = useNavigate();
  const { data, isFetching, error } = useImportsQuery({ unit: activeUnit, page, limit: 20 });
  const columns = [
    { key: 'number', header: 'Import', render: (i) => <div><span className="font-medium">{i.number}</span><p className="text-xs text-slate-400">{formatDateTime(i.createdAt)}</p></div> },
    { key: 'unit', header: 'Unit', render: (i) => <Badge tone="indigo">{i.unit?.code}</Badge> },
    { key: 'file', header: 'File', render: (i) => <div className="max-w-56 truncate" title={i.fileName}>{i.fileName}<p className="text-xs text-slate-400">{i.user?.name}</p></div> },
    { key: 'mode', header: 'Kind', render: (i) => (i.mode === 'add' ? 'Add quantities' : 'Stock count') },
    { key: 'asOf', header: 'Stock date', render: (i) => formatDate(i.asOf) },
    { key: 'lines', header: 'Lines', align: 'right', render: (i) => i.summary?.total },
    { key: 'applied', header: 'Applied', align: 'right', render: (i) => i.summary?.applied || '-' },
    { key: 'issues', header: 'Not applied', align: 'right', render: (i) => (i.summary?.error || 0) + (i.summary?.review || 0) || '-' },
    { key: 'status', header: 'Status', render: (i) => <StatusBadge status={i.status} /> },
  ];
  return (
    <>
      <ErrorNote error={error} />
      <Card padded={false}>
        <DataTable columns={columns} rows={data?.data} loading={isFetching && !data} onRowClick={(i) => navigate(`/imports/${i._id}`)} empty="No stock files yet" />
      </Card>
      <Pagination pagination={data?.pagination} onPage={setPage} />
    </>
  );
}

// ---------------------------------------------------------------- one import

function MappingCard({ imp }) {
  const [mapping, setMapping] = useState(() => ({ ...imp.mapping }));
  const [mode, setMode] = useState(imp.mode || 'set');
  const [asOf, setAsOf] = useState(imp.asOf ? new Date(imp.asOf).toISOString().slice(0, 10) : todayIso());
  const [warehouse, setWarehouse] = useState(imp.defaultWarehouse?._id);
  const [preview, { isLoading }] = usePreviewImportMutation();
  const notify = useNotify();
  const editable = ['mapping', 'previewed'].includes(imp.status);

  const submit = (e) => {
    e.preventDefault();
    if (mapping.sku === undefined || mapping.quantity === undefined) return notify.error('Pick the SKU and quantity columns');
    const clean = Object.fromEntries(Object.entries(mapping).filter(([, v]) => v !== undefined && v !== ''));
    notify.run(preview({ id: imp._id, mapping: clean, mode, asOf, warehouse: warehouse || null }), 'Every line checked');
  };

  return (
    <Card title="1. Columns and settings">
      <form onSubmit={submit} className="space-y-4">
        <div className="grid gap-4 md:grid-cols-4">
          {FIELDS.map((f) => (
            <Field key={f.key} label={`${f.label}${f.required ? ' *' : ''}`} hint={f.hint}>
              <Select
                value={mapping[f.key] ?? ''}
                disabled={!editable}
                onChange={(e) => setMapping({ ...mapping, [f.key]: e.target.value === '' ? undefined : Number(e.target.value) })}
              >
                <option value="">{f.required ? 'Pick a column' : '- not in the file -'}</option>
                {imp.headers.map((h, i) => <option key={i} value={i}>{h || `Column ${i + 1}`}</option>)}
              </Select>
            </Field>
          ))}
        </div>
        <div className="grid gap-4 md:grid-cols-4">
          <Field label="What is this file?">
            <Select value={mode} disabled={!editable} onChange={(e) => setMode(e.target.value)}>
              <option value="set">A stock count - make our stock match it</option>
              <option value="add">Quantities received - add them</option>
            </Select>
          </Field>
          {mode === 'set' && (
            <Field label="Counted on" hint="Movements after this date are kept">
              <Input type="date" value={asOf} max={todayIso()} disabled={!editable} onChange={(e) => setAsOf(e.target.value)} />
            </Field>
          )}
          {mapping.warehouse === undefined && (
            <WarehouseSelect unit={imp.unit?._id} value={warehouse} onChange={setWarehouse} label="Warehouse for the whole file" />
          )}
        </div>
        <div>
          <p className="mb-1 text-xs font-medium uppercase tracking-wide text-slate-500">First lines of the file (header on line {imp.headerRow})</p>
          <div className="overflow-x-auto rounded-lg border border-slate-200">
            <table className="min-w-full text-xs">
              <thead className="bg-slate-50 text-slate-500">
                <tr><th className="px-2 py-1 text-left">Line</th>{imp.headers.map((h, i) => <th key={i} className="px-2 py-1 text-left">{h}</th>)}</tr>
              </thead>
              <tbody>
                {imp.sample.map((r) => (
                  <tr key={r.line} className="border-t border-slate-100">
                    <td className="px-2 py-1 text-slate-400">{r.line}</td>
                    {imp.headers.map((_, i) => <td key={i} className="px-2 py-1">{r.raw[i]}</td>)}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
        {editable && <Button type="submit" loading={isLoading} icon={CheckCircle2}>{imp.status === 'previewed' ? 'Check again' : 'Check every line'}</Button>}
      </form>
    </Card>
  );
}

const ROW_FILTERS = [
  { value: '', label: 'All' },
  { value: 'ok,warning', label: 'Will apply' },
  { value: 'error', label: 'Errors' },
  { value: 'review', label: 'Needs a decision' },
  { value: 'unchanged', label: 'Unchanged' },
  { value: 'applied', label: 'Applied' },
];

function RowsCard({ imp }) {
  const [status, setStatus] = useState(imp.status === 'previewed' ? '' : imp.summary.review ? 'review' : '');
  const [page, setPage] = useState(1);
  const { data, isFetching } = useImportRowsQuery({ id: imp._id, status, page, limit: 50 });
  const [review] = useReviewImportMutation();
  const notify = useNotify();
  const { can } = useSession();
  const isSet = imp.mode === 'set';
  const done = ['completed', 'completed_with_issues'].includes(imp.status);

  const decide = (line, action) => notify.run(review({ id: imp._id, decisions: [{ line, action }] }), action === 'skip' ? `Line ${line} skipped` : `Line ${line} applied`);

  const columns = [
    { key: 'line', header: 'Line', render: (r) => <span className="text-slate-400">{r.line}</span> },
    { key: 'sku', header: 'SKU in file', render: (r) => <span className="font-mono text-xs">{r.sku || '-'}</span> },
    { key: 'item', header: 'Item', render: (r) => (r.productCode ? <div><span className="font-mono text-xs font-semibold">{r.productCode}</span><p className="text-xs text-slate-400">{r.productName}</p></div> : '-') },
    { key: 'wh', header: 'Warehouse', render: (r) => r.warehouseCode || '-' },
    { key: 'qty', header: isSet ? 'Counted' : 'Add', align: 'right', render: (r) => (r.quantity ?? '-') },
    isSet && { key: 'books', header: 'Books on date', align: 'right', render: (r) => (r.ledgerAtAsOf === undefined ? '-' : quantity(r.ledgerAtAsOf)) },
    { key: 'now', header: 'Now', align: 'right', render: (r) => (r.current === undefined ? '-' : quantity(r.current)) },
    {
      key: 'change', header: 'Change', align: 'right',
      render: (r) => (r.change === undefined ? '-' : <span className={r.change > 0 ? 'text-emerald-700' : r.change < 0 ? 'text-rose-700' : 'text-slate-400'}>{r.change > 0 ? '+' : ''}{quantity(r.change)}</span>),
    },
    { key: 'status', header: 'Status', render: (r) => <div><StatusBadge status={r.status} />{r.message && <p className="mt-0.5 max-w-72 text-xs text-slate-500">{r.message}</p>}</div> },
    done && can('imports:write') && {
      key: 'act', header: '', align: 'right',
      render: (r) => r.status === 'review' && (
        <span className="flex justify-end gap-1">
          {r.code === 'NEWER_COUNT' && <Button size="sm" variant="secondary" icon={CheckCircle2} onClick={() => decide(r.line, 'apply')}>Apply anyway</Button>}
          <Button size="sm" variant="ghost" icon={SkipForward} onClick={() => decide(r.line, 'skip')}>Skip</Button>
        </span>
      ),
    },
  ].filter(Boolean);

  return (
    <Card title={done ? 'Lines' : '2. Check the lines'} padded={false}>
      <div className="border-b border-slate-100 px-4 py-2"><Tabs value={status} onChange={(v) => { setStatus(v); setPage(1); }} tabs={ROW_FILTERS} /></div>
      <DataTable columns={columns} rows={data?.data} loading={isFetching && !data} rowKey={(r) => r.line} empty="No lines with this status" />
      <div className="px-4 pb-3"><Pagination pagination={data?.pagination} onPage={setPage} /></div>
    </Card>
  );
}

function Summary({ s }) {
  const items = [
    ['Lines', s.total, 'gray'], ['Will apply / applied', (s.ok || 0) + (s.warning || 0) + (s.applied || 0), 'green'],
    ['Warnings', s.warning, 'amber'], ['Errors', s.error, 'red'], ['Need a decision', s.review, 'violet'],
    ['Unchanged', s.unchanged, 'gray'], ['Skipped', s.skipped, 'gray'],
  ];
  return (
    <div className="flex flex-wrap items-center gap-2">
      {items.filter(([, n], i) => i < 2 || n).map(([label, n, tone]) => <Badge key={label} tone={tone}>{label}: {n || 0}</Badge>)}
      <span className="ml-2 text-sm text-slate-600">Stock in <b className="text-emerald-700">+{quantity(s.quantityIn)}</b> · out <b className="text-rose-700">−{quantity(s.quantityOut)}</b></span>
    </div>
  );
}

function ImportDetail({ id }) {
  const navigate = useNavigate();
  const notify = useNotify();
  const download = useDownload();
  const [allowDuplicate, setAllowDuplicate] = useState(false);
  // While the worker applies a big file, ask again every 2 seconds.
  const [poll, setPoll] = useState(0);
  const { data, error, isLoading } = useStockImportQuery(id, { pollingInterval: poll });
  const imp = data?.data;
  const applying = imp?.status === 'applying';
  useEffect(() => setPoll(applying ? 2000 : 0), [applying]);
  const [confirm, { isLoading: confirming }] = useConfirmImportMutation();
  const [cancel] = useCancelImportMutation();

  const canApply = useMemo(() => imp && imp.status === 'previewed' && (imp.summary.ok + imp.summary.warning) > 0, [imp]);
  if (isLoading) return <Spinner />;
  if (error) return <ErrorNote error={error} />;

  const apply = () => notify.run(confirm({ id, allowDuplicate }), (r) => (r.data.status === 'applying' ? 'Applying in the background - this page updates by itself' : 'Stock updated'));

  return (
    <>
      <PageHeader title={`${imp.number} · ${imp.fileName}`} description={`${imp.unit?.code} · ${imp.unit?.name} · uploaded ${formatDateTime(imp.createdAt)} by ${imp.user?.name || '-'}`}>
        <Button variant="secondary" icon={ArrowLeft} onClick={() => navigate('/imports')}>All imports</Button>
      </PageHeader>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <StatusBadge status={imp.status} />
        {imp.status !== 'mapping' && <Summary s={imp.summary} />}
      </div>
      {imp.duplicateOf && imp.status === 'previewed' && (
        <div className="mb-4 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
          This exact file was imported before. Applying it again will apply its quantities again.
          <label className="ml-3 inline-flex items-center gap-2"><input type="checkbox" checked={allowDuplicate} onChange={(e) => setAllowDuplicate(e.target.checked)} /> Import again anyway</label>
        </div>
      )}
      <div className="space-y-4">
        <MappingCard key={`${imp._id}-${imp.status}`} imp={imp} />
        {imp.status !== 'mapping' && <RowsCard key={`${imp._id}-${imp.status}-rows`} imp={imp} />}
        {imp.status === 'previewed' && (
          <Card title="3. Apply">
            <Toolbar>
              <Button icon={CheckCircle2} disabled={!canApply} loading={confirming} onClick={apply}>
                Apply {imp.summary.ok + imp.summary.warning} line{imp.summary.ok + imp.summary.warning === 1 ? '' : 's'} to stock
              </Button>
              <Button variant="ghost" icon={XCircle} onClick={() => notify.run(cancel(id), 'Import cancelled')}>Cancel import</Button>
              <span className="text-sm text-slate-500">Lines with errors or that need a decision are left alone. Every line is checked again while applying.</span>
            </Toolbar>
          </Card>
        )}
        {applying && <Card><Spinner label="Applying lines… this page updates by itself" /></Card>}
        {['completed', 'completed_with_issues'].includes(imp.status) && (
          <Card>
            <Toolbar>
              <span className="text-sm text-slate-600">Applied {formatDateTime(imp.completedAt)} by {imp.confirmedBy?.name || '-'}.{imp.affectedSkus?.length ? ` ${imp.affectedSkus.length} SKU${imp.affectedSkus.length === 1 ? '' : 's'} changed - Connected sales channels get the new figures on their next sync.` : ''}</span>
              {(imp.summary.error || imp.summary.review || imp.summary.skipped) > 0 && (
                <Button variant="secondary" size="sm" icon={Download} onClick={() => download(`/imports/${id}/problems.csv`, `${imp.number}-problems.csv`)}>Lines not applied (CSV)</Button>
              )}
            </Toolbar>
          </Card>
        )}
      </div>
    </>
  );
}

export default function StockImportPage() {
  const { id } = useParams();
  const [tab, setTab] = useState('new');
  if (id) return <ImportDetail id={id} />;
  return (
    <>
      <PageHeader title="Stock import" description="Load stock counts or received quantities from CSV or Excel. Check every line before anything changes; history is kept." />
      <div className="mb-4"><Tabs value={tab} onChange={setTab} tabs={[{ value: 'new', label: 'New import' }, { value: 'history', label: 'History' }]} /></div>
      {tab === 'new' ? (
        <div className="space-y-4">
          <UploadCard />
          <Card title="How it works">
            <ol className="list-decimal space-y-1 pl-5 text-sm text-slate-600">
              <li>Upload the file. We find the header and guess which column is the SKU, quantity, warehouse and cost.</li>
              <li>Check the columns, say whether it is a stock count or a list of received quantities, and the date it was counted.</li>
              <li>Every line is checked: unknown SKUs, duplicates, negative or broken numbers, unknown warehouses, and counts older than one already applied.</li>
              <li>Apply. Each line becomes a STOCK_IMPORT entry in the ledger, and sales channels get the new figures.</li>
            </ol>
            <p className="mt-2 text-xs text-slate-500"><FileSpreadsheet className="mr-1 inline h-3.5 w-3.5" />Tip: Tally&apos;s &quot;Stock Summary&quot; export (Name of Item, Closing Quantity, Godown) is recognised as it is.</p>
          </Card>
        </div>
      ) : <HistoryTable />}
    </>
  );
}

