import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler } from '../../common/async-handler.js';
import { ApiError } from '../../common/errors.js';
import { requireAuth, requirePermission } from '../../common/middleware/auth.js';
import { writeAudit } from '../audit/audit.model.js';
import { Category, Product } from '../products/product.model.js';

export const categoryRouter = Router();
categoryRouter.use(requireAuth);

const categorySchema = z.object({
  name: z.string().trim().min(2, 'اسم التصنيف مطلوب'),
  parentId: z.string().nullable().optional().default(null),
  sortOrder: z.number().int().optional().default(0),
});

const serialize = (c: Record<string, unknown>) => ({
  id: String(c._id),
  name: c.name,
  parentId: c.parentId ? String(c.parentId) : null,
  sortOrder: c.sortOrder,
  isActive: c.isActive,
});

categoryRouter.get(
  '/',
  requirePermission('products.view'),
  asyncHandler(async (_req, res) => {
    const categories = await Category.find().sort({ sortOrder: 1, name: 1 }).lean();
    res.json({ success: true, data: categories.map((c) => serialize(c as unknown as Record<string, unknown>)) });
  }),
);

categoryRouter.post(
  '/',
  requirePermission('products.manage'),
  asyncHandler(async (req, res) => {
    const input = categorySchema.parse(req.body);
    const category = await Category.create(input);
    await writeAudit({ userId: req.user!.id, action: 'category.create', entityType: 'Category', entityId: String(category._id), ip: req.ip ?? '' });
    res.status(201).json({ success: true, data: serialize(category.toObject() as unknown as Record<string, unknown>) });
  }),
);

categoryRouter.put(
  '/:id',
  requirePermission('products.manage'),
  asyncHandler(async (req, res) => {
    const input = categorySchema.partial().extend({ isActive: z.boolean().optional() }).parse(req.body);
    const category = await Category.findByIdAndUpdate(req.params.id, input, { new: true, runValidators: true }).lean();
    if (!category) throw ApiError.notFound('التصنيف غير موجود');
    await writeAudit({ userId: req.user!.id, action: 'category.update', entityType: 'Category', entityId: String(req.params.id), ip: req.ip ?? '' });
    res.json({ success: true, data: serialize(category as unknown as Record<string, unknown>) });
  }),
);

categoryRouter.delete(
  '/:id',
  requirePermission('products.manage'),
  asyncHandler(async (req, res) => {
    const inUse = await Product.countDocuments({ categoryId: req.params.id });
    if (inUse > 0) throw ApiError.conflict(`التصنيف مستخدم في ${inUse} منتج، لا يمكن حذفه`);
    const category = await Category.findByIdAndDelete(req.params.id);
    if (!category) throw ApiError.notFound('التصنيف غير موجود');
    await writeAudit({ userId: req.user!.id, action: 'category.delete', entityType: 'Category', entityId: String(req.params.id), ip: req.ip ?? '' });
    res.json({ success: true, data: { deleted: true } });
  }),
);
