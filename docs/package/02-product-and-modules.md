# 2. Product and modules

## The idea in one line

Stock belongs to a business unit (and a warehouse inside it). It changes
through one audited code path, and every business action that touches more
than one record runs in a database transaction.

## Organisation model

- **Company (tenant):** the customer account that pays the subscription.
  All data is separated by company.
- **Brand (optional, Stage 9):** a grouping inside a company, possibly its
  own legal firm with its own GSTIN.
- **Business unit:** a showroom, factory or branch. Item codes are unique per
  unit (`U1-F001`).
- **Warehouse (Stage 2):** main store, godown, shop, 3PL; plus hidden job
  worker warehouses (Stage 9).
- **Company SKU (Stage 2):** one code that links the "same" item across
  units. Channels and imports use it.

## Modules

| Module | ₹/month alone | What it gives | Main screens |
|---|---|---|---|
| Inventory core (always on) | 599 | Units, warehouses, items, company SKUs, inventory, movements, adjustments, holds, safety stock, stock checks, stock import, dashboard, stock report, audit log, users | Dashboard, Inventory, Items, Company SKUs, Warehouses, Stock control, Stock import, Units, Users, Audit |
| Purchasing | 299 | Suppliers, purchase orders, goods receipts (GRN) | Purchasing, Suppliers |
| Sales & invoicing | 399 | Customers, sales orders, dispatch, GST invoices, receivables | Sales & invoices, Customers |
| Stock transfers | 249 | Unit-to-unit transfers with in-transit stock | Stock transfers |
| Manufacturing | 999 | Bills of materials, production orders (reserve, consume, output at cost) | Manufacturing |
| Advanced reports | 299 | Movement, purchase, sales and manufacturing reports | Extra report tabs |
| Job work | 399 | Orders to job workers, delivery challans, receipts with costing, material back, write-off | Job work |
| WhatsApp automation | 499 (1,000 messages) | Template messages: dispatch notices, payment reminders, stock alerts | Control Centre > WhatsApp |

Bundled plans are always cheaper than the same modules bought one by one.
The plans are Free, Starter, Growth, Business and Enterprise (build your own,
or an agreed price); see [section 9](09-billing-and-owner-control.md).

## Integrations (included, limited per plan)

- **TallyPrime:** accounting reference; receives every real stock movement.
- **Shopify, Amazon, Flipkart:** receive the "available" figure; send orders
  that reserve central stock.
- **WhatsApp Business:** each customer messages *their own* customers and
  team from their own number.

There is also a **Simulated mode** for every connector, for demos and
training. Details: [section 8](08-integrations.md).

## For the StockFlow team

The **Platform** pages are open only to `PLATFORM_ADMINS` logins. They show:

- customers, revenue and payments;
- trials and follow-ups;
- reminder emails;
- the price book;
- quotes and contracts;
- plan history;
- integration health across companies (counts only, no business data);
- the owner activity log.

## Screens

A screenshot set is in `docs/screenshots/`: dashboard, inventory,
manufacturing, transfers, reports, billing (plans, quote, invoice, locked
module), platform, Tally postings and stock, follow-ups and reminder emails.
