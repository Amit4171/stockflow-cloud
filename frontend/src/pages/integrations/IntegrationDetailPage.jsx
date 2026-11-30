// One API connection (Shopify, Amazon, Flipkart, WhatsApp): its health, the
// sync tasks with their last results and "run now" buttons, item mapping,
// incoming webhooks, background jobs, credentials, settings and history.
// Tally has its own screen (TallyPage) because it works through a bridge.

import { useState } from 'react';
import { Link, Navigate, useNavigate, useParams } from 'react-router';
import {
  ArrowLeft, Boxes, Copy, ExternalLink, KeyRound, Pause, Play, Plug, RefreshCw, RotateCcw, ShoppingBag, Trash2,
} from 'lucide-react';
import { useSession } from '../../hooks/useSession';
import { useNotify } from '../../hooks/useNotify';
import { useOAuthOutcome } from '../../hooks/useOAuthOutcome';
import {
  useIntegrationAutoMatchMutation, useIntegrationExternalItemsQuery, useIntegrationItemMapQuery, useIntegrationJobsQuery,
  useIntegrationProvidersQuery, useIntegrationQuery, useIntegrationWebhooksQuery, useRemoveIntegrationMutation,
  useRetryIntegrationWebhookMutation, useRotateWebhookKeyMutation, useRunIntegrationMutation, useSetIntegrationCredentialsMutation, useStartIntegrationOAuthMutation,
  useSetIntegrationLinkMutation, useUpdateIntegrationMutation,
} from '../../features/integrations/integrationsApi';
import { useWarehousesQuery } from '../../features/warehouses/warehousesApi';
import { Badge, Button, Card, ErrorNote, Field, Input, PageHeader, Select, Spinner, Tabs } from '../../components/ui';
import DataTable, { Pagination } from '../../components/common/DataTable';
import ItemMapping from '../../components/integrations/ItemMapping';
import SyncHistory from '../../components/integrations/SyncHistory';
import SimulatorPanel from '../../components/integrations/SimulatorPanel';
import {
  WhatsAppAutomationsCard, WhatsAppMessagesTab, WhatsAppTemplatesTab, WhatsAppWebhookSetup,
} from '../../components/integrations/WhatsAppPanels';
import { MODE, ModeBadge, PendingBanner, PendingBadge, StateBadge } from '../../components/integrations/ConnectionStatus';
import { formatDateTime, humanize } from '../../utils/format';

const TASK = {
  test: { label: 'Connection test', button: 'Test connection', icon: Plug },
  items: { label: 'Item list', button: 'Sync items', icon: Boxes },
  stock_push: { label: 'Stock updates', button: 'Send stock now', icon: RefreshCw },
  orders: { label: 'Orders', button: 'Fetch orders', icon: ShoppingBag },
};
const JOB_TONE = { queued: 'blue', running: 'violet', succeeded: 'green', failed: 'amber', dead: 'red' };
const INBOX_TONE = { received: 'blue', processed: 'green', ignored: 'gray', failed: 'red' };
const MAPPING_HOOKS = { useMap: useIntegrationItemMapQuery, useExternal: useIntegrationExternalItemsQuery, useSetLink: useSetIntegrationLinkMutation, useAutoMatch: useIntegrationAutoMatchMutation };

function useRun(connection) {
  const [run, { isLoading, originalArgs }] = useRunIntegrationMutation();
  const notify = useNotify();
  return {
    busy: isLoading ? originalArgs?.task : null,
    start: (task, force) => notify.run(run({ id: connection._id, task, force }), (d) => d.data.message || 'Done'),
  };
}

