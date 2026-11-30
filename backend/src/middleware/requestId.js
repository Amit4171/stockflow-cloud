// Gives every request an id (or keeps the one a proxy already set) and returns
// it in the X-Request-Id header. When a customer reports an error, that id
// finds the exact log line.

const crypto = require('crypto');

function requestId(req, res, next) {
  const incoming = req.headers['x-request-id'];
  req.id = typeof incoming === 'string' && /^[\w-]{8,64}$/.test(incoming) ? incoming : crypto.randomUUID();
  res.setHeader('X-Request-Id', req.id);
  next();
}

module.exports = requestId;
