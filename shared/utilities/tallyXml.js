// TallyPrime XML: building requests and reading replies.
//
// Shared by the cloud (which builds the vouchers it wants posted) and the
// Tally Bridge (which forwards them to Tally on the local PC and reads the
// answers), so both sides agree on one format. No dependencies - the bridge
// runs on a customer's Windows PC and should install with nothing but Node.
//
// Formats follow Tally's XML integration guide: an ENVELOPE with an Import
// Data request for vouchers, Export Collection requests with inline TDL for
// masters, and the RESPONSE block (CREATED / ALTERED / ERRORS / LINEERROR).
//
// Two things learned from people who integrate with Tally for a living:
//  - Every voucher gets a REMOTEID. Sending the same REMOTEID again alters
//    that voucher instead of creating a second one, which is what makes a
//    retried posting safe.
//  - A reply can carry a LINEERROR while every counter says 0, so "no errors
//    counted" is not success. Success = something created or altered and no
//    line errors.

const TALLY_DEFAULT_GODOWN = 'Main Location';

const escapeXml = (value) => String(value ?? '')
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')
  .replace(/'/g, '&apos;')
  // XML 1.0 can't carry most control characters.
  .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');

const decodeXml = (value) => String(value ?? '')
  .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCharCode(parseInt(h, 16)))
  .replace(/&#(\d+);/g, (_, d) => String.fromCharCode(Number(d)))
  .replace(/&lt;/g, '<')
  .replace(/&gt;/g, '>')
  .replace(/&quot;/g, '"')
  .replace(/&apos;/g, "'")
  .replace(/&amp;/g, '&')
  // Tally puts \u0004 in front of built-in names ("\u0004 Primary").
  .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
  .trim();

// Tally dates are YYYYMMDD. Our users are in India, so the day is the Indian
// calendar day, whatever timezone the server runs in.
function tallyDate(date) {
  const ist = new Date(new Date(date).getTime() + 5.5 * 3600 * 1000);
  return ist.toISOString().slice(0, 10).replace(/-/g, '');
}

const round = (n, places = 4) => {
  const f = 10 ** places;
  return Math.round(Number(n) * f) / f;
};
const fixed2 = (n) => round(n, 2).toFixed(2);

// "1,200.50 Nos" / " -5 Nos" / "120" -> number. Unknown text -> null.
function parseQuantity(text) {
  if (text === undefined || text === null) return null;
  const m = String(text).replace(/,/g, '').match(/-?\d+(\.\d+)?/);
  return m ? Number(m[0]) : null;
}

// "Nos" from " 120 Nos" or "250.00/Nos".
function parseUnit(text) {
  const m = String(text || '').match(/(?:\d\s+|\/)([A-Za-z][\w.-]*)\s*$/);
  return m ? m[1] : '';
}

// StockFlow and Tally name the same unit differently ("pcs" vs "Nos").
// Quantities are posted one-for-one, so a mapping is only safe when both
// sides count in the same unit. Unknown units only match themselves.
const UNIT_GROUPS = [
  ['pcs', 'pc', 'nos', 'no', 'no.', 'nos.', 'number', 'numbers', 'piece', 'pieces', 'unit', 'units', 'ea', 'each'],
  ['kg', 'kgs', 'kilogram', 'kilograms', 'kilo'],
  ['g', 'gm', 'gms', 'gram', 'grams'],
  ['l', 'ltr', 'ltrs', 'litre', 'litres', 'liter', 'liters'],
  ['ml', 'millilitre', 'milliliter'],
  ['m', 'mtr', 'mtrs', 'metre', 'metres', 'meter', 'meters'],
  ['box', 'boxes', 'bx'],
  ['set', 'sets'],
  ['pair', 'pairs', 'pr'],
  ['dozen', 'doz', 'dz'],
];
const UNIT_KEY = new Map(UNIT_GROUPS.flatMap((g) => g.map((u) => [u, g[0]])));
function unitKey(unit) {
  const u = String(unit || '').trim().toLowerCase();
  return UNIT_KEY.get(u) || u;
}
// True when either side is unknown (nothing to compare) or both mean the same.
function sameUnit(a, b) {
  if (!a || !b) return true;
  return unitKey(a) === unitKey(b);
}

// ------------------------------------------------------------------ vouchers

// Inward entries are "deemed positive" in Tally and carry a negative amount
// (a debit); outward entries the opposite. Quantities are always written
// positive with the unit after them.
function inventoryEntry(tag, { item, godown, quantity, rate = 0, unit }) {
  const inward = quantity > 0;
  const q = Math.abs(round(quantity));
  const amount = round(q * rate, 2);
  const qty = `${q} ${unit}`.trim();
  const signed = fixed2(inward ? -amount : amount);
  return [
    `<${tag}>`,
    `<STOCKITEMNAME>${escapeXml(item)}</STOCKITEMNAME>`,
    `<ISDEEMEDPOSITIVE>${inward ? 'Yes' : 'No'}</ISDEEMEDPOSITIVE>`,
    `<RATE>${fixed2(rate)}/${escapeXml(unit)}</RATE>`,
    `<AMOUNT>${signed}</AMOUNT>`,
    `<ACTUALQTY>${escapeXml(qty)}</ACTUALQTY>`,
    `<BILLEDQTY>${escapeXml(qty)}</BILLEDQTY>`,
    '<BATCHALLOCATIONS.LIST>',
    `<GODOWNNAME>${escapeXml(godown || TALLY_DEFAULT_GODOWN)}</GODOWNNAME>`,
    '<BATCHNAME>Primary Batch</BATCHNAME>',
    `<AMOUNT>${signed}</AMOUNT>`,
    `<ACTUALQTY>${escapeXml(qty)}</ACTUALQTY>`,
    `<BILLEDQTY>${escapeXml(qty)}</BILLEDQTY>`,
    '</BATCHALLOCATIONS.LIST>',
    `</${tag}>`,
  ].join('');
}

// One voucher. `journal` vouchers (Stock Journal) list stock coming in and
// going out separately; the others (Receipt Note, Delivery Note, Rejections
// In) use one inventory list.
function buildVoucher({ remoteId, voucherType, date, number, narration, journal = false, entries }) {
  if (!remoteId) throw new Error('A voucher needs a REMOTEID so a resend can never duplicate it');
  if (!entries?.length) throw new Error('A voucher needs at least one stock line');
  const lines = entries.map((e) => {
    if (journal) return inventoryEntry(e.quantity > 0 ? 'INVENTORYENTRIESIN.LIST' : 'INVENTORYENTRIESOUT.LIST', e);
    return inventoryEntry('ALLINVENTORYENTRIES.LIST', e);
  });
  return [
    `<VOUCHER REMOTEID="${escapeXml(remoteId)}" VCHTYPE="${escapeXml(voucherType)}" ACTION="Create">`,
    `<DATE>${tallyDate(date)}</DATE>`,
    `<VOUCHERTYPENAME>${escapeXml(voucherType)}</VOUCHERTYPENAME>`,
    number ? `<VOUCHERNUMBER>${escapeXml(number)}</VOUCHERNUMBER>` : '',
    narration ? `<NARRATION>${escapeXml(narration)}</NARRATION>` : '',
    ...lines,
    '</VOUCHER>',
  ].join('');
}

function importEnvelope(company, vouchers) {
  const list = Array.isArray(vouchers) ? vouchers : [vouchers];
  return [
    '<ENVELOPE><HEADER><TALLYREQUEST>Import Data</TALLYREQUEST></HEADER><BODY><IMPORTDATA>',
    '<REQUESTDESC><REPORTNAME>Vouchers</REPORTNAME>',
    company ? `<STATICVARIABLES><SVCURRENTCOMPANY>${escapeXml(company)}</SVCURRENTCOMPANY></STATICVARIABLES>` : '',
    '</REQUESTDESC><REQUESTDATA>',
    ...list.map((v) => `<TALLYMESSAGE xmlns:UDF="TallyUDF">${v}</TALLYMESSAGE>`),
    '</REQUESTDATA></IMPORTDATA></BODY></ENVELOPE>',
  ].join('');
}

const tagValue = (xml, tag) => {
  const m = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, 'i').exec(xml);
  return m ? decodeXml(m[1]) : undefined;
};
const tagValues = (xml, tag) => [...String(xml).matchAll(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, 'gi'))].map((m) => decodeXml(m[1]));
const num = (v) => (v === undefined || v === '' ? 0 : Number(v) || 0);