function StatusCard({ connection, provider }) {
  const { can } = useSession();
  const notify = useNotify();
  const [update] = useUpdateIntegrationMutation();
  const { busy, start } = useRun(connection);
  const tasks = ['test', ...provider.capabilities.filter((c) => TASK[c])];
  const settings = connection.settings || {};
  const ready = connection.configuration?.ready;
  const toggle = (key, label) => notify.run(update({ id: connection._id, settings: { [key]: settings[key] === false } }), settings[key] === false ? `${label} switched on` : `${label} switched off`);
  return (
    <Card title={<span className="flex flex-wrap items-center gap-2">{connection.name} <StateBadge state={connection.state} /><ModeBadge mode={connection.mode} /><PendingBadge connection={connection} /></span>}>
      <div className="grid gap-4 text-sm sm:grid-cols-2 lg:grid-cols-4">
        <div>
          <div className="text-xs text-slate-500">{provider.accountLabel || 'Account'}</div>
          <div className="mt-1 font-medium text-slate-800">{connection.external?.account || (connection.mode === 'simulated' ? 'Simulator' : 'Not set')}</div>
        </div>
        <div>
          <div className="text-xs text-slate-500">Last success</div>
          <div className="mt-1 text-slate-800">{formatDateTime(connection.health?.lastSuccessAt)}</div>
        </div>
        <div>
          <div className="text-xs text-slate-500">Last heard from {provider.label}</div>
          <div className="mt-1 text-slate-800">{formatDateTime(connection.health?.lastSeenAt)}</div>
        </div>
        <div>
          <div className="text-xs text-slate-500">Last problem</div>
          {connection.health?.lastError
            ? <div className="mt-1 text-rose-600" title={connection.health.lastError}>{formatDateTime(connection.health.lastErrorAt)} · {connection.health.lastError}</div>
            : <div className="mt-1 text-slate-800">None</div>}
        </div>
      </div>
      {!ready && (
        <div className="mt-4 rounded-lg bg-slate-50 px-3 py-2 text-sm text-slate-700">
          <b>Still needed before it can run:</b> {connection.configuration?.missing.join(', ')}. Add them under <i>Credentials</i> and <i>Settings</i>.
        </div>
      )}
      {!connection.enabled && (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-lg bg-slate-50 px-3 py-2 text-sm text-slate-700">
          <span>This connection is switched off. Nothing is sent or taken in; its history is kept.</span>
          {can('integrations:manage') && <Button size="sm" variant="secondary" icon={Play} onClick={() => notify.run(update({ id: connection._id, enabled: true }), 'Switched on again')}>Switch on again</Button>}
        </div>
      )}
      {can('integrations:operate') && connection.enabled && (
        <div className="mt-4 flex flex-wrap gap-2 border-t border-slate-100 pt-4">
          {tasks.map((t) => {
            const T = TASK[t];
            return <Button key={t} size="sm" variant="secondary" icon={T.icon} loading={busy === t} disabled={!ready || !connection.enabled} onClick={() => start(t)}>{T.button}</Button>;
          })}
          {can('integrations:manage') && provider.capabilities.includes('stock_push') && (
            <Button size="sm" variant="ghost" icon={settings.stockPushEnabled === false ? Play : Pause} onClick={() => toggle('stockPushEnabled', 'Stock updates')}>
              {settings.stockPushEnabled === false ? 'Switch on stock updates' : 'Pause stock updates'}
            </Button>
          )}
          {can('integrations:manage') && provider.capabilities.includes('orders') && (
            <Button size="sm" variant="ghost" icon={settings.orderImportEnabled === false ? Play : Pause} onClick={() => toggle('orderImportEnabled', 'Order import')}>
              {settings.orderImportEnabled === false ? 'Switch on order import' : 'Pause order import'}
            </Button>
          )}
        </div>
      )}
    </Card>
  );
}

