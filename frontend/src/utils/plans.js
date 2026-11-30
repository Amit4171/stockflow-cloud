// Display names for plan modules. Prices and limits come from the server
// (/billing/catalog) so they can't drift; these are just labels for the UI.
export const MODULE_LABELS = {
  inventory: 'Inventory core',
  purchasing: 'Purchasing',
  sales: 'Sales & invoicing',
  transfers: 'Stock transfers',
  manufacturing: 'Manufacturing',
  reports: 'Advanced reports',
  jobwork: 'Job work',
  whatsapp: 'WhatsApp',
};

// Stage 10: limits a plan, contract or quote can set. null = unlimited.
export const LIMIT_LABELS = {
  units: 'Business units',
  users: 'Users',
  warehouses: 'Warehouses',
  connectors: 'Integrations',
  invoicesPerMonth: 'Invoices a month',
  whatsappMessagesPerMonth: 'WhatsApp messages a month',
};
export const limitText = (v) => (v === null || v === undefined || v === -1 ? 'Unlimited' : Number(v).toLocaleString('en-IN'));

export const QUOTE_STATUS = {
  requested: { label: 'Requested', tone: 'amber' },
  quoted: { label: 'Quote sent', tone: 'blue' },
  accepted: { label: 'Accepted - awaiting payment', tone: 'violet' },
  active: { label: 'Active', tone: 'green' },
  expired: { label: 'Expired', tone: 'gray' },
  rejected: { label: 'Turned down', tone: 'red' },
  declined: { label: 'Declined', tone: 'gray' },
  withdrawn: { label: 'Withdrawn', tone: 'gray' },
  cancelled: { label: 'Cancelled', tone: 'gray' },
};

export const HISTORY_ACTIONS = {
  'plan.new': 'Plan bought', 'plan.upgrade': 'Plan upgraded', 'plan.renewal': 'Renewed', 'plan.renewed': 'Extra period paid',
  'plan.scheduled': 'Change scheduled', 'plan.change_cancelled': 'Scheduled change cancelled', 'plan.free': 'Moved to Free',
  'quote.activated': 'Quote activated', 'contract.created': 'Contract set', 'contract.updated': 'Contract changed', 'contract.ended': 'Contract ended',
  'trial.extended': 'Trial extended', 'company.suspended': 'Suspended', 'company.reactivated': 'Reactivated', 'payment.offline': 'Bank payment recorded',
};

export const STATE_LABELS = {
  trialing: { label: 'Free trial', tone: 'violet' },
  active: { label: 'Active', tone: 'green' },
  free: { label: 'Free plan', tone: 'gray' },
  past_due: { label: 'Payment due', tone: 'amber' },
  expired: { label: 'Expired', tone: 'red' },
  suspended: { label: 'Suspended', tone: 'red' },
};

// Amounts from the billing API are in paise.
export const rupees = (paise) => (paise || 0) / 100;

export const STATES = [
  ['KA', 'Karnataka'], ['TN', 'Tamil Nadu'], ['MH', 'Maharashtra'], ['TS', 'Telangana'], ['AP', 'Andhra Pradesh'], ['KL', 'Kerala'],
  ['GJ', 'Gujarat'], ['DL', 'Delhi'], ['HR', 'Haryana'], ['UP', 'Uttar Pradesh'], ['RJ', 'Rajasthan'], ['WB', 'West Bengal'],
  ['PB', 'Punjab'], ['MP', 'Madhya Pradesh'], ['GA', 'Goa'], ['OD', 'Odisha'], ['BR', 'Bihar'], ['CG', 'Chhattisgarh'],
  ['JH', 'Jharkhand'], ['UK', 'Uttarakhand'], ['HP', 'Himachal Pradesh'], ['AS', 'Assam'], ['JK', 'Jammu & Kashmir'], ['CH', 'Chandigarh'],
  ['PY', 'Puducherry'], ['TR', 'Tripura'], ['ML', 'Meghalaya'], ['MN', 'Manipur'], ['MZ', 'Mizoram'], ['NL', 'Nagaland'],
  ['AR', 'Arunachal Pradesh'], ['SK', 'Sikkim'], ['AN', 'Andaman & Nicobar'], ['DD', 'Dadra & Nagar Haveli and Daman & Diu'], ['LA', 'Ladakh'], ['LD', 'Lakshadweep'],
];

// Plans renamed in Stage 1. Old payments still carry the old id; show the new name.
export const LEGACY_PLAN_NAMES = { pro: 'business', custom: 'enterprise' };
