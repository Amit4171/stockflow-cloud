# 7. Inventory ledger and stock engine

Detailed documents:

- [../architecture/overview.md](../architecture/overview.md) (The inventory
  engine; Central stock engine; Stock files);
- [../user-guides/business-workflows.md](../user-guides/business-workflows.md)
  §8-9;
- [../api/README.md](../api/README.md) (Inventory; Stock engine).

## The numbers kept per warehouse and item

| Field | Meaning |
|---|---|
| `quantity` | on hand |
| `reserved` | promised to production, confirmed sales orders or channel orders |
| `blocked` | on hold (damaged, inspection) |
| `safetyStock` | kept back from sales channels and sales orders |
| `avgCost` | weighted average cost, updated in the same write as the quantity |

From these:

- **Free** = quantity - reserved - blocked. Used for production,
  transfers, adjustments and moves.
- **Sellable** = free - safety stock. Used for sales orders and channel
  orders.

Stock at a job worker counts in quantity and value, but never in available,
low-stock or channel figures.

## One writer, atomic updates

`inventory/inventoryService.js` is the only code that writes `inventory` or
`stockMovements`. The functions are:

- `receiveStock` and `issueStock`;
- `reserveStock`, `releaseReservation` and `consumeReserved`;
- `blockStock` and `setSafetyStock`;
- `moveBetweenWarehouses`.

Each one is a single `findOneAndUpdate`, and the check is part of the filter
(for example, "free >= qty"). When two requests race for the last pieces,
MongoDB serialises them. The loser gets no match and receives
`INSUFFICIENT_STOCK`; there is no read-then-write gap.

Behind that there is a collection validator: no negative quantity or
reservation, and no reservation above the quantity.

The test `inventory.test.js` fires 10 withdrawals of 3 at once against a
balance of 10. Exactly 3 succeed, and the ledger still adds up to the final
balance of 1. `stock-engine.test.js` races 20 channel orders for 10 units.

## The ledger

Every change writes a `stockMovements` row with:

- the type: `OPENING`, `ADJUSTMENT_IN/OUT`, `PURCHASE_RECEIPT`,
  `PRODUCTION_CONSUMPTION/OUTPUT`, `TRANSFER_OUT/IN/RETURN`,
  `SALES_DISPATCH`, `WAREHOUSE_OUT/IN`, `STOCK_BLOCK/UNBLOCK`,
  `CHANNEL_DISPATCH/RETURN`, `RECONCILIATION`, `STOCK_IMPORT`, or
  `JOB_WORK_ISSUE/RETURN/CONSUMPTION/SCRAP/OUTPUT`;
- the quantity, `unitCost`, `value` and `balanceAfter`;
- the document it came from, and the user.

The balance can always be rebuilt from the ledger. The **stock check** does
exactly that:

- **Nightly:** at 02:00 India time for each company.
- **On demand:** Stock control > Stock check.

It compares the balance with the ledger and with open orders. An admin can
apply the fix, which is itself recorded as a `RECONCILIATION` movement.

## Business flows and their movements

| Flow | Movements |
|---|---|
| Goods receipt (GRN) against a PO | `PURCHASE_RECEIPT` in; PO received quantities updated in the same transaction |
| Production | start reserves materials; complete consumes them and receives output at material cost; cancel releases |
| Transfer U2 to U1 | dispatch issues from source (in transit); receive puts into destination at the carried cost |
| Sale | confirm may reserve (stock policy "reserve on confirm"); dispatch issues; invoice is a separate document |
| Channel order (Shopify, Amazon, Flipkart) | ingest reserves (or saves as `short`); dispatch consumes; cancel releases; return restocks or not per policy |
| Job work | send material moves stock to the job worker warehouse; receipt consumes it and receives output at material + charges |
| Stock import | `STOCK_IMPORT` correction worked out against the ledger at the "counted on" time |
| Adjustment / hold / move | `ADJUSTMENT_IN/OUT`; hold and release write `STOCK_BLOCK/UNBLOCK` with quantity 0 and change `blocked` only; moves (`WAREHOUSE_OUT/IN`) stay inside one unit at the same cost |

## Repeated requests

- **Writes:** `Idempotency-Key` on any write returns the first answer for the
  same key.
- **Channel orders:** a unique `(tenant, channel, externalOrderId)` index,
  plus remembered event ids, makes five identical webhooks become one order.
- **Tally:** each ledger line can be posted only once (unique index on
  `tallyPostings.movements`). Only real movements are posted, never
  reservations or holds.

## Stock import (CSV / Excel)

The flow is upload, then map columns, then preview (nothing written), then
confirm.

- Up to 300 lines apply inline; larger files go to the job queue
  (`import.apply`).
- Each line runs in its own transaction.
- A count is "as of" its date, so later movements survive. A newer applied
  count blocks an older one (`NEWER_COUNT`).
- There is a problem report download, a history filter, and cancel before
  confirm.
- Template headers: `SKU, Quantity, Warehouse, Unit cost`.

## Events

The in-process bus (`events/`) publishes `stock.changed` from the inventory
model hook, and `import.completed`. The integration scheduler listens, so
connected channels get a quick stock push. Their timed sync is the safety
net, so a lost event only means a slower update.
