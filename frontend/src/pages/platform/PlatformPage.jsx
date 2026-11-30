// The StockFlow owner's console: all customers grouped by what needs
// attention, revenue, add customer, record payment, extend trial, suspend,
// reminder emails. Only platform admins can open it.

import { useState } from 'react';
import {
  AlertTriangle, CalendarClock, Copy, IndianRupee, Landmark, Mail, MailCheck, MailWarning, Phone, Play, Plus, Send, TrendingUp,
} from 'lucide-react';
import {
  useCatalogQuery, useCreateCompanyMutation, useExtendTrialMutation, usePlatformAuditLogsQuery, usePlatformEmailsQuery, usePlatformPaymentsQuery,
  usePlatformSummaryQuery, usePlatformTenantsQuery, useRecordPaymentMutation, useRunRemindersMutation, useSendReminderMutation,
  useSendTestEmailMutation, useSetTenantActiveMutation,
} from '../../features/billing/billingApi';
import { useNotify } from '../../hooks/useNotify';
import { Badge, Button, Card, ErrorNote, Field, Input, PageHeader, Select, Spinner, Tabs } from '../../components/ui';
import StatCard from '../../components/common/StatCard';
import Modal from '../../components/common/Modal';
import { formatDate, formatDateTime, humanize, money, moneyExact } from '../../utils/format';
import { LEGACY_PLAN_NAMES, MODULE_LABELS, STATES, STATE_LABELS, rupees } from '../../utils/plans';
import QuotesPanel from '../../components/platform/QuotesPanel';
import PriceBookPanel from '../../components/platform/PriceBookPanel';
import CompanyDetail from '../../components/platform/CompanyDetail';
import IntegrationHealthPanel from '../../components/platform/IntegrationHealthPanel';

// For the people running StockFlow Cloud: who is paying, who needs a call,
// what reminders went out, and a way to record payments that came in by bank
// transfer.

// Every customer is in exactly one of these (worked out on the server).
const GROUPS = {
  call: { label: 'Need a call', tone: 'amber' },
  due_soon: { label: 'Due in 7 days', tone: 'blue' },
  paid: { label: 'Paid up', tone: 'green' },
  closed: { label: 'Plan closed', tone: 'red' },
  trial: { label: 'On trial', tone: 'violet' },
  free: { label: 'Free plan', tone: 'gray' },
};

// Spelled out so Tailwind keeps the classes.
const CHIP_COUNT = { amber: 'text-amber-600', blue: 'text-sky-600', green: 'text-emerald-600', red: 'text-rose-600', violet: 'text-violet-600', gray: 'text-slate-500' };

const EMAIL_STATUS = {
  sent: { label: 'Sent', tone: 'green' },
  saved: { label: 'Saved only', tone: 'gray' },
  failed: { label: 'Failed', tone: 'red' },
  queued: { label: 'Sending', tone: 'blue' },
};

function ago(d) {
  if (!d) return '';
  const mins = Math.round((Date.now() - new Date(d).getTime()) / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  if (mins < 24 * 60) return `${Math.round(mins / 60)} h ago`;
  return formatDate(d);
}

// "Email reminder" button - the server picks the right message (trial ending,
// renewal due, overdue, read-only) for where the customer is right now.
function useRemind() {
  const notify = useNotify();
  const [remind, { isLoading, originalArgs }] = useSendReminderMutation();
  const send = (t) => notify.run(remind(t._id), (r) => (r.data.status === 'sent' ? `Reminder emailed to ${t.name}` : `Reminder saved for ${t.name} (email server not set up yet)`));
  return { send, busyId: isLoading ? originalArgs : null };
}

function RecordPaymentModal({ tenant, onClose }) {
  const notify = useNotify();
  const { data: catalog } = useCatalogQuery();
  const [record, { isLoading }] = useRecordPaymentMutation();
  const [form, setForm] = useState({ plan: 'growth', cycle: 'yearly', extraUnits: 0, method: 'bank_transfer', reference: '' });
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });

  const submit = async () => {
    const res = await notify.run(
      record({ id: tenant._id, selection: { plan: form.plan, cycle: form.cycle, extraUnits: Number(form.extraUnits) }, method: form.method, reference: form.reference }),
      (r) => `Recorded ${moneyExact(rupees(r.data.amount))} - invoice ${r.data.invoiceNumber}`,
    );
    if (res) onClose();
  };

  return (
    <Modal open onClose={onClose} title={`Record payment · ${tenant.name}`} subtitle="For money received outside Razorpay. The plan activates immediately and a GST invoice is issued."
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={isLoading} disabled={form.reference.length < 3} onClick={submit}>Record & activate</Button></>}>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Plan">
          <Select value={form.plan} onChange={set('plan')}>
            {catalog?.data.plans.filter((p) => p.price > 0).map((p) => <option key={p.id} value={p.id}>{p.name} · {money(p.price)}/mo</option>)}
          </Select>
        </Field>
        <Field label="Billing cycle">
          <Select value={form.cycle} onChange={set('cycle')}><option value="monthly">Monthly</option><option value="yearly">Yearly (10 months)</option></Select>
        </Field>
        <Field label="Extra units"><Input type="number" min="0" max="50" value={form.extraUnits} onChange={set('extraUnits')} /></Field>
        <Field label="Received by">
          <Select value={form.method} onChange={set('method')}>
            <option value="bank_transfer">Bank transfer (NEFT/RTGS/IMPS)</option><option value="upi">UPI</option><option value="cheque">Cheque</option><option value="cash">Cash</option>
          </Select>
        </Field>
        <Field label="UTR / cheque no." className="col-span-2"><Input value={form.reference} onChange={set('reference')} placeholder="e.g. HDFCR52026111200123" /></Field>
      </div>
      <p className="mt-3 text-xs text-slate-500">The amount is calculated by the server from the plan (GST included) - check it matches what reached the bank.</p>
    </Modal>
  );
}

