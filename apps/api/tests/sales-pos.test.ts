import { MongoMemoryReplSet } from 'mongodb-memory-server';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { connectDatabase, disconnectDatabase } from '../src/config/database.js';
import { loadEnv } from '../src/config/env.js';
import { JournalEntry } from '../src/modules/accounting/accounting.model.js';
import { Branch } from '../src/modules/branches/branch.model.js';
import { Inventory } from '../src/modules/inventory/inventory.model.js';
import { Customer, Sale, SaleItem } from '../src/modules/sales/sale.model.js';
import { seedFoundation } from '../src/seed/seed.js';

let replSet: MongoMemoryReplSet;
let app: ReturnType<typeof createApp>;
let b1: string;
let b2: string;
let variantId: string;
let customerId: string;
let keySeq = 0;
const key = () => `sale-key-${++keySeq}-${Date.now()}`;

async function login(username: string, password: string) {
  const agent = request.agent(app);
  expect((await agent.post('/api/v1/auth/login').send({ username, password })).status).toBe(200);
  return agent;
}
async function stockOf(branchId: string): Promise<number> {
  return (await Inventory.findOne({ variantId, branchId }).lean())?.quantity ?? 0;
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
  const cat = await admin.post('/api/v1/categories').send({ name: 'فساتين' });
  const product = await admin.post('/api/v1/products').send({
    name: 'فستان صيفي', sku: 'DRESS-1', categoryId: cat.body.data.id,
    purchasePrice: 5000, salePrice: 10000,
    variants: [{ color: 'أحمر', size: 'M', initialStock: [{ branchId: b1, quantity: 20 }, { branchId: b2, quantity: 3 }] }],
  });
  const detail = await admin.get(`/api/v1/products/${product.body.data.id}`);
  variantId = detail.body.data.variants[0].id;
  // Establish WAC = 5000 via a real purchase into B1
  const supplier = await admin.post('/api/v1/suppliers').send({ name: 'مورد' });
  await admin.post('/api/v1/purchases').send({
    branchId: b1, supplierId: supplier.body.data.id,
    items: [{ variantId, quantity: 10, unitCost: 5000 }],
    paidAmount: 50000, idempotencyKey: key(),
  });
  const customer = await admin.post('/api/v1/customers').send({ name: 'أحمد العميل', phone: '0599111111' });
  customerId = customer.body.data.id;
});

afterAll(async () => {
  await disconnectDatabase();
  await replSet.stop();
});

describe('register gate + cash sale', () => {
  it('10. sale without open register is refused', async () => {
    const cashier = await login('cashier', 'Cashier@123');
    const res = await cashier.post('/api/v1/sales').send({
      branchId: b1, items: [{ variantId, quantity: 1 }],
      payments: [{ method: 'cash', amount: 10000 }], idempotencyKey: key(),
    });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('NO_OPEN_REGISTER');
  });

  it('1+13+14. cash sale: stock, balanced journals, cost snapshot hidden from cashier', async () => {
    const cashier = await login('cashier', 'Cashier@123');
    const opened = await cashier.post('/api/v1/registers/open').send({ branchId: b1, openingCash: 20000 });
    expect(opened.status).toBe(201);
    const stockBefore = await stockOf(b1);
    const res = await cashier.post('/api/v1/sales').send({
      branchId: b1, items: [{ variantId, quantity: 2 }],
      payments: [{ method: 'cash', amount: 20000 }], idempotencyKey: key(),
    });
    expect(res.status).toBe(201);
    expect(res.body.data.number).toMatch(/^INV-B1-\d{4}-000001$/);
    expect(res.body.data.total).toBe(20000);
    expect(await stockOf(b1)).toBe(stockBefore - 2);

    const item = await SaleItem.findOne({ saleId: res.body.data.id }).lean();
    expect(item?.unitCost).toBe(5000); // WAC snapshot
    expect(item?.unitPrice).toBe(10000);

    const journals = await JournalEntry.find({ sourceId: res.body.data.id }).lean();
    expect(journals).toHaveLength(2);
    for (const j of journals) {
      expect(j.lines.reduce((s, l) => s + l.debit, 0)).toBe(j.lines.reduce((s, l) => s + l.credit, 0));
    }
    const revenue = journals.find((j) => j.sourceType === 'Sale')!;
    expect(revenue.lines.find((l) => l.accountCode === '1000')?.debit).toBe(20000);
    expect(revenue.lines.find((l) => l.accountCode === '4000')?.credit).toBe(20000);
    const cogs = journals.find((j) => j.sourceType === 'SaleCOGS')!;
    expect(cogs.lines.find((l) => l.accountCode === '5000')?.debit).toBe(10000);

    const detailAsCashier = await cashier.get(`/api/v1/sales/${res.body.data.id}`);
    expect(detailAsCashier.body.data.items[0].unitCost).toBeUndefined();
    const admin = await login('admin', 'Admin@123');
    const detailAsAdmin = await admin.get(`/api/v1/sales/${res.body.data.id}`);
    expect(detailAsAdmin.body.data.items[0].unitCost).toBe(5000);
  });
});

