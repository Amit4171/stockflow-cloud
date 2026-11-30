# integrations/shopify

Shopify connector (Stage 7).

- `index.js` - the connector definition (modes, fields, schedule, simulator, OAuth)
- `client.js` - the live client: GraphQL Admin API 2026-10, stock through
  `inventorySetQuantities`, orders, webhook signature and parsing, webhook registration
- `oauth.js` - "Connect with Shopify" (authorization code grant, query hmac check)
- `compliance.js` - Shopify's mandatory privacy webhooks

Full description: docs/integrations/shopify.md. A public Shopify app must
charge through Shopify's own Billing API, not Razorpay (decision D6 - not
built yet).
