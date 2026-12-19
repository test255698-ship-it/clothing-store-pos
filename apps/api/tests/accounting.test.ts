import { MongoMemoryReplSet } from 'mongodb-memory-server';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { connectDatabase, disconnectDatabase } from '../src/config/database.js';
import { loadEnv } from '../src/config/env.js';
import { JournalEntry } from '../src/modules/accounting/accounting.model.js';
import { Branch } from '../src/modules/branches/branch.model.js';
import { Customer } from '../src/modules/sales/sale.model.js';
import { Supplier } from '../src/modules/suppliers/supplier.model.js';
import { seedFoundation } from '../src/seed/seed.js';

let replSet: MongoMemoryReplSet;
let app: ReturnType<typeof createApp>;
let b1: string;
let b2: string;
let variantId: string;
let customerId: string;
let supplierId: string;
let keySeq = 0;
const key = () => `acc-key-${++keySeq}-${Date.now()}`;

async function login(username: string, password: string) {
  const agent = request.agent(app);
  expect((await agent.post('/api/v1/auth/login').send({ username, password })).status).toBe(200);
  return agent;
}
async function accountBalance(agent: Awaited<ReturnType<typeof login>>, code: string): Promise<number> {
  const res = await agent.get('/api/v1/accounting/accounts');
  return res.body.data.find((a: { code: string }) => a.code === code)?.balance ?? 0;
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
  const product = await admin.post('/api/v1/products').send({
    name: 'قميص', sku: 'SH-1', categoryId: cat.body.data.id, purchasePrice: 5000, salePrice: 10000,
    variants: [{ color: 'أبيض', size: 'M' }],
  });
  variantId = (await admin.get(`/api/v1/products/${product.body.data.id}`)).body.data.variants[0].id;
  supplierId = (await admin.post('/api/v1/suppliers').send({ name: 'مورد' })).body.data.id;
  customerId = (await admin.post('/api/v1/customers').send({ name: 'عميل', creditLimit: 25000 })).body.data.id;
  const cashier = await login('cashier', 'Cashier@123');
  await cashier.post('/api/v1/registers/open').send({ branchId: b1, openingCash: 0 });
});

afterAll(async () => {
  await disconnectDatabase();
  await replSet.stop();
});

describe('capital, purchases, sales baseline', () => {
  it('7. capital recorded as equity, not revenue', async () => {
    const admin = await login('admin', 'Admin@123');
    const res = await admin.post('/api/v1/accounting/capital').send({
      kind: 'opening', amount: 500000, accountCode: '1000', branchId: b1, idempotencyKey: key(),
    });
    expect(res.status).toBe(201);
    expect(await accountBalance(admin, '1000')).toBe(500000);
    expect(await accountBalance(admin, '3000')).toBe(500000);
    expect(await accountBalance(admin, '4000')).toBe(0);
  });

  it('purchase on credit + credit sale create subledger balances', async () => {
    const admin = await login('admin', 'Admin@123');
    await admin.post('/api/v1/purchases').send({
      branchId: b1, supplierId, items: [{ variantId, quantity: 10, unitCost: 5000 }],
      paidAmount: 0, idempotencyKey: key(),
    });
    const cashier = await login('cashier', 'Cashier@123');
    const sale = await cashier.post('/api/v1/sales').send({
      branchId: b1, customerId, items: [{ variantId, quantity: 2 }],
      payments: [{ method: 'cash', amount: 5000 }], idempotencyKey: key(),
    });
    expect(sale.status).toBe(201);
    expect((await Customer.findById(customerId).lean())!.balance).toBe(15000);
    expect((await Supplier.findById(supplierId).lean())!.balance).toBe(50000);
  });

  it('credit limit enforced in backend', async () => {
    const cashier = await login('cashier', 'Cashier@123');
    const res = await cashier.post('/api/v1/sales').send({
      branchId: b1, customerId, items: [{ variantId, quantity: 2 }],
      payments: [], idempotencyKey: key(),
    });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('CREDIT_LIMIT_EXCEEDED');
  });
});

