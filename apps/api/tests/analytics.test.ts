import ExcelJS from 'exceljs';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { connectDatabase, disconnectDatabase } from '../src/config/database.js';
import { loadEnv } from '../src/config/env.js';
import { Branch } from '../src/modules/branches/branch.model.js';
import { Sale } from '../src/modules/sales/sale.model.js';
import { seedFoundation } from '../src/seed/seed.js';

let replSet: MongoMemoryReplSet;
let app: ReturnType<typeof createApp>;
let b1: string;
let b2: string;
let variantId: string;
let customerId: string;
let seq = 0;
const key = () => `ana-key-${++seq}-${Date.now()}`;

async function login(username: string, password: string) {
  const agent = request.agent(app);
  expect((await agent.post('/api/v1/auth/login').send({ username, password })).status).toBe(200);
  return agent;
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
  // Capital 10000 (must never count as revenue)
  await admin.post('/api/v1/accounting/capital').send({ kind: 'opening', amount: 1000000, branchId: b1, idempotencyKey: key() });
  const cat = await admin.post('/api/v1/categories').send({ name: 'قمصان' });
  const product = await admin.post('/api/v1/products').send({
    name: 'قميص', sku: 'SH-1', categoryId: cat.body.data.id, purchasePrice: 5000, salePrice: 10000,
    variants: [{ color: 'أبيض', size: 'M' }],
  });
  variantId = (await admin.get(`/api/v1/products/${product.body.data.id}`)).body.data.variants[0].id;
  const supplierId = (await admin.post('/api/v1/suppliers').send({ name: 'مورد' })).body.data.id;
  customerId = (await admin.post('/api/v1/customers').send({ name: 'سارة' })).body.data.id;
  await admin.post('/api/v1/purchases').send({
    branchId: b1, supplierId, items: [{ variantId, quantity: 20, unitCost: 5000 }],
    paidAmount: 100000, paymentMethod: 'cash', idempotencyKey: key(),
  });
  const expenseCat = await admin.post('/api/v1/accounting/expense-categories').send({ name: 'إيجار' });
  await admin.post('/api/v1/accounting/expenses').send({
    categoryId: expenseCat.body.data.id, amount: 20000, branchId: b1,
    paidFromAccountCode: '1000', idempotencyKey: key(),
  });
  const cashier = await login('cashier', 'Cashier@123');
  await cashier.post('/api/v1/registers/open').send({ branchId: b1, openingCash: 0 });
  // Sale 1: 2 units cash 20000. Sale 2: 1 unit credit to customer 10000.
  const sale1 = await cashier.post('/api/v1/sales').send({
    branchId: b1, items: [{ variantId, quantity: 2 }],
    payments: [{ method: 'cash', amount: 20000 }], idempotencyKey: key(),
  });
  await cashier.post('/api/v1/sales').send({
    branchId: b1, customerId, items: [{ variantId, quantity: 1 }],
    payments: [], idempotencyKey: key(),
  });
  // Return 1 unit from sale 1 (refund 10000)
  const detail = await cashier.get(`/api/v1/sales/${sale1.body.data.id}`);
  await cashier.post('/api/v1/returns').send({
    saleId: sale1.body.data.id,
    items: [{ saleItemId: detail.body.data.items[0].id, quantity: 1, condition: 'resellable' }],
    refundMethod: 'cash', reason: 'مقاس', idempotencyKey: key(),
  });
  // Customer settles the 10000 debt (collection, not new revenue)
  await admin.post(`/api/v1/customers/${customerId}/payments`).send({
    branchId: b1, amount: 10000, method: 'bank', idempotencyKey: key(),
  });
});

afterAll(async () => {
  await disconnectDatabase();
  await replSet.stop();
});

describe('dashboard overview accuracy', () => {
  it('1+2+11. gross/net sales match invoices and single return', async () => {
    const admin = await login('admin', 'Admin@123');
    const res = await admin.get('/api/v1/analytics/overview');
    expect(res.body.data.periodSales).toBe(30000);
    expect(res.body.data.periodInvoices).toBe(2);
    expect(res.body.data.returnsTotal).toBe(10000);
    expect(res.body.data.returnsCount).toBe(1);
    expect(res.body.data.netSales).toBe(20000);
    expect(res.body.data.todaySales).toBe(30000);
  });

  it('3+4+9+10. profit from journals; collection and capital not revenue', async () => {
    const admin = await login('admin', 'Admin@123');
    const res = await admin.get('/api/v1/analytics/overview');
    // Revenue 30000 - returns 10000 = 20000; COGS 15000 - reversal 5000 = 10000; rent 20000
    expect(res.body.data.revenue).toBe(20000);
    expect(res.body.data.cogs).toBe(10000);
    expect(res.body.data.expensesTotal).toBe(20000);
    expect(res.body.data.netProfit).toBe(-10000);
    // Collected: cash sale 20000 + customer settlement 10000
    expect(res.body.data.collected).toBe(30000);
    const income = await admin.get('/api/v1/accounting/reports/income-statement');
    expect(res.body.data.netProfit).toBe(income.body.data.netProfit);
  });

  it('5. stock value at weighted average cost', async () => {
    const admin = await login('admin', 'Admin@123');
    const res = await admin.get('/api/v1/analytics/overview');
    // 20 bought - 3 sold + 1 returned = 18 units x 5000
    expect(res.body.data.stockValue).toBe(90000);
    const inv = await admin.get('/api/v1/analytics/reports/inventory');
    expect(inv.body.data.totals.stockValue).toBe(90000);
    expect(inv.body.data.totals.units).toBe(18);
  });
});

