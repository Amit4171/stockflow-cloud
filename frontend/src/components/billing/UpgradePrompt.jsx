// Popup shown when the API answers 402 (plan limit or missing module).

import { useDispatch, useSelector } from 'react-redux';
import { useNavigate } from 'react-router';
import { Lock, Sparkles } from 'lucide-react';
import { upgradePromptClosed } from '../../features/ui/uiSlice';
import { useSession } from '../../hooks/useSession';
import { Button } from '../ui';
import Modal from '../common/Modal';

const TITLES = {
  PLAN_REQUIRED: 'Not included in your plan',
  LIMIT_REACHED: 'Plan limit reached',
  SUBSCRIPTION_INACTIVE: 'Your subscription has ended',
};

// One place that reacts to every 402 from the API, whichever screen caused it.
export default function UpgradePrompt() {
  const dispatch = useDispatch();
  const navigate = useNavigate();
  const { can } = useSession();
  const prompt = useSelector((s) => s.ui.upgradePrompt);
  const close = () => dispatch(upgradePromptClosed());

  const goToBilling = () => {
    close();
    navigate('/billing');
  };

  return (
    <Modal
      open={Boolean(prompt)}
      onClose={close}
      size="sm"
      title={TITLES[prompt?.code] || 'Upgrade needed'}
      footer={(
        <>
          <Button variant="secondary" onClick={close}>Not now</Button>
          {can('billing:manage')
            ? <Button icon={Sparkles} onClick={goToBilling}>See plans</Button>
            : null}
        </>
      )}
    >
      <div className="flex gap-3">
        <span className="mt-0.5 rounded-lg bg-amber-50 p-2 text-amber-600"><Lock className="h-5 w-5" /></span>
        <div className="text-sm text-slate-600">
          <p>{prompt?.message}</p>
          {!can('billing:manage') && <p className="mt-2 text-slate-500">Ask your company admin to upgrade the plan.</p>}
        </div>
      </div>
    </Modal>
  );
}
