// Month boundaries in the business's timezone, not the server's. A server in
// UTC would otherwise start "November" at 05:30 in the morning for an Indian
// customer and count the night's invoices in the wrong month.

function partsIn(date, timeZone) {
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone, year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric', hourCycle: 'h23',
  });
  const out = {};
  for (const { type, value } of fmt.formatToParts(date)) out[type] = Number(value);
  return out;
}

// Milliseconds the timezone is ahead of UTC at the given moment.
function offsetMs(date, timeZone) {
  const p = partsIn(date, timeZone);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(date.getTime() / 1000) * 1000;
}

function startOfMonthIn(date, timeZone) {
  const p = partsIn(date, timeZone);
  const localMidnightAsUtc = Date.UTC(p.year, p.month - 1, 1);
  return new Date(localMidnightAsUtc - offsetMs(new Date(localMidnightAsUtc), timeZone));
}

// Indian financial year label for a date: 2026-27 for 1 Apr 2026 - 31 Mar 2027.
function financialYear(date, timeZone) {
  const { year, month } = partsIn(date, timeZone);
  const start = month >= 4 ? year : year - 1;
  return `${start}-${String((start + 1) % 100).padStart(2, '0')}`;
}

module.exports = { startOfMonthIn, financialYear };
