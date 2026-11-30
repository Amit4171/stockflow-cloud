// The Tally XML helpers are shared with the cloud (shared/utilities). In the
// repository we load them from there; in a packaged bridge (scripts/package.js)
// they are copied next to this file.
let xml;
try {
  xml = require('./shared/tallyXml'); // packaged layout
} catch {
  xml = require('../../shared/utilities/tallyXml'); // repository layout
}
module.exports = xml;
