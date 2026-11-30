// Every change to what a company may use or pays (Stage 10): plan bought or
// renewed, change scheduled or cancelled, trial extended, suspended or
// reactivated, contract set or ended, quote activated.
//
// `before` and `after` are snapshots of the entitlement (plan, modules,
// limits, state, contract), so "what did they have on 3 March, and who
// changed it" has an answer. Rows are never edited or deleted. The company's
// admins see their own history; the owner sees everyone's.

const { Schema, model } = require('mongoose');
const tenantScope = require('./plugins/tenantScope');

const entitlementChangeSchema = new Schema(
  {
    side: { type: String, enum: ['customer', 'owner', 'system'], required: true },
    actor: { type: Schema.Types.ObjectId, ref: 'User' },
    actorEmail: String,
    action: { type: String, required: true },
    summary: { type: String, required: true, maxlength: 500 },
    before: Schema.Types.Mixed,
    after: Schema.Types.Mixed,
    reference: {
      kind: { type: String, enum: ['BillingPayment', 'Quote', 'Contract'] },
      id: Schema.Types.ObjectId,
      number: String,
    },
  },
  { timestamps: { createdAt: true, updatedAt: false }, versionKey: false, collection: 'entitlementChanges' },
);

entitlementChangeSchema.index({ tenant: 1, createdAt: -1 });
entitlementChangeSchema.plugin(tenantScope);

module.exports = model('EntitlementChange', entitlementChangeSchema);
