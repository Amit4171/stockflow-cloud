// Unit access rules in accessService.

const mongoose = require('mongoose');
const { canAccessUnit, unitScope, transferScope } = require('../../backend/src/services/accessService');
const { hasPermission } = require('../../backend/src/config/permissions');

const u1 = new mongoose.Types.ObjectId();
const u2 = new mongoose.Types.ObjectId();

describe('unit access', () => {
  const manager = { role: 'manager', units: [u1] };
  const admin = { role: 'admin', units: [] };

  test('admins reach every unit, others only their own', () => {
    expect(canAccessUnit(admin, u2)).toBe(true);
    expect(canAccessUnit(manager, u1)).toBe(true);
    expect(canAccessUnit(manager, String(u1))).toBe(true);
    expect(canAccessUnit(manager, u2)).toBe(false);
    expect(canAccessUnit(null, u1)).toBe(false);
  });

  test('scope filter limits non-admins to their units', () => {
    expect(unitScope(admin)).toEqual({});
    expect(unitScope(manager)).toEqual({ unit: { $in: [u1] } });
    expect(unitScope(manager, u1)).toEqual({ unit: u1 });
  });

  test('asking for a foreign unit is a 403, not an empty list', () => {
    expect(() => unitScope(manager, u2)).toThrow(expect.objectContaining({ status: 403 }));
  });

  test('transfers are visible from either side', () => {
    expect(transferScope(manager)).toEqual({ $or: [{ fromUnit: { $in: [u1] } }, { toUnit: { $in: [u1] } }] });
  });
});

describe('role permissions', () => {
  test.each([
    ['viewer', 'sales:write', false],
    ['operator', 'sales:write', true],
    ['operator', 'products:write', false],
    ['manager', 'inventory:adjust', true],
    ['manager', 'users:manage', false],
    ['admin', 'users:manage', true],
  ])('%s -> %s = %s', (role, permission, expected) => {
    expect(hasPermission(role, permission)).toBe(expected);
  });

  test('typos in permission names fail loudly', () => {
    expect(() => hasPermission('admin', 'sale:write')).toThrow(/Unknown permission/);
  });
});
