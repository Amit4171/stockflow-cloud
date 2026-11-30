// Stage 9: brands and job work.
//
// Additive only - no existing value is changed or removed:
//   1. suppliers get jobWorker: false where the field is missing, so a search
//      for "suppliers that are not job workers" finds the old ones too
//      (MongoDB does not match a missing field against false)
//   2. the new indexes are built: brand codes (unique per company), job work
//      order numbers (unique per company), the job worker's warehouse (one per
//      unit and job worker), and lookups by brand and challan number
//
// Units, SKUs and users simply have no brand until someone sets one, and stock
// rows without the atJobWorker flag are treated as "at our own warehouse", so
// they need no change. New collections (brands, jobWorkOrders) are created on
// first write. Re-running finds nothing to do.

const { Brand, JobWorkOrder, Warehouse, BusinessUnit } = require('../models');

module.exports = {
  description: 'Job worker flag on suppliers; indexes for brands and job work',
  backupFirst: true,

  async up({ db, log = () => {} }) {
    const suppliers = await db.collection('suppliers').updateMany({ jobWorker: { $exists: false } }, { $set: { jobWorker: false } });

    // Built from the model definitions so the index specs live in one place.
    // createIndexes() only adds what is missing; it never drops an index.
    const models = [Brand, JobWorkOrder, Warehouse, BusinessUnit];
    for (const model of models) await model.createIndexes();

    log(`  suppliers flagged: ${suppliers.modifiedCount}; indexes checked on ${models.map((m) => m.collection.name).join(', ')}`);
    return { suppliersUpdated: suppliers.modifiedCount, indexedCollections: models.map((m) => m.collection.name) };
  },
};
