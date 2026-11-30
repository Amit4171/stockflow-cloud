// Loads a realistic, fully synthetic data set by driving the real services, so
// every balance in the demo is backed by movements and documents - nothing is
// written to the inventory collection directly.
//
// It creates one fully worked demo company (Aqualine, on a paid Growth plan)
// and four small sample customers in different billing states, so the
// platform owner's screen has something to show.
//
// Usage:  MONGO_URI=... npm run seed            (refuses if data exists)
//         MONGO_URI=... npm run seed -- --reset (wipes the database first)

const mongoose = require('mongoose');
const clock = require('../utils/clock');
const models = require('../models');
const { hashPassword } = require('../services/authService');
const productService = require('../services/productService');
const { suppliers: supplierService, customers: customerService } = require('../services/partnerService');
const purchaseService = require('../services/purchaseService');
const receiptService = require('../services/receiptService');
const bomService = require('../services/bomService');
const production = require('../services/productionService');
const transfers = require('../services/transferService');
const sales = require('../services/salesService');
const billing = require('../billing/billingService');
const { withTenant } = require('../security/tenantContext');
const { defaultWarehouse } = require('../inventory/inventoryService');
const stockService = require('../inventory/stockService');
const channelOrders = require('../inventory/channelOrderService');
const reconciliation = require('../inventory/reconciliationService');
const stockImports = require('../inventory/importService');
const tally = require('../integrations/tally/tallyService');
const brands = require('../services/brandService');
const jobWork = require('../services/jobWorkService');

const DAY = 86400000;

// Small deterministic PRNG so every seed run produces the same numbers.
function rng(seed) {
  let s = seed;
  return (min, max) => {
    s = (s * 1103515245 + 12345) % 2147483648;
    // Low bits of an LCG cycle quickly, so take the high ones.
    return min + (Math.floor(s / 65536) % (max - min + 1));
  };
}

