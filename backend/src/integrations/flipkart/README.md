# integrations/flipkart

Flipkart Marketplace Seller API connector (Stage 7).

- `index.js` - the connector definition
- `client.js` - the live client: tokens, listings v3 (looked up by our own
  SKUs), inventory per location, shipments filter, returns v2
- `oauth.js` - "Connect with Flipkart" (authorization code flow for a
  third-party application; refresh tokens last 180 days)

A multi-seller product like StockFlow must use the partner flow - a seller's
own "self access" app must not be shared with a third party. Full
description: docs/integrations/flipkart.md.
