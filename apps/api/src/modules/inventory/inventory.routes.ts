import { Router } from 'express';
import mongoose, { isValidObjectId } from 'mongoose';
import { z } from 'zod';
import { asyncHandler } from '../../common/async-handler.js';
import { objectIdQuery, paginationQuery, parseQuery } from '../../common/query.js';
import { canAccessBranch } from '../../common/auth-context.js';
import { ApiError } from '../../common/errors.js';
import { requireAuth, requirePermission, scopedBranchIds } from '../../common/middleware/auth.js';
import { writeAudit } from '../audit/audit.model.js';
import { Branch } from '../branches/branch.model.js';
import { Product, ProductVariant } from '../products/product.model.js';
import { Inventory, StockMovement, Stocktake } from './inventory.model.js';
import { applyStockChange } from './inventory.service.js';

export const inventoryRouter = Router();
inventoryRouter.use(requireAuth);

const objectId = z.string().refine(isValidObjectId, 'معرّف غير صالح');

async function enrichRows(rows: { variantId: unknown; branchId: unknown; quantity: number; reservedQuantity: number }[]) {
  const variants = await ProductVariant.find({ _id: { $in: rows.map((r) => r.variantId) } }).lean();
  const products = await Product.find({ _id: { $in: variants.map((v) => v.productId) } }).lean();
  const branches = await Branch.find({ _id: { $in: rows.map((r) => r.branchId) } }).lean();
  const vMap = new Map(variants.map((v) => [String(v._id), v]));
  const pMap = new Map(products.map((p) => [String(p._id), p]));
  const bMap = new Map(branches.map((b) => [String(b._id), b]));
  return rows.map((r) => {
    const v = vMap.get(String(r.variantId));
    const p = v ? pMap.get(String(v.productId)) : undefined;
    return {
      variantId: String(r.variantId),
      branchId: String(r.branchId),
      branchName: bMap.get(String(r.branchId))?.name ?? '',
      productId: p ? String(p._id) : null,
      productName: p?.name ?? '',
      color: v?.color ?? '',
      size: v?.size ?? '',
      barcode: v?.barcode ?? '',
      quantity: r.quantity,
      reservedQuantity: r.reservedQuantity,
      availableQuantity: r.quantity - r.reservedQuantity,
      minStockLevel: p?.minStockLevel ?? 0,
      isLow: r.quantity > 0 && r.quantity <= (p?.minStockLevel ?? 0),
      isOut: r.quantity === 0,
    };
  });
}

inventoryRouter.get(
  '/',
  requirePermission('inventory.view'),
  asyncHandler(async (req, res) => {
    const q = parseQuery(req, { ...paginationQuery(200, 50), branchId: objectIdQuery.optional(), onlyLow: z.enum(['true', 'false']).optional(), onlyOut: z.enum(['true', 'false']).optional() });
    const branchIds = scopedBranchIds(req.user!, q.branchId ?? null);
    const { page, limit } = q;
    const filter: Record<string, unknown> = {};
    if (branchIds) filter.branchId = { $in: branchIds };
    if (q.onlyLow === 'true') filter.quantity = { $lte: 5 };
    if (q.onlyOut === 'true') filter.quantity = 0;
    const [rows, total] = await Promise.all([
      Inventory.find(filter).sort({ quantity: 1 }).skip((page - 1) * limit).limit(limit).lean(),
      Inventory.countDocuments(filter),
    ]);
    res.json({
      success: true,
      data: await enrichRows(rows),
      meta: { page, limit, total, totalPages: Math.ceil(total / limit) },
    });
  }),
);

/** Low-stock + out-of-stock alerts within the user's branch scope. */
inventoryRouter.get(
  '/alerts',
  requirePermission('inventory.view'),
  asyncHandler(async (req, res) => {
    const branchIds = scopedBranchIds(req.user!, parseQuery(req, { branchId: objectIdQuery.optional(), limit: z.coerce.number().int().min(1).max(200).optional() }).branchId ?? null);
    const filter: Record<string, unknown> = {};
    if (branchIds) filter.branchId = { $in: branchIds };
    const rows = await Inventory.find(filter).lean();
    const enriched = await enrichRows(rows);
    const alerts = enriched
      .filter((r) => r.isOut || r.quantity <= r.minStockLevel)
      .sort((a, b) => a.quantity - b.quantity);
    res.json({
      success: true,
      data: {
        outOfStock: alerts.filter((a) => a.isOut),
        lowStock: alerts.filter((a) => !a.isOut),
        total: alerts.length,
      },
    });
  }),
);

