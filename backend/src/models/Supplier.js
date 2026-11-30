// A supplier the company buys from. Shared across the company's units.

const { Schema, model } = require('mongoose');
const tenantScope = require('./plugins/tenantScope');

const supplierSchema = new Schema(
  {
    code: { type: String, required: true, uppercase: true, trim: true },
    name: { type: String, required: true, trim: true, maxlength: 160 },
    contactPerson: { type: String, trim: true, maxlength: 120 },
    email: { type: String, trim: true, lowercase: true },
    phone: { type: String, trim: true, maxlength: 30 },
    // WhatsApp number (digits with country code) and the contact's consent
    // to hear from the company there - see integrations/whatsapp/contacts.js.
    whatsapp: {
      number: { type: String, maxlength: 15 },
      optIn: { type: Boolean, default: false },
      optInAt: Date,
      optInBy: { type: Schema.Types.ObjectId, ref: 'User' },
      optInSource: { type: String, enum: ['verbal', 'written', 'website', 'whatsapp', 'other'] },
      optedOutAt: Date,
    },
    address: { type: String, trim: true, maxlength: 300 },
    taxId: { type: String, trim: true, uppercase: true, maxlength: 20 },
    leadTimeDays: { type: Number, min: 0, default: 7 },
    paymentTerms: { type: String, trim: true, maxlength: 60 },
    // Stage 9: does processing work on our material (job work).
    jobWorker: { type: Boolean, default: false },
    active: { type: Boolean, default: true },
  },
  { timestamps: true },
);

supplierSchema.index({ name: 1 });

// Codes are unique within a company; two companies can both have a "U1" or "SUP-0001".
supplierSchema.index({ tenant: 1, code: 1 }, { unique: true });
supplierSchema.plugin(tenantScope);

module.exports = model('Supplier', supplierSchema);
