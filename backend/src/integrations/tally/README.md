# integrations/tally

Cloud side of the TallyPrime link (Stage 5).

TallyPrime has no internet API - it answers XML (and JSON from release 7)
on a port of the customer's own PC, 9000 by default. That port must never be
opened to the internet. Instead the **Tally Bridge** (`/tally-bridge`) runs
on that PC, talks to Tally on localhost, and connects *out* to StockFlow.

This folder will hold: bridge registration and tokens, the endpoints the
bridge calls, mapping Tally stock items/godowns to StockFlow SKUs/warehouses,
and the posting rules that stop a sale being deducted twice (once by Tally,
once by StockFlow).
