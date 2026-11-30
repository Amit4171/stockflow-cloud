// Idempotency-Key support for POST/PATCH requests.
//
// A client (our own screens, a connector, a customer's script) that may retry
// sends the same `Idempotency-Key` header each time. The first request runs;
// a repeat with the same key gets the saved answer back, marked with
// `Idempotent-Replayed: true`, and nothing runs twice.
//
// - Only successful (2xx) answers are kept. A failed request can be retried
//   with the same key - e.g. after more stock arrives.
// - Same key with a different body is refused (422): that's a client bug.
// - A repeat that arrives while the first is still running gets 409.
// - Requests without the header work exactly as before.
// Must come after `authenticate` (records are stored per company).

const crypto = require('node:crypto');
const { IdempotencyRecord } = require('../models');
const clock = require('../utils/clock');

const TTL_MS = 24 * 60 * 60 * 1000;
const STUCK_MS = 2 * 60 * 1000;
const KEY_PATTERN = /^[A-Za-z0-9_\-:.]{8,200}$/;

const hashBody = (body) => crypto.createHash('sha256').update(JSON.stringify(body ?? {})).digest('hex');

function idempotency() {
  return async (req, res, next) => {
    const key = req.get('Idempotency-Key');
    if (!key || !['POST', 'PATCH', 'PUT', 'DELETE'].includes(req.method)) return next();
    if (!KEY_PATTERN.test(key)) {
      return res.status(400).json({ error: { code: 'BAD_IDEMPOTENCY_KEY', message: 'Idempotency-Key must be 8-200 letters, digits, dashes, dots, colons or underscores' } });
    }
    const scope = `${req.method} ${req.originalUrl.split('?')[0]}`.slice(0, 200);
    const requestHash = hashBody(req.body);

    try {
      await IdempotencyRecord.create({ key, scope, requestHash, user: req.user?._id, expiresAt: new Date(clock.now().getTime() + TTL_MS) });
    } catch (err) {
      if (err.code !== 11000) return next(err);
      const saved = await IdempotencyRecord.findOne({ key, scope }).lean();
      if (!saved) return next(); // expired between the two calls
      if (saved.requestHash !== requestHash) {
        return res.status(422).json({ error: { code: 'IDEMPOTENCY_KEY_REUSED', message: 'This Idempotency-Key was already used with a different request' } });
      }
      if (saved.state !== 'done' && clock.now() - new Date(saved.createdAt) > STUCK_MS) {
        // The first attempt died (server restart) without an answer: let this one run.
        await IdempotencyRecord.deleteOne({ _id: saved._id, state: 'in_progress' });
        return idempotency()(req, res, next);
      }
      if (saved.state !== 'done') {
        return res.status(409).json({ error: { code: 'REQUEST_IN_PROGRESS', message: 'The first request with this key is still being processed' } });
      }
      res.set('Idempotent-Replayed', 'true');
      return res.status(saved.statusCode).json(saved.body);
    }

    // Stored as plain JSON (what the client actually received, virtuals and
    // all), not as the Mongoose document.
    // Save the answer before it goes out, so a retry that races the response
    // still finds it.
    const send = res.json.bind(res);
    res.json = (body) => {
      const ok = res.statusCode >= 200 && res.statusCode < 300;
      const write = ok
        ? IdempotencyRecord.updateOne({ key, scope }, { $set: { state: 'done', statusCode: res.statusCode, body: JSON.parse(JSON.stringify(body ?? null)) } })
        : IdempotencyRecord.deleteOne({ key, scope, state: 'in_progress' });
      write.exec().catch((e) => console.error('[idempotency] could not save result:', e.message)).finally(() => send(body));
      return res;
    };
    return next();
  };
}

module.exports = { idempotency, hashBody };
