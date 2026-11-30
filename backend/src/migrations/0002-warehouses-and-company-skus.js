// Stage 2 (decisions D1 + D2): warehouses inside each business unit, and a
// company-level SKU.
//
// What it does, for every company:
//   1. gives every business unit a default warehouse "MAIN"
//   2. puts every existing stock row and every past stock movement into that
//      warehouse - quantities, costs and history are not touched
//   3. drops the old "one stock row per (unit, item)" unique index, which would
//      otherwise block the same item sitting in two warehouses. The new unique
//      index is (warehouse, item). Dropping an index removes no data.
//   4. creates a company SKU for every catalog key already used by items
//
// Safe to re-run: every step only touches rows that are still missing the new
// field. The runner takes a full backup first when there is data to protect
// (`backupFirst`).

module.exports = {
  description: 'Default warehouse per unit, warehouse on stock rows and movements, company SKUs from catalog keys',
  backupFirst: true,

  async up({ db, log = () => {} }) {
    const units = db.collection('businessUnits');
    const warehouses = db.collection('warehouses');
    const inventory = db.collection('inventory');
    const movements = db.collection('stockMovements');
    const products = db.collection('products');
    const skus = db.collection('companySkus');
    const now = new Date();
    const summary = { warehousesCreated: 0, stockRowsMoved: 0, movementsTagged: 0, oldIndexDropped: false, companySkusCreated: 0 };

    // 1 + 2. Default warehouse per unit, then tag that unit's rows.
    for await (const unit of units.find({}, { projection: { _id: 1, tenant: 1 } })) {
      const res = await warehouses.findOneAndUpdate(
        { tenant: unit.tenant, unit: unit._id, isDefault: true },
        { $setOnInsert: { code: 'MAIN', name: 'Main warehouse', kind: 'store', active: true, createdAt: now, updatedAt: now } },
        { upsert: true, returnDocument: 'after', includeResultMetadata: true },
      );
      if (res.lastErrorObject?.upserted) summary.warehousesCreated += 1;
      const warehouseId = res.value._id;

      const inv = await inventory.updateMany({ unit: unit._id, warehouse: { $exists: false } }, { $set: { warehouse: warehouseId } });
      const mov = await movements.updateMany({ unit: unit._id, warehouse: { $exists: false } }, { $set: { warehouse: warehouseId } });
      summary.stockRowsMoved += inv.modifiedCount;
      summary.movementsTagged += mov.modifiedCount;
    }

    // Anything left without a warehouse points at a unit that no longer
    // exists. Don't guess - stop, so a person can look at it.
    const orphans = await inventory.countDocuments({ warehouse: { $exists: false } });
    if (orphans) throw new Error(`${orphans} stock row(s) belong to a missing business unit; fix them before re-running`);

    // 3. Old unique index. Look it up by its keys, not its name.
    const indexes = await inventory.indexes();
    const old = indexes.find((ix) => ix.unique && JSON.stringify(ix.key) === JSON.stringify({ unit: 1, product: 1 }));
    if (old) {
      await inventory.dropIndex(old.name);
      summary.oldIndexDropped = true;
      log(`[migrate] dropped old unique index ${old.name} on inventory`);
    }
    // Make sure the replacement exists even if the API hasn't started since
    // the code update (e.g. `npm run migrate` on its own).
    await inventory.createIndex({ warehouse: 1, product: 1 }, { unique: true });

    // 4. Company SKUs from the catalog keys items already carry.
    const keys = await products.aggregate([
      { $match: { catalogKey: { $type: 'string', $ne: '' } } },
      { $sort: { createdAt: 1 } },
      { $group: { _id: { tenant: '$tenant', key: '$catalogKey' }, name: { $first: '$name' }, uom: { $first: '$uom' }, category: { $first: '$category' } } },
    ]).toArray();
    for (const k of keys) {
      const res = await skus.updateOne(
        { tenant: k._id.tenant, code: k._id.key },
        { $setOnInsert: { name: k.name, uom: k.uom || 'pcs', category: k.category, active: true, createdAt: now, updatedAt: now } },
        { upsert: true },
      );
      if (res.upsertedCount) summary.companySkusCreated += 1;
    }

    return summary;
  },
};
