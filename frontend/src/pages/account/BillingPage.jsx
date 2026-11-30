// Billing screen for the customer's admin: current plan, usage, choose or
// change plan / custom modules, pay, and download GST invoices.

import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router';
import { Check, CreditCard, FileText, Minus, Plus, Printer, Sparkles, Undo2 } from 'lucide-react';
import {
  useCancelChangeMutation, useCatalogQuery, useChangePlanMutation, useQuoteMutation, useSubscriptionQuery, useBillingInvoiceQuery,
  useBillingHistoryQuery,
} from '../../features/billing/billingApi';
import QuotesCard from '../../components/billing/QuotesCard';
import EntitlementHistory from '../../components/billing/EntitlementHistory';
import { useNotify } from '../../hooks/useNotify';
import { usePayment } from '../../components/billing/usePayment';
import { Badge, Button, Card, EmptyState, ErrorNote, PageHeader, Spinner, cx } from '../../components/ui';
import Modal from '../../components/common/Modal';
import { formatDate, humanize, money, moneyExact } from '../../utils/format';
import { LEGACY_PLAN_NAMES, MODULE_LABELS, STATE_LABELS, rupees } from '../../utils/plans';

const limitText = (n, word) => (n === null || n === undefined ? `Unlimited ${word}` : `${n} ${word}`);

function UsageBar({ label, used, limit }) {
  const pct = limit ? Math.min(100, Math.round((used / limit) * 100)) : 0;
  return (
    <div>
      <div className="mb-1 flex justify-between text-xs">
        <span className="font-medium text-slate-600">{label}</span>
        <span className="tabular text-slate-500">{used} / {limit ?? '∞'}</span>
      </div>
      <div className="h-1.5 overflow-hidden rounded-full bg-slate-100">
        <div className={cx('h-full rounded-full', pct >= 100 ? 'bg-rose-500' : pct >= 80 ? 'bg-amber-500' : 'bg-brand-500')} style={{ width: limit ? `${pct}%` : '0%' }} />
      </div>
    </div>
  );
}

function Stepper({ value, onChange, max = 50 }) {
  return (
    <div className="inline-flex items-center rounded-lg border border-slate-300">
      <button type="button" className="p-1.5 text-slate-500 hover:bg-slate-50 disabled:opacity-40" disabled={value <= 0} onClick={() => onChange(value - 1)} aria-label="Fewer"><Minus className="h-3.5 w-3.5" /></button>
      <span className="tabular w-8 text-center text-sm font-medium">{value}</span>
      <button type="button" className="p-1.5 text-slate-500 hover:bg-slate-50 disabled:opacity-40" disabled={value >= max} onClick={() => onChange(value + 1)} aria-label="More"><Plus className="h-3.5 w-3.5" /></button>
    </div>
  );
}