function OverviewTab({ connection, provider }) {
  const { can } = useSession();
  const { busy, start } = useRun(connection);
  const notify = useNotify();
  const [rotate] = useRotateWebhookKeyMutation();
  const tasks = ['test', ...provider.capabilities.filter((c) => TASK[c])];
  const sync = connection.sync || {};
  const schedule = { ...(provider.schedule || {}), ...(connection.settings?.schedule || {}) };
  const copy = (text) => navigator.clipboard?.writeText(text).then(() => notify.success('Copied'), () => notify.error('Copy did not work - select the text instead'));
  return (
    <div className="space-y-4">
      <Card title="Sync tasks" padded={false}>
        <DataTable rows={tasks.map((t) => ({ task: t, ...(sync[t] || {}) }))} rowKey={(r) => r.task} columns={[
          { key: 'task', header: 'Task', render: (r) => <span className="font-medium text-slate-800">{TASK[r.task].label}</span> },
          { key: 'every', header: 'Runs', render: (r) => (r.task === 'test' ? 'On set-up' : schedule[r.task] ? `Every ${schedule[r.task]} min` : 'Only when asked') },
          { key: 'lastRunAt', header: 'Last run', render: (r) => (r.running ? <Badge tone="violet">Running</Badge> : formatDateTime(r.lastRunAt)) },
          { key: 'result', header: 'Result', wrap: true, className: 'max-w-md', render: (r) => (r.lastError && (!r.lastOkAt || new Date(r.lastErrorAt) > new Date(r.lastOkAt))
            ? <span className="text-rose-600">{r.lastError}</span>
            : <span className="text-slate-700">{r.lastMessage || '-'}</span>) },
          { key: 'run', header: '', align: 'right', render: (r) => can('integrations:operate') && r.task === 'stock_push' && (
            <Button size="sm" variant="ghost" loading={busy === 'stock_push'} disabled={!connection.configuration?.ready} onClick={() => start('stock_push', true)} title="Send every mapped item again, even if unchanged">Resend all</Button>
          ) },
        ]} />
      </Card>
      {provider.capabilities.includes('webhooks') && connection.webhookUrl && (
        <Card title="Webhook address" action={can('integrations:manage') && <Button size="sm" variant="ghost" icon={RotateCcw} onClick={() => window.confirm('Make a new address? The old one stops working at once and the provider must be given the new one.') && notify.run(rotate(connection._id), 'New webhook address made')}>New address</Button>}>
          <p className="mb-2 text-sm text-slate-600">{provider.label} sends {provider.capabilities.includes('messages') ? 'delivery and read receipts and replies' : 'orders and changes'} here the moment they happen. Every delivery must carry {provider.label}’s signature; anything else is refused.</p>
          <div className="flex items-center gap-2">
            <code className="flex-1 break-all rounded bg-slate-100 px-2 py-1.5 text-xs" data-testid="webhook-url">{connection.webhookUrl}</code>
            <Button size="sm" variant="secondary" icon={Copy} onClick={() => copy(connection.webhookUrl)}>Copy</Button>
          </div>
          <WhatsAppWebhookSetup connection={connection} />
        </Card>
      )}
      {provider.capabilities.includes('messages') && <WhatsAppAutomationsCard connection={connection} />}
      {provider.simulator && connection.mode === 'simulated' && <SimulatorPanel connection={connection} provider={provider} />}
      <Card title={`What a live ${provider.label} connection needs`}>
        <ul className="list-disc space-y-1 pl-5 text-sm text-slate-700">
          {provider.liveRequirements.map((r) => <li key={r}>{r}</li>)}
        </ul>
        {provider.docs && <p className="mt-2 text-xs text-slate-500">Full set-up guide: <code>{provider.docs}</code></p>}
      </Card>
    </div>
  );
}

