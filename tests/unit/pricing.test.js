// Price calculation: plans, custom packages, yearly discount, GST split.

const { resolveSelection, quote, splitGst, unusedCredit } = require('../../backend/src/billing/pricingService');
const { PLANS, MODULES } = require('../../backend/src/config/pricing');

const now = new Date('2026-11-12T00:00:00Z');

describe('pricing', () => {
  test('every bundle is cheaper than buying its modules one by one', () => {
    for (const id of ['starter', 'growth', 'business']) {
      const plan = PLANS[id];
      const alaCarte = plan.modules.reduce((s, m) => s + MODULES[m].price, 0) + (plan.units - 1) * 699;
      expect(plan.price).toBeLessThan(alaCarte);
    }
  });

  test('a custom plan always includes inventory core and adds up module prices', () => {
    const r = resolveSelection({ plan: 'enterprise', modules: ['manufacturing', 'purchasing'] });
    expect(r.modules).toEqual(['inventory', 'purchasing', 'manufacturing']);
    expect(r.monthly).toBe(599 + 299 + 999);
    expect(r.units).toBe(1);
  });

  test('yearly billing charges 10 months for 12', () => {
    const q = quote({ plan: 'starter', cycle: 'yearly' }, { tenant: { state: 'KA' }, now, sellerState: 'KA' });
    expect(q.subtotal).toBe(149900 * 10);
  });

  test('GST: same state splits CGST/SGST, other state is IGST, and nothing is lost to rounding', () => {
    expect(splitGst(100001, 'KA', 'KA')).toEqual({ kind: 'CGST+SGST', cgst: 9000, sgst: 9000, igst: 0, total: 18000 });
    expect(splitGst(100001, 'TN', 'KA')).toMatchObject({ kind: 'IGST', igst: 18000 });
    const odd = splitGst(12345, 'KA', 'KA');
    expect(odd.cgst + odd.sgst).toBe(odd.total);
  });

  test('credit for unused days is proportional and never negative', () => {
    const sub = { status: 'active', periodValue: 300000, currentPeriodStart: new Date('2026-11-01T00:00:00Z'), currentPeriodEnd: new Date('2026-12-01T00:00:00Z') };
    expect(unusedCredit(sub, new Date('2026-11-16T00:00:00Z'))).toBe(150000);
    expect(unusedCredit(sub, new Date('2026-12-05T00:00:00Z'))).toBe(0);
    expect(unusedCredit({ ...sub, status: 'trialing' }, now)).toBe(0);
  });

  test('rejects selections we do not sell', () => {
    expect(() => resolveSelection({ plan: 'gold' })).toThrow(/Unknown plan/);
    expect(() => resolveSelection({ plan: 'enterprise', modules: ['payroll'] })).toThrow(/Unknown module/);
    expect(() => resolveSelection({ plan: 'free', extraUnits: 2 })).toThrow(/free plan/);
    expect(() => resolveSelection({ plan: 'growth', extraUnits: -1 })).toThrow();
  });
});

// Stage 10: price books and add-ons.
describe('price book versions and add-ons', () => {
  const priceBook = require('../../backend/src/billing/priceBook');
  const { problemsOf, changesBetween } = require('../../backend/src/billing/priceBookService');
  const base = priceBook.builtInDocument();

  test('the built-in book is valid and has warehouse and connector limits per plan', () => {
    expect(problemsOf(base)).toEqual([]);
    const free = base.plans.find((p) => p.id === 'free');
    expect(free).toMatchObject({ warehouses: 2, connectors: 1 });
  });

  test('a book that drops a plan or module, charges for Free or leaves out Inventory is refused', () => {
    expect(problemsOf({ ...base, plans: base.plans.filter((p) => p.id !== 'starter') }).join()).toMatch(/starter/i);
    expect(problemsOf({ ...base, modules: base.modules.filter((m) => m.id !== 'whatsapp') }).join()).toMatch(/whatsapp/i);
    expect(problemsOf({ ...base, plans: base.plans.map((p) => (p.id === 'free' ? { ...p, price: 10 } : p)) }).length).toBeGreaterThan(0);
    expect(problemsOf({ ...base, plans: base.plans.map((p) => (p.id === 'growth' ? { ...p, modules: p.modules.filter((m) => m !== 'inventory') } : p)) }).length).toBeGreaterThan(0);
  });

  test('changes are listed field by field', () => {
    const next = { ...base, extraUnitPrice: 799, plans: base.plans.map((p) => (p.id === 'starter' ? { ...p, price: 1599 } : p)) };
    expect(changesBetween(priceBook.compile(base), priceBook.compile(next))).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'plan', id: 'starter', field: 'price', from: 1499, to: 1599 }),
      expect.objectContaining({ kind: 'extraUnit', from: 699, to: 799 }),
    ]));
  });

  test('a selection is priced from the book it is given', () => {
    const v1 = priceBook.compile({ ...base, version: 1, plans: base.plans.map((p) => (p.id === 'growth' ? { ...p, price: 4499 } : p)) });
    expect(resolveSelection({ plan: 'growth' }, v1)).toMatchObject({ monthly: 4499, priceVersion: 1 });
    expect(resolveSelection({ plan: 'growth' })).toMatchObject({ monthly: 3999, priceVersion: 0 });
  });

  test('add-ons are charged once, never for a module the plan already has', () => {
    expect(resolveSelection({ plan: 'starter', addOns: ['manufacturing', 'jobwork'] }).monthly).toBe(1499 + 999 + 399);
    expect(() => resolveSelection({ plan: 'starter', addOns: ['sales'] })).toThrow(/already part of the Starter plan/);
    expect(() => resolveSelection({ plan: 'free', addOns: ['reports'] })).toThrow();
    const q = quote({ plan: 'starter', addOns: ['reports'], cycle: 'yearly' }, { now });
    expect(q.subtotal).toBe((1499 + 299) * 10 * 100);
  });
});