describe('partial, credit, discounts', () => {
  it('2. partial payment records remaining on customer', async () => {
    const cashier = await login('cashier', 'Cashier@123');
    const res = await cashier.post('/api/v1/sales').send({
      branchId: b1, customerId, items: [{ variantId, quantity: 1 }],
      payments: [{ method: 'card', amount: 4000 }], idempotencyKey: key(),
    });
    expect(res.status).toBe(201);
    expect(res.body.data.remainingAmount).toBe(6000);
    expect((await Customer.findById(customerId).lean())!.balance).toBe(6000);
  });

  it('3. credit sale (no payment) updates customer balance; anonymous credit refused', async () => {
    const cashier = await login('cashier', 'Cashier@123');
    const anon = await cashier.post('/api/v1/sales').send({
      branchId: b1, items: [{ variantId, quantity: 1 }], payments: [], idempotencyKey: key(),
    });
    expect(anon.status).toBe(400);
    const res = await cashier.post('/api/v1/sales').send({
      branchId: b1, customerId, items: [{ variantId, quantity: 1 }], payments: [], idempotencyKey: key(),
    });
    expect(res.status).toBe(201);
    expect((await Customer.findById(customerId).lean())!.balance).toBe(16000);
  });

  it('4. discount within cashier limit (10%) applies with reason recorded', async () => {
    const cashier = await login('cashier', 'Cashier@123');
    const res = await cashier.post('/api/v1/sales').send({
      branchId: b1, items: [{ variantId, quantity: 1 }],
      discountPercent: 10, discountReason: 'زبون دائم',
      payments: [{ method: 'cash', amount: 9000 }], idempotencyKey: key(),
    });
    expect(res.status).toBe(201);
    expect(res.body.data.discountTotal).toBe(1000);
    expect(res.body.data.total).toBe(9000);
    const sale = await Sale.findById(res.body.data.id).lean();
    expect(sale?.discountReason).toBe('زبون دائم');
    expect(sale?.discountApprovedBy).toBeTruthy();
  });

  it('5. discount above cashier limit rejected by backend', async () => {
    const cashier = await login('cashier', 'Cashier@123');
    const res = await cashier.post('/api/v1/sales').send({
      branchId: b1, items: [{ variantId, quantity: 1 }],
      discountPercent: 25, discountReason: 'محاولة',
      payments: [{ method: 'cash', amount: 7500 }], idempotencyKey: key(),
    });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('DISCOUNT_LIMIT_EXCEEDED');
  });
});

