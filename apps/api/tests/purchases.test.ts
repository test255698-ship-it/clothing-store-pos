import { MongoMemoryReplSet } from 'mongodb-memory-server';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { connectDatabase, disconnectDatabase } from '../src/config/database.js';
import { loadEnv } from '../src/config/env.js';
import { JournalEntry } from '../src/modules/accounting/accounting.model.js';
import { Branch } from '../src/modules/branches/branch.model.js';
import { Inventory, StockMovement } from '../src/modules/inventory/inventory.model.js';
import { ProductVariant } from '../src/modules/products/product.model.js';
import { Supplier } from '../src/modules/suppliers/supplier.model.js';
import { seedFoundation } from '../src/seed/seed.js';

let replSet: MongoMemoryReplSet;
let app: ReturnType<typeof createApp>;
let b1: string;
let b2: string;
let supplierId: string;
let variantId: string;
let keySeq = 0;
const key = () => `test-key-${++keySeq}-${Date.now()}`;

async function login(username: string, password: string) {
  const agent = request.agent(app);
  expect((await agent.post('/api/v1/auth/login').send({ username, password })).status).toBe(200);
  return agent;
}

async function stockOf(branchId: string): Promise<number> {
  const row = await Inventory.findOne({ variantId, branchId }).lean();
  return row?.quantity ?? 0;
}
async function avgCost(): Promise<number> {
  return (await ProductVariant.findById(variantId).lean())!.avgCost;
}
async function supplierBalance(): Promise<number> {
  return (await Supplier.findById(supplierId).lean())!.balance;
}

beforeAll(async () => {
  replSet = await MongoMemoryReplSet.create({ replSet: { count: 1, name: 'rs0', storageEngine: 'wiredTiger' } });
  const uri = replSet.getUri('clothing_pos_test');
  await connectDatabase(uri);
  app = createApp(
    loadEnv({ NODE_ENV: 'test', MONGODB_URI: uri, PORT: '4000', JWT_ACCESS_SECRET: 'test-secret-at-least-32-characters-long!!' }),
  );
  await seedFoundation();
  b1 = String((await Branch.findOne({ code: 'B1' }).lean())!._id);
  b2 = String((await Branch.create({ name: 'فرع ثانٍ', code: 'B2' }))._id);

  const admin = await login('admin', 'Admin@123');
  const cat = await admin.post('/api/v1/categories').send({ name: 'بناطيل' });
  const product = await admin.post('/api/v1/products').send({
    name: 'بنطلون جينز', sku: 'JEANS-1', categoryId: cat.body.data.id,
    purchasePrice: 4000, salePrice: 9000,
    variants: [{ color: 'أزرق', size: '32' }],
  });
  const detail = await admin.get(`/api/v1/products/${product.body.data.id}`);
  variantId = detail.body.data.variants[0].id;
  const supplier = await admin.post('/api/v1/suppliers').send({ name: 'مورد الأقمشة', phone: '0599000000' });
  supplierId = supplier.body.data.id;
});

afterAll(async () => {
  await disconnectDatabase();
  await replSet.stop();
});

