import { internalBarcode } from '@pos/shared';
import { Router } from 'express';
import mongoose, { isValidObjectId } from 'mongoose';
import { z } from 'zod';
import { asyncHandler } from '../../common/async-handler.js';
import { escapeRegExp, objectIdQuery, paginationQuery, parseQuery, searchQuery } from '../../common/query.js';
import { canAccessBranch, hasPermission } from '../../common/auth-context.js';
import { ApiError } from '../../common/errors.js';
import { requireAuth, requirePermission, scopedBranchIds } from '../../common/middleware/auth.js';
import { writeAudit } from '../audit/audit.model.js';
import { applyStockChange, getStockMap } from '../inventory/inventory.service.js';
import { Category, Product, ProductVariant, nextSequence } from './product.model.js';

export const productRouter = Router();
productRouter.use(requireAuth);

const objectId = z.string().refine(isValidObjectId, 'معرّف غير صالح');
const money = z.number().int().min(0);

const variantInput = z.object({
  color: z.string().trim().min(1, 'اللون مطلوب'),
  size: z.string().trim().min(1, 'المقاس مطلوب'),
  barcode: z.string().trim().min(4).max(64).optional(),
  purchasePrice: money.nullable().optional(),
  salePrice: money.nullable().optional(),
  initialStock: z
    .array(z.object({ branchId: objectId, quantity: z.number().int().min(0) }))
    .optional()
    .default([]),
});

const createProductSchema = z.object({
  name: z.string().trim().min(2, 'اسم المنتج مطلوب'),
  sku: z.string().trim().toUpperCase().regex(/^[A-Z0-9-]{2,30}$/, 'SKU أحرف إنجليزية وأرقام'),
  description: z.string().trim().max(2000).optional().default(''),
  categoryId: objectId,
  images: z.array(z.string().max(500)).max(10).optional().default([]),
  purchasePrice: money,
  salePrice: money,
  minStockLevel: z.number().int().min(0).optional().default(5),
  variants: z.array(variantInput).min(1, 'يجب إضافة Variant واحد على الأقل'),
});

async function generateBarcode(): Promise<string> {
  // Sequence + unique index guarantee no duplicates; loop guards against a
  // manually-entered barcode colliding with a future generated one.
  for (let attempt = 0; attempt < 20; attempt++) {
    const code = internalBarcode(await nextSequence('barcode'));
    const exists = await ProductVariant.exists({ barcode: code });
    if (!exists) return code;
  }
  throw ApiError.conflict('تعذّر توليد باركود فريد، حاول مجددًا');
}

async function assertBarcodeFree(barcode: string, exceptVariantId?: string): Promise<void> {
  const existing = await ProductVariant.findOne({ barcode }).lean();
  if (existing && String(existing._id) !== exceptVariantId) {
    throw new ApiError(409, 'DUPLICATE_BARCODE', `الباركود ${barcode} مستخدم مسبقًا لصنف آخر`);
  }
}

function serializeVariant(
  v: Record<string, unknown>,
  product: Record<string, unknown>,
  stock: { branchId: string; quantity: number; reservedQuantity: number }[],
  includeCost: boolean,
) {
  return {
    id: String(v._id),
    productId: String(v.productId),
    color: v.color,
    size: v.size,
    sku: v.sku,
    barcode: v.barcode,
    salePrice: (v.salePrice as number | null) ?? product.salePrice,
    ...(includeCost
      ? {
          purchasePrice: (v.purchasePrice as number | null) ?? product.purchasePrice,
          avgCost: v.avgCost,
        }
      : {}),
    isActive: v.isActive,
    stock,
    totalStock: stock.reduce((sum, s) => sum + s.quantity, 0),
  };
}

