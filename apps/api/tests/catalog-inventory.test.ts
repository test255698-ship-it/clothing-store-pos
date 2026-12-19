import { isValidEan13 } from '@pos/shared';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import sharp from 'sharp';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { connectDatabase, disconnectDatabase } from '../src/config/database.js';
import { loadEnv } from '../src/config/env.js';
import { AuditLog } from '../src/modules/audit/audit.model.js';
import { Branch } from '../src/modules/branches/branch.model.js';
import { Inventory, StockMovement } from '../src/modules/inventory/inventory.model.js';
import { seedFoundation } from '../src/seed/seed.js';

let replSet: MongoMemoryReplSet;
let app: ReturnType<typeof createApp>;
let b1: string;
let b2: string;
let categoryId: string;
let productId: string;
let variants: { id: string; color: string; size: string; barcode: string; stock: { branchId: string; quantity: number }[] }[];

async function login(username: string, password: string) {
  const agent = request.agent(app);
  const res = await agent.post('/api/v1/auth/login').send({ username, password });
  expect(res.status).toBe(200);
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
  b2 = String((await Branch.create({ name: 'فرع نابلس', code: 'B2' }))._id);
});

afterAll(async () => {
  await disconnectDatabase();
  await replSet.stop();
});

describe('products & variants', () => {
  it('creates category + product with color/size matrix and per-branch opening stock', async () => {
    const admin = await login('admin', 'Admin@123');
    const cat = await admin.post('/api/v1/categories').send({ name: 'قمصان رجالية' });
    expect(cat.status).toBe(201);
    categoryId = cat.body.data.id;

    const created = await admin.post('/api/v1/products').send({
      name: 'قميص قطني',
      sku: 'SHIRT-001',
      categoryId,
      purchasePrice: 3000,
      salePrice: 6000,
      minStockLevel: 3,
      variants: [
        { color: 'أبيض', size: 'M', initialStock: [{ branchId: b1, quantity: 10 }, { branchId: b2, quantity: 4 }] },
        { color: 'أبيض', size: 'L', initialStock: [{ branchId: b1, quantity: 2 }] },
        { color: 'أسود', size: 'M', barcode: '6291041500213', initialStock: [{ branchId: b2, quantity: 7 }] },
      ],
    });
    expect(created.status).toBe(201);
    productId = created.body.data.id;

    const detail = await admin.get(`/api/v1/products/${productId}`);
    expect(detail.status).toBe(200);
    variants = detail.body.data.variants;
    expect(variants).toHaveLength(3);
    // Independent, valid generated barcodes for variants without one
    const generated = variants.filter((v) => v.barcode !== '6291041500213');
    for (const v of generated) expect(isValidEan13(v.barcode)).toBe(true);
    expect(new Set(variants.map((v) => v.barcode)).size).toBe(3);
  });

  it('rejects duplicate barcode and duplicate color/size', async () => {
    const admin = await login('admin', 'Admin@123');
    const dupBarcode = await admin.post('/api/v1/products').send({
      name: 'منتج آخر', sku: 'OTHER-1', categoryId, purchasePrice: 100, salePrice: 200,
      variants: [{ color: 'أحمر', size: 'S', barcode: '6291041500213' }],
    });
    expect(dupBarcode.status).toBe(409);
    expect(dupBarcode.body.error.code).toBe('DUPLICATE_BARCODE');

    const dupCombo = await admin.post(`/api/v1/products/${productId}/variants`).send({ color: 'أبيض', size: 'M' });
    expect(dupCombo.status).toBe(409);
  });

  it('finds a variant by barcode scan', async () => {
    const cashier = await login('cashier', 'Cashier@123');
    const target = variants.find((v) => v.color === 'أبيض' && v.size === 'M')!;
    const res = await cashier.get(`/api/v1/products/barcode/${target.barcode}`);
    expect(res.status).toBe(200);
    expect(res.body.data.product.name).toBe('قميص قطني');
    // Cashier is scoped to B1: sees only B1 stock (10), not B2 (4)
    expect(res.body.data.variant.stock).toHaveLength(1);
    expect(res.body.data.variant.totalStock).toBe(10);
    // Cost hidden from cashier
    expect(res.body.data.variant.purchasePrice).toBeUndefined();
  });
});

