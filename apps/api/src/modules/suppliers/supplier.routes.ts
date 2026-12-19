import { Router } from 'express';
import { isValidObjectId } from 'mongoose';
import { z } from 'zod';
import { asyncHandler } from '../../common/async-handler.js';
import { escapeRegExp, parseQuery, searchQuery } from '../../common/query.js';
import { ApiError } from '../../common/errors.js';
import { requireAuth, requirePermission } from '../../common/middleware/auth.js';
import { writeAudit } from '../audit/audit.model.js';
import { Payment, Purchase } from '../purchases/purchase.model.js';
import { paySupplier } from '../purchases/purchase.service.js';
import { Supplier } from './supplier.model.js';

export const supplierRouter = Router();
supplierRouter.use(requireAuth);

const objectId = z.string().refine(isValidObjectId, 'معرّف غير صالح');
const supplierSchema = z.object({
  name: z.string().trim().min(2, 'اسم المورد مطلوب'),
  phone: z.string().trim().max(30).optional().default(''),
  address: z.string().trim().max(300).optional().default(''),
  notes: z.string().trim().max(1000).optional().default(''),
});

const serialize = (s: Record<string, unknown>) => ({
  id: String(s._id),
  name: s.name,
  phone: s.phone,
  address: s.address,
  notes: s.notes,
  balance: s.balance,
  isActive: s.isActive,
  createdAt: s.createdAt,
});

supplierRouter.get(
  '/',
  requirePermission('suppliers.view'),
  asyncHandler(async (req, res) => {
    const { search = '' } = parseQuery(req, { search: searchQuery });
    const filter: Record<string, unknown> = {};
    if (search) filter.$or = [{ name: new RegExp(escapeRegExp(search), 'i') }, { phone: new RegExp(escapeRegExp(search), 'i') }];
    const suppliers = await Supplier.find(filter).sort({ name: 1 }).lean();
    res.json({ success: true, data: suppliers.map((s) => serialize(s as unknown as Record<string, unknown>)) });
  }),
);

supplierRouter.post(
  '/',
  requirePermission('suppliers.manage'),
  asyncHandler(async (req, res) => {
    const input = supplierSchema.parse(req.body);
    const supplier = await Supplier.create(input);
    await writeAudit({ userId: req.user!.id, action: 'supplier.create', entityType: 'Supplier', entityId: String(supplier._id), ip: req.ip ?? '' });
    res.status(201).json({ success: true, data: serialize(supplier.toObject() as unknown as Record<string, unknown>) });
  }),
);

supplierRouter.put(
  '/:id',
  requirePermission('suppliers.manage'),
  asyncHandler(async (req, res) => {
    const input = supplierSchema.partial().extend({ isActive: z.boolean().optional() }).parse(req.body);
    const supplier = await Supplier.findByIdAndUpdate(req.params.id, input, { new: true, runValidators: true }).lean();
    if (!supplier) throw ApiError.notFound('المورد غير موجود');
    await writeAudit({ userId: req.user!.id, action: 'supplier.update', entityType: 'Supplier', entityId: String(req.params.id), ip: req.ip ?? '' });
    res.json({ success: true, data: serialize(supplier as unknown as Record<string, unknown>) });
  }),
);

/** Supplier statement: purchases (+), payments/refunds (−), running balance. */
supplierRouter.get(
  '/:id/statement',
  requirePermission('suppliers.view'),
  asyncHandler(async (req, res) => {
    const supplier = await Supplier.findById(req.params.id).lean();
    if (!supplier) throw ApiError.notFound('المورد غير موجود');
    const [purchases, payments] = await Promise.all([
      Purchase.find({ supplierId: supplier._id }).sort({ date: 1, createdAt: 1 }).lean(),
      Payment.find({ supplierId: supplier._id }).sort({ date: 1, createdAt: 1 }).lean(),
    ]);
    type Entry = { date: Date; type: string; reference: string; debit: number; credit: number; note: string };
    const entries: Entry[] = [];
    for (const p of purchases) {
      if (p.status === 'cancelled') {
        entries.push({ date: p.date, type: 'purchase', reference: p.number, debit: p.total, credit: 0, note: 'فاتورة شراء (ملغاة لاحقًا)' });
        entries.push({ date: p.cancelledAt ?? p.date, type: 'purchase_cancel', reference: p.number, debit: 0, credit: p.total, note: `إلغاء: ${p.cancelReason}` });
      } else {
        entries.push({ date: p.date, type: 'purchase', reference: p.number, debit: p.total, credit: 0, note: 'فاتورة شراء' });
      }
    }
    for (const pay of payments) {
      if (pay.type === 'supplierRefund') {
        entries.push({ date: pay.date, type: pay.type, reference: '', debit: pay.amount, credit: 0, note: pay.note || 'استرداد' });
      } else {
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
        supplier: serialize(supplier as unknown as Record<string, unknown>),
        entries: withBalance,
        closingBalance: running,
      },
    });
  }),
);

supplierRouter.post(
  '/:id/payments',
  requirePermission('suppliers.manage'),
  asyncHandler(async (req, res) => {
    const input = z
      .object({
        branchId: objectId,
        amount: z.number().int().positive('المبلغ يجب أن يكون أكبر من صفر'),
        method: z.enum(['cash', 'bank', 'card']).default('cash'),
        note: z.string().trim().max(300).optional(),
      })
      .parse(req.body);
    const result = await paySupplier(
      req.user!,
      { supplierId: String(req.params.id), ...input },
      req.ip ?? '',
    );
    res.status(201).json({ success: true, data: result });
  }),
);
