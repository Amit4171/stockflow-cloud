// The whole API surface in one file, on purpose: reading top to bottom shows
// every endpoint with its guards (login, role, plan module, read-only check)
// and input validation. New endpoints must follow the same pattern.

const { Router } = require('express');
const { authLimiter, payLimiter, resetLimiter } = require('../security/rateLimits');
const { authenticate, authorize, requireModule, requireAnyModule, writeGuard, requirePlatformAdmin } = require('../middleware/auth');
const validate = require('../middleware/validate');
const { idParam } = require('../validators/common');
const authV = require('../validators/authValidators');
const masterV = require('../validators/masterValidators');
const opV = require('../validators/operationValidators');
const billV = require('../validators/billingValidators');

const auth = require('../controllers/authController');
const units = require('../controllers/unitController');
const users = require('../controllers/userController');
const products = require('../controllers/productController');
const inventory = require('../controllers/inventoryController');
const oauthCtl = require('../controllers/oauthController');
const { suppliers, customers } = require('../controllers/partnerController');
const purchases = require('../controllers/purchaseController');
const mfg = require('../controllers/manufacturingController');
const transfers = require('../controllers/transferController');
const sales = require('../controllers/salesController');
const reports = require('../controllers/reportController');
const billing = require('../controllers/billingController');
const warehouses = require('../controllers/warehouseController');
const skus = require('../controllers/companySkuController');
const engine = require('../controllers/stockEngineController');
const { idempotency } = require('../middleware/idempotency');
const importsCtl = require('../controllers/importController');
const tallyCtl = require('../controllers/tallyController');
const intV = require('../validators/integrationValidators');
const intCtl = require('../controllers/integrationController');
const brandsCtl = require('../controllers/brandController');
const jobWorkCtl = require('../controllers/jobWorkController');
const express = require('express');

const router = Router();
const id = { params: idParam };

router.get('/health', (_req, res) => res.json({ status: 'ok', time: new Date().toISOString() }));

// ---- Auth (public) ----
router.post('/auth/register', authLimiter, validate({ body: authV.register }), auth.register);
router.post('/auth/login', authLimiter, validate({ body: authV.login }), auth.login);
router.post('/auth/logout', auth.logout);
router.post('/auth/forgot-password', resetLimiter, validate({ body: authV.forgotPassword }), auth.forgotPassword);
router.post('/auth/reset-password', resetLimiter, validate({ body: authV.resetPassword }), auth.resetPassword);
// The price list is public so the sign-up page can show it.
router.get('/billing/catalog', billing.catalog);

// Everything below needs a valid token, and runs inside the caller's company.
router.use(authenticate);
router.get('/auth/me', auth.me);
// Before the read-only guard: a lapsed account must still be able to change its password.
router.post('/auth/change-password', authLimiter, validate({ body: authV.changePassword }), auth.changePassword);
// A lapsed subscription turns the account read-only (billing stays open).
router.use(writeGuard);
// Retried requests with the same Idempotency-Key header get the first answer back.
router.use(idempotency());

// ---- Billing: the customer's own subscription ----
const billingAdmin = authorize('billing:manage');
const sel = { body: billV.withSelection };
router.get('/billing/subscription', billing.overview);
router.post('/billing/quote', validate(sel), billing.quote);
router.post('/billing/checkout', billingAdmin, payLimiter, validate(sel), billing.checkout);
router.post('/billing/verify', billingAdmin, payLimiter, validate({ body: billV.verify }), billing.verify);
router.post('/billing/change', billingAdmin, validate(sel), billing.change);
router.delete('/billing/change', billingAdmin, billing.cancelChange);
router.get('/billing/invoices/:id', billingAdmin, validate(id), billing.invoice);
router.post('/billing/mock/pay', billingAdmin, validate({ body: billV.mockPay }), billing.mockPay);
// Stage 10: ask for a quote, accept or decline it, pay it; entitlement history.
router.get('/billing/quotes', billingAdmin, validate({ query: billV.ownQuotesQuery }), billing.quotes);
router.post('/billing/quotes', billingAdmin, validate({ body: billV.quoteRequest }), billing.requestQuote);
router.get('/billing/quotes/:id', billingAdmin, validate(id), billing.getQuote);
router.post('/billing/quotes/:id/accept', billingAdmin, validate(id), billing.acceptQuote);
router.post('/billing/quotes/:id/decline', billingAdmin, validate({ ...id, body: billV.quoteDecline }), billing.declineQuote);
router.post('/billing/quotes/:id/withdraw', billingAdmin, validate(id), billing.withdrawQuote);
router.post('/billing/quotes/:id/checkout', billingAdmin, payLimiter, validate(id), billing.quoteCheckout);
router.get('/billing/history', billingAdmin, validate({ query: billV.historyQuery }), billing.history);