productRouter.get(
  '/',
  requirePermission('products.view'),
  asyncHandler(async (req, res) => {
    const q = parseQuery(req, { ...paginationQuery(), search: searchQuery, categoryId: objectIdQuery.optional(), status: z.enum(['active', 'inactive']).optional(), branchId: objectIdQuery.optional() });
    const { page, limit } = q;
    const search = q.search ?? '';
    const filter: Record<string, unknown> = {};
    if (q.categoryId) filter.categoryId = q.categoryId;
    if (q.status) filter.status = q.status;
    if (search) {
      const variantMatch = await ProductVariant.find({
        $or: [{ barcode: search }, { sku: new RegExp(escapeRegExp(search), 'i') }],
      })
        .select('productId')
        .lean();
      filter.$or = [
        { name: new RegExp(escapeRegExp(search), 'i') },
        { sku: new RegExp(escapeRegExp(search), 'i') },
        { _id: { $in: variantMatch.map((v) => v.productId) } },
      ];
    }
    const [products, total] = await Promise.all([
      Product.find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean(),
      Product.countDocuments(filter),
    ]);
    const branchIds = scopedBranchIds(req.user!, q.branchId ?? null);
    const variants = await ProductVariant.find({ productId: { $in: products.map((p) => p._id) } }).lean();
    const stockMap = await getStockMap(variants.map((v) => String(v._id)), branchIds);
    const includeCost = hasPermission(req.user!, 'reports.profit.view') || hasPermission(req.user!, 'products.manage');

    res.json({
      success: true,
      data: products.map((p) => {
        const own = variants.filter((v) => String(v.productId) === String(p._id));
        return {
          id: String(p._id),
          name: p.name,
          sku: p.sku,
          categoryId: String(p.categoryId),
          images: p.images,
          salePrice: p.salePrice,
          ...(includeCost ? { purchasePrice: p.purchasePrice } : {}),
          minStockLevel: p.minStockLevel,
          status: p.status,
          variantCount: own.length,
          totalStock: own.reduce(
            (sum, v) => sum + (stockMap.get(String(v._id)) ?? []).reduce((s, r) => s + r.quantity, 0),
            0,
          ),
        };
      }),
      meta: { page, limit, total, totalPages: Math.ceil(total / limit) },
    });
  }),
);

productRouter.get(
  '/barcode/:barcode',
  requirePermission('products.view'),
  asyncHandler(async (req, res) => {
    const variant = await ProductVariant.findOne({ barcode: String(req.params.barcode), isActive: true }).lean();
    if (!variant) throw ApiError.notFound('لا يوجد صنف بهذا الباركود');
    const product = await Product.findById(variant.productId).lean();
    if (!product || product.status !== 'active') throw ApiError.notFound('المنتج غير مفعّل');
    const branchIds = scopedBranchIds(req.user!, parseQuery(req, { branchId: objectIdQuery.optional() }).branchId ?? null);
    const stockMap = await getStockMap([String(variant._id)], branchIds);
    const includeCost = hasPermission(req.user!, 'products.manage');
    res.json({
      success: true,
      data: {
        product: { id: String(product._id), name: product.name, sku: product.sku, images: product.images },
        variant: serializeVariant(
          variant as unknown as Record<string, unknown>,
          product as unknown as Record<string, unknown>,
          stockMap.get(String(variant._id)) ?? [],
          includeCost,
        ),
      },
    });
  }),
);

productRouter.get(
  '/:id',
  requirePermission('products.view'),
  asyncHandler(async (req, res) => {
    const product = await Product.findById(req.params.id).lean();
    if (!product) throw ApiError.notFound('المنتج غير موجود');
    const variants = await ProductVariant.find({ productId: product._id }).sort({ color: 1, size: 1 }).lean();
    const branchIds = scopedBranchIds(req.user!, parseQuery(req, { branchId: objectIdQuery.optional() }).branchId ?? null);
    const stockMap = await getStockMap(variants.map((v) => String(v._id)), branchIds);
    const includeCost = hasPermission(req.user!, 'reports.profit.view') || hasPermission(req.user!, 'products.manage');
    res.json({
      success: true,
      data: {
        id: String(product._id),
        name: product.name,
        sku: product.sku,
        description: product.description,
        categoryId: String(product.categoryId),
        images: product.images,
        salePrice: product.salePrice,
        ...(includeCost ? { purchasePrice: product.purchasePrice } : {}),
        minStockLevel: product.minStockLevel,
        status: product.status,
        variants: variants.map((v) =>
          serializeVariant(
            v as unknown as Record<string, unknown>,
            product as unknown as Record<string, unknown>,
            stockMap.get(String(v._id)) ?? [],
            includeCost,
          ),
        ),
      },
    });
  }),
);

