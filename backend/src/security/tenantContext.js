// Remembers which company the current request belongs to (AsyncLocalStorage).
// Read by the tenantScope plugin; see that file for why this matters.

const { AsyncLocalStorage } = require('node:async_hooks');
const mongoose = require('mongoose');

// Every authenticated request runs "inside" one company (tenant). The mongoose
// tenant plugin reads the company from here, so services never pass a tenant id
// around - and can't forget to filter by it.
//
// Code that legitimately works across companies (login, sign-up, payment
// webhooks, the platform owner's screens) has to say so with runAsSystem().
// Anything else that touches a tenant collection without a context throws.
const storage = new AsyncLocalStorage();
const SYSTEM = Symbol('system');

// Tests drive services directly (no HTTP request, so no context). They get one
// default company for the whole test, and only in NODE_ENV=test.
let testFallback = null;

const toId = (id) => (id instanceof mongoose.Types.ObjectId ? id : new mongoose.Types.ObjectId(String(id)));

// Mongoose queries are lazy: `() => User.findById(id)` returns a Query that
// only runs when someone awaits it - by then we'd be outside the context. So
// if the callback hands back a query or aggregate, run it while still inside.
function runIn(store, fn) {
  return storage.run(store, () => {
    const out = fn();
    return out && typeof out.exec === 'function' ? out.exec() : out;
  });
}

const withTenant = (tenantId, fn) => runIn({ tenantId: toId(tenantId) }, fn);
const runAsSystem = (fn) => runIn({ tenantId: SYSTEM }, fn);

function currentTenant() {
  const store = storage.getStore();
  return store ? store.tenantId : testFallback;
}

const isSystem = (tenant) => tenant === SYSTEM;

function setTestFallback(tenantId) {
  if (process.env.NODE_ENV !== 'test') throw new Error('setTestFallback is only for the test suite');
  testFallback = tenantId ? toId(tenantId) : null;
}

module.exports = { withTenant, runAsSystem, currentTenant, isSystem, setTestFallback };
