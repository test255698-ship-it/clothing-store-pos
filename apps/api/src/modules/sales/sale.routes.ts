import { Router } from 'express';
import { isValidObjectId } from 'mongoose';
import { z } from 'zod';
import { asyncHandler } from '../../common/async-handler.js';
import { escapeRegExp, objectIdQuery, paginationQuery, parseQuery, searchQuery } from '../../common/query.js';
import { canAccessBranch, hasPermission } from '../../common/auth-context.js';
import { ApiError } from '../../common/errors.js';
import { requireAuth, requirePermission, scopedBranchIds } from '../../common/middleware/auth.js';
import { writeAudit } from '../audit/audit.model.js';
import { Branch } from '../branches/branch.model.js';
import { ACC } from '../accounting/accounting.model.js';
import { paymentAccountCode, postJournal } from '../accounting/journal.service.js';
import { Payment } from '../purchases/purchase.model.js';
import { Return } from '../returns/return.model.js';
import { ShippingOrder } from '../shipping/shipping.model.js';
import { User } from '../users/user.model.js';
import { CashRegister, Customer, Sale, SaleItem } from './sale.model.js';
import { createSale } from './sale.service.js';

const objectId = z.string().refine(isValidObjectId, 'معرّف غير صالح');

/* ---------------- Cash register sessions ---------------- */
export const registerRouter = Router();
registerRouter.use(requireAuth);

const serializeRegister = (r: Record<string, unknown>) => ({
  id: String(r._id),
  branchId: String(r.branchId),
  userId: String(r.userId),
  status: r.status,
  openingCash: r.openingCash,
  openedAt: r.openedAt,
  closedAt: r.closedAt,
  expectedCash: r.expectedCash,
  countedCash: r.countedCash,
  difference: r.difference,
  differenceReason: r.differenceReason,
  totalsByMethod: r.totalsByMethod,
  salesCount: r.salesCount,
  salesTotal: r.salesTotal,
});

registerRouter.get(
  '/current',
  requirePermission('sales.create'),
  asyncHandler(async (req, res) => {
    const register = await CashRegister.findOne({ userId: req.user!.id, status: 'open' })
      .sort({ openedAt: -1 })
      .lean();
    res.json({
      success: true,
      data: register ? serializeRegister(register as unknown as Record<string, unknown>) : null,
    });
  }),
);

registerRouter.post(
  '/open',
  requirePermission('sales.create'),
  asyncHandler(async (req, res) => {
    const input = z
      .object({ branchId: objectId, openingCash: z.number().int().min(0) })
      .parse(req.body);
    if (!canAccessBranch(req.user!, input.branchId)) throw ApiError.forbidden('فرع خارج صلاحياتك');
    const existing = await CashRegister.findOne({ userId: req.user!.id, status: 'open' }).lean();
    if (existing) throw ApiError.conflict('لديك وردية مفتوحة بالفعل. أغلقها أولًا.');
    const register = await CashRegister.create({
      branchId: input.branchId,
      userId: req.user!.id,
      openingCash: input.openingCash,
    });
    await writeAudit({
      userId: req.user!.id,
      action: 'register.open',
      entityType: 'CashRegister',
      entityId: String(register._id),
      branchId: input.branchId,
      details: { openingCash: input.openingCash },
      ip: req.ip ?? '',
    });
    res.status(201).json({ success: true, data: serializeRegister(register.toObject() as unknown as Record<string, unknown>) });
  }),
);

registerRouter.post(
  '/:id/close',
  requirePermission('sales.create'),
  asyncHandler(async (req, res) => {
    const input = z
      .object({
        countedCash: z.number().int().min(0),
        differenceReason: z.string().trim().max(500).optional().default(''),
      })
      .parse(req.body);
    const register = await CashRegister.findById(req.params.id);
    if (!register) throw ApiError.notFound('الوردية غير موجودة');
    if (String(register.userId) !== req.user!.id && !req.user!.isSuperAdmin) {
      throw ApiError.forbidden('لا تستطيع إغلاق وردية مستخدم آخر');
    }
    if (register.status === 'closed') throw ApiError.conflict('الوردية مغلقة مسبقًا');

    const payments = await Payment.find({ registerId: register._id }).lean();
    const totals = { cash: 0, bank: 0, card: 0 };
    for (const p of payments) {
      const sign = p.type === 'refund' ? -1 : 1;
      if (p.method !== 'credit') totals[p.method] += sign * p.amount;
    }
    const sales = await Sale.find({ registerId: register._id, status: 'completed' }).lean();
    const expectedCash = register.openingCash + totals.cash;
    const difference = input.countedCash - expectedCash;
    if (difference !== 0 && !input.differenceReason) {
      throw ApiError.badRequest('يوجد فرق في الصندوق — سبب الفرق مطلوب');
    }
    register.status = 'closed';
    register.closedAt = new Date();
    register.expectedCash = expectedCash;
    register.countedCash = input.countedCash;
    register.difference = difference;
    register.differenceReason = input.differenceReason;
    register.totalsByMethod = totals;
    register.salesCount = sales.length;
    register.salesTotal = sales.reduce((s, x) => s + x.total, 0);
    await register.save();
    await writeAudit({
      userId: req.user!.id,
      action: 'register.close',
      entityType: 'CashRegister',
      entityId: String(register._id),
      branchId: String(register.branchId),
      details: { expectedCash, countedCash: input.countedCash, difference },
      ip: req.ip ?? '',
    });
    res.json({ success: true, data: serializeRegister(register.toObject() as unknown as Record<string, unknown>) });
  }),
);