// Flipkart's refresh token lasts 180 days; reconnecting in the last three
// weeks renews it. Shown on the status card and the Credentials tab.
const RENEW_WINDOW_DAYS = 21;
function daysLeft(date) {
  return date ? Math.floor((new Date(date).getTime() - Date.now()) / 86400000) : null;
}
function ReconnectNote({ connection, provider }) {
  const left = daysLeft(connection.oauth?.refreshExpiresAt);
  if (left === null || left > RENEW_WINDOW_DAYS) return null;
  const tone = left < 0 ? 'border-rose-200 bg-rose-50 text-rose-800' : 'border-amber-200 bg-amber-50 text-amber-800';
  const how = <>An admin presses <b>Connect again</b> under <i>Credentials</i> and approves StockFlow on {provider.label}</>;
  return (
    <div className={`rounded-lg border px-4 py-3 text-sm ${tone}`}>
      {left < 0
        ? <>{provider.label}'s approval ran out on {formatDateTime(connection.oauth.refreshExpiresAt)}, so syncing has stopped. {how} to start again.</>
        : <>{provider.label}'s approval runs out in {left} day{left === 1 ? '' : 's'} ({formatDateTime(connection.oauth.refreshExpiresAt)}). {how} to renew it.</>}
    </div>
  );
}

// "Connect with Shopify / Amazon / Flipkart": the seller approves StockFlow
// on the provider's own site; no keys to copy.
function ConnectCard({ connection, provider }) {
  const { can } = useSession();
  const notify = useNotify();
  const [start, { isLoading }] = useStartIntegrationOAuthMutation();
  if (!provider.oauth || connection.mode === 'simulated') return null;
  const available = provider.oauth.availableIn.includes(connection.mode);
  const connected = connection.oauth?.connectedAt;
  const go = async () => {
    const out = await notify.run(start(connection._id));
    if (out?.data?.url) window.location.assign(out.data.url);
  };
  return (
    <Card title={provider.oauth.label}>
      {available ? (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="max-w-2xl text-sm text-slate-600">
            {connected
              ? <>Connected through {provider.label} on {formatDateTime(connected)}{connection.oauth.refreshExpiresAt && <> - approval valid until {formatDateTime(connection.oauth.refreshExpiresAt)}</>}. Connect again to renew the approval or switch to another account.</>
              : <>The quickest way: you sign in to {provider.label}, approve StockFlow Cloud, and come straight back here. Nothing to copy or paste.</>}
          </p>
          {can('integrations:manage') && (
            <Button icon={ExternalLink} variant={connected ? 'secondary' : 'primary'} loading={isLoading} disabled={!connection.enabled} onClick={go}>
              {connected ? 'Connect again' : provider.oauth.label}
            </Button>
          )}
        </div>
      ) : (
        <p className="text-sm text-slate-600">{provider.oauth.label} is not set up on this StockFlow server yet (Pending External Configuration). Until it is, use your own app&apos;s keys below.</p>
      )}
    </Card>
  );
}

function CredentialsTab({ connection, provider }) {
  const { can } = useSession();
  const notify = useNotify();
  const [save, { isLoading }] = useSetIntegrationCredentialsMutation();
  const [values, setValues] = useState({});
  const fields = provider.credentialFields;
  const submit = async (e) => {
    e.preventDefault();
    const filled = Object.fromEntries(Object.entries(values).filter(([, v]) => v !== ''));
    if (!Object.keys(filled).length) return notify.error('Type at least one new value');
    const ok = await notify.run(save({ id: connection._id, values: filled }), (d) => (d.data.testQueued ? 'Saved - testing the connection now' : 'Saved'));
    if (ok) setValues({});
  };
  const clear = (key, label) => window.confirm(`Delete the saved ${label}?`) && notify.run(save({ id: connection._id, values: { [key]: '' } }), `${label} deleted`);
  if (!fields.length) return <Card><p className="text-sm text-slate-600">{provider.label} needs no credentials.</p></Card>;
  return (
    <div className="space-y-4">
    <ConnectCard connection={connection} provider={provider} />
    <Card title={provider.oauth && connection.mode !== 'simulated' ? 'Or use your own app' : 'Credentials'}>
      <p className="mb-4 text-sm text-slate-600">Values are encrypted before they are stored and are never shown again - only the last few characters, so you can tell which one is saved. To change one, type the new value.</p>
      <form onSubmit={submit} className="space-y-4">
        {fields.map((f) => {
          const saved = connection.credentials?.[f.key];
          const required = f.requiredIn?.includes(connection.mode);
          return (
            <Field key={f.key} label={<span>{f.label}{required && <span className="text-rose-600"> *</span>}{f.requiredIn?.length > 0 && <span className="ml-2 text-xs font-normal text-slate-500">needed for {f.requiredIn.map((m) => MODE[m]?.label || m).join(' and ')}</span>}</span>} hint={f.help}>
              <div className="flex items-center gap-2">
                <Input type={f.secret === false ? 'text' : 'password'} autoComplete="off" value={values[f.key] || ''} disabled={!can('integrations:manage')}
                  onChange={(e) => setValues({ ...values, [f.key]: e.target.value })} placeholder={saved?.set ? `Saved (${saved.preview})` : 'Not set'} aria-label={f.label} />
                {saved?.set && can('integrations:manage') && <Button size="sm" variant="ghost" icon={Trash2} onClick={() => clear(f.key, f.label)}>Delete</Button>}
              </div>
            </Field>
          );
        })}
        {can('integrations:manage') && <div className="flex justify-end"><Button type="submit" icon={KeyRound} loading={isLoading}>Save credentials</Button></div>}
      </form>
    </Card>
    </div>
  );
}

function SettingsTab({ connection, provider }) {
  const { can, units } = useSession();
  const notify = useNotify();
  const navigate = useNavigate();
  const [update, { isLoading }] = useUpdateIntegrationMutation();
  const [remove] = useRemoveIntegrationMutation();
  const s = connection.settings || {};
  const [form, setForm] = useState({
    name: connection.name,
    mode: connection.mode,
    account: connection.external?.account || '',
    units: (connection.units || []).map((u) => String(u._id || u)),
    settings: Object.fromEntries(provider.settingsFields.map((f) => [f.key, s[f.key] ?? ''])),
    schedule: Object.fromEntries(['items', 'stock_push', 'orders'].filter((t) => provider.capabilities.includes(t)).map((t) => [t, s.schedule?.[t] ?? provider.schedule?.[t] ?? 0])),
    orderUnit: s.orderUnit || '',
    orderWarehouse: s.orderWarehouse || '',
  });
  const orderUnit = form.orderUnit || form.units[0];
  const { data: wh } = useWarehousesQuery({ unit: orderUnit }, { skip: !orderUnit || !provider.capabilities.includes('orders') });
  const warehouses = (wh?.data || []).filter((w) => w.active && String(w.unit?._id || w.unit) === String(orderUnit));
  const editable = can('integrations:manage');
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });
  const toggleUnit = (id) => setForm((f) => ({ ...f, units: f.units.includes(id) ? f.units.filter((u) => u !== id) : [...f.units, id] }));

  const submit = async (e) => {
    e.preventDefault();
    const modeChanged = form.mode !== connection.mode;
    const accountChanged = form.account !== (connection.external?.account || '');
    if ((modeChanged || accountChanged) && !window.confirm('Changing the mode or account starts this connection afresh: its item list, mapping and order position are cleared. Continue?')) return;
    const settings = { ...form.settings, schedule: Object.fromEntries(Object.entries(form.schedule).map(([k, v]) => [k, Number(v)])) };
    if (provider.capabilities.includes('orders')) Object.assign(settings, { orderUnit: form.orderUnit || null, orderWarehouse: form.orderWarehouse || null });
    for (const f of provider.settingsFields) {
      if (f.type === 'number' && settings[f.key] !== '') settings[f.key] = Number(settings[f.key]);
      if (settings[f.key] === '') settings[f.key] = null;
    }
    await notify.run(update({ id: connection._id, name: form.name, units: form.units, ...(modeChanged && { mode: form.mode }), ...(accountChanged && { account: form.account }), settings }), 'Settings saved');
  };
  const disconnect = async () => {
    if (!window.confirm(`Disconnect "${connection.name}"? Credentials, the item list and mapping are deleted. Orders already taken in and the sync history stay.`)) return;
    if (await notify.run(remove(connection._id), 'Disconnected')) navigate('/integrations');
  };

  return (
    <form onSubmit={submit} className="space-y-4">
      <Card title="Connection">
        <div className="grid gap-4 md:grid-cols-2">
          <Field label="Name"><Input value={form.name} onChange={set('name')} maxLength={80} disabled={!editable} /></Field>
          <Field label="Mode" hint={MODE[form.mode]?.hint}>
            <Select value={form.mode} onChange={set('mode')} disabled={!editable}>
              {provider.modes.map((m) => <option key={m} value={m}>{MODE[m]?.label || m}</option>)}
            </Select>
          </Field>
          {provider.accountLabel && (
            <Field label={provider.accountLabel} hint={form.mode === 'simulated' ? 'Not needed in Simulated mode' : undefined}>
              <Input value={form.account} onChange={set('account')} maxLength={160} disabled={!editable} />
            </Field>
          )}
          <Field label="Business units it sells from">
            <div className="space-y-1.5 rounded-lg border border-slate-200 p-3">
              {units.map((u) => (
                <label key={u._id} className="flex items-center gap-2 text-sm">
                  <input type="checkbox" checked={form.units.includes(String(u._id))} onChange={() => toggleUnit(String(u._id))} disabled={!editable} />
                  <span>{u.code} · {u.name}</span>
                </label>
              ))}
            </div>
          </Field>
        </div>
      </Card>
      {(provider.settingsFields.length > 0 || provider.capabilities.includes('orders')) && (
        <Card title={`${provider.label} settings`}>
          <div className="grid gap-4 md:grid-cols-2">
            {provider.settingsFields.map((f) => (
              <Field key={f.key} label={f.label} hint={f.help}>
                {f.type === 'select' ? (
                  <Select value={form.settings[f.key] ?? ''} disabled={!editable} onChange={(e) => setForm({ ...form, settings: { ...form.settings, [f.key]: e.target.value } })}>
                    <option value="">Default</option>
                    {f.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                  </Select>
                ) : f.type === 'boolean' ? (
                  <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={Boolean(form.settings[f.key])} disabled={!editable} onChange={(e) => setForm({ ...form, settings: { ...form.settings, [f.key]: e.target.checked } })} /> Yes</label>
                ) : (
                  <Input type={f.type === 'number' ? 'number' : 'text'} value={form.settings[f.key] ?? ''} disabled={!editable} onChange={(e) => setForm({ ...form, settings: { ...form.settings, [f.key]: e.target.value } })} />
                )}
              </Field>
            ))}
            {provider.capabilities.includes('orders') && (
              <>
                <Field label="Orders go to unit" hint="Their stock is reserved here">
                  <Select value={form.orderUnit} onChange={(e) => setForm({ ...form, orderUnit: e.target.value, orderWarehouse: '' })} disabled={!editable}>
                    <option value="">First unit of the connection</option>
                    {units.filter((u) => form.units.includes(String(u._id))).map((u) => <option key={u._id} value={u._id}>{u.code} · {u.name}</option>)}
                  </Select>
                </Field>
                <Field label="Orders ship from warehouse">
                  <Select value={form.orderWarehouse} onChange={set('orderWarehouse')} disabled={!editable}>
                    <option value="">Unit’s default warehouse</option>
                    {warehouses.map((w) => <option key={w._id} value={w._id}>{w.code} · {w.name}</option>)}
                  </Select>
                </Field>
              </>
            )}
          </div>
        </Card>
      )}
      {Object.keys(form.schedule).length > 0 && (
        <Card title="Automatic runs">
          <p className="mb-3 text-sm text-slate-600">Minutes between runs; 0 means only when someone presses the button. Stock updates are also sent within about 15 seconds of any stock change.</p>
          <div className="grid gap-4 sm:grid-cols-3">
            {Object.entries(form.schedule).map(([t, v]) => (
              <Field key={t} label={TASK[t].label}>
                <Input type="number" min="0" max="10080" value={v} disabled={!editable} onChange={(e) => setForm({ ...form, schedule: { ...form.schedule, [t]: e.target.value } })} />
              </Field>
            ))}
          </div>
        </Card>
      )}
      {editable && (
        <div className="flex justify-between">
          <Button variant="ghost" icon={Trash2} onClick={disconnect}>Disconnect</Button>
          <Button type="submit" loading={isLoading}>Save settings</Button>
        </div>
      )}
    </form>
  );
}

