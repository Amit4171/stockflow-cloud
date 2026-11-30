// Text of every customer email (welcome, trial ending, renewal, overdue,
// payment receipt). Edit wording here; the sending logic stays untouched.

const env = require('../../config/env');
const priceBook = require('../../billing/priceBook');

// The words of every email we send. Kept short and plain on purpose - most of
// our customers read these on a phone, many in their second language.

const date = (d) => new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: env.reportTimezone }).format(new Date(d));
const rupees = (paise) => new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' }).format((paise || 0) / 100);
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

// From the price book in force, so an owner's price change shows in emails.
const cheapestPlan = () => Math.min(...Object.values(priceBook.current().plans).filter((p) => p.available !== false).map((p) => p.price).filter((p) => p > 0));
const billingLink = () => `${env.appUrl}/billing`;
const signOff = () => `\n\nIf you have any question, just reply to this email.\n\nThank you,\nTeam ${env.sellerName}`;
const hello = (c) => `Hello ${c.contactName || c.companyName},\n\n`;
const amountLine = (c) => (c.amount ? `\n\nAmount: ${rupees(c.amount)} (GST included) for the ${c.planName} plan, ${c.cycle}.` : '');

// c = { companyName, contactName, planName, cycle, amount (paise), date, daysLeft, ... }
const templates = {
  welcome: (c) => ({
    subject: `Welcome to ${env.sellerName} - your 14-day free trial has started`,
    text: `${hello(c)}Your StockFlow account for ${c.companyName} is ready. For the next 14 days you can use every module for free - stock, purchases, sales, transfers, manufacturing and reports.\n\nSign in: ${env.appUrl}/login\n\nNo card is needed for the trial. Before it ends we will remind you to pick a plan.${signOff()}`,
  }),

  login: (c) => ({
    subject: `Your ${env.sellerName} login for ${c.companyName}`,
    text: `${hello(c)}We have set up StockFlow for ${c.companyName}. Your 14-day free trial has started.\n\nLogin: ${env.appUrl}/login\nEmail: ${c.email}\nPassword: ${c.password}\n\nYou will be asked to choose your own password the first time you sign in.${signOff()}`,
  }),

  password_reset: (c) => ({
    subject: `Reset your ${env.sellerName} password`,
    text: `${hello(c)}Someone asked to reset the password for ${c.email}. If it was you, open this link within ${c.minutes} minutes:\n\n${c.link}\n\nIf you did not ask for this, ignore this email - your password stays the same.${signOff()}`,
  }),

  password_changed: (c) => ({
    subject: `Your ${env.sellerName} password was changed`,
    text: `${hello(c)}The password for ${c.email} was just changed and every other session was signed out.\n\nIf this was not you, reset your password straight away from ${env.appUrl}/login and tell your administrator.${signOff()}`,
  }),

  trial_3d: (c) => ({
    subject: `Your StockFlow trial ends in ${plural(c.daysLeft, 'day')}`,
    text: `${hello(c)}Your free trial for ${c.companyName} ends on ${date(c.date)}.\n\nTo keep working without a break, choose a plan here:\n${billingLink()}\n\nPlans start at ${rupees(cheapestPlan() * 100)} a month (plus GST). You can also pick only the modules you need.${signOff()}`,
  }),

  trial_1d: (c) => ({
    subject: 'Your StockFlow trial ends tomorrow',
    text: `${hello(c)}This is a quick reminder - your free trial for ${c.companyName} ends on ${date(c.date)}.\n\nAfter that your account becomes read-only (you can see your data but not add new entries) until you choose a plan:\n${billingLink()}${signOff()}`,
  }),

  trial_ended: (c) => ({
    subject: 'Your StockFlow trial has ended - your data is safe',
    text: `${hello(c)}Your free trial for ${c.companyName} ended on ${date(c.date)}. Your account is now read-only.\n\nNothing has been deleted. Choose a plan and you can continue right where you left off:\n${billingLink()}${signOff()}`,
  }),

  renew_7d: (c) => ({
    subject: `Your StockFlow plan is due for renewal on ${date(c.date)}`,
    text: `${hello(c)}Your ${c.planName} plan for ${c.companyName} is paid until ${date(c.date)}.${amountLine(c)}\n\nYou can renew now - the new period starts only after the current one ends, so you lose nothing by paying early:\n${billingLink()}${signOff()}`,
  }),

  renew_1d: (c) => ({
    subject: 'Your StockFlow plan ends tomorrow',
    text: `${hello(c)}Your ${c.planName} plan for ${c.companyName} ends on ${date(c.date)}.${amountLine(c)}\n\nPlease renew here to avoid any interruption:\n${billingLink()}${signOff()}`,
  }),

  overdue: (c) => ({
    subject: 'Payment pending for your StockFlow plan',
    text: `${hello(c)}Your ${c.planName} plan for ${c.companyName} ended on ${date(c.periodEnd)} and we have not received the renewal yet.${amountLine(c)}\n\nYou can keep working for ${plural(c.daysLeft, 'more day')} (until ${date(c.date)}). After that the account becomes read-only.\n\nPay here: ${billingLink()}\n\nIf you have already paid by bank transfer, please reply with the UTR number and we will update it.${signOff()}`,
  }),

  overdue_final: (c) => ({
    subject: `Last reminder: StockFlow becomes read-only on ${date(c.date)}`,
    text: `${hello(c)}We still have not received the renewal for ${c.companyName}.${amountLine(c)}\n\nOn ${date(c.date)} your account becomes read-only - your team will not be able to add purchases, sales or stock entries. Your data stays safe.\n\nPay here: ${billingLink()}${signOff()}`,
  }),

  closed: (c) => ({
    subject: 'Your StockFlow account is now read-only',
    text: `${hello(c)}Because the renewal was not received, the StockFlow account for ${c.companyName} is now read-only.\n\nNothing has been deleted. As soon as you renew, everything works again:\n${billingLink()}${amountLine(c)}${signOff()}`,
  }),

  payment_received: (c) => ({
    subject: `Payment received - invoice ${c.invoiceNumber}`,
    text: `${hello(c)}We have received ${rupees(c.amount)} from ${c.companyName}. Thank you!\n\nInvoice: ${c.invoiceNumber}\nPlan: ${c.planName}, ${c.cycle}\nValid until: ${date(c.date)}\n\nYou can download the GST invoice from Plan & billing:\n${billingLink()}${signOff()}`,
  }),
};

// Short labels for the owner's screen.
const LABELS = {
  welcome: 'Welcome', login: 'Login details', test: 'Test email',
  trial_3d: 'Trial ending soon', trial_1d: 'Trial ends tomorrow', trial_ended: 'Trial ended',
  renew_7d: 'Renewal due in 7 days', renew_1d: 'Renewal due tomorrow',
  overdue: 'Payment overdue', overdue_final: 'Final reminder', closed: 'Account read-only',
  payment_received: 'Payment receipt',
  password_reset: 'Password reset', password_changed: 'Password changed',
};

function render(kind, context) {
  const t = templates[kind];
  if (!t) throw new Error(`No email template called ${kind}`);
  return t(context);
}

module.exports = { render, LABELS, date, rupees };