// A readable temporary password, e.g. "Welcome-4821". The customer can change it later.
const tempPassword = () => `Welcome-${Math.floor(1000 + Math.random() * 9000)}`;

// For customers you onboard yourself (a call, a visit) instead of them signing
// up on the website. They get the same 14-day trial; you hand over the login.
function AddCompanyModal({ onClose }) {
  const notify = useNotify();
  const [create, { isLoading }] = useCreateCompanyMutation();
  const [form, setForm] = useState({ companyName: '', state: 'KA', gstin: '', name: '', email: '', contactPhone: '', password: tempPassword(), sendLogin: true });
  const [done, setDone] = useState(null);
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });

  const submit = async () => {
    const res = await notify.run(create(form), 'Customer created on a 14-day trial');
    if (res) setDone({ ...res.data, password: form.password });
  };

  if (done) {
    const message = `Welcome to StockFlow!\nLogin: ${window.location.origin}/login\nEmail: ${done.admin.email}\nPassword: ${done.password}\nYour 14-day free trial has started.`;
    const emailNote = {
      sent: `We also emailed these details to ${done.admin.email}.`,
      saved: 'The login email was saved, not sent - set up the email server (see the Emails tab). Send this on WhatsApp for now.',
      failed: `Emailing the login failed (${done.email?.error}). Send this on WhatsApp instead.`,
    }[done.email?.status];
    return (
      <Modal open onClose={onClose} title={`${done.company.name} is ready`} subtitle="Send these login details to your customer (WhatsApp or email)."
        footer={(
          <>
            <Button variant="secondary" icon={Copy} onClick={() => { navigator.clipboard?.writeText(message); notify.success('Copied'); }}>Copy message</Button>
            <Button onClick={onClose}>Done</Button>
          </>
        )}>
        <pre className="whitespace-pre-wrap rounded-lg bg-slate-50 p-4 text-sm text-slate-700">{message}</pre>
        {emailNote && <p className="mt-3 text-sm text-slate-600">{emailNote}</p>}
        <p className="mt-3 text-xs text-slate-500">When they sign in they see only their own company. You'll see them here as "On trial", and as "Paid up" once they pay.</p>
      </Modal>
    );
  }

  return (
    <Modal open onClose={onClose} title="Add a customer company" subtitle="Creates the company on a 14-day free trial, with this person as its admin."
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={isLoading} onClick={submit}>Create customer</Button></>}>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Company name" className="col-span-2"><Input value={form.companyName} onChange={set('companyName')} placeholder="e.g. Ganesh Castings" /></Field>
        <Field label="State"><Select value={form.state} onChange={set('state')}>{STATES.map(([c, n]) => <option key={c} value={c}>{n}</option>)}</Select></Field>
        <Field label="GSTIN (optional)"><Input value={form.gstin} onChange={set('gstin')} maxLength={15} /></Field>
        <Field label="Owner's name"><Input value={form.name} onChange={set('name')} /></Field>
        <Field label="Mobile (for follow-up calls)"><Input value={form.contactPhone} onChange={set('contactPhone')} placeholder="+91 98450 12345" /></Field>
        <Field label="Owner's email (their login)" className="col-span-2"><Input type="email" value={form.email} onChange={set('email')} /></Field>
        <Field label="Temporary password" className="col-span-2" hint="Share it with the customer; they can change it later."><Input value={form.password} onChange={set('password')} /></Field>
        <label className="col-span-2 flex items-center gap-2 text-sm text-slate-700">
          <input type="checkbox" className="rounded border-slate-300 accent-brand-600" checked={form.sendLogin} onChange={(e) => setForm({ ...form, sendLogin: e.target.checked })} />
          Also email the login details to the customer
        </label>
      </div>
    </Modal>
  );
}

