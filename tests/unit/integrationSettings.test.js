// Connection settings arrive from the browser as loose values; only what the
// connector declares is kept, each checked against its type.

const { cleanSettings } = require('../../backend/src/integrations/integrationService');

const def = {
  label: 'Test Shop',
  capabilities: ['items', 'stock_push', 'orders'],
  settingsFields: [
    { key: 'locationName', label: 'Location', type: 'text' },
    { key: 'buffer', label: 'Buffer', type: 'number', min: 0, max: 100 },
    { key: 'fulfilment', label: 'Fulfilment', type: 'select', options: [{ value: 'merchant', label: 'Merchant' }, { value: 'fba', label: 'FBA' }] },
    { key: 'testMode', label: 'Test mode', type: 'boolean' },
  ],
};

const code = (fn) => {
  try {
    fn();
  } catch (err) {
    return err.code;
  }
  return null;
};

describe('cleanSettings', () => {
  test('keeps declared fields with the right types', () => {
    expect(cleanSettings(def, {
      locationName: '  Main store  ', buffer: '5', fulfilment: 'fba', testMode: true, stockPushEnabled: false, orderUnit: 'u1', orderWarehouse: '',
    })).toEqual({ locationName: 'Main store', buffer: 5, fulfilment: 'fba', testMode: true, stockPushEnabled: false, orderUnit: 'u1', orderWarehouse: null });
  });

  test('empty values clear a setting', () => {
    expect(cleanSettings(def, { buffer: '', fulfilment: null })).toEqual({ buffer: null, fulfilment: null });
  });

  test('refuses unknown keys and wrong types', () => {
    expect(code(() => cleanSettings(def, { colour: 'red' }))).toBe('VALIDATION_ERROR');
    expect(code(() => cleanSettings(def, { buffer: 101 }))).toBe('VALIDATION_ERROR');
    expect(code(() => cleanSettings(def, { buffer: 'lots' }))).toBe('VALIDATION_ERROR');
    expect(code(() => cleanSettings(def, { fulfilment: 'drone' }))).toBe('VALIDATION_ERROR');
    expect(code(() => cleanSettings(def, { testMode: 'yes' }))).toBe('VALIDATION_ERROR');
    expect(code(() => cleanSettings(def, { orderImportEnabled: 1 }))).toBe('VALIDATION_ERROR');
  });

  test('schedules: 0 (off) or 5 to 10080 minutes, only for tasks the connector has', () => {
    expect(cleanSettings(def, { schedule: { orders: '10', items: 0 } })).toEqual({ schedule: { orders: 10, items: 0 } });
    expect(code(() => cleanSettings(def, { schedule: { orders: 3 } }))).toBe('VALIDATION_ERROR');
    expect(code(() => cleanSettings(def, { schedule: { orders: 10081 } }))).toBe('VALIDATION_ERROR');
    expect(code(() => cleanSettings(def, { schedule: { orders: 7.5 } }))).toBe('VALIDATION_ERROR');
    expect(code(() => cleanSettings(def, { schedule: { messages: 10 } }))).toBe('VALIDATION_ERROR');
  });

  test('long text is cut to 300 characters', () => {
    expect(cleanSettings(def, { locationName: 'x'.repeat(400) }).locationName).toHaveLength(300);
  });
});
