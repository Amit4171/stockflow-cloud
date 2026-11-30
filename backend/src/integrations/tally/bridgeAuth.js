// Who is calling the bridge API: a Tally Bridge with its token, never a
// person. Kept apart from user logins on purpose - a bridge token can only
// sync stock for its one connection, and revoking it (or pairing a new PC)
// stops it on the very next call.
//
//   Authorization: Bridge sfb_...

const { IntegrationConnection, Tenant } = require('../../models');
const { sha256 } = require('../../security/crypto');
const { runAsSystem, withTenant } = require('../../security/tenantContext');
const AppError = require('../../utils/AppError');

function readBridgeToken(req) {
  const [scheme, token] = (req.headers.authorization || '').split(' ');
  if (scheme === 'Bridge' && token) return token;
  return req.headers['x-bridge-token'] || null;
}

async function bridgeAuth(req, _res, next) {
  const token = readBridgeToken(req);
  if (!token || !String(token).startsWith('sfb_')) throw AppError.unauthorized('Bridge token missing');
  const conn = await runAsSystem(() => IntegrationConnection.findOne({ 'bridge.tokenHash': sha256(token), provider: 'tally' }));
  if (!conn) throw AppError.unauthorized('This bridge is not paired any more. Pair it again with a new code from StockFlow.');
  const tenant = await runAsSystem(() => Tenant.findById(conn.tenant).select('active').lean());
  if (!tenant || tenant.active === false) throw AppError.forbidden('This company account is suspended', 'TENANT_SUSPENDED');
  if (!conn.enabled) throw AppError.forbidden('This Tally connection is switched off in StockFlow', 'CONNECTION_DISABLED');
  // Not req.connection: in Node that is an alias for req.socket.
  req.integration = conn;
  withTenant(conn.tenant, () => next());
}

module.exports = { bridgeAuth, readBridgeToken };