function NextPayment({ t }) {
  if (!t.nextPayment) return <span className="text-slate-400">-</span>;
  return (
    <>
      <p className="tabular font-medium text-slate-800">{moneyExact(rupees(t.nextPayment.amount))}</p>
      <p className="text-xs text-slate-500">{t.status === 'active' ? 'due' : 'was due'} {formatDate(t.nextPayment.dueOn)}</p>
    </>
  );
}

function LastEmail({ email }) {
  if (!email) return <span className="text-xs text-slate-400">No email yet</span>;
  return (
    <>
      <p className="text-xs text-slate-700">{email.label}</p>
      <p className="text-xs text-slate-400">{ago(email.at)}{email.status !== 'sent' && ` · ${EMAIL_STATUS[email.status]?.label.toLowerCase()}`}</p>
    </>
  );
}

function Contact({ t }) {
  return (
    <p className="text-xs text-slate-500">
      {t.contactPhone && <a href={`tel:${t.contactPhone.replace(/\s/g, '')}`} className="mr-2 inline-flex items-center gap-1 font-medium text-brand-700 hover:underline"><Phone className="h-3 w-3" />{t.contactPhone}</a>}
      {t.contactEmail}
    </p>
  );
}

function FollowUpCard({ tenants, onRecord }) {
  const { send, busyId } = useRemind();
  return (
    <Card className="mt-6" title={`Need a call this week (${tenants.length})`} padded={false}>
      <ul className="divide-y divide-slate-100 text-sm">
        {tenants.map((t) => (
          <li key={t._id} className="flex flex-wrap items-center gap-x-6 gap-y-2 px-4 py-3">
            <div className="min-w-[14rem] flex-1">
              <p className="font-medium text-slate-800">{t.name}</p>
              <Contact t={t} />
            </div>
            <div className="w-56"><p className="font-medium text-amber-700">{t.followUp.reason}</p><p className="text-xs text-slate-500">{t.trialEndsAt ? `${t.plan} trial` : `${t.plan}${t.cycle ? ` · ${t.cycle}` : ''}`}</p></div>
            <div className="w-32"><NextPayment t={t} /></div>
            <div className="w-36"><LastEmail email={t.lastEmail} /></div>
            <div className="flex gap-1">
              <Button size="sm" variant="secondary" icon={Mail} loading={busyId === t._id} onClick={() => send(t)}>Email reminder</Button>
              <Button size="sm" variant="ghost" onClick={() => onRecord(t)}>Record payment</Button>
            </div>
          </li>
        ))}
      </ul>
    </Card>
  );
}

