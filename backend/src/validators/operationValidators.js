// Input rules for transactions: stock adjustments, purchases, receipts,
// BOMs, production, transfers, sales, invoices and report filters.

const { z, objectId, quantity, money, booleanish, pagination, optionalText, dateString } = require('./common');
const { MOVEMENT_TYPES } = require('../models/StockMovement');

const line = (extra = {}) => z.object({ product: objectId, quantity, ...extra });
const lines = (schema) => z.array(schema).min(1, 'Add at least one line').max(200);

const unitListQuery = (extra = {}) => z.object({ ...pagination, unit: objectId.optional(), ...extra });

module.exports = {
  inventoryQuery: unitListQuery({
    type: z.enum(['raw_material', 'component', 'finished_good']).optional(),
    search: optionalText(100),
    lowStock: booleanish.optional(),
    warehouse: objectId.optional(),
    // true = one row per warehouse instead of one per item
    byWarehouse: booleanish.optional(),
  }),
  movementQuery: unitListQuery({
    product: objectId.optional(),
    warehouse: objectId.optional(),
    type: z.enum(MOVEMENT_TYPES).optional(),
    from: dateString.optional(),
    to: dateString.optional(),
  }),
  // Put stock on hold / take it off hold.
  hold: z.object({
    unit: objectId,
    warehouse: objectId.optional(),
    product: objectId,
    quantity,
    reason: z.string().trim().min(3, 'Give a short reason').max(300),
  }),
  safety: z.object({
    unit: objectId,
    warehouse: objectId.optional(),
    product: objectId,
    safetyStock: z.coerce.number().min(0).max(1e9),
  }),
  stockPolicy: z.object({
    salesReservation: z.enum(['on_confirm', 'on_dispatch']).optional(),
    channelBuffer: z.coerce.number().min(0).max(1e6).optional(),
    returnHandling: z.enum(['restock', 'block']).optional(),
  }).refine((d) => Object.keys(d).length > 0, 'Nothing to change'),
  availabilityQuery: z.object({ unit: objectId.optional(), sku: optionalText(80) }),
  reconcileRun: z.object({ unit: objectId.optional() }),
  reconcileQuery: z.object({ unit: objectId.optional(), limit: z.coerce.number().int().min(1).max(100).optional() }),

  channelOrderCreate: z.object({
    channel: z.enum(['shopify', 'amazon', 'flipkart', 'api', 'manual']),
    externalOrderId: z.string().trim().min(1).max(120),
    unit: objectId,
    warehouse: objectId.optional(),
    customerName: optionalText(160),
    placedAt: dateString.optional(),
    eventId: optionalText(120),
    lines: lines(z.object({
      product: objectId.optional(),
      sku: z.string().trim().min(1).max(80).optional(),
      quantity,
      unitPrice: money.optional(),
    }).refine((l) => l.product || l.sku, { message: 'Give a SKU or an item', path: ['sku'] })),
  }),
  channelOrderAction: z.object({ eventId: optionalText(120), reason: optionalText(300) }),
  channelOrderReturn: z.object({
    eventId: optionalText(120),
    note: optionalText(300),
    lines: lines(z.object({
      lineId: objectId.optional(),
      product: objectId.optional(),
      sku: z.string().trim().max(80).optional(),
      quantity,
      condition: z.enum(['good', 'damaged']).optional(),
    })),
  }),
  channelOrderQuery: unitListQuery({
    channel: z.enum(['shopify', 'amazon', 'flipkart', 'api', 'manual']).optional(),
    status: z.enum(['reserved', 'short', 'dispatched', 'cancelled', 'returned', 'partially_returned']).optional(),
    search: optionalText(120),
  }),
  jobQuery: z.object({
    state: z.enum(['queued', 'running', 'succeeded', 'failed', 'dead']).optional(),
    type: optionalText(80),
    limit: z.coerce.number().int().min(1).max(200).optional(),
  }),

  // ---- Stage 4: stock files and channel shares ----
  importUploadQuery: z.object({ unit: objectId }),
  importQuery: unitListQuery({ status: z.enum(['mapping', 'previewed', 'applying', 'completed', 'completed_with_issues', 'cancelled', 'failed']).optional() }),
  importRowsQuery: z.object({
    ...pagination,
    status: z.string().regex(/^[a-z_,]+$/).max(80).optional(),
    search: optionalText(80),
  }),
  importPreview: z.object({
    // field -> column number (0-based) in the file; null = not in the file
    mapping: z.object({
      sku: z.number().int().min(0).max(200),
      quantity: z.number().int().min(0).max(200),
      warehouse: z.number().int().min(0).max(200).nullable().optional(),
      unitCost: z.number().int().min(0).max(200).nullable().optional(),
      name: z.number().int().min(0).max(200).nullable().optional(),
    }),
    mode: z.enum(['set', 'add']).optional(),
    asOf: z.string().trim().max(40).optional(),
    warehouse: objectId.nullable().optional(),
  }),
  importConfirm: z.object({ allowDuplicate: z.boolean().optional() }),
  importReview: z.object({
    decisions: z.array(z.object({ line: z.number().int().min(1), action: z.enum(['apply', 'skip']) })).min(1).max(500),
  }),
  channelStockQuery: z.object({ unit: objectId.optional(), sku: optionalText(80), channel: z.enum(['shopify', 'amazon', 'flipkart', 'api']).optional() }),
  allocationUpsert: z.object({
    sku: z.string().trim().min(1).max(80),
    channel: z.enum(['shopify', 'amazon', 'flipkart', 'api']),
    // mode "all" removes the rule: the channel sees all sellable stock again
    mode: z.enum(['all', 'off', 'percent', 'cap']),
    value: z.coerce.number().min(0).max(1e9).optional(),
    note: optionalText(200),
  }).refine((v) => v.mode !== 'percent' || (v.value !== undefined && v.value <= 100), { message: 'A percentage must be between 0 and 100', path: ['value'] })
    .refine((v) => v.mode !== 'cap' || v.value !== undefined, { message: 'Say how many units at most', path: ['value'] }),

  adjustment: z.object({
    unit: objectId,
    // Left out = the unit's default warehouse.
    warehouse: objectId.optional(),
    product: objectId,
    quantity: z.coerce.number().refine((n) => n !== 0, 'Quantity cannot be zero').refine((n) => Math.abs(n) <= 1e9),
    unitCost: money.optional(),
    reason: z.string().trim().min(3, 'Give a short reason').max(300),
    opening: z.boolean().optional(),
    // Write off stock that is on hold (damaged goods) instead of free stock.
    fromBlocked: z.boolean().optional(),
  }),
  warehouseMove: z.object({
    unit: objectId,
    product: objectId,
    fromWarehouse: objectId,
    toWarehouse: objectId,
    quantity,
    note: optionalText(300),
  }).refine((d) => d.fromWarehouse !== d.toWarehouse, { message: 'Pick two different warehouses', path: ['toWarehouse'] }),

  purchaseCreate: z.object({
    unit: objectId,
    supplier: objectId,
    expectedDate: dateString.optional(),
    notes: optionalText(500),
    lines: lines(line({ unitPrice: money })),
  }),
  purchaseQuery: unitListQuery({
    status: z.enum(['open', 'partially_received', 'received', 'closed', 'cancelled']).optional(),
    supplier: objectId.optional(),
    pending: booleanish.optional(),
  }),

  receiptCreate: z.object({
    purchaseOrder: objectId.optional(),
    unit: objectId.optional(),
    supplier: objectId.optional(),
    warehouse: objectId.optional(),
    notes: optionalText(500),
    lines: lines(line({ unitCost: money.optional() })),
  }),
  receiptQuery: unitListQuery({ purchaseOrder: objectId.optional(), supplier: objectId.optional() }),

  bomCreate: z.object({
    unit: objectId,
    product: objectId,
    outputQuantity: quantity.optional(),
    notes: optionalText(500),
    components: lines(line()),
  }),
  bomQuery: unitListQuery({ product: objectId.optional(), active: booleanish.optional() }),

  productionCreate: z
    .object({
      unit: objectId,
      bom: objectId.optional(),
      product: objectId.optional(),
      quantity,
      warehouse: objectId.optional(),
      plannedDate: dateString.optional(),
      notes: optionalText(500),
    })
    .refine((d) => d.bom || d.product, { message: 'Provide a BOM or a product', path: ['bom'] }),
  productionComplete: z.object({
    producedQuantity: quantity.optional(),
    consumption: z.array(z.object({ product: objectId, quantity: z.coerce.number().min(0) })).optional(),
  }),
  productionQuery: unitListQuery({
    status: z.enum(['planned', 'in_progress', 'completed', 'cancelled']).optional(),
    product: objectId.optional(),
  }),

  // Stage 9: job work. Quantities of 0 are allowed in the line lists so a
  // form can send every material; the service drops them.
  jobWorkCreate: z
    .object({
      unit: objectId,
      jobWorker: objectId,
      process: z.string().trim().min(2).max(120),
      product: objectId.optional(),
      bom: objectId.optional(),
      quantity,
      materials: z.array(z.object({ product: objectId, quantity: z.coerce.number().min(0) })).max(100).optional(),
      warehouse: objectId.optional(),
      ratePerUnit: money.optional(),
      expectedDate: dateString.optional(),
      notes: optionalText(500),
    })
    .refine((d) => d.bom || (d.product && d.materials?.length), { message: 'Pick the finished item and its materials, or a BOM', path: ['materials'] }),
  jobWorkIssue: z.object({
    lines: z.array(z.object({ product: objectId, quantity: z.coerce.number().min(0) })).min(1).max(100),
    vehicleNumber: optionalText(20),
    note: optionalText(500),
  }),
  jobWorkReceive: z.object({
    quantity: z.coerce.number().min(0),
    rejectedQuantity: z.coerce.number().min(0).optional(),
    consumption: z.array(z.object({ product: objectId, quantity: z.coerce.number().min(0) })).max(100).optional(),
    scrap: z.array(z.object({ product: objectId, quantity: z.coerce.number().min(0) })).max(100).optional(),
    workerChallan: optionalText(40),
    note: optionalText(500),
  }),
  jobWorkReturn: z.object({
    lines: z.array(z.object({ product: objectId, quantity: z.coerce.number().min(0) })).min(1).max(100),
    note: optionalText(500),
  }),
  jobWorkClose: z.object({ writeOff: z.boolean().optional(), note: optionalText(500) }),
  jobWorkCancel: z.object({ note: optionalText(500) }),
  jobWorkQuery: unitListQuery({
    status: z.enum(['open', 'at_worker', 'partially_received', 'received', 'completed', 'cancelled']).optional(),
    jobWorker: objectId.optional(),
    product: objectId.optional(),
    open: booleanish.optional(),
    search: optionalText(60),
  }),
  jobWorkerSummaryQuery: z.object({ unit: objectId.optional() }),
  challanParams: z.object({ id: objectId, number: z.string().trim().regex(/^DC-[A-Z0-9]{1,6}-\d{5,}$/, 'Not a challan number') }),

  transferCreate: z.object({
    fromUnit: objectId,
    toUnit: objectId,
    dispatch: z.boolean().optional(),
    fromWarehouse: objectId.optional(),
    toWarehouse: objectId.optional(),
    notes: optionalText(500),
    lines: lines(line({ toProduct: objectId.optional() })),
  }),
  transferAction: z.object({ note: optionalText(300), warehouse: objectId.optional() }),
  transferQuery: unitListQuery({
    status: z.enum(['pending', 'in_transit', 'received', 'cancelled']).optional(),
    pending: booleanish.optional(),
  }),

  salesCreate: z.object({
    unit: objectId,
    customer: objectId,
    warehouse: objectId.optional(),
    taxRate: z.coerce.number().min(0).max(100).optional(),
    notes: optionalText(500),
    lines: lines(line({ unitPrice: money.optional() })),
  }),
  salesInvoice: z.object({ dueInDays: z.coerce.number().int().min(0).max(365).optional() }),
  salesQuery: unitListQuery({
    status: z.enum(['confirmed', 'dispatched', 'invoiced', 'cancelled']).optional(),
    customer: objectId.optional(),
    outstanding: booleanish.optional(),
  }),
  invoiceQuery: unitListQuery({ status: z.enum(['unpaid', 'paid', 'void']).optional(), customer: objectId.optional() }),

  reportQuery: z.object({
    unit: objectId.optional(),
    // Stage 9: only the units of this brand (that the user may see).
    brand: objectId.optional(),
    type: z.enum(['raw_material', 'component', 'finished_good']).optional(),
    from: dateString.optional(),
    to: dateString.optional(),
  }),
  auditQuery: unitListQuery({ entity: optionalText(60), action: optionalText(60) }),
};