function CurrentPlan({ overview, onRenew, onCancelPlan, busy }) {
  const [cancelChange, { isLoading: undoing }] = useCancelChangeMutation();
  const notify = useNotify();
  const { subscription: sub, usage } = overview;
  const state = STATE_LABELS[sub.state];

  let when = null;
  if (sub.state === 'trialing') when = `Trial ends ${formatDate(sub.trialEndsAt)} · ${sub.daysLeft} days left`;
  else if (sub.state === 'active') when = `${humanize(sub.cycle)} · renews ${formatDate(sub.currentPeriodEnd)}`;
  else if (sub.state === 'past_due') when = `Expired ${formatDate(sub.currentPeriodEnd)} · ${sub.daysLeft} days of grace left`;
  else if (sub.state === 'expired') when = 'Read-only until renewed';

  return (
    <Card>
      <div className="grid gap-6 lg:grid-cols-[1.4fr_1fr]">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-lg font-semibold text-slate-900">{sub.planName} plan</h2>
            <Badge tone={state.tone}>{state.label}</Badge>
            {sub.extraUnits > 0 && <Badge tone="indigo">+{sub.extraUnits} extra unit{sub.extraUnits > 1 ? 's' : ''}</Badge>}
            {sub.addOns?.length > 0 && <Badge tone="indigo">+ {sub.addOns.map((m) => MODULE_LABELS[m] || m).join(', ')}</Badge>}
          </div>
          {when && <p className="mt-1 text-sm text-slate-500">{when}</p>}
          <div className="mt-4 flex flex-wrap gap-1.5">
            {Object.keys(MODULE_LABELS).map((m) => (
              <Badge key={m} tone={sub.modules.includes(m) ? 'green' : 'gray'} className={sub.modules.includes(m) ? '' : 'line-through opacity-60'}>
                {MODULE_LABELS[m]}
              </Badge>
            ))}
          </div>

          {sub.contract && (
            <div className="mt-4 rounded-lg border border-violet-200 bg-violet-50 px-3 py-2 text-sm text-violet-900">
              <b>Your agreement with StockFlow{sub.contract.number ? ` (${sub.contract.number})` : ''}</b>
              {sub.contract.periodPrice != null && <> · {money(sub.contract.periodPrice)} per {sub.contract.cycle === 'yearly' ? 'year' : 'month'} + GST</>}
              {sub.contract.endsAt ? <> · until {formatDate(sub.contract.endsAt)}</> : null}
              <span className="block text-xs text-violet-700">Agreed limits and modules replace the plan&apos;s while it runs; renewals use the agreed price.</span>
            </div>
          )}

          {sub.nextSelection && (
            <div className="mt-4 flex flex-wrap items-center gap-3 rounded-lg border border-sky-200 bg-sky-50 px-3 py-2 text-sm text-sky-900">
              <span className="flex-1">
                Scheduled: moving to <b>{sub.nextSelection.plan === 'enterprise' ? 'an Enterprise (custom) plan' : humanize(sub.nextSelection.plan)}</b> on {formatDate(sub.currentPeriodEnd)}.
              </span>
              <Button size="sm" variant="secondary" icon={Undo2} loading={undoing} onClick={() => notify.run(cancelChange(), 'Kept your current plan')}>Keep current plan</Button>
            </div>
          )}

          <div className="mt-5 flex flex-wrap gap-2">
            {sub.renewal && (
              <Button icon={CreditCard} loading={busy} onClick={() => onRenew(sub.renewal)}>
                {sub.state === 'past_due' ? 'Renew now' : 'Pay next period early'}
              </Button>
            )}
            {['active', 'past_due'].includes(sub.state) && sub.nextSelection?.plan !== 'free' && (
              <Button variant="ghost" onClick={onCancelPlan}>Cancel plan</Button>
            )}
          </div>
        </div>

        <div className="space-y-3 rounded-lg bg-slate-50 p-4">
          <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Usage</p>
          <UsageBar label="Active business units" used={usage.units} limit={sub.limits.units} />
          <UsageBar label="Active users" used={usage.users} limit={sub.limits.users} />
          {sub.limits.invoicesPerMonth && <UsageBar label="Invoices this month" used={usage.invoicesThisMonth} limit={sub.limits.invoicesPerMonth} />}
          {usage.warehouses !== undefined && <UsageBar label="Warehouses" used={usage.warehouses} limit={sub.limits.warehouses} />}
          {usage.connectors !== undefined && <UsageBar label="Integrations" used={usage.connectors} limit={sub.limits.connectors} />}
        </div>
      </div>
    </Card>
  );
}

