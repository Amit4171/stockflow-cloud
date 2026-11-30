// Reminder emails: who gets which email, once per period, catch-up runs.

const { useDatabase } = require('../helpers/db');
const { api } = require('../helpers/factory');
const { Tenant, EmailLog } = require('../../backend/src/models');
const clock = require('../../backend/src/utils/clock');
const mail = require('../../backend/src/notifications/mail');
const { runReminders } = require('../../backend/src/billing/reminderService');

useDatabase();
afterEach(() => {
  clock.reset();
  mail._setTransport(null);
});

const DAY = 86400000;
const NOW = new Date('2026-11-12T06:30:00Z'); // noon in Bengaluru
const at = (days) => new Date(NOW.getTime() + days * DAY);

// The welcome email goes out in the background after sign-up; wait for it so
// it can't get mixed up with what a test is checking.
async function welcomeSettled(tenantId) {
  for (let i = 0; i < 100; i += 1) {
    if (await EmailLog.exists({ tenant: tenantId, kind: 'welcome', status: { $ne: 'queued' } })) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error('welcome email never settled');
}

let seq = 0;
async function company({ subscription, email, state = 'KA', active } = {}) {
  seq += 1;
  const res = await api().post('/api/auth/register').send({
    name: `Owner ${seq}`, email: email || `owner${seq}@co.test`, password: 'Password@123', companyName: `Company ${seq}`, state,
  });
  expect(res.status).toBe(201);
  const tenantId = res.body.data.user.tenant;
  await welcomeSettled(tenantId);
  const set = {};
  if (subscription) set.subscription = subscription;
  if (active !== undefined) set.active = active;
  if (Object.keys(set).length) await Tenant.updateOne({ _id: tenantId }, { $set: set });
  return { tenantId, as: api(res.body.data.token), email: res.body.data.user.email };
}

async function owner() {
  const o = await company({ email: 'owner@stockflow.dev' });
  await Tenant.updateOne({ _id: o.tenantId }, { $set: { internal: true } });
  return o;
}

const trial = (endsInDays) => ({ status: 'trialing', plan: 'growth', trialEndsAt: at(endsInDays) });
const paid = (endsInDays, extra = {}) => ({
  status: 'active', plan: 'growth', cycle: 'monthly', extraUnits: 0, modules: [],
  currentPeriodStart: at(endsInDays - 30), currentPeriodEnd: at(endsInDays), periodValue: 399900, ...extra,
});

// Reminders only - sign-ups also send a welcome email we don't care about here.
const reminders = (tenantId) => EmailLog.find({ tenant: tenantId, kind: { $nin: ['welcome'] } }).sort({ createdAt: 1 }).lean();

describe('follow-up list', () => {
  test('puts every customer in one group: call, due soon, paid, closed, trial or free', async () => {
    clock.set(NOW);
    await Tenant.deleteMany({});
    const o = await owner();
    const ids = {
      trialEnding: (await company({ subscription: trial(2) })).tenantId,
      overdue: (await company({ subscription: paid(-2) })).tenantId,
      dueSoon: (await company({ subscription: paid(5) })).tenantId,
      paidUp: (await company({ subscription: paid(20) })).tenantId,
      trialOver: (await company({ subscription: trial(-4) })).tenantId,
      suspended: (await company({ subscription: paid(20), active: false })).tenantId,
      freePlan: (await company({ subscription: { status: 'free', plan: 'free' } })).tenantId,
      newTrial: (await company()).tenantId,
    };

    const res = await o.as.get('/api/platform/tenants');
    expect(res.status).toBe(200);
    const row = (id) => res.body.data.find((t) => t._id === String(id));
    expect(row(ids.trialEnding).followUp).toEqual({ group: 'call', reason: 'Trial ends in 2 days' });
    expect(row(ids.overdue).followUp).toEqual({ group: 'call', reason: 'Payment overdue - read-only in 5 days' });
    expect(row(ids.dueSoon).followUp).toEqual({ group: 'due_soon', reason: 'Renewal due in 5 days' });
    expect(row(ids.paidUp).followUp.group).toBe('paid');
    expect(row(ids.trialOver).followUp).toEqual({ group: 'closed', reason: 'Trial ended, did not pay' });
    expect(row(ids.suspended).followUp).toEqual({ group: 'closed', reason: 'Suspended by you' });
    expect(row(ids.freePlan).followUp.group).toBe('free');
    expect(row(ids.newTrial).followUp.group).toBe('trial');

    // What they owe next: Growth monthly, Karnataka -> 3,999 + 18% GST.
    expect(row(ids.dueSoon).nextPayment).toMatchObject({ amount: 471882, planName: 'Growth', cycle: 'monthly' });
    expect(row(ids.newTrial).nextPayment).toBeNull();

    const summary = (await o.as.get('/api/platform/summary')).body.data;
    expect(summary.byFollowUp).toEqual({ call: 2, due_soon: 1, paid: 1, closed: 2, trial: 1, free: 1 });
    expect(summary.attention.map((t) => t._id).sort()).toEqual([String(ids.trialEnding), String(ids.overdue)].sort());
    expect(summary.dueThisWeek).toBe(471882 * 2); // the overdue one and the one due in 5 days
  });
});

describe('automatic reminders', () => {
  test('a trial gets "3 days left", "tomorrow" and "ended" - each exactly once', async () => {
    clock.set(NOW);
    const co = await company({ subscription: trial(3) });

    const first = await runReminders(NOW);
    expect(first.emails).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'trial_3d', status: 'saved' })]));
    await runReminders(at(0.1)); // the job runs every hour - no repeats
    await runReminders(at(2.5)); // less than a day left
    await runReminders(at(2.6));
    await runReminders(at(3.5)); // trial over

    const sent = await reminders(co.tenantId);
    expect(sent.map((e) => e.kind)).toEqual(['trial_3d', 'trial_1d', 'trial_ended']);
    expect(sent[0].to).toEqual([co.email]);
    expect(sent[0].subject).toBe('Your StockFlow trial ends in 3 days');
    expect(sent[2].text).toMatch(/Nothing has been deleted/);
  });

  test('a customer who signs up with 1 day left never gets the "3 days" email afterwards', async () => {
    clock.set(NOW);
    const co = await company({ subscription: trial(0.5) });
    await runReminders(NOW);
    await runReminders(at(0.2));
    expect((await reminders(co.tenantId)).map((e) => e.kind)).toEqual(['trial_1d']);
  });

  test('renewal reminder shows the amount, and starts over once they pay', async () => {
    clock.set(NOW);
    const co = await company({ subscription: paid(6) });
    await runReminders(NOW);
    let sent = await reminders(co.tenantId);
    expect(sent.map((e) => e.kind)).toEqual(['renew_7d']);
    expect(sent[0].text).toContain('₹4,718.82');

    // They renew early: receipt goes out, and the period is pushed a month on.
    const order = await co.as.post('/api/billing/checkout').send({ selection: { plan: 'growth', cycle: 'monthly' } });
    const signed = await co.as.post('/api/billing/mock/pay').send({ orderId: order.body.data.orderId });
    expect((await co.as.post('/api/billing/verify').send(signed.body.data)).status).toBe(200);
    sent = await reminders(co.tenantId);
    expect(sent.map((e) => e.kind)).toEqual(['renew_7d', 'payment_received']);
    expect(sent[1].subject).toMatch(/^Payment received - invoice SF\//);

    await runReminders(at(1)); // nothing due now
    expect(await reminders(co.tenantId)).toHaveLength(2);

    // A week before the *new* end date the reminder comes again.
    const tenant = await Tenant.findById(co.tenantId).lean();
    await runReminders(new Date(tenant.subscription.currentPeriodEnd.getTime() - 5 * DAY));
    expect((await reminders(co.tenantId)).map((e) => e.kind)).toEqual(['renew_7d', 'payment_received', 'renew_7d']);
  });

  test('not paying: overdue, final reminder, then read-only', async () => {
    clock.set(NOW);
    const co = await company({ subscription: paid(-1) });
    await runReminders(NOW); // 1 day into the 7-day grace period
    await runReminders(at(3)); // still overdue - already told
    await runReminders(at(4.6)); // 2 days of grace left
    await runReminders(at(7)); // read-only
    await runReminders(at(8));
    const sent = await reminders(co.tenantId);
    expect(sent.map((e) => e.kind)).toEqual(['overdue', 'overdue_final', 'closed']);
    expect(sent[0].text).toMatch(/keep working for 6 more days/);
  });

  test('no emails for free, suspended, cancelled or our own account', async () => {
    clock.set(NOW);
    const o = await owner();
    const free = await company({ subscription: { status: 'free', plan: 'free' } });
    const suspended = await company({ subscription: paid(3), active: false });
    const cancelled = await company({ subscription: paid(3, { nextSelection: { plan: 'free', cycle: 'monthly' } }) });
    await runReminders(NOW);
    for (const c of [o, free, suspended, cancelled]) expect(await reminders(c.tenantId)).toHaveLength(0);
  });
});

