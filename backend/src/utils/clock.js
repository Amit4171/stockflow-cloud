// A tiny indirection over "now" so the seed script and tests can place business
// events at specific dates without monkey-patching Date.
let fixed = null;

module.exports = {
  now: () => (fixed ? new Date(fixed) : new Date()),
  set: (date) => {
    fixed = date ? new Date(date) : null;
  },
  reset: () => {
    fixed = null;
  },
};