function PlanCard({ plan, cycle, current, onChoose, catalog }) {
  const monthly = cycle === 'yearly' ? Math.round((plan.price * catalog.yearlyMonthsCharged) / 12) : plan.price;
  const saves = plan.alaCarte - plan.price;
  return (
    <div className={cx('relative flex flex-col rounded-xl border bg-white p-5 shadow-sm', plan.popular ? 'border-brand-500 ring-1 ring-brand-500' : 'border-slate-200')}>
      {plan.popular && <span className="absolute -top-2.5 left-5 rounded-full bg-brand-600 px-2 py-0.5 text-[11px] font-semibold text-white">Most popular</span>}
      <h3 className="font-semibold text-slate-900">{plan.name}</h3>
      <p className="mt-1 min-h-[2.5rem] text-xs text-slate-500">{plan.blurb}</p>
      <p className="mt-3">
        <span className="tabular text-2xl font-semibold text-slate-900">{money(monthly)}</span>
        <span className="text-sm text-slate-500">/month</span>
      </p>
      <p className="h-4 text-xs text-slate-400">
        {plan.price === 0 ? 'Free forever' : cycle === 'yearly' ? `${money(plan.yearlyPrice)} billed yearly + GST` : 'billed monthly + GST'}
      </p>
      {plan.price > 0 && saves > 0 && <p className="mt-2 text-xs font-medium text-emerald-700">Saves {money(saves)}/month vs. buying modules separately</p>}
      <ul className="mt-4 flex-1 space-y-1.5 text-sm text-slate-600">
        <li className="flex gap-2"><Check className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />{limitText(plan.units, plan.units === 1 ? 'business unit' : 'business units')}</li>
        <li className="flex gap-2"><Check className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />{limitText(plan.users, 'users')}</li>
        {plan.invoicesPerMonth && <li className="flex gap-2"><Check className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />{plan.invoicesPerMonth} invoices a month</li>}
        {plan.modules.map((m) => <li key={m} className="flex gap-2"><Check className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />{MODULE_LABELS[m]}</li>)}
        {plan.extras.map((e) => <li key={e} className="flex gap-2"><Sparkles className="mt-0.5 h-4 w-4 shrink-0 text-brand-600" />{e}</li>)}
      </ul>
      <Button className="mt-5 w-full" variant={plan.popular ? 'primary' : 'secondary'} disabled={current} onClick={onChoose}>
        {current ? 'Your plan' : plan.price === 0 ? 'Switch to Free' : `Choose ${plan.name}`}
      </Button>
    </div>
  );
}

function CustomBuilder({ catalog, cycle, initialModules, onReview }) {
  const [picked, setPicked] = useState(() => new Set(['inventory', ...initialModules]));
  const [extraUnits, setExtraUnits] = useState(0);
  useEffect(() => {
    if (initialModules.length) setPicked((p) => new Set([...p, ...initialModules]));
  }, [initialModules]);

  const toggle = (id) => setPicked((p) => {
    const next = new Set(p);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });
  const monthly = catalog.modules.filter((m) => picked.has(m.id)).reduce((s, m) => s + m.price, 0) + extraUnits * catalog.extraUnitPrice;
  const shown = cycle === 'yearly' ? Math.round((monthly * catalog.yearlyMonthsCharged) / 12) : monthly;

  return (
    <Card title="Build your own plan (Enterprise)" action={<span className="text-xs text-slate-500">Pay only for the modules you use</span>}>
      <div id="custom-plan" className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
        {catalog.modules.map((m) => (
          <label key={m.id} className={cx('flex cursor-pointer gap-3 rounded-lg border p-3 text-sm', picked.has(m.id) ? 'border-brand-500 bg-brand-50/50' : 'border-slate-200 hover:border-slate-300', m.core && 'cursor-default')}>
            <input type="checkbox" className="mt-0.5 accent-brand-600" checked={picked.has(m.id)} disabled={m.core} onChange={() => toggle(m.id)} />
            <span className="flex-1">
              <span className="flex justify-between gap-2 font-medium text-slate-800">
                {m.name}
                <span className="tabular whitespace-nowrap text-slate-600">{money(m.price)}/mo</span>
              </span>
              <span className="mt-0.5 block text-xs text-slate-500">{m.core ? 'Always included. ' : ''}{m.summary}</span>
            </span>
          </label>
        ))}
      </div>
      <div className="mt-4 flex flex-wrap items-center justify-between gap-4 border-t border-slate-100 pt-4">
        <div className="flex items-center gap-3 text-sm text-slate-600">
          <span>Business units: 1 included +</span>
          <Stepper value={extraUnits} onChange={setExtraUnits} />
          <span className="text-xs text-slate-400">{money(catalog.extraUnitPrice)}/unit/month</span>
        </div>
        <div className="flex items-center gap-4">
          <p className="text-sm text-slate-600"><span className="tabular text-xl font-semibold text-slate-900">{money(shown)}</span>/month + GST</p>
          <Button onClick={() => onReview({ plan: 'enterprise', modules: [...picked], extraUnits, cycle })}>Review price</Button>
        </div>
      </div>
    </Card>
  );
}

