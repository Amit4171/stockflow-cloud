// Builds the Express app: security headers, CORS, body parsers, API docs,
// all /api routes and (in production) the built frontend. Kept separate from
// server.js so the tests can create the app without opening a port.

const path = require('path');
const fs = require('fs');
const express = require('express');
const cors = require('cors');
const morgan = require('morgan');
const swaggerUi = require('swagger-ui-express');
const env = require('./config/env');
const openapi = require('./config/openapi');
const routes = require('./routes');
const tallyBridgeRoutes = require('./routes/tallyBridge');
const webhookRoutes = require('./routes/webhooks');
const oauthRoutes = require('./routes/oauth');
const billingController = require('./controllers/billingController');
const { notFound, errorHandler } = require('./middleware/errorHandler');
const requestId = require('./middleware/requestId');
const { securityHeaders, corsOptions } = require('./security/headers');
const { apiLimiter } = require('./security/rateLimits');

function createApp() {
  const app = express();

  app.set('trust proxy', 1);
  app.disable('x-powered-by');

  app.use(requestId);
  app.use(securityHeaders());
  app.use(cors(corsOptions()));
  // Provider webhooks: raw body for signature checks, their own rate limit
  // (providers send bursts from shared IPs, so the per-IP API limit is wrong here).
  app.use('/api/webhooks', webhookRoutes);
  app.use('/api', apiLimiter);
  // "Connect with ..." browser visits (public; redirects only).
  app.use('/api/oauth', oauthRoutes);
  // Razorpay signs the exact bytes it sends, so this one route must see the raw
  // body - it is registered before the JSON parser gets a chance to touch it.
  app.post('/api/billing/webhook', express.raw({ type: 'application/json', limit: '256kb' }), billingController.webhook);
  // The Tally Bridge has its own token and parser (item lists can be large).
  app.use('/api/tally-bridge', tallyBridgeRoutes);
  app.use(express.json({ limit: '1mb' }));
  if (!env.isTest) app.use(morgan(env.isProduction ? 'combined' : 'dev'));

  app.get('/api/docs.json', (_req, res) => res.json(openapi));
  app.use('/api/docs', swaggerUi.serve, swaggerUi.setup(openapi, { customSiteTitle: 'StockFlow API' }));
  app.use('/api', routes);
  app.use('/api', notFound);

  // In production the API also serves the built React app.
  const clientDist = path.resolve(__dirname, '../../frontend/dist');
  if (env.isProduction && fs.existsSync(clientDist)) {
    app.use(express.static(clientDist));
    app.get(/^(?!\/api).*/, (_req, res) => res.sendFile(path.join(clientDist, 'index.html')));
  }

  app.use(notFound);
  app.use(errorHandler);
  return app;
}

module.exports = { createApp };
