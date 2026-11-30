// Sync history of one connection (any connector), newest first.

import { useState } from 'react';
import { useIntegrationHistoryQuery } from '../../features/integrations/integrationsApi';
import { Badge, Card, ErrorNote, Select, Toolbar } from '../ui';
import DataTable, { Pagination } from '../common/DataTable';
import { formatDateTime, humanize } from '../../utils/format';

const TONE = { ok: 'green', warning: 'amber', error: 'red' };

export default function SyncHistory({ connectionId, systemName = 'StockFlow' }) {
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState('');
  const { data, isFetching, error } = useIntegrationHistoryQuery({ id: connectionId, page, status, limit: 30 }, { pollingInterval: 30000 });
  return (
    <>
      <Toolbar>
        <Select className="w-44" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }} aria-label="History filter">
          <option value="">Everything</option>
          <option value="error">Problems only</option>
          <option value="warning">Warnings</option>
        </Select>
      </Toolbar>
      <ErrorNote error={error} />
      <Card padded={false}>
        <DataTable loading={isFetching && !data} rows={data?.data} empty="No history yet" columns={[
          { key: 'createdAt', header: 'When', render: (l) => formatDateTime(l.createdAt) },
          { key: 'action', header: 'What', render: (l) => humanize(l.action) },
          { key: 'status', header: 'Result', render: (l) => <Badge tone={TONE[l.status]}>{humanize(l.status)}</Badge> },
          { key: 'message', header: 'Detail', wrap: true, className: 'max-w-xl text-slate-700', render: (l) => (
            <div>
              <div>{l.message}</div>
              {l.details?.problems?.length > 0 && (
                <ul className="mt-1 list-disc pl-4 text-xs text-amber-700">
                  {l.details.problems.slice(0, 5).map((p, i) => <li key={i}>{p.externalOrderId ? `${p.externalOrderId}: ` : ''}{p.message}</li>)}
                </ul>
              )}
              {l.details?.refused?.length > 0 && (
                <ul className="mt-1 list-disc pl-4 text-xs text-amber-700">
                  {l.details.refused.slice(0, 5).map((p) => <li key={p.externalId}>{p.sku || p.externalId}: {p.error}</li>)}
                </ul>
              )}
            </div>
          ) },
          { key: 'trigger', header: 'Why', render: (l) => (l.details?.trigger ? humanize(l.details.trigger) : '') },
          { key: 'user', header: 'By', render: (l) => l.user?.name || systemName },
        ]} />
        <Pagination pagination={data?.pagination} onPage={setPage} />
      </Card>
    </>
  );
}
