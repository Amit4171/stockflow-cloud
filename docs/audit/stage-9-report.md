# Stage 9 report - Job work, and brands inside a company

Date: 14 Nov 2026. Status: **complete.** Nothing external to configure.

API detail: [../api/README.md](../api/README.md) (Brands, Job work).
Collections: [../database/design.md](../database/design.md) (brands,
jobWorkOrders, migration 0004).

## What was built

| Part | Where |
|---|---|
| Brand model: code (2-12, unique per company, fixed), name, legal name, GSTIN, active | `models/Brand.js` |
| Brand service: list with counts, create, update (code refused), the side-by-side overview, checks used by units, SKUs and users | `services/brandService.js`, `controllers/brandController.js` |
| Brand fields: `BusinessUnit.brand` (indexed with tenant), `CompanySku.brand`, `User.brands[]`; transfers copy `fromBrand`, `toBrand`, `crossGstin` | `models/{BusinessUnit,CompanySku,User,StockTransfer}.js`, `services/{unitService,companySkuService,userService,transferService}.js` |
| Brand access: a user with brands only sees units of those brands | `services/accessService.js` (`brandScope`) |
| Brand filters on reports and the dashboard (`?brand=<id>`), and on SKUs (`?brand=<id>\|none`) | `services/reportService.js`, `validators/operationValidators.js`, `validators/masterValidators.js` |
| Job work order model: materials (planned, issued, returned, consumed, scrap), issues, receipts, returns, statuses, `shortClosed` | `models/JobWorkOrder.js` |
| Job work service: create (materials or a BOM), send material (challan), receive goods (good, rejected, consumption, scrap, costing), material back, close (write-off rule), cancel, challan data, per-worker summary | `services/jobWorkService.js`, `controllers/jobWorkController.js` |
| Job worker = supplier with `jobWorker: true`; cannot be un-ticked with an unfinished order (409 `OPEN_JOB_WORK`) | `models/Supplier.js`, `services/partnerService.js` (`assertNoOpenJobWork`) |
| Job worker warehouse per unit (`kind: job_worker`, `JW-<supplier code>`), hidden by default, only takes `JOB_WORK_*` movements; stock rows flagged `atJobWorker` | `models/{Warehouse,Inventory,StockMovement}.js`, `services/warehouseService.js`, `inventory/inventoryService.js` |
| Job worker stock counts in quantity and value, not in available stock, low stock, channel availability or stock import | `inventory/{stockAggregation,stockService,availabilityService,importService}.js` |
| Tally: issue and return as godown transfers; consumption, scrap and output as production | `integrations/tally/postingService.js` (`FAMILY_OF`) |
| Module and permissions: Job Work ₹399/month; `brands:manage`, `jobwork:write`, `jobwork:close`; `requireAnyModule` so suppliers work with Purchasing or Job Work | `config/{pricing,permissions}.js`, `middleware/auth.js`, `routes/index.js` |
| API: 15 new routes; OpenAPI completeness test (found 15 older routes undocumented, now documented); 169 paths | `config/openapi.js`, `tests/unit/openapi.test.js` |
| Migration 0004 | `migrations/0004-brands-and-job-work.js` |
| Screens: **Job work** (orders, Job workers tab, create, send material, receive goods, material back, close, cancel, printable challan); **Brands** (company totals, a card per brand with a unit table, add and edit); brand fields on units, SKUs and users; brand filters on dashboard, reports, SKUs; **At job worker** column on Inventory; **Job worker** tick and filter on suppliers | `pages/{JobWorkPage,BrandsPage}.jsx`, `components/BrandSelect.jsx`, `features/{jobwork,brands}/`, `pages/{Units,Users,CompanySkus,Reports,Dashboard,Inventory,Partners}Page.jsx`, `layouts/AppLayout.jsx` |
| Demo data: brands AQUA (U2) and LUXE (U1, Luxe Bath LLP), each with its own GSTIN; job worker Sai Chrome Platers (rate ₹45); `JW-U2-00001` part-received | `scripts/seed.js` |

### Decisions

- **The company is the parent; a brand is a grouping inside it.** It is not
  a second tenant. Units, SKUs and users can be in a brand or not. A company
  with no brands behaves exactly as before, and its screens show no brand
  fields or filters.
- **A brand can be its own legal entity.** It has its own legal name and
  GSTIN. The challan prints the brand's legal name and GSTIN when the unit
  has a brand. A transfer between units of brands with different GSTINs is
  recorded as `crossGstin: true`, because it is a taxable supply and not just
  a stock movement. StockFlow flags it; it does not raise the tax invoice.
- **Brand codes never change.** They appear on reports and exports. Name,
  legal name and GSTIN can be edited, and a brand can be switched off.
