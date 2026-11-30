// HTTP security headers (helmet) with a Content Security Policy that only
// allows our own scripts plus Razorpay Checkout. A CSP turns most XSS bugs
// into harmless console errors, which matters because the login token lives
// in the browser.
//
// frame-ancestors decides who may embed the app in an iframe. Empty means
// nobody (blocks clickjacking). Hosted preview tools are added through
// FRAME_ANCESTORS rather than by switching the protection off.

const helmet = require('helmet');
const env = require('../config/env');

const RAZORPAY = ['https://checkout.razorpay.com', 'https://api.razorpay.com', 'https://lumberjack.razorpay.com'];

function securityHeaders() {
  const ancestors = env.frameAncestors.split(/\s+/).filter(Boolean);
  return helmet({
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        defaultSrc: ["'self'"],
        baseUri: ["'self'"],
        objectSrc: ["'none'"],
        scriptSrc: ["'self'", 'https://checkout.razorpay.com'],
        // Tailwind output is a file, but React/Recharts set inline style attributes.
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", 'data:', 'blob:', 'https:'],
        fontSrc: ["'self'", 'data:'],
        connectSrc: ["'self'", ...RAZORPAY],
        frameSrc: RAZORPAY,
        formAction: ["'self'"],
        frameAncestors: ancestors.length ? ancestors : ["'none'"],
        ...(env.isProduction && { upgradeInsecureRequests: [] }),
      },
    },
    // frame-ancestors above does the job of X-Frame-Options and is more precise.
    frameguard: false,
    crossOriginEmbedderPolicy: false,
    // HSTS only makes sense behind HTTPS, i.e. real deployments.
    strictTransportSecurity: env.isProduction ? { maxAge: 15552000, includeSubDomains: true } : false,
  });
}

// CORS: the production build serves the frontend from the same origin, so no
// cross-origin access is needed unless CORS_ORIGIN lists extra sites. Locally
// (Vite on :5173) any origin is fine.
function corsOptions() {
  if (env.corsOrigin) return { origin: env.corsOrigin.split(',').map((o) => o.trim()) };
  return { origin: !env.isProduction };
}

module.exports = { securityHeaders, corsOptions };