const KIND_TEXT = {
  new: 'Your plan starts as soon as the payment goes through.',
  upgrade: 'Starts today. The unused part of what you already paid is taken off.',
  renewal: 'Added on top of your current period - you lose no days by paying early.',
  downgrade: 'Cheaper than today, so nothing to pay now. You keep your current plan until the period ends, then switch.',
};

function QuoteModal({ quote, onClose, onPay, onSchedule, busy }) {
  if (!quote) return null;
  const free = quote.selection.plan === 'free';
  return (
    <Modal
      open
      onClose={onClose}
      title={`${quote.package.name} plan${free ? '' : ` · ${quote.selection.cycle}`}`}
      subtitle={free ? 'Free forever, with limits.' : KIND_TEXT[quote.kind]}
      footer={(
        <>
          <Button variant="secondary" onClick={onClose}>Back</Button>
          {quote.payable
            ? <Button icon={CreditCard} loading={busy} onClick={onPay}>Pay {moneyExact(rupees(quote.total))}</Button>
            : <Button loading={busy} onClick={onSchedule}>{free ? 'Switch to Free' : 'Schedule change'}</Button>}
        </>
      )}
    >
      <div className="mb-4 flex flex-wrap gap-1.5">
        {quote.package.modules.map((m) => <Badge key={m} tone="green">{MODULE_LABELS[m]}</Badge>)}
        <Badge tone="indigo">{limitText(quote.package.units, 'units')}</Badge>
        <Badge tone="indigo">{limitText(quote.package.users, 'users')}</Badge>
      </div>
      {!free && (
        <table className="w-full text-sm">
          <tbody className="divide-y divide-slate-100">
            {quote.lines.map((l) => (
              <tr key={l.label}><td className="py-1.5 text-slate-600">{l.label}</td><td className="tabular py-1.5 text-right">{moneyExact(rupees(l.amount))}</td></tr>
            ))}
            {quote.credit > 0 && (
              <tr><td className="py-1.5 text-emerald-700">Credit for unused days of current plan</td><td className="tabular py-1.5 text-right text-emerald-700">− {moneyExact(rupees(quote.credit))}</td></tr>
            )}
            <tr><td className="py-1.5 text-slate-600">Taxable value</td><td className="tabular py-1.5 text-right">{moneyExact(rupees(quote.taxable))}</td></tr>
            {quote.gst.kind === 'IGST'
              ? <tr><td className="py-1.5 text-slate-600">IGST 18%</td><td className="tabular py-1.5 text-right">{moneyExact(rupees(quote.gst.igst))}</td></tr>
              : (
                <>
                  <tr><td className="py-1.5 text-slate-600">CGST 9%</td><td className="tabular py-1.5 text-right">{moneyExact(rupees(quote.gst.cgst))}</td></tr>
                  <tr><td className="py-1.5 text-slate-600">SGST 9%</td><td className="tabular py-1.5 text-right">{moneyExact(rupees(quote.gst.sgst))}</td></tr>
                </>
              )}
            <tr className="font-semibold text-slate-900"><td className="py-2">{quote.payable ? 'Total to pay' : 'Price at next renewal'}</td><td className="tabular py-2 text-right">{moneyExact(rupees(quote.total))}</td></tr>
          </tbody>
        </table>
      )}
      {quote.alaCarteMonthly > quote.monthlyPrice && (
        <p className="mt-3 text-xs text-emerald-700">You save {money(rupees(quote.alaCarteMonthly - quote.monthlyPrice))} a month compared with buying these modules separately.</p>
      )}
      {quote.payable && <p className="mt-3 text-xs text-slate-400">Pay by UPI, card or netbanking through Razorpay. A GST invoice is issued immediately.</p>}
    </Modal>
  );
}