// ---- Platform: the StockFlow team's view across all companies ----
router.get('/platform/summary', requirePlatformAdmin, billing.platform.summary);
router.get('/platform/tenants', requirePlatformAdmin, billing.platform.tenants);
router.post('/platform/tenants', requirePlatformAdmin, validate({ body: billV.createCompany }), billing.platform.createCompany);
router.get('/platform/payments', requirePlatformAdmin, billing.platform.payments);
router.post('/platform/tenants/:id/payments', requirePlatformAdmin, validate({ ...id, body: billV.offlinePayment }), billing.platform.recordPayment);
router.post('/platform/tenants/:id/extend-trial', requirePlatformAdmin, validate({ ...id, body: billV.extendTrial }), billing.platform.extendTrial);
router.patch('/platform/tenants/:id', requirePlatformAdmin, validate({ ...id, body: billV.setActive }), billing.platform.setActive);
router.post('/platform/tenants/:id/remind', requirePlatformAdmin, validate(id), billing.platform.remind);
router.get('/platform/emails', requirePlatformAdmin, billing.platform.emails);
router.get('/platform/audit-logs', requirePlatformAdmin, validate({ query: billV.platformAuditQuery }), billing.platform.auditLogs);
router.post('/platform/reminders/run', requirePlatformAdmin, billing.platform.runReminders);
router.post('/platform/emails/test', requirePlatformAdmin, validate({ body: billV.testEmail }), billing.platform.testEmail);
// Stage 10: Owner Control Centre - one company in detail, contracts, quotes,
// the price book and integration health across companies.
const ownerOnly = requirePlatformAdmin;
const version = { params: billV.versionParam };
router.get('/platform/tenants/:id', ownerOnly, validate(id), billing.platform.tenant);
router.get('/platform/tenants/:id/history', ownerOnly, validate({ ...id, query: billV.historyQuery }), billing.platform.tenantHistory);
router.patch('/platform/tenants/:id/contract', ownerOnly, validate({ ...id, body: billV.contractUpdate }), billing.platform.updateContract);
router.post('/platform/tenants/:id/contract/end', ownerOnly, validate({ ...id, body: billV.contractEnd }), billing.platform.endContract);
router.post('/platform/tenants/:id/quotes', ownerOnly, validate({ ...id, body: billV.quoteOffer }), billing.platform.createQuote);
router.get('/platform/quotes', ownerOnly, validate({ query: billV.quoteListQuery }), billing.platform.quotes);
router.get('/platform/quotes/:id', ownerOnly, validate(id), billing.platform.getQuote);
router.post('/platform/quotes/:id/quote', ownerOnly, validate({ ...id, body: billV.quoteOffer }), billing.platform.sendQuote);
router.post('/platform/quotes/:id/close', ownerOnly, validate({ ...id, body: billV.quoteClose }), billing.platform.closeQuote);
router.post('/platform/quotes/:id/payments', ownerOnly, validate({ ...id, body: billV.quotePayment }), billing.platform.quotePayment);
router.post('/platform/quotes/:id/activate', ownerOnly, validate({ ...id, body: billV.quoteActivate }), billing.platform.activateQuote);
router.get('/platform/price-books', ownerOnly, billing.platform.priceBooks);
router.post('/platform/price-books', ownerOnly, validate({ body: billV.priceBookDraft }), billing.platform.createPriceBook);
router.get('/platform/price-books/:version', ownerOnly, validate(version), billing.platform.priceBook);
router.patch('/platform/price-books/:version', ownerOnly, validate({ ...version, body: billV.priceBookUpdate }), billing.platform.updatePriceBook);
router.post('/platform/price-books/:version/publish', ownerOnly, validate({ ...version, body: billV.priceBookPublish }), billing.platform.publishPriceBook);
router.delete('/platform/price-books/:version', ownerOnly, validate(version), billing.platform.discardPriceBook);
router.get('/platform/integrations/health', ownerOnly, billing.platform.integrationHealth);

