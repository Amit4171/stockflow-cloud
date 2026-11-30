// Audit log screen: who did what and when (admins and managers).

import { useState } from 'react';
import { useAuditLogsQuery } from '../../features/reports/reportsApi';
import { useSession } from '../../hooks/useSession';
import { Badge, Card, ErrorNote, PageHeader, Select, Toolbar } from '../../components/ui';
import DataTable, { Pagination } from '../../components/common/DataTable';
import { formatDateTime } from '../../utils/format';

const ENTITIES = ['Product', 'Inventory', 'PurchaseOrder', 'MaterialReceipt', 'BillOfMaterials', 'ProductionOrder', 'StockTransfer', 'SalesOrder', 'Invoice', 'User', 'BusinessUnit', 'Supplier', 'Customer'];

export default function AuditLogPage() {
  const { activeUnit } = useSession();
  const [entity, setEntity] = useState('');
  const [page, setPage] = useState(1);
  const { data, isFetching, error } = useAuditLogsQuery({ unit: activeUnit, entity, page, limit: 30 });

  const columns = [
    { key: 'when', header: 'When', render: (e) => <span className="whitespace-nowrap text-slate-600">{formatDateTime(e.createdAt)}</span> },
    { key: 'user', header: 'User', render: (e) => e.user?.name || 'System' },
    { key: 'action', header: 'Action', render: (e) => <span className="font-mono text-xs">{e.action}</span> },
    { key: 'unit', header: 'Unit', render: (e) => e.unit && <Badge tone="indigo">{e.unit.code}</Badge> },
    { key: 'summary', wrap: true, header: 'Details', render: (e) => <span className="text-slate-700">{e.summary}</span> },
  ];

  return (
    <>
      <PageHeader title="Audit log" description="Every business event, written in the same database transaction as the change itself." />
      <Toolbar>
        <Select value={entity} onChange={(e) => { setEntity(e.target.value); setPage(1); }} className="w-56" placeholder="All record types">
          {ENTITIES.map((x) => <option key={x} value={x}>{x}</option>)}
        </Select>
      </Toolbar>
      <ErrorNote error={error} />
      <Card padded={false}>
        <DataTable columns={columns} rows={data?.data} loading={isFetching && !data} empty="No audit entries" />
        <Pagination pagination={data?.pagination} onPage={setPage} />
      </Card>
    </>
  );
}
