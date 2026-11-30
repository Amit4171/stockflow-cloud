// HTTP layer for the customer's subscription (quote, checkout, verify, plan
// change), the Razorpay webhook, and the platform owner's screens. All
// pricing decisions are made in billing/billingService.js, never here.

const billing = require('../billing/billingService');
const platform = require('../services/platformService');
const reminders = require('../billing/reminderService');
const reminderJob = require('../jobs/reminderJob');
const mail = require('../notifications/mail');
const platformAudit = require('../services/platformAuditService');
const quotes = require('../billing/quoteService');
const priceBooks = require('../billing/priceBookService');
const history = require('../billing/historyService');

// Runs an owner action and, only if it succeeds, writes it to the platform
// audit log. `describe` turns the request + result into { action, tenant, summary }.
const audited = (handler, describe, status = 200) => async (req, res) => {
  const result = await handler(req);
  await platformAudit.record(req, describe(req, result));
  res.status(status).json({ data: result });
};

module.exports = {
  catalog: (_req, res) => res.json({ data: billing.catalog() }),
  overview: async (_req, res) => res.json({ data: await billing.overview() }),
  quote: async (req, res) => res.json({ data: await billing.quoteFor(req.valid.body.selection) }),
  checkout: async (req, res) => res.status(201).json({ data: await billing.checkout(req.valid.body.selection, req.user) }),
  verify: async (req, res) => res.json({ data: await billing.verify(req.valid.body) }),
  change: async (req, res) => res.json({ data: await billing.scheduleChange(req.valid.body.selection, req.user) }),
  cancelChange: async (req, res) => res.json({ data: await billing.cancelScheduledChange(req.user) }),
  invoice: async (req, res) => res.json({ data: await billing.getInvoice(req.valid.params.id) }),
  mockPay: (req, res) => res.json({ data: billing.simulatePayment(req.valid.body.orderId) }),

  // Stage 10: requests and quotes, entitlement history.
  quotes: async (req, res) => res.json({ data: await quotes.listOwn(req.valid.query) }),
  getQuote: async (req, res) => res.json({ data: await quotes.getOwn(req.valid.params.id) }),
  requestQuote: async (req, res) => res.status(201).json({ data: await quotes.request(req.valid.body, req.user) }),
  acceptQuote: async (req, res) => res.json({ data: await quotes.accept(req.valid.params.id, req.user) }),
  declineQuote: async (req, res) => res.json({ data: await quotes.decline(req.valid.params.id, req.valid.body, req.user) }),
  withdrawQuote: async (req, res) => res.json({ data: await quotes.withdraw(req.valid.params.id, req.user) }),
  quoteCheckout: async (req, res) => res.status(201).json({ data: await quotes.checkout(req.valid.params.id, req.user) }),
  history: async (req, res) => res.json(await history.listOwn(req.valid.query)),

  // Razorpay -> us. Body is the raw Buffer (see app.js). Always answer quickly;
  // Razorpay retries anything that isn't a 2xx for 24 hours.
  async webhook(req, res) {
    const result = await billing.handleWebhook(req.body, req.get('x-razorpay-signature'), req.get('x-razorpay-event-id'));
    res.json({ ok: true, ...result });
  },
};

