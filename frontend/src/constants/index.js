// Fixed lists shared by pages: item types, movement types, roles, chart colours.
// Keep MOVEMENT_TYPES in step with backend/src/models/StockMovement.js.

export const PRODUCT_TYPES = [
  { value: 'raw_material', label: 'Raw material' },
  { value: 'component', label: 'Component' },
  { value: 'finished_good', label: 'Finished good' },
];

export const MOVEMENT_TYPES = [
  'OPENING', 'ADJUSTMENT_IN', 'ADJUSTMENT_OUT', 'PURCHASE_RECEIPT', 'PRODUCTION_CONSUMPTION',
  'PRODUCTION_OUTPUT', 'TRANSFER_OUT', 'TRANSFER_IN', 'TRANSFER_RETURN', 'SALES_DISPATCH',
  'WAREHOUSE_OUT', 'WAREHOUSE_IN',
  'STOCK_BLOCK', 'STOCK_UNBLOCK', 'CHANNEL_DISPATCH', 'CHANNEL_RETURN', 'RECONCILIATION', 'STOCK_IMPORT',
];

// Keep in step with backend/src/models/ChannelOrder.js.
export const CHANNELS = [
  { value: 'shopify', label: 'Shopify' },
  { value: 'amazon', label: 'Amazon' },
  { value: 'flipkart', label: 'Flipkart' },
  { value: 'api', label: 'API' },
  { value: 'manual', label: 'Manual / other' },
];
export const CHANNEL_ORDER_STATUSES = ['reserved', 'short', 'dispatched', 'cancelled', 'returned', 'partially_returned'];

export const WAREHOUSE_KINDS = [
  { value: 'store', label: 'Store' },
  { value: 'godown', label: 'Godown' },
  { value: 'shop', label: 'Shop / showroom' },
  { value: 'production', label: 'Production store' },
  { value: 'third_party', label: 'Third-party (3PL)' },
  { value: 'other', label: 'Other' },
];

export const ROLES = ['admin', 'manager', 'operator', 'viewer'];

export const CHART_COLORS = ['#4f46e5', '#0d9488', '#f59e0b', '#e11d48', '#0284c7', '#7c3aed'];
