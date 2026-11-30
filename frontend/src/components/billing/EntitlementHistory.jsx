// Every change to a company's plan, modules and limits (Stage 10). Used on
// the customer's Billing page and in the owner's company view.

import { useState } from 'react';
import { ArrowRight } from 'lucide-react';
import { Badge } from '../ui';
import { formatDate, formatDateTime, humanize, money } from '../../utils/format';
import { HISTORY_ACTIONS, LIMIT_LABELS, MODULE_LABELS, limitText } from '../../utils/plans';

const moduleList = (m) => (m?.length ? m.map((x) => MODULE_LABELS[x] || x).join(', ') : 'none');

// What changed between two snapshots, in words.
export function diffLines(before = {}, after = {}) {
  const out = [];
  const b = before || {};
  const a = after || {};
  if (b.plan !== a.plan) out.push(['Plan', humanize(b.plan || '-'), humanize(a.plan || '-')]);
  if (b.cycle !== a.cycle && (b.cycle || a.cycle)) out.push(['Billing', humanize(b.cycle || '-'), humanize(a.cycle || '-')]);
  if (b.state !== a.state) out.push(['Status', humanize(b.state || '-'), humanize(a.state || '-')]);
  if ((b.modules || []).join() !== (a.modules || []).join()) out.push(['Modules', moduleList(b.modules), moduleList(a.modules)]);
  if ((b.addOns || []).join() !== (a.addOns || []).join()) out.push(['Add-ons', moduleList(b.addOns), moduleList(a.addOns)]);
  for (const [k, label] of Object.entries(LIMIT_LABELS)) {
    const x = b.limits?.[k];
    const y = a.limits?.[k];
    if (x !== y && !(x == null && y == null)) out.push([label, limitText(x), limitText(y)]);
  }
  const bp = b.contract?.periodPrice;
  const ap = a.contract?.periodPrice;
  if (bp !== ap && (bp != null || ap != null)) out.push(['Agreed price', bp == null ? 'list price' : money(bp), ap == null ? 'list price' : money(ap)]);
  if (b.priceVersion !== a.priceVersion && a.priceVersion != null) out.push(['Price list', `v${b.priceVersion ?? 0}`, `v${a.priceVersion}`]);
  if (b.trialEndsAt !== a.trialEndsAt && a.trialEndsAt) out.push(['Trial ends', b.trialEndsAt ? formatDate(b.trialEndsAt) : '-', formatDate(a.trialEndsAt)]);
  if (b.periodEnd !== a.periodEnd && a.periodEnd) out.push(['Paid until', b.periodEnd ? formatDate(b.periodEnd) : '-', formatDate(a.periodEnd)]);
  if (b.contract?.endsAt !== a.contract?.endsAt && (b.contract || a.contract)) out.push(['Contract ends', b.contract?.endsAt ? formatDate(b.contract.endsAt) : '-', a.contract?.endsAt ? formatDate(a.contract.endsAt) : '-']);
  return out;
}

function Row({ h }) {
  const [open, setOpen] = useState(false);
  const lines = diffLines(h.before, h.after);
  return (
    <li className="px-4 py-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-sm font-medium text-slate-800">
            {HISTORY_ACTIONS[h.action] || humanize(h.action)}
            <Badge tone={h.side === 'owner' ? 'violet' : 'gray'} className="ml-2">{h.side === 'owner' ? 'StockFlow' : 'Your team'}</Badge>
          </p>
          <p className="mt-0.5 text-sm text-slate-600">{h.summary}</p>
          <p className="mt-0.5 text-xs text-slate-400">{formatDateTime(h.createdAt)}{h.actorEmail ? ` · ${h.actorEmail}` : ''}{h.reference?.number ? ` · ${h.reference.number}` : ''}</p>
        </div>
        {lines.length > 0 && (
          <button type="button" className="text-xs font-medium text-brand-600 hover:underline" onClick={() => setOpen(!open)}>
            {open ? 'Hide' : `What changed (${lines.length})`}
          </button>
        )}
      </div>
      {open && (
        <table className="mt-2 w-full text-xs">
          <tbody className="divide-y divide-slate-100">
            {lines.map(([label, from, to]) => (
              <tr key={label}>
                <td className="py-1 pr-3 text-slate-500">{label}</td>
                <td className="py-1 pr-2 text-slate-500 line-through decoration-slate-300">{from}</td>
                <td className="py-1 pr-2"><ArrowRight className="h-3 w-3 text-slate-400" /></td>
                <td className="py-1 font-medium text-slate-800">{to}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </li>
  );
}

export default function EntitlementHistory({ rows = [], empty = 'No changes yet.' }) {
  if (!rows.length) return <p className="px-4 py-6 text-center text-sm text-slate-500">{empty}</p>;
  return <ul className="divide-y divide-slate-100">{rows.map((h) => <Row key={h._id} h={h} />)}</ul>;
}