const adjustSchema = z
  .object({
    branchId: objectId,
    variantId: objectId,
    delta: z.number().int().optional(),
    newQuantity: z.number().int().min(0).optional(),
    reason: z.string().trim().min(2, 'سبب التسوية مطلوب'),
  })
  .refine((v) => (v.delta === undefined) !== (v.newQuantity === undefined), {
    message: 'حدّد إما مقدار التغيير أو الكمية الجديدة',
  });

inventoryRouter.post(
  '/adjust',
  requirePermission('inventory.adjust'),
  asyncHandler(async (req, res) => {
    const input = adjustSchema.parse(req.body);
    if (!canAccessBranch(req.user!, input.branchId)) {
      throw ApiError.forbidden('لا تستطيع تعديل مخزون فرع خارج صلاحياتك');
    }
    let delta = input.delta;
    if (delta === undefined) {
      const current = await Inventory.findOne({ variantId: input.variantId, branchId: input.branchId }).lean();
      delta = (input.newQuantity ?? 0) - (current?.quantity ?? 0);
      if (delta === 0) throw ApiError.badRequest('الكمية الجديدة تساوي الحالية، لا تغيير');
    }
    const result = await applyStockChange({
      branchId: input.branchId,
      variantId: input.variantId,
      delta,
      type: 'adjustment',
      userId: req.user!.id,
      note: input.reason,
      sourceType: 'ManualAdjustment',
      ip: req.ip ?? '',
    });
    res.json({ success: true, data: result });
  }),
);

inventoryRouter.get(
  '/movements',
  requirePermission('inventory.view'),
  asyncHandler(async (req, res) => {
    const q = parseQuery(req, { ...paginationQuery(200, 50), branchId: objectIdQuery.optional(), variantId: objectIdQuery.optional(), type: z.string().trim().min(1).max(50).optional() });
    const branchIds = scopedBranchIds(req.user!, q.branchId ?? null);
    const { page, limit } = q;
    const filter: Record<string, unknown> = {};
    if (branchIds) filter.branchId = { $in: branchIds };
    if (q.variantId) filter.variantId = q.variantId;
    if (q.type) filter.type = q.type;
    const [movements, total] = await Promise.all([
      StockMovement.find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean(),
      StockMovement.countDocuments(filter),
    ]);
    const enriched = await enrichRows(
      movements.map((m) => ({ variantId: m.variantId, branchId: m.branchId, quantity: m.quantityAfter, reservedQuantity: 0 })),
    );
    res.json({
      success: true,
      data: movements.map((m, i) => ({
        id: String(m._id),
        type: m.type,
        quantityDelta: m.quantityDelta,
        quantityAfter: m.quantityAfter,
        note: m.note,
        sourceType: m.sourceType,
        sourceNumber: m.sourceNumber,
        createdAt: m.createdAt,
        productName: enriched[i].productName,
        color: enriched[i].color,
        size: enriched[i].size,
        barcode: enriched[i].barcode,
        branchName: enriched[i].branchName,
      })),
      meta: { page, limit, total, totalPages: Math.ceil(total / limit) },
    });
  }),
);

// ---- Stocktake (جرد) ----

inventoryRouter.post(
  '/stocktakes',
  requirePermission('inventory.adjust'),
  asyncHandler(async (req, res) => {
    const { branchId, note } = z
      .object({ branchId: objectId, note: z.string().trim().max(300).optional().default('') })
      .parse(req.body);
    if (!canAccessBranch(req.user!, branchId)) throw ApiError.forbidden('فرع خارج صلاحياتك');
    const open = await Stocktake.findOne({ branchId, status: 'open' }).lean();
    if (open) throw ApiError.conflict('يوجد جرد مفتوح لهذا الفرع، أكمله أو ألغه أولًا');
    const rows = await Inventory.find({ branchId }).lean();
    const stocktake = await Stocktake.create({
      branchId,
      note,
      createdBy: req.user!.id,
      items: rows.map((r) => ({ variantId: r.variantId, expectedQuantity: r.quantity, countedQuantity: null })),
    });
    await writeAudit({ userId: req.user!.id, action: 'stocktake.create', entityType: 'Stocktake', entityId: String(stocktake._id), branchId, ip: req.ip ?? '' });
    res.status(201).json({ success: true, data: { id: String(stocktake._id), items: stocktake.items.length } });
  }),
);

