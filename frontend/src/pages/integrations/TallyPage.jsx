// TallyPrime: connect a Tally company through the Tally Bridge, map items and
// godowns, and watch every stock movement reach Tally as a voucher.
//
//   Postings      - the outbox: waiting, posted, failed, blocked, skipped
//   Item mapping  - which StockFlow item is which Tally stock item
//   Stock vs Tally- Tally's closing stock next to ours; turn it into a count
//   Settings      - Tally company, godowns, voucher types, post-from date
//   Sync history  - everything the bridge and StockFlow did, newest first
//
// Until a connection has run against a real TallyPrime it is marked
// "Pending external configuration" (the simulator counts as not real).

import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router';
import {
  AlertTriangle, ClipboardList, Copy, KeyRound, Pause, Play, Plug, RefreshCw, RotateCcw,
  ShieldOff, SkipForward, Trash2,
} from 'lucide-react';
import { useSession } from '../../hooks/useSession';
import { useNotify } from '../../hooks/useNotify';
import {
  useCollectTallyMutation, useCreateTallyMutation, useNewTallyPairingMutation, useRemoveTallyMutation, useRetryTallyPostingMutation,
  useRevokeTallyMutation, useSetTallyLinkMutation, useSkipTallyPostingMutation, useTallyAutoMatchMutation, useTallyCommandMutation,
  useTallyConnectionsQuery, useTallyItemMapQuery, useTallyItemsQuery, useTallyPostingQuery, useTallyPostingsQuery,
  useTallyStockCountMutation, useTallyStockQuery, useUpdateTallyMutation,
} from '../../features/integrations/tallyApi';
import { useWarehousesQuery } from '../../features/warehouses/warehousesApi';
import { Badge, Button, Card, EmptyState, ErrorNote, Field, Input, PageHeader, Select, Spinner, Tabs, Toolbar } from '../../components/ui';
import DataTable, { Pagination } from '../../components/common/DataTable';
import Modal from '../../components/common/Modal';
import ItemMapping from '../../components/integrations/ItemMapping';
import SyncHistory from '../../components/integrations/SyncHistory';
import { formatDate, formatDateTime, humanize, quantity } from '../../utils/format';

const STATE = {
  connected: { tone: 'green', label: 'Connected' },
  offline: { tone: 'amber', label: 'Bridge offline' },
  error: { tone: 'red', label: 'Tally not reachable' },
  awaiting_bridge: { tone: 'blue', label: 'Waiting for the bridge' },
  pending_configuration: { tone: 'gray', label: 'Not set up' },
  disabled: { tone: 'gray', label: 'Switched off' },
};
const POSTING_TONE = { pending: 'blue', sending: 'violet', posted: 'green', failed: 'amber', dead: 'red', blocked: 'amber', skipped: 'gray' };
const POSTING_LABEL = { pending: 'Waiting', sending: 'Sending', posted: 'Posted', failed: 'Will retry', dead: 'Needs attention', blocked: 'Item not mapped', skipped: 'Skipped' };
const FAMILY_LABEL = {
  purchase: 'Goods received (purchase)',
  sale: 'Goods dispatched (sales and marketplace orders)',
  sales_return: 'Customer returns',
  adjustment: 'Stock adjustments and counts',
  production: 'Production (materials used, goods made)',
  godown_transfer: 'Moves between warehouses',
  unit_transfer: 'Transfers between business units',
};

function PendingBanner({ connection }) {
  if (!connection?.pendingExternalConfiguration) return null;
  const simulated = connection.mode === 'simulated';
  return (
    <div className="mb-4 flex gap-3 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
      <div>
        <b>Pending external configuration.</b>{' '}
        {simulated
          ? 'This connection is talking to the StockFlow Tally simulator, not a real TallyPrime. Everything below works the same way, but nothing has reached a real Tally company yet.'
          : 'No TallyPrime has been connected yet. Install the Tally Bridge on the PC that runs Tally and pair it with the code from this screen.'}
      </div>
    </div>
  );
}

