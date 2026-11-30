// The owner writes or revises a quote (Stage 10): a package from the price
// book in force, optional higher limits, the agreed price per period, how
// long the quote is valid and how long the deal runs. The list price is
// worked out live so the discount is visible before sending.

import { useState } from 'react';
import { Send } from 'lucide-react';
import { useCatalogQuery, useCreateQuoteForMutation, useSendQuoteMutation } from '../../features/billing/billingApi';
import { useNotify } from '../../hooks/useNotify';
import { Button, Field, FieldGroup, Input, Select, Textarea } from '../ui';
import Modal from '../common/Modal';
import { money } from '../../utils/format';
import { LIMIT_LABELS, MODULE_LABELS } from '../../utils/plans';

// Same arithmetic as the server's resolveSelection (the server re-checks it).
export function listPriceOf(catalog, sel) {
  if (!catalog || !sel.plan) return 0;
  const months = sel.cycle === 'yearly' ? catalog.yearlyMonthsCharged : 1;
  const price = (id) => catalog.modules.find((m) => m.id === id)?.price || 0;
  const units = (sel.extraUnits || 0) * catalog.extraUnitPrice;
  if (sel.plan === 'enterprise') {
    const picked = [...new Set(['inventory', ...(sel.modules || [])])];
    return (picked.reduce((s, m) => s + price(m), 0) + units) * months;
  }
  const plan = catalog.plans.find((p) => p.id === sel.plan);
  return ((plan?.price || 0) + (sel.addOns || []).reduce((s, m) => s + price(m), 0) + units) * months;
}

// What a request asked for, as a starting offer.
function fromRequest(quote, tenant, catalog) {
  if (quote?.offer?.selection?.plan) {
    const o = quote.offer;
    return {
      plan: o.selection.plan, cycle: o.selection.cycle, addOns: o.selection.addOns || [], modules: o.selection.modules || [],
      extraUnits: o.selection.extraUnits || 0, limits: Object.fromEntries(Object.entries(o.limits || {}).map(([k, v]) => [k, String(v)])),
      periodPrice: String(o.periodPrice), validDays: '14', contractMonths: o.contractMonths ? String(o.contractMonths) : '', note: o.note || '',
    };
  }
  const plan = ['starter', 'growth', 'business'].includes(tenant?.plan) ? tenant.plan : 'growth';
  const included = catalog?.plans.find((p) => p.id === plan)?.modules || [];
  const r = quote?.request || {};
  return {
    plan, cycle: r.cycle || tenant?.cycle || 'monthly',
    addOns: (r.modules || []).filter((m) => !included.includes(m)), modules: [],
    extraUnits: r.extraUnits || 0,
    limits: Object.fromEntries(Object.entries(r.limits || {}).map(([k, v]) => [k, String(v)])),
    periodPrice: '', validDays: '14', contractMonths: '', note: '',
  };
}

