// Mirrors backend/src/config/permissions.js so the UI can hide actions a user
// can't take. The server remains the source of truth.
const PERMISSIONS = {
  'users:manage': ['admin'],
  'units:manage': ['admin'],
  'audit:read': ['admin', 'manager'],
  'products:write': ['admin', 'manager'],
  'inventory:adjust': ['admin', 'manager'],
  'warehouses:manage': ['admin', 'manager'],
  'inventory:move': ['admin', 'manager', 'operator'],
  'skus:write': ['admin', 'manager'],
  'inventory:hold': ['admin', 'manager'],
  'inventory:reconcile': ['admin', 'manager'],
  'inventory:reconcile_fix': ['admin'],
  'settings:stock': ['admin'],
  'channel_orders:write': ['admin', 'manager', 'operator'],
  'jobs:manage': ['admin', 'manager'],
  // Stage 4: stock files (CSV / Excel) and channel stock shares.
  'imports:write': ['admin', 'manager'],
  'channels:allocate': ['admin', 'manager'],
  // Stage 5: integrations.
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
  // Stage 9: brands and job work.
  'brands:manage': ['admin'],
  'jobwork:write': ['admin', 'manager', 'operator'],
  'jobwork:close': ['admin', 'manager'],
};

export const can = (user, permission) => Boolean(user && PERMISSIONS[permission]?.includes(user.role));

export const canUseUnit = (user, unitId) =>
  Boolean(user && (user.role === 'admin' || (user.units || []).some((u) => String(u._id ?? u) === String(unitId))));
