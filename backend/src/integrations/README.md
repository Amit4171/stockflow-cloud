# integrations

One folder per outside system. Each connector only **talks** to its platform;
it never keeps its own stock balance. Every stock change goes through the
central inventory engine (`backend/src/inventory`), and connectors read the
"available" number from there.

| Folder | Platform | Stage | Status |
|---|---|---|---|
| `core/` | The shared engine: registry, connections, sync engine, scheduler, webhooks, items, order sync, simulator, OAuth | 6 | built, tested |
| `tally/` | TallyPrime, via the Windows Tally Bridge | 5 | built, tested against a simulator; Pending External Configuration |
| `shopify/` | Shopify GraphQL Admin API | 7 | built, tested; Pending External Configuration |
| `amazon/` | Amazon SP-API | 7 | built, tested; Pending External Configuration |
| `flipkart/` | Flipkart Seller API | 7 | built, tested; Pending External Configuration |
| `whatsapp/` | WhatsApp Cloud API (Meta) | 8 | not started |

Shared pieces (connection records, encrypted credentials, sync jobs, retries,
logs, health) are built once in `core/` and used by every connector. How it
all fits together: docs/integrations/engine.md. The shape of a connector
definition is documented at the top of `core/registry.js`.

Rule: no integration is called "live" until it has run end-to-end with real
credentials. Until then its screen shows **Pending external configuration**.
