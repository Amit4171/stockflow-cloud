// Loads every connector so it registers itself with core/registry.js.
// Add a new connector by creating integrations/<provider>/index.js and
// requiring it here - nothing else in the engine changes.

require('./tally');
require('./shopify');
require('./amazon');
require('./flipkart');
require('./whatsapp');

module.exports = require('./core/registry');