/** Label payload: everything the print view needs, generated server-side. */
productRouter.get(
  '/:id/labels',
  requirePermission('products.view'),
  asyncHandler(async (req, res) => {
    const product = await Product.findById(req.params.id).lean();
    if (!product) throw ApiError.notFound('المنتج غير موجود');
    const { variantIds: variantIdsRaw } = parseQuery(req, { variantIds: z.string().max(2000).optional() });
    const variantIds = (variantIdsRaw ?? '').split(',').filter(Boolean);
    const filter: Record<string, unknown> = { productId: product._id, isActive: true };
    if (variantIds.length > 0) filter._id = { $in: variantIds };
    const variants = await ProductVariant.find(filter).sort({ color: 1, size: 1 }).lean();
    res.json({
      success: true,
      data: variants.map((v) => ({
        variantId: String(v._id),
        productName: product.name,
        color: v.color,
        size: v.size,
        barcode: v.barcode,
        salePrice: v.salePrice ?? product.salePrice,
      })),
    });
  }),
);

productRouter.post(
  '/',
  requirePermission('products.manage'),
  asyncHandler(async (req, res) => {
    const input = createProductSchema.parse(req.body);
    const category = await Category.findById(input.categoryId).lean();
    if (!category) throw ApiError.badRequest('التصنيف المحدد غير موجود');

    // Validate variant uniqueness + barcodes + branch scope BEFORE writing.
    const combos = new Set<string>();
    for (const v of input.variants) {
      const combo = `${v.color}|${v.size}`;
      if (combos.has(combo)) throw ApiError.conflict(`Variant مكرر: ${v.color} / ${v.size}`);
      combos.add(combo);
      if (v.barcode) await assertBarcodeFree(v.barcode);
      for (const s of v.initialStock) {
        if (!canAccessBranch(req.user!, s.branchId)) {
          throw ApiError.forbidden('لا تستطيع إدخال مخزون لفرع خارج صلاحياتك');
        }
      }
    }
    const providedBarcodes = input.variants.map((v) => v.barcode).filter(Boolean);
    if (new Set(providedBarcodes).size !== providedBarcodes.length) {
      throw new ApiError(409, 'DUPLICATE_BARCODE', 'باركود مكرر داخل نفس الطلب');
    }

    const session = await mongoose.startSession();
    let productId = '';
    try {
      await session.withTransaction(async () => {
        const [product] = await Product.create(
          [
            {
              name: input.name,
              sku: input.sku,
              description: input.description,
              categoryId: input.categoryId,
              images: input.images,
              purchasePrice: input.purchasePrice,
              salePrice: input.salePrice,
              minStockLevel: input.minStockLevel,
            },
          ],
          { session },
        );
        productId = String(product._id);
        for (const v of input.variants) {
          const barcode = v.barcode ?? (await generateBarcode());
          const [variant] = await ProductVariant.create(
            [
              {
                productId: product._id,
                color: v.color,
                size: v.size,
                sku: `${input.sku}-${v.color}-${v.size}`.toUpperCase().replace(/\s+/g, '-'),
                barcode,
                purchasePrice: v.purchasePrice ?? null,
                salePrice: v.salePrice ?? null,
                avgCost: v.purchasePrice ?? input.purchasePrice,
              },
            ],
            { session },
          );
          for (const s of v.initialStock) {
            if (s.quantity > 0) {
              await applyStockChange(
                {
                  branchId: s.branchId,
                  variantId: String(variant._id),
                  delta: s.quantity,
                  type: 'opening',
                  userId: req.user!.id,
                  note: 'مخزون افتتاحي عند إنشاء المنتج',
                  sourceType: 'Product',
                  sourceId: productId,
                  ip: req.ip ?? '',
                },
                session,
              );
            }
          }
        }
        await writeAudit(
          {
            userId: req.user!.id,
            action: 'product.create',
            entityType: 'Product',
            entityId: productId,
            details: { sku: input.sku, variants: input.variants.length },
            ip: req.ip ?? '',
          },
          session,
        );
      });
    } finally {
      await session.endSession();
    }
    res.status(201).json({ success: true, data: { id: productId } });
  }),
);

