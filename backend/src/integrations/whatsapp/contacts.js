// WhatsApp numbers and consent on customers and suppliers.
//
// WhatsApp wants the number in international form without "+" or spaces
// (919876543210). People type all sorts, so we accept the common Indian
// ways of writing a mobile number and turn them into that.
//
// Meta's rules: a business may only start a WhatsApp conversation with
// someone who agreed to hear from it on WhatsApp. So every customer and
// supplier has an explicit opt-in, recorded with who ticked it, when and
// how the person agreed; a "STOP" reply sets the opt-out. Nothing is sent
// to a contact without a current opt-in.

const AppError = require('../../utils/AppError');
const clock = require('../../utils/clock');

const SOURCES = ['verbal', 'written', 'website', 'whatsapp', 'other'];

// Returns the digits WhatsApp expects, or null when it cannot be a number.
function normalizeNumber(input) {
  if (input === undefined || input === null) return null;
  let d = String(input).replace(/[\s().-]/g, '');
  const plus = d.startsWith('+');
  if (plus) d = d.slice(1);
  if (!/^\d+$/.test(d)) return null;
  if (!plus && d.startsWith('00')) d = d.slice(2); // 0091...
  else if (!plus && /^0[6-9]\d{9}$/.test(d)) d = `91${d.slice(1)}`; // 09876543210
  else if (!plus && /^[6-9]\d{9}$/.test(d)) d = `91${d}`; // Indian mobile
  // Anything else without "+" is a landline with its trunk 0 (080...), a
  // typo, or a foreign number - those must be written with "+".
  else if (!plus && d.length <= 11) return null;
  if (d.length < 8 || d.length > 15 || d.startsWith('0')) return null;
  return d;
}

// "+91 98765 43210" for screens.
function displayNumber(digits) {
  if (!digits) return '';
  if (digits.length === 12 && digits.startsWith('91')) return `+91 ${digits.slice(2, 7)} ${digits.slice(7)}`;
  return `+${digits}`;
}

// The flat API fields (whatsappNumber, whatsappOptIn, whatsappOptInSource)
// turned into the stored `whatsapp` subdocument. `current` is the stored one
// (for updates). Returns undefined when none of the fields was sent.
function whatsappUpdate(data, current = {}, user) {
  const touched = ['whatsappNumber', 'whatsappOptIn', 'whatsappOptInSource'].some((k) => data[k] !== undefined);
  if (!touched) return undefined;
  const next = { ...current };
  if (data.whatsappNumber !== undefined) {
    if (data.whatsappNumber === '' || data.whatsappNumber === null) {
      next.number = undefined;
    } else {
      const n = normalizeNumber(data.whatsappNumber);
      if (!n) throw AppError.badRequest(`"${data.whatsappNumber}" is not a WhatsApp number. Use the mobile number with country code, e.g. +91 98765 43210`, 'INVALID_WHATSAPP_NUMBER');
      next.number = n;
    }
  }
  // Consent belongs to a number: a new number starts without it, and an
  // opt-in sent with the new number is recorded afresh.
  const numberChanged = Boolean(current.number) && current.number !== next.number;
  const wasIn = Boolean(current.optIn) && !numberChanged;
  if (numberChanged) next.optIn = false;
  if (data.whatsappOptIn === true && !wasIn) {
    if (!next.number) throw AppError.badRequest('Add the WhatsApp number before recording the opt-in', 'WHATSAPP_NUMBER_REQUIRED');
    Object.assign(next, { optIn: true, optInAt: clock.now(), optInBy: user?._id, optInSource: data.whatsappOptInSource || 'other', optedOutAt: undefined });
  } else if (data.whatsappOptIn === false && wasIn) {
    Object.assign(next, { optIn: false, optedOutAt: clock.now() });
  } else if (data.whatsappOptInSource && next.optIn) {
    next.optInSource = data.whatsappOptInSource;
  }
  if (!next.number) next.optIn = false;
  return next;
}

module.exports = { SOURCES, normalizeNumber, displayNumber, whatsappUpdate };
