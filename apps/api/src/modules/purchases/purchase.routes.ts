import { Router } from 'express';
import { isValidObjectId } from 'mongoose';
import { z } from 'zod';
import { asyncHandler } from '../../common/async-handler.js';
import { objectIdQuery, paginationQuery, parseQuery } from '../../common/query.js';
import { ApiError } from '../../common/errors.js';
import { requireAuth, requirePermission, scopedBranchIds } from '../../common/middleware/auth.js';
import { Branch } from '../branches/branch.model.js';
import { Supplier } from '../suppliers/supplier.model.js';
import { Purchase, PurchaseItem } from './purchase.model.js';
import { cancelPurchase, createPurchase } from './purchase.service.js';

export const purchaseRouter = Router();
purchaseRouter.use(requireAuth);

const objectId = z.string().refine(isValidObjectId, 'معرّف غير صالح');

const createSchema = z.object({
  branchId: objectId,
  supplierId: objectId,
  items: z
    .array(
      z.object({
        variantId: objectId,
        quantity: z.number().int().positive(),
        unitCost: z.number().int().min(0),
      }),
    )
    .min(1, 'أضف صنفًا واحدًا على الأقل'),
  discount: z.number().int().min(0).default(0),
  paidAmount: z.number().int().min(0).default(0),
  paymentMethod: z.enum(['cash', 'bank', 'card']).default('cash'),
  note: z.string().trim().max(500).optional(),
  idempotencyKey: z.string().trim().min(8).max(100),
});

purchaseRouter.post(
  '/',
  requirePermission('purchases.create'),
  asyncHandler(async (req, res) => {
    const input = createSchema.parse(req.body);
    const result = await createPurchase(req.user!, input, req.ip ?? '');
    res.status(result.duplicate ? 200 : 201).json({ success: true, data: result });
  }),
);

purchaseRouter.get(
  '/',
  requirePermission('purchases.view'),
  asyncHandler(async (req, res) => {
    const q = parseQuery(req, { ...paginationQuery(), branchId: objectIdQuery.optional(), supplierId: objectIdQuery.optional(), status: z.enum(['completed', 'cancelled']).optional() });
    const branchIds = scopedBranchIds(req.user!, q.branchId ?? null);
    const { page, limit } = q;
    const filter: Record<string, unknown> = {};
    if (branchIds) filter.branchId = { $in: branchIds };
    if (q.supplierId) filter.supplierId = q.supplierId;
    if (q.status) filter.status = q.status;
    const [purchases, total] = await Promise.all([
      Purchase.find(filter).sort({ date: -1, createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean(),
      Purchase.countDocuments(filter),
    ]);
    const [suppliers, branches] = await Promise.all([
      Supplier.find({ _id: { $in: purchases.map((p) => p.supplierId) } }).lean(),
      Branch.find({ _id: { $in: purchases.map((p) => p.branchId) } }).lean(),
    ]);
    const sMap = new Map(suppliers.map((s) => [String(s._id), s.name]));
    const bMap = new Map(branches.map((b) => [String(b._id), b.name]));
    res.json({
      success: true,
      data: purchases.map((p) => ({
        id: String(p._id),
        number: p.number,
        branchId: String(p.branchId),
        branchName: bMap.get(String(p.branchId)) ?? '',
        supplierId: String(p.supplierId),
        supplierName: sMap.get(String(p.supplierId)) ?? '',
        subtotal: p.subtotal,
        discount: p.discount,
        total: p.total,
        paidAmount: p.paidAmount,
        remainingAmount: p.remainingAmount,
        paymentStatus: p.paymentStatus,
        status: p.status,
        date: p.date,
      })),
      meta: { page, limit, total, totalPages: Math.ceil(total / limit) },
    });
  }),
);

purchaseRouter.get(
  '/:id',
  requirePermission('purchases.view'),
  asyncHandler(async (req, res) => {
    const purchase = await Purchase.findById(req.params.id).lean();
    if (!purchase) throw ApiError.notFound('فاتورة الشراء غير موجودة');
    scopedBranchIds(req.user!, String(purchase.branchId));
    const [items, supplier, branch] = await Promise.all([
      PurchaseItem.find({ purchaseId: purchase._id }).lean(),
      Supplier.findById(purchase.supplierId).lean(),
      Branch.findById(purchase.branchId).lean(),
    ]);
    res.json({
      success: true,
      data: {
        id: String(purchase._id),
        number: purchase.number,
        branchName: branch?.name ?? '',
        supplierName: supplier?.name ?? '',
        subtotal: purchase.subtotal,
        discount: purchase.discount,
        total: purchase.total,
        paidAmount: purchase.paidAmount,
        remainingAmount: purchase.remainingAmount,
        paymentStatus: purchase.paymentStatus,
        status: purchase.status,
        date: purchase.date,
        note: purchase.note,
        items: items.map((i) => ({
          variantId: String(i.variantId),
          productName: i.productName,
          color: i.color,
          size: i.size,
          barcode: i.barcode,
          quantity: i.quantity,
          unitCost: i.unitCost,
          lineTotal: i.lineTotal,
          avgCostBefore: i.avgCostBefore,
          avgCostAfter: i.avgCostAfter,
        })),
      },
    });
  }),
);

purchaseRouter.post(
  '/:id/cancel',
  requirePermission('purchases.cancel'),
  asyncHandler(async (req, res) => {
    const { reason } = z.object({ reason: z.string().trim().min(2, 'سبب الإلغاء مطلوب') }).parse(req.body);
    await cancelPurchase(req.user!, String(req.params.id), reason, req.ip ?? '');
    res.json({ success: true, data: { cancelled: true } });
  }),
);
