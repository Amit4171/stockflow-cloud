// Running numbers for items, documents and our own invoices, e.g.
// U1-RM001, PO-U1-00012, SF/2026-27/00034. Atomic, so two users never get the
// same number.

const { Counter } = require('../models');
const { currentTenant, isSystem } = require('../security/tenantContext');

// Counters are shared by all companies, so every key is prefixed with the
// current company. PO numbers, item codes etc. restart at 1 for each customer.
function companyKey(key) {
  const tenant = currentTenant();
  if (!tenant || isSystem(tenant)) throw new Error(`Document numbering needs a company context (key ${key})`);
  return `${tenant}:${key}`;
}

// Platform-wide sequences (our own billing invoices) are not per company.
async function nextGlobalSequence(key, session) {
  const counter = await Counter.findOneAndUpdate(
    { _id: `GLOBAL:${key}` },
    { $inc: { seq: 1 } },
    { new: true, upsert: true, session },
  );
  return counter.seq;
}

async function nextSequence(key, session) {
  const counter = await Counter.findOneAndUpdate(
    { _id: companyKey(key) },
    { $inc: { seq: 1 } },
    { new: true, upsert: true, session },
  );
  return counter.seq;
}

// Document numbers look like PO-U2-00012. Generated inside the caller's
// transaction, so an aborted operation doesn't burn a number.
async function nextDocumentNumber(prefix, unitCode, session) {
  const seq = await nextSequence(`${prefix}:${unitCode}`, session);
  return `${prefix}-${unitCode}-${String(seq).padStart(5, '0')}`;
}

// Item codes look like U1-F001: unit code, category prefix, running number
// that is scoped to that unit + prefix.
async function nextItemCode(unit, prefix, session) {
  const seq = await nextSequence(`ITEM:${unit._id}:${prefix}`, session);
  return `${unit.code}-${prefix}${String(seq).padStart(3, '0')}`;
}

async function nextPartnerCode(prefix, session) {
  const seq = await nextSequence(`PARTNER:${prefix}`, session);
  return `${prefix}-${String(seq).padStart(4, '0')}`;
}

module.exports = { nextSequence, nextGlobalSequence, nextDocumentNumber, nextItemCode, nextPartnerCode };
