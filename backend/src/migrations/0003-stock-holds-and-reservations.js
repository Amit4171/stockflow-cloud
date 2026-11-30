// Stage 3: holds, safety stock and sales reservations.
//
// Additive only:
//   - inventory rows get blocked: 0 and safetyStock: 0 where missing
//   - sales order lines get reservedQuantity: 0 where missing
//   - existing companies keep "reserve on dispatch" (the old behaviour) by
//     leaving their stock policy unset; nothing is reserved here. When a
//     company switches to "reserve on confirmation" in Settings, its open
//     orders are reserved then (salesService.applyReservationPolicy), and
//     orders that can't be covered are flagged, not failed.
// Re-running finds nothing to do.

module.exports = {
  description: 'Stock holds, safety stock and sales reservation fields',
  backupFirst: true,
  async up({ db, log = () => {} }) {
    const inv = await db.collection('inventory').updateMany(
      { $or: [{ blocked: { $exists: false } }, { safetyStock: { $exists: false } }] },
      [{ $set: { blocked: { $ifNull: ['$blocked', 0] }, safetyStock: { $ifNull: ['$safetyStock', 0] } } }],
    );
    const so = await db.collection('salesOrders').updateMany(
      { 'lines.reservedQuantity': { $exists: false } },
      [{
        $set: {
          lines: { $map: { input: '$lines', as: 'l', in: { $mergeObjects: ['$$l', { reservedQuantity: { $ifNull: ['$$l.reservedQuantity', 0] } }] } } },
        },
      }],
    );
    log(`  inventory rows updated: ${inv.modifiedCount}, sales orders updated: ${so.modifiedCount}`);
    return { inventoryRowsUpdated: inv.modifiedCount, salesOrdersUpdated: so.modifiedCount };
  },
};
