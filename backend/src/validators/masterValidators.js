// Input rules for master data: units, users, items, suppliers, customers.

const { z, objectId, money, booleanish, pagination, optionalText } = require('./common');
const { ROLES } = require('../config/permissions');
const { password } = require('./authValidators');

const unitBody = z.object({
  code: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{1,6}$/, 'Unit code must be 1-6 letters or digits'),
  name: z.string().trim().min(2).max(120),
  type: z.enum(['trading', 'manufacturing', 'mixed']).optional(),
  description: optionalText(500),
  address: optionalText(300),
  active: z.boolean().optional(),
  // Stage 9: null takes the unit out of its brand.
  brand: objectId.nullable().optional(),
});

const userCreate = z.object({
  name: z.string().trim().min(2).max(120),
  email: z.email(),
  password,
  role: z.enum(ROLES),
  units: z.array(objectId).optional(),
  brands: z.array(objectId).max(50).optional(),
});

const userUpdate = z.object({
  name: z.string().trim().min(2).max(120).optional(),
  role: z.enum(ROLES).optional(),
  units: z.array(objectId).optional(),
  brands: z.array(objectId).max(50).optional(),
  active: z.boolean().optional(),
  password: password.optional(),
});

const userQuery = z.object({ ...pagination, search: optionalText(100), role: z.enum(ROLES).optional() });

const productTypes = z.enum(['raw_material', 'component', 'finished_good']);

const productBase = {
  name: z.string().trim().min(2).max(160),
  description: optionalText(1000),
  category: optionalText(80),
  catalogKey: z.string().trim().min(2).max(80).optional(),
  uom: z.string().trim().min(1).max(20).optional(),
  costPrice: money.optional(),
  sellingPrice: money.optional(),
  reorderLevel: z.coerce.number().min(0).optional(),
  reorderQuantity: z.coerce.number().min(0).optional(),
  preferredSupplier: objectId.optional(),
  active: z.boolean().optional(),
};

const productCreate = z.object({
  unit: objectId,
  type: productTypes,
  codePrefix: z.string().trim().toUpperCase().regex(/^[A-Z]{1,3}$/, 'Prefix must be 1-3 letters').optional(),
  code: z.string().trim().toUpperCase().regex(/^[A-Z0-9-]{3,30}$/, 'Code may only contain letters, digits and dashes').optional(),
  ...productBase,
});

// Unknown keys like unit/code are kept so the service can reject them loudly
// instead of the validator silently dropping them.
const productUpdate = z.object(Object.fromEntries(Object.entries(productBase).map(([k, v]) => [k, v.optional()]))).loose();

const productQuery = z.object({
  ...pagination,
  unit: objectId.optional(),
  type: productTypes.optional(),
  search: optionalText(100),
  catalogKey: optionalText(80),
  active: booleanish.optional(),
});

const partnerBody = z.object({
  code: z.string().trim().toUpperCase().regex(/^[A-Z0-9-]{2,20}$/).optional(),
  name: z.string().trim().min(2).max(160),
  contactPerson: optionalText(120),
  email: z.email().optional().or(z.literal('')),
  phone: optionalText(30),
  address: optionalText(300),
  billingAddress: optionalText(300),
  taxId: optionalText(20),
  leadTimeDays: z.coerce.number().int().min(0).max(365).optional(),
  paymentTerms: optionalText(60),
  active: z.boolean().optional(),
  // WhatsApp (Stage 8): the number, and the contact's consent to messages.
  whatsappNumber: z.string().trim().max(30).nullable().optional(),
  whatsappOptIn: z.boolean().optional(),
  whatsappOptInSource: z.enum(['verbal', 'written', 'website', 'whatsapp', 'other']).optional(),
});

const partnerQuery = z.object({ ...pagination, search: optionalText(100), active: booleanish.optional() });

// Suppliers can also be job workers (Stage 9); customers can't.
const supplierBody = partnerBody.extend({ jobWorker: z.boolean().optional() });
const supplierQuery = partnerQuery.extend({ jobWorker: booleanish.optional() });

const warehouseKinds = z.enum(['store', 'godown', 'shop', 'production', 'third_party', 'other']);

const warehouseCreate = z.object({
  unit: objectId,
  code: z.string().trim().toUpperCase().regex(/^[A-Z0-9-]{1,12}$/, 'Warehouse code must be 1-12 letters, digits or dashes'),
  name: z.string().trim().min(2).max(120),
  kind: warehouseKinds.optional(),
  address: optionalText(300),
  isDefault: z.boolean().optional(),
});

// code/unit are kept (loose) so the service can refuse them with a clear message.
const warehouseUpdate = z.object({
  name: z.string().trim().min(2).max(120).optional(),
  kind: warehouseKinds.optional(),
  address: optionalText(300),
  active: z.boolean().optional(),
  isDefault: z.literal(true).optional(),
}).loose();

const warehouseQuery = z.object({ unit: objectId.optional(), includeInactive: booleanish.optional(), includeJobWorkers: booleanish.optional() });

const skuFields = {
  name: z.string().trim().min(2).max(160),
  uom: z.string().trim().min(1).max(20).optional(),
  category: optionalText(80),
  barcode: z.string().trim().min(3).max(60).optional(),
  description: optionalText(1000),
  active: z.boolean().optional(),
  brand: objectId.nullable().optional(),
};
const skuCreate = z.object({ code: z.string().trim().min(2).max(60), ...skuFields });
const skuUpdate = z.object(Object.fromEntries(Object.entries(skuFields).map(([k, v]) => [k, v.optional()]))).loose();
const skuQuery = z.object({ ...pagination, search: optionalText(100), includeInactive: booleanish.optional(), brand: z.union([objectId, z.literal('none')]).optional() });

// Stage 9: brands.
const GSTIN = /^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
const brandFields = {
  name: z.string().trim().min(2).max(120),
  legalName: optionalText(160),
  gstin: z.string().trim().toUpperCase().regex(GSTIN, 'GSTIN looks wrong').optional().or(z.literal('')),
  description: optionalText(500),
  active: z.boolean().optional(),
};
const brandCreate = z.object({ code: z.string().trim().toUpperCase().regex(/^[A-Z0-9-]{2,12}$/, 'Brand code must be 2-12 letters, digits or dashes'), ...brandFields });
// code is kept (loose) so the service can refuse it with a clear message.
const brandUpdate = z.object(Object.fromEntries(Object.entries(brandFields).map(([k, v]) => [k, v.optional()]))).loose();
const brandQuery = z.object({ includeInactive: booleanish.optional() });

module.exports = {
  warehouseCreate, warehouseUpdate, warehouseQuery, skuCreate, skuUpdate, skuQuery, brandCreate, brandUpdate, brandQuery,
  supplierBody, supplierUpdate: supplierBody.partial(), supplierQuery,
  unitBody, unitUpdate: unitBody.partial(), userCreate, userUpdate, userQuery,
  productCreate, productUpdate, productQuery, partnerBody, partnerUpdate: partnerBody.partial(), partnerQuery,
};
