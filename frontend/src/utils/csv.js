// CSV download for report tables.
//
// Spreadsheet formula injection: a cell that starts with = + - @ (or a tab /
// carriage return) is run as a formula by Excel and Google Sheets. Item names
// and notes are typed by users, so such cells get a leading apostrophe, which
// spreadsheets treat as "show as text". Real numbers (like -5) are left alone.

const DANGEROUS_START = /^[=+\-@\t\r]/;
const NUMBER = /^-?\d+(\.\d+)?$/;

export function csvCell(value) {
  let text = String(value ?? '');
  if (DANGEROUS_START.test(text) && !NUMBER.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}

export function toCsv(rows, columns) {
  const header = columns.map((c) => csvCell(c.header)).join(',');
  const body = rows.map((r) => columns.map((c) => csvCell(c.value(r))).join(','));
  return [header, ...body].join('\r\n');
}

export function downloadCsv(filename, rows, columns) {
  // The BOM makes Excel read the file as UTF-8, so ₹ and Indian names survive.
  const blob = new Blob(['\uFEFF', toCsv(rows, columns)], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}
