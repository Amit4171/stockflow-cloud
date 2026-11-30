// After "Connect with Shopify / Amazon / Flipkart" the server sends the
// browser back with ?oauth=connected|failed&reason=... This shows the outcome
// once and removes it from the address. Returns the outcome seen on arrival
// (so a page can open the right tab).

import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router';
import { useNotify } from './useNotify';

export function useOAuthOutcome() {
  const [search, setSearch] = useSearchParams();
  const notify = useNotify();
  const outcome = search.get('oauth');
  const reason = search.get('reason');
  const [arrivedWith] = useState(outcome);
  const shown = useRef(false); // once, even when React runs effects twice in development
  useEffect(() => {
    if (!outcome || shown.current) return;
    shown.current = true;
    if (outcome === 'connected') notify.success('Connected - testing the connection now');
    else notify.error(reason || 'The connection was not approved');
    setSearch({}, { replace: true });
  }, [outcome, reason, notify, setSearch]);
  return arrivedWith;
}