// Which plan module each group of routes belongs to (see config/pricing.js).
// Inventory core - units, users, items, stock, dashboard, stock report,
// audit log - comes with every plan, so those routes have no module check.
const purchasing = requireModule('purchasing');
const salesMod = requireModule('sales');
const transfersMod = requireModule('transfers');
const manufacturing = requireModule('manufacturing');
const jobWorkMod = requireModule('jobwork');

// ---- Business units ----
router.get('/units', units.list);
router.post('/units', authorize('units:manage'), validate({ body: masterV.unitBody }), units.create);
router.get('/units/:id', validate(id), units.get);
router.patch('/units/:id', authorize('units:manage'), validate({ ...id, body: masterV.unitUpdate }), units.update);
router.get('/units/:id/members', authorize('units:manage'), validate(id), units.members);

// ---- Brands (Stage 9) ----
// Listing is open to everyone (brands label units and SKUs); the overview only
// counts units the caller can see; details and changes are admin-only.
router.get('/brands', validate({ query: masterV.brandQuery }), brandsCtl.list);
router.get('/brands/overview', brandsCtl.overview);
router.post('/brands', authorize('brands:manage'), validate({ body: masterV.brandCreate }), brandsCtl.create);
router.get('/brands/:id', authorize('brands:manage'), validate(id), brandsCtl.get);
router.patch('/brands/:id', authorize('brands:manage'), validate({ ...id, body: masterV.brandUpdate }), brandsCtl.update);

// ---- Warehouses (inside a unit) and company SKUs - part of the inventory core ----
router.get('/warehouses', validate({ query: masterV.warehouseQuery }), warehouses.list);
router.post('/warehouses', authorize('warehouses:manage'), validate({ body: masterV.warehouseCreate }), warehouses.create);
router.get('/warehouses/:id', validate(id), warehouses.get);
router.patch('/warehouses/:id', authorize('warehouses:manage'), validate({ ...id, body: masterV.warehouseUpdate }), warehouses.update);

router.get('/skus', validate({ query: masterV.skuQuery }), skus.list);
router.post('/skus', authorize('skus:write'), validate({ body: masterV.skuCreate }), skus.create);
router.get('/skus/:id', validate(id), skus.get);
router.patch('/skus/:id', authorize('skus:write'), validate({ ...id, body: masterV.skuUpdate }), skus.update);

// ---- Users ----
router.get('/users', authorize('users:manage'), validate({ query: masterV.userQuery }), users.list);
router.post('/users', authorize('users:manage'), validate({ body: masterV.userCreate }), users.create);
router.patch('/users/:id', authorize('users:manage'), validate({ ...id, body: masterV.userUpdate }), users.update);

// ---- Products ----
router.get('/products', validate({ query: masterV.productQuery }), products.list);
router.post('/products', authorize('products:write'), validate({ body: masterV.productCreate }), products.create);
router.get('/products/:id', validate(id), products.get);
router.get('/products/:id/equivalents', validate(id), products.equivalents);
router.patch('/products/:id', authorize('products:write'), validate({ ...id, body: masterV.productUpdate }), products.update);

// ---- Inventory ----
router.get('/inventory', validate({ query: opV.inventoryQuery }), inventory.list);
router.get('/inventory/low-stock', validate({ query: opV.inventoryQuery }), inventory.lowStock);
router.get('/inventory/movements', validate({ query: opV.movementQuery }), inventory.movements);
router.post('/inventory/adjust', authorize('inventory:adjust'), validate({ body: opV.adjustment }), inventory.adjust);
router.post('/inventory/move', authorize('inventory:move'), validate({ body: opV.warehouseMove }), inventory.move);
router.post('/inventory/hold', authorize('inventory:hold'), validate({ body: opV.hold }), inventory.hold);
router.post('/inventory/release', authorize('inventory:hold'), validate({ body: opV.hold }), inventory.release);
router.post('/inventory/safety', authorize('inventory:hold'), validate({ body: opV.safety }), inventory.safety);
// What sales channels may sell, per company SKU (physical - reserved - blocked - safety - buffer).
router.get('/inventory/availability', validate({ query: opV.availabilityQuery }), engine.availability);

