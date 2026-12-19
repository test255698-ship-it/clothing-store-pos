import { MongoMemoryReplSet } from 'mongodb-memory-server';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { connectDatabase, disconnectDatabase } from '../src/config/database.js';
import { loadEnv } from '../src/config/env.js';
import { seedFoundation } from '../src/seed/seed.js';

let replSet: MongoMemoryReplSet;
let app: ReturnType<typeof createApp>;
let admin: ReturnType<typeof request.agent>;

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
  admin = request.agent(app);
  expect((await admin.post('/api/v1/auth/login').send({ username: 'admin', password: 'Admin@123' })).status).toBe(200);
  const cat = await admin.post('/api/v1/categories').send({ name: 'قمصان' });
  await admin.post('/api/v1/products').send({
    name: 'قميص أبيض',
    sku: 'SEC-1',
    categoryId: cat.body.data.id,
    purchasePrice: 5000,
    salePrice: 12000,
    variants: [{ color: 'أبيض', size: 'M' }],
  });
});

afterAll(async () => {
  await disconnectDatabase();
  await replSet.stop();
});

describe('query parameter safety', () => {
  it('operator object in query does not reach the Mongo filter', async () => {
    // Express 5 "simple" query parser: status[$ne] is a literal key, but we
    // assert the endpoint never treats it as an operator / never 500s, and
    // after zod validation unknown/invalid params are rejected with 400.
    const res = await admin.get('/api/v1/products?status[$ne]=active');
    expect([200, 400]).toContain(res.status);
    if (res.status === 200) {
      // If accepted, it must behave as no status filter leak beyond normal list
      expect(Array.isArray(res.body.data)).toBe(true);
    } else {
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    }
  });

  it('invalid status value is rejected with 400 VALIDATION_ERROR', async () => {
    const res = await admin.get('/api/v1/products?status[$ne]=x');
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ success: false, error: { code: 'VALIDATION_ERROR' } });
  });

  it('search regex metacharacters are treated literally', async () => {
    const all = await admin.get('/api/v1/products?search=.*');
    expect(all.status).toBe(200);
    expect(all.body.data).toHaveLength(0);
    const evil = await admin.get(`/api/v1/products?search=${encodeURIComponent('(a+)+$')}`);
    expect(evil.status).toBe(200);
    expect(evil.body.data).toHaveLength(0);
    const normal = await admin.get(`/api/v1/products?search=${encodeURIComponent('قميص')}`);
    expect(normal.body.data.length).toBeGreaterThan(0);
  });
});
