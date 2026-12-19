import { MongoMemoryReplSet } from 'mongodb-memory-server';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { connectDatabase, disconnectDatabase } from '../src/config/database.js';
import { loadEnv } from '../src/config/env.js';

let replSet: MongoMemoryReplSet;
let app: ReturnType<typeof createApp>;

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
});

afterAll(async () => {
  await disconnectDatabase();
  await replSet.stop();
});

describe('health endpoints', () => {
  it('GET /api/v1/health returns ok', async () => {
    const res = await request(app).get('/api/v1/health');
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.status).toBe('ok');
  });

  it('GET /api/v1/health/ready confirms replica set + transactions', async () => {
    const res = await request(app).get('/api/v1/health/ready');
    expect(res.status).toBe(200);
    expect(res.body.data.database.connected).toBe(true);
    expect(res.body.data.database.replicaSet).toBe('rs0');
    expect(res.body.data.database.transactionsSupported).toBe(true);
  });

  it('unknown route returns unified 404 envelope', async () => {
    const res = await request(app).get('/api/v1/does-not-exist');
    expect(res.status).toBe(404);
    expect(res.body).toMatchObject({ success: false, error: { code: 'NOT_FOUND' } });
  });
});

describe('environment validation', () => {
  it('fails fast when MONGODB_URI is missing', () => {
    expect(() => loadEnv({ NODE_ENV: 'test' })).toThrow(/MONGODB_URI/);
  });
});
