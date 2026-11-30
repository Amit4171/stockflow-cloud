// The in-house CSV / xlsx reader and writer, and the import helpers that turn
// cells into numbers and dates. No third-party spreadsheet library is used,
// so these tests are the safety net.

const {
  parseCsv, parseXlsx, parseSpreadsheet, withLineNumbers, excelSerialToDate, toCsv, toXlsx, safeCell, MAX_ROWS,
} = require('../../backend/src/utils/spreadsheet');
const { parseNumber, parseAsOf, suggestMapping } = require('../../backend/src/inventory/importService');
const clock = require('../../backend/src/utils/clock');

describe('CSV reader', () => {
  test('handles quotes, commas inside quotes, doubled quotes, CRLF and a BOM', () => {
    const rows = parseCsv(Buffer.from('\uFEFFsku,name,qty\r\n"F-1","Faucet, ""premium""",1\r\nF-2,Valve,2'));
    expect(rows).toEqual([['sku', 'name', 'qty'], ['F-1', 'Faucet, "premium"', '1'], ['F-2', 'Valve', '2']]);
  });

  test('guesses ; and tab delimited files (Excel in some locales)', () => {
    expect(parseCsv('sku;qty\nA;1\n')).toEqual([['sku', 'qty'], ['A', '1']]);
    expect(parseCsv('sku\tqty\nA\t1\n')).toEqual([['sku', 'qty'], ['A', '1']]);
  });

  test('keeps line numbers true to the file even with blank lines', () => {
    const lines = withLineNumbers(parseCsv('a,b\n\n , \n1,2\n'));
    expect(lines).toEqual([{ line: 1, cells: ['a', 'b'] }, { line: 4, cells: ['1', '2'] }]);
  });

  test('refuses files that are too long', () => {
    const big = `sku,qty\n${'A,1\n'.repeat(MAX_ROWS + 2)}`;
    expect(() => parseCsv(big)).toThrow(/Too many rows/);
  });
});

describe('xlsx reader and writer', () => {
  test('round-trips text, numbers and blank cells', () => {
    const file = toXlsx([['SKU', 'Qty', 'Note'], ['F-1', 12.5, ''], ['V & Co <2>', 3, 'ok']]);
    const rows = parseXlsx(file);
    expect(rows[0]).toEqual(['SKU', 'Qty', 'Note']);
    expect(rows[1].slice(0, 2)).toEqual(['F-1', '12.5']);
    expect(rows[2]).toEqual(['V & Co <2>', '3', 'ok']);
    expect(parseSpreadsheet(file, 'xlsx')).toEqual(rows);
  });

  test('rejects a zip that is not a workbook', () => {
    // A minimal empty zip: just the end-of-central-directory record.
    const emptyZip = Buffer.from([0x50, 0x4b, 0x05, 0x06, ...new Array(18).fill(0)]);
    expect(() => parseXlsx(emptyZip)).toThrow();
  });

  test('turns Excel date serials into dates, and ignores anything else', () => {
    expect(excelSerialToDate(46000).toISOString().slice(0, 10)).toBe('2025-12-09');
    expect(excelSerialToDate('2026-11-10')).toBeNull();
    expect(excelSerialToDate(12)).toBeNull();
  });
});

describe('writing files people open in Excel', () => {
  test('cells that look like formulas stay as text', () => {
    expect(safeCell('=HYPERLINK("x")')).toBe('\'=HYPERLINK("x")');
    expect(safeCell('+91 98')).toBe('\'+91 98');
    expect(safeCell(-5)).toBe('-5'); // real numbers are left alone
    expect(toCsv([['a', '=1+1'], ['x,y', 'q"r']])).toBe('a,\'=1+1\r\n"x,y","q""r"\r\n');
  });
});

describe('import helpers', () => {
  afterEach(() => clock.reset());

  test('numbers: Indian grouping, blanks and junk', () => {
    expect(parseNumber('1,23,456.50')).toBe(123456.5);
    expect(parseNumber(' 7 ')).toBe(7);
    expect(parseNumber('-3')).toBe(-3);
    expect(parseNumber('')).toBeUndefined();
    expect(parseNumber('12 pcs')).toBeNull();
    expect(parseNumber('1e3')).toBeNull();
  });

  test('dates: a plain date is the end of that day in India', () => {
    expect(parseAsOf('2026-11-10').toISOString()).toBe('2026-11-10T18:29:59.999Z');
    expect(parseAsOf('2026-11-10T10:00:00Z').toISOString()).toBe('2026-11-10T10:00:00.000Z');
    clock.set('2026-11-12T00:00:00Z');
    expect(parseAsOf(undefined).toISOString()).toBe('2026-11-12T00:00:00.000Z');
    expect(() => parseAsOf('yesterday-ish')).toThrow(/not a valid date/);
    // Today (in India) means "now": the end of today hasn't happened yet.
    clock.set('2026-11-13T14:30:00Z'); // 8 pm IST
    expect(parseAsOf('2026-11-13').toISOString()).toBe('2026-11-13T14:30:00.000Z');
    expect(parseAsOf('2026-11-14').toISOString()).toBe('2026-11-14T18:29:59.999Z'); // tomorrow stays tomorrow, and is refused later
  });

  test('columns: common names and Tally\'s export names are recognised', () => {
    expect(suggestMapping(['Item Code', 'Qty', 'Warehouse', 'Rate'])).toEqual({ sku: 0, quantity: 1, warehouse: 2, unitCost: 3 });
    expect(suggestMapping(['Name of Item', 'Closing Quantity', 'Godown'])).toEqual({ sku: 0, quantity: 1, warehouse: 2 });
    expect(suggestMapping(['company_sku', 'on-hand', 'Product Name'])).toEqual({ sku: 0, quantity: 1, name: 2 });
    expect(suggestMapping(['Foo', 'Bar'])).toEqual({});
  });
});