async function seedDemoCompany(log) {
  const rand = rng(42);
  const realNow = Date.now();
  // Follow-up steps are scheduled as `daysAgo - n`, which can land in the
  // future for recent activity. Clamp so nothing is ever dated after today.
  const at = (daysAgo) => {
    const t = realNow - daysAgo * DAY + rand(9, 17) * 3600000;
    return clock.set(new Date(Math.min(t, realNow - 5 * 60000)));
  };

  try {
    // ---------- Units & users ----------
    const [u1, u2] = await models.BusinessUnit.create([
      { code: 'U1', name: 'Existing Business Unit', type: 'trading', description: 'Showroom and distribution. Buys traded goods and sells finished products.', address: 'Peenya Industrial Area, Bengaluru' },
      { code: 'U2', name: 'Manufacturing & Assembly Unit', type: 'manufacturing', description: 'Buys raw materials, assembles faucets, shower sets and mixers.', address: 'Bommasandra Industrial Area, Bengaluru' },
    ]);
    // Warehouses: MAIN in each unit takes all the demo stock; U1 also has a
    // back godown (empty to start) so the warehouse screens show a real split.
    await defaultWarehouse(u1._id);
    await defaultWarehouse(u2._id);
    await models.Warehouse.create({ unit: u1._id, code: 'GD2', name: 'Back godown, Peenya', kind: 'godown', address: 'Plot 14, 2nd Stage, Peenya' });

    const users = {};
    for (const [key, name, email, password, role, units] of [
      ['admin', 'Asha Rao', 'admin@stockflow.dev', 'Admin@123', 'admin', []],
      ['m1', 'Vikram Nair', 'manager.u1@stockflow.dev', 'Manager@123', 'manager', [u1._id]],
      ['m2', 'Priya Menon', 'manager.u2@stockflow.dev', 'Manager@123', 'manager', [u2._id]],
      ['op', 'Ravi Kumar', 'operator.u2@stockflow.dev', 'Operator@123', 'operator', [u2._id]],
      ['viewer', 'Neha Shah', 'viewer@stockflow.dev', 'Viewer@123', 'viewer', [u1._id, u2._id]],
    ]) {
      users[key] = await models.User.create({ name, email, role, units, passwordHash: await hashPassword(password) });
    }
    const admin = users.admin;
    log('Units and users created');

    // ---------- Partners ----------
    at(200);
    const sup = {};
    for (const [key, data] of Object.entries({
      brass: { name: 'Shree Brass Castings', contactPerson: 'Mahesh Patel', email: 'sales@shreebrass.example', phone: '+91 98250 11223', address: 'GIDC Shapar, Rajkot', leadTimeDays: 10, paymentTerms: 'Net 30' },
      cart: { name: 'Precision Cartridges Pvt Ltd', contactPerson: 'Anil Joshi', email: 'orders@precisioncart.example', phone: '+91 99000 45678', address: 'Hosur Road, Bengaluru', leadTimeDays: 7, paymentTerms: 'Net 45' },
      poly: { name: 'Nova Polymers & Hoses', contactPerson: 'Sunita Reddy', email: 'nova@novapoly.example', phone: '+91 90080 22331', address: 'Jigani, Bengaluru', leadTimeDays: 5, paymentTerms: 'Net 30' },
      pack: { name: 'Krishna Packaging', contactPerson: 'Gopal Krishna', email: 'hello@krishnapack.example', phone: '+91 97400 66110', address: 'Hoskote, Bengaluru', leadTimeDays: 3, paymentTerms: 'Advance' },
      aqua: { name: 'Aqua Fittings Distributors', contactPerson: 'Farhan Ali', email: 'trade@aquafittings.example', phone: '+91 98450 77889', address: 'SP Road, Bengaluru', leadTimeDays: 4, paymentTerms: 'Net 15' },
    })) {
      sup[key] = await supplierService.create(data, admin);
    }

    const cus = {};
    for (const [key, data] of Object.entries({
      buildmart: { name: 'BuildMart Retail', contactPerson: 'Karan Mehta', email: 'purchase@buildmart.example', phone: '+91 80 4100 2200', billingAddress: 'Whitefield, Bengaluru' },
      sharma: { name: 'Sharma Sanitary Stores', contactPerson: 'Rakesh Sharma', email: 'sharmasanitary@example.com', phone: '+91 98860 12121', billingAddress: 'Jayanagar, Bengaluru' },
      urban: { name: 'Urban Homes Developers', contactPerson: 'Deepa Iyer', email: 'projects@urbanhomes.example', phone: '+91 80 2555 9090', billingAddress: 'HSR Layout, Bengaluru' },
      coastal: { name: 'Coastal Hotels Group', contactPerson: 'Joseph Dsouza', email: 'procurement@coastalhotels.example', phone: '+91 824 240 1100', billingAddress: 'Mangaluru' },
    })) {
      cus[key] = await customerService.create(data, admin);
    }
    log('Suppliers and customers created');

    // ---------- Items ----------
    const make = (unit, data) => productService.createProduct({ unit: unit._id, ...data }, admin);

    const raw = {
      brass: await make(u2, { name: 'Brass Rod C36000', type: 'raw_material', codePrefix: 'R', uom: 'kg', category: 'Metals', costPrice: 540, reorderLevel: 120, reorderQuantity: 150, preferredSupplier: sup.brass._id }),
      cart: await make(u2, { name: 'Ceramic Cartridge 35mm', type: 'raw_material', codePrefix: 'R', category: 'Valves', costPrice: 140, reorderLevel: 40, reorderQuantity: 80, preferredSupplier: sup.cart._id }),
      handle: await make(u2, { name: 'Chrome Lever Handle', type: 'raw_material', codePrefix: 'R', category: 'Hardware', costPrice: 85, reorderLevel: 40, reorderQuantity: 80, preferredSupplier: sup.cart._id }),
      hose: await make(u2, { name: 'Braided Hose 450mm', type: 'raw_material', codePrefix: 'R', category: 'Hoses', costPrice: 62, reorderLevel: 40, reorderQuantity: 80, preferredSupplier: sup.poly._id }),
      head: await make(u2, { name: 'Shower Head 150mm', type: 'raw_material', codePrefix: 'R', category: 'Showers', costPrice: 310, reorderLevel: 20, reorderQuantity: 30, preferredSupplier: sup.poly._id }),
      kit: await make(u2, { name: 'Mounting Kit', type: 'raw_material', codePrefix: 'R', category: 'Hardware', costPrice: 35, reorderLevel: 30, reorderQuantity: 60, preferredSupplier: sup.cart._id }),
      box: await make(u2, { name: 'Packaging Box', type: 'raw_material', codePrefix: 'R', category: 'Packaging', costPrice: 18, reorderLevel: 40, reorderQuantity: 100, preferredSupplier: sup.pack._id }),
    };

    // Same three finished products in both units: U1-F001 / U2-F001 etc.
    const finished = [
      { name: 'Premium Faucet', codePrefix: 'F', category: 'Faucets', catalogKey: 'PREMIUM-FAUCET', u2Price: 3200, u1Price: 3450 },
      { name: 'Shower Set', codePrefix: 'S', category: 'Showers', catalogKey: 'SHOWER-SET', u2Price: 4800, u1Price: 5150 },
      { name: 'Kitchen Mixer', codePrefix: 'K', category: 'Kitchen', catalogKey: 'KITCHEN-MIXER', u2Price: 5600, u1Price: 5990 },
    ];
    const fg = { u1: {}, u2: {} };
    for (const f of finished) {
      const base = { name: f.name, type: 'finished_good', codePrefix: f.codePrefix, category: f.category, catalogKey: f.catalogKey, reorderLevel: 6, reorderQuantity: 12 };
      fg.u2[f.codePrefix] = await make(u2, { ...base, sellingPrice: f.u2Price });
      fg.u1[f.codePrefix] = await make(u1, { ...base, sellingPrice: f.u1Price });
    }

    const traded = {
      valve: await make(u1, { name: 'Angle Valve 15mm', type: 'finished_good', codePrefix: 'A', category: 'Valves', costPrice: 210, sellingPrice: 340, reorderLevel: 40, reorderQuantity: 100, preferredSupplier: sup.aqua._id }),
      rail: await make(u1, { name: 'Towel Rail 600mm', type: 'finished_good', codePrefix: 'T', category: 'Accessories', costPrice: 690, sellingPrice: 1150, reorderLevel: 10, reorderQuantity: 25, preferredSupplier: sup.aqua._id }),
    };
    log('Items created');

    // ---------- Recipes ----------
    const bom = {
      F: await bomService.createBom({ unit: u2._id, product: fg.u2.F._id, components: [
        { product: raw.brass._id, quantity: 2 }, { product: raw.cart._id, quantity: 1 }, { product: raw.handle._id, quantity: 1 },
        { product: raw.hose._id, quantity: 1 }, { product: raw.kit._id, quantity: 1 }, { product: raw.box._id, quantity: 1 },
      ], notes: '2 kg brass per faucet body' }, admin),
      S: await bomService.createBom({ unit: u2._id, product: fg.u2.S._id, components: [
        { product: raw.brass._id, quantity: 1.5 }, { product: raw.head._id, quantity: 1 }, { product: raw.cart._id, quantity: 1 },
        { product: raw.handle._id, quantity: 1 }, { product: raw.hose._id, quantity: 1 }, { product: raw.box._id, quantity: 1 },
      ] }, admin),
      K: await bomService.createBom({ unit: u2._id, product: fg.u2.K._id, components: [
        { product: raw.brass._id, quantity: 3 }, { product: raw.cart._id, quantity: 2 }, { product: raw.handle._id, quantity: 2 },
        { product: raw.hose._id, quantity: 2 }, { product: raw.kit._id, quantity: 1 }, { product: raw.box._id, quantity: 1 },
      ] }, admin),
    };
    log('Bills of materials created');

    const id = (doc) => doc._id;
    const buy = async (daysAgo, unit, supplier, lines, user, { receive = 1 } = {}) => {
      at(daysAgo);
      const po = await purchaseService.createPurchaseOrder({ unit: unit._id, supplier: supplier._id, lines, expectedDate: new Date(realNow - (daysAgo - 5) * DAY) }, user);
      if (receive > 0) {
        at(daysAgo - 3);
        await receiptService.createReceipt({
          purchaseOrder: po._id,
          lines: lines.map((l) => ({ product: l.product, quantity: Math.round(l.quantity * receive * 1000) / 1000 })),
        }, user);
      }
      return po;
    };
    const produce = async (daysAgo, key, qty, user, { complete = true, start = true } = {}) => {
      at(daysAgo);
      const mo = await production.createProductionOrder({ unit: u2._id, bom: bom[key]._id, quantity: qty }, user);
      if (start) { at(daysAgo - 1); await production.startProductionOrder(mo._id, user); }
      if (complete) { at(daysAgo - 2); await production.completeProductionOrder(mo._id, {}, user); }
      return mo;
    };
    const transfer = async (daysAgo, lines, { receive = true } = {}) => {
      at(daysAgo);
      const tr = await transfers.createTransfer({ fromUnit: u2._id, toUnit: u1._id, dispatch: true, lines }, users.m2);
      if (receive) { at(daysAgo - 1); await transfers.receiveTransfer(tr._id, users.m1); }
      return tr;
    };
    const sell = async (daysAgo, unit, customer, lines, user, { dispatch = true, invoice = true, paid = true } = {}) => {
      at(daysAgo);
      const so = await sales.createSalesOrder({ unit: unit._id, customer: customer._id, lines }, user);
      if (!dispatch) return so;
      at(daysAgo - 1);
      await sales.dispatchSalesOrder(so._id, user);
      if (!invoice) return so;
      const inv = await sales.invoiceSalesOrder(so._id, { dueInDays: 30 }, user);
      if (paid && daysAgo > 20) { at(daysAgo - 18); await sales.markInvoicePaid(inv._id, admin); }
      return so;
    };

    // ---------- The scenario from the project brief (about 6 months ago) ----------
    // U2 buys 100 kg brass, uses 20 kg to make 10 faucets, sends 5 to U1.
    await buy(178, u2, sup.brass, [{ product: id(raw.brass), quantity: 100, unitPrice: 540 }], users.m2);
    await buy(178, u2, sup.cart, [
      { product: id(raw.cart), quantity: 60, unitPrice: 138 }, { product: id(raw.handle), quantity: 60, unitPrice: 84 }, { product: id(raw.kit), quantity: 50, unitPrice: 34 },
    ], users.m2);
    await buy(177, u2, sup.poly, [{ product: id(raw.hose), quantity: 60, unitPrice: 60 }, { product: id(raw.head), quantity: 20, unitPrice: 305 }], users.m2);
    await buy(177, u2, sup.pack, [{ product: id(raw.box), quantity: 80, unitPrice: 18 }], users.m2);
    await produce(172, 'F', 10, users.op);
    await transfer(168, [{ product: id(fg.u2.F), quantity: 5 }]);
    log('Brief scenario replayed');

    // ---------- Six months of regular trading ----------
    for (let month = 0; month < 6; month += 1) {
      const base = 165 - month * 30;
      const brassPrice = 540 + month * 6 + rand(-8, 8);

      await buy(base, u2, sup.brass, [{ product: id(raw.brass), quantity: 50 + rand(0, 1) * 10, unitPrice: brassPrice }], users.m2);
      await buy(base - 1, u2, sup.cart, [
        { product: id(raw.cart), quantity: 30 + rand(0, 1) * 5, unitPrice: 138 + rand(0, 6) },
        { product: id(raw.handle), quantity: 30 + rand(0, 1) * 5, unitPrice: 84 + rand(0, 3) },
        { product: id(raw.kit), quantity: 20, unitPrice: 34 },
      ], users.m2);
      await buy(base - 1, u2, sup.poly, [
        { product: id(raw.hose), quantity: 32, unitPrice: 61 + rand(0, 3) },
        { product: id(raw.head), quantity: month === 5 ? 4 : 9, unitPrice: 305 + rand(0, 10) },
      ], users.m2);
      if (month !== 5) await buy(base - 2, u2, sup.pack, [{ product: id(raw.box), quantity: 30, unitPrice: 18 }], users.m2);

      await produce(base - 5, 'F', 10 + rand(0, 4), users.op);
      await produce(base - 6, 'S', 6 + rand(0, 3), users.op);
      await produce(base - 7, 'K', 4 + rand(0, 2), users.op);

      await transfer(base - 10, [
        { product: id(fg.u2.F), quantity: 5 + rand(0, 2) },
        { product: id(fg.u2.S), quantity: 3 + rand(0, 1) },
        { product: id(fg.u2.K), quantity: 2 },
      ]);

      await buy(base - 3, u1, sup.aqua, [
        { product: id(traded.valve), quantity: 80, unitPrice: 205 + rand(0, 10) },
        { product: id(traded.rail), quantity: month % 2 === 0 ? 20 : 10, unitPrice: 680 + rand(0, 20) },
      ], users.m1);

      // U2 sells wholesale to projects and hotels, U1 sells to retailers.
      await sell(base - 12, u2, month % 2 ? cus.coastal : cus.urban, [
        { product: id(fg.u2.F), quantity: 4 + rand(0, 2) }, { product: id(fg.u2.S), quantity: 2 + rand(0, 1) }, { product: id(fg.u2.K), quantity: 1 + rand(0, 1) },
      ], users.m2);
      await sell(base - 14, u1, cus.buildmart, [
        { product: id(fg.u1.F), quantity: 3 + rand(0, 2) }, { product: id(fg.u1.S), quantity: 2 }, { product: id(traded.valve), quantity: 40 + rand(0, 15) },
      ], users.m1);
      await sell(base - 18, u1, cus.sharma, [
        { product: id(fg.u1.K), quantity: 1 + rand(0, 1) }, { product: id(traded.valve), quantity: 20 + rand(0, 10) }, { product: id(traded.rail), quantity: 6 + rand(0, 4) },
      ], users.m1, { paid: month < 4 });
    }
    log('Six months of history created');

    // ---------- Work in flight right now ----------
    await buy(4, u2, sup.brass, [{ product: id(raw.brass), quantity: 150, unitPrice: 575 }], users.m2, { receive: 0 });
    await buy(6, u2, sup.cart, [{ product: id(raw.cart), quantity: 80, unitPrice: 142 }, { product: id(raw.handle), quantity: 80, unitPrice: 86 }], users.m2, { receive: 0.5 });
    await produce(2, 'F', 8, users.op, { complete: false });
    await produce(1, 'K', 3, users.op, { complete: false, start: false });
    await transfer(1, [{ product: id(fg.u2.S), quantity: 2 }], { receive: false });
    await sell(1, u1, cus.urban, [{ product: id(fg.u1.F), quantity: 2 }, { product: id(traded.rail), quantity: 2 }], users.m1, { dispatch: false });
    log('Open documents created');

    // ---------- Stock engine (Stage 3): holds, safety stock, channel orders ----------
    at(1);
    await stockService.setSafety({ unit: u1._id, product: id(fg.u1.F), safetyStock: 2 }, users.m1);
    await stockService.holdStock({ unit: u1._id, product: id(traded.valve), quantity: 3, reason: 'Box crushed in transit - waiting for supplier check' }, users.m1);
    const shop = await channelOrders.ingestOrder({ channel: 'manual', externalOrderId: 'WA-0412', unit: u1._id, customerName: 'Phone order - Ramesh Plumbing', lines: [{ sku: 'PREMIUM-FAUCET', quantity: 1 }] }, users.m1);
    const shipped = await channelOrders.ingestOrder({ channel: 'manual', externalOrderId: 'WA-0409', unit: u1._id, customerName: 'Walk-in, paid online', lines: [{ sku: 'SHOWER-SET', quantity: 1 }] }, users.m1);
    if (!shipped.short) await channelOrders.dispatchOrder({ id: shipped.order._id }, {}, users.m1);
    log(`Stock engine samples created (${shop.order.status} / ${shipped.short ? 'short' : 'dispatched'})`);

    // ---------- Stock import (Stage 4): today's shelf count ----------
    // One valve short on the shelf, and a line for an item that was never set
    // up, so the error and "lines not applied" screens have something to show.
    clock.reset();
    const valveRow = await models.Inventory.findOne({ product: id(traded.valve), warehouse: (await defaultWarehouse(u1._id))._id }).lean();
    const countFile = Buffer.from(`Stock Summary - Main godown\nItem Code,Closing Quantity,Godown\n${traded.valve.code},${valveRow.quantity - 1},MAIN\nOLD-TAP-99,4,MAIN\n`);
    const count = await stockImports.createImport({ buffer: countFile, originalName: 'shelf-count.csv', unit: u1._id }, users.m1);
    await stockImports.preview(count._id, { mapping: count.mapping, mode: 'set' }, users.m1);
    await stockImports.confirm(count._id, {}, users.m1);
    await models.ChannelAllocation.create([
      { sku: 'SHOWER-SET', channel: 'amazon', mode: 'percent', value: 50, note: 'Keep half for the showroom', updatedBy: admin._id },
      { sku: 'KITCHEN-MIXER', channel: 'flipkart', mode: 'cap', value: 2, updatedBy: admin._id },
    ]);
    log('Stock import and channel shares created');

    // ---------- Brands and job work (Stage 9) ----------
    // Two brands, each its own registered business with its own GSTIN: the
    // factory sells as Aqualine, the showroom as Luxe. New transfers between
    // them are flagged as needing a tax invoice (crossGstin). Brass bodies go
    // out for chrome plating:
    // 26 of 40 are back (one rejected), the rest of the brass is still out.
    const aqua = await brands.createBrand({ code: 'AQUA', name: 'Aqualine', legalName: 'Aqualine Bath Fittings Pvt Ltd', gstin: '29AABCA4521K1Z3', description: 'Factory brand: faucets, showers and mixers' }, admin);
    const luxe = await brands.createBrand({ code: 'LUXE', name: 'Luxe Bath', legalName: 'Luxe Bath LLP', gstin: '29AAFCL7788Q1Z6', description: 'Showroom brand for traded and premium lines' }, admin);
    await models.BusinessUnit.updateOne({ _id: u2._id }, { $set: { brand: aqua._id } });
    await models.BusinessUnit.updateOne({ _id: u1._id }, { $set: { brand: luxe._id } });
    at(20);
    const plater = await supplierService.create({ name: 'Sai Chrome Platers', contactPerson: 'Suresh Babu', phone: '+91 98804 55120', address: 'Plot 42, Peenya 3rd Phase, Bengaluru', taxId: '29AAKFS4521M1Z8', leadTimeDays: 6, paymentTerms: 'Net 15', jobWorker: true }, admin);
    const body = await make(u2, { name: 'Chrome Plated Faucet Body', type: 'component', codePrefix: 'C', category: 'Bodies', reorderLevel: 10, reorderQuantity: 40 });
    await buy(16, u2, sup.brass, [{ product: id(raw.brass), quantity: 25, unitPrice: 572 }], users.m2);
    at(14);
    const jw = await jobWork.createOrder({ unit: u2._id, jobWorker: plater._id, process: 'Machining and chrome plating', product: body._id, quantity: 40, ratePerUnit: 45, materials: [{ product: raw.brass._id, quantity: 20 }], expectedDate: new Date(realNow + 4 * DAY), notes: 'Mirror finish, 8 micron nickel + chrome' }, users.m2);
    at(13);
    await jobWork.issueMaterials(jw._id, { lines: [{ product: raw.brass._id, quantity: 20 }], vehicleNumber: 'KA05MN4471' }, users.op);
    at(5);
    await jobWork.receiveGoods(jw._id, { quantity: 25, rejectedQuantity: 1, workerChallan: 'SCP/2026/311' }, users.op);
    clock.reset();
    log('Brands and a job work order created');

    // ---------- Tally (Stage 5): a connection that last spoke to the simulator ----------
    // No bridge runs during a seed, so this shows what the screens look like
    // after a first sync (items, mapping, a stock read). The connection reads
    // as offline until someone pairs a bridge with "New pairing code".
    const tallyConn = (await tally.create({ name: 'Head office Tally', units: [u1._id] }, admin)).connection;
    const conn = await models.IntegrationConnection.findById(tallyConn._id);
    await tally.heartbeat(conn, { tallyReachable: true, tallyProduct: 'StockFlow Tally Simulator', companies: ['StockFlow Demo Traders'], machineName: 'DEMO-PC', bridgeVersion: '1.0.0' });
    const tallyItems = [['ANGLE-VALVE-15MM', 'Fittings', 140], ['PREMIUM-FAUCET', 'Faucets', 60], ['KITCHEN-MIXER', 'Faucets', 25], ['SHOWER-SET', 'Showers', 18], ['TOWEL-RAIL-600MM', 'Accessories', 30], ['BRASS-ROD-12MM', 'Raw Material', 500, 'Kg']];
    const synced = await models.IntegrationConnection.findById(conn._id);
    const masters = await tally.receiveMasters(synced, { company: 'StockFlow Demo Traders', items: tallyItems.map(([name, group, , unit = 'Nos']) => ({ name, group, baseUnit: unit })), godowns: ['Main Location', 'Showroom'] });
    await tally.receiveStock(synced, { company: 'StockFlow Demo Traders', items: tallyItems.map(([name, , quantity, unit = 'Nos']) => ({ name, quantity, baseUnit: unit })) });
    log(`Tally demo connection created (${masters.matched} of ${tallyItems.length} Tally items matched)`);
    await reconciliation.runCheck({}, admin);
  } finally {
    clock.reset();
  }
}