productRouter.put(
  '/:id',
  requirePermission('products.manage'),
  asyncHandler(async (req, res) => {
    const input = createProductSchema
      .omit({ variants: true, sku: true })
      .partial()
      .extend({ status: z.enum(['active', 'inactive']).optional() })
      .parse(req.body);
    const product = await Product.findByIdAndUpdate(req.params.id, input, { new: true, runValidators: true }).lean();
    if (!product) throw ApiError.notFound('المنتج غير موجود');
    await writeAudit({ userId: req.user!.id, action: 'product.update', entityType: 'Product', entityId: String(req.params.id), details: { fields: Object.keys(input) }, ip: req.ip ?? '' });
    res.json({ success: true, data: { id: String(product._id) } });
  }),
);

productRouter.post(
  '/:id/variants',
  requirePermission('products.manage'),
  asyncHandler(async (req, res) => {
    const product = await Product.findById(req.params.id).lean();
    if (!product) throw ApiError.notFound('المنتج غير موجود');
    const input = variantInput.parse(req.body);
    if (input.barcode) await assertBarcodeFree(input.barcode);
    for (const s of input.initialStock) {
      if (!canAccessBranch(req.user!, s.branchId)) throw ApiError.forbidden('فرع خارج صلاحياتك');
    }
    const variant = await ProductVariant.create({
      productId: product._id,
      color: input.color,
      size: input.size,
      sku: `${product.sku}-${input.color}-${input.size}`.toUpperCase().replace(/\s+/g, '-'),
      barcode: input.barcode ?? (await generateBarcode()),
      purchasePrice: input.purchasePrice ?? null,
      salePrice: input.salePrice ?? null,
      avgCost: input.purchasePrice ?? product.purchasePrice,
    });
    for (const s of input.initialStock) {
      if (s.quantity > 0) {
        await applyStockChange({
          branchId: s.branchId,
          variantId: String(variant._id),
          delta: s.quantity,
          type: 'opening',
          userId: req.user!.id,
          sourceType: 'Product',
          sourceId: String(product._id),
          ip: req.ip ?? '',
        });
      }
    }
    await writeAudit({ userId: req.user!.id, action: 'product.variant_create', entityType: 'ProductVariant', entityId: String(variant._id), ip: req.ip ?? '' });
    res.status(201).json({ success: true, data: { id: String(variant._id), barcode: variant.barcode } });
  }),
);

productRouter.put(
  '/variants/:variantId',
  requirePermission('products.manage'),
  asyncHandler(async (req, res) => {
    const input = z
      .object({
        barcode: z.string().trim().min(4).max(64).optional(),
        purchasePrice: money.nullable().optional(),
        salePrice: money.nullable().optional(),
        isActive: z.boolean().optional(),
      })
      .parse(req.body);
    if (input.barcode) await assertBarcodeFree(input.barcode, String(req.params.variantId));
    const variant = await ProductVariant.findByIdAndUpdate(req.params.variantId, input, {
      new: true,
      runValidators: true,
    }).lean();
    if (!variant) throw ApiError.notFound('الصنف غير موجود');
    await writeAudit({ userId: req.user!.id, action: 'product.variant_update', entityType: 'ProductVariant', entityId: String(req.params.variantId), details: input, ip: req.ip ?? '' });
    res.json({ success: true, data: { id: String(variant._id), barcode: variant.barcode } });
  }),
);