describe('sending', () => {
  test('goes through the SMTP server when one is set up; a failure is retried on the next run', async () => {
    clock.set(NOW);
    const sendMail = jest.fn().mockRejectedValueOnce(new Error('Invalid login')).mockResolvedValue({ messageId: '1' });
    const co = await company({ subscription: trial(2) });
    mail._setTransport({ sendMail }, { reservedDomains: true });

    await runReminders(NOW);
    let sent = await reminders(co.tenantId);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ status: 'failed', error: 'Invalid login' });

    await runReminders(at(0.05));
    sent = await reminders(co.tenantId);
    expect(sent.map((e) => e.status)).toEqual(['failed', 'sent']);
    const lastCall = sendMail.mock.calls.at(-1)[0];
    expect(lastCall).toMatchObject({ to: co.email, subject: 'Your StockFlow trial ends in 2 days' });
    expect(lastCall.html).toContain('<a href="http://localhost:5173/billing">');

    await runReminders(at(0.1)); // claimed now - not sent a third time
    expect(sendMail).toHaveBeenCalledTimes(2);
  });

  test('never emails reserved demo addresses through a real mail server', async () => {
    clock.set(NOW);
    const sendMail = jest.fn();
    mail._setTransport({ sendMail }); // a "real" server: demo domains stay saved only
    const co = await company({ subscription: trial(2), email: 'someone@demo.example' });
    await runReminders(NOW);
    expect(sendMail).not.toHaveBeenCalled();
    expect((await reminders(co.tenantId))[0]).toMatchObject({ status: 'saved', note: 'Demo address - not sent' });
  });
});

