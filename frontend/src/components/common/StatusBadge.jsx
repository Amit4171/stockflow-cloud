// Coloured badges for document statuses, item types and movement types.

import { Badge } from '../ui';
import { humanize } from '../../utils/format';

const TONE_BY_STATUS = {
  open: 'blue',
  confirmed: 'blue',
  planned: 'blue',
  pending: 'amber',
  partially_received: 'amber',
  in_progress: 'violet',
  at_worker: 'violet',
  in_transit: 'violet',
  dispatched: 'violet',
  unpaid: 'amber',
  received: 'green',
  completed: 'green',
  invoiced: 'green',
  paid: 'green',
  closed: 'gray',
  cancelled: 'red',
  void: 'red',
  // channel orders, jobs
  reserved: 'blue',
  short: 'amber',
  returned: 'gray',
  partially_returned: 'amber',
  queued: 'blue',
  running: 'violet',
  succeeded: 'green',
  failed: 'amber',
  dead: 'red',
  // stock imports and their lines
  mapping: 'gray',
  previewed: 'blue',
  applying: 'violet',
  completed_with_issues: 'amber',
  ok: 'green',
  warning: 'amber',
  error: 'red',
  review: 'violet',
  applied: 'green',
  skipped: 'gray',
  unchanged: 'gray',
};

const TONE_BY_TYPE = { raw_material: 'amber', component: 'blue', finished_good: 'green' };

export default function StatusBadge({ status }) {
  return <Badge tone={TONE_BY_STATUS[status] || 'gray'}>{humanize(status)}</Badge>;
}

export function TypeBadge({ type }) {
  return <Badge tone={TONE_BY_TYPE[type] || 'gray'}>{humanize(type)}</Badge>;
}

const MOVEMENT_TONE = {
  OPENING: 'gray', ADJUSTMENT_IN: 'gray', ADJUSTMENT_OUT: 'gray',
  PURCHASE_RECEIPT: 'green', PRODUCTION_OUTPUT: 'indigo', PRODUCTION_CONSUMPTION: 'violet',
  TRANSFER_IN: 'blue', TRANSFER_OUT: 'amber', TRANSFER_RETURN: 'blue', SALES_DISPATCH: 'red',
  WAREHOUSE_OUT: 'gray', WAREHOUSE_IN: 'gray',
  STOCK_BLOCK: 'amber', STOCK_UNBLOCK: 'green', CHANNEL_DISPATCH: 'red', CHANNEL_RETURN: 'blue', RECONCILIATION: 'violet', STOCK_IMPORT: 'indigo',
  JOB_WORK_ISSUE: 'amber', JOB_WORK_RETURN: 'blue', JOB_WORK_CONSUMPTION: 'violet', JOB_WORK_SCRAP: 'red', JOB_WORK_OUTPUT: 'indigo',
};

export function MovementBadge({ type }) {
  return <Badge tone={MOVEMENT_TONE[type]}>{humanize(type)}</Badge>;
}