// Reads Tally's answer to an import.
function parseImportResponse(xml) {
  const text = String(xml || '');
  const result = {
    created: num(tagValue(text, 'CREATED')),
    altered: num(tagValue(text, 'ALTERED')),
    errors: num(tagValue(text, 'ERRORS')),
    exceptions: num(tagValue(text, 'EXCEPTIONS')),
    lastVchId: tagValue(text, 'LASTVCHID') || undefined,
    lineErrors: tagValues(text, 'LINEERROR').filter(Boolean),
  };
  const counted = /<(CREATED|ALTERED|ERRORS)>/i.test(text);
  result.ok = counted && result.created + result.altered > 0 && !result.lineErrors.length && !result.errors && !result.exceptions;
  if (!result.ok) {
    result.message = result.lineErrors[0]
      || (counted ? 'Tally did not create the voucher' : 'Tally sent an answer we could not read');
  }
  return result;
}

// ------------------------------------------------------------------ exports

function exportCollection({ id, type, fields, company, childOf }) {
  return [
    `<ENVELOPE><HEADER><VERSION>1</VERSION><TALLYREQUEST>Export</TALLYREQUEST><TYPE>Collection</TYPE><ID>${escapeXml(id)}</ID></HEADER>`,
    '<BODY><DESC><STATICVARIABLES>',
    company ? `<SVCURRENTCOMPANY>${escapeXml(company)}</SVCURRENTCOMPANY>` : '',
    '<SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT></STATICVARIABLES>',
    `<TDL><TDLMESSAGE><COLLECTION NAME="${escapeXml(id)}" ISMODIFY="No"><TYPE>${escapeXml(type)}</TYPE>`,
    childOf ? `<CHILDOF>${escapeXml(childOf)}</CHILDOF>` : '',
    ...fields.map((f) => `<NATIVEMETHOD>${escapeXml(f)}</NATIVEMETHOD>`),
    '</COLLECTION></TDLMESSAGE></TDL></DESC></BODY></ENVELOPE>',
  ].join('');
}

