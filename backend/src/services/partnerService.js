// Suppliers and customers: create, list, update, with auto-generated codes.

const { Supplier, Customer, JobWorkOrder } = require('../models');
const AppError = require('../utils/AppError');
const { paginate } = require('../utils/pagination');
const { escapeRegex } = require('../utils/text');
const { runInTransaction } = require('../utils/transaction');
const { nextPartnerCode } = require('./numberingService');
const audit = require('./auditService');
const { whatsappUpdate } = require('../integrations/whatsapp/contacts');

const WHATSAPP_FIELDS = ['whatsappNumber', 'whatsappOptIn', 'whatsappOptInSource'];
const withoutWhatsApp = (data) => Object.fromEntries(Object.entries(data).filter(([k]) => !WHATSAPP_FIELDS.includes(k)));
// The consent part of the audit line: opt-in and opt-out are what an
// inspector would ask about, so they are spelled out.
const consentNote = (before = {}, after) => {
  if (!after) return '';
  const newNumber = Boolean(before.number) && before.number !== after.number;
  if (after.optIn && (!before.optIn || newNumber)) return `; WhatsApp opt-in recorded (${after.optInSource})`;
  if (!after.optIn && before.optIn) return newNumber ? '; WhatsApp number changed, opt-in cleared' : '; WhatsApp opt-out recorded';
  return '';
};

// Suppliers and customers are shared master data across units.
// A supplier stays a job worker while it has job work orders that are not
// finished: its warehouse holds our material and the orders still need it.
async function assertNoOpenJobWork(id) {
  const open = await JobWorkOrder.countDocuments({ jobWorker: id, status: { $nin: ['completed', 'cancelled'] } });
  if (open) {
    throw AppError.conflict(`This job worker has ${open} job work order(s) that are not finished. Close or cancel them first.`, 'OPEN_JOB_WORK');
  }
}

function makePartnerService(Model, prefix, label) {
  // The next automatic code that nobody has typed in by hand (or imported)
  // already, so "SUP-0001" entered manually doesn't make the next new
  // supplier fail with a duplicate code.
  async function freeCode(session) {
    for (let i = 0; i < 1000; i += 1) {
      const code = await nextPartnerCode(prefix, session);
      if (!(await Model.exists({ code }).session(session))) return code;
    }
    throw AppError.conflict(`Could not find a free ${label.toLowerCase()} code; type one in`, 'CODE_TAKEN');
  }

  async function list(query) {
    const filter = {};
    if (query.active !== undefined) filter.active = query.active;
    // Suppliers only (the customer validator doesn't accept it).
    if (query.jobWorker !== undefined) filter.jobWorker = query.jobWorker;
    if (query.search) {
      const rx = new RegExp(escapeRegex(query.search), 'i');
      filter.$or = [{ name: rx }, { code: rx }, { contactPerson: rx }, { email: rx }];
    }
    return paginate(Model, filter, query, { sort: { name: 1 } });
  }

  async function get(id) {
    const doc = await Model.findById(id).lean();
    if (!doc) throw AppError.notFound(label);
    return doc;
  }

  async function create(data, user) {
    return runInTransaction(async (session) => {
      const code = data.code ? data.code.toUpperCase() : await freeCode(session);
      const whatsapp = whatsappUpdate(data, {}, user);
      const doc = new Model({ ...withoutWhatsApp(data), code, ...(whatsapp && { whatsapp }) });
      await doc.save({ session });
      await audit.record({ user, action: `${label.toLowerCase()}.create`, entity: label, entityId: doc._id, summary: `Created ${label.toLowerCase()} ${doc.code} ${doc.name}${consentNote({}, whatsapp)}`, session });
      return doc;
    });
  }

  async function update(id, data, user) {
    // The code is fixed once created (documents refer to it), so it is ignored here.
    const rest = Object.fromEntries(Object.entries(data).filter(([k]) => k !== 'code'));
    const changes = withoutWhatsApp(rest);
    if (Model === Supplier && changes.jobWorker === false) await assertNoOpenJobWork(id);
    let before;
    if (WHATSAPP_FIELDS.some((k) => rest[k] !== undefined)) {
      const current = await Model.findById(id).select('whatsapp').lean();
      if (!current) throw AppError.notFound(label);
      before = current.whatsapp || {};
      changes.whatsapp = whatsappUpdate(rest, before, user);
    }
    const doc = await Model.findByIdAndUpdate(id, changes, { new: true, runValidators: true });
    if (!doc) throw AppError.notFound(label);
    await audit.record({ user, action: `${label.toLowerCase()}.update`, entity: label, entityId: doc._id, summary: `Updated ${doc.code}${consentNote(before, changes.whatsapp)}`, metadata: changes });
    return doc;
  }

  return { list, get, create, update };
}

module.exports = {
  suppliers: makePartnerService(Supplier, 'SUP', 'Supplier'),
  customers: makePartnerService(Customer, 'CUS', 'Customer'),
};
