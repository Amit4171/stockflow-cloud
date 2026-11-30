// WhatsApp screens inside a WhatsApp connection: the message log (with
// receipts, skip reasons and the monthly allowance), the approved
// templates, the automations at a glance, sending one message by hand, and
// the webhook verify token Meta asks for.

import { useState } from 'react';
import {
  CheckCheck, Copy, MailX, Play, RefreshCw, RotateCcw, Send, Truck, OctagonX,
} from 'lucide-react';
import { useSession } from '../../hooks/useSession';
import { useNotify } from '../../hooks/useNotify';
import { useDebounce } from '../../hooks/useDebounce';
import {
  useRetryWhatsAppMutation, useRunWhatsAppAutomationsMutation, useSendWhatsAppMutation, useSimulateWhatsAppMutation,
  useSyncWhatsAppTemplatesMutation, useWhatsAppMessagesQuery, useWhatsAppTemplatesQuery,
} from '../../features/integrations/integrationsApi';
import { useCustomersQuery, useSuppliersQuery } from '../../features/catalog/catalogApi';
import { Badge, Button, Card, ErrorNote, Field, Input, Select } from '../ui';
import DataTable, { Pagination } from '../common/DataTable';
import Modal from '../common/Modal';
import { formatDateTime, formatWhatsApp, humanize } from '../../utils/format';

export const MESSAGE_TONE = { queued: 'blue', sending: 'violet', sent: 'blue', delivered: 'green', read: 'green', failed: 'red', skipped: 'gray' };
const PURPOSE = {
  order_dispatched: 'Dispatch notice', payment_reminder: 'Payment reminder', low_stock: 'Stock alert', manual: 'Sent by hand', test: 'Test',
};
const TEMPLATE_TONE = { APPROVED: 'green', PENDING: 'amber', REJECTED: 'red', PAUSED: 'amber', DISABLED: 'gray' };
// The automations and which settings drive them (see the connector).
const AUTOMATIONS = [
  { key: 'dispatch', label: 'Dispatch notice', enabled: 'dispatchEnabled', template: 'dispatchTemplate', when: () => 'When a sales order is dispatched' },
  { key: 'reminder', label: 'Payment reminders', enabled: 'reminderEnabled', template: 'reminderTemplate', when: (s) => `Daily at ${s.sendHour ?? 10}:00, on days ${s.reminderDays || '-'} from the due date` },
  { key: 'lowStock', label: 'Daily stock alert', enabled: 'lowStockEnabled', template: 'lowStockTemplate', when: (s) => `Daily at ${s.sendHour ?? 10}:00 to ${s.teamNumbers ? s.teamNumbers.split(',').length : 0} team number(s)` },
];

// "Hello {{1}}" with the values typed so far.
const fillTemplate = (body, values) => String(body || '').replace(/\{\{(\d+)\}\}/g, (m, n) => values[Number(n) - 1] || m);

// ---- the verify token next to the webhook address ----
export function WhatsAppWebhookSetup({ connection }) {
  const notify = useNotify();
  const token = connection.extra?.verifyToken;
  if (!token) return null;
  const copy = (text) => navigator.clipboard?.writeText(text).then(() => notify.success('Copied'), () => notify.error('Copy did not work - select the text instead'));
  return (
    <div className="mt-3 space-y-2 border-t border-slate-100 pt-3 text-sm">
      <p className="text-slate-600">In the Meta developer dashboard (WhatsApp &gt; Configuration &gt; Webhook) paste the address above as the <i>Callback URL</i> and this as the <i>Verify token</i>, then subscribe to the <b>messages</b> field.</p>
      <div className="flex items-center gap-2">
        <code className="flex-1 break-all rounded bg-slate-100 px-2 py-1.5 text-xs" data-testid="verify-token">{token}</code>
        <Button size="sm" variant="secondary" icon={Copy} onClick={() => copy(token)}>Copy</Button>
      </div>
      <p className="text-xs text-slate-500">Graph API version used: {connection.extra.graphVersion}</p>
    </div>
  );
}