function CodeBox({ code, expiresAt, serverUrl }) {
  const notify = useNotify();
  const command = `node src\\index.js pair --server ${serverUrl} --code ${code}`;
  const copy = (text) => navigator.clipboard?.writeText(text).then(() => notify.success('Copied'), () => notify.error('Copy did not work - select the text instead'));
  return (
    <div className="space-y-3">
      <div className="rounded-lg border border-brand-100 bg-brand-50 px-4 py-3 text-center">
        <div className="text-xs font-medium uppercase tracking-wide text-brand-700">Pairing code</div>
        <div className="mt-1 font-mono text-2xl font-semibold tracking-widest text-slate-900" data-testid="pairing-code">{code}</div>
        <div className="mt-1 text-xs text-slate-500">Works once, until {formatDateTime(expiresAt)}. It will not be shown again.</div>
      </div>
      <ol className="list-decimal space-y-1.5 pl-5 text-sm text-slate-600">
        <li>On the PC that runs TallyPrime, open Tally with your company and make sure <i>F1 Help &gt; Settings &gt; Connectivity</i> has TallyPrime acting as <b>Both</b> on port <b>9000</b>.</li>
        <li>Copy the Tally Bridge folder to that PC (Node.js 18 or newer must be installed).</li>
        <li>In a command prompt in the bridge folder, run:
          <div className="mt-1 flex items-center gap-2 rounded-md bg-slate-900 px-3 py-2 font-mono text-xs text-slate-100">
            <span className="flex-1 break-all">{command}</span>
            <button type="button" onClick={() => copy(command)} className="text-slate-300 hover:text-white" aria-label="Copy command"><Copy className="h-4 w-4" /></button>
          </div>
        </li>
        <li>Then <span className="font-mono text-xs">node src\index.js once</span> to test, and <span className="font-mono text-xs">installer\install-task.ps1</span> to start it with Windows.</li>
      </ol>
    </div>
  );
}

function ConnectModal({ onClose, onCreated }) {
  const { units } = useSession();
  const [form, setForm] = useState({ name: 'Tally', units: units.length === 1 ? [units[0]._id] : [] });
  const [create, { isLoading }] = useCreateTallyMutation();
  const [result, setResult] = useState(null);
  const notify = useNotify();
  const toggle = (id) => setForm((f) => ({ ...f, units: f.units.includes(id) ? f.units.filter((u) => u !== id) : [...f.units, id] }));
  const submit = async (e) => {
    e.preventDefault();
    if (!form.units.length) return notify.error('Pick at least one business unit');
    const data = await notify.run(create(form), 'Connection created');
    if (data) {
      setResult(data);
      onCreated(data.connection._id);
    }
  };
  return (
    <Modal open onClose={onClose} title={result ? 'Pair the Tally Bridge' : 'Connect Tally'} subtitle={result ? result.connection.name : 'One connection per Tally company'}>
      {result ? (
        <div className="space-y-4">
          <CodeBox code={result.pairingCode} expiresAt={result.pairingExpiresAt} serverUrl={window.location.origin} />
          <div className="flex justify-end"><Button onClick={onClose}>Done</Button></div>
        </div>
      ) : (
        <form onSubmit={submit} className="space-y-4">
          <Field label="Name" hint="For you, e.g. the Tally company or the office it runs in">
            <Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} maxLength={80} required />
          </Field>
          <Field label="Business units that post to this Tally company" hint="A unit can post to only one Tally company. Items of these units are mapped to Tally stock items.">
            <div className="space-y-1.5 rounded-lg border border-slate-200 p-3">
              {units.map((u) => (
                <label key={u._id} className="flex items-center gap-2 text-sm">
                  <input type="checkbox" checked={form.units.includes(u._id)} onChange={() => toggle(u._id)} />
                  <span>{u.code} · {u.name}</span>
                </label>
              ))}
            </div>
          </Field>
          <p className="text-sm text-slate-500">Stock movements recorded from now on are posted to Tally. History that Tally already has is not sent again.</p>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={onClose}>Cancel</Button>
            <Button type="submit" loading={isLoading} icon={Plug}>Create and show pairing code</Button>
          </div>
        </form>
      )}
    </Modal>
  );
}

