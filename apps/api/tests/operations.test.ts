import { MongoMemoryReplSet } from 'mongodb-memory-server';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { connectDatabase, disconnectDatabase } from '../src/config/database.js';
import { loadEnv } from '../src/config/env.js';
import { JournalEntry } from '../src/modules/accounting/accounting.model.js';
import { Branch } from '../src/modules/branches/branch.model.js';
import { Inventory } from '../src/modules/inventory/inventory.model.js';
import { Customer } from '../src/modules/sales/sale.model.js';
import { seedFoundation } from '../src/seed/seed.js';

let replSet: MongoMemoryReplSet;
let app: ReturnType<typeof createApp>;
let b1: string;
let b2: string;
let variantA: string; // 10000 price, 5000 cost
let variantB: string; // 15000 price
let customerId: string;
let keySeq = 0;
const key = () => `op-key-${++keySeq}-${Date.now()}`;

async function login(username: string, password: string) {
  const agent = request.agent(app);
  expect((await agent.post('/api/v1/auth/login').send({ username, password })).status).toBe(200);
  return agent;
}
async function stockOf(variantId: string, branchId = b1) {
  const row = await Inventory.findOne({ variantId, branchId }).lean();
  return { quantity: row?.quantity ?? 0, reserved: row?.reservedQuantity ?? 0 };
}
async function sellCash(agent: Awaited<ReturnType<typeof login>>, variantId: string, quantity: number, amount: number, extra: Record<string, unknown> = {}) {
  const res = await agent.post('/api/v1/sales').send({
    branchId: b1,
    items: [{ variantId, quantity }],
    payments: amount > 0 ? [{ method: 'cash', amount }] : [],
    idempotencyKey: key(),
    ...extra,
  });
  expect(res.status).toBe(201);
  const detail = await agent.get(`/api/v1/sales/${res.body.data.id}`);
  return { sale: res.body.data, itemId: detail.body.data.items[0].id };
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
  const cat = await admin.post('/api/v1/categories').send({ name: 'ملابس' });
  const mk = async (name: string, sku: string, price: number) => {
    const p = await admin.post('/api/v1/products').send({
      name, sku, categoryId: cat.body.data.id, purchasePrice: 5000, salePrice: price,
      variants: [{ color: 'أسود', size: 'M', initialStock: [{ branchId: b1, quantity: 20 }] }],
    });
    const d = await admin.get(`/api/v1/products/${p.body.data.id}`);
    return d.body.data.variants[0].id as string;
  };
  variantA = await mk('قميص', 'A-1', 10000);
  variantB = await mk('جاكيت', 'B-1', 15000);
  const supplier = await admin.post('/api/v1/suppliers').send({ name: 'مورد' });
  for (const v of [variantA, variantB]) {
    await admin.post('/api/v1/purchases').send({
      branchId: b1, supplierId: supplier.body.data.id,
      items: [{ variantId: v, quantity: 5, unitCost: 5000 }],
      paidAmount: 25000, idempotencyKey: key(),
    });
  }
  const customer = await admin.post('/api/v1/customers').send({ name: 'سارة', phone: '0599222222' });
  customerId = customer.body.data.id;
  const cashier = await login('cashier', 'Cashier@123');
  await cashier.post('/api/v1/registers/open').send({ branchId: b1, openingCash: 50000 });
});

afterAll(async () => {
  await disconnectDatabase();
  await replSet.stop();
});

