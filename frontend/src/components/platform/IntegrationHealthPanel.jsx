// Integration health across companies (Stage 10). Counts, states and times
// only - no error texts, orders or items, because those are the customer's
// business data. Companies see the details on their own Integrations page.

import { AlertTriangle, CheckCircle2, RefreshCw } from 'lucide-react';
import { useIntegrationHealthQuery } from '../../features/billing/billingApi';
import { Badge, Button, ErrorNote, Spinner } from '../ui';
import StatCard from '../common/StatCard';
import { formatDateTime, humanize } from '../../utils/format';

const STATUS = {
  connected: { label: 'Connected', tone: 'green' },
  error: { label: 'Error', tone: 'red' },
  pending_configuration: { label: 'Setting up', tone: 'gray' },
  awaiting_bridge: { label: 'Waiting for bridge', tone: 'amber' },
  disabled: { label: 'Off', tone: 'gray' },
};

function ago(d) {
  if (!d) return '-';
  const mins = Math.round((Date.now() - new Date(d).getTime()) / 60000);
  if (mins < 60) return `${Math.max(mins, 0)} min ago`;
  if (mins < 48 * 60) return `${Math.round(mins / 60)} h ago`;
  return formatDateTime(d);
}

export default function IntegrationHealthPanel() {
  const { data, isLoading, isFetching, error, refetch } = useIntegrationHealthQuery(undefined, { pollingInterval: 60000 });
  if (isLoading) return <div className="p-6"><Spinner /></div>;
  if (error) return <div className="p-6"><ErrorNote error={error} /></div>;
  const h = data.data;
  const t = h.totals;

  return (
    <div className="space-y-4 p-4">
      <div className="flex items-center justify-between">
        <p className="text-xs text-slate-500">Updated {formatDateTime(h.generatedAt)} · no error messages or business data are shown here</p>
        <Button size="sm" variant="ghost" icon={RefreshCw} loading={isFetching} onClick={refetch}>Refresh</Button>
      </div>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard label="Connections" value={t.connections} hint={`${t.enabled} switched on · ${t.companies} companies`} />
        <StatCard label="Live" value={t.live} hint="Talking to real accounts" tone="teal" />
        <StatCard label="Need attention" value={t.attention} hint="Errors, repeated failures or failed webhooks" icon={AlertTriangle} tone={t.attention ? 'amber' : 'sky'} />
        <StatCard label="Failures, last 24 h" value={t.failures24h} hint="Across all connections" />
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <div>
          <p className="mb-1 text-xs font-semibold uppercase text-slate-500">By provider</p>
          <table className="w-full text-sm">
            <thead className="text-left text-xs text-slate-500"><tr><th className="py-1">Provider</th><th className="py-1 text-right">Total</th><th className="py-1 text-right">Connected</th><th className="py-1 text-right">Setting up</th><th className="py-1 text-right">Error</th><th className="py-1 text-right">Failures 24 h</th></tr></thead>
            <tbody className="divide-y divide-slate-100">
              {h.byProvider.map((p) => (
                <tr key={p.provider}>
                  <td className="py-1.5 font-medium">{humanize(p.provider)}{p.attention > 0 && <Badge tone="amber" className="ml-1">{p.attention}</Badge>}</td>
                  <td className="tabular py-1.5 text-right">{p.total}</td>
                  <td className="tabular py-1.5 text-right">{p.connected}</td>
                  <td className="tabular py-1.5 text-right">{p.pending}</td>
                  <td className={`tabular py-1.5 text-right ${p.error ? 'text-rose-600' : ''}`}>{p.error}</td>
                  <td className="tabular py-1.5 text-right">{p.failures24h}</td>
                </tr>
              ))}
              {!h.byProvider.length && <tr><td colSpan={6} className="py-4 text-center text-slate-500">No customer has connected anything yet.</td></tr>}
            </tbody>
          </table>
        </div>
        <div>
          <p className="mb-1 text-xs font-semibold uppercase text-slate-500">Background jobs</p>
          <table className="w-full text-sm">
            <thead className="text-left text-xs text-slate-500"><tr><th className="py-1">Job</th><th className="py-1 text-right">Waiting</th><th className="py-1 text-right">Running</th><th className="py-1 text-right">Gave up</th><th className="py-1">Oldest waiting</th></tr></thead>
            <tbody className="divide-y divide-slate-100">
              {h.queue.map((q) => (
                <tr key={q.type}>
                  <td className="py-1.5 font-mono text-xs">{q.type}</td>
                  <td className="tabular py-1.5 text-right">{q.queued}</td>
                  <td className="tabular py-1.5 text-right">{q.running}</td>
                  <td className={`tabular py-1.5 text-right ${q.dead ? 'text-rose-600' : ''}`}>{q.dead}</td>
                  <td className="py-1.5 text-xs text-slate-500">{q.oldestQueuedAt ? ago(q.oldestQueuedAt) : '-'}</td>
                </tr>
              ))}
              {!h.queue.length && <tr><td colSpan={5} className="py-4 text-center text-slate-500">Queue is empty.</td></tr>}
            </tbody>
          </table>
        </div>
      </div>

      <div className="overflow-x-auto">
        <p className="mb-1 text-xs font-semibold uppercase text-slate-500">Connections</p>
        <table className="w-full text-sm">
          <thead className="bg-slate-50 text-left text-xs uppercase text-slate-500">
            <tr><th className="px-3 py-2">Company</th><th className="px-3 py-2">Connection</th><th className="px-3 py-2">State</th><th className="px-3 py-2">Last success</th><th className="px-3 py-2">Last error</th><th className="px-3 py-2 text-right">Failures</th></tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {h.connections.map((c) => (
              <tr key={c._id} className={c.needsAttention ? 'bg-amber-50/50' : ''}>
                <td className="px-3 py-2">{c.company.name}</td>
                <td className="px-3 py-2">{humanize(c.provider)} · {c.name}{c.mode && <span className="ml-1 text-xs text-slate-400">({c.mode})</span>}</td>
                <td className="px-3 py-2">
                  <Badge tone={(STATUS[c.status] || {}).tone}>{(STATUS[c.status] || {}).label || humanize(c.status)}</Badge>
                  {c.needsAttention ? <AlertTriangle className="ml-1 inline h-3.5 w-3.5 text-amber-600" /> : c.status === 'connected' && <CheckCircle2 className="ml-1 inline h-3.5 w-3.5 text-emerald-600" />}
                </td>
                <td className="px-3 py-2 text-xs text-slate-500">{ago(c.lastSuccessAt)}</td>
                <td className="px-3 py-2 text-xs text-slate-500">{ago(c.lastErrorAt)}</td>
                <td className="tabular px-3 py-2 text-right text-xs">
                  {c.consecutiveFailures ? `${c.consecutiveFailures} in a row` : ''}{c.failures24h ? ` · ${c.failures24h} in 24 h` : ''}{c.failedWebhooks ? ` · ${c.failedWebhooks} webhooks` : ''}{!c.consecutiveFailures && !c.failures24h && !c.failedWebhooks ? '-' : ''}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
