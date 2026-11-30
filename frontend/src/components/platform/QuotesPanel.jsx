// Requests and quotes across companies (Stage 10): price a request, revise,
// cancel, record a bank payment or activate without a payment.

import { useState } from 'react';
import { CheckCircle2, Landmark, PencilLine, XCircle } from 'lucide-react';
import { useActivateQuoteMutation, useCloseQuoteMutation, usePlatformQuotesQuery, useRecordQuotePaymentMutation } from '../../features/billing/billingApi';
import { useNotify } from '../../hooks/useNotify';
import { Badge, Button, ErrorNote, Field, Input, Select, Spinner, Textarea } from '../ui';
import Modal from '../common/Modal';
import QuoteEditor from './QuoteEditor';
import { formatDate, money, moneyExact } from '../../utils/format';
import { LIMIT_LABELS, MODULE_LABELS, QUOTE_STATUS, limitText, rupees } from '../../utils/plans';

const FILTERS = [
  ['open', 'Open'], ['requested', 'New requests'], ['quoted', 'Sent'], ['accepted', 'Awaiting payment'], ['active', 'Active'], ['', 'All'],
];

export function QuoteSummary({ q }) {
  if (!q.package) {
    const r = q.request || {};
    const parts = [
      r.modules?.length ? r.modules.map((m) => MODULE_LABELS[m] || m).join(', ') : null,
      r.extraUnits ? `+${r.extraUnits} unit${r.extraUnits === 1 ? '' : 's'}` : null,
      ...Object.entries(r.limits || {}).map(([k, v]) => `${LIMIT_LABELS[k] || k} ${v}`),
    ].filter(Boolean);
    return (
      <div>
        <p className="text-slate-700">{parts.join(' · ') || 'A conversation'}</p>
        {r.message && <p className="text-xs italic text-slate-500">&ldquo;{r.message}&rdquo;</p>}
      </div>
    );
  }
  const p = q.package;
  const raised = Object.entries(q.offer.limits || {});
  return (
    <div>
      <p className="text-slate-700">
        {p.name}{p.addOns?.length ? ` + ${p.addOns.map((m) => MODULE_LABELS[m] || m).join(', ')}` : ''} · {p.units} unit{p.units === 1 ? '' : 's'} · {p.cycle}
      </p>
      {raised.length > 0 && <p className="text-xs text-slate-500">{raised.map(([k, v]) => `${LIMIT_LABELS[k] || k}: ${limitText(v)}`).join(' · ')}</p>}
    </div>
  );
}

function CloseModal({ q, onClose }) {
  const notify = useNotify();
  const [close, { isLoading }] = useCloseQuoteMutation();
  const [reason, setReason] = useState('');
  const submit = async () => (await notify.run(close({ id: q._id, reason }), q.status === 'requested' ? 'Request turned down' : 'Quote cancelled')) && onClose();
  return (
    <Modal open onClose={onClose} size="sm" title={q.status === 'requested' ? `Turn down ${q.number}` : `Cancel ${q.number}`}
      footer={<><Button variant="secondary" onClick={onClose}>Back</Button><Button variant="danger" loading={isLoading} disabled={reason.trim().length < 3} onClick={submit}>{q.status === 'requested' ? 'Turn down' : 'Cancel quote'}</Button></>}>
      <Field label="Reason (the customer sees it)"><Textarea rows={3} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
    </Modal>
  );
}

function PaymentModal({ q, onClose }) {
  const notify = useNotify();
  const [record, { isLoading }] = useRecordQuotePaymentMutation();
  const [activate, { isLoading: activating }] = useActivateQuoteMutation();
  const [mode, setMode] = useState('payment');
  const [method, setMethod] = useState('bank_transfer');
  const [reference, setReference] = useState('');
  const [note, setNote] = useState('');
  const submit = async () => {
    const res = mode === 'payment'
      ? await notify.run(record({ id: q._id, method, reference }), (r) => `Payment recorded - ${r.data.payment?.invoiceNumber || 'quote active'}`)
      : await notify.run(activate({ id: q._id, note }), 'Quote activated');
    if (res) onClose();
  };
  return (
    <Modal open onClose={onClose} size="sm" title={`Activate ${q.number}`} subtitle={`${q.company?.name} · ${money(q.offer.periodPrice)} per ${q.package?.cycle === 'yearly' ? 'year' : 'month'} + GST`}
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={isLoading || activating} disabled={mode === 'payment' ? reference.trim().length < 3 : note.trim().length < 5} onClick={submit}>{mode === 'payment' ? 'Record and activate' : 'Activate without payment'}</Button></>}>
      <div className="mb-3 flex gap-2 text-sm">
        <label className="inline-flex items-center gap-1"><input type="radio" checked={mode === 'payment'} onChange={() => setMode('payment')} /> They paid us directly</label>
        <label className="inline-flex items-center gap-1"><input type="radio" checked={mode === 'free'} onChange={() => setMode('free')} /> Billed outside StockFlow</label>
      </div>
      {mode === 'payment' ? (
        <>
          {q.payable && <p className="mb-3 rounded-md bg-slate-50 px-3 py-2 text-sm">Amount due today: <b>{moneyExact(rupees(q.payable.total))}</b>{q.payable.credit ? ` (after ${moneyExact(rupees(q.payable.credit))} credit)` : ''}</p>}
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Paid by">
              <Select value={method} onChange={(e) => setMethod(e.target.value)}>
                <option value="bank_transfer">Bank transfer (NEFT/RTGS)</option><option value="upi">UPI</option><option value="cheque">Cheque</option><option value="cash">Cash</option>
              </Select>
            </Field>
            <Field label="UTR / cheque no."><Input value={reference} onChange={(e) => setReference(e.target.value)} /></Field>
          </div>
        </>
      ) : (
        <Field label="Why no payment here?" hint="Kept in the history and owner log"><Textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Invoiced separately under our agreement" /></Field>
      )}
    </Modal>
  );
}

