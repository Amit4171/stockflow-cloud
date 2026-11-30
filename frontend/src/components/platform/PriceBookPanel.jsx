// The owner's price book (Stage 10): versions, a draft editor, what a draft
// changes against the prices in force, and publish now or from a date.
// Published versions never change; a paying company keeps the version it
// bought under until its renewal.

import { useEffect, useState } from 'react';
import { BookOpen, CalendarClock, FilePlus2, Save, Trash2, Upload } from 'lucide-react';
import {
  useCreatePriceBookDraftMutation, useDiscardPriceBookMutation, usePriceBookVersionQuery, usePriceBooksQuery, usePublishPriceBookMutation,
  useUpdatePriceBookMutation,
} from '../../features/billing/billingApi';
import { useNotify } from '../../hooks/useNotify';
import { Badge, Button, ErrorNote, Field, Input, Spinner } from '../ui';
import Modal from '../common/Modal';
import { formatDate, formatDateTime, humanize, money } from '../../utils/format';
import { LIMIT_LABELS, MODULE_LABELS } from '../../utils/plans';

const PLAN_FIELDS = [
  ['price', 'Price / month (₹)'], ['units', 'Units'], ['users', 'Users'], ['invoicesPerMonth', 'Invoices / month'],
  ['warehouses', 'Warehouses'], ['connectors', 'Integrations'],
];
// Fields where blank means unlimited.
const NULLABLE = ['users', 'invoicesPerMonth'];

function changeText(c) {
  const what = c.kind === 'extraUnit' ? 'Extra unit price' : c.kind === 'yearly' ? 'Yearly: months charged' : c.kind === 'custom' ? `Enterprise ${humanize(c.field)}` : `${c.name || c.id} ${c.kind === 'module' ? 'module' : ''}`.trim();
  if (c.field === 'modules') {
    return `${what}: ${[c.added?.length ? `adds ${c.added.map((m) => MODULE_LABELS[m] || m).join(', ')}` : null, c.removed?.length ? `drops ${c.removed.map((m) => MODULE_LABELS[m] || m).join(', ')}` : null].filter(Boolean).join('; ')}`;
  }
  const fmt = (v) => (v === null ? 'unlimited' : c.field === 'price' ? money(v) : String(v));
  return `${what}${c.kind === 'plan' && c.field !== 'price' ? ` ${LIMIT_LABELS[c.field]?.toLowerCase() || humanize(c.field)}` : ''}: ${fmt(c.from)} → ${fmt(c.to)}`;
}

function PublishModal({ book, onClose }) {
  const notify = useNotify();
  const [publish, { isLoading }] = usePublishPriceBookMutation();
  const [later, setLater] = useState(false);
  const [when, setWhen] = useState('');
  const submit = async () => {
    const res = await notify.run(publish({ version: book.version, effectiveFrom: later && when ? new Date(when).toISOString() : undefined }), later ? `v${book.version} announced` : `v${book.version} is now in force`);
    if (res) onClose();
  };
  const s = book.subscribers || {};
  const renewing = Object.entries(s.renewing || {});
  return (
    <Modal open onClose={onClose} size="md" title={`Publish price book v${book.version}`} subtitle="Once published it can't be edited - make a new draft for the next change."
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button icon={Upload} loading={isLoading} disabled={later && !when} onClick={submit}>Publish</Button></>}>
      {book.changes?.length ? (
        <ul className="mb-3 list-disc space-y-0.5 pl-5 text-sm text-slate-700">{book.changes.map((c) => <li key={`${c.kind}-${c.id}-${c.field}`}>{changeText(c)}</li>)}</ul>
      ) : <p className="mb-3 text-sm text-slate-500">No price or limit changes against the version in force.</p>}
      <div className="rounded-lg bg-slate-50 p-3 text-sm text-slate-600">
        <p><b>Who is affected</b></p>
        <p>New sign-ups and the {s.trialing || 0} compan{s.trialing === 1 ? 'y' : 'ies'} on trial get these prices and limits straight away.</p>
        <p>Paying companies keep what they bought until renewal{renewing.length ? `: ${renewing.map(([p, n]) => `${n} on ${humanize(p)}`).join(', ')}` : ''}.</p>
        {s.onContractPrice > 0 && <p>{s.onContractPrice} on an agreed contract price keep that price.</p>}
      </div>
      <div className="mt-3 space-y-2 text-sm">
        <label className="flex items-center gap-2"><input type="radio" checked={!later} onChange={() => setLater(false)} /> In force now</label>
        <label className="flex items-center gap-2"><input type="radio" checked={later} onChange={() => setLater(true)} /> From a later date (announced on the price list until then)</label>
        {later && <Input type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} />}
      </div>
    </Modal>
  );
}