function CompaniesTable({ tenants, counts, onRecord, onOpen }) {
  const notify = useNotify();
  const [group, setGroup] = useState('all');
  const [extend] = useExtendTrialMutation();
  const [setActive] = useSetTenantActiveMutation();
  const { send, busyId } = useRemind();
  const shown = group === 'all' ? tenants : tenants.filter((t) => t.followUp.group === group);
  const chip = (id, label, n, tone) => (
    <button key={id} type="button" onClick={() => setGroup(id)}
      className={`rounded-full px-3 py-1 text-xs font-medium ring-1 ring-inset transition ${group === id ? 'bg-slate-800 text-white ring-slate-800' : 'bg-white text-slate-600 ring-slate-200 hover:bg-slate-50'}`}>
      {label} <span className={group === id ? 'text-slate-300' : CHIP_COUNT[tone]}>{n}</span>
    </button>
  );

  return (
    <>
      <div className="flex flex-wrap gap-2 border-b border-slate-100 px-4 py-3">
        {chip('all', 'All', tenants.length, 'gray')}
        {Object.entries(GROUPS).map(([id, g]) => chip(id, g.label, counts[id] || 0, g.tone))}
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="bg-slate-50 text-left text-xs uppercase text-slate-500">
            <tr>
              <th className="px-4 py-2">Company</th><th className="px-4 py-2">Follow-up</th><th className="px-4 py-2">Plan</th>
              <th className="px-4 py-2">Next payment</th><th className="px-4 py-2 text-right">Paid so far</th><th className="px-4 py-2">Last email</th><th className="px-4 py-2" />
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {shown.map((t) => (
              <tr key={t._id} className={t.active ? '' : 'opacity-60'}>
                <td className="px-4 py-2.5">
                  <button type="button" className="font-medium text-slate-800 hover:text-brand-700 hover:underline" onClick={() => onOpen(t)}>{t.name}</button>
                  <Contact t={t} />
                  <p className="text-xs text-slate-400">{t.state} · {t.units} unit{t.units === 1 ? '' : 's'} · {t.users} user{t.users === 1 ? '' : 's'} · joined {formatDate(t.createdAt)}</p>
                </td>
                <td className="px-4 py-2.5">
                  <Badge tone={GROUPS[t.followUp.group].tone}>{GROUPS[t.followUp.group].label}</Badge>
                  <p className="mt-1 text-xs text-slate-500">{t.followUp.reason}</p>
                </td>
                <td className="px-4 py-2.5">
                  <p>{t.trialEndsAt ? `${t.plan} trial` : `${t.plan}${t.cycle ? ` · ${t.cycle}` : ''}`}</p>
                  <p className="text-xs text-slate-400">{STATE_LABELS[t.status].label}{t.mrr ? ` · ${money(t.mrr)}/mo` : ''}</p>
                  {t.addOns?.length > 0 && <p className="text-xs text-slate-500">+ {t.addOns.map((m) => MODULE_LABELS[m] || m).join(', ')}</p>}
                  {t.contract && <Badge tone="violet" className="mt-1">Contract{t.contract.number ? ` ${t.contract.number}` : ''}</Badge>}
                  {t.openQuotes > 0 && <Badge tone="amber" className="ml-1 mt-1">{t.openQuotes} open quote{t.openQuotes === 1 ? '' : 's'}</Badge>}
                </td>
                <td className="px-4 py-2.5"><NextPayment t={t} /></td>
                <td className="tabular px-4 py-2.5 text-right">
                  {t.lifetimePaid ? money(rupees(t.lifetimePaid)) : '-'}
                  {t.lastPaidAt && <p className="text-xs text-slate-400">last {formatDate(t.lastPaidAt)}</p>}
                </td>
                <td className="px-4 py-2.5"><LastEmail email={t.lastEmail} /></td>
                <td className="whitespace-nowrap px-4 py-2.5 text-right">
                  {['call', 'due_soon', 'closed', 'trial'].includes(t.followUp.group) && t.status !== 'suspended' && (
                    <Button size="sm" variant="ghost" icon={Mail} loading={busyId === t._id} onClick={() => send(t)}>Remind</Button>
                  )}
                  <Button size="sm" variant="ghost" onClick={() => onOpen(t)}>Details</Button>
                  <Button size="sm" variant="ghost" onClick={() => onRecord(t)}>Record payment</Button>
                  {t.status === 'trialing' && <Button size="sm" variant="ghost" onClick={() => notify.run(extend({ id: t._id, days: 7 }), 'Trial extended by 7 days')}>+7 days</Button>}
                  <Button size="sm" variant="ghost" onClick={() => notify.run(setActive({ id: t._id, active: !t.active }), t.active ? 'Company suspended' : 'Company re-activated')}>
                    {t.active ? 'Suspend' : 'Reactivate'}
                  </Button>
                </td>
              </tr>
            ))}
            {!shown.length && <tr><td colSpan={7} className="px-4 py-8 text-center text-sm text-slate-500">No companies in this group.</td></tr>}
          </tbody>
        </table>
      </div>
    </>
  );
}

