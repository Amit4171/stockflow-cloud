// Atomic counters behind every running number (item codes, PO numbers,
// invoice numbers). Used only through services/numberingService.js.

const { Schema, model } = require('mongoose');

// Atomic sequences for item codes and document numbers. _id is the sequence key,
// e.g. "ITEM:<unitId>:F" or "PO:U2".
const counterSchema = new Schema(
  {
    _id: { type: String, required: true },
    seq: { type: Number, default: 0 },
  },
  { versionKey: false },
);

module.exports = model('Counter', counterSchema);
