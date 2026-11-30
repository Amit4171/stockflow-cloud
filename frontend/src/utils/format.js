// Formatting for money (INR), quantities and dates, so every screen matches.

const inr = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 });
const inrExact = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', minimumFractionDigits: 2, maximumFractionDigits: 2 });
const qty = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 3 });
const date = new Intl.DateTimeFormat('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
const dateTime = new Intl.DateTimeFormat('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });

export const money = (n) => inr.format(n || 0);
export const moneyExact = (n) => inrExact.format(n || 0);
export const quantity = (n) => qty.format(n || 0);
export const formatDate = (d) => (d ? date.format(new Date(d)) : '-');
export const formatDateTime = (d) => (d ? dateTime.format(new Date(d)) : '-');

// "partially_received" -> "Partially received"
export const humanize = (s = '') => {
  const text = String(s).replace(/_/g, ' ').toLowerCase();
  return text.charAt(0).toUpperCase() + text.slice(1);
};

// "2026-07" -> "Jul 26"
export const monthLabel = (key) => {
  const [y, m] = key.split('-').map(Number);
  return new Date(y, m - 1, 1).toLocaleDateString('en-IN', { month: 'short', year: '2-digit' });
};

export const compactMoney = (n) => {
  if (n >= 1e7) return `₹${(n / 1e7).toFixed(1)}Cr`;
  if (n >= 1e5) return `₹${(n / 1e5).toFixed(1)}L`;
  if (n >= 1e3) return `₹${(n / 1e3).toFixed(0)}k`;
  return `₹${n}`;
};

// WhatsApp numbers are stored as digits with the country code
// (919876543210); people read them as "+91 98765 43210".
export const formatWhatsApp = (digits) => {
  if (!digits) return '';
  if (digits.length === 12 && digits.startsWith('91')) return `+91 ${digits.slice(2, 7)} ${digits.slice(7)}`;
  return `+${digits}`;
};
