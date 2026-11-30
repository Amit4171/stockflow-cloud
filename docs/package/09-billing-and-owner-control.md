# 9. Billing, plans and Owner Control Centre

Detailed document:
[../user-guides/billing-and-plans.md](../user-guides/billing-and-plans.md).
It covers the price list, which module guards which screen, subscription
states, plan changes, the payment flow, GST, the Platform page and reminders.
API: [../api/README.md](../api/README.md) (Billing and platform owner).

## Price list (price book version 1, ₹ per month before 18% GST)

| Plan | Price | Units | Users | Warehouses | Integrations | Modules |
|---|---|---|---|---|---|---|
| Free | 0 | 1 | 3 | 2 | 1 | Inventory, Purchasing, Sales (100 invoices a month) |
| Starter | 1,499 | 2 | unlimited | 6 | 3 | + Stock transfers |
| Growth | 3,999 | 5 | unlimited | 20 | 10 | everything |
| Business | 7,999 | 10 | unlimited | 50 | 25 | everything, 3,000 WhatsApp messages |
| Enterprise | modules or agreed price | as bought | unlimited | 3 per unit | 5 | pick your own |

**Modules on their own:**

| Module | ₹ per month |
|---|---|
| Inventory core | 599 |
| Purchasing | 299 |
| Sales | 399 |
| Transfers | 249 |
| Manufacturing | 999 |
| Advanced reports | 299 |
| Job work | 399 |
| WhatsApp (1,000 messages) | 499 |
| Extra unit | 699 |

**Rules:**

- Yearly billing charges 10 months.
- New companies get a 14-day trial of Growth.
- There are 7 days of grace after the period ends; then the account becomes
  read-only, and its data is kept.
- Job worker warehouses never count against the warehouse limit.
- **Add-ons (Stage 10):** single modules on top of Starter, Growth or
  Business.

## How it is enforced

The server checks on every request:

| Answer | When |
|---|---|
| `402 PLAN_REQUIRED` | module not in the plan |
| `402 LIMIT_REACHED` | limit reached |
| `402 SUBSCRIPTION_INACTIVE` | read-only after grace |

The client keeps locked menu items visible with a lock, and any 402 opens one
shared upgrade prompt.

## Payments

- **Gateway:** Razorpay Checkout (UPI, card, netbanking). The server sets
  every amount; the browser only sends the choice.
- **Verification:** signatures and webhooks are checked with HMAC and a
  constant-time compare. Webhook events are deduplicated, and a captured
  payment is never refused.
- **Double charges:** a repeat checkout within 24 h for the same thing
  returns the same order (`reused: true`). The screen then says the earlier
  payment continues.
- **Invoices:** GST invoices numbered `SF/<FY>/<#####>`. The GST split
  (CGST+SGST or IGST) comes from `SELLER_STATE` and the customer's state.
- **Test mode:** without keys there is a clearly labelled test gateway,
  allowed only off production (`ALLOW_MOCK_PAYMENTS=true` on staging).

## Owner Control Centre (Stage 10)

Open only to logins listed in `PLATFORM_ADMINS`.

| Tab / tool | What it does |
|---|---|
| Customers and revenue | every company, plan, state, usage, payments; edit, extend trial |
| Price book | one draft at a time; publish with an effective date; published books never change. Paid subscriptions keep their price version until renewal; trials follow the version in force |
| Quotes | customer requests (more modules, units, limits, yearly deal) and owner offers with agreed price, contract months, validity. Customer accepts and pays online, or the owner activates offline. Numbered `Q/<FY>/<#####>` |
| Contracts | agreed price and limits per company (`-1` = unlimited). A limit below current usage is refused (`BELOW_USAGE`). Ending a contract keeps the record |
| Plan history | every change to plan, modules, limits and contract, by customer or owner, with before and after; also visible to the company |
| Integration health | counts and states across companies; no error texts or business data |
| Follow-ups and emails | trials ending, unpaid companies, reminder emails sent or saved |
| Owner activity | every owner action on a customer account |

## Reminders

Trial and renewal reminder emails are checked every 60 minutes
(`REMINDER_EVERY_MINUTES`), at most one per stage and period. Without SMTP
they are saved and listed on the Platform page, not sent.

## Not built

- Automatic recurring debit (Razorpay Subscriptions / UPI AutoPay);
- refunds from the Platform page;
- WhatsApp renewal reminders from StockFlow to its customers.
