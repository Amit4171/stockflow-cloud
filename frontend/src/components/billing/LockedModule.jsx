// Shown instead of a page when the company's plan doesn't include the module.

import { Link } from 'react-router';
import { Lock } from 'lucide-react';
import { useSession } from '../../hooks/useSession';
import { MODULE_LABELS } from '../../utils/plans';
import { Card } from '../ui';

const PITCH = {
  purchasing: 'Raise purchase orders to suppliers, receive goods against them and see what is still pending.',
  sales: 'Take sales orders, dispatch stock and raise GST invoices with payment tracking.',
  transfers: 'Move stock between your units with dispatch, in-transit and receipt - nothing gets lost on the way.',
  manufacturing: 'Bills of materials, production orders, automatic material consumption and finished-goods costing.',
  reports: 'Movement, purchase, sales and manufacturing reports with trends and CSV export.',
};

// Shown in place of a page whose module isn't in the plan. The data from an
// earlier, bigger plan is still in the database - it reappears on upgrade.
export default function LockedModule({ module }) {
  const { can, subscription } = useSession();
  return (
    <div className="mx-auto max-w-lg pt-10">
      <Card>
        <div className="flex flex-col items-center py-6 text-center">
          <span className="mb-4 rounded-full bg-amber-50 p-3 text-amber-600"><Lock className="h-6 w-6" /></span>
          <h1 className="text-lg font-semibold text-slate-900">{MODULE_LABELS[module]} is not in your plan</h1>
          <p className="mt-2 text-sm text-slate-500">{PITCH[module]}</p>
          <p className="mt-1 text-sm text-slate-500">You are on <b>{subscription?.planName}</b>.</p>
          {can('billing:manage') ? (
            <Link to={`/billing?add=${module}`} className="mt-5 rounded-lg bg-brand-600 px-4 py-2 text-sm font-medium text-white hover:bg-brand-700">
              Add {MODULE_LABELS[module]}
            </Link>
          ) : (
            <p className="mt-5 text-sm text-slate-500">Ask your company admin to add it.</p>
          )}
        </div>
      </Card>
    </div>
  );
}
