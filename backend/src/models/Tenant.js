// A customer company (tenant) and its subscription. Every other business
// record belongs to exactly one tenant.

const { Schema, model } = require('mongoose');

// A customer company. Everything else (units, items, documents, users) hangs
// off a tenant through the tenantScope plugin. Tenants themselves are not
// tenant-scoped - only sign-up, auth and the platform screens touch them.

const selectionSchema = new Schema(
  {
    plan: { type: String, required: true },
    modules: [{ type: String }], // only meaningful for the Enterprise (pick-your-own) plan
    addOns: [{ type: String }], // Stage 10: modules bought on top of a standard plan
    extraUnits: { type: Number, default: 0, min: 0 },
    cycle: { type: String, enum: ['monthly', 'yearly'], default: 'monthly' },
  },
  { _id: false },
);

// Stage 10: a limit the owner set for this company. A number replaces the
// plan's limit, -1 means unlimited, missing/null means "as the plan says".
const limitField = { type: Number, min: -1, default: null };

// Stage 10: terms agreed with this company, set by the owner directly or by
// activating an accepted quote. While it runs (no end date, or before it),
// its modules are added to the plan's, its limits replace the plan's and
// renewals are charged `periodPrice` instead of the price book. After the end
// date everything falls back to the plan; nothing is deleted.
const contractSchema = new Schema(
  {
    number: { type: String, trim: true, maxlength: 40 }, // quote number, or the owner's own reference
    quote: { type: Schema.Types.ObjectId, ref: 'Quote' },
    periodPrice: { type: Number, min: 0, default: null }, // rupees before GST for one billing period
    cycle: { type: String, enum: ['monthly', 'yearly'] },
    modules: [{ type: String }],
    limits: {
      units: limitField,
      users: limitField,
      warehouses: limitField,
      connectors: limitField,
      invoicesPerMonth: limitField,
      whatsappMessagesPerMonth: limitField,
    },
    startsAt: Date,
    endsAt: Date,
    notes: { type: String, trim: true, maxlength: 1000 },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    updatedByEmail: String,
    updatedAt: Date,
  },
  { _id: false },
);

const tenantSchema = new Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 160 },
    // Two-letter GST state code (KA, MH, TN...). Decides CGST+SGST vs IGST on our bills.
    state: { type: String, required: true, uppercase: true, trim: true, match: /^[A-Z]{2}$/ },
    gstin: { type: String, uppercase: true, trim: true, match: [/^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/, 'GSTIN looks wrong'] },
    contactEmail: { type: String, lowercase: true, trim: true },
    // For the owner's "need a call" list. Optional - self sign-up doesn't ask.
    contactPhone: { type: String, trim: true, maxlength: 20 },
    active: { type: Boolean, default: true },
    // Our own account (the StockFlow team). Not a customer: it is left out of
    // the company list and revenue figures, and its users only see Platform.
    internal: { type: Boolean, default: false },

    subscription: {
      // Stored state. The *effective* state (trial expired, overdue, read-only)
      // is worked out from these dates on every request - see entitlementService.
      status: { type: String, enum: ['trialing', 'active', 'free'], default: 'trialing' },
      plan: { type: String, default: 'growth' },
      modules: [{ type: String }],
      addOns: [{ type: String }],
      extraUnits: { type: Number, default: 0 },
      cycle: { type: String, enum: ['monthly', 'yearly'], default: 'monthly' },
      trialEndsAt: Date,
      currentPeriodStart: Date,
      currentPeriodEnd: Date,
      // Price of the current period before GST and credits, in paise. Used to
      // credit the unused part when someone upgrades mid-period.
      periodValue: { type: Number, default: 0 },
      // A cheaper selection picked mid-period applies from the next renewal.
      nextSelection: selectionSchema,
      // Stage 10: the price book version this period was bought under. Its
      // modules and limits apply until the next renewal, even if the owner
      // publishes new prices in between. Missing = the version in force.
      priceVersion: Number,
      // The accepted quote this period was bought with, if any.
      quote: { type: Schema.Types.ObjectId, ref: 'Quote' },
    },
    contract: contractSchema,
    // Company-wide stock rules (Stage 3). Read through
    // inventory/stockPolicy.js, which fills in defaults.
    settings: {
      stockPolicy: {
        // When a sales order takes stock off "available": at confirmation
        // (reserved straight away - D4) or only when dispatched (the old
        // behaviour). Unset = on_dispatch, so existing companies keep working
        // the way they did until they switch.
        salesReservation: { type: String, enum: ['on_confirm', 'on_dispatch'] },
        // Units of every SKU kept back from all sales channels, on top of
        // per-warehouse safety stock.
        channelBuffer: { type: Number, min: 0 },
        // Returned channel goods: back into sellable stock, or on hold for checking.
        returnHandling: { type: String, enum: ['restock', 'block'] },
      },
    },
  },
  { timestamps: true },
);

tenantSchema.index({ 'subscription.status': 1 });

module.exports = model('Tenant', tenantSchema, 'tenants');
