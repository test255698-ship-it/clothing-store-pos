import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import mongoose from 'mongoose';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { connectDatabase, disconnectDatabase } from '../src/config/database.js';
import { loadEnv } from '../src/config/env.js';
import { Branch } from '../src/modules/branches/branch.model.js';
import { Inventory } from '../src/modules/inventory/inventory.model.js';
import { Customer } from '../src/modules/sales/sale.model.js';
import { Supplier } from '../src/modules/suppliers/supplier.model.js';
import { seedFoundation } from '../src/seed/seed.js';

let replSet: MongoMemoryReplSet;
let app: ReturnType<typeof createApp>;
let b1: string;
let seq = 0;
const key = () => `e2e-key-${++seq}-${Date.now()}`;

async function login(username: string, password: string) {
  const agent = request.agent(app);
  expect((await agent.post('/api/v1/auth/login').send({ username, password })).status).toBe(200);
  return agent;
}

beforeAll(async () => {
  process.env.BACKUP_DIR = await mkdtemp(path.join(tmpdir(), 'pos-backups-'));
  replSet = await MongoMemoryReplSet.create({ replSet: { count: 1, name: 'rs0', storageEngine: 'wiredTiger' } });
  const uri = replSet.getUri('clothing_pos_test');
  await connectDatabase(uri);
  app = createApp(
    loadEnv({ NODE_ENV: 'test', MONGODB_URI: uri, PORT: '4000', JWT_ACCESS_SECRET: 'test-secret-at-least-32-characters-long!!' }),
  );
  await seedFoundation();
  b1 = String((await Branch.findOne({ code: 'B1' }).lean())!._id);
});

afterAll(async () => {
  await disconnectDatabase();
  await replSet.stop();
});

describe('settings & store identity', () => {
  it('store name saved and exposed publicly for receipts; tax stays disabled', async () => {
    const admin = await login('admin', 'Admin@123');
    const saved = await admin.put('/api/v1/system/settings').send({
      storeName: 'متجر النجم للملابس', phone: '0599000000', taxEnabled: false,
    });
    expect(saved.status).toBe(200);
    const pub = await request(app).get('/api/v1/system/settings/public');
    expect(pub.body.data.storeName).toBe('متجر النجم للملابس');
    const settings = await admin.get('/api/v1/system/settings');
    expect(settings.body.data.taxEnabled).toBe(false);
    expect(settings.body.data.currencySymbol).toBe('₪');
    const cashier = await login('cashier', 'Cashier@123');
    expect((await cashier.get('/api/v1/system/settings')).status).toBe(403);
    expect((await cashier.post('/api/v1/system/backups')).status).toBe(403);
  });
});