describe('reports', () => {
  it('6+12. branch isolation and date filters', async () => {
    const admin = await login('admin', 'Admin@123');
    const b2Overview = await admin.get(`/api/v1/analytics/overview?branchId=${b2}`);
    expect(b2Overview.body.data.periodSales).toBe(0);
    const branches = await admin.get('/api/v1/analytics/branches');
    const first = branches.body.data.find((b: { branchId: string }) => b.branchId === b1);
    const second = branches.body.data.find((b: { branchId: string }) => b.branchId === b2);
    expect(first.sales).toBe(30000);
    expect(second.sales).toBe(0);
    const past = await admin.get('/api/v1/analytics/overview?from=2020-01-01&to=2020-12-31');
    expect(past.body.data.periodSales).toBe(0);
    // Cashier (B1 only, no reports permission) is blocked
    const cashier = await login('cashier', 'Cashier@123');
    expect((await cashier.get('/api/v1/analytics/overview')).status).toBe(403);
  });

  it('7+8. cashier metrics and payment method classification', async () => {
    const admin = await login('admin', 'Admin@123');
    const res = await admin.get('/api/v1/analytics/reports/cashiers');
    const cashierRow = res.body.data.cashiers[0];
    expect(cashierRow.sales).toBe(30000);
    expect(cashierRow.invoices).toBe(2);
    expect(cashierRow.averageInvoice).toBe(15000);
    expect(cashierRow.returns).toBe(10000);
    expect(cashierRow.byMethod.cash).toBe(20000);
    expect(res.body.data.registers[0].status).toBe('open');
    const sales = await admin.get('/api/v1/analytics/reports/sales');
    const cash = sales.body.data.byMethod.find((m: { method: string }) => m.method === 'cash');
    const bank = sales.body.data.byMethod.find((m: { method: string }) => m.method === 'bank');
    expect(cash.total).toBe(20000);
    expect(bank.total).toBe(10000);
    expect(sales.body.data.totals.netSales).toBe(20000);
  });

  it('charts contain daily/category/top/expense/profit series', async () => {
    const admin = await login('admin', 'Admin@123');
    const res = await admin.get('/api/v1/analytics/charts');
    expect(res.body.data.dailySales[0].total).toBe(30000);
    expect(res.body.data.categorySales[0].name).toBe('قمصان');
    expect(res.body.data.topProducts[0].quantity).toBe(3);
    expect(res.body.data.expensesByCategory[0]).toEqual({ name: 'إيجار', total: 20000 });
    expect(res.body.data.profitTrend[0].netProfit).toBe(-10000);
  });

  it('parties report: top customer and settled balances', async () => {
    const admin = await login('admin', 'Admin@123');
    const res = await admin.get('/api/v1/analytics/reports/parties');
    expect(res.body.data.topCustomers[0].name).toBe('سارة');
    expect(res.body.data.customerDebtors).toHaveLength(0);
    expect(res.body.data.topSuppliers[0].total).toBe(100000);
  });

  it('13. Excel export is a valid workbook with totals', async () => {
    const admin = await login('admin', 'Admin@123');
    const res = await admin
      .get('/api/v1/analytics/export/sales.xlsx')
      .responseType('arraybuffer');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('spreadsheetml');
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(res.body as ArrayBuffer);
    const sheet = workbook.worksheets[0];
    expect(sheet.rowCount).toBeGreaterThanOrEqual(5);
    const values: string[] = [];
    sheet.eachRow((row) => values.push(String(row.getCell(1).value)));
    expect(values).toContain('صافي المبيعات');
  });
});

describe('performance', () => {
  it('14. overview stays fast with 3000 extra invoices (test data, isolated DB)', async () => {
    const cashier = await login('cashier', 'Cashier@123');
    const me = await cashier.get('/api/v1/auth/me');
    const register = await cashier.get('/api/v1/registers/current');
    const docs = Array.from({ length: 3000 }, (_, i) => ({
      number: `PERF-${i}`,
      branchId: b1,
      cashierId: me.body.data.user.id,
      registerId: register.body.data.id,
      subtotal: 10000,
      total: 10000,
      paidAmount: 10000,
      remainingAmount: 0,
      totalCost: 5000,
      paymentStatus: 'paid',
      idempotencyKey: `perf-${i}`,
      date: new Date(),
    }));
    await Sale.insertMany(docs);
    const admin = await login('admin', 'Admin@123');
    const started = Date.now();
    const res = await admin.get('/api/v1/analytics/overview');
    const elapsed = Date.now() - started;
    expect(res.status).toBe(200);
    expect(res.body.data.periodInvoices).toBe(3002);
    expect(elapsed).toBeLessThan(3000);
  });
});