describe('multi-branch inventory independence', () => {
  it('adjusting B1 stock does not touch B2', async () => {
    const admin = await login('admin', 'Admin@123');
    const target = variants.find((v) => v.color === 'أبيض' && v.size === 'M')!;
    const res = await admin.post('/api/v1/inventory/adjust').send({
      branchId: b1, variantId: target.id, delta: -3, reason: 'تالف',
    });
    expect(res.status).toBe(200);
    expect(res.body.data.quantityAfter).toBe(7);

    const b2Row = await Inventory.findOne({ variantId: target.id, branchId: b2 }).lean();
    expect(b2Row?.quantity).toBe(4);
  });

  it('prevents negative stock', async () => {
    const admin = await login('admin', 'Admin@123');
    const target = variants.find((v) => v.color === 'أبيض' && v.size === 'L')!;
    const res = await admin.post('/api/v1/inventory/adjust').send({
      branchId: b1, variantId: target.id, delta: -99, reason: 'اختبار',
    });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('INSUFFICIENT_STOCK');
  });

  it('records movements + audit for every change', async () => {
    const movements = await StockMovement.find({ branchId: b1 }).sort({ createdAt: 1 }).lean();
    expect(movements.length).toBeGreaterThanOrEqual(3);
    expect(movements.some((m) => m.type === 'opening' && m.quantityDelta === 10)).toBe(true);
    expect(movements.some((m) => m.type === 'adjustment' && m.quantityDelta === -3 && m.quantityAfter === 7)).toBe(true);
    const audits = await AuditLog.find({ action: { $regex: '^stock\\.' } }).lean();
    expect(audits.length).toBeGreaterThanOrEqual(3);
  });

  it('warehouse user cannot adjust stock of a branch outside scope', async () => {
    const warehouse = await login('warehouse', 'Warehouse@123'); // assigned to B1 only
    const target = variants[0];
    const res = await warehouse.post('/api/v1/inventory/adjust').send({
      branchId: b2, variantId: target.id, delta: 5, reason: 'محاولة خارج النطاق',
    });
    expect(res.status).toBe(403);
    const alertsOther = await warehouse.get(`/api/v1/inventory/alerts?branchId=${b2}`);
    expect(alertsOther.status).toBe(403);
  });

  it('cashier cannot adjust stock at all (no permission)', async () => {
    const cashier = await login('cashier', 'Cashier@123');
    const res = await cashier.post('/api/v1/inventory/adjust').send({
      branchId: b1, variantId: variants[0].id, delta: 1, reason: 'x',
    });
    expect(res.status).toBe(403);
  });
});

describe('alerts & stocktake', () => {
  it('alerts list low and out-of-stock within scope', async () => {
    const admin = await login('admin', 'Admin@123');
    // أبيض/L in B1 = 2 (min 3 → low); make a variant out of stock in B2
    const blackM = variants.find((v) => v.color === 'أسود')!;
    await admin.post('/api/v1/inventory/adjust').send({ branchId: b2, variantId: blackM.id, delta: -7, reason: 'بيع تجريبي' });
    const res = await admin.get('/api/v1/inventory/alerts');
    expect(res.status).toBe(200);
    expect(res.body.data.lowStock.some((a: { size: string }) => a.size === 'L')).toBe(true);
    expect(res.body.data.outOfStock.some((a: { color: string }) => a.color === 'أسود')).toBe(true);
  });

  it('stocktake applies counted differences as movements', async () => {
    const warehouse = await login('warehouse', 'Warehouse@123');
    const created = await warehouse.post('/api/v1/inventory/stocktakes').send({ branchId: b1 });
    expect(created.status).toBe(201);
    const stocktakeId = created.body.data.id;

    const detail = await warehouse.get(`/api/v1/inventory/stocktakes/${stocktakeId}`);
    const items = detail.body.data.items as { variantId: string; expectedQuantity: number }[];
    expect(items.length).toBeGreaterThanOrEqual(2);

    // Count one item 1 less than expected, others exact
    const counts = items.map((i, idx) => ({
      variantId: i.variantId,
      countedQuantity: idx === 0 ? i.expectedQuantity - 1 : i.expectedQuantity,
    }));
    await warehouse.put(`/api/v1/inventory/stocktakes/${stocktakeId}/counts`).send({ counts });
    const done = await warehouse.post(`/api/v1/inventory/stocktakes/${stocktakeId}/complete`);
    expect(done.status).toBe(200);
    expect(done.body.data.adjustments).toBe(1);

    const movement = await StockMovement.findOne({ type: 'stocktake', branchId: b1 }).lean();
    expect(movement?.quantityDelta).toBe(-1);
  });
});

describe('barcode labels & image upload', () => {
  it('label payload contains valid barcode, name, color/size and price per variant', async () => {
    const admin = await login('admin', 'Admin@123');
    const res = await admin.get(`/api/v1/products/${productId}/labels`);
    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(3);
    for (const label of res.body.data) {
      expect(label.productName).toBe('قميص قطني');
      expect(label.salePrice).toBe(6000);
      expect(label.barcode).toBeTruthy();
      if (label.barcode.startsWith('200')) expect(isValidEan13(label.barcode)).toBe(true);
    }
  });

  it('uploads and resizes a product image; rejects non-images', async () => {
    const admin = await login('admin', 'Admin@123');
    const png = await sharp({ create: { width: 1200, height: 800, channels: 3, background: '#3366cc' } })
      .png()
      .toBuffer();
    const res = await admin.post('/api/v1/uploads/images').attach('image', png, 'shirt.png');
    expect(res.status).toBe(201);
    expect(res.body.data.url).toMatch(/^\/uploads\/products\/.+\.webp$/);
    const served = await request(app).get(res.body.data.url);
    expect(served.status).toBe(200);

    const bad = await admin.post('/api/v1/uploads/images').attach('image', Buffer.from('not an image'), 'x.txt');
    expect(bad.status).toBe(400);
  });
});
