// The message templates approved for a WhatsApp connection, as last read
// from Meta (or the simulator). A business may only start a conversation
// with a template Meta has approved, so automations pick from this list.

const { Schema, model } = require('mongoose');
const tenantScope = require('./plugins/tenantScope');

const whatsAppTemplateSchema = new Schema(
  {
    connection: { type: Schema.Types.ObjectId, ref: 'IntegrationConnection', required: true },
    name: { type: String, required: true, maxlength: 512 },
    language: { type: String, required: true, maxlength: 15 }, // en, en_US, hi...
    category: { type: String, maxlength: 30 }, // UTILITY, MARKETING, AUTHENTICATION
    // APPROVED, PENDING, REJECTED, PAUSED, DISABLED - only APPROVED can be sent.
    status: { type: String, maxlength: 30 },
    body: { type: String, maxlength: 1100 }, // the body text with {{1}} {{2}}...
    variableCount: { type: Number, default: 0 },
    lastSyncedAt: Date,
    active: { type: Boolean, default: true }, // false = no longer on Meta's list
  },
  { timestamps: true, collection: 'whatsappTemplates' },
);

whatsAppTemplateSchema.index({ connection: 1, name: 1, language: 1 }, { unique: true });
whatsAppTemplateSchema.plugin(tenantScope);

module.exports = model('WhatsAppTemplate', whatsAppTemplateSchema);