// ---- Stock files (CSV / Excel) - inventory core ----
// The file is the raw request body; 10 MB matches security/uploads.js.
const importWrite = authorize('imports:write');
router.get('/imports/template.csv', importsCtl.template);
router.get('/imports', importWrite, validate({ query: opV.importQuery }), importsCtl.list);
router.post('/imports', importWrite, express.raw({ type: () => true, limit: '10mb' }), validate({ query: opV.importUploadQuery }), importsCtl.upload);
router.get('/imports/:id', importWrite, validate(id), importsCtl.get);
router.get('/imports/:id/rows', importWrite, validate({ ...id, query: opV.importRowsQuery }), importsCtl.rows);
router.get('/imports/:id/problems.csv', importWrite, validate(id), importsCtl.problems);
router.post('/imports/:id/preview', importWrite, validate({ ...id, body: opV.importPreview }), importsCtl.preview);
router.post('/imports/:id/confirm', importWrite, validate({ ...id, body: opV.importConfirm }), importsCtl.confirm);
router.post('/imports/:id/review', importWrite, validate({ ...id, body: opV.importReview }), importsCtl.review);
router.post('/imports/:id/cancel', importWrite, validate(id), importsCtl.cancel);

// ---- What each sales channel is shown (shares / caps per SKU) ----
router.get('/channel-stock', validate({ query: opV.channelStockQuery }), importsCtl.distribution);
router.put('/channel-stock/allocation', authorize('channels:allocate'), validate({ body: opV.allocationUpsert }), importsCtl.setAllocation);

// ---- TallyPrime (Stage 5). The bridge's own API is routes/tallyBridge.js ----
const intRead = authorize('integrations:read');
const intManage = authorize('integrations:manage');
const intOperate = authorize('integrations:operate');
const posting = { params: intV.postingParams };
router.get('/integrations/tally', intRead, tallyCtl.list);
router.post('/integrations/tally', intManage, validate({ body: intV.tallyCreate }), tallyCtl.create);
router.get('/integrations/tally/:id', intRead, validate(id), tallyCtl.get);
router.patch('/integrations/tally/:id', intManage, validate({ ...id, body: intV.tallyUpdate }), tallyCtl.update);
router.delete('/integrations/tally/:id', intManage, validate(id), tallyCtl.remove);
router.post('/integrations/tally/:id/pairing', intManage, validate(id), tallyCtl.newPairing);
router.post('/integrations/tally/:id/revoke', intManage, validate(id), tallyCtl.revoke);
router.post('/integrations/tally/:id/commands', intOperate, validate({ ...id, body: intV.tallyCommand }), tallyCtl.command);
router.get('/integrations/tally/:id/items', intRead, validate({ ...id, query: intV.tallyItemQuery }), tallyCtl.items);
router.get('/integrations/tally/:id/tally-items', intRead, validate({ ...id, query: intV.tallyExternalQuery }), tallyCtl.tallyItems);
router.put('/integrations/tally/:id/items', intManage, validate({ ...id, body: intV.tallyLink }), tallyCtl.setLink);
router.post('/integrations/tally/:id/items/auto-match', intManage, validate(id), tallyCtl.autoMatch);
router.get('/integrations/tally/:id/stock', intRead, validate(id), tallyCtl.stock);
router.post('/integrations/tally/:id/stock/count', authorize('imports:write'), intRead, validate({ ...id, body: intV.tallyStockCount }), tallyCtl.stockCount);
router.get('/integrations/tally/:id/postings', intRead, validate({ ...id, query: intV.postingQuery }), tallyCtl.postings);
router.post('/integrations/tally/:id/postings/collect', intOperate, validate(id), tallyCtl.collect);
router.get('/integrations/tally/:id/postings/:postingId', intRead, validate(posting), tallyCtl.posting);
router.post('/integrations/tally/:id/postings/:postingId/retry', intOperate, validate(posting), tallyCtl.retryPosting);
router.post('/integrations/tally/:id/postings/:postingId/skip', intOperate, validate({ ...posting, body: intV.postingSkip }), tallyCtl.skipPosting);
router.get('/integrations/tally/:id/history', intRead, validate({ ...id, query: intV.logQuery }), tallyCtl.history);

