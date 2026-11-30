// A stand-in for TallyPrime's XML server, for tests and demos on machines
// without Tally. It answers the same requests the bridge sends, with the same
// shapes Tally uses, and keeps vouchers by REMOTEID the way Tally does
// (sending one again alters it instead of creating a second).
//
// It is deliberately strict where Tally is strict: unknown company, stock
// item, godown or voucher type gives a LINEERROR. It is NOT a full Tally -
// no accounting, no GST, no batches - and passing against it is not proof the
// real thing will accept a voucher. See docs/integrations/tally.md.

const http = require('http');
const xml = require('./xml');

const DEFAULT_VOUCHER_TYPES = ['Receipt Note', 'Delivery Note', 'Rejections In', 'Rejections Out', 'Stock Journal', 'Physical Stock', 'Material In', 'Material Out'];

function createSimulator({ companies = {}, voucherTypes = DEFAULT_VOUCHER_TYPES } = {}) {
  // companies: { 'Acme Pvt Ltd': { godowns: ['Main Location'], items: { 'Brass Rod': { unit: 'Nos', group: 'Raw', opening: 10, rate: 50 } } } }
  const data = new Map(Object.entries(companies).map(([name, c]) => [name, {
    godowns: new Set(c.godowns?.length ? c.godowns : ['Main Location']),
    items: new Map(Object.entries(c.items || {})),
    vouchers: new Map(), // remoteId -> voucher
  }]));
  const log = [];
  let nextId = 1000;
  const faults = { down: false, failNext: 0, slowMs: 0, garbageNext: 0 };

  const company = (name) => data.get(name) || null;
  const currentCompany = (body) => xml.decodeXml((/<SVCURRENTCOMPANY>([\s\S]*?)<\/SVCURRENTCOMPANY>/i.exec(body) || [])[1] || '') || [...data.keys()][0];

  function closing(c, itemName) {
    const item = c.items.get(itemName);
    let qty = Number(item?.opening || 0);
    for (const v of c.vouchers.values()) for (const e of v.entries) if (e.item === itemName) qty += e.quantity;
    return Math.round(qty * 1000) / 1000;
  }

  const envelope = (inner) => `<ENVELOPE><HEADER><VERSION>1</VERSION><STATUS>1</STATUS></HEADER><BODY><DESC></DESC><DATA><COLLECTION>${inner}</COLLECTION></DATA></BODY></ENVELOPE>`;

  function exportAnswer(body) {
    const id = (/<ID>([\s\S]*?)<\/ID>/i.exec(body) || [])[1];
    if (id === 'SFCompanies') return envelope([...data.keys()].map((n) => `<COMPANY NAME="${xml.escapeXml(n)}"><NAME>${xml.escapeXml(n)}</NAME></COMPANY>`).join(''));
    const c = company(currentCompany(body));
    if (!c) return '<ENVELOPE><HEADER><VERSION>1</VERSION><STATUS>0</STATUS></HEADER><BODY><DATA><LINEERROR>Could not set \'SVCurrentCompany\' to the requested company</LINEERROR></DATA></BODY></ENVELOPE>';
    if (id === 'SFGodowns') return envelope([...c.godowns].map((g) => `<GODOWN NAME="${xml.escapeXml(g)}"><PARENT TYPE="String">&#4; Primary</PARENT></GODOWN>`).join(''));
    if (id === 'SFStockItems') {
      return envelope([...c.items.entries()].map(([name, i]) => `<STOCKITEM NAME="${xml.escapeXml(name)}" RESERVEDNAME=""><PARENT TYPE="String">${xml.escapeXml(i.group || '')}</PARENT><BASEUNITS TYPE="String">${xml.escapeXml(i.unit || 'Nos')}</BASEUNITS><CLOSINGBALANCE TYPE="Quantity"> ${closing(c, name)} ${xml.escapeXml(i.unit || 'Nos')}</CLOSINGBALANCE><CLOSINGRATE TYPE="Rate">${Number(i.rate || 0).toFixed(2)}/${xml.escapeXml(i.unit || 'Nos')}</CLOSINGRATE></STOCKITEM>`).join(''));
    }
    return envelope('');
  }

  const response = ({ created = 0, altered = 0, errors = 0, lastVchId = 0, lineErrors = [] }) => `<RESPONSE><CREATED>${created}</CREATED><ALTERED>${altered}</ALTERED><DELETED>0</DELETED><LASTVCHID>${lastVchId}</LASTVCHID><LASTMID>0</LASTMID><COMBINED>0</COMBINED><IGNORED>0</IGNORED><ERRORS>${errors}</ERRORS><CANCELLED>0</CANCELLED><EXCEPTIONS>0</EXCEPTIONS>${lineErrors.map((e) => `<LINEERROR>${xml.escapeXml(e)}</LINEERROR>`).join('')}</RESPONSE>`;

  function importAnswer(body) {
    const name = currentCompany(body);
    const c = company(name);
    if (!c) return response({ errors: 1, lineErrors: [`Could not set 'SVCurrentCompany' to '${name}'`] });
    let created = 0;
    let altered = 0;
    let lastVchId = 0;
    const lineErrors = [];
    for (const v of xml.parseVouchers(body)) {
      const problems = [];
      if (!v.remoteId) problems.push('Voucher has no REMOTEID');
      if (!voucherTypes.includes(v.voucherType)) problems.push(`Voucher Type '${v.voucherType}' does not exist!`);
      for (const e of v.entries) {
        if (!c.items.has(e.item)) problems.push(`Stock Item '${e.item}' does not exist!`);
        if (e.godown && !c.godowns.has(e.godown)) problems.push(`Godown '${e.godown}' does not exist!`);
      }
      if (problems.length) {
        lineErrors.push(...problems);
        continue;
      }
      const existing = c.vouchers.get(v.remoteId);
      const id = existing?.id || (nextId += 1);
      c.vouchers.set(v.remoteId, { ...v, id });
      if (existing) altered += 1;
      else created += 1;
      lastVchId = id;
    }
    return response({ created, altered, errors: lineErrors.length ? 1 : 0, lastVchId, lineErrors });
  }

  function handle(req, res) {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      const reply = (text) => {
        res.writeHead(200, { 'Content-Type': 'text/xml; charset=utf-8' });
        res.end(text);
      };
      if (faults.down) {
        req.socket.destroy();
        return;
      }
      const go = () => {
        if (req.method === 'GET') return reply('<RESPONSE>TallyPrime Server is Running (StockFlow Tally Simulator)</RESPONSE>');
        const kind = /<TALLYREQUEST>\s*Import/i.test(body) ? 'import' : 'export';
        log.push({ kind, body, at: new Date() });
        if (kind === 'import' && faults.garbageNext > 0) {
          faults.garbageNext -= 1;
          return reply('<html>Tally is busy</html>');
        }
        if (kind === 'import' && faults.failNext > 0) {
          faults.failNext -= 1;
          // The awkward case from the field: a line error with zero counters.
          return reply(response({ lineErrors: ['Voucher totals do not match!'] }));
        }
        return reply(kind === 'import' ? importAnswer(body) : exportAnswer(body));
      };
      if (faults.slowMs) setTimeout(go, faults.slowMs);
      else go();
    });
  }

  const server = http.createServer(handle);
  return {
    server,
    faults,
    log,
    data,
    closing: (companyName, item) => closing(company(companyName), item),
    vouchers: (companyName) => [...(company(companyName)?.vouchers.values() || [])],
    addItem: (companyName, name, item) => company(companyName).items.set(name, item),
    listen: (port = 0, host = '127.0.0.1') => new Promise((resolve) => server.listen(port, host, () => resolve(server.address().port))),
    close: () => new Promise((resolve) => {
      server.closeAllConnections?.();
      server.close(() => resolve());
    }),
  };
}

module.exports = { createSimulator, DEFAULT_VOUCHER_TYPES };