function InvoiceModal({ id, onClose }) {
  const { data, isLoading } = useBillingInvoiceQuery(id, { skip: !id });
  const inv = data?.data;
  return (
    <Modal open={Boolean(id)} onClose={onClose} size="lg" title={inv ? `Tax invoice ${inv.invoiceNumber}` : 'Invoice'}
      footer={<Button variant="secondary" icon={Printer} onClick={() => window.print()}>Print</Button>}>
      {isLoading || !inv ? <Spinner /> : (
        <div className="text-sm">
          <div className="grid grid-cols-2 gap-4">
            <div>
              <p className="text-xs uppercase text-slate-400">From</p>
              <p className="font-medium">{inv.seller.name}</p>
              <p className="text-slate-500">State: {inv.seller.state}{inv.seller.gstin ? ` · GSTIN ${inv.seller.gstin}` : ''}</p>
            </div>
            <div>
              <p className="text-xs uppercase text-slate-400">Billed to</p>
              <p className="font-medium">{inv.billedTo.name}</p>
              <p className="text-slate-500">State: {inv.billedTo.state}{inv.billedTo.gstin ? ` · GSTIN ${inv.billedTo.gstin}` : ''}</p>
            </div>
          </div>
          <p className="mt-3 text-slate-500">Paid {formatDate(inv.paidAt)} · {humanize(inv.method || inv.provider)}{inv.reference ? ` · Ref ${inv.reference}` : ''} · Service period {formatDate(inv.periodStart)} – {formatDate(inv.periodEnd)}</p>
          <p className="text-xs text-slate-400">SAC 997331 (software as a service)</p>
          <table className="mt-4 w-full">
            <tbody className="divide-y divide-slate-100">
              {inv.lines.map((l) => <tr key={l.label}><td className="py-1.5">{l.label}</td><td className="tabular py-1.5 text-right">{moneyExact(rupees(l.amount))}</td></tr>)}
              {inv.credit > 0 && <tr><td className="py-1.5">Less: credit for unused period</td><td className="tabular py-1.5 text-right">− {moneyExact(rupees(inv.credit))}</td></tr>}
              <tr><td className="py-1.5">Taxable value</td><td className="tabular py-1.5 text-right">{moneyExact(rupees(inv.taxable))}</td></tr>
              {inv.gst.kind === 'IGST'
                ? <tr><td className="py-1.5">IGST @ 18%</td><td className="tabular py-1.5 text-right">{moneyExact(rupees(inv.gst.igst))}</td></tr>
                : (
                  <>
                    <tr><td className="py-1.5">CGST @ 9%</td><td className="tabular py-1.5 text-right">{moneyExact(rupees(inv.gst.cgst))}</td></tr>
                    <tr><td className="py-1.5">SGST @ 9%</td><td className="tabular py-1.5 text-right">{moneyExact(rupees(inv.gst.sgst))}</td></tr>
                  </>
                )}
              <tr className="font-semibold"><td className="py-2">Total paid</td><td className="tabular py-2 text-right">{moneyExact(rupees(inv.amount))}</td></tr>
            </tbody>
          </table>
        </div>
      )}
    </Modal>
  );
}