module.exports.platform = {
  summary: async (_req, res) => res.json({ data: await platform.summary() }),
  tenants: async (_req, res) => res.json({ data: await platform.listTenants() }),
  payments: async (_req, res) => res.json({ data: await platform.recentPayments() }),
  auditLogs: async (req, res) => res.json(await platformAudit.list(req.valid.query)),

  createCompany: audited(
    (req) => platform.createCompany(req.valid.body, req.user),
    (req, r) => ({ action: 'tenant.create', tenant: r.company._id, summary: `Added customer ${r.company.name} (admin ${r.admin.email})`, metadata: { loginEmailed: Boolean(r.email) } }),
    201,
  ),
  recordPayment: audited(
    (req) => billing.recordOfflinePayment(req.valid.params.id, req.valid.body, req.user),
    (req, r) => ({ action: 'payment.record', tenant: req.valid.params.id, summary: `Recorded an offline payment${r?.invoiceNumber ? ` (${r.invoiceNumber})` : ''}`, metadata: { selection: req.valid.body.selection, method: req.valid.body.method, reference: req.valid.body.reference } }),
    201,
  ),
  extendTrial: audited(
    (req) => platform.extendTrial(req.valid.params.id, req.valid.body.days, req.user),
    (req, t) => ({ action: 'tenant.extend_trial', tenant: t._id, summary: `Extended ${t.name}'s trial by ${req.valid.body.days} days`, metadata: { trialEndsAt: t.subscription?.trialEndsAt } }),
  ),
  setActive: audited(
    (req) => platform.setActive(req.valid.params.id, req.valid.body.active, req.user),
    (req, t) => ({ action: req.valid.body.active ? 'tenant.reactivate' : 'tenant.suspend', tenant: t._id, summary: `${req.valid.body.active ? 'Reactivated' : 'Suspended'} ${t.name}` }),
  ),

  // ---- Stage 10: one company, contracts, quotes, price book, integration health
  tenant: async (req, res) => res.json({ data: await platform.tenantDetail(req.valid.params.id) }),
  tenantHistory: async (req, res) => res.json(await history.listFor(req.valid.params.id, req.valid.query)),
  updateContract: audited(
    (req) => platform.updateContract(req.valid.params.id, req.valid.body, req.user),
    (req, r) => ({ action: 'contract.update', tenant: req.valid.params.id, summary: `Changed the contract of ${r.company.name}${req.valid.body.reason ? `: ${req.valid.body.reason}` : ''}`, metadata: req.valid.body }),
  ),
  endContract: audited(
    (req) => platform.endContract(req.valid.params.id, req.valid.body, req.user),
    (req, r) => ({ action: 'contract.end', tenant: req.valid.params.id, summary: `Ended the contract of ${r.company.name}`, metadata: req.valid.body }),
  ),
  quotes: async (req, res) => res.json({ data: await quotes.listAll(req.valid.query) }),
  getQuote: async (req, res) => res.json({ data: await quotes.getAny(req.valid.params.id) }),
  createQuote: audited(
    (req) => quotes.createForCompany(req.valid.params.id, req.valid.body, req.user),
    (req, q) => ({ action: 'quote.create', tenant: req.valid.params.id, summary: `Sent quote ${q.number} to ${q.company.name}: ₹${q.offer.periodPrice} per ${q.offer.selection.cycle === 'yearly' ? 'year' : 'month'}`, metadata: { quote: q.number } }),
    201,
  ),
  sendQuote: audited(
    (req) => quotes.sendQuote(req.valid.params.id, req.valid.body, req.user),
    (req, q) => ({ action: 'quote.send', tenant: q.company._id, summary: `${q.offer.revision ? 'Revised' : 'Sent'} quote ${q.number} to ${q.company.name}: ₹${q.offer.periodPrice} per ${q.offer.selection.cycle === 'yearly' ? 'year' : 'month'}`, metadata: { quote: q.number, revision: q.offer.revision } }),
  ),
  closeQuote: audited(
    (req) => quotes.close(req.valid.params.id, req.valid.body, req.user),
    (req, q) => ({ action: 'quote.close', tenant: q.company._id, summary: `${q.status === 'rejected' ? 'Turned down request' : 'Cancelled quote'} ${q.number}: ${req.valid.body.reason}` }),
  ),
  quotePayment: audited(
    (req) => quotes.recordPayment(req.valid.params.id, req.valid.body, req.user),
    (req, r) => ({ action: 'quote.payment', tenant: r.quote.company._id, summary: `Recorded an offline payment for quote ${r.quote.number} (${r.payment.invoiceNumber})`, metadata: { method: req.valid.body.method, reference: req.valid.body.reference } }),
    201,
  ),
  activateQuote: audited(
    (req) => quotes.activateWithoutPayment(req.valid.params.id, req.valid.body, req.user),
    (req, q) => ({ action: 'quote.activate', tenant: q.company._id, summary: `Activated quote ${q.number} without a payment: ${req.valid.body.note}` }),
  ),
  priceBooks: async (_req, res) => res.json({ data: await priceBooks.list() }),
  priceBook: async (req, res) => res.json({ data: await priceBooks.get(req.valid.params.version) }),
  createPriceBook: audited(
    (req) => priceBooks.createDraft(req.valid.body, req.user),
    (req, b) => ({ action: 'price_book.draft', summary: `Started price book draft v${b.version}` }),
    201,
  ),
  updatePriceBook: audited(
    (req) => priceBooks.updateDraft(req.valid.params.version, req.valid.body, req.user),
    (req, b) => ({ action: 'price_book.edit', summary: `Edited price book draft v${b.version}`, metadata: { changes: b.changes } }),
  ),
  publishPriceBook: audited(
    (req) => priceBooks.publish(req.valid.params.version, req.valid.body, req.user),
    (req, b) => ({ action: 'price_book.publish', summary: `Published price book v${b.version}, in force from ${new Date(b.effectiveFrom).toISOString().slice(0, 16).replace('T', ' ')} UTC (${b.changes.length} change${b.changes.length === 1 ? '' : 's'})`, metadata: { changes: b.changes, effectiveFrom: b.effectiveFrom } }),
  ),
  discardPriceBook: audited(
    (req) => priceBooks.discard(req.valid.params.version),
    (req) => ({ action: 'price_book.discard', summary: `Discarded price book draft v${req.valid.params.version}` }),
  ),
  integrationHealth: async (_req, res) => res.json({ data: await platform.integrationHealth() }),

  // Reminders and emails
  remind: audited(
    (req) => reminders.remindNow(req.valid.params.id, req.user),
    (req) => ({ action: 'tenant.remind', tenant: req.valid.params.id, summary: 'Sent a payment reminder by hand' }),
    201,
  ),
  emails: async (_req, res) => res.json({ data: { emails: await reminders.recentEmails(), mail: mail.status(), automation: reminderJob.status() } }),
  runReminders: audited(
    () => reminderJob.runOnce(),
    () => ({ action: 'reminders.run', summary: 'Ran the reminder check by hand' }),
  ),
  testEmail: audited(
    (req) => mail.sendTest(req.valid.body.to, req.user),
    (req) => ({ action: 'email.test', summary: `Sent a test email to ${req.valid.body.to}` }),
    201,
  ),
};