export default function QuoteEditor({ quote, tenant, onClose }) {
  const notify = useNotify();
  const { data: catRes } = useCatalogQuery();
  const catalog = catRes?.data;
  const [send, { isLoading: sending }] = useSendQuoteMutation();
  const [create, { isLoading: creating }] = useCreateQuoteForMutation();
  const [f, setF] = useState(() => fromRequest(quote, tenant, catalog));
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });

  const planDef = catalog?.plans.find((p) => p.id === f.plan);
  const isEnterprise = f.plan === 'enterprise';
  const selection = isEnterprise
    ? { plan: 'enterprise', modules: f.modules, extraUnits: Number(f.extraUnits) || 0, cycle: f.cycle }
    : { plan: f.plan, addOns: f.addOns.filter((m) => !planDef?.modules.includes(m)), extraUnits: Number(f.extraUnits) || 0, cycle: f.cycle };
  const list = listPriceOf(catalog, selection);
  const agreed = Number(f.periodPrice);
  const discount = list > 0 && f.periodPrice !== '' ? Math.round((1 - agreed / list) * 1000) / 10 : 0;

  const toggle = (key, id) => setF({ ...f, [key]: f[key].includes(id) ? f[key].filter((x) => x !== id) : [...f[key], id] });

  const submit = async () => {
    const limits = {};
    for (const [k, v] of Object.entries(f.limits)) if (v !== '' && v !== undefined) limits[k] = Number(v);
    const body = {
      selection, limits, periodPrice: agreed,
      ...(f.validDays && { validDays: Number(f.validDays) }),
      ...(f.contractMonths && { contractMonths: Number(f.contractMonths) }),
      ...(f.note.trim() && { note: f.note.trim() }),
    };
    const res = quote
      ? await notify.run(send({ id: quote._id, ...body }), quote.status === 'requested' ? 'Quote sent' : 'Quote revised - the customer accepts it again')
      : await notify.run(create({ tenantId: tenant._id, ...body }), 'Quote sent');
    if (res) onClose();
  };

  const title = quote ? (quote.status === 'requested' ? `Quote for ${quote.company?.name}` : `Revise ${quote.number}`) : `New quote for ${tenant?.name}`;

  return (
    <Modal open onClose={onClose} size="lg" title={title} subtitle={quote?.number && quote.status === 'requested' ? `Request ${quote.number}` : 'Prices from the price book in force; the server checks everything again.'}
      footer={(
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button icon={Send} loading={sending || creating} disabled={f.periodPrice === '' || !catalog} onClick={submit}>{quote && quote.status !== 'requested' ? 'Send revision' : 'Send quote'}</Button>
        </>
      )}>
      {quote?.request && (quote.request.message || quote.request.modules?.length || quote.request.extraUnits || Object.keys(quote.request.limits || {}).length > 0) && (
        <div className="mb-4 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">
          <p className="font-medium">They asked for</p>
          <p>
            {[
              quote.request.modules?.length ? quote.request.modules.map((m) => MODULE_LABELS[m] || m).join(', ') : null,
              quote.request.extraUnits ? `${quote.request.extraUnits} more unit${quote.request.extraUnits === 1 ? '' : 's'}` : null,
              ...Object.entries(quote.request.limits || {}).map(([k, v]) => `${LIMIT_LABELS[k] || k}: ${v}`),
              quote.request.cycle ? `billed ${quote.request.cycle}` : null,
            ].filter(Boolean).join(' · ')}
          </p>
          {quote.request.message && <p className="mt-1 italic">&ldquo;{quote.request.message}&rdquo;</p>}
        </div>
      )}

      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="Package">
          <Select value={f.plan} onChange={set('plan')}>
            {catalog?.plans.filter((p) => p.id !== 'free').map((p) => <option key={p.id} value={p.id}>{p.name} · {money(p.price)}/mo</option>)}
            <option value="enterprise">{catalog?.custom?.name || 'Enterprise'} (pick modules)</option>
          </Select>
        </Field>
        <Field label="Billing">
          <Select value={f.cycle} onChange={set('cycle')}><option value="monthly">Monthly</option><option value="yearly">Yearly</option></Select>
        </Field>
        <Field label="Extra business units" hint={catalog ? `${money(catalog.extraUnitPrice)} each a month` : ''}>
          <Input type="number" min="0" max="50" value={f.extraUnits} onChange={set('extraUnits')} />
        </Field>
      </div>

      <FieldGroup label={isEnterprise ? 'Modules (Inventory core is always in)' : `Add-on modules (on top of ${planDef?.name || 'the plan'})`} className="mt-3">
        <div className="flex flex-wrap gap-2">
          {catalog?.modules.filter((m) => !m.core).map((m) => {
            const included = !isEnterprise && planDef?.modules.includes(m.id);
            const key = isEnterprise ? 'modules' : 'addOns';
            const on = included || f[key].includes(m.id);
            return (
              <label key={m.id} className={`inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-xs ring-1 ring-inset ${included ? 'bg-slate-50 text-slate-400 ring-slate-200' : on ? 'bg-brand-50 text-brand-700 ring-brand-500/40' : 'text-slate-600 ring-slate-200'}`}
                title={included ? 'Already in this plan - never charged twice' : undefined}>
                <input type="checkbox" checked={on} disabled={included} onChange={() => toggle(key, m.id)} />
                {m.name} {included ? '(in plan)' : `+${money(m.price)}`}
              </label>
            );
          })}
        </div>
      </FieldGroup>

      <FieldGroup label="Higher limits (blank = as the package gives; -1 = unlimited)" className="mt-3">
        <div className="grid gap-2 sm:grid-cols-3">
          {Object.entries(LIMIT_LABELS).filter(([k]) => k !== 'units').map(([k, label]) => (
            <label key={k} className="text-xs text-slate-500">
              {label}{planDef && planDef[k] !== undefined && !isEnterprise ? ` (plan: ${planDef[k] ?? 'unlimited'})` : ''}
              <Input type="number" min="-1" value={f.limits[k] ?? ''} onChange={(e) => setF({ ...f, limits: { ...f.limits, [k]: e.target.value } })} />
            </label>
          ))}
        </div>
      </FieldGroup>

      <div className="mt-4 grid gap-3 rounded-lg bg-slate-50 p-3 sm:grid-cols-4">
        <div>
          <p className="text-xs text-slate-500">List price / {f.cycle === 'yearly' ? 'year' : 'month'}</p>
          <p className="tabular text-lg font-semibold text-slate-800">{money(list)}</p>
        </div>
        <Field label={`Agreed price / ${f.cycle === 'yearly' ? 'year' : 'month'} (before GST)`}>
          <Input type="number" min="0" value={f.periodPrice} onChange={set('periodPrice')} placeholder={String(list)} />
        </Field>
        <Field label="Valid for (days)"><Input type="number" min="1" max="90" value={f.validDays} onChange={set('validDays')} /></Field>
        <Field label="Deal runs (months)" hint="Blank = until changed"><Input type="number" min="1" max="60" value={f.contractMonths} onChange={set('contractMonths')} /></Field>
        {f.periodPrice !== '' && (
          <p className={`text-xs sm:col-span-4 ${discount < 0 ? 'text-amber-700' : 'text-slate-500'}`}>
            {discount > 0 ? `${discount}% below list.` : discount < 0 ? `${-discount}% above list.` : 'At list price.'} GST is added when they pay; credit for unused paid days comes off.
          </p>
        )}
      </div>
      <Field label="Note to the customer" className="mt-3"><Textarea rows={2} value={f.note} onChange={set('note')} placeholder="e.g. Launch price for the first year" /></Field>
    </Modal>
  );
}