// ---- automations at a glance (Overview tab) ----
export function WhatsAppAutomationsCard({ connection }) {
  const { can } = useSession();
  const notify = useNotify();
  const { data } = useWhatsAppTemplatesQuery(connection._id);
  const [run, { isLoading }] = useRunWhatsAppAutomationsMutation();
  const s = connection.settings || {};
  const templates = data?.data || [];
  const templateState = (name) => {
    const t = templates.find((x) => x.name === name && x.language === (s.language || 'en'));
    if (!t) return <Badge tone="red">Not on this number</Badge>;
    return <Badge tone={TEMPLATE_TONE[t.status] || 'gray'}>{humanize(t.status)}</Badge>;
  };
  const ready = connection.enabled && connection.state === 'connected';
  return (
    <Card title="Automations" padded={false} action={can('integrations:operate') && (
      <Button size="sm" variant="secondary" icon={Play} loading={isLoading} disabled={!ready}
        onClick={() => notify.run(run(connection._id), (d) => `Queued ${d.data.reminders} reminder(s), ${d.data.lowStock} stock alert(s), ${d.data.dispatch} missed dispatch notice(s)`)}
        title="Send what is due today now, without waiting for the send hour">
        Run now
      </Button>
    )}>
      <DataTable rows={AUTOMATIONS} rowKey={(a) => a.key} columns={[
        { key: 'label', header: 'Automation', render: (a) => <span className="font-medium text-slate-800">{a.label}</span> },
        { key: 'on', header: 'State', render: (a) => (s[a.enabled] ? <Badge tone="green">On</Badge> : <Badge>Off</Badge>) },
        { key: 'when', header: 'When', wrap: true, render: (a) => <span className="text-slate-600">{a.when(s)}</span> },
        { key: 'template', header: 'Template', render: (a) => <code className="text-xs">{s[a.template] || '-'}</code> },
        { key: 'status', header: 'At Meta', render: (a) => (s[a.template] ? templateState(s[a.template]) : '-') },
      ]} />
      <p className="border-t border-slate-100 px-4 py-3 text-xs text-slate-500">
        Switch automations on and choose templates under <i>Settings</i>. Messages go only to customers and suppliers with a WhatsApp opt-in on their record; one per order, per invoice and reminder day, per stock alert day.
      </p>
    </Card>
  );
}

