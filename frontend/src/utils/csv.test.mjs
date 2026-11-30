// Run with: npm run test:frontend  (Node's built-in test runner, no browser needed)

import test from 'node:test';
import assert from 'node:assert/strict';
import { csvCell, toCsv } from './csv.js';

test('cells that a spreadsheet would run as a formula are made plain text', () => {
  assert.equal(csvCell('=HYPERLINK("http://evil","click")'), `"'=HYPERLINK(""http://evil"",""click"")"`);
  assert.equal(csvCell('+91 98220'), `"'+91 98220"`);
  assert.equal(csvCell('@SUM(A1)'), `"'@SUM(A1)"`);
  assert.equal(csvCell('-cmd'), `"'-cmd"`);
  assert.equal(csvCell('\tTAB'), `"'\tTAB"`);
});

test('real numbers and normal text are left alone', () => {
  assert.equal(csvCell(-5), '"-5"');
  assert.equal(csvCell('-12.50'), '"-12.50"');
  assert.equal(csvCell('Brass Rod'), '"Brass Rod"');
  assert.equal(csvCell(null), '""');
});

test('toCsv builds header and rows with Windows line endings', () => {
  const out = toCsv([{ n: 'A', q: 2 }], [{ header: 'Name', value: (r) => r.n }, { header: 'Qty', value: (r) => r.q }]);
  assert.equal(out, '"Name","Qty"\r\n"A","2"');
});
