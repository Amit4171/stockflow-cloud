// The Tally XML helpers shared by the cloud and the bridge.

const xml = require('../../shared/utilities/tallyXml');

describe('Tally XML', () => {
  test('escapes XML and drops control characters', () => {
    expect(xml.escapeXml(`Tom & Jerry's <"Big"> \u0004set`)).toBe('Tom &amp; Jerry&apos;s &lt;&quot;Big&quot;&gt; set');
    expect(xml.decodeXml('&#4; Primary &amp; Co &#x41;')).toBe('Primary & Co A');
  });

  test('dates are the Indian calendar day', () => {
    // 20:00 UTC on 31 March is already 1 April in India.
    expect(xml.tallyDate('2026-03-31T20:00:00Z')).toBe('20260401');
    expect(xml.tallyDate('2026-03-31T10:00:00Z')).toBe('20260331');
  });

  test('reads Tally quantities and units', () => {
    expect(xml.parseQuantity(' 1,200.50 Nos')).toBe(1200.5);
    expect(xml.parseQuantity('-5 Kg')).toBe(-5);
    expect(xml.parseQuantity('')).toBeNull();
    expect(xml.parseUnit(' 120 Nos')).toBe('Nos');
    expect(xml.parseUnit('250.00/Kg')).toBe('Kg');
  });

  test('units: StockFlow and Tally names for the same unit are recognised', () => {
    expect(xml.sameUnit('pcs', 'Nos')).toBe(true);
    expect(xml.sameUnit('kg', 'Kgs')).toBe(true);
    expect(xml.sameUnit('ltr', 'Litre')).toBe(true);
    expect(xml.sameUnit('pcs', 'Kg')).toBe(false);
    expect(xml.sameUnit('box', 'Carton')).toBe(false);
    expect(xml.sameUnit('Carton', 'carton')).toBe(true);
    expect(xml.sameUnit('pcs', '')).toBe(true); // nothing to compare
  });

  test('a receipt note: inward lines are deemed positive with a negative amount', () => {
    const v = xml.buildVoucher({ remoteId: 'SF-1', voucherType: 'Receipt Note', date: '2026-11-12T06:00:00Z', number: 'GRN-1', narration: 'A & B', entries: [{ item: 'Brass Rod', godown: 'Main Location', quantity: 10, rate: 52.5, unit: 'Kg' }] });
    expect(v).toContain('<VOUCHER REMOTEID="SF-1" VCHTYPE="Receipt Note" ACTION="Create">');
    expect(v).toContain('<DATE>20261112</DATE>');
    expect(v).toContain('<ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE>');
    expect(v).toContain('<AMOUNT>-525.00</AMOUNT>');
    expect(v).toContain('<ACTUALQTY>10 Kg</ACTUALQTY>');
    expect(v).toContain('<NARRATION>A &amp; B</NARRATION>');
    expect(v).toContain('ALLINVENTORYENTRIES.LIST');
  });

  test('a stock journal separates stock in and out; round trip through the parser', () => {
    const v = xml.buildVoucher({ remoteId: 'SF-2', voucherType: 'Stock Journal', date: new Date(), journal: true, entries: [{ item: 'A', godown: 'G1', quantity: -2, rate: 10, unit: 'Nos' }, { item: 'A', godown: 'G2', quantity: 2, rate: 10, unit: 'Nos' }] });
    expect(v).toContain('<INVENTORYENTRIESOUT.LIST>');
    expect(v).toContain('<INVENTORYENTRIESIN.LIST>');
    const [parsed] = xml.parseVouchers(xml.importEnvelope('Acme', v));
    expect(parsed).toMatchObject({ remoteId: 'SF-2', voucherType: 'Stock Journal', action: 'Create' });
    expect(parsed.entries).toEqual([
      { item: 'A', godown: 'G1', quantity: -2, unit: 'Nos' },
      { item: 'A', godown: 'G2', quantity: 2, unit: 'Nos' },
    ]);
  });

  test('refuses a voucher without REMOTEID or lines', () => {
    expect(() => xml.buildVoucher({ voucherType: 'X', date: new Date(), entries: [{}] })).toThrow(/REMOTEID/);
    expect(() => xml.buildVoucher({ remoteId: 'a', voucherType: 'X', date: new Date(), entries: [] })).toThrow(/stock line/);
  });

  test('import envelope names the company', () => {
    const env = xml.importEnvelope('Shree & Sons', '<VOUCHER/>');
    expect(env).toContain('<TALLYREQUEST>Import Data</TALLYREQUEST>');
    expect(env).toContain('<SVCURRENTCOMPANY>Shree &amp; Sons</SVCURRENTCOMPANY>');
    expect(env).toContain('<TALLYMESSAGE xmlns:UDF="TallyUDF"><VOUCHER/></TALLYMESSAGE>');
  });

  test.each([
    ['created', '<RESPONSE><CREATED>1</CREATED><ALTERED>0</ALTERED><ERRORS>0</ERRORS><LASTVCHID>9</LASTVCHID></RESPONSE>', { ok: true, created: 1, lastVchId: '9' }],
    ['altered (same REMOTEID again)', '<RESPONSE><CREATED>0</CREATED><ALTERED>1</ALTERED><ERRORS>0</ERRORS></RESPONSE>', { ok: true, altered: 1 }],
    ['line error with zero counters', '<RESPONSE><CREATED>0</CREATED><ALTERED>0</ALTERED><ERRORS>0</ERRORS><LINEERROR>Voucher totals do not match!</LINEERROR></RESPONSE>', { ok: false, message: 'Voucher totals do not match!' }],
    ['created but with a line error', '<RESPONSE><CREATED>1</CREATED><ERRORS>0</ERRORS><LINEERROR>Godown X does not exist</LINEERROR></RESPONSE>', { ok: false }],
    ['errors counted', '<RESPONSE><CREATED>0</CREATED><ERRORS>1</ERRORS></RESPONSE>', { ok: false, message: 'Tally did not create the voucher' }],
    ['exceptions', '<RESPONSE><CREATED>1</CREATED><ERRORS>0</ERRORS><EXCEPTIONS>1</EXCEPTIONS></RESPONSE>', { ok: false }],
    ['not Tally at all', '<html>busy</html>', { ok: false, message: 'Tally sent an answer we could not read' }],
    ['wrapped in an envelope (newer releases)', '<ENVELOPE><BODY><DATA><IMPORTRESULT><CREATED>1</CREATED><ALTERED>0</ALTERED><ERRORS>0</ERRORS></IMPORTRESULT></DATA></BODY></ENVELOPE>', { ok: true }],
  ])('import response: %s', (_name, text, expected) => {
    expect(xml.parseImportResponse(text)).toMatchObject(expected);
  });

  test('export requests use inline TDL collections', () => {
    const req = xml.stockItemsRequest('Acme');
    expect(req).toContain('<TALLYREQUEST>Export</TALLYREQUEST><TYPE>Collection</TYPE><ID>SFStockItems</ID>');
    expect(req).toContain('<SVCURRENTCOMPANY>Acme</SVCURRENTCOMPANY>');
    expect(req).toContain('<NATIVEMETHOD>ClosingBalance</NATIVEMETHOD>');
    expect(xml.companiesRequest()).not.toContain('SVCURRENTCOMPANY');
  });

  test('reads collections the way Tally writes them', () => {
    const answer = `<ENVELOPE><HEADER><VERSION>1</VERSION><STATUS>1</STATUS></HEADER><BODY><DATA><COLLECTION>
      <STOCKITEM NAME="Brass Rod &amp; Bar" RESERVEDNAME=""><PARENT TYPE="String">Raw</PARENT><BASEUNITS TYPE="String">Kg</BASEUNITS><CLOSINGBALANCE TYPE="Quantity"> 1,250.5 Kg</CLOSINGBALANCE><CLOSINGRATE TYPE="Rate">52.00/Kg</CLOSINGRATE></STOCKITEM>
      <STOCKITEM NAME="Tap"><BASEUNITS>Nos</BASEUNITS><CLOSINGBALANCE TYPE="Quantity">-3 Nos</CLOSINGBALANCE></STOCKITEM>
      <GODOWN NAME="Main Location"><PARENT TYPE="String">&#4; Primary</PARENT></GODOWN>
    </COLLECTION></DATA></BODY></ENVELOPE>`;
    expect(xml.parseStockItems(answer)).toEqual([
      { name: 'Brass Rod & Bar', group: 'Raw', baseUnit: 'Kg', quantity: 1250.5, rate: 52 },
      { name: 'Tap', group: '', baseUnit: 'Nos', quantity: -3, rate: 0 },
    ]);
    expect(xml.parseGodowns(answer)).toEqual(['Main Location']);
    expect(xml.parseCompanies('<COMPANY NAME="A"/><COMPANY><NAME>B &amp; Co</NAME></COMPANY>')).toEqual(['A', 'B & Co']);
  });
});