// ---- send one message by hand ----
function SendDialog({ connection, templates, onClose }) {
  const notify = useNotify();
  const [send, { isLoading }] = useSendWhatsAppMutation();
  const [to, setTo] = useState('customer');
  const [search, setSearch] = useState('');
  const debounced = useDebounce(search);
  const [contact, setContact] = useState('');
  const [number, setNumber] = useState('');
  const [templateName, setTemplateName] = useState('');
  const [values, setValues] = useState([]);
  const { data: customers } = useCustomersQuery({ search: debounced, limit: 100 }, { skip: to !== 'customer' });
  const { data: suppliers } = useSuppliersQuery({ search: debounced, limit: 100 }, { skip: to !== 'supplier' });
  const people = ((to === 'customer' ? customers : suppliers)?.data || []).filter((p) => p.whatsapp?.optIn);
  const approved = templates.filter((t) => t.status === 'APPROVED');
  const template = approved.find((t) => `${t.name}|${t.language}` === templateName);
  const pickTemplate = (key) => {
    setTemplateName(key);
    const t = approved.find((x) => `${x.name}|${x.language}` === key);
    setValues(Array(t?.variableCount || 0).fill(''));
  };
  const submit = async () => {
    if (!template) return notify.error('Pick a template');
    if (to === 'number' && !number.trim()) return notify.error('Enter the number');
    if (to !== 'number' && !contact) return notify.error(`Pick a ${to}`);
    const body = {
      id: connection._id, template: template.name, language: template.language, variables: values.map((v) => v.trim()),
      ...(to === 'number' ? { to: number.trim() } : { [to]: contact }),
    };
    if (await notify.run(send(body), 'Queued - it shows in the list below in a moment')) onClose();
  };
  return (
    <Modal open onClose={onClose} title="Send a WhatsApp message" subtitle="Only approved templates can start a conversation"
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button icon={Send} loading={isLoading} onClick={submit}>Send</Button></>}>
      <div className="space-y-4">
        <Field label="To">
          <Select value={to} onChange={(e) => { setTo(e.target.value); setContact(''); }} aria-label="Send to">
            <option value="customer">A customer</option>
            <option value="supplier">A supplier</option>
            <option value="number">Any number (test a template)</option>
          </Select>
        </Field>
        {to === 'number' ? (
          <Field label="WhatsApp number" hint="With country code, e.g. +91 98765 43210. In Sandbox mode it must be one of the test recipients added at Meta.">
            <Input value={number} onChange={(e) => setNumber(e.target.value)} placeholder="+91 98765 43210" aria-label="WhatsApp number" />
          </Field>
        ) : (
          <Field label={humanize(to)} hint={`Only ${to}s with a WhatsApp opt-in are listed.`}>
            <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search by name" className="mb-2" aria-label="Search contacts" />
            <Select value={contact} onChange={(e) => setContact(e.target.value)} aria-label={`Pick ${to}`}>
              <option value="">{people.length ? `Pick a ${to}` : `No ${to}s with an opt-in match`}</option>
              {people.map((p) => <option key={p._id} value={p._id}>{p.code} · {p.name} · {formatWhatsApp(p.whatsapp.number)}</option>)}
            </Select>
          </Field>
        )}
        <Field label="Template">
          <Select value={templateName} onChange={(e) => pickTemplate(e.target.value)} aria-label="Template">
            <option value="">{approved.length ? 'Pick an approved template' : 'No approved templates - sync templates first'}</option>
            {approved.map((t) => <option key={`${t.name}|${t.language}`} value={`${t.name}|${t.language}`}>{t.name} ({t.language})</option>)}
          </Select>
        </Field>
        {template && (
          <>
            {values.map((v, i) => (
              <Field key={i} label={`Value {{${i + 1}}}`}>
                <Input value={v} maxLength={1024} onChange={(e) => setValues(values.map((x, j) => (j === i ? e.target.value : x)))} aria-label={`Value ${i + 1}`} />
              </Field>
            ))}
            <div className="rounded-lg bg-emerald-50 px-3 py-2 text-sm text-slate-800" data-testid="template-preview">{fillTemplate(template.body, values)}</div>
          </>
        )}
      </div>
    </Modal>
  );
}