- **A job worker is a supplier with a tick, not a new kind of contact.**
  Many processors also sell to the company, and one record keeps the
  address, GSTIN and WhatsApp consent in one place.
- **Material at the job worker is real stock in a separate warehouse.** It
  is still the company's stock: it counts in quantity and value. It is not
  available to sell, is not low-stock, and is never offered to sales
  channels. Only job work movements can touch that warehouse, so a normal
  transfer or adjustment cannot quietly move stock in or out of it.
- **Costing.** Material at the worker = issued - returned - consumed -
  scrap. Unit cost of goods received = (material consumed + scrap + rate x
  good pieces) / good pieces. Rejected pieces carry no cost of their own;
  the material they used is part of the good pieces' cost. If no consumption
  is entered, it is worked out from the plan (planned / ordered x pieces
  processed). The service refuses (`SHORT_AT_WORKER`) if the worker does not
  hold that much.
- **GST.** The challan carries the section 143 / Rule 45 wording. The order
  and the Job workers tab show the date 365 days after material was first
  sent, and mark it once it has passed. StockFlow does not file ITC-04.
- **Closing with material still out** is refused (`409
  MATERIAL_AT_JOB_WORKER`) unless it is written off with a reason. The
  write-off is a recorded return marked `writtenOff`, so the loss is visible.
- **Cancel only while nothing has been sent.** After that the order has
  stock history, so it must be closed.

## Bugs found and fixed during the stage

1. **A queued WhatsApp message could be left with no job (Stage 8 code).**
   The first full run was 495/496. The dispatch-notice test found its
   message `queued` with 0 attempts after the queue had drained. The test
   passed alone (15/15).
   - **Cause:** `queueMessage` saved the message, and only then added the
     `whatsapp.send` job, in a separate write.
     - The test waits for the message to appear and then drains the queue.
       Under a full run's load, it saw the message in the gap and drained an
       empty queue.
     - In production the same gap means a crash between the two writes
       leaves a message "queued" for ever.
   - **Fix:** the message and its job are now written in one transaction.
     `enqueue()` already took a `session`.
   - **Same pattern elsewhere,** fixed the same way:
     - WhatsApp **Retry**;
     - incoming webhooks and webhook retry (`integrations/core/webhooks.js`);
     - confirming a large stock import (`inventory/importService.js`).
       Before the fix, the import could stay "applying" with no job.
   - **Result:** the affected suites passed 157/157, and the full run 496/496.
2. **API document gaps.** The new completeness test found 15 routes the
   server had but `/api/docs` did not list:
   - `GET /health`;
   - `GET /units/{id}/members`;
   - `GET`/`PATCH` by id for suppliers and customers;
   - `GET` by id for BOMs, production, transfers and sales;
   - `POST /bom/{id}/deactivate`;
   - `POST /billing/mock/pay`;
   - platform tenant edit, extend trial, and payments.

   All are now documented, and the test keeps it that way.
3. **A supplier could stop being a job worker with work still open.** It is
   now refused with `409 OPEN_JOB_WORK`.
4. **Old suppliers were missed by "not a job worker" searches.** MongoDB
   does not match a missing field against `false`. Migration 0004 sets the
   field.
