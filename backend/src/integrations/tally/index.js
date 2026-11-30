// TallyPrime's entry in the connector list. Tally is a "bridge" connector:
// the Tally Bridge program on the customer's PC calls StockFlow (see
// tallyService.js and routes/tallyBridge.js), so the sync engine never runs
// tasks for it - it is listed here so the Integration Control Centre shows
// it next to the others and item mapping knows how to match its items.

const registry = require('../core/registry');

module.exports = registry.register({
  id: 'tally',
  label: 'TallyPrime',
  category: 'accounting',
  kind: 'bridge',
  description: 'Posts purchases, sales, transfers and adjustments to TallyPrime as vouchers, and compares closing stock, through the Tally Bridge on the Tally PC.',
  modes: ['simulated', 'live'],
  capabilities: ['items'],
  // Tally's key for a stock item is its name.
  itemMatch: { field: 'externalId', by: ['code', 'sku', 'name'] },
  liveRequirements: [
    'TallyPrime (or Tally.ERP 9 release 6+) on a Windows PC, with the company open',
    'Tally set to act as a server on port 9000 (F1 Help > Settings > Connectivity)',
    'Node.js 20 and the Tally Bridge installed on that PC, paired with a code from this screen',
    'Outbound HTTPS from that PC to StockFlow (no inbound ports are opened)',
  ],
  docs: 'docs/integrations/tally.md',
});