describe('stock protection, concurrency, idempotency, branch isolation', () => {
  it('7. selling more than available is refused and nothing is saved', async () => {
    const cashier = await login('cashier', 'Cashier@123');
    const salesBefore = await Sale.countDocuments();
    const res = await cashier.post('/api/v1/sales').send({
      branchId: b1, items: [{ variantId, quantity: 9999 }],
      payments: [{ method: 'cash', amount: 99990000 }], idempotencyKey: key(),
    });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('INSUFFICIENT_STOCK');
    expect(await Sale.countDocuments()).toBe(salesBefore);
  });

  it('9. duplicate submission returns same invoice, stock deducted once', async () => {
    const cashier = await login('cashier', 'Cashier@123');
    const k = key();
    const payload = {
      branchId: b1, items: [{ variantId, quantity: 1 }],
      payments: [{ method: 'cash', amount: 10000 }], idempotencyKey: k,
    };
    const stockBefore = await stockOf(b1);
    const first = await cashier.post('/api/v1/sales').send(payload);
    const second = await cashier.post('/api/v1/sales').send(payload);
    expect(first.status).toBe(201);
    expect(second.status).toBe(200);
    expect(second.body.data.id).toBe(first.body.data.id);
    expect(await stockOf(b1)).toBe(stockBefore - 1);
  });

  it('12. cashier cannot sell from another branch', async () => {
    const cashier = await login('cashier', 'Cashier@123');
    const res = await cashier.post('/api/v1/sales').send({
      branchId: b2, items: [{ variantId, quantity: 1 }],
      payments: [{ method: 'cash', amount: 10000 }], idempotencyKey: key(),
    });
    expect(res.status).toBe(403);
  });

  it('8+6. concurrent sales on last units: exactly the available quantity sells', async () => {
    const admin = await login('admin', 'Admin@123');
    await admin.post('/api/v1/registers/open').send({ branchId: b2, openingCash: 0 });
    // B2 has 3 units; fire 5 concurrent single-unit sales
    const attempts = await Promise.all(
      Array.from({ length: 5 }, () =>
        admin.post('/api/v1/sales').send({
          branchId: b2, items: [{ variantId, quantity: 1 }],
          payments: [{ method: 'cash', amount: 10000 }], idempotencyKey: key(),
        }),
      ),
    );
    const succeeded = attempts.filter((r) => r.status === 201);
    const refused = attempts.filter((r) => r.status === 409);
    expect(succeeded).toHaveLength(3);
    expect(refused).toHaveLength(2);
    expect(await stockOf(b2)).toBe(0);
    const numbers = new Set(succeeded.map((r) => r.body.data.number));
    expect(numbers.size).toBe(3);
  });
});

describe('register close + reprint', () => {
  it('11. closing register reconciles expected vs counted cash', async () => {
    const cashier = await login('cashier', 'Cashier@123');
    const current = await cashier.get('/api/v1/registers/current');
    expect(current.body.data.status).toBe('open');
    // Cash in: opening 20000 + cash sales 20000 + 9000 + 10000 = 59000
    const noReason = await cashier
      .post(`/api/v1/registers/${current.body.data.id}/close`)
      .send({ countedCash: 58000 });
    expect(noReason.status).toBe(400);
    const closed = await cashier
      .post(`/api/v1/registers/${current.body.data.id}/close`)
      .send({ countedCash: 58000, differenceReason: 'عجز بسيط قيد المراجعة' });
    expect(closed.status).toBe(200);
    expect(closed.body.data.expectedCash).toBe(59000);
    expect(closed.body.data.difference).toBe(-1000);
    expect(closed.body.data.totalsByMethod.card).toBe(4000);
    expect(closed.body.data.salesCount).toBe(5);
  });

  it('15. reprint payload can be fetched repeatedly without creating sales', async () => {
    const admin = await login('admin', 'Admin@123');
    const list = await admin.get('/api/v1/sales?limit=1');
    const id = list.body.data[0].id;
    const countBefore = await Sale.countDocuments();
    const first = await admin.get(`/api/v1/sales/${id}`);
    const second = await admin.get(`/api/v1/sales/${id}`);
    expect(first.status).toBe(200);
    expect(second.body.data.number).toBe(first.body.data.number);
    expect(await Sale.countDocuments()).toBe(countBefore);
  });
});
