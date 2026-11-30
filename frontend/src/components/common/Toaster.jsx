// Shows success/error toasts queued in the UI slice.

import { useEffect } from 'react';
import { useDispatch, useSelector } from 'react-redux';
import { CheckCircle2, AlertCircle, X } from 'lucide-react';
import { toastDismissed } from '../../features/ui/uiSlice';

function Toast({ toast }) {
  const dispatch = useDispatch();
  useEffect(() => {
    const t = setTimeout(() => dispatch(toastDismissed(toast.id)), toast.kind === 'error' ? 6000 : 3500);
    return () => clearTimeout(t);
  }, [dispatch, toast]);

  const ok = toast.kind === 'success';
  return (
    // status/alert so screen readers announce it (errors interrupt).
    <div role={ok ? 'status' : 'alert'} className={`pointer-events-auto flex w-80 items-start gap-2.5 rounded-lg border bg-white px-3.5 py-3 text-sm shadow-lg ${ok ? 'border-emerald-200' : 'border-rose-200'}`}>
      {ok ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" /> : <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />}
      <p className="flex-1 text-slate-700">{toast.message}</p>
      <button type="button" onClick={() => dispatch(toastDismissed(toast.id))} className="text-slate-400 hover:text-slate-600" aria-label="Dismiss">
        <X className="h-4 w-4" />
      </button>
    </div>
  );
}

export default function Toaster() {
  const toasts = useSelector((s) => s.ui.toasts);
  return (
    <div className="pointer-events-none fixed bottom-4 right-4 z-50 flex flex-col gap-2">
      {toasts.map((t) => <Toast key={t.id} toast={t} />)}
    </div>
  );
}
