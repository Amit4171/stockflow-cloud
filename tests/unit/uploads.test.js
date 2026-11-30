// Upload checks: the file's bytes decide its type, not its name.

const { checkUpload, safeFileName } = require('../../backend/src/security/uploads');

const csv = Buffer.from('\uFEFFsku,warehouse,qty\nU1-R001,Main,10\n', 'utf8');
const xlsx = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.alloc(40)]);

describe('checkUpload', () => {
  test('accepts real CSV and XLSX files', () => {
    expect(checkUpload({ buffer: csv, originalName: 'stock.csv' })).toEqual({ kind: 'csv', name: 'stock.csv', size: csv.length });
    expect(checkUpload({ buffer: xlsx, originalName: 'Stock Nov.xlsx' }).kind).toBe('xlsx');
  });

  test('refuses a file whose content does not match its name', () => {
    expect(() => checkUpload({ buffer: xlsx, originalName: 'stock.csv' })).toThrow(/valid/);
    expect(() => checkUpload({ buffer: csv, originalName: 'stock.xlsx' })).toThrow(/valid/);
    const binary = Buffer.from([0x4d, 0x5a, 0x00, 0x01, 0x02]); // a Windows program
    expect(() => checkUpload({ buffer: binary, originalName: 'stock.csv' })).toThrow(/valid/);
  });

  test('refuses macro and old binary Excel files outright', () => {
    for (const name of ['book.xlsm', 'book.xls', 'run.exe']) {
      expect(() => checkUpload({ buffer: xlsx, originalName: name })).toThrow(expect.objectContaining({ code: 'FILE_TYPE' }));
    }
  });

  test('enforces size limits and empty files', () => {
    expect(() => checkUpload({ buffer: Buffer.alloc(0) })).toThrow(expect.objectContaining({ code: 'FILE_EMPTY' }));
    expect(() => checkUpload({ buffer: csv, originalName: 'a.csv' }, { maxBytes: 10 })).toThrow(expect.objectContaining({ code: 'FILE_TOO_LARGE' }));
  });

  test('can be limited to one kind', () => {
    expect(() => checkUpload({ buffer: xlsx, originalName: 'a.xlsx' }, { kinds: ['csv'] })).toThrow(/CSV/);
  });

  test('rejects invalid UTF-8 text', () => {
    expect(() => checkUpload({ buffer: Buffer.from([0x73, 0x6b, 0x75, 0xff, 0xfe, 0x0a]), originalName: 'a.csv' })).toThrow(/valid/);
  });
});

describe('safeFileName', () => {
  test('drops folders and odd characters', () => {
    expect(safeFileName('../../etc/passwd')).toBe('passwd');
    expect(safeFileName('C:\\Users\\x\\stock<script>.csv')).not.toMatch(/[<>\\/]/);
    expect(safeFileName('.htaccess')).toBe('htaccess');
    expect(safeFileName('')).toBe('upload');
  });
});