// ---- Integration Control Centre (Stage 6): every connection, plus set-up
// and sync for API connectors. Webhooks arrive at routes/webhooks.js ----
const hook = { params: intV.webhookParams };
router.get('/integrations', intRead, intCtl.overview);
router.get('/integrations/providers', intRead, intCtl.providers);
router.post('/integrations', intManage, validate({ body: intV.connectionCreate }), intCtl.create);
router.get('/integrations/:id', intRead, validate(id), intCtl.get);
router.patch('/integrations/:id', intManage, validate({ ...id, body: intV.connectionUpdate }), intCtl.update);
router.delete('/integrations/:id', intManage, validate(id), intCtl.remove);
router.put('/integrations/:id/credentials', intManage, validate({ ...id, body: intV.credentials }), intCtl.credentials);
router.post('/integrations/:id/webhook-key', intManage, validate(id), intCtl.rotateWebhook);
router.post('/integrations/:id/run', intOperate, validate({ ...id, body: intV.syncRun }), intCtl.run);
router.get('/integrations/:id/history', intRead, validate({ ...id, query: intV.logQuery }), intCtl.history);
router.get('/integrations/:id/jobs', intRead, validate(id), intCtl.jobs);
router.get('/integrations/:id/items', intRead, validate({ ...id, query: intV.itemQuery }), intCtl.items);
router.get('/integrations/:id/external-items', intRead, validate({ ...id, query: intV.externalQuery }), intCtl.externalItems);
router.put('/integrations/:id/items', intManage, validate({ ...id, body: intV.itemLink }), intCtl.setLink);
router.post('/integrations/:id/items/auto-match', intManage, validate(id), intCtl.autoMatch);
router.get('/integrations/:id/webhooks', intRead, validate({ ...id, query: intV.webhookQuery }), intCtl.webhooks);
router.post('/integrations/:id/webhooks/:inboxId/retry', intOperate, validate(hook), intCtl.retryWebhook);
router.get('/integrations/:id/simulator', intRead, validate(id), intCtl.simulator);
router.post('/integrations/:id/simulate', intOperate, validate({ ...id, body: intV.simulate }), intCtl.simulate);
router.post('/integrations/:id/oauth/start', intManage, validate(id), oauthCtl.start);

// ---- WhatsApp Business (Stage 8). Reading the log stays open after a
// downgrade; sending needs the module ----
const waMod = requireModule('whatsapp');
const waMsg = { params: intV.waMessageParams };
router.get('/integrations/:id/whatsapp/templates', intRead, validate(id), intCtl.waTemplates);
router.post('/integrations/:id/whatsapp/templates/sync', intOperate, waMod, validate(id), intCtl.waSyncTemplates);
router.get('/integrations/:id/whatsapp/messages', intRead, validate({ ...id, query: intV.waMessageQuery }), intCtl.waMessages);
router.post('/integrations/:id/whatsapp/messages', intOperate, waMod, validate({ ...id, body: intV.waSend }), intCtl.waSend);
router.post('/integrations/:id/whatsapp/run', intOperate, waMod, validate(id), intCtl.waRun);
router.post('/integrations/:id/whatsapp/messages/:messageId/retry', intOperate, waMod, validate(waMsg), intCtl.waRetry);
router.post('/integrations/:id/whatsapp/messages/:messageId/simulate', intOperate, waMod, validate({ ...waMsg, body: intV.waSimulate }), intCtl.waSimulate);

// ---- Stock rules, stock checks, background jobs ----
router.get('/settings/stock-policy', engine.getPolicy);
router.patch('/settings/stock-policy', authorize('settings:stock'), validate({ body: opV.stockPolicy }), engine.updatePolicy);
router.get('/reconciliation', authorize('inventory:reconcile'), validate({ query: opV.reconcileQuery }), engine.listRuns);
router.post('/reconciliation', authorize('inventory:reconcile'), validate({ body: opV.reconcileRun }), engine.runCheck);
router.get('/reconciliation/:id', authorize('inventory:reconcile'), validate(id), engine.getRun);
router.post('/reconciliation/:id/fix', authorize('inventory:reconcile_fix'), validate(id), engine.fixRun);
router.get('/jobs', authorize('jobs:manage'), validate({ query: opV.jobQuery }), engine.listJobs);
router.post('/jobs/:id/retry', authorize('jobs:manage'), validate(id), engine.retryJob);