function WebhooksTab({ connection }) {
  const { can } = useSession();
  const notify = useNotify();
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState('');
  const { data, isFetching, error } = useIntegrationWebhooksQuery({ id: connection._id, page, status, limit: 25 }, { pollingInterval: 15000 });
  const [retry] = useRetryIntegrationWebhookMutation();
  return (
    <>
      <div className="mb-4 flex gap-2">
        <Select className="w-44" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }} aria-label="Event filter">
          <option value="">All events</option>
          <option value="failed">Failed</option>
          <option value="processed">Processed</option>
          <option value="ignored">Ignored</option>
          <option value="received">Waiting</option>
        </Select>
      </div>
      <ErrorNote error={error} />
      <Card padded={false}>
        <DataTable loading={isFetching && !data} rows={data?.data} empty="No events received yet" emptyHint="Events appear here the moment the provider sends them." columns={[
          { key: 'receivedAt', header: 'Received', render: (e) => formatDateTime(e.receivedAt) },
          { key: 'topic', header: 'Event', render: (e) => e.topic || '-' },
          { key: 'status', header: 'Status', render: (e) => <Badge tone={INBOX_TONE[e.status]}>{humanize(e.status)}</Badge> },
          { key: 'attempts', header: 'Tries', align: 'right' },
          { key: 'detail', header: 'Detail', wrap: true, className: 'max-w-md text-xs text-slate-600', render: (e) => e.error || [...(e.result?.orders || []).map((o) => `${o.externalOrderId}: ${humanize(o.outcome)}`), ...Object.entries(e.result?.custom || {}).map(([k, v]) => `${humanize(k.replace(/([A-Z])/g, ' $1'))}: ${v}`)].join(', ') },
          { key: 'actions', header: '', align: 'right', render: (e) => can('integrations:operate') && e.status === 'failed' && <Button size="sm" variant="secondary" icon={RotateCcw} onClick={() => notify.run(retry({ id: connection._id, inboxId: e._id }), 'Queued again')}>Retry</Button> },
        ]} />
        <Pagination pagination={data?.pagination} onPage={setPage} />
      </Card>
    </>
  );
}

