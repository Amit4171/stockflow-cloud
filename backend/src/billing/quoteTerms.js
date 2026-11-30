// Applies an accepted quote to a company (Stage 10). Shared by payment
// activation (billingService.activate) and the owner's "activate" actions
// (quoteService), so the result is the same however it was paid.
//
// The quote's selection becomes the subscription, starting a fresh billing
// period; its price, limits and length become the company's contract.

const clock = require('../utils/clock');
const { addPeriod } = require('./pricingService');

const LIMIT_KEYS = ['units', 'users', 'warehouses', 'connectors', 'invoicesPerMonth', 'whatsappMessagesPerMonth'];

function addMonths(date, months) {
  const d = new Date(date);
  d.setMonth(d.getMonth() + months);
  return d;
}

// Limits from a quote offer, keeping only the ones the owner set.
function offerLimits(offer) {
  const out = {};
  for (const k of LIMIT_KEYS) {
    const v = offer?.limits?.[k];
    if (typeof v === 'number') out[k] = v;
  }
  return out;
}

// tenant: a Tenant document (will be saved by the caller)
// quote: a Quote document (will be saved by the caller)
function applyQuote(tenant, quote, { start = clock.now(), periodValue = 0, activation, payment, actor } = {}) {
  const now = clock.now();
  const offer = quote.offer;
  const sel = offer.selection;
  const sub = tenant.subscription;
  sub.status = 'active';
  sub.plan = sel.plan;
  sub.modules = sel.modules || [];
  sub.addOns = sel.addOns || [];
  sub.extraUnits = sel.extraUnits || 0;
  sub.cycle = sel.cycle;
  sub.currentPeriodStart = start;
  sub.currentPeriodEnd = addPeriod(start, sel.cycle);
  sub.periodValue = periodValue;
  sub.priceVersion = offer.priceVersion;
  sub.quote = quote._id;
  sub.nextSelection = undefined;

  tenant.contract = {
    number: quote.number,
    quote: quote._id,
    periodPrice: offer.periodPrice,
    cycle: sel.cycle,
    modules: [],
    limits: offerLimits(offer),
    startsAt: now,
    endsAt: offer.contractMonths ? addMonths(now, offer.contractMonths) : undefined,
    notes: offer.note || undefined,
    updatedBy: actor?._id,
    updatedByEmail: actor?.email,
    updatedAt: now,
  };

  quote.status = 'active';
  quote.activation = activation;
  quote.activatedAt = now;
  if (payment) quote.payment = payment;
  quote.events.push({ at: now, side: activation === 'payment' ? 'customer' : 'owner', by: actor?._id, byEmail: actor?.email, action: 'activated', note: activation === 'without_payment' ? 'Activated without a payment in StockFlow' : undefined });
  return tenant;
}

module.exports = { applyQuote, offerLimits, addMonths, LIMIT_KEYS };