/* ---------------- Customers (basic; full accounts in Phase 8) ---------------- */
export const customerRouter = Router();
customerRouter.use(requireAuth);

const customerSchema = z.object({
  name: z.string().trim().min(2, 'اسم العميل مطلوب'),
  phone: z.string().trim().max(30).optional().default(''),
  address: z.string().trim().max(300).optional().default(''),
  notes: z.string().trim().max(1000).optional().default(''),
  creditLimit: z.number().int().min(0).optional().default(0),
});
const serializeCustomer = (c: Record<string, unknown>) => ({
  id: String(c._id),
  name: c.name,
  phone: c.phone,
  address: c.address,
  balance: c.balance,
  creditLimit: c.creditLimit ?? 0,
  isActive: c.isActive,
});

customerRouter.get(
  '/',
  requirePermission('customers.view'),
  asyncHandler(async (req, res) => {
    const { search = '' } = parseQuery(req, { search: searchQuery });
    const filter: Record<string, unknown> = {};
    if (search) filter.$or = [{ name: new RegExp(escapeRegExp(search), 'i') }, { phone: new RegExp(escapeRegExp(search), 'i') }];
    const customers = await Customer.find(filter).sort({ name: 1 }).limit(100).lean();
    res.json({ success: true, data: customers.map((c) => serializeCustomer(c as unknown as Record<string, unknown>)) });
  }),
);

customerRouter.post(
  '/',
  requirePermission('customers.manage'),
  asyncHandler(async (req, res) => {
    const input = customerSchema.parse(req.body);
    const customer = await Customer.create(input);
    await writeAudit({ userId: req.user!.id, action: 'customer.create', entityType: 'Customer', entityId: String(customer._id), ip: req.ip ?? '' });
    res.status(201).json({ success: true, data: serializeCustomer(customer.toObject() as unknown as Record<string, unknown>) });
  }),
);

customerRouter.put(
  '/:id',
  requirePermission('customers.manage'),
  asyncHandler(async (req, res) => {
    const input = customerSchema.partial().extend({ isActive: z.boolean().optional() }).parse(req.body);
    const customer = await Customer.findByIdAndUpdate(req.params.id, input, { new: true, runValidators: true }).lean();
    if (!customer) throw ApiError.notFound('العميل غير موجود');
    res.json({ success: true, data: serializeCustomer(customer as unknown as Record<string, unknown>) });
  }),
);


