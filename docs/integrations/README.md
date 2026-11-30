# Integrations

How StockFlow connects to Tally, marketplaces and WhatsApp.

| Page | What |
|---|---|
| [engine.md](engine.md) | The shared integration engine and the Integration Control Centre (Stage 6): connections, modes, scheduling, retries, webhooks, item mapping, order sync, **Simulated mode**, "Connect with ..." (OAuth), API |
| [tally.md](tally.md) | TallyPrime through the Tally Bridge (Stage 5) |
| [shopify.md](shopify.md) | Shopify (Stage 7): GraphQL Admin API, webhooks, Connect with Shopify, privacy webhooks |
| [amazon.md](amazon.md) | Amazon SP-API (Stage 7): Listings and Orders v2026-01-01, Connect with Amazon |
| [flipkart.md](flipkart.md) | Flipkart Seller API (Stage 7): listings v3, shipments, returns, Connect with Flipkart, 180-day reconnect |
| [whatsapp.md](whatsapp.md) | WhatsApp Business (Stage 8): template messages for dispatch notices, payment reminders and stock alerts, opt-in, delivery receipts |
| [credentials-checklist.md](credentials-checklist.md) | Every account, approval and key you must get, with lead times |

Status of each integration:

| Integration | Built | Verified by | Status |
|---|---|---|---|
| Tally | Yes | TallyPrime simulator, bridge tests | **Pending External Configuration** |
| Shopify | Yes | Simulated mode, recorded API answers; consent address accepted by real Shopify | **Pending External Configuration** |
| Amazon | Yes | Simulated mode, recorded API answers | **Pending External Configuration** |
| Flipkart | Yes | Simulated mode, recorded API answers | **Pending External Configuration** |
| WhatsApp | Yes | Simulated mode (receipts and STOP replies through the real webhook receiver), recorded Graph API answers | **Pending External Configuration** |

"Pending External Configuration" ends for a connection only when it is in
Live mode and has synced successfully with the real account.

The core rule: StockFlow's central inventory is the only place a stock balance
is kept. Tally is the accounting reference and receives every real stock
movement as an inventory voucher; marketplaces only receive the "available"
number and send orders back. No integration is called live until it has
passed an end-to-end test with real credentials.

Code: `backend/src/integrations/core` (shared by every integration),
`backend/src/integrations/<provider>`, `shared/utilities` (code used by both
the cloud and the Tally Bridge), and `tally-bridge/`.
