// Top banner for trial days left, overdue payment or read-only accounts.

import { Link } from 'react-router';
import { AlertTriangle, Clock, Lock } from 'lucide-react';
import { useSession } from '../../hooks/useSession';
import { formatDate } from '../../utils/format';
import { cx } from '../ui';

// Thin strip above every page when the subscription needs attention.
export default function SubscriptionBanner() {
  const { subscription: sub, can, company } = useSession();
  if (!sub || company?.internal) return null;

  let tone;
  let Icon;
  let text;
  if (sub.state === 'trialing' && sub.daysLeft <= 7) {
    tone = 'bg-violet-50 text-violet-800 border-violet-200';
    Icon = Clock;
    text = `${sub.daysLeft} day${sub.daysLeft === 1 ? '' : 's'} left in your free trial (until ${formatDate(sub.trialEndsAt)}). Pick a plan to keep everything running.`;
  } else if (sub.state === 'past_due') {
    tone = 'bg-amber-50 text-amber-900 border-amber-200';
    Icon = AlertTriangle;
    text = `Your plan expired on ${formatDate(sub.currentPeriodEnd)}. Renew within ${sub.daysLeft} day${sub.daysLeft === 1 ? '' : 's'} to avoid the account becoming read-only.`;
  } else if (sub.state === 'expired') {
    tone = 'bg-rose-50 text-rose-800 border-rose-200';
    Icon = Lock;
    text = 'Your account is read-only. All your data is safe and visible - renew to start recording again.';
  } else if (sub.state === 'suspended') {
    tone = 'bg-rose-50 text-rose-800 border-rose-200';
    Icon = Lock;
    text = 'This account is suspended. Please contact StockFlow support.';
  } else {
    return null;
  }

  return (
    <div className={cx('no-print flex items-center gap-2 border-b px-4 py-2 text-sm lg:px-6', tone)}>
      <Icon className="h-4 w-4 shrink-0" />
      <span className="flex-1">{text}</span>
      {can('billing:manage') && sub.state !== 'suspended' && (
        <Link to="/billing" className="shrink-0 font-semibold underline underline-offset-2">
          {sub.state === 'trialing' ? 'Choose a plan' : 'Renew now'}
        </Link>
      )}
    </div>
  );
}