customerRouter.get(
  '/:id/statement',
  requirePermission('customers.view'),
  asyncHandler(async (req, res) => {
    const customer = await Customer.findById(req.params.id).lean();
    if (!customer) throw ApiError.notFound('العميل غير موجود');
    const [sales, payments, returns, shipping] = await Promise.all([
      Sale.find({ customerId: customer._id }).sort({ date: 1 }).lean(),
      Payment.find({ customerId: customer._id }).sort({ date: 1 }).lean(),
      Return.find({ customerId: customer._id }).sort({ date: 1 }).lean(),
      ShippingOrder.find({ customerId: customer._id, status: { $in: ['dispatched', 'delivered'] } }).sort({ date: 1 }).lean(),
    ]);
    type Entry = { date: Date; type: string; reference: string; debit: number; credit: number; note: string };
    const entries: Entry[] = [];
    for (const sale of sales) {
      if (sale.remainingAmount > 0 || sale.paymentStatus !== 'paid') {
        entries.push({ date: sale.date, type: 'sale', reference: sale.number, debit: sale.total, credit: sale.paidAmount, note: 'فاتورة بيع' });
      }
    }
    for (const order of shipping) {
      entries.push({ date: order.dispatchedAt ?? order.date, type: 'shipping', reference: order.number, debit: order.total, credit: 0, note: 'طلب شحن (عند الشحن)' });
    }
    for (const ret of returns) {
      if (ret.receivableCredit > 0) {
        entries.push({ date: ret.date, type: 'return', reference: ret.number, debit: 0, credit: ret.receivableCredit, note: 'مرتجع خفّض الدين' });
      }
    }
    for (const pay of payments) {
      if (pay.type === 'customerDebt' || pay.type === 'shipping') {
        entries.push({ date: pay.date, type: pay.type, reference: '', debit: 0, credit: pay.amount, note: pay.note || 'دفعة' });
      }
    }
    entries.sort((a, b) => a.date.getTime() - b.date.getTime());
    let running = 0;
    const withBalance = entries.map((e) => {
      running += e.debit - e.credit;
      return { ...e, balanceAfter: running };
    });
    res.json({
      success: true,
      data: {
        customer: serializeCustomer(customer as unknown as Record<string, unknown>),
        entries: withBalance,
        closingBalance: running,
      },
    });
  }),
);

customerRouter.post(
  '/:id/payments',
  requirePermission('customers.manage'),
  asyncHandler(async (req, res) => {
    const input = z
      .object({
        branchId: objectId,
        amount: z.number().int().positive(),
        method: z.enum(['cash', 'bank', 'card']).default('cash'),
        accountCode: z.string().trim().optional(),
        note: z.string().trim().max(300).optional().default(''),
        idempotencyKey: z.string().trim().min(8).max(100),
      })
      .parse(req.body);
    if (!canAccessBranch(req.user!, input.branchId)) throw ApiError.forbidden('فرع خارج صلاحياتك');
    const existing = await Payment.findOne({ idempotencyKey: input.idempotencyKey }).lean();
    if (existing) {
      const customer = await Customer.findById(req.params.id).lean();
      res.json({ success: true, data: { balanceAfter: customer?.balance ?? 0, duplicate: true } });
      return;
    }
    const session = (await import('mongoose')).default;
    const mongoSession = await session.startSession();
    try {
      let balanceAfter = 0;
      await mongoSession.withTransaction(async () => {
        const customer = await Customer.findById(req.params.id).session(mongoSession);
        if (!customer || !customer.isActive) throw ApiError.badRequest('العميل غير موجود أو معطّل');
        if (input.amount > customer.balance) {
          throw ApiError.badRequest(`المبلغ أكبر من المستحق على العميل (${customer.balance})`);
        }
        customer.balance -= input.amount;
        balanceAfter = customer.balance;
        await customer.save({ session: mongoSession });
        const [payment] = await Payment.create(
          [
            {
              type: 'customerDebt',
              amount: input.amount,
              method: input.method,
              branchId: input.branchId,
              customerId: customer._id,
              userId: req.user!.id,
              note: input.note,
              idempotencyKey: input.idempotencyKey,
            },
          ],
          { session: mongoSession },
        );
        await postJournal(
          {
            branchId: input.branchId,
            sourceType: 'Payment',
            sourceId: String(payment._id),
            description: `تسديد عميل — ${customer.name}`,
            lines: [
              { accountCode: input.accountCode ?? paymentAccountCode(input.method), debit: input.amount },
              { accountCode: ACC.RECEIVABLES, credit: input.amount, customerId: String(customer._id) },
            ],
            createdBy: req.user!.id,
          },
          mongoSession,
        );
        await writeAudit(
          { userId: req.user!.id, action: 'customer.payment', entityType: 'Customer', entityId: String(customer._id), branchId: input.branchId, details: { amount: input.amount, balanceAfter }, ip: req.ip ?? '' },
          mongoSession,
        );
      });
      res.status(201).json({ success: true, data: { balanceAfter, duplicate: false } });
    } finally {
      await mongoSession.endSession();
    }
  }),
);

/* ---------------- Sales ---------------- */
export const saleRouter = Router();
saleRouter.use(requireAuth);

const createSaleSchema = z.object({
  branchId: objectId,
  customerId: objectId.nullable().optional(),
  items: z
    .array(z.object({ variantId: objectId, quantity: z.number().int().positive() }))
    .min(1, 'السلة فارغة'),
  discountPercent: z.number().min(0).max(100).default(0),
  discountReason: z.string().trim().max(300).optional(),
  payments: z
    .array(z.object({ method: z.enum(['cash', 'bank', 'card']), amount: z.number().int().min(0) }))
    .default([]),
  idempotencyKey: z.string().trim().min(8).max(100),
});

