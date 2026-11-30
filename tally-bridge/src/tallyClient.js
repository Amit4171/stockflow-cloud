// Talks to TallyPrime on this PC: Tally's XML-over-HTTP server (port 9000
// unless changed in F1 > Settings > Connectivity).

const http = require('http');
const xml = require('./xml');

class TallyUnreachable extends Error {
  constructor(message) {
    super(message);
    this.name = 'TallyUnreachable';
  }
}

function createTallyClient({ url = 'http://127.0.0.1:9000', timeoutMs = 30000 } = {}) {
  const target = new URL(url);

  function request(body, { method = 'POST', timeout = timeoutMs } = {}) {
    return new Promise((resolve, reject) => {
      const payload = body ? Buffer.from(body, 'utf8') : null;
      const req = http.request({
        hostname: target.hostname,
        port: target.port || 9000,
        path: '/',
        method,
        headers: payload ? { 'Content-Type': 'text/xml; charset=utf-8', 'Content-Length': payload.length } : {},
        timeout,
      }, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const raw = Buffer.concat(chunks);
          // Tally answers UTF-16 when the request asked for it; we send UTF-8
          // and normally get UTF-8 back, but be tolerant.
          const text = raw[0] === 0xff && raw[1] === 0xfe ? raw.toString('utf16le') : raw.toString('utf8');
          resolve(text.replace(/^\uFEFF/, ''));
        });
      });
      req.on('timeout', () => req.destroy(new TallyUnreachable(`Tally did not answer within ${Math.round(timeout / 1000)} s`)));
      req.on('error', (err) => {
        if (err instanceof TallyUnreachable) return reject(err);
        reject(new TallyUnreachable(err.code === 'ECONNREFUSED'
          ? `Nothing is answering at ${url}. Is TallyPrime open, with "TallyPrime acts as Server" on port ${target.port || 9000}?`
          : `Could not reach Tally at ${url}: ${err.message}`));
      });
      if (payload) req.write(payload);
      req.end();
    });
  }

  // Tally answers a plain GET with "TallyPrime Server is Running".
  async function ping() {
    const text = await request(null, { method: 'GET', timeout: 5000 });
    if (!/running/i.test(text)) throw new TallyUnreachable('Something answered on the Tally port, but it is not TallyPrime');
    return { product: /simulator/i.test(text) ? 'StockFlow Tally Simulator' : 'TallyPrime' };
  }

  const companies = async () => xml.parseCompanies(await request(xml.companiesRequest()));
  const godowns = async (company) => xml.parseGodowns(await request(xml.godownsRequest(company)));
  const stockItems = async (company) => xml.parseStockItems(await request(xml.stockItemsRequest(company)));
  // Returns Tally's raw answer; the cloud decides whether it worked.
  const postVoucher = (envelope) => request(envelope);

  return { ping, companies, godowns, stockItems, postVoucher, request };
}

module.exports = { createTallyClient, TallyUnreachable };