function PaymentsTable({ payments }) {
  return (
    <table className="w-full text-sm">
      <thead className="bg-slate-50 text-left text-xs uppercase text-slate-500">
        <tr><th className="px-4 py-2">Invoice</th><th className="px-4 py-2">Company</th><th className="px-4 py-2">Plan</th><th className="px-4 py-2">Via</th><th className="px-4 py-2">Paid</th><th className="px-4 py-2 text-right">Amount</th></tr>
      </thead>
      <tbody className="divide-y divide-slate-100">
        {payments.map((p) => (
          <tr key={p._id}>
            <td className="px-4 py-2.5 font-mono text-xs">{p.invoiceNumber}</td>
            <td className="px-4 py-2.5">{p.billedTo?.name}</td>
            <td className="px-4 py-2.5">{humanize(LEGACY_PLAN_NAMES[p.selection.plan] || p.selection.plan)} · {p.selection.cycle}</td>
            <td className="px-4 py-2.5"><span className="inline-flex items-center gap-1">{p.provider === 'offline' && <Landmark className="h-3.5 w-3.5 text-slate-400" />}{humanize(p.method || p.provider)}</span>{p.reference && <span className="block text-xs text-slate-400">{p.reference}</span>}</td>
            <td className="px-4 py-2.5">{formatDate(p.paidAt)}</td>
            <td className="tabular px-4 py-2.5 text-right">{moneyExact(rupees(p.amount))}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

// Everything the StockFlow team did to customer accounts, newest first.
function OwnerActivity() {
  const [page, setPage] = useState(1);
  const { data, isLoading, error } = usePlatformAuditLogsQuery({ page, limit: 25 });
  if (isLoading) return <div className="p-6"><Spinner /></div>;
  if (error) return <div className="p-6"><ErrorNote error={error} /></div>;
  const rows = data?.data || [];
  const pages = data?.pagination?.pages || 1;
  return (
    <div>
      <table className="w-full text-sm">
        <thead className="bg-slate-50 text-left text-xs uppercase text-slate-500">
          <tr><th className="px-4 py-2">When</th><th className="px-4 py-2">Who</th><th className="px-4 py-2">Company</th><th className="px-4 py-2">What</th></tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {rows.map((r) => (
            <tr key={r._id}>
              <td className="whitespace-nowrap px-4 py-2.5 text-xs text-slate-500">{formatDateTime(r.createdAt)}</td>
              <td className="px-4 py-2.5">{r.actorEmail}</td>
              <td className="px-4 py-2.5">{r.tenant?.name || '-'}</td>
              <td className="px-4 py-2.5"><span className="font-mono text-xs text-slate-400">{r.action}</span><span className="block">{r.summary}</span></td>
            </tr>
          ))}
          {!rows.length && <tr><td colSpan={4} className="px-4 py-8 text-center text-slate-500">No owner actions recorded yet.</td></tr>}
        </tbody>
      </table>
      {pages > 1 && (
        <div className="flex items-center justify-end gap-2 border-t border-slate-100 px-4 py-2 text-sm">
          <Button size="sm" variant="secondary" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</Button>
          <span className="text-slate-500">Page {page} of {pages}</span>
          <Button size="sm" variant="secondary" disabled={page >= pages} onClick={() => setPage(page + 1)}>Next</Button>
        </div>
      )}
    </div>
  );
}

function TestEmailModal({ onClose }) {
  const notify = useNotify();
  const [to, setTo] = useState('');
  const [sendTest, { isLoading }] = useSendTestEmailMutation();
  const submit = async () => {
    const res = await notify.run(sendTest(to), (r) => ({ sent: `Test email sent to ${to} - check the inbox`, saved: 'Saved only - the email server is not set up yet', failed: `Failed: ${r.data.error}` }[r.data.status]));
    if (res) onClose();
  };
  return (
    <Modal open onClose={onClose} size="sm" title="Send a test email" subtitle="Checks that emails from StockFlow reach a real inbox."
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button icon={Send} loading={isLoading} disabled={!to.includes('@')} onClick={submit}>Send</Button></>}>
      <Field label="Send to"><Input type="email" value={to} onChange={(e) => setTo(e.target.value)} placeholder="you@yourbusiness.in" /></Field>
    </Modal>
  );
}

function EmailsPanel() {
  const notify = useNotify();
  const { data, isLoading } = usePlatformEmailsQuery(undefined, { pollingInterval: 30000 });
  const [run, { isLoading: running }] = useRunRemindersMutation();
  const [viewing, setViewing] = useState(null);
  const [testing, setTesting] = useState(false);
  if (isLoading || !data) return <Spinner />;
  const { emails, mail, automation } = data.data;
  const smtp = mail.mode === 'smtp';
  const last = automation.lastResult;

  const runNow = () => notify.run(run(), (r) => (r.data.emails.length ? `${r.data.emails.length} reminder${r.data.emails.length > 1 ? 's' : ''} sent` : 'Checked everyone - nothing new to send'));

  return (
    <>
      <div className="grid gap-4 border-b border-slate-100 p-4 md:grid-cols-2">
        <div className="rounded-lg border border-slate-200 p-4">
          <div className="flex items-start justify-between gap-3">
            <div>
              <p className="flex items-center gap-2 text-sm font-semibold text-slate-800"><CalendarClock className="h-4 w-4 text-brand-600" />Automatic reminders</p>
              <p className="mt-1 text-sm text-slate-600">
                {automation.enabled ? `On - StockFlow checks every customer every ${automation.everyMinutes} minutes.` : 'Off on this server (AUTO_REMINDERS=false).'}
              </p>
              <p className="mt-1 text-xs text-slate-500">
                {automation.lastRunAt ? `Last check ${ago(automation.lastRunAt)}${last ? ` · ${last.checked} companies checked` : ''}` : 'Not run yet'}
                {automation.nextRunAt && ` · next ${formatDateTime(automation.nextRunAt)}`}
              </p>
            </div>
            <Button size="sm" variant="secondary" icon={Play} loading={running} onClick={runNow} className="shrink-0 whitespace-nowrap">Run now</Button>
          </div>
          <p className="mt-3 text-xs leading-relaxed text-slate-500">
            Trial: 3 days before, 1 day before, when it ends · Renewal: 7 days and 1 day before · Overdue: on day 1 and 2 days before read-only · When the account becomes read-only · Receipt after every payment.
            Each email goes out once per billing period.
          </p>
        </div>
        <div className={`rounded-lg border p-4 ${smtp ? 'border-emerald-200 bg-emerald-50/40' : 'border-amber-200 bg-amber-50/50'}`}>
          <div className="flex items-start justify-between gap-3">
            <div>
              <p className="flex items-center gap-2 text-sm font-semibold text-slate-800">
                {smtp ? <MailCheck className="h-4 w-4 text-emerald-600" /> : <MailWarning className="h-4 w-4 text-amber-600" />}
                Email server
              </p>
              <p className="mt-1 text-sm text-slate-600">{smtp ? `Connected to ${mail.host}` : 'Not set up yet - emails are saved here but not sent.'}</p>
              <p className="mt-1 text-xs text-slate-500">From: {mail.from}</p>
            </div>
            <Button size="sm" variant="secondary" icon={Send} onClick={() => setTesting(true)} className="shrink-0 whitespace-nowrap">Test email</Button>
          </div>
          {!smtp && <p className="mt-3 text-xs leading-relaxed text-slate-600">Add SMTP_HOST, SMTP_USER, SMTP_PASS and MAIL_FROM to backend/.env (Gmail app password, Zoho Mail, Brevo...) and restart. See docs/billing-and-plans.md.</p>}
        </div>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="bg-slate-50 text-left text-xs uppercase text-slate-500">
            <tr><th className="px-4 py-2">When</th><th className="px-4 py-2">Company</th><th className="px-4 py-2">Email</th><th className="px-4 py-2">To</th><th className="px-4 py-2">How</th><th className="px-4 py-2">Status</th></tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {emails.map((e) => (
              <tr key={e._id} className="cursor-pointer hover:bg-slate-50" onClick={() => setViewing(e)}>
                <td className="whitespace-nowrap px-4 py-2.5 text-xs text-slate-500">{formatDateTime(e.createdAt)}</td>
                <td className="px-4 py-2.5">{e.company || '-'}</td>
                <td className="px-4 py-2.5"><p className="text-slate-800">{e.label}</p><p className="max-w-md truncate text-xs text-slate-500">{e.subject}</p></td>
                <td className="px-4 py-2.5 text-xs text-slate-500">{e.to.join(', ')}</td>
                <td className="px-4 py-2.5 text-xs text-slate-500">{{ auto: 'Automatic', manual: 'By you', event: 'On payment / sign-up' }[e.trigger]}</td>
                <td className="px-4 py-2.5"><Badge tone={EMAIL_STATUS[e.status].tone}>{EMAIL_STATUS[e.status].label}</Badge></td>
              </tr>
            ))}
            {!emails.length && <tr><td colSpan={6} className="px-4 py-8 text-center text-sm text-slate-500">No emails yet.</td></tr>}
          </tbody>
        </table>
      </div>

      {viewing && (
        <Modal open size="lg" onClose={() => setViewing(null)} title={viewing.subject} subtitle={`To ${viewing.to.join(', ')} · ${formatDateTime(viewing.createdAt)}`}>
          <div className="mb-3 flex items-center gap-2">
            <Badge tone={EMAIL_STATUS[viewing.status].tone}>{EMAIL_STATUS[viewing.status].label}</Badge>
            {(viewing.note || viewing.error) && <span className="text-xs text-slate-500">{viewing.error || viewing.note}</span>}
          </div>
          <pre className="whitespace-pre-wrap rounded-lg bg-slate-50 p-4 font-sans text-sm leading-relaxed text-slate-700">{viewing.text}</pre>
        </Modal>
      )}
      {testing && <TestEmailModal onClose={() => setTesting(false)} />}
    </>
  );
}

export default function PlatformPage() {
  const { data: summaryRes, isLoading, error } = usePlatformSummaryQuery();
  const { data: tenantsRes } = usePlatformTenantsQuery();
  const { data: paymentsRes } = usePlatformPaymentsQuery();
  const [tab, setTab] = useState('companies');
  const [recording, setRecording] = useState(null);
  const [adding, setAdding] = useState(false);
  const [opened, setOpened] = useState(null);

  if (isLoading) return <Spinner />;
  if (error) return <ErrorNote error={error} />;
  const s = summaryRes.data;
  const tenants = tenantsRes?.data || [];
  const payments = paymentsRes?.data || [];
  const counts = s.byFollowUp || {};
  const toCall = tenants.filter((t) => t.followUp?.group === 'call');

  return (
    <>
      <PageHeader title="Customers & revenue" description="Every company using StockFlow Cloud. Only the StockFlow team can see this page.">
        <Button icon={Plus} onClick={() => setAdding(true)}>Add customer</Button>
      </PageHeader>

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard label="MRR" value={money(s.mrr)} hint={`ARR ${money(s.arr)} · ${s.companies} companies · before GST`} icon={TrendingUp} />
        <StatCard label="Collected this month" value={money(rupees(s.collectedThisMonth))} hint={`${s.paymentsThisMonth} payment${s.paymentsThisMonth === 1 ? '' : 's'} · GST ${money(rupees(s.gstThisMonth))}`} icon={IndianRupee} tone="teal" />
        <StatCard label="To collect in 7 days" value={money(rupees(s.dueThisWeek))} hint={`${counts.due_soon || 0} renewal${counts.due_soon === 1 ? '' : 's'} due + overdue`} icon={CalendarClock} tone="sky" />
        <StatCard label="Need a call" value={counts.call || 0} hint={`Overdue or trial ending · ${counts.closed || 0} plans closed`} icon={AlertTriangle} tone="amber" />
      </div>

      {toCall.length > 0 && <FollowUpCard tenants={toCall} onRecord={setRecording} />}

      <div className="mt-6">
        <Tabs value={tab} onChange={setTab} tabs={[
          { value: 'companies', label: 'Companies', count: tenants.length },
          { value: 'quotes', label: 'Quotes', count: (s.quotes?.requested || 0) + (s.quotes?.accepted || 0) || undefined },
          { value: 'payments', label: 'Payments', count: payments.length },
          { value: 'prices', label: 'Price book' },
          { value: 'health', label: 'Integration health' },
          { value: 'emails', label: 'Emails & reminders' },
          { value: 'activity', label: 'Owner activity' },
        ]} />
      </div>
      <Card padded={false} className="mt-4">
        {tab === 'companies' && <CompaniesTable tenants={tenants} counts={counts} onRecord={setRecording} onOpen={(t) => setOpened(t._id)} />}
        {tab === 'quotes' && <QuotesPanel />}
        {tab === 'payments' && <PaymentsTable payments={payments} />}
        {tab === 'prices' && <PriceBookPanel />}
        {tab === 'health' && <IntegrationHealthPanel />}
        {tab === 'emails' && <EmailsPanel />}
        {tab === 'activity' && <OwnerActivity />}
      </Card>
      {recording && <RecordPaymentModal tenant={recording} onClose={() => setRecording(null)} />}
      {adding && <AddCompanyModal onClose={() => setAdding(false)} />}
      {opened && <CompanyDetail tenantId={opened} onClose={() => setOpened(null)} />}
    </>
  );
}