5. **The Brands page unit table** squeezed its seven column headers onto
   several lines. They are now short ("Stock", "Sales 30d", "POs", "Job
   work"), with the full name on hover.

## Verification

### Automated

- **Full Jest run: 45 suites, 496 tests, all passing** (357.8 s; Stage 8 was
  41 suites / 473).
- **New tests (23):**
  - `tests/integration/jobwork.test.js` (10):
    - only a supplier marked as a job worker can get an order;
    - the full cycle: issue, two receipts with wastage and scrap, material
      back, completed. Stock at both ends (120 on hand, 100 at the worker,
      20 available) and costing (material ₹3,080 + charges ₹240 = ₹166 a
      piece);
    - receipts cannot exceed the order (`OVER_RECEIPT`) or use more than the
      worker holds (`SHORT_AT_WORKER`);
    - stock at a job worker can only be moved by its order;
    - cancel only before anything is sent; afterwards close, with a write-off
      that needs a reason;
    - the un-tick guard (`OPEN_JOB_WORK`) and an operator refused at close
      (403);
    - materials from a BOM;
    - the challan's sender, worker, lines, value and GST wording;
    - the job worker summary: value held, open orders, the one-year date;
    - unit access and the plan module (402), and suppliers still reachable
      through Purchasing;
    - another company cannot see or touch the order.
  - `tests/integration/brands.test.js` (8):
    - admins create and edit brands; codes are unique and fixed;
    - units join and leave brands; an inactive brand cannot take units;
    - a user given a brand works in all its units, including ones added
      later;
    - reports and the dashboard narrowed to a brand;
    - the overview groups units by brand, with unbranded units last;
    - a transfer between brands with different GSTINs is flagged;
    - company SKUs in a brand catalogue, with the filter;
    - another company's brand cannot be used.
  - `tests/integration/migration-0004.test.js` (1): flags old suppliers,
    builds the indexes, and is safe to re-run.
  - `tests/unit/openapi.test.js` (3): every route documented; nothing
    documented that the server lacks; every operation has a tag and a
    summary.
  - `tests/integration/tally.test.js` (+1): every movement type is either
    posted to Tally or deliberately skipped (only the stock holds), and the
    five job work types go to the right voucher families. This catches the
    next stage adding a movement type and forgetting the books.
- **ESLint:**
  - backend: 0 errors. The 4 warnings are all older ones (`authController`
    unused `passwordHash`, `seed.js` unused directive, `partnerService`
    unused `code`, `migrations.test.js` unused `custom`).
  - frontend: 0 errors.
- **Frontend build** succeeds. The main chunk is now 658 kB (616 kB at
  Stage 8); it gets split up in Stage 11.

### On the running app (staging-mode preview, fresh seed)

**Start-up:** migrations 0001-0004 ran, then the seed, with no errors.

Walkthrough in a real browser (Playwright), as admin unless noted:

**Job work list and detail.** `JW-U2-00001` shows:
- 25 of 40 received and 1 rejected;
- challan `DC-U2-00001` (20 kg U2-R001 at ₹566.804 = ₹11,336.08);
- 7 still at the worker;
- unit cost ₹339.74;
- "GST: material back by 01 Nov 2027".

**Receiving.**
- Receive goods 10 → `JR-U2-00002`, progress 35/40.
- A further receipt beyond what is due was refused: "Only 4 piece(s) are
  still due on JW-U2-00001".

**Creating and sending.**
- A new order → "JW-U2-00002 created".
- Send material opened challan `DC-U2-00002` for printing.
- The seeded challan `DC-U2-00001` shows:
  - from: Aqualine Bath Fittings Pvt Ltd (brand AQUA, GSTIN
    29AABCA4521K1Z3), unit U2;
  - to: Sai Chrome Platers (GSTIN 29AAKFS4521M1Z8);
  - vehicle KA05MN4471;
  - 20 kg at ₹566.80 = ₹11,336.08;
  - the section 143 / Rule 45 wording.

**Job workers tab.** SUP-0006 Sai Chrome Platers: 2 open orders, ₹4,534
held, back by 01 Nov 2027.

**Inventory.** The **At job worker** column shows the worker's quantities;
available stock does not include them.

**Suppliers.** Un-ticking the worker was refused: "This job worker has 2 job
work order(s) that are not finished…".

**Brands page.**
- Company: 2 units, ₹2,50,532 stock, ₹1,58,280 sales (30 days), 4 low
  stock.
- AQUA: ₹1,54,998, with 2 open job work orders.
- LUXE: ₹95,534.

**Other pages.**
- **Users:** the edit dialog has **Brand access**.
- **Reports:** the stock report filtered to AQUA shows ₹1,54,998 across 11
  items.
- **Dashboard:** the brand filter changes the figures.

**As operator (U2).** The order shows **Send material**, **Receive goods**
and **Material back**, but no **Close order**.

**Browser console:** the only errors were the intended 400 (over-receipt)
and 409 (un-tick).

## Migrations

`0004-brands-and-job-work` (backup first):
- sets `jobWorker: false` on suppliers without the field;
- builds the indexes for brands, job work orders, job worker warehouses
  (unique per unit and worker) and units by brand.

It only adds; it never drops an index or changes stock, documents or users.
Units, SKUs and users have no brand until someone sets one. It returns
`{ suppliersUpdated, indexedCollections }`, and running it again finds
nothing to do.

## Known limits

- **Not built in this stage:** warehouse **bins**, **putaway**, **picking**,
  **packing**, **barcode scanning**, **cycle counting** and **batch/serial
  tracking**.
  - Job work and brands come first because the stock model (warehouses,
    movements) already supports them.
  - The others need bin-level stock rows, which would make this a much
    larger change. They are recorded for a later release.
- **The report and dashboard brand filters have no "No brand" option.** They
  take a brand id only, because brand access is id-based. Company SKUs do
  have "No brand".
- **No ITC-04 export.** The return-by dates are shown, but the quarterly or
  annual job work return to GST is not generated.
- **One finished item per order.** A job worker returning two different
  items needs two orders. By-products are recorded as scrap.
- **Brands do not get their own invoice series or Tally company.** Invoices
  are still numbered per unit, and Tally still maps per connection.

## Carried to Stage 11

- The 658 kB main frontend chunk: split it by route.
- The four older lint warnings listed above.