function StatusCard({ connection }) {
  const { can } = useSession();
  const notify = useNotify();
  const [command] = useTallyCommandMutation();
  const [update] = useUpdateTallyMutation();
  const [newPairing, { isLoading: pairing }] = useNewTallyPairingMutation();
  const [revoke] = useRevokeTallyMutation();
  const [remove] = useRemoveTallyMutation();
  const [code, setCode] = useState(null);
  const b = connection.bridge || {};
  const state = STATE[connection.state] || STATE.pending_configuration;
  const postingOn = connection.settings?.postingEnabled !== false;
  const send = (c, label) => notify.run(command({ id: connection._id, command: c }), `${label} - the bridge picks this up within 30 seconds`);
  const companies = b.tallyCompanies || [];

  return (
    <Card title={<span className="flex items-center gap-2">{connection.name} <Badge tone={state.tone}>{state.label}</Badge>{!postingOn && <Badge tone="amber">Posting paused</Badge>}</span>}
      action={can('integrations:manage') && (
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="secondary" icon={KeyRound} loading={pairing} onClick={async () => { const d = await notify.run(newPairing(connection._id)); if (d) setCode(d); }}>New pairing code</Button>
          {b.paired && <Button size="sm" variant="secondary" icon={ShieldOff} onClick={() => window.confirm('Sign the bridge out now? It stops syncing until it is paired again.') && notify.run(revoke(connection._id), 'Bridge signed out')}>Revoke bridge</Button>}
        </div>
      )}
    >
      <div className="grid gap-4 text-sm sm:grid-cols-2 lg:grid-cols-4">
        <div>
          <div className="text-xs text-slate-500">Tally company</div>
          {can('integrations:manage') && companies.length > 0 ? (
            <Select className="mt-1" value={connection.external?.account || ''} onChange={(e) => notify.run(update({ id: connection._id, company: e.target.value }), 'Tally company saved')} aria-label="Tally company">
              <option value="">Choose…</option>
              {companies.map((c) => <option key={c} value={c}>{c}</option>)}
            </Select>
          ) : <div className="mt-1 font-medium text-slate-800">{connection.external?.account || 'Not chosen yet'}</div>}
        </div>
        <div>
          <div className="text-xs text-slate-500">Bridge</div>
          <div className="mt-1 font-medium text-slate-800">{b.paired ? `${b.machineName || 'PC'} · v${b.bridgeVersion || '?'}` : 'Not paired'}</div>
          <div className="text-xs text-slate-500">Last seen {formatDateTime(connection.health?.lastSeenAt)}</div>
        </div>
        <div>
          <div className="text-xs text-slate-500">Tally</div>
          <div className="mt-1 font-medium text-slate-800">{b.tallyReachable === undefined || b.tallyReachable === null ? '-' : b.tallyReachable ? `Answering (${b.tallyProduct || 'TallyPrime'})` : 'Not answering'}</div>
          {connection.health?.lastError && <div className="text-xs text-rose-600" title={connection.health.lastError}>Last problem: {formatDateTime(connection.health.lastErrorAt)}</div>}
        </div>
        <div>
          <div className="text-xs text-slate-500">Last read from Tally</div>
          <div className="mt-1 text-slate-800">Items {formatDateTime(b.lastMastersAt)}</div>
          <div className="text-slate-800">Stock {formatDateTime(b.lastStockReadAt)}</div>
        </div>
      </div>
      {can('integrations:operate') && b.paired && (
        <div className="mt-4 flex flex-wrap gap-2 border-t border-slate-100 pt-4">
          <Button size="sm" variant="secondary" icon={RefreshCw} onClick={() => send('sync_masters', 'Item and godown sync asked for')}>Sync items now</Button>
          <Button size="sm" variant="secondary" icon={ClipboardList} onClick={() => send('read_stock', 'Stock read asked for')}>Read stock now</Button>
          <Button size="sm" variant="secondary" icon={Plug} onClick={() => send('test_tally', 'Connection test asked for')}>Test connection</Button>
          {can('integrations:manage') && (
            <Button size="sm" variant="secondary" icon={postingOn ? Pause : Play} onClick={() => notify.run(update({ id: connection._id, postingEnabled: !postingOn }), postingOn ? 'Posting paused' : 'Posting resumed')}>{postingOn ? 'Pause posting' : 'Resume posting'}</Button>
          )}
          {b.pendingCommands?.length > 0 && <span className="self-center text-xs text-slate-500">Waiting for the bridge: {b.pendingCommands.map(humanize).join(', ')}</span>}
        </div>
      )}
      {can('integrations:manage') && (
        <div className="mt-3 text-right">
          <button type="button" className="inline-flex items-center gap-1 text-xs text-rose-600 hover:underline" onClick={() => window.confirm('Disconnect this Tally company? The bridge is signed out, mappings and unsent vouchers are removed. Posted history is kept.') && notify.run(remove(connection._id), 'Tally disconnected')}>
            <Trash2 className="h-3.5 w-3.5" /> Disconnect
          </button>
        </div>
      )}
      {code && (
        <Modal open onClose={() => setCode(null)} title="New pairing code" subtitle="The bridge that pairs with it replaces the current one">
          <CodeBox code={code.pairingCode} expiresAt={code.pairingExpiresAt} serverUrl={window.location.origin} />
        </Modal>
      )}
    </Card>
  );
}