// Pays for a plan "as of" some days ago, through the same code path a bank
// transfer recorded by the StockFlow team takes, so invoices and periods are real.
async function payAsOf(daysAgo, tenant, selection, reference, by) {
  clock.set(new Date(Date.now() - daysAgo * DAY));
  try {
    await billing.recordOfflinePayment(tenant._id, { selection, method: 'bank_transfer', reference }, by);
  } finally {
    clock.reset();
  }
}

async function seed({ quiet = false } = {}) {
  const log = quiet ? () => {} : console.log;

  // Us: the StockFlow team. Not a customer - this login only sees Platform.
  const hq = await models.Tenant.create({ name: 'StockFlow (owner)', state: 'KA', internal: true, subscription: { status: 'free', plan: 'free' } });
  await withTenant(hq._id, async () => {
    await models.User.create({ name: 'StockFlow Owner', email: 'owner@stockflow.dev', role: 'admin', passwordHash: await hashPassword('Owner@123') });
  });

  const demo = await models.Tenant.create({
    name: 'Aqualine Bath Fittings Pvt Ltd',
    state: 'KA',
    contactEmail: 'admin@stockflow.dev',
    subscription: { status: 'trialing', plan: 'growth', trialEndsAt: new Date(Date.now() + 14 * DAY) },
    // Signed up "today", so it gets today's default: sales reserve at confirmation.
    settings: { stockPolicy: { salesReservation: 'on_confirm' } },
  });
  await withTenant(demo._id, () => seedDemoCompany(log));
  const admin = await withTenant(demo._id, () => models.User.findOne({ email: 'admin@stockflow.dev' }));
  // Demo company: started a trial, then paid for a year of Growth.
  await payAsOf(65, demo, { plan: 'growth', cycle: 'yearly' }, 'UTR-DEMO-0001', admin);

  // A few small sample customers, one per billing situation.
  const samples = [
    { name: 'Sai Auto Spares', state: 'KA', email: 'owner@saiauto.example', phone: '+91 98450 11223', unit: 'Main shop', setup: { status: 'trialing', plan: 'growth', trialEndsAt: new Date(Date.now() + 3 * DAY) } },
    { name: 'Mehta Plastics', state: 'GJ', email: 'owner@mehtaplastics.example', phone: '+91 98250 44110', unit: 'Vatva plant', pay: [8, { plan: 'starter' }] },
    { name: 'Patil Engineering Works', state: 'MH', email: 'owner@patileng.example', phone: '+91 98220 37719', unit: 'Bhosari unit', pay: [25, { plan: 'growth' }] },
    { name: 'Coastal Agro Foods', state: 'KL', email: 'owner@coastalagro.example', phone: '+91 94470 52006', unit: 'Kochi unit', pay: [33, { plan: 'enterprise', modules: ['manufacturing', 'purchasing'] }] },
    { name: 'Sri Balaji Packaging', state: 'TS', email: 'owner@sribalajipack.example', phone: '+91 99490 61845', unit: 'Cherlapally', setup: { status: 'trialing', plan: 'growth', trialEndsAt: new Date(Date.now() - 5 * DAY) } },
    { name: 'Lakshmi Traders', state: 'TN', email: 'owner@lakshmitraders.example', unit: 'Godown', setup: { status: 'free', plan: 'free' } },
  ];
  for (const s of samples) {
    const tenant = await models.Tenant.create({
      name: s.name, state: s.state, contactEmail: s.email, contactPhone: s.phone,
      subscription: s.setup || { status: 'trialing', plan: 'growth', trialEndsAt: new Date(Date.now() - DAY) },
    });
    await withTenant(tenant._id, async () => {
      await models.User.create({ name: 'Owner', email: s.email, role: 'admin', passwordHash: await hashPassword('Demo@1234') });
      const unit = await models.BusinessUnit.create({ code: 'U1', name: s.unit });
      await defaultWarehouse(unit._id);
    });
    if (s.pay) await payAsOf(s.pay[0], tenant, s.pay[1], `UTR-${s.name.slice(0, 4).toUpperCase()}-0001`, admin);
  }
  log(`Billing: owner account, demo company on Growth (yearly) + ${samples.length} sample customers`);
}

module.exports = { seed };

if (require.main === module) {
  (async () => {
    const env = require('../config/env');
    if (!env.mongoUri) {
      console.error('Set MONGO_URI to seed a persistent database. With no MONGO_URI the dev server seeds its in-memory database automatically.');
      process.exit(1);
    }
    await mongoose.connect(env.mongoUri);
    if (process.argv.includes('--reset')) {
      await mongoose.connection.dropDatabase();
      console.log('Database dropped');
    } else if (await models.User.estimatedDocumentCount()) {
      console.error('Database already has data. Re-run with --reset to wipe it first.');
      process.exit(1);
    }
    await models.initModels();
    await seed();
    console.log('\nDone. Customer: admin@stockflow.dev / Admin@123 · Owner (Platform): owner@stockflow.dev / Owner@123');
    await mongoose.disconnect();
  })().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
