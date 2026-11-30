// Builds test data (company, units, users with login tokens, items, stock).

const request = require('supertest');
const { createApp } = require('../../backend/src/app');
const { User, BusinessUnit, Supplier, Customer } = require('../../backend/src/models');
const { hashPassword, signToken } = require('../../backend/src/services/authService');
const productService = require('../../backend/src/services/productService');
const { runInTransaction } = require('../../backend/src/utils/transaction');
const inventory = require('../../backend/src/inventory/inventoryService');

const app = createApp();

// Thin supertest wrapper: api(token).post('/api/...').send(...)
function api(token) {
  const wrap = (method) => (url) => {
    const req = request(app)[method](url);
    return token ? req.set('Authorization', `Bearer ${token}`) : req;
  };
  return { get: wrap('get'), post: wrap('post'), put: wrap('put'), patch: wrap('patch'), delete: wrap('delete') };
}

async function createUser({ role = 'admin', units = [], email, name = 'Test User', password = 'Password@123' } = {}) {
  const user = await User.create({
    name,
    email: email || `${role}.${Math.random().toString(36).slice(2, 8)}@test.dev`,
    role,
    units: units.map((u) => u._id ?? u),
    passwordHash: await hashPassword(password),
  });
  return { user, token: signToken(user), password };
}

// Two units like the brief: U1 trading, U2 manufacturing, with users.
async function twoUnitWorld() {
  const [u1, u2] = await BusinessUnit.create([
    { code: 'U1', name: 'Existing Business Unit', type: 'trading' },
    { code: 'U2', name: 'Manufacturing & Assembly Unit', type: 'manufacturing' },
  ]);
  const admin = await createUser({ role: 'admin', name: 'Admin' });
  const managerU1 = await createUser({ role: 'manager', units: [u1], name: 'Manager U1' });
  const managerU2 = await createUser({ role: 'manager', units: [u2], name: 'Manager U2' });
  const operatorU2 = await createUser({ role: 'operator', units: [u2], name: 'Operator U2' });
  const viewer = await createUser({ role: 'viewer', units: [u1, u2], name: 'Viewer' });
  const supplier = await Supplier.create({ code: 'SUP-0001', name: 'Shree Brass Castings' });
  const customer = await Customer.create({ code: 'CUS-0001', name: 'BuildMart Retail' });
  return { u1, u2, admin, managerU1, managerU2, operatorU2, viewer, supplier, customer };
}

const product = (unit, data, actor) =>
  productService.createProduct({ unit: unit._id, type: 'finished_good', ...data }, actor.user ?? actor);

// Puts stock on the shelf through the real engine (with a ledger entry).
async function stockUp(unit, item, quantity, unitCost = 10) {
  return runInTransaction((session) =>
    inventory.receiveStock({ unitId: unit._id, productId: item._id, quantity, unitCost, type: 'OPENING', session }),
  );
}

module.exports = { app, api, createUser, twoUnitWorld, product, stockUp };