function JobsTab({ connection }) {
  const { data, isFetching, error } = useIntegrationJobsQuery(connection._id, { pollingInterval: 10000 });
  return (
    <>
      <p className="mb-3 text-sm text-slate-600">Background runs of this connection. Failed runs are retried by themselves with growing waits (30 s, 1 min, 2 min … up to an hour); bad credentials are not retried until they are fixed.</p>
      <ErrorNote error={error} />
      <Card padded={false}>
        <DataTable loading={isFetching && !data} rows={data?.data} empty="No background runs yet" columns={[
          { key: 'createdAt', header: 'Queued', render: (j) => formatDateTime(j.createdAt) },
          { key: 'task', header: 'Task', render: (j) => TASK[j.task]?.label || humanize(j.task) },
          { key: 'trigger', header: 'Why', render: (j) => humanize(j.trigger || '') },
          { key: 'state', header: 'State', render: (j) => <Badge tone={JOB_TONE[j.state]}>{humanize(j.state)}</Badge> },
          { key: 'attempts', header: 'Tries', align: 'right', render: (j) => `${j.attempts}/${j.maxAttempts}` },
          { key: 'detail', header: 'Detail', wrap: true, className: 'max-w-md text-xs text-slate-600', render: (j) => j.lastError || j.result?.message || (j.state === 'failed' ? `Next try ${formatDateTime(j.runAt)}` : '') },
        ]} />
      </Card>
    </>
  );
}

