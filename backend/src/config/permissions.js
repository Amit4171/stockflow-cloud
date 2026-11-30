// Role -> capability map. Unit-level access (which units a user can touch) is
// enforced separately in services/accessService.js.
const ROLES = ['admin', 'manager', 'operator', 'viewer'];

const PERMISSIONS = {
  'users:manage': ['admin'],
  'units:manage': ['admin'],
  'audit:read': ['admin', 'manager'],
  'products:write': ['admin', 'manager'],
  'inventory:adjust': ['admin', 'manager'],
  // Warehouses inside a unit the user already has access to.
  'warehouses:manage': ['admin', 'manager'],
  // Moving stock between warehouses of one unit - an everyday store job.
  'inventory:move': ['admin', 'manager', 'operator'],
  'skus:write': ['admin', 'manager'],
  // Stage 3: holds, safety stock, stock checks, channel orders, job queue.
  'inventory:hold': ['admin', 'manager'],
  'inventory:reconcile': ['admin', 'manager'],
  'inventory:reconcile_fix': ['admin'],
  'settings:stock': ['admin'],
  'channel_orders:write': ['admin', 'manager', 'operator'],
  'jobs:manage': ['admin', 'manager'],
  // Stage 4: stock files (CSV / Excel) and channel stock shares.
  'imports:write': ['admin', 'manager'],
  'channels:allocate': ['admin', 'manager'],
  // Stage 5: integrations (Tally first). Connecting, pairing, credentials and
  // mappings are admin-only; managers can watch sync status and fix postings.
  'integrations:manage': ['admin'],
  'integrations:read': ['admin', 'manager'],
  'integrations:operate': ['admin', 'manager'],
  'partners:write': ['admin', 'manager'],
  'purchases:write': ['admin', 'manager', 'operator'],
  'receipts:write': ['admin', 'manager', 'operator'],
  'bom:write': ['admin', 'manager'],
  'production:write': ['admin', 'manager', 'operator'],
  'transfers:write': ['admin', 'manager', 'operator'],
  'sales:write': ['admin', 'manager', 'operator'],
  'invoices:write': ['admin', 'manager'],
  'billing:manage': ['admin'],
  // Stage 9: brands (parent company -> brand -> units) and job work.
  'brands:manage': ['admin'],
  'jobwork:write': ['admin', 'manager', 'operator'],
  // Closing short or writing off material left at a job worker.
  'jobwork:close': ['admin', 'manager'],
};

function hasPermission(role, permission) {
  const allowed = PERMISSIONS[permission];
  if (!allowed) throw new Error(`Unknown permission "${permission}"`);
  return allowed.includes(role);
}

module.exports = { ROLES, PERMISSIONS, hasPermission };