// ---- Messages tab ----
export function WhatsAppMessagesTab({ connection }) {
  const { can } = useSession();
  const notify = useNotify();
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState('');
  const [purpose, setPurpose] = useState('');
  const [search, setSearch] = useState('');
  const [sending, setSending] = useState(false);
  const debounced = useDebounce(search);
  const { data, isFetching, error } = useWhatsAppMessagesQuery({ id: connection._id, page, status, purpose, search: debounced, limit: 25 }, { pollingInterval: 10000 });
  const { data: tpl } = useWhatsAppTemplatesQuery(connection._id);
  const [simulate, { isLoading: simulating, originalArgs }] = useSimulateWhatsAppMutation();
  const [retry] = useRetryWhatsAppMutation();
  const usage = data?.usage;
  const simulated = connection.mode === 'simulated';
  const ready = connection.enabled && connection.state === 'connected';
  const operate = can('integrations:operate');
  const sim = (m, event, done) => notify.run(simulate({ id: connection._id, messageId: m._id, event }), done);
  const busy = (m, event) => simulating && originalArgs?.messageId === m._id && originalArgs?.event === event;
  const pct = usage?.allowance ? Math.min(100, Math.round((usage.used / usage.allowance) * 100)) : 0;

  return (
    <div className="space-y-4">
      <Card>
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="min-w-64 flex-1">
            <div className="text-xs text-slate-500">Messages this month (plan allowance)</div>
            {usage && (
              <>
                <div className="mt-1 text-sm font-medium text-slate-800" data-testid="wa-usage">{usage.inPlan ? `${usage.used} of ${usage.allowance}` : 'WhatsApp automation is not in your plan'}</div>
                {usage.inPlan && (
                  <div className="mt-1.5 h-1.5 w-full max-w-sm rounded-full bg-slate-100">
                    <div className={`h-1.5 rounded-full ${pct >= 90 ? 'bg-rose-500' : 'bg-emerald-500'}`} style={{ width: `${pct}%` }} />
                  </div>
                )}
              </>
            )}
            <p className="mt-1 text-xs text-slate-500">Meta charges per template message, billed by Meta to your WhatsApp Business account - separately from StockFlow.</p>
          </div>
          {operate && <Button icon={Send} disabled={!ready} onClick={() => setSending(true)}>Send a message</Button>}
        </div>
      </Card>
      <div className="flex flex-wrap gap-2">
        <Input className="w-64" value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} placeholder="Number, name or document" aria-label="Search messages" />
        <Select className="w-44" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }} aria-label="Status filter">
          <option value="">All statuses</option>
          {Object.keys(MESSAGE_TONE).map((s) => <option key={s} value={s}>{humanize(s)}{data?.counts?.[s] ? ` (${data.counts[s]})` : ''}</option>)}
        </Select>
        <Select className="w-48" value={purpose} onChange={(e) => { setPurpose(e.target.value); setPage(1); }} aria-label="Purpose filter">
          <option value="">Every kind</option>
          {Object.entries(PURPOSE).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </Select>
      </div>
      <ErrorNote error={error} />
      <Card padded={false}>
        <DataTable loading={isFetching && !data} rows={data?.data} empty="No messages yet" emptyHint="Dispatch notices, payment reminders and stock alerts appear here once their automations are switched on." columns={[
          { key: 'createdAt', header: 'Queued', render: (m) => formatDateTime(m.createdAt) },
          { key: 'to', header: 'To', render: (m) => <div><div className="font-medium text-slate-800">{m.contact?.name || '-'}</div>{m.contact?.name !== formatWhatsApp(m.to) && <div className="text-xs text-slate-500">{formatWhatsApp(m.to)}</div>}</div> },
          { key: 'purpose', header: 'Kind', render: (m) => <div>{PURPOSE[m.purpose] || humanize(m.purpose)}{m.related?.number && <div className="text-xs text-slate-500">{m.related.number}</div>}</div> },
          { key: 'template', header: 'Template', render: (m) => <code className="text-xs">{m.template?.name}</code> },
          { key: 'status', header: 'Status', wrap: true, className: 'min-w-[12rem] max-w-[15rem]', render: (m) => (
            <div>
              <Badge tone={MESSAGE_TONE[m.status]}>{humanize(m.status)}</Badge>
              {(m.skipReason || m.error?.message) && <div className="mt-1 text-xs text-slate-600">{m.skipReason || m.error.message}</div>}
              {m.readAt ? <div className="mt-1 text-xs text-slate-500">Read {formatDateTime(m.readAt)}</div> : m.deliveredAt && <div className="mt-1 text-xs text-slate-500">Delivered {formatDateTime(m.deliveredAt)}</div>}
            </div>
          ) },
          { key: 'actions', header: '', align: 'right', render: (m) => operate && ready && (
            <div className="flex justify-end gap-0.5">
              {m.status === 'failed' && !m.waMessageId && <Button size="sm" variant="secondary" icon={RotateCcw} onClick={() => notify.run(retry({ id: connection._id, messageId: m._id }), 'Queued again')}>Retry</Button>}
              {simulated && ['sent', 'delivered'].includes(m.status) && (
                <>
                  {m.status === 'sent' && <Button size="sm" variant="ghost" icon={Truck} loading={busy(m, 'deliver')} title="Simulate: delivered" aria-label="Simulate: delivered" onClick={() => sim(m, 'deliver', 'Delivery receipt sent as a webhook')} />}
                  <Button size="sm" variant="ghost" icon={CheckCheck} loading={busy(m, 'read')} title="Simulate: read" aria-label="Simulate: read" onClick={() => sim(m, 'read', 'Read receipt sent as a webhook')} />
                  <Button size="sm" variant="ghost" icon={MailX} loading={busy(m, 'fail')} title="Simulate: undeliverable" aria-label="Simulate: undeliverable" onClick={() => sim(m, 'fail', 'Failure sent as a webhook')} />
                </>
              )}
              {simulated && m.waMessageId && ['customer', 'supplier'].includes(m.contact?.kind) && (
                <Button size="sm" variant="ghost" icon={OctagonX} loading={busy(m, 'reply_stop')} title="Simulate: the contact replies STOP" aria-label="Simulate: the contact replies STOP" onClick={() => sim(m, 'reply_stop', 'STOP reply sent as a webhook - the opt-out is recorded in a moment')} />
              )}
            </div>
          ) },
        ]} />
        <Pagination pagination={data?.pagination} onPage={setPage} />
      </Card>
      {simulated && <p className="text-xs text-slate-500">Simulated mode: nothing leaves StockFlow. The Deliver, Read, Fail and STOP buttons make the simulated WhatsApp send the same signed webhooks Meta would.</p>}
      {sending && <SendDialog connection={connection} templates={tpl?.data || []} onClose={() => setSending(false)} />}
    </div>
  );
}

