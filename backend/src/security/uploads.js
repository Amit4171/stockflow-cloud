// Checks an uploaded file before anything reads it (CSV / Excel stock imports
// in Stage 4, later attachments).
//
// The browser's file name and content type are only hints and are easy to
// fake, so the decision is made from the bytes themselves:
//   - CSV must be text: no NUL bytes, valid UTF-8 (a BOM is fine)
//   - XLSX must be a ZIP (starts with "PK\x03\x04")
//   - old binary .xls and macro files (.xlsm) are refused
// Files are handled in memory and never saved under the name the user gave.

const path = require('path');
const AppError = require('../utils/AppError');

const KINDS = {
  csv: { extensions: ['.csv', '.txt'], label: 'CSV' },
  xlsx: { extensions: ['.xlsx'], label: 'Excel (.xlsx)' },
};
const REFUSED = ['.xls', '.xlsm', '.xlsb', '.exe', '.js', '.html', '.htm', '.svg'];
const DEFAULT_MAX_BYTES = 10 * 1024 * 1024; // 10 MB is about 100,000 stock rows

const isZip = (b) => b.length >= 4 && b[0] === 0x50 && b[1] === 0x4b && b[2] === 0x03 && b[3] === 0x04;

function isText(buffer) {
  if (buffer.includes(0)) return false;
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(buffer);
    return true;
  } catch {
    return false;
  }
}

// Keeps a readable name for history screens - letters, digits, dot, dash,
// underscore and spaces only, no folders, at most 120 characters.
function safeFileName(name) {
  const base = path.basename(String(name || 'upload')).replace(/[^\w.\- ]+/g, '_').replace(/^\.+/, '').slice(-120);
  return base || 'upload';
}

/**
 * @param {{ buffer: Buffer, originalName?: string }} file
 * @param {{ kinds?: Array<'csv'|'xlsx'>, maxBytes?: number }} options
 * @returns {{ kind: 'csv'|'xlsx', name: string, size: number }}
 */
function checkUpload(file, { kinds = ['csv', 'xlsx'], maxBytes = DEFAULT_MAX_BYTES } = {}) {
  const buffer = file?.buffer;
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) throw AppError.badRequest('The file is empty', 'FILE_EMPTY');
  if (buffer.length > maxBytes) {
    throw AppError.badRequest(`The file is too big. The limit is ${Math.round(maxBytes / 1024 / 1024)} MB.`, 'FILE_TOO_LARGE');
  }

  const name = safeFileName(file.originalName);
  const ext = path.extname(name).toLowerCase();
  const allowed = kinds.map((k) => KINDS[k].label).join(' or ');
  if (REFUSED.includes(ext)) throw AppError.badRequest(`This type of file is not accepted. Please upload ${allowed}.`, 'FILE_TYPE');

  // Decide from the content; the extension only has to agree with it.
  let kind = null;
  if (isZip(buffer)) kind = 'xlsx';
  else if (isText(buffer)) kind = 'csv';
  if (!kind || !kinds.includes(kind) || (ext && !KINDS[kind].extensions.includes(ext))) {
    throw AppError.badRequest(`This doesn't look like a valid ${allowed} file.`, 'FILE_TYPE');
  }
  return { kind, name, size: buffer.length };
}

module.exports = { checkUpload, safeFileName, DEFAULT_MAX_BYTES };
