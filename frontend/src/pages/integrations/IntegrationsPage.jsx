// The Integration Control Centre: every connection the company has (Tally,
// sales channels, WhatsApp) with its health at a glance, and the list of
// connectors that can be added.

import { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { ArrowRight, Plug, PlugZap, Webhook } from 'lucide-react';
import { useSession } from '../../hooks/useSession';
import { useNotify } from '../../hooks/useNotify';
import { useOAuthOutcome } from '../../hooks/useOAuthOutcome';
import { useCreateIntegrationMutation, useIntegrationOverviewQuery, useIntegrationProvidersQuery } from '../../features/integrations/integrationsApi';
import { Badge, Button, Card, EmptyState, ErrorNote, Field, Input, PageHeader, Select, Spinner } from '../../components/ui';
import Modal from '../../components/common/Modal';
import { MODE, ModeBadge, PendingBadge, STATE, StateBadge } from '../../components/integrations/ConnectionStatus';
import { formatDateTime, humanize } from '../../utils/format';

const CATEGORY = { accounting: 'Accounting', storefront: 'Online store', marketplace: 'Marketplace', messaging: 'Messaging' };
const CAPABILITY = { items: 'Item list', stock_push: 'Stock updates', orders: 'Orders', messages: 'Messages', webhooks: 'Instant events' };

const screenOf = (c) => (c.provider === 'tally' ? '/integrations/tally' : `/integrations/${c._id}`);

function AddModal({ providers, initial, onClose }) {
  const { units } = useSession();
  const navigate = useNavigate();
  const notify = useNotify();
  const apiProviders = providers.filter((p) => p.kind === 'api');
  const [form, setForm] = useState(() => {
    const p = apiProviders.find((x) => x.id === initial) || apiProviders[0];
    return { provider: p?.id || '', name: p?.label || '', mode: p?.modes[0] || 'simulated', units: units.length === 1 ? [units[0]._id] : [] };
  });
  const provider = apiProviders.find((p) => p.id === form.provider);
  const [create, { isLoading }] = useCreateIntegrationMutation();
  const toggle = (id) => setForm((f) => ({ ...f, units: f.units.includes(id) ? f.units.filter((u) => u !== id) : [...f.units, id] }));
  const submit = async (e) => {
    e.preventDefault();
    if (!form.units.length) return notify.error('Pick at least one business unit');
    const res = await notify.run(create(form), (d) => (d.data.testQueued ? 'Connection created - testing it now' : 'Connection created - add the credentials next'));
    if (res) navigate(`/integrations/${res.data._id}`);
  };
  if (!apiProviders.length) return null;
  return (
    <Modal open onClose={onClose} title="Add a connection" subtitle="Start in Simulated mode to try everything without a real account">
      <form onSubmit={submit} className="space-y-4">
        <Field label="Connector">
          <Select value={form.provider} onChange={(e) => { const p = apiProviders.find((x) => x.id === e.target.value); setForm({ ...form, provider: p.id, name: p.label, mode: p.modes[0] }); }}>
            {apiProviders.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
          </Select>
        </Field>
        <Field label="Name" hint="For you, e.g. the shop or seller account">
          <Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} maxLength={80} required />
        </Field>
        <Field label="Mode" hint={MODE[form.mode]?.hint}>
          <Select value={form.mode} onChange={(e) => setForm({ ...form, mode: e.target.value })}>
            {provider?.modes.map((m) => <option key={m} value={m}>{MODE[m]?.label || m}</option>)}
          </Select>
        </Field>
        <Field label="Business units it sells from" hint="Stock of these units is offered to the channel; orders come into the first one unless you choose another in Settings.">
          <div className="space-y-1.5 rounded-lg border border-slate-200 p-3">
            {units.map((u) => (
              <label key={u._id} className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={form.units.includes(u._id)} onChange={() => toggle(u._id)} />
                <span>{u.code} · {u.name}</span>
              </label>
            ))}
          </div>
        </Field>
        {form.mode === 'live' && <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">A live connection starts with stock updates and order import switched off. Switch them on in Settings once the item mapping is checked.</p>}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" loading={isLoading} icon={Plug}>Create connection</Button>
        </div>
      </form>
    </Modal>
  );
}

function ConnectionCard({ c, label }) {
  const s = c.stats || {};
  const problems = [
    s.pushErrors && `${s.pushErrors} stock update${s.pushErrors === 1 ? '' : 's'} refused`,
    s.failedWebhooks && `${s.failedWebhooks} event${s.failedWebhooks === 1 ? '' : 's'} failed`,
    s.problems24h && `${s.problems24h} problem${s.problems24h === 1 ? '' : 's'} in 24 h`,
  ].filter(Boolean);
  return (
    <Link to={screenOf(c)} className="block rounded-xl border border-slate-200 bg-white p-4 shadow-sm transition hover:border-brand-300 hover:shadow" data-testid="connection-card">
      <div className="flex items-start justify-between gap-2">
        <div>
          <div className="text-xs font-medium uppercase tracking-wide text-slate-500">{label}</div>
          <div className="mt-0.5 font-semibold text-slate-900">{c.name}</div>
          <div className="text-xs text-slate-500">{c.external?.account || (c.units || []).map((u) => u.code).join(', ')}</div>
        </div>
        <ArrowRight className="h-4 w-4 text-slate-400" />
      </div>
      <div className="mt-3 flex flex-wrap gap-1.5">
        <StateBadge state={c.state} />
        <ModeBadge mode={c.mode} />
        <PendingBadge connection={c} />
      </div>
      <dl className="mt-3 grid grid-cols-2 gap-2 text-xs">
        <div><dt className="text-slate-500">Last success</dt><dd className="text-slate-800">{formatDateTime(c.health?.lastSuccessAt)}</dd></div>
        <div><dt className="text-slate-500">Items mapped</dt><dd className="text-slate-800">{s.mappedItems ?? 0}</dd></div>
      </dl>
      {c.configuration && !c.configuration.ready && <p className="mt-2 text-xs text-slate-600">Still needed: {c.configuration.missing.join(', ')}</p>}
      {problems.length > 0 && <p className="mt-2 text-xs text-rose-600">{problems.join(' · ')}</p>}
      {c.health?.lastError && c.state !== 'connected' && <p className="mt-1 line-clamp-2 text-xs text-rose-600" title={c.health.lastError}>{c.health.lastError}</p>}
    </Link>
  );
}

export default function IntegrationsPage() {
  const { can } = useSession();
  useOAuthOutcome(); // a "Connect with ..." visit that lost its connection lands here
  const { data, isLoading, error } = useIntegrationOverviewQuery(undefined, { pollingInterval: 30000 });
  const { data: prov } = useIntegrationProvidersQuery();
  const [adding, setAdding] = useState(null);
  const providers = prov?.data || [];
  const labelOf = useMemo(() => Object.fromEntries(providers.map((p) => [p.id, p.label])), [providers]);
  const all = data?.data.connections || [];
  const active = all.filter((c) => c.state !== 'disabled');
  const off = all.filter((c) => c.state === 'disabled');
  const totals = data?.data.totals;

  return (
    <div>
      <PageHeader title="Integrations" description="Every outside system StockFlow talks to - accounting, online stores, marketplaces and messaging - with its health in one place.">
        {can('integrations:manage') && providers.some((p) => p.kind === 'api') && <Button icon={Plug} onClick={() => setAdding('')}>Add connection</Button>}
      </PageHeader>
      <ErrorNote error={error} />
      {isLoading ? <Spinner /> : (
        <div className="space-y-6">
          {totals && totals.connections > 0 && (
            <div className="flex flex-wrap gap-2 text-sm" data-testid="integration-totals">
              {Object.entries(totals.states).map(([state, n]) => (
                <Badge key={state} tone={STATE[state]?.tone}>{n} {STATE[state]?.label.toLowerCase() || humanize(state)}</Badge>
              ))}
              {totals.pendingExternalConfiguration > 0 && <Badge tone="amber">{totals.pendingExternalConfiguration} pending external configuration</Badge>}
            </div>
          )}
          {active.length === 0 ? (
            <Card>
              <EmptyState icon={PlugZap} title="Nothing connected yet">
                <p className="mx-auto max-w-xl">Connect Tally to post stock movements as vouchers, or an online store or marketplace to keep its stock in step with StockFlow and bring its orders in. You can try every connector in Simulated mode first.</p>
              </EmptyState>
            </Card>
          ) : (
            <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
              {active.map((c) => <ConnectionCard key={c._id} c={c} label={labelOf[c.provider] || humanize(c.provider)} />)}
            </div>
          )}

          <Card title="Available connectors">
            <div className="grid gap-4 md:grid-cols-2">
              {providers.map((p) => (
                <div key={p.id} className="flex flex-col rounded-lg border border-slate-200 p-4" data-testid="provider-card">
                  <div className="flex items-center justify-between gap-2">
                    <div className="font-semibold text-slate-900">{p.label}</div>
                    <Badge>{CATEGORY[p.category] || humanize(p.category || '')}</Badge>
                  </div>
                  <p className="mt-1 flex-1 text-sm text-slate-600">{p.description}</p>
                  <div className="mt-2 flex flex-wrap gap-1">
                    {p.capabilities.map((cap) => <Badge key={cap} tone="blue">{cap === 'webhooks' ? <span className="inline-flex items-center gap-1"><Webhook className="h-3 w-3" />{CAPABILITY[cap]}</span> : CAPABILITY[cap] || humanize(cap)}</Badge>)}
                    <span className="ml-1 self-center text-xs text-slate-500">Modes: {p.modes.map((m) => MODE[m]?.label || m).join(', ')}</span>
                  </div>
                  {can('integrations:manage') && (
                    <div className="mt-3">
                      {p.kind === 'bridge'
                        ? <Link to="/integrations/tally"><Button size="sm" variant="secondary" icon={Plug}>Open {p.label}</Button></Link>
                        : <Button size="sm" variant="secondary" icon={Plug} onClick={() => setAdding(p.id)}>Connect {p.label}</Button>}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </Card>

          {off.length > 0 && (
            <Card title="Switched off">
              <ul className="divide-y divide-slate-100 text-sm">
                {off.map((c) => (
                  <li key={c._id} className="flex items-center justify-between py-2">
                    <Link to={screenOf(c)} className="text-brand-700 hover:underline">{labelOf[c.provider] || c.provider} · {c.name}</Link>
                    <span className="text-xs text-slate-500">History kept · {formatDateTime(c.updatedAt)}</span>
                  </li>
                ))}
              </ul>
            </Card>
          )}
        </div>
      )}
      {adding !== null && <AddModal providers={providers} initial={adding} onClose={() => setAdding(null)} />}
    </div>
  );
}