describe('manual journal, expenses, transfers', () => {
  it('1. unbalanced manual journal rejected; balanced accepted; duplicate prevented', async () => {
    const admin = await login('admin', 'Admin@123');
    const bad = await admin.post('/api/v1/accounting/journal').send({
      branchId: b1, description: 'قيد خاطئ',
      lines: [
        { accountCode: '5100', debit: 1000, credit: 0 },
        { accountCode: '1000', debit: 0, credit: 900 },
      ],
      idempotencyKey: key(),
    });
    expect(bad.status).toBe(500);
    expect(bad.body.error.code).toBe('UNBALANCED_JOURNAL');

    const k = key();
    const payload = {
      branchId: b1, description: 'تسوية يدوية',
      lines: [
        { accountCode: '5100', debit: 1000, credit: 0 },
        { accountCode: '1000', debit: 0, credit: 1000 },
      ],
      idempotencyKey: k,
    };
    const first = await admin.post('/api/v1/accounting/journal').send(payload);
    const second = await admin.post('/api/v1/accounting/journal').send(payload);
    expect(first.status).toBe(201);
    expect(second.body.data.duplicate).toBe(true);
    expect(second.body.data.id).toBe(first.body.data.id);
  });

  it('journal reversal creates mirror entry and locks original', async () => {
    const admin = await login('admin', 'Admin@123');
    const created = await admin.post('/api/v1/accounting/journal').send({
      branchId: b1, description: 'قيد للعكس',
      lines: [
        { accountCode: '5100', debit: 2000, credit: 0 },
        { accountCode: '1000', debit: 0, credit: 2000 },
      ],
      idempotencyKey: key(),
    });
    const cashBefore = await accountBalance(admin, '1000');
    const reversed = await admin
      .post(`/api/v1/accounting/journal/${created.body.data.id}/reverse`)
      .send({ reason: 'خطأ إدخال' });
    expect(reversed.status).toBe(201);
    expect(await accountBalance(admin, '1000')).toBe(cashBefore + 2000);
    const again = await admin
      .post(`/api/v1/accounting/journal/${created.body.data.id}/reverse`)
      .send({ reason: 'مرة أخرى' });
    expect(again.status).toBe(409);
  });

  it('2+8. expense posts balanced journal once (idempotent)', async () => {
    const admin = await login('admin', 'Admin@123');
    const category = await admin.post('/api/v1/accounting/expense-categories').send({ name: 'إيجار' });
    expect(category.status).toBe(201);
    const k = key();
    const payload = {
      categoryId: category.body.data.id, amount: 30000, branchId: b1,
      paidFromAccountCode: '1000', note: 'إيجار الشهر', idempotencyKey: k,
    };
    const first = await admin.post('/api/v1/accounting/expenses').send(payload);
    const second = await admin.post('/api/v1/accounting/expenses').send(payload);
    expect(first.status).toBe(201);
    expect(first.body.data.status).toBe('approved');
    expect(second.body.data.duplicate).toBe(true);
    const journals = await JournalEntry.find({ sourceType: 'Expense', sourceId: first.body.data.id }).lean();
    expect(journals).toHaveLength(1);
    expect(journals[0].lines[0].debit).toBe(30000);
  });

  it('5+6. transfer cash→bank works; overdraft payment refused', async () => {
    const admin = await login('admin', 'Admin@123');
    const bankBefore = await accountBalance(admin, '1010');
    const transfer = await admin.post('/api/v1/accounting/cash-movements').send({
      kind: 'transfer', fromAccountCode: '1000', toAccountCode: '1010',
      amount: 100000, branchId: b1, idempotencyKey: key(),
    });
    expect(transfer.status).toBe(201);
    expect(await accountBalance(admin, '1010')).toBe(bankBefore + 100000);
    const overdraft = await admin.post('/api/v1/accounting/cash-movements').send({
      kind: 'payment', fromAccountCode: '1010', counterAccountCode: '5100',
      amount: 99999999, branchId: b1, idempotencyKey: key(),
    });
    expect(overdraft.status).toBe(409);
    expect(overdraft.body.error.code).toBe('INSUFFICIENT_FUNDS');
  });
});