// Stage 10: modules on top of a standard plan. A module the plan already has
// can't be picked (the server refuses it too), so nothing is charged twice.
function AddOnsCard({ catalog, sub, cycle, extraUnits, onReview }) {
  const standard = catalog.plans.filter((p) => p.price > 0);
  const startPlan = standard.some((p) => p.id === sub.plan) && ['active', 'past_due'].includes(sub.state) ? sub.plan : standard[0]?.id;
  const [planId, setPlanId] = useState(startPlan);
  const [picked, setPicked] = useState(planId === sub.plan ? sub.addOns || [] : []);
  const plan = catalog.plans.find((p) => p.id === planId);
  if (!plan) return null;
  const available = catalog.modules.filter((m) => !m.core && !plan.modules.includes(m.id));
  const monthly = plan.price + picked.reduce((t, id) => t + (catalog.modules.find((m) => m.id === id)?.price || 0), 0) + extraUnits * catalog.extraUnitPrice;
  const unchanged = planId === sub.plan && [...picked].sort().join() === [...(sub.addOns || [])].sort().join() && sub.cycle === cycle && ['active'].includes(sub.state) && !extraUnits;
  return (
    <Card title="Add modules to a plan" action={<span className="text-xs text-slate-500">Keep your plan, add only what you need</span>}>
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <span className="text-slate-600">Plan</span>
        <div className="inline-flex rounded-lg border border-slate-300 bg-white p-0.5">
          {standard.map((p) => (
            <button key={p.id} type="button" onClick={() => { setPlanId(p.id); setPicked(p.id === sub.plan ? sub.addOns || [] : []); }}
              className={cx('rounded-md px-3 py-1', planId === p.id ? 'bg-slate-800 text-white' : 'text-slate-600')}>{p.name}</button>
          ))}
        </div>
      </div>
      {available.length === 0 ? <p className="mt-3 text-sm text-slate-500">{plan.name} already includes every module.</p> : (
        <div className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {available.map((m) => {
            const on = picked.includes(m.id);
            return (
              <label key={m.id} className={cx('flex cursor-pointer gap-2 rounded-lg border p-3 text-sm', on ? 'border-brand-500 bg-brand-50' : 'border-slate-200')}>
                <input type="checkbox" checked={on} onChange={() => setPicked(on ? picked.filter((x) => x !== m.id) : [...picked, m.id])} />
                <span><b>{m.name}</b> <span className="text-slate-500">+{money(m.price)}/mo</span><span className="block text-xs text-slate-500">{m.summary}</span></span>
              </label>
            );
          })}
        </div>
      )}
      <p className="mt-2 text-xs text-slate-400">In {plan.name} already: {plan.modules.map((m) => MODULE_LABELS[m] || m).join(', ')}</p>
      <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-slate-600"><span className="tabular text-lg font-semibold text-slate-900">{money(monthly)}</span>/month{cycle === 'yearly' ? ` · ${money(monthly * catalog.yearlyMonthsCharged)} billed yearly` : ''} + GST</p>
        <Button disabled={unchanged} onClick={() => onReview({ plan: planId, addOns: picked, cycle, extraUnits })}>Review price</Button>
      </div>
    </Card>
  );
}

function HistoryCard() {
  const { data } = useBillingHistoryQuery({ limit: 20 });
  return (
    <Card title="Plan history" padded={false}>
      <EntitlementHistory rows={data?.data || []} empty="Changes to your plan, modules and limits will appear here." />
    </Card>
  );
}

