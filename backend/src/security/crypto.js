// Encryption for secrets we must store (marketplace tokens, API keys, the
// Tally Bridge pairing secret) and hashing for one-time tokens.
//
// AES-256-GCM: each value gets a fresh random IV and an auth tag, so a value
// that was tampered with in the database fails to decrypt instead of
// returning garbage. The key comes from ENCRYPTION_KEY and never touches the
// database or the frontend. Losing the key means re-connecting integrations,
// so back it up with the other production secrets.

const crypto = require('crypto');
const env = require('../config/env');

const VERSION = 'v1';

function loadKey() {
  const raw = env.encryptionKey;
  if (!raw) {
    // Local development and tests get a fixed key so the feature works out of
    // the box. A live server must set its own.
    if (env.isLive) throw new Error('ENCRYPTION_KEY is not set - cannot store secrets');
    return crypto.createHash('sha256').update('stockflow-local-development-key').digest();
  }
  const key = /^[0-9a-f]{64}$/i.test(raw) ? Buffer.from(raw, 'hex') : Buffer.from(raw, 'base64');
  if (key.length !== 32) throw new Error('ENCRYPTION_KEY must be 32 bytes (64 hex characters or base64)');
  return key;
}

function encrypt(plainText) {
  if (plainText === undefined || plainText === null || plainText === '') return '';
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', loadKey(), iv);
  const data = Buffer.concat([cipher.update(String(plainText), 'utf8'), cipher.final()]);
  return [VERSION, iv.toString('base64'), cipher.getAuthTag().toString('base64'), data.toString('base64')].join(':');
}

function decrypt(payload) {
  if (!payload) return '';
  const [version, iv, tag, data] = String(payload).split(':');
  if (version !== VERSION || !iv || !tag || !data) throw new Error('Unrecognised encrypted value');
  const decipher = crypto.createDecipheriv('aes-256-gcm', loadKey(), Buffer.from(iv, 'base64'));
  decipher.setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(data, 'base64')), decipher.final()]).toString('utf8');
}

// Encrypts every value of a flat object, e.g. { accessToken, refreshToken }.
const encryptFields = (obj = {}) => Object.fromEntries(Object.entries(obj).map(([k, v]) => [k, encrypt(v)]));
const decryptFields = (obj = {}) => Object.fromEntries(Object.entries(obj).map(([k, v]) => [k, decrypt(v)]));

// Shows the last 4 characters only, for settings screens ("•••• 9f3a").
const mask = (value) => (value ? `•••• ${String(value).slice(-4)}` : '');

// One-time tokens (password reset, bridge pairing): the user gets the random
// token, the database only keeps its SHA-256, so a database leak can't be
// used to reset anyone's password.
const randomToken = (bytes = 32) => crypto.randomBytes(bytes).toString('base64url');
const sha256 = (value) => crypto.createHash('sha256').update(String(value)).digest('hex');

// A stable secret for one purpose (e.g. the simulated shop's webhook
// signing key of one connection), derived from ENCRYPTION_KEY so nothing
// extra has to be stored and it changes if the key is rotated.
const deriveSecret = (purpose) => crypto.createHmac('sha256', loadKey()).update(String(purpose)).digest('base64url');

function safeEqual(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

module.exports = { encrypt, decrypt, encryptFields, decryptFields, mask, randomToken, sha256, safeEqual, deriveSecret };