// ---- Suppliers & customers ----
// Suppliers serve purchasing and job work (job workers are suppliers).
const partnerRoutes = [
  ['suppliers', suppliers, requireAnyModule('purchasing', 'jobwork'), { query: masterV.supplierQuery, body: masterV.supplierBody, update: masterV.supplierUpdate }],
  ['customers', customers, salesMod, { query: masterV.partnerQuery, body: masterV.partnerBody, update: masterV.partnerUpdate }],
];
for (const [path, ctrl, mod, v] of partnerRoutes) {
  router.get(`/${path}`, mod, validate({ query: v.query }), ctrl.list);
  router.post(`/${path}`, mod, authorize('partners:write'), validate({ body: v.body }), ctrl.create);
  router.get(`/${path}/:id`, mod, validate(id), ctrl.get);
  router.patch(`/${path}/:id`, mod, authorize('partners:write'), validate({ ...id, body: v.update }), ctrl.update);
}

// ---- Purchasing ----
router.get('/purchases', purchasing, validate({ query: opV.purchaseQuery }), purchases.list);
router.post('/purchases', purchasing, authorize('purchases:write'), validate({ body: opV.purchaseCreate }), purchases.create);
router.get('/purchases/:id', purchasing, validate(id), purchases.get);
router.post('/purchases/:id/cancel', purchasing, authorize('purchases:write'), validate(id), purchases.cancel);
router.post('/purchases/:id/close', purchasing, authorize('purchases:write'), validate(id), purchases.close);
router.get('/receipts', purchasing, validate({ query: opV.receiptQuery }), purchases.listReceipts);
router.post('/receipts', purchasing, authorize('receipts:write'), validate({ body: opV.receiptCreate }), purchases.createReceipt);

// ---- Manufacturing ----
router.get('/bom', manufacturing, validate({ query: opV.bomQuery }), mfg.listBoms);
router.post('/bom', manufacturing, authorize('bom:write'), validate({ body: opV.bomCreate }), mfg.createBom);
router.get('/bom/:id', manufacturing, validate(id), mfg.getBom);
router.post('/bom/:id/deactivate', manufacturing, authorize('bom:write'), validate(id), mfg.deactivateBom);

router.get('/production', manufacturing, validate({ query: opV.productionQuery }), mfg.listOrders);
router.post('/production', manufacturing, authorize('production:write'), validate({ body: opV.productionCreate }), mfg.createOrder);
router.get('/production/:id', manufacturing, validate(id), mfg.getOrder);
router.post('/production/:id/start', manufacturing, authorize('production:write'), validate(id), mfg.startOrder);
router.post('/production/:id/complete', manufacturing, authorize('production:write'), validate({ ...id, body: opV.productionComplete }), mfg.completeOrder);
router.post('/production/:id/cancel', manufacturing, authorize('production:write'), validate(id), mfg.cancelOrder);

// ---- Job work (Stage 9) ----
router.get('/job-work', jobWorkMod, validate({ query: opV.jobWorkQuery }), jobWorkCtl.list);
router.get('/job-work/workers', jobWorkMod, validate({ query: opV.jobWorkerSummaryQuery }), jobWorkCtl.workers);
router.post('/job-work', jobWorkMod, authorize('jobwork:write'), validate({ body: opV.jobWorkCreate }), jobWorkCtl.create);
router.get('/job-work/:id', jobWorkMod, validate(id), jobWorkCtl.get);
router.get('/job-work/:id/challans/:number', jobWorkMod, validate({ params: opV.challanParams }), jobWorkCtl.challan);
router.post('/job-work/:id/issue', jobWorkMod, authorize('jobwork:write'), validate({ ...id, body: opV.jobWorkIssue }), jobWorkCtl.issue);
router.post('/job-work/:id/receive', jobWorkMod, authorize('jobwork:write'), validate({ ...id, body: opV.jobWorkReceive }), jobWorkCtl.receive);
router.post('/job-work/:id/return', jobWorkMod, authorize('jobwork:write'), validate({ ...id, body: opV.jobWorkReturn }), jobWorkCtl.returnMaterial);
router.post('/job-work/:id/close', jobWorkMod, authorize('jobwork:close'), validate({ ...id, body: opV.jobWorkClose }), jobWorkCtl.close);
router.post('/job-work/:id/cancel', jobWorkMod, authorize('jobwork:write'), validate({ ...id, body: opV.jobWorkCancel }), jobWorkCtl.cancel);

