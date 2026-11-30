// Shortcut for showing success/error toasts.

import { useCallback, useMemo } from 'react';
import { useDispatch } from 'react-redux';
import { toastAdded } from '../features/ui/uiSlice';
import { errorMessage } from '../services/api';

export function useNotify() {
  const dispatch = useDispatch();
  const success = useCallback((msg) => dispatch(toastAdded('success', msg)), [dispatch]);
  const error = useCallback((err) => dispatch(toastAdded('error', typeof err === 'string' ? err : errorMessage(err))), [dispatch]);

  // Runs an RTK mutation, toasts the outcome, returns the data (or null).
  const run = useCallback(async (promise, okMessage) => {
    try {
      const data = await promise.unwrap();
      if (okMessage) success(typeof okMessage === 'function' ? okMessage(data) : okMessage);
      return data ?? true;
    } catch (err) {
      // 402s already opened the upgrade prompt; a toast on top would be noise.
      if (err?.status !== 402) error(err);
      return null;
    }
  }, [success, error]);

  return useMemo(() => ({ success, error, run }), [success, error, run]);
}
