// Sends email through SMTP (any provider). Each message is logged first, so
// the owner can see what was sent, even before SMTP is configured.

const nodemailer = require('nodemailer');
const env = require('../../config/env');
const { EmailLog } = require('../../models');

let transporter = null;
let deliverReserved = false; // tests turn this on together with a fake transport
function transport() {
  if (transporter) return transporter;
  if (!env.smtpHost) return null;
  {
    transporter = nodemailer.createTransport({
      host: env.smtpHost,
      port: env.smtpPort,
      secure: env.smtpSecure,
      auth: env.smtpUser ? { user: env.smtpUser, pass: env.smtpPass } : undefined,
      connectionTimeout: 15000,
    });
  }
  return transporter;
}

function status() {
  return {
    mode: env.smtpHost ? 'smtp' : 'saved_only',
    host: env.smtpHost || null,
    from: env.mailFrom,
  };
}

// Plain text is the real content; the HTML version is the same text with
// links made clickable, which keeps emails readable on every phone.
function toHtml(text) {
  const escaped = text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const linked = escaped.replace(/(https?:\/\/[^\s]+)/g, '<a href="$1">$1</a>');
  return `<div style="font-family:Arial,sans-serif;font-size:14px;line-height:1.6;color:#1e293b;white-space:pre-wrap">${linked}</div>`;
}

const isDuplicate = (err) => err?.code === 11000;

// Sends one email and records it.
//   key     - claim for automatic reminders; if it was already claimed the
//             email is skipped and null is returned
//   trigger - auto (reminder job) / manual (owner clicked) / event (payment, sign-up)
//   redact  - secrets inside `text` (temporary passwords, reset links) that are
//             sent to the recipient but replaced with •••• in the saved copy,
//             so nobody reading the email log - including us - can see them
async function send({ tenant, kind, key, to, subject, text, trigger = 'auto', sentBy, redact = [] }) {
  const recipients = [...new Set((Array.isArray(to) ? to : [to]).filter(Boolean))];
  if (!recipients.length) return null;

  let log;
  try {
    const saved = redact.filter(Boolean).reduce((t, secret) => t.split(secret).join('••••••••'), text);
    log = await EmailLog.create({ tenant, kind, key, to: recipients, subject, text: saved, trigger, sentBy });
  } catch (err) {
    if (isDuplicate(err)) return null; // somebody already sent this one
    throw err;
  }

  const smtp = transport();
  // Demo companies use reserved .example / .test addresses that can never
  // receive mail - keep those out of a real mailbox's bounce folder.
  const demoOnly = recipients.every((r) => /\.(example|test|invalid|localhost)$/i.test(r));
  if (!smtp || (demoOnly && !deliverReserved)) {
    log.status = 'saved';
    log.note = smtp ? 'Demo address - not sent' : 'No email server set up yet';
  } else {
    try {
      await smtp.sendMail({ from: env.mailFrom, replyTo: env.mailReplyTo || undefined, to: recipients.join(', '), subject, text, html: toHtml(text) });
      log.status = 'sent';
    } catch (err) {
      log.status = 'failed';
      log.error = String(err.message || err).slice(0, 300);
      // Give the key back so the next run of the job can try again.
      log.key = undefined;
    }
  }
  await log.save();
  return log.toObject();
}

// For the "Send test email" button: checks the SMTP settings really work.
async function sendTest(to, sentBy) {
  return send({
    kind: 'test', to, trigger: 'manual', sentBy,
    subject: `${env.sellerName}: test email`,
    text: `This is a test email from ${env.sellerName}.\n\nIf you can read this, emails to your customers (reminders, receipts and logins) will reach them.`,
  });
}

// Lets tests swap in a fake SMTP server.
function _setTransport(t, { reservedDomains = false } = {}) {
  transporter = t;
  deliverReserved = reservedDomains;
}

module.exports = { send, sendTest, status, toHtml, _setTransport };
