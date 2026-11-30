// Owner activity log: every change the StockFlow team makes to a customer
// account is recorded, and only the team can read the log.

const { useDatabase } = require('../helpers/db');
const { api } = require('../helpers/factory');
const { Tenant, PlatformAuditLog } = require('../../backend/src/models');

useDatabase();

async function signUp(email, companyName) {
  const res = await api().post('/api/auth/register').send({ name: 'Someone', email, password: 'Password@123', companyName });
  expect(res.status).toBe(201);
  return { tenantId: res.body.data.user.tenant, as: api(res.body.data.token) };
}

async function owner() {
  const o = await signUp('owner@stockflow.dev', 'StockFlow');
  await Tenant.updateOne({ _id: o.tenantId }, { $set: { internal: true } });
  return o;
}

describe('owner activity log', () => {
  test('records trial extensions, suspensions, payments and new companies with who did it', async () => {
    const o = await owner();
    const customer = await signUp('asha@co.test', 'Asha Fabricators');

    expect((await o.as.post(`/api/platform/tenants/${customer.tenantId}/extend-trial`).send({ days: 7 })).status).toBe(200);
    expect((await o.as.patch(`/api/platform/tenants/${customer.tenantId}`).send({ active: false })).status).toBe(200);
    expect((await o.as.patch(`/api/platform/tenants/${customer.tenantId}`).send({ active: true })).status).toBe(200);
    const paid = await o.as.post(`/api/platform/tenants/${customer.tenantId}/payments`).send({
      selection: { plan: 'growth', cycle: 'yearly' }, method: 'bank_transfer', reference: 'UTR123456',
    });
    expect(paid.status).toBe(201);
    const created = await o.as.post('/api/platform/tenants').send({
      companyName: 'Ganesh Castings', state: 'MH', name: 'Ganesh P', email: 'ganesh@castings.test', password: 'Welcome-2026',
    });
    expect(created.status).toBe(201);

    const res = await o.as.get('/api/platform/audit-logs');
    expect(res.status).toBe(200);
    const actions = res.body.data.map((r) => r.action);
    expect(actions).toEqual(['tenant.create', 'payment.record', 'tenant.reactivate', 'tenant.suspend', 'tenant.extend_trial']);
    for (const row of res.body.data) expect(row.actorEmail).toBe('owner@stockflow.dev');
    const payment = res.body.data.find((r) => r.action === 'payment.record');
    expect(payment.tenant.name).toBe('Asha Fabricators');
    expect(payment.summary).toMatch(/SF\/\d{4}-\d{2}\/\d{5}/);
    expect(payment.metadata.reference).toBe('UTR123456');

    // The temporary password never lands in the log.
    const stored = JSON.stringify(await PlatformAuditLog.find().lean());
    expect(stored).not.toContain('Welcome-2026');

    // Filter by action and by company.
    const onlySuspend = await o.as.get('/api/platform/audit-logs?action=tenant.suspend');
    expect(onlySuspend.body.data).toHaveLength(1);
    const forAsha = await o.as.get(`/api/platform/audit-logs?tenant=${customer.tenantId}`);
    expect(forAsha.body.data.map((r) => r.action)).not.toContain('tenant.create');
  });

  test('a failed action is not logged as if it happened', async () => {
    const o = await owner();
    const res = await o.as.post('/api/platform/tenants/64b000000000000000000000/extend-trial').send({ days: 7 });
    expect(res.status).toBe(404);
    expect(await PlatformAuditLog.countDocuments()).toBe(0);
  });

  test('customers cannot read the owner log', async () => {
    const customer = await signUp('ravi@co.test', 'Ravi Traders');
    const res = await customer.as.get('/api/platform/audit-logs');
    expect(res.status).toBe(403);
  });
});
