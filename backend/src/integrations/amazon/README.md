# integrations/amazon

Amazon Selling Partner API connector (Stage 7).

- `index.js` - the connector definition
- `client.js` - the live client: Login with Amazon tokens, Listings Items
  2021-08-01 (items and merchant-fulfilled quantity), Orders v2026-01-01
- `oauth.js` - "Connect with Amazon" (website authorisation workflow,
  including the log-in URI hop)

Amazon has no webhooks to a web address, so orders are polled. FBA listings
and orders are left alone. Full description: docs/integrations/amazon.md.