export default function QuotesPanel() {
  const [status, setStatus] = useState('open');
  const { data, isLoading, error } = usePlatformQuotesQuery(status ? { status } : {});
  const [editing, setEditing] = useState(null);
  const [closing, setClosing] = useState(null);
  const [paying, setPaying] = useState(null);
  const rows = data?.data || [];

  return (
    <div>
      <div className="flex flex-wrap gap-2 border-b border-slate-100 px-4 py-3">
        {FILTERS.map(([id, label]) => (
          <button key={id || 'all'} type="button" onClick={() => setStatus(id)}
            className={`rounded-full px-3 py-1 text-xs font-medium ring-1 ring-inset ${status === id ? 'bg-slate-800 text-white ring-slate-800' : 'bg-white text-slate-600 ring-slate-200 hover:bg-slate-50'}`}>
            {label}
          </button>
        ))}
      </div>
      {isLoading && <div className="p-6"><Spinner /></div>}
      {error && <div className="p-6"><ErrorNote error={error} /></div>}
      {!isLoading && !error && (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-left text-xs uppercase text-slate-500">
              <tr><th className="px-4 py-2">Number</th><th className="px-4 py-2">Company</th><th className="px-4 py-2">Asked / offered</th><th className="px-4 py-2 text-right">Price</th><th className="px-4 py-2">Status</th><th className="px-4 py-2" /></tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {rows.map((q) => {
                const st = QUOTE_STATUS[q.effectiveStatus] || QUOTE_STATUS[q.status];
                return (
                  <tr key={q._id}>
                    <td className="whitespace-nowrap px-4 py-2.5 font-mono text-xs">{q.number}<span className="block font-sans text-slate-400">{formatDate(q.createdAt)}</span></td>
                    <td className="px-4 py-2.5">{q.company?.name}{q.request?.requestedByName && <span className="block text-xs text-slate-400">asked by {q.request.requestedByName}</span>}</td>
                    <td className="px-4 py-2.5"><QuoteSummary q={q} /></td>
                    <td className="tabular whitespace-nowrap px-4 py-2.5 text-right">
                      {q.offer?.periodPrice != null ? (
                        <>
                          {money(q.offer.periodPrice)}<span className="text-xs text-slate-400">/{q.package?.cycle === 'yearly' ? 'yr' : 'mo'}</span>
                          {q.discount > 0 && <span className="block text-xs text-emerald-600">{q.discount}% off {money(q.offer.listPrice)}</span>}
                        </>
                      ) : '-'}
                    </td>
                    <td className="px-4 py-2.5">
                      <Badge tone={st?.tone}>{st?.label || q.status}</Badge>
                      {q.offer?.validUntil && ['quoted', 'accepted'].includes(q.status) && <p className="mt-1 text-xs text-slate-400">valid till {formatDate(q.offer.validUntil)}</p>}
                      {q.closedReason && <p className="mt-1 text-xs text-slate-500">{q.closedReason}</p>}
                    </td>
                    <td className="whitespace-nowrap px-4 py-2.5 text-right">
                      {['requested', 'quoted', 'accepted'].includes(q.status) && (
                        <Button size="sm" variant="ghost" icon={PencilLine} onClick={() => setEditing(q)}>{q.status === 'requested' ? 'Write quote' : 'Revise'}</Button>
                      )}
                      {['quoted', 'accepted'].includes(q.status) && !q.expired && <Button size="sm" variant="ghost" icon={Landmark} onClick={() => setPaying(q)}>Activate</Button>}
                      {['requested', 'quoted', 'accepted'].includes(q.status) && <Button size="sm" variant="ghost" icon={XCircle} onClick={() => setClosing(q)}>{q.status === 'requested' ? 'Turn down' : 'Cancel'}</Button>}
                      {q.status === 'active' && <span className="inline-flex items-center gap-1 text-xs text-emerald-700"><CheckCircle2 className="h-3.5 w-3.5" /> {q.activation === 'without_payment' ? 'billed outside' : q.activation === 'offline' ? 'bank payment' : 'paid online'}</span>}
                    </td>
                  </tr>
                );
              })}
              {!rows.length && <tr><td colSpan={6} className="px-4 py-8 text-center text-slate-500">Nothing here. Customers ask for quotes from their Billing page; you can also write one from a company&apos;s details.</td></tr>}
            </tbody>
          </table>
        </div>
      )}
      {editing && <QuoteEditor quote={editing} tenant={editing.company} onClose={() => setEditing(null)} />}
      {closing && <CloseModal q={closing} onClose={() => setClosing(null)} />}
      {paying && <PaymentModal q={paying} onClose={() => setPaying(null)} />}
    </div>
  );
}
