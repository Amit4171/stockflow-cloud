// The Tally outbox: stock movements waiting to become Tally vouchers.
//
// This is what keeps Tally from being deducted twice:
//   - each stock movement can be in only one posting (unique multikey index
//     on `movements`), so scanning the ledger again finds nothing new;
//   - each posting has a fixed REMOTEID, and Tally treats a resend with the
//     same REMOTEID as an alteration, never a second voucher;
//   - reservations and holds are never posted - no goods moved.
//
// Lines of one document (a receipt, a dispatch) that land together are
// grouped into one voucher, the way an accountant would enter it.
//
// Status flow:
//   pending -> sending (leased to the bridge) -> posted
//                     \-> failed (retried later) -> dead (after 8 tries)
//   blocked: an item or godown isn't mapped yet; becomes pending once it is
//   skipped: a person decided it should not go to Tally (with a reason)

const { Schema, model } = require('mongoose');
const tenantScope = require('./plugins/tenantScope');

const POSTING_STATUSES = ['pending', 'blocked', 'sending', 'posted', 'failed', 'dead', 'skipped'];

const tallyPostingSchema = new Schema(
  {
    connection: { type: Schema.Types.ObjectId, ref: 'IntegrationConnection', required: true },
    key: { type: String, required: true }, // family:reference:first movement
    family: { type: String, required: true }, // purchase, sale, channel_return, journal, ...
    unit: { type: Schema.Types.ObjectId, ref: 'BusinessUnit' },
    movements: [{ type: Schema.Types.ObjectId, ref: 'StockMovement' }],
    reference: { kind: String, id: Schema.Types.ObjectId, number: String },
    occurredAt: Date,
    remoteId: { type: String, required: true },
    voucherType: String,
    status: { type: String, enum: POSTING_STATUSES, default: 'pending' },
    code: String, // why it is blocked / failed: UNMAPPED_ITEM, TALLY_ERROR, ...
    lastError: { type: String, maxlength: 500 },
    attempts: { type: Number, default: 0 },
    nextAttemptAt: Date,
    leasedUntil: Date,
    tallyVoucherId: String,
    postedAt: Date,
    skippedReason: { type: String, maxlength: 200 },
    decidedBy: { type: Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true, collection: 'tallyPostings' },
);

tallyPostingSchema.index({ connection: 1, key: 1 }, { unique: true });
tallyPostingSchema.index({ movements: 1 }, { unique: true });
tallyPostingSchema.index({ connection: 1, status: 1, nextAttemptAt: 1 });
tallyPostingSchema.index({ connection: 1, createdAt: -1 });

tallyPostingSchema.plugin(tenantScope);

module.exports = model('TallyPosting', tallyPostingSchema);
module.exports.POSTING_STATUSES = POSTING_STATUSES;
