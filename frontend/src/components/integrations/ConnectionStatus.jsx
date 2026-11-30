// Shared words and badges for connection state, used by the Control Centre
// and every connector screen, so "Connected" or "Pending external
// configuration" mean the same thing everywhere.

import { AlertTriangle } from 'lucide-react';
import { Badge } from '../ui';

export const STATE = {
  connected: { tone: 'green', label: 'Connected' },
  warning: { tone: 'amber', label: 'Retrying' },
  offline: { tone: 'amber', label: 'Bridge offline' },
  error: { tone: 'red', label: 'Needs attention' },
  awaiting_bridge: { tone: 'blue', label: 'Waiting for the bridge' },
  pending_configuration: { tone: 'gray', label: 'Not set up yet' },
  disabled: { tone: 'gray', label: 'Switched off' },
};

export const MODE = {
  simulated: { label: 'Simulated', hint: 'Talks to StockFlow’s built-in simulator. Nothing reaches a real account.' },
  sandbox: { label: 'Sandbox', hint: 'Talks to the provider’s official test system with test credentials.' },
  live: { label: 'Live', hint: 'Talks to a real account. Changes affect real listings, orders and customers.' },
};

export function StateBadge({ state }) {
  const s = STATE[state] || STATE.pending_configuration;
  return <Badge tone={s.tone}>{s.label}</Badge>;
}

export function ModeBadge({ mode }) {
  if (!mode) return null;
  return <Badge tone={mode === 'live' ? 'green' : mode === 'sandbox' ? 'blue' : 'violet'}>{MODE[mode]?.label || mode}</Badge>;
}

export function PendingBadge({ connection }) {
  return connection?.pendingExternalConfiguration ? <Badge tone="amber">Pending external configuration</Badge> : null;
}

// The banner on a connector screen. Nothing is called "live" until it has run
// against the real system with real credentials.
export function PendingBanner({ connection, providerLabel }) {
  if (!connection?.pendingExternalConfiguration) return null;
  return (
    <div className="mb-4 flex gap-3 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
      <div>
        <b>Pending external configuration.</b>{' '}
        {{
          sandbox: `This connection uses ${providerLabel}'s sandbox. Everything it reads and sends is test data; switch to Live with real credentials when the account is approved.`,
          live: `This connection is set to Live but has not worked with ${providerLabel} yet. Finish what is listed below and run Test connection; nothing is sent to ${providerLabel} until then.`,
        }[connection.mode] || `This connection runs against the StockFlow simulator for ${providerLabel}, not a real account. Every screen and sync works the same way, but nothing reaches a real ${providerLabel} account until it is switched to Live with real credentials.`}
      </div>
    </div>
  );
}