saleRouter.post(
  '/',
  requirePermission('sales.create'),
  asyncHandler(async (req, res) => {
    const input = createSaleSchema.parse(req.body);
    const result = await createSale(req.user!, input, req.ip ?? '');
    res.status(result.duplicate ? 200 : 201).json({ success: true, data: result });
  }),
);

saleRouter.get(
  '/',
  requirePermission('sales.view'),
  asyncHandler(async (req, res) => {
    const q = parseQuery(req, { ...paginationQuery(), branchId: objectIdQuery.optional(), search: searchQuery });
    const branchIds = scopedBranchIds(req.user!, q.branchId ?? null);
    const { page, limit } = q;
    const filter: Record<string, unknown> = {};
    if (branchIds) filter.branchId = { $in: branchIds };
    if (q.search) filter.number = new RegExp(escapeRegExp(q.search), 'i');
    const [sales, total] = await Promise.all([
      Sale.find(filter).sort({ date: -1, createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean(),
      Sale.countDocuments(filter),
    ]);
    const [customers, branches, cashiers] = await Promise.all([
      Customer.find({ _id: { $in: sales.map((s) => s.customerId).filter(Boolean) } }).lean(),
      Branch.find({ _id: { $in: sales.map((s) => s.branchId) } }).lean(),
      User.find({ _id: { $in: sales.map((s) => s.cashierId) } }).lean(),
    ]);
    const cMap = new Map(customers.map((c) => [String(c._id), c.name]));
    const bMap = new Map(branches.map((b) => [String(b._id), b.name]));
    const uMap = new Map(cashiers.map((u) => [String(u._id), u.name]));
    res.json({
      success: true,
      data: sales.map((s) => ({
        id: String(s._id),
        number: s.number,
        branchName: bMap.get(String(s.branchId)) ?? '',
        customerName: s.customerId ? (cMap.get(String(s.customerId)) ?? '') : 'زبون نقدي',
        cashierName: uMap.get(String(s.cashierId)) ?? '',
        subtotal: s.subtotal,
        discountTotal: s.discountTotal,
        total: s.total,
        paidAmount: s.paidAmount,
        remainingAmount: s.remainingAmount,
        paymentStatus: s.paymentStatus,
        status: s.status,
        date: s.date,
      })),
      meta: { page, limit, total, totalPages: Math.ceil(total / limit) },
    });
  }),
);

/** Invoice detail — also the reprint payload. Reading never creates a sale. */
saleRouter.get(
  '/:id',
  requirePermission('sales.view'),
  asyncHandler(async (req, res) => {
    const sale = await Sale.findById(req.params.id).lean();
    if (!sale) throw ApiError.notFound('الفاتورة غير موجودة');
    scopedBranchIds(req.user!, String(sale.branchId));
    const [items, customer, branch, cashier, payments] = await Promise.all([
      SaleItem.find({ saleId: sale._id }).lean(),
      sale.customerId ? Customer.findById(sale.customerId).lean() : null,
      Branch.findById(sale.branchId).lean(),
      User.findById(sale.cashierId).lean(),
      Payment.find({ saleId: sale._id }).lean(),
    ]);
    const showCost = hasPermission(req.user!, 'accounting.view');
    res.json({
      success: true,
      data: {
        id: String(sale._id),
        number: sale.number,
        branchId: String(sale.branchId),
        branchName: branch?.name ?? '',
        customerName: customer?.name ?? 'زبون نقدي',
        cashierName: cashier?.name ?? '',
        subtotal: sale.subtotal,
        discountTotal: sale.discountTotal,
        discountPercent: sale.discountPercent,
        discountReason: sale.discountReason,
        promotionName: sale.promotionName,
        promotionDiscount: sale.promotionDiscount,
        total: sale.total,
        paidAmount: sale.paidAmount,
        remainingAmount: sale.remainingAmount,
        paymentStatus: sale.paymentStatus,
        status: sale.status,
        date: sale.date,
        payments: payments.map((p) => ({ method: p.method, amount: p.amount, type: p.type })),
        items: items.map((i) => ({
          id: String(i._id),
          variantId: String(i.variantId),
          returnedQuantity: i.returnedQuantity,
          productName: i.productName,
          color: i.color,
          size: i.size,
          barcode: i.barcode,
          quantity: i.quantity,
          unitPrice: i.unitPrice,
          lineTotal: i.lineTotal,
          ...(showCost ? { unitCost: i.unitCost } : {}),
        })),
      },
    });
  }),
);