inventoryRouter.get(
  '/stocktakes/:id',
  requirePermission('inventory.view'),
  asyncHandler(async (req, res) => {
    const stocktake = await Stocktake.findById(req.params.id).lean();
    if (!stocktake) throw ApiError.notFound('الجرد غير موجود');
    if (!canAccessBranch(req.user!, String(stocktake.branchId))) throw ApiError.forbidden('فرع خارج صلاحياتك');
    const enriched = await enrichRows(
      stocktake.items.map((i) => ({ variantId: i.variantId, branchId: stocktake.branchId, quantity: i.expectedQuantity, reservedQuantity: 0 })),
    );
    res.json({
      success: true,
      data: {
        id: String(stocktake._id),
        branchId: String(stocktake.branchId),
        status: stocktake.status,
        items: stocktake.items.map((i, idx) => ({
          variantId: String(i.variantId),
          expectedQuantity: i.expectedQuantity,
          countedQuantity: i.countedQuantity,
          productName: enriched[idx].productName,
          color: enriched[idx].color,
          size: enriched[idx].size,
          barcode: enriched[idx].barcode,
        })),
      },
    });
  }),
);

inventoryRouter.put(
  '/stocktakes/:id/counts',
  requirePermission('inventory.adjust'),
  asyncHandler(async (req, res) => {
    const { counts } = z
      .object({ counts: z.array(z.object({ variantId: objectId, countedQuantity: z.number().int().min(0) })) })
      .parse(req.body);
    const stocktake = await Stocktake.findById(req.params.id);
    if (!stocktake) throw ApiError.notFound('الجرد غير موجود');
    if (!canAccessBranch(req.user!, String(stocktake.branchId))) throw ApiError.forbidden('فرع خارج صلاحياتك');
    if (stocktake.status !== 'open') throw ApiError.conflict('الجرد غير مفتوح');
    const countMap = new Map(counts.map((c) => [c.variantId, c.countedQuantity]));
    for (const item of stocktake.items) {
      const counted = countMap.get(String(item.variantId));
      if (counted !== undefined) item.countedQuantity = counted;
    }
    await stocktake.save();
    res.json({ success: true, data: { updated: counts.length } });
  }),
);

inventoryRouter.post(
  '/stocktakes/:id/complete',
  requirePermission('inventory.adjust'),
  asyncHandler(async (req, res) => {
    const stocktake = await Stocktake.findById(req.params.id);
    if (!stocktake) throw ApiError.notFound('الجرد غير موجود');
    if (!canAccessBranch(req.user!, String(stocktake.branchId))) throw ApiError.forbidden('فرع خارج صلاحياتك');
    if (stocktake.status !== 'open') throw ApiError.conflict('الجرد غير مفتوح');
    const uncounted = stocktake.items.filter((i) => i.countedQuantity === null || i.countedQuantity === undefined);
    if (uncounted.length > 0) throw ApiError.badRequest(`يوجد ${uncounted.length} صنف لم يُعدّ بعد`);

    const session = await mongoose.startSession();
    let adjustments = 0;
    try {
      await session.withTransaction(async () => {
        for (const item of stocktake.items) {
          const current = await Inventory.findOne({ variantId: item.variantId, branchId: stocktake.branchId })
            .session(session)
            .lean();
          const delta = (item.countedQuantity ?? 0) - (current?.quantity ?? 0);
          if (delta !== 0) {
            adjustments++;
            await applyStockChange(
              {
                branchId: String(stocktake.branchId),
                variantId: String(item.variantId),
                delta,
                type: 'stocktake',
                userId: req.user!.id,
                note: 'تسوية جرد',
                sourceType: 'Stocktake',
                sourceId: String(stocktake._id),
                ip: req.ip ?? '',
              },
              session,
            );
          }
        }
        stocktake.status = 'completed';
        stocktake.completedBy = new mongoose.Types.ObjectId(req.user!.id);
        stocktake.completedAt = new Date();
        await stocktake.save({ session });
        await writeAudit(
          {
            userId: req.user!.id,
            action: 'stocktake.complete',
            entityType: 'Stocktake',
            entityId: String(stocktake._id),
            branchId: String(stocktake.branchId),
            details: { adjustments },
            ip: req.ip ?? '',
          },
          session,
        );
      });
    } finally {
      await session.endSession();
    }
    res.json({ success: true, data: { completed: true, adjustments } });
  }),
);

inventoryRouter.post(
  '/stocktakes/:id/cancel',
  requirePermission('inventory.adjust'),
  asyncHandler(async (req, res) => {
    const stocktake = await Stocktake.findById(req.params.id);
    if (!stocktake) throw ApiError.notFound('الجرد غير موجود');
    if (!canAccessBranch(req.user!, String(stocktake.branchId))) throw ApiError.forbidden('فرع خارج صلاحياتك');
    if (stocktake.status !== 'open') throw ApiError.conflict('الجرد غير مفتوح');
    stocktake.status = 'cancelled';
    await stocktake.save();
    await writeAudit({ userId: req.user!.id, action: 'stocktake.cancel', entityType: 'Stocktake', entityId: String(stocktake._id), branchId: String(stocktake.branchId), ip: req.ip ?? '' });
    res.json({ success: true, data: { cancelled: true } });
  }),
);
