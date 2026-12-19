import { MongoMemoryReplSet } from 'mongodb-memory-server';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { connectDatabase, disconnectDatabase } from '../src/config/database.js';
import { loadEnv } from '../src/config/env.js';
import { Branch } from '../src/modules/branches/branch.model.js';
import { Role } from '../src/modules/roles/role.model.js';
import { User } from '../src/modules/users/user.model.js';
import { seedFoundation } from '../src/seed/seed.js';

let replSet: MongoMemoryReplSet;
let app: ReturnType<typeof createApp>;
let secondBranchId: string;

async function login(username: string, password: string) {
  const agent = request.agent(app);
  const res = await agent.post('/api/v1/auth/login').send({ username, password });
  return { agent, res };
}

beforeAll(async () => {
  replSet = await MongoMemoryReplSet.create({
    replSet: { count: 1, name: 'rs0', storageEngine: 'wiredTiger' },
  });
  const uri = replSet.getUri('clothing_pos_test');
  await connectDatabase(uri);
  app = createApp(
    loadEnv({
      NODE_ENV: 'test',
      MONGODB_URI: uri,
      PORT: '4000',
      JWT_ACCESS_SECRET: 'test-secret-at-least-32-characters-long!!',
    }),
  );
  await seedFoundation();
  const b2 = await Branch.create({ name: 'فرع ثانٍ', code: 'B2' });
  secondBranchId = String(b2._id);
});

afterAll(async () => {
  await disconnectDatabase();
  await replSet.stop();
});

describe('authentication', () => {
  it('rejects wrong password with a generic error', async () => {
    const { res } = await login('admin', 'wrong-password');
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('INVALID_CREDENTIALS');
  });

  it('logs in with HttpOnly cookies and returns profile without password data', async () => {
    const { agent, res } = await login('admin', 'Admin@123');
    expect(res.status).toBe(200);
    const cookies = (res.headers['set-cookie'] as unknown as string[]).join(';');
    expect(cookies).toContain('access_token=');
    expect(cookies).toContain('HttpOnly');
    expect(cookies).toContain('refresh_token=');

    const me = await agent.get('/api/v1/auth/me');
    expect(me.status).toBe(200);
    expect(me.body.data.user.username).toBe('admin');
    expect(me.body.data.user.isSuperAdmin).toBe(true);
    expect(JSON.stringify(me.body)).not.toContain('passwordHash');
    // Super admin sees ALL branches
    expect(me.body.data.branches).toHaveLength(2);
  });

  it('stores passwords as bcrypt hashes only', async () => {
    const admin = await User.findOne({ username: 'admin' }).select('+passwordHash').lean();
    expect(admin?.passwordHash).toMatch(/^\$2[aby]\$/);
    expect(admin?.passwordHash).not.toContain('Admin@123');
  });

  it('blocks unauthenticated access to protected routes', async () => {
    for (const path of ['/api/v1/users', '/api/v1/roles', '/api/v1/branches', '/api/v1/auth/me']) {
      const res = await request(app).get(path);
      expect(res.status, path).toBe(401);
    }
  });

  it('rotates refresh tokens and revokes the family on reuse', async () => {
    const loginRes = await request(app)
      .post('/api/v1/auth/login')
      .send({ username: 'cashier', password: 'Cashier@123' });
    const cookies = loginRes.headers['set-cookie'] as unknown as string[];
    const refreshCookie = cookies.find((c) => c.startsWith('refresh_token='))!.split(';')[0];

    const first = await request(app).post('/api/v1/auth/refresh').set('Cookie', refreshCookie);
    expect(first.status).toBe(200);
    const rotatedCookie = (first.headers['set-cookie'] as unknown as string[])
      .find((c) => c.startsWith('refresh_token='))!
      .split(';')[0];
    expect(rotatedCookie).not.toBe(refreshCookie);

    // Reusing the OLD token = theft signal → whole family revoked
    const reuse = await request(app).post('/api/v1/auth/refresh').set('Cookie', refreshCookie);
    expect(reuse.status).toBe(401);
    const afterRevoke = await request(app).post('/api/v1/auth/refresh').set('Cookie', rotatedCookie);
    expect(afterRevoke.status).toBe(401);
  });

  it('logout revokes the session', async () => {
    const { agent } = await login('accountant', 'Accountant@123');
    expect((await agent.get('/api/v1/auth/me')).status).toBe(200);
    await agent.post('/api/v1/auth/logout');
    expect((await agent.post('/api/v1/auth/refresh')).status).toBe(401);
  });
});

