// Aggregation stages shared by every screen that shows "stock of an item in a
// unit". Since Stage 2 the Inventory collection has one row per warehouse;
// these stages add those rows back up to one row per (unit, item) so the
// stock list, low-stock alerts, valuation and dashboard keep their meaning.
//
// Average cost for the unit is the quantity-weighted cost of its warehouses.
// When a unit has a single warehouse (every company before Stage 2) the row is
// passed through as it was - same _id, same avgCost - so numbers on existing
// screens and reports don't move by a rounding paisa.

function sumWarehouses() {
  return [
    {
      $group: {
        _id: { unit: '$unit', product: '$product' },
        rowId: { $min: '$_id' },
        quantity: { $sum: '$quantity' },
        reserved: { $sum: '$reserved' },
        blocked: { $sum: { $ifNull: ['$blocked', 0] } },
        safetyStock: { $sum: { $ifNull: ['$safetyStock', 0] } },
        // Stage 9: part of quantity that is out at job workers.
        jobWorkQuantity: { $sum: { $cond: [{ $eq: ['$atJobWorker', true] }, '$quantity', 0] } },
        value: { $sum: { $multiply: ['$quantity', '$avgCost'] } },
        lastMovementAt: { $max: '$lastMovementAt' },
        warehouses: {
          $push: {
            warehouse: '$warehouse', quantity: '$quantity', reserved: '$reserved', avgCost: '$avgCost',
            blocked: { $ifNull: ['$blocked', 0] }, safetyStock: { $ifNull: ['$safetyStock', 0] },
          },
        },
      },
    },
    {
      $project: {
        _id: '$rowId',
        unit: '$_id.unit',
        product: '$_id.product',
        quantity: { $round: ['$quantity', 3] },
        reserved: { $round: ['$reserved', 3] },
        blocked: { $round: ['$blocked', 3] },
        safetyStock: { $round: ['$safetyStock', 3] },
        jobWorkQuantity: { $round: ['$jobWorkQuantity', 3] },
        lastMovementAt: 1,
        warehouses: 1,
        avgCost: {
          $cond: [
            { $eq: [{ $size: '$warehouses' }, 1] },
            { $arrayElemAt: ['$warehouses.avgCost', 0] },
            {
              $cond: [
                { $gt: ['$quantity', 0] },
                { $round: [{ $divide: ['$value', '$quantity'] }, 4] },
                // Nothing on hand anywhere: keep the last known cost so the item
                // doesn't suddenly look free.
                { $max: '$warehouses.avgCost' },
              ],
            },
          ],
        },
      },
    },
  ];
}

// Adds warehouse code/name to the `warehouses` breakdown built above.
function labelWarehouses() {
  return [
    { $lookup: { from: 'warehouses', localField: 'warehouses.warehouse', foreignField: '_id', as: '_wh' } },
    {
      $addFields: {
        warehouses: {
          $map: {
            input: '$warehouses',
            as: 'w',
            in: {
              $mergeObjects: [
                '$$w',
                {
                  $let: {
                    vars: { info: { $first: { $filter: { input: '$_wh', as: 'x', cond: { $eq: ['$$x._id', '$$w.warehouse'] } } } } },
                    in: { code: '$$info.code', name: '$$info.name' },
                  },
                },
              ],
            },
          },
        },
      },
    },
    { $project: { _wh: 0 } },
  ];
}

// Stock at job workers inside a row: the summed figure from sumWarehouses(),
// or the whole row when it is a job worker's own row (per-warehouse lists).
const JOB_WORK_QTY = { $ifNull: ['$jobWorkQuantity', { $cond: [{ $eq: ['$atJobWorker', true] }, '$quantity', 0] }] };

// Free to use = on hand - reserved - blocked - out at job workers.
const AVAILABLE = { $round: [{ $subtract: [{ $subtract: [{ $subtract: ['$quantity', '$reserved'] }, { $ifNull: ['$blocked', 0] }] }, JOB_WORK_QTY] }, 3] };

module.exports = { sumWarehouses, labelWarehouses, JOB_WORK_QTY, AVAILABLE };