function PostingModal({ connectionId, postingId, onClose }) {
  const { data, isLoading, error } = useTallyPostingQuery({ id: connectionId, postingId });
  const p = data?.data;
  return (
    <Modal open onClose={onClose} size="lg" title={p ? `${p.posting.voucherType} ${p.posting.reference?.number || ''}` : 'Voucher'} subtitle={p && `REMOTEID ${p.posting.remoteId}`}>
      {isLoading ? <Spinner /> : error ? <ErrorNote error={error} /> : (
        <div className="space-y-4">
          {p.posting.lastError && <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700">{p.posting.lastError}</div>}
          <DataTable rows={p.movements} columns={[
            { key: 'occurredAt', header: 'When', render: (m) => formatDateTime(m.occurredAt) },
            { key: 'type', header: 'Movement', render: (m) => humanize(m.type) },
            { key: 'product', header: 'Item', render: (m) => `${m.product?.code} · ${m.product?.name}` },
            { key: 'warehouse', header: 'Warehouse', render: (m) => m.warehouse?.code || '-' },
            { key: 'quantity', header: 'Qty', align: 'right', render: (m) => quantity(m.quantity) },
          ]} />
          {p.xml ? (
            <div>
              <div className="mb-1 text-xs font-medium text-slate-600">Voucher XML exactly as it is sent to Tally</div>
              <pre className="max-h-72 overflow-auto rounded-lg bg-slate-900 p-3 text-xs text-slate-100">{p.xml.replace(/></g, '>\n<')}</pre>
            </div>
          ) : p.blocked && <p className="text-sm text-amber-700">Not built yet: {p.blocked.join(', ')} not mapped to a Tally item.</p>}
        </div>
      )}
    </Modal>
  );
}

function PostingsTab({ connection }) {
  const { can } = useSession();
  const notify = useNotify();
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState(null);
  const { data, isFetching, error } = useTallyPostingsQuery({ id: connection._id, status, page, limit: 25 }, { pollingInterval: 15000 });
  const [retry] = useRetryTallyPostingMutation();
  const [skip] = useSkipTallyPostingMutation();
  const [collect, { isLoading: collecting }] = useCollectTallyMutation();
  const counts = data?.counts || {};
  const doSkip = (p) => {
    const reason = window.prompt('Why should this not go to Tally? (e.g. "Entered in Tally by hand")');
    if (reason && reason.trim().length >= 3) notify.run(skip({ id: connection._id, postingId: p._id, reason: reason.trim() }), 'Will not be posted');
  };
  const filters = ['', 'pending', 'blocked', 'failed', 'dead', 'posted', 'skipped'];
  return (
    <>
      <Toolbar>
        {filters.map((s) => (
          <button key={s || 'all'} type="button" onClick={() => { setStatus(s); setPage(1); }}
            className={`rounded-full px-3 py-1 text-xs font-medium ring-1 ring-inset ${status === s ? 'bg-brand-600 text-white ring-brand-600' : 'bg-white text-slate-600 ring-slate-200 hover:bg-slate-50'}`}>
            {s ? POSTING_LABEL[s] : 'All'}{s && counts[s] ? ` · ${counts[s]}` : ''}
          </button>
        ))}
        <div className="flex-1" />
        {can('integrations:operate') && <Button size="sm" variant="secondary" icon={RefreshCw} loading={collecting} onClick={() => notify.run(collect(connection._id), (d) => `${d.data.added} new movement group${d.data.added === 1 ? '' : 's'} found`)}>Look for new movements</Button>}
      </Toolbar>
      <ErrorNote error={error} />
      <Card padded={false}>
        <DataTable loading={isFetching && !data} rows={data?.data} onRowClick={(p) => setOpen(p._id)} empty="Nothing to post yet" emptyHint="Receipts, dispatches, adjustments and production recorded from now on appear here and go to Tally automatically."
          columns={[
            { key: 'occurredAt', header: 'Date', render: (p) => formatDate(p.occurredAt) },
            { key: 'reference', header: 'Document', render: (p) => p.reference?.number || '-' },
            { key: 'voucherType', header: 'Tally voucher' },
            { key: 'status', header: 'Status', render: (p) => <Badge tone={POSTING_TONE[p.status]}>{POSTING_LABEL[p.status]}</Badge> },
            { key: 'attempts', header: 'Tries', align: 'right' },
            { key: 'lastError', header: 'Detail', wrap: true, className: 'max-w-md text-xs text-slate-600', render: (p) => p.lastError || p.skippedReason || (p.postedAt ? `Posted ${formatDateTime(p.postedAt)}` : '') },
            { key: 'actions', header: '', align: 'right', render: (p) => can('integrations:operate') && (
              <div className="flex justify-end gap-1" onClick={(e) => e.stopPropagation()}>
                {['failed', 'dead', 'skipped'].includes(p.status) && p.code !== 'FROM_TALLY' && <Button size="sm" variant="secondary" icon={RotateCcw} onClick={() => notify.run(retry({ id: connection._id, postingId: p._id }), 'Queued again')}>Retry</Button>}
                {['pending', 'blocked', 'failed', 'dead'].includes(p.status) && <Button size="sm" variant="ghost" icon={SkipForward} onClick={() => doSkip(p)}>Skip</Button>}
              </div>
            ) },
          ]} />
        <Pagination pagination={data?.pagination} onPage={setPage} />
      </Card>
      {open && <PostingModal connectionId={connection._id} postingId={open} onClose={() => setOpen(null)} />}
    </>
  );
}

// Item mapping uses the shared table with Tally's endpoints and words.
const TALLY_MAPPING_HOOKS = { useMap: useTallyItemMapQuery, useExternal: useTallyItemsQuery, useSetLink: useSetTallyLinkMutation, useAutoMatch: useTallyAutoMatchMutation };
const TALLY_WORDS = { system: 'Tally', item: 'stock item', syncHint: 'Sync items now' };

function StockTab({ connection }) {
  const { can } = useSession();
  const notify = useNotify();
  const navigate = useNavigate();
  const { data, isFetching, error } = useTallyStockQuery(connection._id);
  const unit = connection.units.length === 1 ? String(connection.units[0]) : null;
  const { data: whs } = useWarehousesQuery({ unit: unit || undefined }, { skip: !unit });
  const warehouses = (whs?.data || []).filter((w) => w.active && String(w.unit?._id || w.unit) === unit);
  const [warehouse, setWarehouse] = useState('');
  const [makeCount, { isLoading }] = useTallyStockCountMutation();
  const cmp = data?.data;
  const target = warehouse || warehouses.find((w) => w.isDefault)?._id || '';
  const create = async () => {
    const res = await notify.run(makeCount({ id: connection._id, warehouse: target }), 'Stock count prepared - check it before applying');
    if (res) navigate(`/imports/${res.data._id}`);
  };
  return (
    <>
      <ErrorNote error={error} />
      {isFetching && !cmp ? <Spinner /> : (
        <>
          <Toolbar>
            <span className="text-sm text-slate-600">{cmp?.readAt ? <>Tally stock read {formatDateTime(cmp.readAt)}{cmp.company ? ` from ${cmp.company}` : ''}</> : 'Tally stock has not been read yet - use “Read stock now”.'}</span>
            {cmp && <><Badge tone="green">{cmp.counts.match} match</Badge><Badge tone="amber">{cmp.counts.different} different</Badge><Badge tone="gray">{cmp.counts.unmapped} not mapped</Badge></>}
            <div className="flex-1" />
            {can('imports:write') && unit && cmp?.counts.different > 0 && (
              <>
                {warehouses.length > 1 && (
                  <Select className="w-56" value={target} onChange={(e) => setWarehouse(e.target.value)} aria-label="Warehouse for the difference">
                    {warehouses.map((w) => <option key={w._id} value={w._id}>Differences into {w.code}</option>)}
                  </Select>
                )}
                <Button size="sm" icon={ClipboardList} loading={isLoading} onClick={create}>Make StockFlow match Tally…</Button>
              </>
            )}
          </Toolbar>
          <p className="mb-3 text-xs text-slate-500">
            Tally gives one closing figure for the whole company, so StockFlow’s figure here is the total over every warehouse of the linked units.
            “Make StockFlow match Tally” prepares a normal stock count (you review it before anything changes); the difference lands in the warehouse you pick. Stock brought in this way is never posted back to Tally.
            {!unit && ' Not available while this connection covers more than one unit.'}
          </p>
          <Card padded={false}>
            <DataTable rows={cmp?.rows} rowKey={(r) => r.tallyItem} empty="No stock figures from Tally yet" columns={[
              { key: 'tallyItem', header: 'Tally stock item' },
              { key: 'items', header: 'StockFlow item', render: (r) => (r.items.length
                ? <span className="inline-flex items-center gap-1.5">{r.items.map((i) => i.code).join(', ')}{r.unitDiffers && <Badge tone="amber">Units differ - left out of stock counts</Badge>}</span>
                : <Badge tone="gray">Not mapped</Badge>) },
              { key: 'tally', header: 'Tally', align: 'right', render: (r) => `${quantity(r.tally)} ${r.tallyUnit || ''}` },
              { key: 'stockflow', header: 'StockFlow', align: 'right', render: (r) => (r.stockflow === null ? '-' : `${quantity(r.stockflow)} ${r.items[0]?.uom || ''}`) },
              { key: 'difference', header: 'Difference', align: 'right', render: (r) => (r.difference === null ? '-' : <span className={r.difference ? 'font-medium text-amber-700' : 'text-emerald-700'}>{r.difference > 0 ? '+' : ''}{quantity(r.difference)}</span>) },
            ]} />
          </Card>
        </>
      )}
    </>
  );
}

function SettingsTab({ connection }) {
  const { can, units } = useSession();
  const notify = useNotify();
  const [update, { isLoading }] = useUpdateTallyMutation();
  const editable = can('integrations:manage');
  const { data: whs } = useWarehousesQuery({});
  const linked = new Set(connection.units.map(String));
  const warehouses = (whs?.data || []).filter((w) => linked.has(String(w.unit?._id || w.unit)));
  const godownNames = connection.settings?.tallyGodowns || [];
  const [form, setForm] = useState(() => ({
    voucherTypes: { ...(connection.settings?.voucherTypes || {}) },
    godowns: { ...(connection.settings?.godowns || {}) },
    defaultGodown: connection.settings?.defaultGodown || 'Main Location',
    postFrom: connection.postFrom ? new Date(connection.postFrom).toISOString().slice(0, 16) : '',
  }));
  const unitName = (id) => units.find((u) => u._id === String(id))?.code || '';
  const save = (e) => {
    e.preventDefault();
    const godowns = {};
    warehouses.forEach((w) => { godowns[w._id] = form.godowns[w._id] || ''; });
    notify.run(update({ id: connection._id, voucherTypes: form.voucherTypes, godowns, defaultGodown: form.defaultGodown, ...(form.postFrom && { postFrom: new Date(form.postFrom).toISOString() }) }), 'Tally settings saved');
  };
  const godownInput = (value, onChange, label) => (godownNames.length
    ? <Select value={value} onChange={onChange} disabled={!editable} aria-label={label}><option value="">Use the default godown</option>{godownNames.map((g) => <option key={g} value={g}>{g}</option>)}</Select>
    : <Input value={value} onChange={onChange} disabled={!editable} placeholder="Tally godown name" aria-label={label} />);
  return (
    <form onSubmit={save} className="grid gap-4 lg:grid-cols-2">
      <Card title="Warehouses → Tally godowns">
        <p className="mb-3 text-sm text-slate-500">Each StockFlow warehouse posts into one Tally godown. Moves between two warehouses that share a godown need no voucher.{!godownNames.length && ' Godown names appear here once the bridge has read them from Tally.'}</p>
        <div className="space-y-3">
          <Field label="Default godown" hint="For warehouses not listed below. Tally’s own default is “Main Location”.">
            {godownNames.length
              ? <Select value={form.defaultGodown} onChange={(e) => setForm({ ...form, defaultGodown: e.target.value })} disabled={!editable}>{[...new Set(['Main Location', ...godownNames])].map((g) => <option key={g} value={g}>{g}</option>)}</Select>
              : <Input value={form.defaultGodown} onChange={(e) => setForm({ ...form, defaultGodown: e.target.value })} disabled={!editable} />}
          </Field>
          {warehouses.map((w) => (
            <Field key={w._id} label={`${unitName(w.unit?._id || w.unit)} · ${w.code} · ${w.name}`}>
              {godownInput(form.godowns[w._id] || '', (e) => setForm({ ...form, godowns: { ...form.godowns, [w._id]: e.target.value } }), `Godown for ${w.code}`)}
            </Field>
          ))}
        </div>
      </Card>
      <div className="space-y-4">
        <Card title="Tally voucher types">
          <p className="mb-3 text-sm text-slate-500">Inventory-only vouchers: StockFlow posts quantities and cost, not accounts or GST. Use your own voucher type names if you created them in Tally.</p>
          <div className="space-y-3">
            {Object.keys(FAMILY_LABEL).map((f) => (
              <Field key={f} label={FAMILY_LABEL[f]}>
                <Input value={form.voucherTypes[f] || ''} onChange={(e) => setForm({ ...form, voucherTypes: { ...form.voucherTypes, [f]: e.target.value } })} disabled={!editable} required />
              </Field>
            ))}
          </div>
        </Card>
        <Card title="Which movements are posted">
          <Field label="Post movements recorded from" hint="Moving this earlier also posts older movements (each only once). Tally already has whatever happened before you connected - only move it back if that is not true.">
            <Input type="datetime-local" value={form.postFrom} onChange={(e) => setForm({ ...form, postFrom: e.target.value })} disabled={!editable} />
          </Field>
          <p className="mt-3 text-xs text-slate-500">Never posted: reservations, stock put on hold, and stock counts that were read from Tally.</p>
        </Card>
        {editable && <div className="flex justify-end"><Button type="submit" loading={isLoading}>Save settings</Button></div>}
      </div>
    </form>
  );
}

export default function TallyPage() {
  const { can } = useSession();
  const { data, isLoading, error } = useTallyConnectionsQuery(undefined, { pollingInterval: 30000 });
  const connections = useMemo(() => (data?.data || []).filter((c) => c.state !== 'disabled'), [data]);
  const [selected, setSelected] = useState('');
  const [tab, setTab] = useState('postings');
  const [connecting, setConnecting] = useState(false);
  const connection = connections.find((c) => c._id === selected) || connections[0];

  return (
    <div>
      <PageHeader title="Tally" description="Every stock movement in StockFlow reaches TallyPrime as an inventory voucher, through the Tally Bridge on the PC that runs Tally.">
        {connections.length > 1 && (
          <Select className="w-64" value={connection?._id || ''} onChange={(e) => setSelected(e.target.value)} aria-label="Tally connection">
            {connections.map((c) => <option key={c._id} value={c._id}>{c.name}{c.external?.account ? ` · ${c.external.account}` : ''}</option>)}
          </Select>
        )}
        {can('integrations:manage') && <Button icon={Plug} onClick={() => setConnecting(true)}>{connections.length ? 'Connect another' : 'Connect Tally'}</Button>}
      </PageHeader>
      <ErrorNote error={error} />
      {isLoading ? <Spinner /> : !connection ? (
        <>
          <PendingBanner connection={{ pendingExternalConfiguration: true }} />
          <Card>
            <EmptyState icon={Plug} title="Tally is not connected">
              <p className="mx-auto max-w-xl">Connect a Tally company to post receipts, dispatches, adjustments and production to Tally automatically, and to compare Tally’s stock with StockFlow’s. Tally’s port stays closed to the internet: a small bridge program on that PC connects out to StockFlow.</p>
              {!can('integrations:manage') && <p className="mt-2">Ask an admin to connect it.</p>}
            </EmptyState>
          </Card>
        </>
      ) : (
        <div className="space-y-4">
          <PendingBanner connection={connection} />
          <StatusCard connection={connection} />
          <Tabs value={tab} onChange={setTab} tabs={[
            { value: 'postings', label: 'Postings' },
            { value: 'mapping', label: 'Item mapping' },
            { value: 'stock', label: 'Stock vs Tally' },
            { value: 'settings', label: 'Settings' },
            { value: 'history', label: 'Sync history' },
          ]} />
          {tab === 'postings' && <PostingsTab connection={connection} />}
          {tab === 'mapping' && <ItemMapping connection={connection} hooks={TALLY_MAPPING_HOOKS} words={TALLY_WORDS} showUnits />}
          {tab === 'stock' && <StockTab connection={connection} />}
          {tab === 'settings' && <SettingsTab key={connection._id + connection.updatedAt} connection={connection} />}
          {tab === 'history' && <SyncHistory connectionId={connection._id} systemName="Bridge" />}
        </div>
      )}
      {connecting && <ConnectModal onClose={() => setConnecting(false)} onCreated={setSelected} />}
    </div>
  );
}