describe('purchases: cash / credit / partial + WAC', () => {
  it('credit purchase: stock in, balance owed, WAC set, balanced journal', async () => {
    const admin = await login('admin', 'Admin@123');
    const res = await admin.post('/api/v1/purchases').send({
      branchId: b1, supplierId,
      items: [{ variantId, quantity: 10, unitCost: 4000 }],
      paidAmount: 0, idempotencyKey: key(),
    });
    expect(res.status).toBe(201);
    expect(res.body.data.number).toMatch(/^PUR-B1-\d{4}-000001$/);
    expect(res.body.data.total).toBe(40000);
    expect(res.body.data.remainingAmount).toBe(40000);
    expect(await stockOf(b1)).toBe(10);
    expect(await stockOf(b2)).toBe(0);
    expect(await avgCost()).toBe(4000);
    expect(await supplierBalance()).toBe(40000);

    const movement = await StockMovement.findOne({ type: 'purchase', branchId: b1 }).lean();
    expect(movement?.quantityDelta).toBe(10);
    expect(movement?.unitCost).toBe(4000);

    const journals = await JournalEntry.find({ sourceType: 'Purchase' }).lean();
    expect(journals).toHaveLength(1);
    const lines = journals[0].lines;
    expect(lines.find((l) => l.accountCode === '1200')?.debit).toBe(40000); // Dr Inventory
    expect(lines.find((l) => l.accountCode === '2000')?.credit).toBe(40000); // Cr Payables
  });

  it('second purchase at higher cost updates weighted-average cost exactly', async () => {
    const admin = await login('admin', 'Admin@123');
    // 10 @ 4000 in stock; buy 10 @ 6000 → WAC = 5000
    const res = await admin.post('/api/v1/purchases').send({
      branchId: b2, supplierId,
      items: [{ variantId, quantity: 10, unitCost: 6000 }],
      paidAmount: 60000, paymentMethod: 'bank', idempotencyKey: key(),
    });
    expect(res.status).toBe(201);
    expect(res.body.data.remainingAmount).toBe(0); // cash (fully paid)
    expect(await avgCost()).toBe(5000);
    expect(await stockOf(b2)).toBe(10);
    expect(await supplierBalance()).toBe(40000); // unchanged: fully paid
  });

  it('partial payment: remaining becomes supplier debt; payment is liability settlement, not expense', async () => {
    const admin = await login('admin', 'Admin@123');
    const res = await admin.post('/api/v1/purchases').send({
      branchId: b1, supplierId,
      items: [{ variantId, quantity: 4, unitCost: 5000 }],
      discount: 2000, paidAmount: 8000, paymentMethod: 'cash', idempotencyKey: key(),
    });
    expect(res.status).toBe(201);
    expect(res.body.data.total).toBe(18000);
    expect(res.body.data.remainingAmount).toBe(10000);
    expect(await supplierBalance()).toBe(50000);
    expect(await avgCost()).toBe(5000); // bought at current avg

    // Payment journal: Dr Payables / Cr Cash — no expense account anywhere
    const paymentJournals = await JournalEntry.find({ sourceType: 'Payment' }).lean();
    expect(paymentJournals.length).toBeGreaterThanOrEqual(2);
    for (const j of paymentJournals) {
      expect(j.lines.some((l) => l.accountCode.startsWith('5'))).toBe(false);
      const debit = j.lines.reduce((s, l) => s + l.debit, 0);
      const credit = j.lines.reduce((s, l) => s + l.credit, 0);
      expect(debit).toBe(credit);
    }
  });

  it('paying supplier debt reduces balance; overpayment rejected', async () => {
    const admin = await login('admin', 'Admin@123');
    const over = await admin.post(`/api/v1/suppliers/${supplierId}/payments`).send({
      branchId: b1, amount: 999999, method: 'cash',
    });
    expect(over.status).toBe(400);
    const ok = await admin.post(`/api/v1/suppliers/${supplierId}/payments`).send({
      branchId: b1, amount: 20000, method: 'bank', note: 'تسديد جزئي',
    });
    expect(ok.status).toBe(201);
    expect(ok.body.data.balanceAfter).toBe(30000);
    expect(await supplierBalance()).toBe(30000);
  });

  it('supplier statement running balance matches stored balance', async () => {
    const admin = await login('admin', 'Admin@123');
    const res = await admin.get(`/api/v1/suppliers/${supplierId}/statement`);
    expect(res.status).toBe(200);
    expect(res.body.data.closingBalance).toBe(30000);
    expect(res.body.data.supplier.balance).toBe(30000);
    expect(res.body.data.entries.length).toBeGreaterThanOrEqual(5);
  });
});

