// D7 (approved): plan "Pro" becomes "Business" and the pick-your-own "Custom"
// plan becomes "Enterprise". Only the live subscription on each company is
// renamed. Payment history keeps the id it was billed under - the pricing
// code translates old ids (config/pricing.js LEGACY_PLAN_IDS).

const RENAMES = { pro: 'business', custom: 'enterprise' };

module.exports = {
  description: 'Rename plan ids pro -> business and custom -> enterprise on company subscriptions',
  async up({ db }) {
    const tenants = db.collection('tenants');
    const summary = {};
    for (const [from, to] of Object.entries(RENAMES)) {
      const current = await tenants.updateMany({ 'subscription.plan': from }, { $set: { 'subscription.plan': to } });
      const next = await tenants.updateMany({ 'subscription.nextSelection.plan': from }, { $set: { 'subscription.nextSelection.plan': to } });
      summary[`${from}->${to}`] = current.modifiedCount + next.modifiedCount;
    }
    return summary;
  },
};