describe('full end-to-end scenario', () => {
  it('supplier → purchase → sale cash/credit → payment → return → exchange → shipping → expense → close → reports', async () => {
    const admin = await login('admin', 'Admin@123');
    const cashier = await login('cashier', 'Cashier@123');

    await admin.post('/api/v1/accounting/capital').send({
      kind: 'opening', amount: 2000000, branchId: b1, idempotencyKey: key(),
    });
    // 1-2. Supplier + purchase 30 shirts @50, half paid
    const supplierId = (await admin.post('/api/v1/suppliers').send({ name: 'مورد الملابس' })).body.data.id;
    const cat = await admin.post('/api/v1/categories').send({ name: 'قمصان' });
    const product = await admin.post('/api/v1/products').send({
      name: 'قميص', sku: 'SH-1', categoryId: cat.body.data.id, purchasePrice: 5000, salePrice: 12000,
      variants: [{ color: 'أبيض', size: 'M' }, { color: 'أسود', size: 'L' }],
    });
    const detail = await admin.get(`/api/v1/products/${product.body.data.id}`);
    const white = detail.body.data.variants.find((v: { color: string }) => v.color === 'أبيض').id;
    const black = detail.body.data.variants.find((v: { color: string }) => v.color === 'أسود').id;
    const purchase = await admin.post('/api/v1/purchases').send({
      branchId: b1, supplierId,
      items: [
        { variantId: white, quantity: 20, unitCost: 5000 },
        { variantId: black, quantity: 10, unitCost: 5000 },
      ],
      paidAmount: 75000, paymentMethod: 'cash', idempotencyKey: key(),
    });
    expect(purchase.status).toBe(201);
    // 3. Stock received
    expect((await Inventory.findOne({ variantId: white, branchId: b1 }).lean())!.quantity).toBe(20);
    // 4. Supplier payment settles the rest
    const supplierPay = await admin.post(`/api/v1/suppliers/${supplierId}/payments`).send({
      branchId: b1, amount: 75000, method: 'bank',
    });
    expect(supplierPay.body.data.balanceAfter).toBe(0);

    // 5. Open shift
    await cashier.post('/api/v1/registers/open').send({ branchId: b1, openingCash: 10000 });
    const customerId = (await cashier.post('/api/v1/customers').send({ name: 'عميل' })).body.data.id;
    // 6. Cash sale 2 white (240) + credit sale 1 black (120)
    const cashSale = await cashier.post('/api/v1/sales').send({
      branchId: b1, items: [{ variantId: white, quantity: 2 }],
      payments: [{ method: 'cash', amount: 24000 }], idempotencyKey: key(),
    });
    expect(cashSale.status).toBe(201);
    const creditSale = await cashier.post('/api/v1/sales').send({
      branchId: b1, customerId, items: [{ variantId: black, quantity: 1 }],
      payments: [], idempotencyKey: key(),
    });
    expect(creditSale.status).toBe(201);
    // 7. Customer pays half
    const custPay = await admin.post(`/api/v1/customers/${customerId}/payments`).send({
      branchId: b1, amount: 6000, method: 'cash', idempotencyKey: key(),
    });
    expect(custPay.body.data.balanceAfter).toBe(6000);
    // 8. Return 1 white from cash sale
    const cashDetail = await cashier.get(`/api/v1/sales/${cashSale.body.data.id}`);
    const ret = await cashier.post('/api/v1/returns').send({
      saleId: cashSale.body.data.id,
      items: [{ saleItemId: cashDetail.body.data.items[0].id, quantity: 1, condition: 'resellable' }],
      refundMethod: 'cash', reason: 'مقاس', idempotencyKey: key(),
    });
    expect(ret.status).toBe(201);
    // 9. Exchange: return remaining white, take black (same price)
    const exchange = await cashier.post('/api/v1/returns/exchange').send({
      saleId: cashSale.body.data.id,
      returnItems: [{ saleItemId: cashDetail.body.data.items[0].id, quantity: 1, condition: 'resellable' }],
      newItems: [{ variantId: black, quantity: 1 }],
      payments: [], reason: 'لون', idempotencyKey: key(),
    });
    expect(exchange.status).toBe(201);
    // 10. Shipping order 1 white, dispatch, collect
    const ship = await cashier.post('/api/v1/shipping').send({
      branchId: b1, customerId, address: 'الخليل', deliveryFee: 2000,
      items: [{ variantId: white, quantity: 1 }], idempotencyKey: key(),
    });
    expect(ship.status).toBe(201);
    expect((await admin.post(`/api/v1/shipping/${ship.body.data.id}/dispatch`)).status).toBe(200);
    const delivered = await admin.post(`/api/v1/shipping/${ship.body.data.id}/deliver`).send({
      collectedAmount: 14000, method: 'cash',
    });
    expect(delivered.status).toBe(200);
    // 11. Expense
    const expenseCat = await admin.post('/api/v1/accounting/expense-categories').send({ name: 'كهرباء' });
    const expense = await admin.post('/api/v1/accounting/expenses').send({
      categoryId: expenseCat.body.data.id, amount: 15000, branchId: b1,
      paidFromAccountCode: '1000', idempotencyKey: key(),
    });
    expect(expense.body.data.status).toBe('approved');
    // 12. Close shift: opening 100 + cash sale 240 - refund 120 = 220 expected
    const register = await cashier.get('/api/v1/registers/current');
    const closed = await cashier.post(`/api/v1/registers/${register.body.data.id}/close`).send({
      countedCash: 22000,
    });
    expect(closed.status).toBe(200);
    expect(closed.body.data.expectedCash).toBe(22000);
    expect(closed.body.data.difference).toBe(0);

    // Stock: white 20-2+1(return)+1(exchange return)-1(shipping)=19; black 10-1-1=8
    expect((await Inventory.findOne({ variantId: white, branchId: b1 }).lean())!.quantity).toBe(19);
    expect((await Inventory.findOne({ variantId: black, branchId: b1 }).lean())!.quantity).toBe(8);
    expect((await Customer.findById(customerId).lean())!.balance).toBe(6000);
    expect((await Supplier.findById(supplierId).lean())!.balance).toBe(0);

    // 13. Journals balanced + integrity healthy
    const integrity = await admin.get('/api/v1/system/integrity');
    expect(integrity.body.data.healthy).toBe(true);
    expect(integrity.body.data.unbalancedJournals).toHaveLength(0);
    expect(integrity.body.data.receivablesDifference).toBe(0);
    expect(integrity.body.data.payablesDifference).toBe(0);
    expect(integrity.body.data.inventoryDifference).toBe(0);
    const trial = await admin.get('/api/v1/accounting/reports/trial-balance');
    expect(trial.body.data.totalDebit).toBe(trial.body.data.totalCredit);

    // 14. Dashboard: sales 240+120+120(exchange new sale)=480; returns 120+120=240; net 240
    const overview = await admin.get('/api/v1/analytics/overview');
    expect(overview.body.data.periodSales).toBe(48000);
    expect(overview.body.data.returnsTotal).toBe(24000);
    expect(overview.body.data.netSales).toBe(24000);
    // Revenue journal: sales 480 - returns 240 + shipping 140 = 380
    expect(overview.body.data.revenue).toBe(38000);
  });
});

describe('backup & restore', () => {
  it('creates full backup and restores into separate test database only', async () => {
    const admin = await login('admin', 'Admin@123');
    const created = await admin.post('/api/v1/system/backups');
    expect(created.status).toBe(201);
    expect(created.body.data.documents).toBeGreaterThan(0);
    expect(created.body.data.sizeBytes).toBeGreaterThan(0);
    const list = await admin.get('/api/v1/system/backups');
    expect(list.body.data[0].fileName).toBe(created.body.data.fileName);

    const refused = await admin
      .post(`/api/v1/system/backups/${created.body.data.id}/restore-test`)
      .send({ targetDatabase: 'clothing_pos_test' });
    expect(refused.status).toBe(500);

    const restored = await admin
      .post(`/api/v1/system/backups/${created.body.data.id}/restore-test`)
      .send({ targetDatabase: 'clothing_pos_restore_test' });
    expect(restored.status).toBe(200);
    expect(restored.body.data.documents).toBe(created.body.data.documents);
    const testDb = mongoose.connection.useDb('clothing_pos_restore_test', { useCache: false });
    const salesInBackup = await testDb.db!.collection('sales').countDocuments();
    expect(salesInBackup).toBeGreaterThanOrEqual(3);
    await testDb.db!.dropDatabase();
  });
});
