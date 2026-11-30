// Calls to StockFlow Cloud's bridge API (/api/tally-bridge/...). Uses the
// fetch built into Node 18+, so the bridge installs with no packages.

class CloudError extends Error {
  constructor(message, status, code) {
    super(message);
    this.name = 'CloudError';
    this.status = status;
    this.code = code;
  }
}

function createCloudClient({ serverUrl, token, timeoutMs = 60000, version = '1.0.0' }) {
  async function call(path, body, { auth = true } = {}) {
    let res;
    try {
      res = await fetch(`${serverUrl}/api/tally-bridge${path}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': `StockFlow-Tally-Bridge/${version}`,
          ...(auth ? { Authorization: `Bridge ${token}` } : {}),
        },
        body: JSON.stringify(body || {}),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      throw new CloudError(`Could not reach StockFlow at ${serverUrl}: ${err.cause?.code || err.message}`, 0, 'NETWORK');
    }
    let json = null;
    try {
      json = await res.json();
    } catch {
      json = null;
    }
    if (!res.ok) throw new CloudError(json?.error?.message || `StockFlow answered ${res.status}`, res.status, json?.error?.code);
    return json?.data;
  }

  return {
    pair: (code, info) => call('/pair', { code, ...info }, { auth: false }),
    heartbeat: (report) => call('/heartbeat', report),
    masters: (payload) => call('/masters', payload),
    stock: (payload) => call('/stock', payload),
    lease: (limit) => call('/postings/lease', { limit }),
    result: (id, payload) => call(`/postings/${id}/result`, payload),
    log: (level, message) => call('/log', { level, message }),
  };
}

module.exports = { createCloudClient, CloudError };