export default function IntegrationDetailPage() {
  const { id } = useParams();
  const { data, isLoading, error } = useIntegrationQuery(id, { pollingInterval: 15000 });
  const { data: prov } = useIntegrationProvidersQuery();
  const oauthOutcome = useOAuthOutcome();
  const [tab, setTab] = useState(oauthOutcome ? 'credentials' : 'overview');
  const connection = data?.data;
  const provider = prov?.data.find((p) => p.id === connection?.provider);

  if (connection?.provider === 'tally') return <Navigate to="/integrations/tally" replace />;
  return (
    <div>
      <Link to="/integrations" className="mb-2 inline-flex items-center gap-1 text-sm text-slate-500 hover:text-slate-700"><ArrowLeft className="h-4 w-4" /> All integrations</Link>
      <PageHeader title={provider ? `${provider.label}` : 'Connection'} description={provider?.description} />
      <ErrorNote error={error} />
      {isLoading || (connection && !provider) ? <Spinner /> : connection && (
        <div className="space-y-4">
          <PendingBanner connection={connection} providerLabel={provider.label} />
          <ReconnectNote connection={connection} provider={provider} />
          <StatusCard connection={connection} provider={provider} />
          <Tabs value={tab} onChange={setTab} tabs={[
            { value: 'overview', label: 'Overview' },
            ...(provider.capabilities.includes('messages') ? [{ value: 'messages', label: 'Messages' }, { value: 'templates', label: 'Templates' }] : []),
            ...(provider.capabilities.includes('items') ? [{ value: 'mapping', label: 'Item mapping' }] : []),
            ...(provider.capabilities.includes('webhooks') ? [{ value: 'webhooks', label: 'Events' }] : []),
            { value: 'jobs', label: 'Background runs' },
            { value: 'credentials', label: 'Credentials' },
            { value: 'settings', label: 'Settings' },
            { value: 'history', label: 'Sync history' },
          ]} />
          {tab === 'overview' && <OverviewTab connection={connection} provider={provider} />}
          {tab === 'mapping' && <ItemMapping connection={connection} hooks={MAPPING_HOOKS} words={{ system: provider.label, item: 'listing', syncHint: 'Sync items' }} showPush={provider.capabilities.includes('stock_push')} />}
          {tab === 'messages' && <WhatsAppMessagesTab connection={connection} />}
          {tab === 'templates' && <WhatsAppTemplatesTab connection={connection} />}
          {tab === 'webhooks' && <WebhooksTab connection={connection} />}
          {tab === 'jobs' && <JobsTab connection={connection} />}
          {tab === 'credentials' && <CredentialsTab key={connection._id} connection={connection} provider={provider} />}
          {tab === 'settings' && <SettingsTab key={connection._id} connection={connection} provider={provider} />}
          {tab === 'history' && <SyncHistory connectionId={connection._id} systemName="Automatic" />}
        </div>
      )}
    </div>
  );
}
