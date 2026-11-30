// Which database migrations have already run. One row per migration file in
// backend/src/migrations/, written when it finishes, so each runs once.

const { Schema, model } = require('mongoose');

const migrationSchema = new Schema(
  {
    name: { type: String, required: true, unique: true },
    // running = claimed by a server right now; done = finished. The unique name
    // means two servers starting together can't run the same migration twice.
    status: { type: String, enum: ['running', 'done'], default: 'running' },
    ranAt: { type: Date, default: Date.now },
    durationMs: Number,
    result: Schema.Types.Mixed,
  },
  { versionKey: false, collection: 'migrations' },
);

module.exports = model('Migration', migrationSchema);
