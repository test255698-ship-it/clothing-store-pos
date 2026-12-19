#!/usr/bin/env node
/**
 * Demo data seeder (trial only) — fills the system with realistic fake data
 * through the public API so every screen has something to show/test.
 * Usage: BASE_URL=https://clothing-store-pos.onrender.com node scripts/seed-demo.mjs
 * Guard: refuses to run twice (checks for DEMO- SKUs).
 */
const BASE = (process.env.BASE_URL ?? 'http://localhost:4000') + '/api/v1';
const key = () => crypto.randomUUID();

async function login(username, password) {
  const res = await fetch(`${BASE}/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password }),
  });
  const cookie = (res.headers.getSetCookie?.() ?? []).map((c) => c.split(';')[0]).join('; ');
  if (!res.ok) throw new Error(`login ${username} failed: ${res.status}`);
  return cookie;
}
function client(cookie) {
  return async (method, path, body) => {
    const res = await fetch(BASE + path, {
      method, headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: body ? JSON.stringify(body) : undefined,
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`${method} ${path} -> ${res.status} ${JSON.stringify(json).slice(0, 300)}`);
    return json.data;
  };
}

const admin = client(await login(process.env.ADMIN_USER ?? 'admin', process.env.ADMIN_PASS ?? 'Admin@123'));
const cashier = client(await login('cashier', 'Cashier@123'));

const existing = await admin('GET', '/products?search=DEMO-&limit=1').catch(() => null);
const items = existing?.items ?? existing ?? [];
if (Array.isArray(items) && items.length > 0) { console.log('Demo data already exists — skipping.'); process.exit(0); }

const branches = await admin('GET', '/branches');
const b1 = (branches.items ?? branches)[0].id;
console.log('branch', b1);

// Capital so cash/bank balances are realistic
await admin('POST', '/accounting/capital', { kind: 'opening', amount: 5000000, branchId: b1, idempotencyKey: key() });

const cats = {};
for (const name of ['قمصان رجالي', 'فساتين نسائي', 'بناطيل', 'أطفال']) {
  cats[name] = (await admin('POST', '/categories', { name })).id;
}
const suppliers = [];
for (const s of [
  { name: 'شركة النور للملابس', phone: '0599000001', address: 'الخليل' },
  { name: 'مصنع الأناقة', phone: '0599000002', address: 'نابلس' },
]) suppliers.push((await admin('POST', '/suppliers', s)).id);

const catalog = [
  ['قميص أكسفورد', 'DEMO-SH1', 'قمصان رجالي', 4500, 9900, ['أبيض', 'أزرق'], ['M', 'L', 'XL']],
  ['تيشيرت قطني', 'DEMO-TS1', 'قمصان رجالي', 2000, 4900, ['أسود', 'رمادي', 'أخضر'], ['S', 'M', 'L']],
  ['فستان سهرة', 'DEMO-DR1', 'فساتين نسائي', 12000, 24900, ['أحمر', 'أسود'], ['S', 'M']],
  ['فستان صيفي', 'DEMO-DR2', 'فساتين نسائي', 6000, 12900, ['أصفر', 'وردي'], ['S', 'M', 'L']],
  ['بنطلون جينز', 'DEMO-JN1', 'بناطيل', 5500, 11900, ['أزرق غامق', 'أسود'], ['32', '34', '36']],
  ['بنطلون قماش', 'DEMO-PN1', 'بناطيل', 4000, 8900, ['بيج', 'كحلي'], ['32', '34']],
  ['طقم أطفال', 'DEMO-KD1', 'أطفال', 3000, 6900, ['أزرق', 'وردي'], ['4', '6', '8']],
  ['جاكيت شتوي', 'DEMO-JK1', 'قمصان رجالي', 15000, 29900, ['أسود', 'بني'], ['L', 'XL']],
];
const variants = [];
for (const [name, sku, cat, cost, price, colors, sizes] of catalog) {
  const vs = colors.flatMap((color) => sizes.map((size) => ({ color, size })));
  const p = await admin('POST', '/products', { name, sku, categoryId: cats[cat], purchasePrice: cost, salePrice: price, variants: vs });
  const detail = await admin('GET', `/products/${p.id}`);
  for (const v of detail.variants) variants.push({ ...v, cost, price, name });
  console.log('product', name, detail.variants.length, 'variants');
}

// Purchases: stock every variant (8–20 units), partly paid
for (let i = 0; i < suppliers.length; i++) {
  const slice = variants.filter((_, idx) => idx % suppliers.length === i);
  const items = slice.map((v, idx) => ({ variantId: v.id, quantity: 8 + (idx % 5) * 3, unitCost: v.cost }));
  const total = items.reduce((s, it) => s + it.quantity * it.unitCost, 0);
  await admin('POST', '/purchases', {
    branchId: b1, supplierId: suppliers[i], items,
    paidAmount: Math.round(total * 0.6), paymentMethod: i === 0 ? 'cash' : 'bank', idempotencyKey: key(),
  });
  console.log('purchase supplier', i + 1, 'total', total / 100);
}

const customers = [];
for (const c of [
  { name: 'أحمد الخليل', phone: '0599111111' }, { name: 'سارة النجار', phone: '0599222222' },
  { name: 'محمد عودة', phone: '0599333333' }, { name: 'ليلى حسن', phone: '0599444444' },
]) customers.push((await cashier('POST', '/customers', c)).id);

// Promotion: 15% on dresses
await admin('POST', '/promotions', {
  name: 'خصم الفساتين 15%', type: 'percent', value: 15, scope: 'category',
  targetId: cats['فساتين نسائي'], startDate: new Date(Date.now() - 864e5).toISOString(),
  endDate: new Date(Date.now() + 30 * 864e5).toISOString(), priority: 1, isActive: true,
}).catch((e) => console.log('promotion skipped:', e.message));

// Open shift and make sales
await cashier('POST', '/registers/open', { branchId: b1, openingCash: 20000 }).catch(() => {});
const pick = (i) => variants[i % variants.length];
const sales = [];
async function sale(items, payments, customerId) {
  const s = await cashier('POST', '/sales', { branchId: b1, customerId, items, payments, idempotencyKey: key() });
  sales.push(s); return s;
}
await sale([{ variantId: pick(0).id, quantity: 2 }], [{ method: 'cash', amount: pick(0).price * 2 }]);
await sale([{ variantId: pick(5).id, quantity: 1 }, { variantId: pick(9).id, quantity: 1 }],
  [{ method: 'card', amount: pick(5).price + pick(9).price }], customers[1]);
const credit = await sale([{ variantId: pick(12).id, quantity: 1 }], [], customers[0]);
await sale([{ variantId: pick(20).id, quantity: 2 }],
  [{ method: 'cash', amount: pick(20).price }], customers[2]); // partial
await sale([{ variantId: pick(3).id, quantity: 3 }], [{ method: 'cash', amount: pick(3).price * 3 }]);
await admin('POST', `/customers/${customers[0]}/payments`, { branchId: b1, amount: 2000, method: 'cash', idempotencyKey: key() });

// One return (resellable)
const first = await cashier('GET', `/sales/${sales[0].id}`);
await cashier('POST', '/returns', {
  saleId: sales[0].id,
  items: [{ saleItemId: first.items[0].id, quantity: 1, condition: 'resellable' }],
  refundMethod: 'cash', reason: 'مقاس غير مناسب', idempotencyKey: key(),
}).catch((e) => console.log('return skipped:', e.message));

// Shipping: one dispatched+collected, one pending
const ship1 = await cashier('POST', '/shipping', {
  branchId: b1, customerId: customers[3], address: 'رام الله', deliveryFee: 2000,
  items: [{ variantId: pick(7).id, quantity: 1 }], idempotencyKey: key(),
});
await admin('POST', `/shipping/${ship1.id}/dispatch`);
await admin('POST', `/shipping/${ship1.id}/deliver`, { collectedAmount: pick(7).price + 2000, method: 'cash' });
await cashier('POST', '/shipping', {
  branchId: b1, customerId: customers[1], address: 'بيت لحم', deliveryFee: 1500,
  items: [{ variantId: pick(15).id, quantity: 1 }], idempotencyKey: key(),
});

// Expenses
for (const [name, amount] of [['إيجار المحل', 250000], ['كهرباء ومياه', 35000], ['تسويق', 50000]]) {
  const cat = await admin('POST', '/accounting/expense-categories', { name });
  await admin('POST', '/accounting/expenses', {
    categoryId: cat.id, amount, branchId: b1, paidFromAccountCode: '1000', idempotencyKey: key(),
  });
}

const overview = await admin('GET', '/analytics/overview').catch(() => null);
console.log('DONE. Overview:', JSON.stringify(overview).slice(0, 500));
console.log('Shift left OPEN for cashier so POS can be tested immediately.');
