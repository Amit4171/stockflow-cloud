// Reads CSV and Excel (.xlsx) files into plain rows of text, and writes simple
// ones back (import templates, error reports).
//
// Why not a library: the popular npm spreadsheet packages are either very
// large or have open security advisories, and all we need is "first sheet,
// cell values as text". An .xlsx file is a ZIP of XML files; Node's zlib can
// inflate it. Formulas are never evaluated - we read the cached value Excel
// saved, so a file can't make the server compute anything.
//
// Limits protect the server from hostile files: a cap on unpacked size (ZIP
// bombs), on rows and on columns.

const zlib = require('zlib');
const AppError = require('./AppError');

const MAX_ROWS = 20000;
const MAX_COLS = 60;
const MAX_UNPACKED = 60 * 1024 * 1024;

// ---------------------------------------------------------------- CSV

// Picks the delimiter that splits the first line into the most columns.
// Indian Excel exports are usually commas; European ones use semicolons.
function detectDelimiter(text) {
  const firstLine = text.split(/\r?\n/, 1)[0] || '';
  let best = ',';
  let bestCount = 0;
  for (const d of [',', ';', '\t', '|']) {
    const count = firstLine.split(d).length;
    if (count > bestCount) { best = d; bestCount = count; }
  }
  return best;
}

// RFC 4180 parser: quoted fields, "" inside quotes, CRLF or LF, a BOM.
function parseCsv(input) {
  let text = Buffer.isBuffer(input) ? input.toString('utf8') : String(input);
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const delimiter = detectDelimiter(text);
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;

  const endField = () => { row.push(field); field = ''; };
  const endRow = () => {
    endField();
    if (row.length > MAX_COLS) throw AppError.badRequest(`Too many columns (more than ${MAX_COLS})`, 'FILE_TOO_WIDE');
    rows.push(row);
    row = [];
    if (rows.length > MAX_ROWS + 1) throw AppError.badRequest(`Too many rows. The limit is ${MAX_ROWS.toLocaleString('en-IN')} per file.`, 'FILE_TOO_LONG');
  };

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i += 1; } else quoted = false;
      } else field += ch;
    } else if (ch === '"' && field === '') quoted = true;
    else if (ch === delimiter) endField();
    else if (ch === '\n') endRow();
    else if (ch === '\r') { if (text[i + 1] !== '\n') endRow(); }
    else field += ch;
  }
  if (field !== '' || row.length) endRow();
  return rows;
}

// Rows with at least one non-blank cell, each with its line number in the
// file (1-based), so error messages can say "line 14".
const withLineNumbers = (rows) => rows
  .map((cells, i) => ({ line: i + 1, cells: cells.map((c) => String(c ?? '').trim()) }))
  .filter((r) => r.cells.some((c) => c !== ''));

// ---------------------------------------------------------------- ZIP

