// Customer side of quotes (Stage 10): ask StockFlow for a price on more
// modules, units or higher limits; see the offer; accept, decline or pay.

import { useState } from 'react';
import { CheckCircle2, CreditCard, MessageSquarePlus, Undo2, XCircle } from 'lucide-react';
import { useAcceptQuoteMutation, useDeclineQuoteMutation, useMyQuotesQuery, useRequestQuoteMutation, useWithdrawQuoteMutation } from '../../features/billing/billingApi';
import { useNotify } from '../../hooks/useNotify';
import { Badge, Button, Card, Field, FieldGroup, Input, Select, Textarea } from '../ui';
import Modal from '../common/Modal';
import { formatDate, money, moneyExact } from '../../utils/format';
import { LIMIT_LABELS, MODULE_LABELS, QUOTE_STATUS, limitText, rupees } from '../../utils/plans';

const ASKABLE_LIMITS = ['users', 'warehouses', 'connectors', 'whatsappMessagesPerMonth'];

function RequestModal({ sub, onClose }) {
  const notify = useNotify();
  const [request, { isLoading }] = useRequestQuoteMutation();
  const [modules, setModules] = useState([]);
  const [extraUnits, setExtraUnits] = useState('');
  const [limits, setLimits] = useState({});
  const [cycle, setCycle] = useState(sub.cycle || 'yearly');
  const [message, setMessage] = useState('');
  const has = (m) => sub.modules.includes(m);

  const submit = async () => {
    const body = {
      modules,
      ...(Number(extraUnits) > 0 && { extraUnits: Number(extraUnits) }),
      limits: Object.fromEntries(Object.entries(limits).filter(([, v]) => v !== '').map(([k, v]) => [k, Number(v)])),
      cycle,
      ...(message.trim() && { message: message.trim() }),
    };
    if (await notify.run(request(body), (r) => `Request ${r.data.number} sent - StockFlow will reply with a quote`)) onClose();
  };

  return (
    <Modal open onClose={onClose} size="md" title="Ask for a quote" subtitle="For more modules, units or higher limits, or a yearly deal. You'll see the price here before paying anything."
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button icon={MessageSquarePlus} loading={isLoading} onClick={submit}>Send request</Button></>}>
      <FieldGroup label="Modules you want">
        <div className="flex flex-wrap gap-2">
          {Object.entries(MODULE_LABELS).filter(([m]) => m !== 'inventory').map(([m, label]) => (
            <label key={m} className={`inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-xs ring-1 ring-inset ring-slate-200 ${has(m) ? 'text-slate-400' : ''}`} title={has(m) ? 'Already in your plan' : undefined}>
              <input type="checkbox" disabled={has(m)} checked={has(m) || modules.includes(m)} onChange={() => setModules(modules.includes(m) ? modules.filter((x) => x !== m) : [...modules, m])} />
              {label}{has(m) ? ' (you have it)' : ''}
            </label>
          ))}
        </div>
      </FieldGroup>
      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        <Field label="More business units"><Input type="number" min="0" max="50" value={extraUnits} onChange={(e) => setExtraUnits(e.target.value)} placeholder="0" /></Field>
        <Field label="Billing"><Select value={cycle} onChange={(e) => setCycle(e.target.value)}><option value="monthly">Monthly</option><option value="yearly">Yearly</option></Select></Field>
      </div>
      <FieldGroup label="Higher limits (leave blank if fine)" className="mt-3">
        <div className="grid gap-2 sm:grid-cols-2">
          {ASKABLE_LIMITS.map((k) => (
            <label key={k} className="text-xs text-slate-500">{LIMIT_LABELS[k]} <span className="text-slate-400">(now {limitText(sub.limits?.[k])})</span>
              <Input type="number" min="1" value={limits[k] ?? ''} onChange={(e) => setLimits({ ...limits, [k]: e.target.value })} />
            </label>
          ))}
        </div>
      </FieldGroup>
      <Field label="Anything else?" className="mt-3"><Textarea rows={3} value={message} onChange={(e) => setMessage(e.target.value)} placeholder="e.g. We are opening a second factory in March" /></Field>
    </Modal>
  );
}