const companiesRequest = () => exportCollection({ id: 'SFCompanies', type: 'Company', fields: ['Name', 'StartingFrom', 'BooksFrom'] });
const godownsRequest = (company) => exportCollection({ id: 'SFGodowns', type: 'Godown', fields: ['Name', 'Parent'], company });
// Company-wide closing quantity per item. (Godown-wise balances need report
// TDL that should be verified against a real TallyPrime first; see
// docs/integrations/tally.md.)
const stockItemsRequest = (company) => exportCollection({
  id: 'SFStockItems', type: 'StockItem', fields: ['Name', 'Parent', 'BaseUnits', 'ClosingBalance', 'ClosingRate'], company,
});

// <STOCKITEM NAME="Brass Rod"> ... </STOCKITEM> -> [{ name, parent, baseUnits, ... }]
function parseCollection(xml, objectTag) {
  const out = [];
  // Either <TAG NAME="x"/> or <TAG ...>...</TAG>.
  const re = new RegExp(`<${objectTag}\\b([^>]*?)(?:/>|>([\\s\\S]*?)</${objectTag}>)`, 'gi');
  for (const m of String(xml || '').matchAll(re)) {
    const attrName = /\bNAME="([^"]*)"/i.exec(m[1]);
    const body = m[2] || '';
    const obj = { name: attrName ? decodeXml(attrName[1]) : tagValue(body, 'NAME') };
    for (const field of body.matchAll(/<([A-Z][A-Z0-9.]*)(?:\s[^>]*)?>([^<]*)<\/\1>/g)) {
      const key = field[1].toLowerCase();
      if (key !== 'name' && obj[key] === undefined) obj[key] = decodeXml(field[2]);
    }
    if (obj.name) out.push(obj);
  }
  return out;
}

const parseCompanies = (xml) => parseCollection(xml, 'COMPANY').map((c) => c.name);
const parseGodowns = (xml) => parseCollection(xml, 'GODOWN').map((g) => g.name);
const parseStockItems = (xml) => parseCollection(xml, 'STOCKITEM').map((s) => ({
  name: s.name,
  group: s.parent || '',
  baseUnit: s.baseunits || parseUnit(s.closingbalance) || '',
  quantity: parseQuantity(s.closingbalance) ?? 0,
  rate: parseQuantity(s.closingrate) ?? 0,
}));

// The vouchers inside an import envelope - used by the Tally simulator so the
// bridge can be tested end to end without a real TallyPrime.
function parseVouchers(xml) {
  return [...String(xml || '').matchAll(/<VOUCHER\b([^>]*)>([\s\S]*?)<\/VOUCHER>/gi)].map((m) => {
    const attr = (name) => decodeXml((new RegExp(`\\b${name}="([^"]*)"`, 'i').exec(m[1]) || [])[1]);
    const body = m[2];
    const entries = [...body.matchAll(/<(ALLINVENTORYENTRIES\.LIST|INVENTORYENTRIESIN\.LIST|INVENTORYENTRIESOUT\.LIST)>([\s\S]*?)<\/\1>/gi)].map((e) => {
      const inward = tagValue(e[2], 'ISDEEMEDPOSITIVE') === 'Yes';
      const qty = parseQuantity(tagValue(e[2], 'ACTUALQTY')) || 0;
      return { item: tagValue(e[2], 'STOCKITEMNAME'), godown: tagValue(e[2], 'GODOWNNAME'), quantity: inward ? qty : -qty, unit: parseUnit(tagValue(e[2], 'ACTUALQTY')) };
    });
    return { remoteId: attr('REMOTEID'), voucherType: attr('VCHTYPE') || tagValue(body, 'VOUCHERTYPENAME'), action: attr('ACTION'), date: tagValue(body, 'DATE'), number: tagValue(body, 'VOUCHERNUMBER'), entries };
  });
}

module.exports = {
  TALLY_DEFAULT_GODOWN,
  escapeXml,
  decodeXml,
  tallyDate,
  parseQuantity,
  parseUnit,
  sameUnit,
  buildVoucher,
  importEnvelope,
  parseImportResponse,
  exportCollection,
  companiesRequest,
  godownsRequest,
  stockItemsRequest,
  parseCollection,
  parseCompanies,
  parseGodowns,
  parseStockItems,
  parseVouchers,
};