describe('customer & supplier settlement + statements', () => {
  it('3+9. customer payment reduces balance; statement closing matches', async () => {
    const admin = await login('admin', 'Admin@123');
    const k = key();
    const pay = await admin.post(`/api/v1/customers/${customerId}/payments`).send({
      branchId: b1, amount: 15000, method: 'cash', idempotencyKey: k,
    });
    expect(pay.status).toBe(201);
    expect(pay.body.data.balanceAfter).toBe(0);
    const duplicate = await admin.post(`/api/v1/customers/${customerId}/payments`).send({
      branchId: b1, amount: 15000, method: 'cash', idempotencyKey: k,
    });
    expect(duplicate.body.data.duplicate).toBe(true);
    const statement = await admin.get(`/api/v1/customers/${customerId}/statement`);
    expect(statement.body.data.closingBalance).toBe(0);
    expect(statement.body.data.customer.balance).toBe(0);
  });

  it('4+9. supplier settlement reduces payable; statement matches', async () => {
    const admin = await login('admin', 'Admin@123');
    const pay = await admin.post(`/api/v1/suppliers/${supplierId}/payments`).send({
      branchId: b1, amount: 20000, method: 'bank',
    });
    expect(pay.status).toBe(201);
    expect(pay.body.data.balanceAfter).toBe(30000);
    const statement = await admin.get(`/api/v1/suppliers/${supplierId}/statement`);
    expect(statement.body.data.closingBalance).toBe(30000);
  });
});

describe('reports & reconciliation', () => {
  it('11. trial balance totals are equal', async () => {
    const admin = await login('admin', 'Admin@123');
    const res = await admin.get('/api/v1/accounting/reports/trial-balance');
    expect(res.body.data.totalDebit).toBe(res.body.data.totalCredit);
    expect(res.body.data.totalDebit).toBeGreaterThan(0);
  });

  it('12. income statement and balance sheet are coherent', async () => {
    const admin = await login('admin', 'Admin@123');
    const income = await admin.get('/api/v1/accounting/reports/income-statement');
    // Revenue 20000, COGS 10000, expenses: manual 1000 + reversed pair net 0 + rent 30000
    expect(income.body.data.totalRevenue).toBe(20000);
    expect(income.body.data.grossProfit).toBe(10000);
    expect(income.body.data.netProfit).toBe(20000 - 10000 - 31000);
    const sheet = await admin.get('/api/v1/accounting/reports/balance-sheet');
    expect(sheet.body.data.balanced).toBe(true);
    expect(sheet.body.data.totalAssets).toBe(sheet.body.data.totalLiabilities + sheet.body.data.totalEquity);
  });

  it('10. cash/bank balances match journal ledger; reconciliation differences zero', async () => {
    const admin = await login('admin', 'Admin@123');
    const ledger = await admin.get('/api/v1/accounting/reports/ledger/1000');
    expect(ledger.body.data.closingBalance).toBe(await accountBalance(admin, '1000'));
    const rec = await admin.get('/api/v1/accounting/reconciliation');
    expect(rec.body.data.receivables.difference).toBe(0);
    expect(rec.body.data.payables.difference).toBe(0);
    expect(rec.body.data.inventory.difference).toBe(0);
  });

  it('14. prior operations were not re-posted (one journal set per sale/purchase)', async () => {
    const saleJournals = await JournalEntry.countDocuments({ sourceType: 'Sale' });
    const purchaseJournals = await JournalEntry.countDocuments({ sourceType: 'Purchase' });
    expect(saleJournals).toBe(1);
    expect(purchaseJournals).toBe(1);
  });

  it('13. cashier cannot access accounting; branch filter isolates', async () => {
    const cashier = await login('cashier', 'Cashier@123');
    expect((await cashier.get('/api/v1/accounting/accounts')).status).toBe(403);
    expect((await cashier.post('/api/v1/accounting/journal').send({})).status).toBe(403);
    const admin = await login('admin', 'Admin@123');
    const b2Trial = await admin.get(`/api/v1/accounting/reports/trial-balance?branchId=${b2}`);
    expect(b2Trial.body.data.totalDebit).toBe(0);
    const b1Trial = await admin.get(`/api/v1/accounting/reports/trial-balance?branchId=${b1}`);
    expect(b1Trial.body.data.totalDebit).toBeGreaterThan(0);
  });

  it('used system account cannot be deleted', async () => {
    const admin = await login('admin', 'Admin@123');
    const accounts = await admin.get('/api/v1/accounting/accounts');
    const cash = accounts.body.data.find((a: { code: string }) => a.code === '1000');
    const res = await admin.delete(`/api/v1/accounting/accounts/${cash.id}`);
    expect(res.status).toBe(409);
  });
});