// ---- Templates tab ----
export function WhatsAppTemplatesTab({ connection }) {
  const { can } = useSession();
  const notify = useNotify();
  const { data, isFetching, error } = useWhatsAppTemplatesQuery(connection._id);
  const [sync, { isLoading }] = useSyncWhatsAppTemplatesMutation();
  const s = connection.settings || {};
  const usedFor = (t) => AUTOMATIONS.filter((a) => s[a.template] === t.name && (s.language || 'en') === t.language).map((a) => a.label);
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="max-w-2xl text-sm text-slate-600">Templates are created and approved in WhatsApp Manager, not here. StockFlow reads the list after every passing connection test, or when you press Sync. The values ({'{{1}}'}, {'{{2}}'}…) StockFlow fills for each automation are listed under <i>Settings</i>.</p>
        {can('integrations:operate') && <Button variant="secondary" icon={RefreshCw} loading={isLoading} disabled={!connection.enabled || !connection.configuration?.ready} onClick={() => notify.run(sync(connection._id), (d) => `${d.data.count} templates read, ${d.data.approved} approved`)}>Sync templates</Button>}
      </div>
      <ErrorNote error={error} />
      <Card padded={false}>
        <DataTable loading={isFetching && !data} rows={data?.data} rowKey={(t) => `${t.name}|${t.language}`} empty="No templates read yet" emptyHint="Pass the connection test, or press Sync templates." columns={[
          { key: 'name', header: 'Template', render: (t) => <div><code className="text-xs font-semibold">{t.name}</code><div className="text-xs text-slate-500">{t.language} · {humanize(t.category || '')}</div></div> },
          { key: 'status', header: 'Status', render: (t) => <Badge tone={TEMPLATE_TONE[t.status] || 'gray'}>{humanize(t.status)}</Badge> },
          { key: 'body', header: 'Text', wrap: true, className: 'max-w-lg', render: (t) => <span className="text-slate-700">{t.body}</span> },
          { key: 'vars', header: 'Values', align: 'right', render: (t) => t.variableCount },
          { key: 'used', header: 'Used for', render: (t) => usedFor(t).map((u) => <Badge key={u} tone="blue" className="mr-1">{u}</Badge>) },
          { key: 'synced', header: 'Read', render: (t) => formatDateTime(t.lastSyncedAt) },
        ]} />
      </Card>
    </div>
  );
}
