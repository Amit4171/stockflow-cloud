# 17. User guides

The full guides, written for owners and staff:

| Guide | What is inside |
|---|---|
| [../user-guides/business-workflows.md](../user-guides/business-workflows.md) | buying (PO, GRN), manufacturing, transfers, selling, adjustments and opening stock, warehouses, company SKUs, stock control, stock import, channel shares, **brands (§10)**, **job work (§11)**, the demo scenario, what each role does |
| [../user-guides/billing-and-plans.md](../user-guides/billing-and-plans.md) | prices, which module guards which screen, subscription states, changing plans, paying, GST invoices, the Platform page, reminders, the going-live checklist |
| [../integrations/tally.md](../integrations/tally.md) | installing and pairing the Tally Bridge, mapping, postings |
| [../integrations/shopify.md](../integrations/shopify.md), [amazon.md](../integrations/amazon.md), [flipkart.md](../integrations/flipkart.md) | connecting a store, item mapping, going live |
| [../integrations/whatsapp.md](../integrations/whatsapp.md) | connecting a number, templates, opt-in, automations |

## Quick start for a new customer

1. **Sign up.** You get your own company, you are its admin, and you get a
   14-day Growth trial with every module.
2. **Units:** keep the first unit or rename it; add more under Units. Each
   unit gets a `MAIN` warehouse; add godowns under Warehouses.
3. **Users:** add your team under Users, give each a role and their units.
   They choose their own password at first sign-in.
4. **Items:** add them one by one under Items, or load opening stock under
   **Stock import**:
   - download the template (`SKU, Quantity, Warehouse, Unit cost`);
   - fill it in and upload it;
   - check the preview, then confirm.
5. **Daily work:**
   - Purchasing: PO, then goods receipt;
   - Manufacturing: BOM, then production order (start, then complete);
   - Stock transfers: dispatch, then receive;
   - Sales & invoices: order, dispatch, invoice.
6. **Integrations (optional):** Integrations > Control Centre. Try a
   connector in Simulated mode first.
7. **Before the trial ends:** Plan & billing. Pick a plan or modules and pay
   by UPI, card or netbanking. Or **Ask for a quote**.

## The five stock numbers (Inventory screen)

| Number | Meaning |
|---|---|
| On hand | what is physically there |
| Reserved | promised to production or orders |
| On hold | blocked (damaged, inspection) |
| Available | on hand - reserved - on hold |
| Sellable | available - safety stock (what sales channels see, before channel shares) |

Stock at a job worker is shown in its own **At job worker** column. It is
counted in value, but is not available.

## Support answers

| Question | Answer |
|---|---|
| "A screen has a lock on it" | that module isn't in the plan; Plan & billing > add it |
| "Everything is read-only" | the plan ended more than 7 days ago; pay on Plan & billing and it unlocks at once, with no data lost |
| "I was signed out" | sessions last 8 hours; a password change signs out other devices; the Stage 11 update signed everyone out once |
| "I can't see unit U1" | your admin hasn't given you that unit (Users > edit) |
| "Stock import says NEWER_COUNT" | a newer count is already applied for that item; check the date, or force it if you mean it |
| "Close order is refused on job work" | material is still at the job worker; record it coming back, or write it off with a reason |
| "Pay on a quote says already active" | it was paid already; the list refreshes and the button goes away |