describe('returns linked to original invoice', () => {
  it('partial return restocks resellable, refunds cash, journals balanced', async () => {
    const cashier = await login('cashier', 'Cashier@123');
    const { sale, itemId } = await sellCash(cashier, variantA, 3, 30000);
    const before = (await stockOf(variantA)).quantity;
    const res = await cashier.post('/api/v1/returns').send({
      saleId: sale.id,
      items: [{ saleItemId: itemId, quantity: 1, condition: 'resellable' }],
      refundMethod: 'cash', reason: 'مقاس غير مناسب', idempotencyKey: key(),
    });
    expect(res.status).toBe(201);
    expect(res.body.data.totalRefund).toBe(10000);
    expect(res.body.data.cashRefund).toBe(10000);
    expect((await stockOf(variantA)).quantity).toBe(before + 1);
    const journals = await JournalEntry.find({ sourceId: res.body.data.id }).lean();
    expect(journals).toHaveLength(2);
    for (const j of journals) {
      expect(j.lines.reduce((s, l) => s + l.debit, 0)).toBe(j.lines.reduce((s, l) => s + l.credit, 0));
    }
    expect(journals[0].lines.find((l) => l.accountCode === '4020')?.debit).toBe(10000);
  });

  it('cannot return more than sold minus previously returned', async () => {
    const cashier = await login('cashier', 'Cashier@123');
    const { sale, itemId } = await sellCash(cashier, variantA, 2, 20000);
    const first = await cashier.post('/api/v1/returns').send({
      saleId: sale.id, items: [{ saleItemId: itemId, quantity: 2, condition: 'resellable' }],
      refundMethod: 'cash', reason: 'إرجاع كامل', idempotencyKey: key(),
    });
    expect(first.status).toBe(201);
    const second = await cashier.post('/api/v1/returns').send({
      saleId: sale.id, items: [{ saleItemId: itemId, quantity: 1, condition: 'resellable' }],
      refundMethod: 'cash', reason: 'محاولة زائدة', idempotencyKey: key(),
    });
    expect(second.status).toBe(409);
    expect(second.body.error.code).toBe('RETURN_QUANTITY_EXCEEDED');
  });

  it('damaged return is refunded but NOT restocked', async () => {
    const cashier = await login('cashier', 'Cashier@123');
    const { sale, itemId } = await sellCash(cashier, variantA, 1, 10000);
    const before = (await stockOf(variantA)).quantity;
    const res = await cashier.post('/api/v1/returns').send({
      saleId: sale.id, items: [{ saleItemId: itemId, quantity: 1, condition: 'damaged' }],
      refundMethod: 'cash', reason: 'عيب مصنعي', idempotencyKey: key(),
    });
    expect(res.status).toBe(201);
    expect((await stockOf(variantA)).quantity).toBe(before);
  });

  it('credit-sale return reduces customer balance before cash refund', async () => {
    const cashier = await login('cashier', 'Cashier@123');
    const { sale, itemId } = await sellCash(cashier, variantA, 2, 5000, { customerId });
    expect((await Customer.findById(customerId).lean())!.balance).toBe(15000);
    const res = await cashier.post('/api/v1/returns').send({
      saleId: sale.id, items: [{ saleItemId: itemId, quantity: 2, condition: 'resellable' }],
      refundMethod: 'cash', reason: 'إلغاء الشراء', idempotencyKey: key(),
    });
    expect(res.status).toBe(201);
    expect(res.body.data.receivableCredit).toBe(15000);
    expect(res.body.data.cashRefund).toBe(5000);
    expect((await Customer.findById(customerId).lean())!.balance).toBe(0);
  });

  it('duplicate return submission is idempotent', async () => {
    const cashier = await login('cashier', 'Cashier@123');
    const { sale, itemId } = await sellCash(cashier, variantA, 1, 10000);
    const k = key();
    const payload = {
      saleId: sale.id, items: [{ saleItemId: itemId, quantity: 1, condition: 'resellable' }],
      refundMethod: 'cash', reason: 'تكرار', idempotencyKey: k,
    };
    const first = await cashier.post('/api/v1/returns').send(payload);
    const second = await cashier.post('/api/v1/returns').send(payload);
    expect(first.status).toBe(201);
    expect(second.status).toBe(200);
    expect(second.body.data.id).toBe(first.body.data.id);
  });
});

describe('exchange', () => {
  it('exchange links return + new sale and settles the difference', async () => {
    const cashier = await login('cashier', 'Cashier@123');
    const { sale, itemId } = await sellCash(cashier, variantA, 1, 10000);
    const stockA = (await stockOf(variantA)).quantity;
    const stockB = (await stockOf(variantB)).quantity;
    const res = await cashier.post('/api/v1/returns/exchange').send({
      saleId: sale.id,
      returnItems: [{ saleItemId: itemId, quantity: 1, condition: 'resellable' }],
      newItems: [{ variantId: variantB, quantity: 1 }],
      payments: [{ method: 'cash', amount: 5000 }],
      reason: 'استبدال بجاكيت', idempotencyKey: key(),
    });
    expect(res.status).toBe(201);
    expect(res.body.data.returnValue).toBe(10000);
    expect(res.body.data.newSaleTotal).toBe(15000);
    expect(res.body.data.netPaidByCustomer).toBe(5000);
    expect((await stockOf(variantA)).quantity).toBe(stockA + 1);
    expect((await stockOf(variantB)).quantity).toBe(stockB - 1);
  });
});