// ---- Stock transfers ----
router.get('/transfers', transfersMod, validate({ query: opV.transferQuery }), transfers.list);
router.post('/transfers', transfersMod, authorize('transfers:write'), validate({ body: opV.transferCreate }), transfers.create);
router.get('/transfers/:id', transfersMod, validate(id), transfers.get);
router.post('/transfers/:id/dispatch', transfersMod, authorize('transfers:write'), validate(id), transfers.dispatch);
router.post('/transfers/:id/receive', transfersMod, authorize('transfers:write'), validate({ ...id, body: opV.transferAction }), transfers.receive);
router.post('/transfers/:id/cancel', transfersMod, authorize('transfers:write'), validate({ ...id, body: opV.transferAction }), transfers.cancel);

// ---- Sales & invoices ----
router.get('/sales', salesMod, validate({ query: opV.salesQuery }), sales.list);
router.post('/sales', salesMod, authorize('sales:write'), validate({ body: opV.salesCreate }), sales.create);
router.get('/sales/:id', salesMod, validate(id), sales.get);
router.post('/sales/:id/dispatch', salesMod, authorize('sales:write'), validate(id), sales.dispatch);
router.post('/sales/:id/invoice', salesMod, authorize('invoices:write'), validate({ ...id, body: opV.salesInvoice }), sales.invoice);
router.post('/sales/:id/cancel', salesMod, authorize('sales:write'), validate(id), sales.cancel);
// ---- Channel orders (marketplaces, API, manual) - reserve / dispatch / cancel / return ----
// Under the sales module until the integrations module arrives (Stage 6).
router.get('/channel-orders', salesMod, validate({ query: opV.channelOrderQuery }), engine.listChannelOrders);
router.post('/channel-orders', salesMod, authorize('channel_orders:write'), validate({ body: opV.channelOrderCreate }), engine.ingestChannelOrder);
router.get('/channel-orders/:id', salesMod, validate(id), engine.getChannelOrder);
router.post('/channel-orders/:id/dispatch', salesMod, authorize('channel_orders:write'), validate({ ...id, body: opV.channelOrderAction }), engine.dispatchChannelOrder);
router.post('/channel-orders/:id/cancel', salesMod, authorize('channel_orders:write'), validate({ ...id, body: opV.channelOrderAction }), engine.cancelChannelOrder);
router.post('/channel-orders/:id/return', salesMod, authorize('channel_orders:write'), validate({ ...id, body: opV.channelOrderReturn }), engine.returnChannelOrder);
router.get('/invoices', salesMod, validate({ query: opV.invoiceQuery }), sales.listInvoices);
router.get('/invoices/:id', salesMod, validate(id), sales.getInvoice);
router.post('/invoices/:id/pay', salesMod, authorize('invoices:write'), validate(id), sales.payInvoice);

// ---- Reports ----
router.get('/dashboard', validate({ query: opV.reportQuery }), reports.dashboard);
router.get('/reports/stock', validate({ query: opV.reportQuery }), reports.stock);
router.get('/reports/movements', requireModule('reports'), validate({ query: opV.reportQuery }), reports.movements);
router.get('/reports/manufacturing', requireModule('reports', 'manufacturing'), validate({ query: opV.reportQuery }), reports.manufacturing);
router.get('/reports/purchases', requireModule('reports', 'purchasing'), validate({ query: opV.reportQuery }), reports.purchases);
router.get('/reports/sales', requireModule('reports', 'sales'), validate({ query: opV.reportQuery }), reports.sales);
router.get('/audit-logs', authorize('audit:read'), validate({ query: opV.auditQuery }), reports.auditLogs);

module.exports = router;
