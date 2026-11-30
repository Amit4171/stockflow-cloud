# Business workflows

How stock actually moves through StockFlow, written from the point of view of
the people using it. The seed data plays all of this out over six months, so you
can see real examples of every flow after `npm run dev`.

## The two units

The system was built around a business that has grown into two parts:

- **U1 · Existing Business Unit**: showroom and distribution. Buys some traded
  goods (angle valves, towel rails) and sells finished products to retailers,
  builders and hotels.
- **U2 · Manufacturing & Assembly Unit**: buys raw materials (brass rod,
  cartridges, handles, hoses...) and assembles faucets, shower sets and kitchen
  mixers. Most of its output is transferred to U1 for sale.

Each unit has its own stock, its own item codes and its own document numbers.
"Premium Faucet" is `U2-F001` where it's made and `U1-F001` where it's sold. Both
records carry the catalogue key `PREMIUM-FAUCET`, which is how a transfer knows
where the goods should land.

## 1. Buying raw materials (U2)

```
PO created (open)
   │
   ├─ GRN for part of it  ──> partially_received ──> GRN for the rest ──> received
   │                                │
   │                                └─ "close" if the supplier can't deliver the rest
   └─ "cancel" (only before anything has arrived)
```

1. The U2 manager raises a **purchase order** with a supplier: items, quantities
   and agreed prices. Nothing happens to stock yet.
2. When the truck arrives, an operator records a **goods receipt (GRN)** against
   the PO. They can receive part of it.
3. The GRN adds stock (`PURCHASE_RECEIPT`) at the PO price and recalculates the
   item's moving average cost:

   ```
   new avg = (old qty × old avg + received qty × price) / (old qty + received qty)
   ```

4. The PO moves to `partially_received` or `received`. Open and partially
   received POs show up as **pending orders** on the dashboard and the purchasing
   page.

Guard rails: a GRN can't receive more than is outstanding on a line, and if one
line of a GRN is invalid, none of it is saved.

**Reorder alerts.** Every item has a reorder level. When *available* stock (on
hand minus anything reserved for production) drops to or below it, the item
shows as low stock on the dashboard and inventory page (and in
`GET /inventory/low-stock`). Items also carry a reorder quantity and a preferred
supplier. For now these are a reference for whoever raises the PO. Turning a
low-stock alert into a draft PO in one click is on the list.

## 2. Manufacturing (U2)

```
BOM (v1, v2...)      Production order
                     planned ──start──> in_progress ──complete──> completed
                        │                   │
                        └──── cancel ───────┘  (reservations released)
```

1. **Bill of materials.** For each finished good, the manager defines what goes
   into one unit (or a batch of `outputQuantity`). Editing a BOM means creating a
   new version; the old one is kept for history but deactivated.
2. **Production order.** Pick the item (or a specific BOM) and a quantity. The
   order copies the BOM scaled to that quantity, so later BOM edits don't affect
   it.
