// Loads every model in one place so a single require gives access to all of
// them, and the tenant plugin is registered before anything queries.

const mongoose = require('mongoose');

const models = {
  Tenant: require('./Tenant'),
  BillingPayment: require('./BillingPayment'),
  WebhookEvent: require('./WebhookEvent'),
  EmailLog: require('./EmailLog'),
  User: require('./User'),
  BusinessUnit: require('./BusinessUnit'),
  Counter: require('./Counter'),
  Product: require('./Product'),
  Inventory: require('./Inventory'),
  StockMovement: require('./StockMovement'),
  Supplier: require('./Supplier'),
  Customer: require('./Customer'),
  PurchaseOrder: require('./PurchaseOrder'),
  MaterialReceipt: require('./MaterialReceipt'),
  BillOfMaterials: require('./BillOfMaterials'),
  ProductionOrder: require('./ProductionOrder'),
  StockTransfer: require('./StockTransfer'),
  SalesOrder: require('./SalesOrder'),
  Invoice: require('./Invoice'),
  AuditLog: require('./AuditLog'),
  PlatformAuditLog: require('./PlatformAuditLog'),
  PriceBook: require('./PriceBook'),
  Quote: require('./Quote'),
  EntitlementChange: require('./EntitlementChange'),
  Warehouse: require('./Warehouse'),
  CompanySku: require('./CompanySku'),
  Migration: require('./Migration'),
  ChannelOrder: require('./ChannelOrder'),
  IdempotencyRecord: require('./IdempotencyRecord'),
  Job: require('./Job'),
  ReconciliationRun: require('./ReconciliationRun'),
  StockImport: require('./StockImport'),
  StockImportRow: require('./StockImportRow'),
  ChannelAllocation: require('./ChannelAllocation'),
  IntegrationConnection: require('./IntegrationConnection'),
  IntegrationLog: require('./IntegrationLog'),
  ExternalItem: require('./ExternalItem'),
  ExternalItemLink: require('./ExternalItemLink'),
  TallyPosting: require('./TallyPosting'),
  WebhookInbox: require('./WebhookInbox'),
  SimulatedChannel: require('./SimulatedChannel'),
  WhatsAppTemplate: require('./WhatsAppTemplate'),
  WhatsAppMessage: require('./WhatsAppMessage'),
  Brand: require('./Brand'),
  JobWorkOrder: require('./JobWorkOrder'),
};

// Build collections and indexes up front. Unique indexes are a correctness
// feature here (item codes, invoice-per-order), so we don't leave them to
// Mongoose's lazy background build.
async function initModels() {
  for (const m of Object.values(models)) {
    await m.init();
    await m.createCollection().catch(() => {});
  }

  // Last line of defence: even if some future code path bypasses the inventory
  // service, MongoDB itself refuses negative stock.
  await mongoose.connection.db.command({
    collMod: 'inventory',
    validator: {
      $and: [
        { quantity: { $gte: 0 } },
        { reserved: { $gte: 0 } },
        { $or: [{ blocked: { $exists: false } }, { blocked: { $gte: 0 } }] },
        // Reserved and blocked stock must both physically exist.
        { $expr: { $lte: [{ $add: ['$reserved', { $ifNull: ['$blocked', 0] }] }, '$quantity'] } },
      ],
    },
    validationLevel: 'strict',
    validationAction: 'error',
  });
}

module.exports = { ...models, initModels };