describe('RBAC + branch scope (backend-enforced)', () => {
  it('cashier cannot list users or roles (403 from server)', async () => {
    const { agent } = await login('cashier', 'Cashier@123');
    expect((await agent.get('/api/v1/users')).status).toBe(403);
    expect((await agent.get('/api/v1/roles')).status).toBe(403);
    expect((await agent.post('/api/v1/branches').send({ name: 'فرع', code: 'B9' })).status).toBe(403);
  });

  it('cashier sees only assigned branches and is blocked from other branches', async () => {
    const { agent } = await login('cashier', 'Cashier@123');
    const list = await agent.get('/api/v1/branches');
    expect(list.status).toBe(200);
    expect(list.body.data).toHaveLength(1);
    expect(list.body.data[0].code).toBe('B1');

    const other = await agent.get(`/api/v1/branches/${secondBranchId}`);
    expect(other.status).toBe(403);

    const scopedQuery = await agent.get(`/api/v1/branches?branchId=${secondBranchId}`);
    expect(scopedQuery.status).toBe(403);
  });

  it('super admin manages branches, roles and users', async () => {
    const { agent } = await login('admin', 'Admin@123');
    const roles = await agent.get('/api/v1/roles');
    expect(roles.status).toBe(200);
    expect(roles.body.data).toHaveLength(4);
    const cashierRole = roles.body.data.find((r: { name: string }) => r.name === 'كاشير');

    const created = await agent.post('/api/v1/users').send({
      name: 'كاشير فرع ثانٍ',
      username: 'cashier2',
      password: 'Cashier2@123',
      roleId: cashierRole.id,
      branchIds: [secondBranchId],
      maxDiscountPercent: 5,
    });
    expect(created.status).toBe(201);
    expect(JSON.stringify(created.body)).not.toContain('password');

    const { agent: agent2 } = await login('cashier2', 'Cashier2@123');
    const branches = await agent2.get('/api/v1/branches');
    expect(branches.body.data).toHaveLength(1);
    expect(branches.body.data[0].code).toBe('B2');
  });

  it('permission changes take effect immediately for existing sessions', async () => {
    const { agent: cashierAgent } = await login('cashier', 'Cashier@123');
    expect((await cashierAgent.get('/api/v1/branches')).status).toBe(200);

    const cashierRole = await Role.findOne({ name: 'كاشير' }).lean();
    const original = cashierRole!.permissions;
    await Role.updateOne({ _id: cashierRole!._id }, { permissions: original.filter((p) => p !== 'branches.view') });
    try {
      expect((await cashierAgent.get('/api/v1/branches')).status).toBe(403);
    } finally {
      await Role.updateOne({ _id: cashierRole!._id }, { permissions: original });
    }
  });

  it('deactivated user cannot log in and existing token is rejected', async () => {
    const { agent } = await login('warehouse', 'Warehouse@123');
    expect((await agent.get('/api/v1/auth/me')).status).toBe(200);
    await User.updateOne({ username: 'warehouse' }, { isActive: false });
    try {
      expect((await agent.get('/api/v1/auth/me')).status).toBe(401);
      const { res } = await login('warehouse', 'Warehouse@123');
      expect(res.status).toBe(401);
    } finally {
      await User.updateOne({ username: 'warehouse' }, { isActive: true });
    }
  });

  it('protects the last super admin from deactivation', async () => {
    const { agent } = await login('admin', 'Admin@123');
    const admin = await User.findOne({ username: 'admin' }).lean();
    const res = await agent.put(`/api/v1/users/${admin!._id}`).send({ isActive: false });
    expect(res.status).toBe(409);
  });
});

describe('cashier discount limit (server-side)', () => {
  it('allows discount within the cashier limit (10%)', async () => {
    const { agent } = await login('cashier', 'Cashier@123');
    const res = await agent.post('/api/v1/pos/discount-check').send({ percent: 10 });
    expect(res.status).toBe(200);
    expect(res.body.data.allowed).toBe(true);
  });

  it('rejects discount above the cashier limit', async () => {
    const { agent } = await login('cashier', 'Cashier@123');
    const res = await agent.post('/api/v1/pos/discount-check').send({ percent: 25 });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('DISCOUNT_LIMIT_EXCEEDED');
    expect(res.body.error.details.maxDiscountPercent).toBe(10);
  });

  it('accountant (no sales.create) cannot use the POS discount check', async () => {
    const { agent } = await login('accountant', 'Accountant@123');
    const res = await agent.post('/api/v1/pos/discount-check').send({ percent: 5 });
    expect(res.status).toBe(403);
  });
});
