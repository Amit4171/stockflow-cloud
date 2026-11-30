// Error reporting to Sentry, only when SENTRY_DSN is set. Without it errors
// are still logged; nothing else changes. Personal data (request bodies,
// cookies, auth headers) is stripped before anything leaves the server.

const env = require('../config/env');
const logger = require('./logger');

let sentry = null;

function initMonitoring() {
  if (!env.sentryDsn || env.isTest) return false;
  sentry = require('@sentry/node');
  sentry.init({
    dsn: env.sentryDsn,
    environment: env.appEnv,
    sendDefaultPii: false,
    tracesSampleRate: 0,
    beforeSend(event) {
      if (event.request) {
        delete event.request.data;
        delete event.request.cookies;
        if (event.request.headers) {
          delete event.request.headers.authorization;
          delete event.request.headers['x-access-token'];
        }
      }
      return event;
    },
  });
  logger.info('Error reporting enabled', { environment: env.appEnv });
  return true;
}

function captureError(err, context = {}) {
  logger.error(err?.message || 'Unexpected error', { ...context, err });
  if (sentry) sentry.captureException(err, { extra: context });
}

module.exports = { initMonitoring, captureError };