describe('idempotency, concurrency, branch scope', () => {
  it('duplicate submission with same idempotency key creates one invoice', async () => {
    const admin = await login('admin', 'Admin@123');
    const k = key();
    const payload = {
      branchId: b1, supplierId,
      items: [{ variantId, quantity: 2, unitCost: 5000 }],
      paidAmount: 10000, idempotencyKey: k,
    };
    const first = await admin.post('/api/v1/purchases').send(payload);
    const second = await admin.post('/api/v1/purchases').send(payload);
    expect(first.status).toBe(201);
    expect(second.status).toBe(200);
    expect(second.body.data.duplicate).toBe(true);
    expect(second.body.data.id).toBe(first.body.data.id);
    expect(await stockOf(b1)).toBe(10 + 4 + 2);
  });

  it('concurrent purchases both land with correct total stock', async () => {
    const admin = await login('admin', 'Admin@123');
    const before = await stockOf(b1);
    const [r1, r2] = await Promise.all([
      admin.post('/api/v1/purchases').send({
        branchId: b1, supplierId, items: [{ variantId, quantity: 3, unitCost: 5000 }],
        paidAmount: 15000, idempotencyKey: key(),
      }),
      admin.post('/api/v1/purchases').send({
        branchId: b1, supplierId, items: [{ variantId, quantity: 5, unitCost: 5000 }],
        paidAmount: 25000, idempotencyKey: key(),
      }),
    ]);
    expect([r1.status, r2.status]).toEqual([201, 201]);
    expect(r1.body.data.number).not.toBe(r2.body.data.number);
    expect(await stockOf(b1)).toBe(before + 8);
  });

  it('warehouse user (B1) cannot purchase into B2; cashier cannot purchase', async () => {
    const warehouse = await login('warehouse', 'Warehouse@123');
    const res = await warehouse.post('/api/v1/purchases').send({
      branchId: b2, supplierId, items: [{ variantId, quantity: 1, unitCost: 5000 }],
      paidAmount: 0, idempotencyKey: key(),
    });
    expect(res.status).toBe(403);
    const cashier = await login('cashier', 'Cashier@123');
    const res2 = await cashier.post('/api/v1/purchases').send({
      branchId: b1, supplierId, items: [{ variantId, quantity: 1, unitCost: 5000 }],
      paidAmount: 0, idempotencyKey: key(),
    });
    expect(res2.status).toBe(403);
  });
});

describe('purchase cancellation', () => {
  it('cancel reverses stock, balance, WAC and journals', async () => {
    const admin = await login('admin', 'Admin@123');
    const stockBefore = await stockOf(b2);
    const balanceBefore = await supplierBalance();
    const avgBefore = await avgCost();

    const created = await admin.post('/api/v1/purchases').send({
      branchId: b2, supplierId,
      items: [{ variantId, quantity: 6, unitCost: 8000 }],
      paidAmount: 10000, idempotencyKey: key(),
    });
    expect(created.status).toBe(201);
    expect(await stockOf(b2)).toBe(stockBefore + 6);
    expect(await supplierBalance()).toBe(balanceBefore + 38000);
    expect(await avgCost()).not.toBe(avgBefore);

    const cancelled = await admin
      .post(`/api/v1/purchases/${created.body.data.id}/cancel`)
      .send({ reason: 'خطأ في الفاتورة' });
    expect(cancelled.status).toBe(200);
    expect(await stockOf(b2)).toBe(stockBefore);
    expect(await supplierBalance()).toBe(balanceBefore);
    expect(await avgCost()).toBe(avgBefore);

    const detail = await admin.get(`/api/v1/purchases/${created.body.data.id}`);
    expect(detail.body.data.status).toBe('cancelled');

    const again = await admin
      .post(`/api/v1/purchases/${created.body.data.id}/cancel`)
      .send({ reason: 'مرة أخرى' });
    expect(again.status).toBe(409);
  });

  it('cancel is blocked when purchased stock was already consumed', async () => {
    const admin = await login('admin', 'Admin@123');
    const created = await admin.post('/api/v1/purchases').send({
      branchId: b2, supplierId,
      items: [{ variantId, quantity: 2, unitCost: 5000 }],
      paidAmount: 10000, idempotencyKey: key(),
    });
    // Consume more than this purchase added, via adjustment
    const current = await stockOf(b2);
    await admin.post('/api/v1/inventory/adjust').send({
      branchId: b2, variantId, newQuantity: current - 2, reason: 'استهلاك تجريبي',
    });
    // Now cancelling needs 2 units but only current-2 remain; make it impossible:
    await admin.post('/api/v1/inventory/adjust').send({
      branchId: b2, variantId, newQuantity: 1, reason: 'تصفير تقريبي',
    });
    const res = await admin
      .post(`/api/v1/purchases/${created.body.data.id}/cancel`)
      .send({ reason: 'محاولة إلغاء' });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('INSUFFICIENT_STOCK');
  });
});