describe('promotions', () => {
  it('active promotion applies in sale; expired does not; best wins by discount', async () => {
    const admin = await login('admin', 'Admin@123');
    const now = Date.now();
    await admin.post('/api/v1/promotions').send({
      name: 'عرض منتهي', type: 'percent', value: 50, scope: 'all',
      startDate: new Date(now - 10 * 86400000).toISOString(),
      endDate: new Date(now - 86400000).toISOString(), priority: 99,
    });
    await admin.post('/api/v1/promotions').send({
      name: 'خصم 20%', type: 'percent', value: 20, scope: 'all',
      startDate: new Date(now - 86400000).toISOString(),
      endDate: new Date(now + 86400000).toISOString(), priority: 1,
    });
    await admin.post('/api/v1/promotions').send({
      name: 'خصم ثابت صغير', type: 'fixed', value: 500, scope: 'all',
      startDate: new Date(now - 86400000).toISOString(),
      endDate: new Date(now + 86400000).toISOString(), priority: 5,
    });
    const cashier = await login('cashier', 'Cashier@123');
    const res = await cashier.post('/api/v1/sales').send({
      branchId: b1, items: [{ variantId: variantA, quantity: 1 }],
      payments: [{ method: 'cash', amount: 8000 }], idempotencyKey: key(),
    });
    expect(res.status).toBe(201);
    expect(res.body.data.discountTotal).toBe(2000); // 20% beats fixed 500; expired 50% ignored
    expect(res.body.data.total).toBe(8000);
    const detail = await cashier.get(`/api/v1/sales/${res.body.data.id}`);
    expect(detail.body.data.promotionName).toBe('خصم 20%');
  });

  it('manual discount does not stack with non-stackable promotion', async () => {
    const cashier = await login('cashier', 'Cashier@123');
    const res = await cashier.post('/api/v1/sales').send({
      branchId: b1, items: [{ variantId: variantA, quantity: 1 }],
      discountPercent: 10, discountReason: 'يدوي',
      payments: [{ method: 'cash', amount: 8000 }], idempotencyKey: key(),
    });
    expect(res.status).toBe(201);
    expect(res.body.data.discountTotal).toBe(2000); // larger only, not 2000+1000
  });
});

describe('shipping orders', () => {
  it('create reserves stock without revenue; reserved units cannot be sold', async () => {
    const cashier = await login('cashier', 'Cashier@123');
    const journalsBefore = await JournalEntry.countDocuments({ sourceType: 'ShippingOrder' });
    const stock = await stockOf(variantB);
    const res = await cashier.post('/api/v1/shipping').send({
      branchId: b1, customerId, address: 'رام الله، شارع الإرسال',
      deliveryFee: 2000,
      items: [{ variantId: variantB, quantity: stock.quantity }],
      idempotencyKey: key(),
    });
    expect(res.status).toBe(201);
    const after = await stockOf(variantB);
    expect(after.quantity).toBe(stock.quantity);
    expect(after.reserved).toBe(stock.quantity);
    expect(await JournalEntry.countDocuments({ sourceType: 'ShippingOrder' })).toBe(journalsBefore);

    const saleAttempt = await cashier.post('/api/v1/sales').send({
      branchId: b1, items: [{ variantId: variantB, quantity: 1 }],
      payments: [{ method: 'cash', amount: 12000 }], idempotencyKey: key(),
    });
    expect(saleAttempt.status, JSON.stringify(saleAttempt.body)).toBe(409);
    (globalThis as Record<string, unknown>).shippingOrderId = res.body.data.id;
    (globalThis as Record<string, unknown>).shippingTotal = res.body.data.total;
  });

  it('dispatch recognizes revenue + stock out; delivery collects without new revenue', async () => {
    const cashier = await login('cashier', 'Cashier@123');
    const orderId = (globalThis as Record<string, unknown>).shippingOrderId as string;
    const total = (globalThis as Record<string, unknown>).shippingTotal as number;
    const balanceBefore = (await Customer.findById(customerId).lean())!.balance;
    const dispatched = await cashier.post(`/api/v1/shipping/${orderId}/dispatch`);
    expect(dispatched.status, JSON.stringify(dispatched.body)).toBe(200);
    const after = await stockOf(variantB);
    expect(after.quantity).toBe(0);
    expect(after.reserved).toBe(0);
    expect((await Customer.findById(customerId).lean())!.balance).toBe(balanceBefore + total);
    const revenueJournals = await JournalEntry.find({ sourceType: 'ShippingOrder', sourceId: orderId }).lean();
    expect(revenueJournals).toHaveLength(1);
    expect(revenueJournals[0].lines.find((l) => l.accountCode === '4000')?.credit).toBe(total);

    const delivered = await cashier.post(`/api/v1/shipping/${orderId}/deliver`).send({
      collectedAmount: total, method: 'cash',
    });
    expect(delivered.status).toBe(200);
    expect((await Customer.findById(customerId).lean())!.balance).toBe(balanceBefore);
    expect(await JournalEntry.countDocuments({ sourceType: 'ShippingOrder', sourceId: orderId })).toBe(1);
  });

  it('cancel before dispatch releases reservation; branch isolation enforced', async () => {
    const cashier = await login('cashier', 'Cashier@123');
    const created = await cashier.post('/api/v1/shipping').send({
      branchId: b1, customerId, address: 'نابلس',
      items: [{ variantId: variantA, quantity: 2 }], idempotencyKey: key(),
    });
    expect(created.status).toBe(201);
    expect((await stockOf(variantA)).reserved).toBe(2);
    const cancelled = await cashier.post(`/api/v1/shipping/${created.body.data.id}/cancel`);
    expect(cancelled.status).toBe(200);
    expect((await stockOf(variantA)).reserved).toBe(0);

    const otherBranch = await cashier.post('/api/v1/shipping').send({
      branchId: b2, customerId, address: 'مكان آخر',
      items: [{ variantId: variantA, quantity: 1 }], idempotencyKey: key(),
    });
    expect(otherBranch.status).toBe(403);
  });
});
