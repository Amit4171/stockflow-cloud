// Stage 10: the price book moves into the database.
//
//   1. If there is no price book yet, the built-in list (config/pricing.js)
//      is saved as version 1, published, in force from the start of time.
//      Prices do not change: it is the same list, now editable by the owner.
//   2. Paid subscriptions without a price version are marked as bought under
//      version 1, so a later price change waits for their renewal.
//
// Trials, free companies and contracts need nothing: trials follow the
// version in force, and contracts start empty. New collections (quotes,
// entitlementChanges) are created on first write. Re-running finds nothing
// to do.

const { PriceBook } = require('../models');
const priceBook = require('../billing/priceBook');

module.exports = {
  description: 'Price book version 1 from the built-in prices; paid subscriptions pinned to it',
  backupFirst: true,

  async up({ db, log = () => {} }) {
    await PriceBook.createIndexes();
    let created = false;
    if (!(await PriceBook.exists({}))) {
      await PriceBook.create({
        ...priceBook.builtInDocument(),
        version: 1,
        status: 'published',
        effectiveFrom: new Date(0),
        publishedAt: new Date(),
        publishedByEmail: 'migration 0005',
        createdByEmail: 'migration 0005',
        notes: 'Created from the built-in price list (config/pricing.js) when prices moved into the database',
      });
      created = true;
    }
    const first = await PriceBook.findOne({ status: 'published' }).sort({ version: 1 }).select('version').lean();
    const pinned = first
      ? await db.collection('tenants').updateMany(
        { 'subscription.status': 'active', 'subscription.priceVersion': { $exists: false } },
        { $set: { 'subscription.priceVersion': first.version } },
      )
      : { modifiedCount: 0 };
    log(`  price book v1 ${created ? 'created' : 'already there'}; subscriptions pinned: ${pinned.modifiedCount}`);
    return { priceBookCreated: created, subscriptionsPinned: pinned.modifiedCount };
  },
};