function Offer({ q }) {
  const p = q.package;
  if (!p) return null;
  return (
    <div className="mt-2 rounded-lg bg-slate-50 p-3 text-sm">
      <p className="font-medium text-slate-800">
        {p.name}{p.addOns?.length ? ` + ${p.addOns.map((m) => MODULE_LABELS[m] || m).join(', ')}` : ''} · {p.units} unit{p.units === 1 ? '' : 's'} · billed {p.cycle}
      </p>
      <p className="mt-1 text-xs text-slate-500">
        Modules: {p.modules.map((m) => MODULE_LABELS[m] || m).join(', ')} · {Object.entries(p.limits || {}).filter(([k]) => k !== 'units').map(([k, v]) => `${LIMIT_LABELS[k]}: ${limitText(v)}`).join(' · ')}
      </p>
      <p className="mt-2">
        <span className="tabular text-base font-semibold">{money(q.offer.periodPrice)}</span> per {p.cycle === 'yearly' ? 'year' : 'month'} + GST
        {q.discount > 0 && <span className="ml-2 text-xs text-emerald-700">list {money(q.offer.listPrice)} · {q.discount}% off</span>}
      </p>
      {q.offer.contractMonths && <p className="text-xs text-slate-500">This price runs for {q.offer.contractMonths} months from activation.</p>}
      {q.offer.note && <p className="mt-1 text-xs italic text-slate-600">&ldquo;{q.offer.note}&rdquo;</p>}
      {q.payable && (
        <p className="mt-2 text-xs text-slate-600">
          To pay today: <b>{moneyExact(rupees(q.payable.total))}</b>
          {q.payable.credit > 0 && ` (after ${moneyExact(rupees(q.payable.credit))} credit for unused days)`} incl. GST {moneyExact(rupees(q.payable.gstTotal))}
        </p>
      )}
    </div>
  );
}

export default function QuotesCard({ sub, onPayQuote, paying }) {
  const notify = useNotify();
  const { data } = useMyQuotesQuery();
  const [accept, { isLoading: accepting }] = useAcceptQuoteMutation();
  const [decline] = useDeclineQuoteMutation();
  const [withdraw] = useWithdrawQuoteMutation();
  const [asking, setAsking] = useState(false);
  const quotes = data?.data || [];
  const open = quotes.filter((q) => ['requested', 'quoted', 'accepted'].includes(q.status));
  const past = quotes.filter((q) => !open.includes(q)).slice(0, 5);

  return (
    <Card title="Quotes and custom deals" action={<Button size="sm" variant="secondary" icon={MessageSquarePlus} onClick={() => setAsking(true)}>Ask for a quote</Button>}>
      {!quotes.length && <p className="text-sm text-slate-500">Need a module your plan doesn&apos;t have, more warehouses or integrations, or a yearly price? Ask for a quote - you&apos;ll see the offer here and can pay online or by bank transfer.</p>}
      <ul className="space-y-4">
        {open.map((q) => {
          const st = QUOTE_STATUS[q.effectiveStatus] || QUOTE_STATUS[q.status];
          return (
            <li key={q._id} className="rounded-lg border border-slate-200 p-3">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-mono text-xs text-slate-500">{q.number}</span>
                <Badge tone={st.tone}>{st.label}</Badge>
                {q.offer?.validUntil && !q.expired && <span className="text-xs text-slate-400">valid till {formatDate(q.offer.validUntil)}</span>}
                <span className="ml-auto flex gap-1">
                  {q.status === 'requested' && <Button size="sm" variant="ghost" icon={Undo2} onClick={() => notify.run(withdraw(q._id), 'Request withdrawn')}>Withdraw</Button>}
                  {q.status === 'quoted' && !q.expired && <Button size="sm" icon={CheckCircle2} loading={accepting} onClick={() => notify.run(accept(q._id), 'Quote accepted')}>Accept</Button>}
                  {q.status === 'accepted' && !q.expired && <Button size="sm" icon={CreditCard} loading={paying} onClick={() => onPayQuote(q)}>Pay {q.payable ? moneyExact(rupees(q.payable.total)) : ''}</Button>}
                  {['quoted', 'accepted'].includes(q.status) && <Button size="sm" variant="ghost" icon={XCircle} onClick={() => notify.run(decline({ id: q._id }), 'Quote declined')}>Decline</Button>}
                </span>
              </div>
              {q.status === 'requested' && <p className="mt-1 text-sm text-slate-500">Sent {formatDate(q.createdAt)}. StockFlow will reply with a price.</p>}
              {q.expired && <p className="mt-1 text-sm text-amber-700">This quote has expired. Ask for a fresh one if you still want it.</p>}
              <Offer q={q} />
            </li>
          );
        })}
      </ul>
      {past.length > 0 && (
        <div className="mt-4">
          <p className="mb-1 text-xs font-semibold uppercase text-slate-500">Earlier</p>
          <ul className="divide-y divide-slate-100 text-sm">
            {past.map((q) => (
              <li key={q._id} className="flex flex-wrap items-center gap-2 py-1.5">
                <span className="font-mono text-xs text-slate-500">{q.number}</span>
                <Badge tone={(QUOTE_STATUS[q.effectiveStatus] || {}).tone}>{(QUOTE_STATUS[q.effectiveStatus] || {}).label || q.status}</Badge>
                {q.offer?.periodPrice != null && <span className="text-slate-600">{money(q.offer.periodPrice)}</span>}
                {q.closedReason && <span className="text-xs text-slate-500">· {q.closedReason}</span>}
              </li>
            ))}
          </ul>
        </div>
      )}
      {asking && <RequestModal sub={sub} onClose={() => setAsking(false)} />}
    </Card>
  );
}