3. **Start** reserves the materials. Reserved stock is still physically there
   (on hand doesn't change) but it's no longer *available*, so it can't be sold,
   transferred or used by another order. If any single material is short, the
   start fails and nothing is reserved.
4. **Complete.** The operator enters what was actually produced and, if it
   differed from the BOM, what was actually used (scrap, a bad batch). In one
   transaction:
   - materials are consumed (`PRODUCTION_CONSUMPTION`)
   - finished goods are booked (`PRODUCTION_OUTPUT`) at
     **total material cost ÷ quantity produced**
   - any reservation left over is released

   If production came out short (say 8 of 10), standard consumption is scaled to
   8/10 and the rest of the reservation is released. Producing more than planned
   isn't allowed; raise another order instead.

Guard rails: consumption can't name an item that isn't in the BOM, and can't
exceed what's in stock. If anything fails, the whole completion rolls back, with
no half-consumed materials and no phantom finished goods.

## 3. Transferring finished goods (U2 → U1)

```
pending ──dispatch (U2)──> in_transit ──receive (U1)──> received
   │                          │
   └──── cancel (U2) ─────────┘   (in-transit goods go back to U2)
```

1. U2 creates a transfer to U1 and lists items and quantities. The system
   resolves each line to the matching U1 item via the catalogue key and stores
   that mapping on the transfer. If U1 doesn't stock that item yet, the transfer
   is refused, and someone has to create it in U1 first. We never guess by name.
2. **Dispatch** (U2) takes stock out of U2 (`TRANSFER_OUT`) at U2's average
   cost. The goods are now *in transit*: they're in neither unit's stock, but
   the transfer shows up as pending on both sides.
3. **Receive** (U1 only) adds the goods to U1 (`TRANSFER_IN`) at the same cost
   they left with, so value is conserved across the move. U2 can't mark its own
   transfer as received.
4. **Cancel.** Before dispatch it's simply cancelled. After dispatch, the goods
   are returned to U2 (`TRANSFER_RETURN`).

Every step is appended to the transfer's history (who, when, optional note) and
to the global audit log.

Guard rails: if any line is short at dispatch, nothing is dispatched. A
transfer can only be received once, even if two people click at the same time.
A user who only has U1 access can't create a transfer *from* U2.

## 4. Selling (U1, sometimes U2)

```
confirmed ──dispatch──> dispatched ──invoice──> invoiced ──pay──> (invoice paid)
    │
    └── cancel (only before dispatch)
```

1. **Sales order.** Customer, items and quantities; prices default to the
   item's selling price and can be overridden. GST defaults to 18%. Pick
   **Ship from** if the unit has more than one warehouse.
   What happens to stock depends on your stock rule (section 8):
   - *Reserve when confirmed* (new companies): the stock is held for this
     order straight away. If there isn't enough sellable stock the order is
     not saved, so you never promise goods you don't have.
   - *Check at dispatch* (companies from before Stage 3 until they switch):
     stock isn't touched yet, and an order can be confirmed before the goods exist.
2. **Dispatch** deducts stock (`SALES_DISPATCH`) for every line, or for none if
   any line is short. The current average cost is recorded on each line for
   margin reporting.
3. **Invoice.** Generated from the dispatched order with a due date. One order,
   one invoice (enforced by a unique index as well as the code).
4. **Pay.** Marks the invoice paid. Unpaid invoices make up **receivables** on
   the dashboard.

Confirmed and dispatched-but-not-invoiced orders are **outstanding orders**.

## 5. Adjustments and opening stock

Managers can adjust stock up or down with a mandatory reason (stock count
differences, damage, samples). Adjustments are normal ledger entries
(`ADJUSTMENT_IN/OUT`, or `OPENING` for initial balances) and show up in the
audit log. You can't adjust below zero or below what's reserved.

If the unit has more than one warehouse, the Adjust window asks which one.

## 6. Warehouses inside a unit (new in Stage 2)

A business unit can have several places where stock sits: the main store, a
back godown, a shop floor, a 3PL. Open **Warehouses** in the menu.

- Every unit starts with one warehouse called **MAIN**. It is the *default*:
  purchases, production, transfers and sales put stock in (or take it from)
  the default warehouse. All stock you had before Stage 2 is in MAIN.
- **New warehouse** adds another one (admins and managers of that unit).
- **Move stock** moves an item from one warehouse to another inside the same
  unit. It happens at once and at the current average cost, so the unit's
  total stock and value don't change. Operators can do this too.
- **Make default** changes which warehouse new stock goes to.
- **Switch off** hides a warehouse that is no longer used. It must be empty
  first (move the stock out) and can't be the default. Its history stays.

On the **Inventory** screen each item still shows one line per unit (the
total of all its warehouses), with the split shown under the quantity. Tick
**Split by warehouse**, or pick a warehouse, to see one line per warehouse.
Low-stock warnings always look at the unit total.

## 7. Company SKUs (new in Stage 2)

Each unit keeps its own item code (`U1-F001`, `U2-F001`), cost and stock. The
**company SKU** (for example `PREMIUM-FAUCET`) is the one code for that
product across the whole company. Later it will also be the code used for
Tally and the marketplaces.

- Every item already has a SKU: it is the item's *catalog key*. New items get
  one automatically.
- The **Company SKUs** screen shows each SKU with the total stock in the units
  you can see; click the arrow to see each unit's item and warehouses.
- To link an item to a different SKU, change its catalog key on the Items
  screen. A SKU code can't be changed once created.

## 8. Stock control (new in Stage 3)

StockFlow holds the **one true stock figure**. Shopify, Amazon, Flipkart, a
website or a phone order never keep their own count; they ask StockFlow to
hold, ship, cancel or take back stock. Open **Stock control** in the menu.

### The five numbers on the Inventory screen

| column | meaning |
|---|---|
| On hand | physically in the warehouse |
| Reserved | promised: sales orders, channel orders, production in progress |
| On hold | on hand but not usable - damaged, waiting for QC, disputed |
| Available | on hand − reserved − on hold |
| Sellable | available − safety stock. This is what sales orders and channels can use |

In the normal (not split) view you also see **In transit**: goods sent to this
unit on a transfer that hasn't been received yet.

Example from the brief: 100 on hand, orders of 10, 8, 5 and 7 come in from
different channels → 30 reserved, 70 available, and 70 is what every channel is
told it can sell. Nobody can sell the 71st unit.

### Hold and safety stock

On the Inventory screen, **Hold** (admins and managers) lets you:

- **Put stock on hold** with a reason, e.g. a box crushed in transit. It stays
  on hand and in the stock value but can't be sold or used.
- **Release** it when it turns out fine.
- **Set safety stock** for a warehouse: a cushion that sales and channels never
  touch. Production can still use it.

To write off held stock that is beyond repair, use **Adjust**, take it out and
tick **Write off stock on hold**.

### Channel stock

What each company SKU can be offered to sales channels, adding up all units
and active warehouses, minus the company **buffer** (see Stock rules).

### Channel orders

Orders from sales channels. Until the marketplace connections are switched on
(later stages) you can record them by hand with **Record order** - for
WhatsApp or phone orders this is also the normal way.

- A new order holds the stock at once. If there isn't enough, it is still saved
  (the customer has already paid on the channel) but marked **Short**, so you
  can see it and act.
- The same order number from the same channel is never taken twice, even if the
  marketplace sends it again.
- **Dispatch** takes the stock out. **Cancel** (only before dispatch) gives the
  held stock back. **Return** takes goods back: good ones go back on sale,
  damaged ones go straight on hold.

### Stock check

**Run stock check** (admins and managers) compares every balance with its
movement history and with the open orders that should be holding stock. It
also runs by itself every night around 2 am. If it finds a difference, an admin
can press **Fix**: the history is brought in line with the balance (a
`RECONCILIATION` line in the ledger, so you can always see it happened).
Physical stock is never changed by a fix - for a real count difference, use Adjust.

### Background jobs

Work StockFlow does in the background (tonight's stock check now; channel and
Tally syncs later). Failed jobs are tried again by themselves, with longer
waits each time; after 5 tries they stop and you can press **Retry**.

### Stock rules (admins)

- **When sales orders hold stock:** when confirmed, or only at dispatch.
  Switching to "when confirmed" holds stock for all open orders it can; the
  ones it can't cover are marked *not enough stock to reserve* on the Sales screen.
- **Channel buffer:** units per SKU kept back from every sales channel, so a
  slow marketplace update can't oversell. It does not affect orders you enter
  in StockFlow.
- **Returns:** put good returns straight back on sale, or put every return on
  hold to be checked first.

## 9. Stock import from CSV or Excel (new in Stage 4)

Menu > **Stock import** (admins and managers). Use it for an opening
stock list, a shelf count, or Tally's *Stock Summary* export. It stays useful
after Tally is connected, as a backup way in.

1. **Upload.** Pick the unit and the file (CSV or `.xlsx`, up to 20,000
   lines). **Template** gives you an empty file with the right columns. A
   sample is in `docs/user-guides/samples/stock-count-sample.csv`.
2. **Columns.** StockFlow finds the header line (even under a title) and
   guesses the SKU, quantity, warehouse and cost columns. Fix any wrong guess.
   Then say what the file is:
   - *A stock count* - make our stock match it, as of the date you counted.
   - *Quantities received* - add them on top.
3. **Check every line.** Nothing changes yet. Each line shows the stock now,
   what our books said on the count date, and the change. Filter by
   *Errors*, *Needs a decision* and so on.
4. **Apply.** Only good lines are applied. Big files run in the background
   and the page updates by itself.
5. **Afterwards.** Lines that need a decision can be skipped, or (for an
   older count) applied anyway. **Lines not applied (CSV)** downloads the
   problem lines with the reason, ready to fix and upload again. Every file
   stays in **History**.

Rules that protect your stock:

- **An old count never wipes out newer sales.** If the shelf was counted on
  Monday and 5 were sold on Tuesday, a count uploaded on Wednesday applies
  only the Monday difference; the Tuesday sale is kept.
- **An older count can't replace a newer one.** If a count dated later was
  already applied for that item, the line waits for a person.
- Stock never drops below what is reserved or on hold.
- The same file twice is stopped unless you tick *Import again anyway*.
- Unknown SKUs, repeated lines, negative or broken numbers and unknown
  warehouses are shown as errors and skipped.
- Imports change StockFlow's central stock only. Sales channels get the new
  figure from StockFlow on their next sync.

### Channel shares

On **Stock control > Channel stock** each SKU now shows what Shopify,
Amazon, Flipkart and the API are offered. Admins and managers can press
**Shares** to give a channel *everything*, *a percentage*, *at most N*, or
*nothing*. Shares only limit what a channel advertises - every order still
takes stock from the one central balance, so you can't oversell even if the
shares add up to more than 100%.

## 10. Brands inside one company (new in Stage 9)

For a group that sells under more than one name (in the demo, **AQUA** for
U2 and **LUXE** for U1), an admin opens **Brands** > **New brand**:

- **Code** (2-12 letters, fixed once saved, because it appears on reports),
  name, and optionally the brand's own **legal name and GSTIN** if it is a
  separate firm.
- Put units, company SKUs and users into a brand on their own screens. A
  user tied to brands only sees the units of those brands.
- The Brands page shows the company total and one card per brand with its
  units (stock, sales in the last 30 days, open POs, job work).
- Dashboard, Reports and Company SKUs get a **brand filter**.
- A transfer between units whose brands have **different GSTINs** is marked
  as such: it is a taxable supply between two firms. StockFlow flags it; the
  tax invoice is raised in your accounts software.

A company that never creates a brand sees no brand fields at all.

## 11. Job work: sending material out for processing (new in Stage 9)

Chrome plating, polishing, machining: material leaves your warehouse, the
job worker processes it, finished pieces come back. Needs the **Job Work**
module.

1. **Mark the supplier as a job worker** (Suppliers > edit > *Job worker*).
   The first job work order for that worker in a unit gives it a hidden
   warehouse there (`JW-<supplier code>`). Stock in it is still yours,
   counted in quantity and value, but never available to sell, never
   low-stock and never offered to sales channels.
2. **Job work** > **New job work order**: job worker, process, the item that
   comes back, pieces, rate per piece, expected date; materials typed in or
   taken from a BOM. Nothing moves yet.
3. **Send material** - choose quantities and the vehicle number;
   **Send and create challan** moves the stock to the worker's warehouse and
   gives a printable delivery challan (with the GST s.143 / Rule 45 wording and, when the
   unit has a brand, the brand's legal name and GSTIN).
4. **Receive goods** each time pieces come back: good pieces, rejected
   pieces, material used and scrap (worked out from the plan if left empty),
   their challan number. Good pieces come into stock at
   *(material used + scrap + rate x good pieces) / good pieces*.
5. **Material back** for unused material the worker returns; it comes back
   at the cost it left with.
6. **Close order** (managers and admins) when done. If material is still at
   the worker you must write it off with a reason; the loss stays visible.
   **Cancel order** only works before anything was sent.

The **Job workers** tab shows what each worker holds and the date 365 days
after material was first sent (the GST deadline for its return); it is
marked once passed. StockFlow does not file ITC-04. TallyPrime receives the
issue and return as godown transfers and the receipt as production.

## The demo scenario from the brief

The seed starts with exactly this, about six months back:

| step | what happens | U2 stock | U1 stock |
|---|---|---|---|
| 1 | U2 buys 100 units of raw material (GRN) | raw +100 | – |
| 2 | U2 completes a production order: consumes 20 raw, produces 10 Premium Faucets | raw 80, U2-F001 10 | – |
| 3 | U2 transfers 5 faucets to U1 and dispatches | U2-F001 5 | (in transit) |
| 4 | U1 receives the transfer | U2-F001 5 | U1-F001 5 |

`tests/integration/business-scenario.test.js` runs the same steps through the
API, checks every balance and the cost carried across, and then sells from U1.

## What each role does day to day

| role | typical work |
|---|---|
| **Admin** | sets up units and users, sees everything |
| **Manager** (per unit) | items, BOMs, suppliers/customers, adjustments, invoices; approves the work below |
| **Operator** (per unit) | raises POs, records GRNs, runs production orders, dispatches transfers and sales |
| **Viewer** | dashboards and reports only (e.g. accounts, owners) |