function Editor({ book }) {
  const notify = useNotify();
  const [update, { isLoading: saving }] = useUpdatePriceBookMutation();
  const [discard, { isLoading: discarding }] = useDiscardPriceBookMutation();
  const editable = book.status === 'draft';
  const [plans, setPlans] = useState(book.plans);
  const [modules, setModules] = useState(book.modules);
  const [extra, setExtra] = useState(book.extraUnitPrice);
  const [months, setMonths] = useState(book.yearlyMonthsCharged);
  const [custom, setCustom] = useState(book.custom);
  const [publishing, setPublishing] = useState(false);
  useEffect(() => {
    setPlans(book.plans); setModules(book.modules); setExtra(book.extraUnitPrice); setMonths(book.yearlyMonthsCharged); setCustom(book.custom);
  }, [book]);

  const setPlan = (id, field, raw) => setPlans(plans.map((p) => {
    if (p.id !== id) return p;
    const value = raw === '' && NULLABLE.includes(field) ? null : Number(raw);
    return { ...p, [field]: value };
  }));
  const togglePlanModule = (id, m) => setPlans(plans.map((p) => (p.id === id ? { ...p, modules: p.modules.includes(m) ? p.modules.filter((x) => x !== m) : [...p.modules, m] } : p)));

  const save = () => notify.run(update({ version: book.version, plans, modules, extraUnitPrice: Number(extra), yearlyMonthsCharged: Number(months), custom }), 'Draft saved');
  const dirty = JSON.stringify([plans, modules, Number(extra), Number(months), custom]) !== JSON.stringify([book.plans, book.modules, book.extraUnitPrice, book.yearlyMonthsCharged, book.custom]);

  return (
    <div className="space-y-4 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="text-sm font-semibold text-slate-800">
            Version {book.version} {book.builtIn && '(built-in)'}
            <Badge tone={book.status === 'draft' ? 'amber' : book.inForce || book.builtIn ? 'green' : 'gray'} className="ml-2">{book.status === 'draft' ? 'Draft' : book.inForce || book.builtIn ? 'In force' : new Date(book.effectiveFrom) > new Date() ? `From ${formatDate(book.effectiveFrom)}` : 'Replaced'}</Badge>
          </p>
          {book.notes && <p className="text-xs text-slate-500">{book.notes}</p>}
          {book.publishedAt && <p className="text-xs text-slate-400">Published {formatDateTime(book.publishedAt)} by {book.publishedByEmail}</p>}
        </div>
        {editable && (
          <div className="flex gap-2">
            <Button size="sm" variant="ghost" icon={Trash2} loading={discarding} onClick={() => notify.run(discard(book.version), 'Draft discarded')}>Discard</Button>
            <Button size="sm" variant="secondary" icon={Save} loading={saving} disabled={!dirty} onClick={save}>Save draft</Button>
            <Button size="sm" icon={Upload} disabled={dirty} title={dirty ? 'Save first' : undefined} onClick={() => setPublishing(true)}>Publish…</Button>
          </div>
        )}
      </div>

      {editable && book.changes?.length > 0 && (
        <div className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">
          <p className="font-medium">Against the prices in force (saved changes)</p>
          <ul className="list-disc pl-5">{book.changes.map((c) => <li key={`${c.kind}-${c.id}-${c.field}`}>{changeText(c)}</li>)}</ul>
        </div>
      )}

      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="bg-slate-50 text-left text-xs uppercase text-slate-500">
            <tr><th className="px-3 py-2">Plan</th>{PLAN_FIELDS.map(([k, l]) => <th key={k} className="px-3 py-2">{l}</th>)}<th className="px-3 py-2">Modules</th></tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {plans.map((p) => (
              <tr key={p.id}>
                <td className="px-3 py-2 font-medium">{p.name}</td>
                {PLAN_FIELDS.map(([k]) => (
                  <td key={k} className="px-3 py-2">
                    {editable && !(p.id === 'free' && k === 'price')
                      ? <Input className="w-24" type="number" min="0" value={p[k] ?? ''} placeholder={NULLABLE.includes(k) ? '∞' : ''} onChange={(e) => setPlan(p.id, k, e.target.value)} />
                      : <span className="tabular">{p[k] === null || p[k] === undefined ? '∞' : k === 'price' ? money(p[k]) : p[k]}</span>}
                  </td>
                ))}
                <td className="px-3 py-2">
                  <div className="flex max-w-xs flex-wrap gap-1">
                    {modules.map((m) => {
                      const on = p.modules.includes(m.id);
                      return editable && !m.core ? (
                        <button key={m.id} type="button" onClick={() => togglePlanModule(p.id, m.id)}
                          className={`rounded px-1.5 py-0.5 text-xs ring-1 ring-inset ${on ? 'bg-brand-50 text-brand-700 ring-brand-500/40' : 'text-slate-400 ring-slate-200'}`}>{MODULE_LABELS[m.id] || m.name}</button>
                      ) : on ? <Badge key={m.id}>{MODULE_LABELS[m.id] || m.name}</Badge> : null;
                    })}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <div>
          <p className="mb-1 text-xs font-semibold uppercase text-slate-500">Modules (add-on and Enterprise prices)</p>
          <table className="w-full text-sm"><tbody className="divide-y divide-slate-100">
            {modules.map((m) => (
              <tr key={m.id}>
                <td className="py-1.5">{m.name}{m.core && <span className="ml-1 text-xs text-slate-400">(core)</span>}</td>
                <td className="py-1.5 text-right">
                  {editable ? <Input className="ml-auto w-24" type="number" min="0" value={m.price} onChange={(e) => setModules(modules.map((x) => (x.id === m.id ? { ...x, price: Number(e.target.value) } : x)))} /> : <span className="tabular">{money(m.price)}</span>}
                </td>
              </tr>
            ))}
          </tbody></table>
        </div>
        <div className="space-y-3">
          <p className="mb-1 text-xs font-semibold uppercase text-slate-500">Other</p>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Extra unit / month (₹)">{editable ? <Input type="number" min="0" value={extra} onChange={(e) => setExtra(e.target.value)} /> : <p className="tabular">{money(extra)}</p>}</Field>
            <Field label="Yearly: months charged">{editable ? <Input type="number" min="1" max="12" value={months} onChange={(e) => setMonths(e.target.value)} /> : <p>{months} of 12</p>}</Field>
            <Field label="Enterprise: warehouses per unit">{editable ? <Input type="number" min="1" value={custom.warehousesPerUnit} onChange={(e) => setCustom({ ...custom, warehousesPerUnit: Number(e.target.value) })} /> : <p>{custom.warehousesPerUnit}</p>}</Field>
            <Field label="Enterprise: integrations">{editable ? <Input type="number" min="0" value={custom.connectors} onChange={(e) => setCustom({ ...custom, connectors: Number(e.target.value) })} /> : <p>{custom.connectors}</p>}</Field>
          </div>
        </div>
      </div>
      {publishing && <PublishModal book={book} onClose={() => setPublishing(false)} />}
    </div>
  );
}

export default function PriceBookPanel() {
  const notify = useNotify();
  const { data, isLoading, error } = usePriceBooksQuery();
  const [create, { isLoading: creating }] = useCreatePriceBookDraftMutation();
  const [selected, setSelected] = useState(null);
  const info = data?.data;
  const draft = info?.versions.find((v) => v.status === 'draft');
  const showing = selected ?? draft?.version ?? info?.current ?? 0;
  const { data: bookRes, isFetching } = usePriceBookVersionQuery(showing, { skip: !info });

  if (isLoading) return <div className="p-6"><Spinner /></div>;
  if (error) return <div className="p-6"><ErrorNote error={error} /></div>;

  return (
    <div className="grid lg:grid-cols-[220px_1fr]">
      <aside className="border-b border-slate-100 p-3 lg:border-b-0 lg:border-r">
        <Button size="sm" icon={FilePlus2} className="mb-3 w-full" disabled={Boolean(draft)} loading={creating} title={draft ? 'Finish or discard the open draft first' : undefined}
          onClick={async () => { const r = await notify.run(create({}), 'Draft created from the prices in force'); if (r) setSelected(r.data.version); }}>
          New draft
        </Button>
        <ul className="space-y-1 text-sm">
          {info.versions.map((v) => (
            <li key={v.version}>
              <button type="button" onClick={() => setSelected(v.version)} className={`w-full rounded-md px-2 py-1.5 text-left ${showing === v.version ? 'bg-slate-100 font-medium' : 'hover:bg-slate-50'}`}>
                v{v.version} {v.status === 'draft' ? <Badge tone="amber">Draft</Badge> : v.inForce ? <Badge tone="green">In force</Badge> : new Date(v.effectiveFrom) > new Date() ? <Badge tone="blue"><CalendarClock className="mr-0.5 inline h-3 w-3" />{formatDate(v.effectiveFrom)}</Badge> : null}
                <span className="block text-xs text-slate-400">{v.publishedAt ? formatDate(v.publishedAt) : `by ${v.createdByEmail || '-'}`}</span>
              </button>
            </li>
          ))}
          <li>
            <button type="button" onClick={() => setSelected(0)} className={`w-full rounded-md px-2 py-1.5 text-left ${showing === 0 ? 'bg-slate-100 font-medium' : 'hover:bg-slate-50'}`}>
              <BookOpen className="mr-1 inline h-3.5 w-3.5 text-slate-400" />Built-in list {info.builtIn && <Badge tone="green">In force</Badge>}
              <span className="block text-xs text-slate-400">config/pricing.js</span>
            </button>
          </li>
        </ul>
      </aside>
      <div>{isFetching && !bookRes ? <div className="p-6"><Spinner /></div> : bookRes && <Editor book={bookRes.data} />}</div>
    </div>
  );
}
