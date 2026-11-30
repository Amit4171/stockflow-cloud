// The pretend shop behind a connection in Simulated mode: what it now shows
// for each listing (the stock StockFlow sent) and its orders, with buttons
// that make things happen there - a new order, a shipment, a cancellation, a
// return - which reach StockFlow exactly as real ones would.

import { Archive, ArchiveRestore, PackageCheck, PackagePlus, Undo2, XCircle } from 'lucide-react';
import { useSession } from '../../hooks/useSession';
import { useNotify } from '../../hooks/useNotify';
import { useIntegrationSimulatorQuery, useSimulateIntegrationMutation } from '../../features/integrations/integrationsApi';
import { Badge, Button, Card, ErrorNote } from '../ui';
import DataTable from '../common/DataTable';
import { formatDateTime, humanize } from '../../utils/format';

const ACTIONS = [
  { event: 'new_order', label: 'New order', icon: PackagePlus },
  { event: 'ship_order', label: 'Ship oldest open order', icon: PackageCheck },
  { event: 'cancel_order', label: 'Cancel oldest open order', icon: XCircle },
  { event: 'return_order', label: 'Return oldest shipped order', icon: Undo2 },
  { event: 'archive_listing', label: 'Archive a listing', icon: Archive },
  { event: 'restore_listing', label: 'Restore a listing', icon: ArchiveRestore },
];
const ORDER_TONE = { open: 'blue', shipped: 'green', cancelled: 'gray', returned: 'amber' };

function said(d, label) {
  const r = d.data;
  if (r.listing) return `${r.listing.name} ${r.topic === 'listings/archived' ? 'archived' : 'restored'} on the simulated ${label}`;
  const what = `${r.order.externalOrderId} (${humanize(r.order.status)})`;
  return r.delivered === 'webhook'
    ? `${what} sent to StockFlow as a webhook - it shows under Events in a few seconds`
    : `${what} is waiting on the simulated ${label} - press Fetch orders to bring it in`;
}

export default function SimulatorPanel({ connection, provider }) {
  const { can } = useSession();
  const notify = useNotify();
  const { data, error, isFetching } = useIntegrationSimulatorQuery(connection._id, { pollingInterval: 10000 });
  const [simulate, { isLoading, originalArgs }] = useSimulateIntegrationMutation();
  const sim = data?.data;
  return (
    <Card title={`Simulated ${provider.label}`} padded={false}>
      <div className="space-y-3 p-5">
        <p className="text-sm text-slate-600">
          A pretend {provider.label} account made from your own items, so every part of the connection can be tried without a real one.
          Stock StockFlow sends lands here; orders made here reach StockFlow {provider.capabilities.includes('webhooks') ? 'as signed webhooks, just like real ones' : 'on the next order fetch'}.
        </p>
        {can('integrations:operate') && connection.enabled && (
          <div className="flex flex-wrap gap-2" data-testid="simulator-actions">
            {ACTIONS.map((a) => (
              <Button key={a.event} size="sm" variant="secondary" icon={a.icon} loading={isLoading && originalArgs?.event === a.event}
                onClick={() => notify.run(simulate({ id: connection._id, event: a.event }), (d) => said(d, provider.label))}>
                {a.label}
              </Button>
            ))}
          </div>
        )}
        <ErrorNote error={error} />
      </div>
      <div className="grid gap-0 border-t border-slate-100 lg:grid-cols-2 lg:divide-x lg:divide-slate-100">
        <div>
          <div className="px-4 pt-3 text-xs font-semibold uppercase tracking-wide text-slate-500">Listings on the shop</div>
          <DataTable loading={isFetching && !sim} rows={sim?.listings} rowKey={(l) => l.externalId} empty="No listings yet" columns={[
            { key: 'name', header: 'Listing', wrap: true, render: (l) => <span><span className="font-medium text-slate-800">{l.name}</span><span className="block text-xs text-slate-500">{l.externalId} · {l.sku}</span></span> },
            { key: 'quantity', header: 'Shop shows', align: 'right', render: (l) => (l.archived ? <Badge tone="gray">Archived</Badge> : l.quantity) },
            { key: 'quantityAt', header: 'Updated', render: (l) => formatDateTime(l.quantityAt) },
          ]} />
        </div>
        <div>
          <div className="px-4 pt-3 text-xs font-semibold uppercase tracking-wide text-slate-500">Orders on the shop</div>
          <DataTable loading={isFetching && !sim} rows={sim?.orders} rowKey={(o) => o.externalOrderId} empty="No orders yet" emptyHint="Press New order." columns={[
            { key: 'externalOrderId', header: 'Order', render: (o) => <span><span className="font-medium text-slate-800">{o.externalOrderId}</span><span className="block text-xs text-slate-500">{o.customerName}</span></span> },
            { key: 'lines', header: 'Items', wrap: true, className: 'text-xs', render: (o) => o.lines.map((l) => `${l.quantity} × ${l.sku}`).join(', ') },
            { key: 'status', header: 'Status', render: (o) => <Badge tone={ORDER_TONE[o.status]}>{humanize(o.status)}</Badge> },
            { key: 'updatedAt', header: 'Changed', render: (o) => formatDateTime(o.updatedAt) },
          ]} />
        </div>
      </div>
    </Card>
  );
}