export default function BillingPage() {
  const notify = useNotify();
  const [params] = useSearchParams();
  const { data: catalogRes, isLoading: loadingCatalog } = useCatalogQuery();
  const { data: overviewRes, isLoading, error } = useSubscriptionQuery();
  const [getQuote, { isLoading: quoting }] = useQuoteMutation();
  const [changePlan, { isLoading: changing }] = useChangePlanMutation();
  const [cycle, setCycle] = useState('yearly');
  const [extraUnits, setExtraUnits] = useState(0);
  const [quote, setQuote] = useState(null);
  const [invoiceId, setInvoiceId] = useState(null);
  const payment = usePayment({ onPaid: () => setQuote(null) });

  const addModule = params.get('add');
  const initialModules = useMemo(() => (addModule && MODULE_LABELS[addModule] ? [addModule] : []), [addModule]);
  useEffect(() => {
    if (addModule) document.getElementById('custom-plan')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, [addModule, catalogRes]);

  if (isLoading || loadingCatalog) return <Spinner />;
  if (error) return <ErrorNote error={error} />;
  const catalog = catalogRes.data;
  const overview = overviewRes.data;
  const sub = overview.subscription;

  const review = async (selection) => {
    const res = await notify.run(getQuote(selection));
    if (res) setQuote(res.data);
  };
  const schedule = async () => {
    const res = await notify.run(changePlan(quote.selection), (r) => r.data.message);
    if (res) setQuote(null);
  };
  const isCurrent = (planId) => sub.plan === planId && ['active', 'free'].includes(sub.state) && !sub.extraUnits && extraUnits === 0
    && (planId === 'free' || sub.cycle === cycle);

  return (
    <>
      <PageHeader title="Plan & billing" description={`${overview.company.name} · prices in INR, GST extra`} />

      <div className="space-y-6">
        <CurrentPlan overview={overview} busy={payment.busy || quoting} onRenew={review} onCancelPlan={() => review({ plan: 'free' })} />

        <div>
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-base font-semibold text-slate-900">Plans</h2>
            <div className="flex flex-wrap items-center gap-4">
              <div className="flex items-center gap-2 text-sm text-slate-600">
                Extra units <Stepper value={extraUnits} onChange={setExtraUnits} />
                <span className="text-xs text-slate-400">{money(catalog.extraUnitPrice)} each/month</span>
              </div>
              <div className="inline-flex rounded-lg border border-slate-300 bg-white p-0.5 text-sm">
                {['monthly', 'yearly'].map((c) => (
                  <button key={c} type="button" onClick={() => setCycle(c)} className={cx('rounded-md px-3 py-1', cycle === c ? 'bg-brand-600 text-white' : 'text-slate-600')}>
                    {c === 'monthly' ? 'Monthly' : `Yearly · ${12 - catalog.yearlyMonthsCharged} months free`}
                  </button>
                ))}
              </div>
            </div>
          </div>
          {catalog.nextPriceChange && (
            <p className="mb-3 rounded-lg bg-sky-50 px-3 py-2 text-sm text-sky-900">
              New prices apply from {formatDate(catalog.nextPriceChange.effectiveFrom)}. A plan you pay for keeps its current price until its renewal.
            </p>
          )}
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            {catalog.plans.map((p) => (
              <PlanCard key={p.id} plan={p} cycle={cycle} catalog={catalog} current={isCurrent(p.id)}
                onChoose={() => review({ plan: p.id, cycle, extraUnits: p.id === 'free' ? 0 : extraUnits })} />
            ))}
          </div>
          <p className="mt-3 text-xs text-slate-500">
            Every plan starts with a {catalog.trialDays}-day free trial of Growth. If a payment is missed you get {catalog.graceDays} days of grace, then the account becomes read-only - your data is never deleted.
            Need more than Business, or a special contract? Use &ldquo;Ask for a quote&rdquo; below - we can set a custom price, payable online or by bank transfer.
          </p>
        </div>

        <AddOnsCard catalog={catalog} sub={sub} cycle={cycle} extraUnits={extraUnits} onReview={review} />

        <CustomBuilder catalog={catalog} cycle={cycle} initialModules={initialModules} onReview={review} />

        <QuotesCard sub={sub} paying={payment.busy} onPayQuote={(q) => payment.start(null, { quoteId: q._id })} />

        <Card title="Payment history" padded={false}>
          {overview.payments.length === 0 ? (
            <EmptyState icon={FileText} title="No payments yet">GST invoices for your payments will appear here.</EmptyState>
          ) : (
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-left text-xs uppercase text-slate-500">
                <tr><th className="px-5 py-2">Invoice</th><th className="px-5 py-2">Paid on</th><th className="px-5 py-2">Plan</th><th className="px-5 py-2">Method</th><th className="px-5 py-2 text-right">Amount</th><th /></tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {overview.payments.map((p) => (
                  <tr key={p._id}>
                    <td className="px-5 py-2.5 font-mono text-xs">{p.invoiceNumber}</td>
                    <td className="px-5 py-2.5">{formatDate(p.paidAt)}</td>
                    <td className="px-5 py-2.5">{humanize(LEGACY_PLAN_NAMES[p.selection.plan] || p.selection.plan)} · {p.selection.cycle}</td>
                    <td className="px-5 py-2.5">{humanize(p.method || p.provider)}</td>
                    <td className="tabular px-5 py-2.5 text-right">{moneyExact(rupees(p.amount))}</td>
                    <td className="px-5 py-2.5 text-right"><Button size="sm" variant="ghost" icon={FileText} onClick={() => setInvoiceId(p._id)}>View</Button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>

        <HistoryCard />
      </div>

      <QuoteModal quote={quote} busy={payment.busy || changing} onClose={() => setQuote(null)}
        onPay={() => { const { selection } = quote; setQuote(null); payment.start(selection); }} onSchedule={schedule} />
      <InvoiceModal id={invoiceId} onClose={() => setInvoiceId(null)} />
      {payment.modal}
    </>
  );
}
