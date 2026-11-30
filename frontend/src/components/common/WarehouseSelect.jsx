// Warehouse picker for documents (receipt, sale, production, transfer).
// Shows nothing when the unit has only one active warehouse - most small
// businesses never see it - and "left empty" means the unit's default.

import { useWarehousesQuery } from '../../features/warehouses/warehousesApi';
import { Field, Select } from '../ui';

export default function WarehouseSelect({ unit, value, onChange, label = 'Warehouse', hint, className }) {
  const { data } = useWarehousesQuery({ unit: unit || undefined }, { skip: !unit });
  const list = (data?.data || []).filter((w) => w.active && (w.unit?._id || w.unit) === unit);
  if (list.length < 2) return null;
  return (
    <Field label={label} hint={hint} className={className}>
      <Select value={value || ''} onChange={(e) => onChange(e.target.value || undefined)}>
        <option value="">Default ({list.find((w) => w.isDefault)?.code || 'MAIN'})</option>
        {list.filter((w) => !w.isDefault).map((w) => <option key={w._id} value={w._id}>{w.code} · {w.name}</option>)}
      </Select>
    </Field>
  );
}
