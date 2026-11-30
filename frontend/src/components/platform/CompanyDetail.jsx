// One company for the StockFlow owner (Stage 10): usage against every
// limit, the contract (agreed price, extra modules, limits, dates), quotes,
// payments and the entitlement history.

import { useState } from 'react';
import { FileSignature, Send, XOctagon } from 'lucide-react';
import { useEndContractMutation, usePlatformTenantQuery, useUpdateContractMutation } from '../../features/billing/billingApi';
import { useNotify } from '../../hooks/useNotify';
import { Badge, Button, ErrorNote, Field, FieldGroup, Input, Select, Spinner, Tabs, Textarea } from '../ui';
import Modal from '../common/Modal';
import EntitlementHistory from '../billing/EntitlementHistory';
import QuoteEditor from './QuoteEditor';
import { QuoteSummary } from './QuotesPanel';
import { formatDate, humanize, money, moneyExact } from '../../utils/format';
import { LIMIT_LABELS, MODULE_LABELS, QUOTE_STATUS, STATE_LABELS, limitText, rupees } from '../../utils/plans';

const toDateInput = (d) => (d ? new Date(d).toISOString().slice(0, 10) : '');

function UsageTable({ sub, usage }) {
  return (
    <table className="w-full text-sm">
      <thead className="text-left text-xs uppercase text-slate-500"><tr><th className="py-1">Limit</th><th className="py-1 text-right">Used</th><th className="py-1 text-right">Allowed</th><th className="py-1 text-right">Plan gives</th></tr></thead>
      <tbody className="divide-y divide-slate-100">
        {Object.entries(LIMIT_LABELS).map(([k, label]) => {
          const usedKey = k === 'invoicesPerMonth' ? 'invoicesThisMonth' : k;
          if (usage?.[usedKey] === undefined && k === 'whatsappMessagesPerMonth') return null; // counted on the WhatsApp page
          const used = usage?.[usedKey] ?? 0;
          const allowed = sub.limits?.[k];
          const over = allowed !== null && allowed !== undefined && used > allowed;
          const fromContract = sub.contract?.limits && sub.contract.limits[k] !== undefined && sub.contract.limits[k] !== null;
          return (
            <tr key={k}>
              <td className="py-1.5">{label}</td>
              <td className={`tabular py-1.5 text-right ${over ? 'font-semibold text-rose-600' : ''}`}>{used.toLocaleString('en-IN')}</td>
              <td className="tabular py-1.5 text-right">{limitText(allowed)}{fromContract && <Badge tone="violet" className="ml-1">contract</Badge>}</td>
              <td className="tabular py-1.5 text-right text-slate-400">{limitText(sub.planLimits?.[k])}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

function ContractForm({ detail, onDone }) {
  const notify = useNotify();
  const [update, { isLoading }] = useUpdateContractMutation();
  const c = detail.contract && !detail.contract.endedAt ? detail.contract : {};
  const [f, setF] = useState({
    number: c.number || '', periodPrice: c.periodPrice ?? '', cycle: c.cycle || detail.subscription.cycle || 'monthly',
    modules: c.modules || [], limits: Object.fromEntries(Object.entries(c.limits || {}).filter(([, v]) => v !== null && v !== undefined).map(([k, v]) => [k, String(v)])),
    startsAt: toDateInput(c.startsAt), endsAt: toDateInput(c.endsAt), notes: c.notes || '', reason: '',
  });
  const [belowUsage, setBelowUsage] = useState(null);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const planModules = detail.subscription.planModules || [];

  const submit = async (allowBelowUsage = false) => {
    const limits = {};
    for (const k of Object.keys(LIMIT_LABELS)) limits[k] = f.limits[k] === undefined || f.limits[k] === '' ? null : Number(f.limits[k]);
    const body = {
      id: detail.company._id,
      number: f.number.trim() || null,
      periodPrice: f.periodPrice === '' ? null : Number(f.periodPrice),
      cycle: f.cycle,
      modules: f.modules,
      limits,
      startsAt: f.startsAt ? new Date(f.startsAt).toISOString() : null,
      endsAt: f.endsAt ? new Date(`${f.endsAt}T23:59:59`).toISOString() : null,
      notes: f.notes.trim() || null,
      ...(f.reason.trim() && { reason: f.reason.trim() }),
      ...(allowBelowUsage && { allowBelowUsage: true }),
    };
    try {
      await update(body).unwrap();
      notify.success('Contract saved');
      onDone();
    } catch (err) {
      if (err?.data?.error?.code === 'BELOW_USAGE') setBelowUsage(err.data.error);
      else notify.error(err?.data?.error?.message || 'Could not save the contract');
    }
  };

  return (
    <div className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-4">
        <Field label="Contract no."><Input value={f.number} onChange={set('number')} placeholder="CT-2026-014" /></Field>
        <Field label="Agreed price (₹, before GST)" hint="Blank = list price"><Input type="number" min="0" value={f.periodPrice} onChange={set('periodPrice')} /></Field>
        <Field label="Per"><Select value={f.cycle} onChange={set('cycle')}><option value="monthly">Month</option><option value="yearly">Year</option></Select></Field>
        <div />
        <Field label="Starts"><Input type="date" value={f.startsAt} onChange={set('startsAt')} /></Field>
        <Field label="Ends" hint="Blank = no end date"><Input type="date" value={f.endsAt} onChange={set('endsAt')} /></Field>
      </div>
      <FieldGroup label="Extra modules on top of the plan">
        <div className="flex flex-wrap gap-2">
          {Object.entries(MODULE_LABELS).filter(([m]) => m !== 'inventory').map(([m, label]) => {
            const inPlan = planModules.includes(m);
            return (
              <label key={m} className={`inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-xs ring-1 ring-inset ${inPlan ? 'text-slate-400 ring-slate-200' : 'ring-slate-200'}`}>
                <input type="checkbox" disabled={inPlan} checked={inPlan || f.modules.includes(m)} onChange={() => setF({ ...f, modules: f.modules.includes(m) ? f.modules.filter((x) => x !== m) : [...f.modules, m] })} />
                {label}{inPlan ? ' (in plan)' : ''}
              </label>
            );
          })}
        </div>
      </FieldGroup>
      <FieldGroup label="Limits (blank = as the plan gives; -1 = unlimited)">
        <div className="grid gap-2 sm:grid-cols-3">
          {Object.entries(LIMIT_LABELS).map(([k, label]) => (
            <label key={k} className="text-xs text-slate-500">{label} <span className="text-slate-400">(plan {limitText(detail.subscription.planLimits?.[k])})</span>
              <Input type="number" min="-1" value={f.limits[k] ?? ''} onChange={(e) => setF({ ...f, limits: { ...f.limits, [k]: e.target.value } })} />
            </label>
          ))}
        </div>
      </FieldGroup>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Notes (internal)"><Textarea rows={2} value={f.notes} onChange={set('notes')} /></Field>
        <Field label="Reason for this change" hint="Goes in the history"><Textarea rows={2} value={f.reason} onChange={set('reason')} /></Field>
      </div>
      {belowUsage && (
        <div className="rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-800">
          <p className="font-medium">{belowUsage.message}</p>
          <p className="mt-1">They keep what they already have but cannot add more until they are under the limit.</p>
          <Button size="sm" variant="danger" className="mt-2" loading={isLoading} onClick={() => submit(true)}>Save anyway</Button>
        </div>
      )}
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={onDone}>Cancel</Button>
        <Button icon={FileSignature} loading={isLoading} onClick={() => submit(false)}>Save contract</Button>
      </div>
    </div>
  );
}

export default function CompanyDetail({ tenantId, onClose }) {
  const notify = useNotify();
  const { data, isLoading, error } = usePlatformTenantQuery(tenantId);
  const [endContract, { isLoading: ending }] = useEndContractMutation();
  const [tab, setTab] = useState('overview');
  const [editingContract, setEditingContract] = useState(false);
  const [quoting, setQuoting] = useState(false);
  const d = data?.data;
  const sub = d?.subscription;
  const running = sub?.contract;

  return (
    <Modal open onClose={onClose} size="xl" title={d?.company.name || 'Company'} subtitle={d ? `${d.company.contactEmail} · ${d.company.state} · joined ${formatDate(d.company.createdAt)}` : ''}>
      {isLoading && <Spinner />}
      {error && <ErrorNote error={error} />}
      {d && (
        <>
          <div className="mb-4 flex flex-wrap items-center gap-2 text-sm">
            <Badge tone={STATE_LABELS[sub.state]?.tone}>{STATE_LABELS[sub.state]?.label || sub.state}</Badge>
            <span className="font-medium">{sub.planName}{sub.cycle ? ` · ${sub.cycle}` : ''}</span>
            {sub.addOns?.length > 0 && <span className="text-slate-500">+ {sub.addOns.map((m) => MODULE_LABELS[m] || m).join(', ')}</span>}
            <span className="text-slate-400">· price list v{sub.priceVersion ?? 0}</span>
            {d.mrr > 0 && <span className="text-slate-500">· {money(d.mrr)}/mo</span>}
            <span className="ml-auto" />
            <Button size="sm" variant="secondary" icon={Send} onClick={() => setQuoting(true)}>New quote</Button>
          </div>
          <Tabs value={tab} onChange={setTab} tabs={[
            { value: 'overview', label: 'Usage & contract' },
            { value: 'quotes', label: 'Quotes', count: d.quotes.length },
            { value: 'payments', label: 'Payments', count: d.payments.length },
            { value: 'history', label: 'History', count: d.history.length },
          ]} />
          <div className="mt-4">
            {tab === 'overview' && (
              <div className="grid gap-6 lg:grid-cols-2">
                <div>
                  <p className="mb-2 text-xs font-semibold uppercase text-slate-500">Usage against limits</p>
                  <UsageTable sub={sub} usage={d.usage} />
                  <p className="mt-3 text-xs text-slate-500">Modules: {sub.modules.map((m) => MODULE_LABELS[m] || m).join(', ')}</p>
                </div>
                <div>
                  <div className="mb-2 flex items-center justify-between">
                    <p className="text-xs font-semibold uppercase text-slate-500">Contract</p>
                    {!editingContract && (
                      <div className="flex gap-1">
                        {running && <Button size="sm" variant="ghost" icon={XOctagon} loading={ending} onClick={() => notify.run(endContract({ id: d.company._id, reason: 'Ended from the owner console' }), 'Contract ended - back to the plan')}>End now</Button>}
                        <Button size="sm" variant="secondary" icon={FileSignature} onClick={() => setEditingContract(true)}>{running ? 'Change' : 'Set up contract'}</Button>
                      </div>
                    )}
                  </div>
                  {editingContract ? <ContractForm detail={d} onDone={() => setEditingContract(false)} /> : running ? (
                    <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm">
                      <dt className="text-slate-500">Number</dt><dd>{running.number || '-'}</dd>
                      <dt className="text-slate-500">Agreed price</dt><dd>{running.periodPrice != null ? `${money(running.periodPrice)} / ${running.cycle === 'yearly' ? 'year' : 'month'}` : 'List price'}</dd>
                      <dt className="text-slate-500">Extra modules</dt><dd>{running.modules?.length ? running.modules.map((m) => MODULE_LABELS[m] || m).join(', ') : '-'}</dd>
                      <dt className="text-slate-500">Runs</dt><dd>{formatDate(running.startsAt)} → {running.endsAt ? formatDate(running.endsAt) : 'no end date'}</dd>
                      {running.notes && <><dt className="text-slate-500">Notes</dt><dd>{running.notes}</dd></>}
                    </dl>
                  ) : (
                    <p className="text-sm text-slate-500">{sub.contractEndedAt ? `Last contract ended ${formatDate(sub.contractEndedAt)}. ` : ''}No contract: plan limits and list prices apply.</p>
                  )}
                </div>
              </div>
            )}
            {tab === 'quotes' && (
              <table className="w-full text-sm">
                <tbody className="divide-y divide-slate-100">
                  {d.quotes.map((q) => (
                    <tr key={q._id}>
                      <td className="py-2 pr-3 font-mono text-xs">{q.number}</td>
                      <td className="py-2 pr-3"><QuoteSummary q={q} /></td>
                      <td className="tabular py-2 pr-3 text-right">{q.offer?.periodPrice != null ? money(q.offer.periodPrice) : '-'}</td>
                      <td className="py-2"><Badge tone={(QUOTE_STATUS[q.effectiveStatus] || {}).tone}>{(QUOTE_STATUS[q.effectiveStatus] || {}).label || q.status}</Badge></td>
                    </tr>
                  ))}
                  {!d.quotes.length && <tr><td className="py-6 text-center text-slate-500">No quotes yet.</td></tr>}
                </tbody>
              </table>
            )}
            {tab === 'payments' && (
              <table className="w-full text-sm">
                <tbody className="divide-y divide-slate-100">
                  {d.payments.map((p) => (
                    <tr key={p._id}>
                      <td className="py-2 pr-3 font-mono text-xs">{p.invoiceNumber}</td>
                      <td className="py-2 pr-3">{humanize(p.selection?.plan)} · {p.selection?.cycle}{p.quote ? ' · quote' : ''}</td>
                      <td className="py-2 pr-3">{humanize(p.method || p.provider)}{p.reference ? ` · ${p.reference}` : ''}</td>
                      <td className="py-2 pr-3">{formatDate(p.paidAt)}</td>
                      <td className="tabular py-2 text-right">{moneyExact(rupees(p.amount))}</td>
                    </tr>
                  ))}
                  {!d.payments.length && <tr><td className="py-6 text-center text-slate-500">No payments yet.</td></tr>}
                </tbody>
              </table>
            )}
            {tab === 'history' && <div className="-mx-4"><EntitlementHistory rows={d.history} /></div>}
          </div>
          {quoting && <QuoteEditor tenant={{ _id: d.company._id, name: d.company.name, plan: sub.plan, cycle: sub.cycle }} onClose={() => setQuoting(false)} />}
        </>
      )}
    </Modal>
  );
}
