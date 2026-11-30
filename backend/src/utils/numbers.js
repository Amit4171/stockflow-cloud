// Stock quantities are kept to 3 decimals (kg, metres), money to 2.
const EPSILON = 1e-9;

const roundTo = (value, places) => {
  const factor = 10 ** places;
  return Math.round((Number(value) + Number.EPSILON) * factor) / factor;
};

const roundQty = (value) => roundTo(value, 3);
const roundMoney = (value) => roundTo(value, 2);

module.exports = { EPSILON, roundTo, roundQty, roundMoney };
