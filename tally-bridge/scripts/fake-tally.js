#!/usr/bin/env node
// Runs the Tally simulator so the bridge can be tried without TallyPrime:
//
//   node scripts/fake-tally.js [--port 9000] [--company "Demo Traders"] [--data file.json]
//
// --data takes the same shape as createSimulator({ companies }). Without it
// a small demo company is used whose items match StockFlow's demo data.

const fs = require('fs');
const { createSimulator } = require('../src/simulator');
const { args } = require('../src/index');

const opts = args(process.argv.slice(2));
const companyName = opts.company || 'StockFlow Demo Traders';
const companies = opts.data ? JSON.parse(fs.readFileSync(opts.data, 'utf8')) : {
  [companyName]: {
    godowns: ['Main Location', 'Showroom'],
    items: {
      'ANGLE-VALVE-15MM': { unit: 'Nos', group: 'Fittings', opening: 140, rate: 180 },
      'PREMIUM-FAUCET': { unit: 'Nos', group: 'Faucets', opening: 60, rate: 1450 },
      'KITCHEN-MIXER': { unit: 'Nos', group: 'Faucets', opening: 25, rate: 2600 },
      'SHOWER-SET': { unit: 'Nos', group: 'Showers', opening: 18, rate: 3900 },
      'TOWEL-RAIL-600MM': { unit: 'Nos', group: 'Accessories', opening: 30, rate: 950 },
      'BRASS-ROD-12MM': { unit: 'Kg', group: 'Raw Material', opening: 500, rate: 520 },
    },
  },
};

const sim = createSimulator({ companies });
sim.listen(Number(opts.port || 9000), opts.host || '127.0.0.1').then((port) => {
  console.log(`Tally simulator answering on http://${opts.host || '127.0.0.1'}:${port} with: ${Object.keys(companies).join(', ')}`);
});
process.on('SIGINT', () => sim.close().then(() => process.exit(0)));
process.on('SIGTERM', () => sim.close().then(() => process.exit(0)));