describe('owner console', () => {
  test('owner can email a reminder by hand, and the job does not repeat it', async () => {
    clock.set(NOW);
    const o = await owner();
    const late = await company({ subscription: paid(-2) });
    const fine = await company({ subscription: paid(25) });

    const res = await o.as.post(`/api/platform/tenants/${late.tenantId}/remind`);
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ kind: 'overdue', trigger: 'manual', status: 'saved' });

    await runReminders(NOW);
    expect((await reminders(late.tenantId)).map((e) => e.kind)).toEqual(['overdue']);

    // Pressing it again is allowed - the owner decides.
    expect((await o.as.post(`/api/platform/tenants/${late.tenantId}/remind`)).status).toBe(201);
    expect(await reminders(late.tenantId)).toHaveLength(2);

    const nothing = await o.as.post(`/api/platform/tenants/${fine.tenantId}/remind`);
    expect(nothing.status).toBe(400);
    expect(nothing.body.error.code).toBe('NOTHING_DUE');

    // Customers can't send these, or read the email log.
    expect((await late.as.post(`/api/platform/tenants/${late.tenantId}/remind`)).status).toBe(403);
    expect((await late.as.get('/api/platform/emails')).status).toBe(403);
  });

  test('shows the email log, last email per company, and can run the job on demand', async () => {
    clock.set(NOW);
    const o = await owner();
    const co = await company({ subscription: paid(4) });

    const run = await o.as.post('/api/platform/reminders/run');
    expect(run.status).toBe(200);
    expect(run.body.data.emails).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'renew_7d' })]));

    const log = await o.as.get('/api/platform/emails');
    expect(log.body.data.mail.mode).toBe('saved_only');
    expect(log.body.data.automation).toHaveProperty('everyMinutes');
    const email = log.body.data.emails.find((e) => e.kind === 'renew_7d');
    expect(email).toMatchObject({ company: 'Company ' + seq, label: 'Renewal due in 7 days', status: 'saved' });

    const row = (await o.as.get('/api/platform/tenants')).body.data.find((t) => t._id === String(co.tenantId));
    expect(row.lastEmail).toMatchObject({ kind: 'renew_7d', label: 'Renewal due in 7 days' });
  });

  test('a company set up by the owner can get its login by email, with a phone number for calls', async () => {
    clock.set(NOW);
    const sendMail = jest.fn().mockResolvedValue({ messageId: '1' });
    mail._setTransport({ sendMail }, { reservedDomains: true });
    const o = await owner();
    const res = await o.as.post('/api/platform/tenants').send({
      companyName: 'Ganesh Castings', state: 'MH', name: 'Ganesh P', email: 'ganesh@castings.test', password: 'Welcome-2026',
      contactPhone: '+91 98220 12345', sendLogin: true,
    });
    expect(res.status).toBe(201);
    expect(res.body.data.email).toEqual({ status: 'sent', error: null });

    // The customer's inbox gets the password; our saved copy must not.
    const delivered = sendMail.mock.calls.map(([m]) => m).find((m) => m.to === 'ganesh@castings.test' && /Password:/.test(m.text));
    expect(delivered.text).toContain('Password: Welcome-2026');
    const email = await EmailLog.findOne({ tenant: res.body.data.company._id, kind: 'login' }).lean();
    expect(email.to).toEqual(['ganesh@castings.test']);
    expect(email.text).not.toContain('Welcome-2026');
    expect(email.text).toContain('Password: ••••••••');

    const row = (await o.as.get('/api/platform/tenants')).body.data.find((t) => t.name === 'Ganesh Castings');
    expect(row.contactPhone).toBe('+91 98220 12345');

    const bad = await o.as.post('/api/platform/tenants').send({ companyName: 'X Ltd', name: 'X Y', email: 'x@y.test', password: 'Welcome-2026', contactPhone: 'call me' });
    expect(bad.status).toBe(400);
  });

  test('a test email checks the SMTP settings', async () => {
    const o = await owner();
    const res = await o.as.post('/api/platform/emails/test').send({ to: 'me@mybusiness.in' });
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ kind: 'test', status: 'saved', note: 'No email server set up yet' });
  });
});