function unzip(buffer) {
  // End of central directory: last 22+ bytes, signature 0x06054b50.
  let eocd = -1;
  for (let i = buffer.length - 22; i >= Math.max(0, buffer.length - 65557); i -= 1) {
    if (buffer.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw AppError.badRequest('This Excel file is damaged or not a real .xlsx file', 'FILE_TYPE');
  const count = buffer.readUInt16LE(eocd + 10);
  let p = buffer.readUInt32LE(eocd + 16);
  const files = new Map();
  let unpacked = 0;

  for (let n = 0; n < count; n += 1) {
    if (p + 46 > buffer.length || buffer.readUInt32LE(p) !== 0x02014b50) throw AppError.badRequest('This Excel file is damaged', 'FILE_TYPE');
    const method = buffer.readUInt16LE(p + 10);
    const compressed = buffer.readUInt32LE(p + 20);
    const size = buffer.readUInt32LE(p + 24);
    const nameLen = buffer.readUInt16LE(p + 28);
    const extraLen = buffer.readUInt16LE(p + 30);
    const commentLen = buffer.readUInt16LE(p + 32);
    const local = buffer.readUInt32LE(p + 42);
    const name = buffer.toString('utf8', p + 46, p + 46 + nameLen);
    p += 46 + nameLen + extraLen + commentLen;

    // Only the XML parts we read are unpacked; images and the like are skipped.
    if (!/^(xl\/workbook\.xml|xl\/_rels\/workbook\.xml\.rels|xl\/sharedStrings\.xml|xl\/worksheets\/[^/]+\.xml)$/.test(name)) continue;
    unpacked += size;
    if (unpacked > MAX_UNPACKED) throw AppError.badRequest('This Excel file unpacks to more data than we accept', 'FILE_TOO_LARGE');

    if (buffer.readUInt32LE(local) !== 0x04034b50) throw AppError.badRequest('This Excel file is damaged', 'FILE_TYPE');
    const start = local + 30 + buffer.readUInt16LE(local + 26) + buffer.readUInt16LE(local + 28);
    const raw = buffer.subarray(start, start + compressed);
    let data;
    if (method === 0) data = raw;
    else if (method === 8) data = zlib.inflateRawSync(raw, { maxOutputLength: Math.max(size, 1) + 1024 });
    else throw AppError.badRequest('This Excel file uses a compression we do not support', 'FILE_TYPE');
    files.set(name, data.toString('utf8'));
  }
  return files;
}

// ---------------------------------------------------------------- XLSX

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const decodeXml = (s) => s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e) => {
  if (e[0] === '#') return String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1)));
  return ENTITIES[e] ?? m;
});
const attr = (tag, name) => (tag.match(new RegExp(`\\s${name}="([^"]*)"`)) || [])[1];
const textOf = (xml) => [...xml.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((m) => decodeXml(m[1])).join('');

function colIndex(ref) {
  const letters = (ref.match(/^[A-Z]+/) || ['A'])[0];
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

function firstSheetPath(files) {
  const wb = files.get('xl/workbook.xml');
  const rels = files.get('xl/_rels/workbook.xml.rels');
  if (wb && rels) {
    const sheet = wb.match(/<sheet\s[^>]*>/);
    const rid = sheet && (attr(sheet[0], 'r:id') || attr(sheet[0], 'id'));
    const rel = rid && [...rels.matchAll(/<Relationship\s[^>]*>/g)].map((m) => m[0]).find((r) => attr(r, 'Id') === rid);
    const target = rel && attr(rel, 'Target');
    if (target) {
      const pathName = target.startsWith('/') ? target.slice(1) : `xl/${target.replace(/^\.\//, '')}`;
      if (files.has(pathName)) return pathName;
    }
  }
  return [...files.keys()].filter((k) => k.startsWith('xl/worksheets/')).sort()[0];
}

function parseXlsx(buffer) {
  const files = unzip(buffer);
  const sheetPath = firstSheetPath(files);
  if (!sheetPath) throw AppError.badRequest('This Excel file has no worksheet', 'FILE_TYPE');
  const shared = [...(files.get('xl/sharedStrings.xml') || '').matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => textOf(m[1]));
  const xml = files.get(sheetPath);
  const rows = [];

  for (const rowMatch of xml.matchAll(/<row\b([^>]*)>([\s\S]*?)<\/row>|<row\b[^>]*\/>/g)) {
    const cells = [];
    for (const c of (rowMatch[2] || '').matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const tag = c[1];
      const body = c[2] || '';
      const ref = attr(` ${tag}`, 'r');
      const index = ref ? colIndex(ref) : cells.length;
      if (index >= MAX_COLS) throw AppError.badRequest(`Too many columns (more than ${MAX_COLS})`, 'FILE_TOO_WIDE');
      const type = attr(` ${tag}`, 't');
      const v = (body.match(/<v>([\s\S]*?)<\/v>/) || [])[1];
      let value = '';
      if (type === 's') value = shared[Number(v)] ?? '';
      else if (type === 'inlineStr') value = textOf(body);
      else if (type === 'b') value = v === '1' ? 'TRUE' : 'FALSE';
      else if (v !== undefined) value = decodeXml(v);
      cells[index] = value;
    }
    // Keep the sheet's own row numbers so "line 14" means row 14 in Excel.
    const r = Number(attr(` ${rowMatch[1] || ''}`, 'r'));
    const at = Number.isInteger(r) && r > 0 ? r - 1 : rows.length;
    if (at > MAX_ROWS * 2) throw AppError.badRequest(`Too many rows. The limit is ${MAX_ROWS.toLocaleString('en-IN')} per file.`, 'FILE_TOO_LONG');
    rows[at] = Array.from(cells, (x) => x ?? '');
    if (rows.length > MAX_ROWS * 2) throw AppError.badRequest(`Too many rows. The limit is ${MAX_ROWS.toLocaleString('en-IN')} per file.`, 'FILE_TOO_LONG');
  }
  return Array.from(rows, (x) => x ?? []);
}

function parseSpreadsheet(buffer, kind) {
  return kind === 'xlsx' ? parseXlsx(buffer) : parseCsv(buffer);
}

// Excel stores dates as days since 1899-12-30. Only used for columns we
// already know are dates.
function excelSerialToDate(serial) {
  const n = Number(serial);
  if (!Number.isFinite(n) || n < 20000 || n > 80000) return null;
  return new Date(Math.round((n - 25569) * 86400 * 1000));
}

// ---------------------------------------------------------------- writing

// Spreadsheet apps run cells starting with = + - @ as formulas. Anything we
// write that came from users gets a leading apostrophe so it stays text.
const safeCell = (v) => {
  const s = v === null || v === undefined ? '' : String(v);
  return /^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s) ? `'${s}` : s;
};

function toCsv(rows) {
  return `${rows.map((r) => r.map((v) => {
    const s = safeCell(v);
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  }).join(',')).join('\r\n')}\r\n`;
}

const escapeXml = (s) => String(s).replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' }[c]))
  // XML 1.0 can't carry most control characters at all.
  .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');

function crc32(buf) {
  if (typeof zlib.crc32 === 'function') return zlib.crc32(buf);
  let c = ~0;
  for (const byte of buf) {
    c ^= byte;
    for (let k = 0; k < 8; k += 1) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c >>> 0;
}

// Builds a ZIP with stored (uncompressed) entries - simple and valid.
function zip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const [name, content] of entries) {
    const data = Buffer.from(content, 'utf8');
    const nameBuf = Buffer.from(name, 'utf8');
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(nameBuf.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20); central.writeUInt32LE(data.length, 24); central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, nameBuf, data);
    centrals.push(central, nameBuf);
    offset += 30 + nameBuf.length + data.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

const colName = (i) => { let s = ''; let n = i + 1; while (n) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); } return s; };

// One sheet, text cells (inline strings) and plain numbers.
function toXlsx(rows, sheetName = 'Sheet1') {
  const sheetRows = rows.map((r, ri) => `<row r="${ri + 1}">${r.map((v, ci) => {
    const ref = `${colName(ci)}${ri + 1}`;
    if (typeof v === 'number' && Number.isFinite(v)) return `<c r="${ref}"><v>${v}</v></c>`;
    return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${escapeXml(v ?? '')}</t></is></c>`;
  }).join('')}</row>`).join('');
  return zip([
    ['[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>'],
    ['_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'],
    ['xl/workbook.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="${escapeXml(sheetName.slice(0, 31))}" sheetId="1" r:id="rId1"/></sheets></workbook>`],
    ['xl/_rels/workbook.xml.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>'],
    ['xl/worksheets/sheet1.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${sheetRows}</sheetData></worksheet>`],
  ]);
}

module.exports = { withLineNumbers, parseCsv, parseXlsx, parseSpreadsheet, excelSerialToDate, toCsv, toXlsx, safeCell, MAX_ROWS, MAX_COLS };
