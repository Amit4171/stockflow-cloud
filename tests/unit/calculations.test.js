// Rounding, moving-average cost and other small calculations.

const { roundQty, roundMoney } = require('../../backend/src/utils/numbers');
const { invoiceTotals } = require('../../backend/src/services/salesService');
const { requiredMaterials } = require('../../backend/src/services/bomService');
const { derivePrefix } = require('../../backend/src/services/productService');
const { toCatalogKey } = require('../../backend/src/utils/text');

describe('rounding helpers', () => {
  test('quantities keep 3 decimals and money keeps 2', () => {
    expect(roundQty(0.1 + 0.2)).toBe(0.3);
    expect(roundQty(1.23456)).toBe(1.235);
    expect(roundMoney(1.005)).toBe(1.01);
    expect(roundMoney(2.675)).toBe(2.68);
  });
});

describe('invoice totals', () => {
  test('tax is calculated on the rounded subtotal', () => {
    const totals = invoiceTotals(
      [{ quantity: 3, unitPrice: 3450 }, { quantity: 2, unitPrice: 5150.5 }],
      18,
    );
    expect(totals.subtotal).toBe(20651);
    expect(totals.taxAmount).toBe(3717.18);
    expect(totals.total).toBe(24368.18);
  });

  test('line amounts are rounded before summing', () => {
    // 3 x 0.335 = 1.005 -> 1.01 per line; summing raw values would give 2.01
    const totals = invoiceTotals([{ quantity: 3, unitPrice: 0.335 }, { quantity: 3, unitPrice: 0.335 }], 0);
    expect(totals.subtotal).toBe(2.02);
  });

  test('zero tax rate', () => {
    expect(invoiceTotals([{ quantity: 1, unitPrice: 100 }], 0)).toEqual({ subtotal: 100, taxAmount: 0, total: 100 });
  });
});

describe('BOM material requirements', () => {
  const bom = { outputQuantity: 1, components: [{ product: 'brass', quantity: 2 }, { product: 'cartridge', quantity: 1 }] };

  test('10 faucets at 2 kg brass each need 20 kg', () => {
    expect(requiredMaterials(bom, 10)).toEqual([
      { product: 'brass', requiredQuantity: 20 },
      { product: 'cartridge', requiredQuantity: 10 },
    ]);
  });

  test('scales by output quantity of the recipe', () => {
    const batch = { outputQuantity: 4, components: [{ product: 'glue', quantity: 0.5 }] };
    expect(requiredMaterials(batch, 10)).toEqual([{ product: 'glue', requiredQuantity: 1.25 }]);
  });

  test('fractional materials do not accumulate float noise', () => {
    const shower = { outputQuantity: 1, components: [{ product: 'brass', quantity: 1.1 }] };
    expect(requiredMaterials(shower, 3)[0].requiredQuantity).toBe(3.3);
  });
});

describe('item code helpers', () => {
  test('explicit prefix wins, then category, then product type', () => {
    expect(derivePrefix({ codePrefix: 'f', category: 'Showers', type: 'finished_good' })).toBe('F');
    expect(derivePrefix({ category: 'kitchen', type: 'finished_good' })).toBe('K');
    expect(derivePrefix({ type: 'raw_material' })).toBe('R');
  });

  test('catalog keys are normalised', () => {
    expect(toCatalogKey('  Premium Faucet (Chrome) ')).toBe('PREMIUM-FAUCET-CHROME');
  });
});
