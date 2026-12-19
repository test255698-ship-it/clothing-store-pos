import { objectIdQuery, parseQuery, searchQuery } from '../../common/query.js';
import { Router } from 'express';
import { isValidObjectId } from 'mongoose';
import { z } from 'zod';
import { asyncHandler } from '../../common/async-handler.js';
import { ApiError } from '../../common/errors.js';
import { requireAuth, requirePermission, scopedBranchIds } from '../../common/middleware/auth.js';
import { writeAudit } from '../audit/audit.model.js';
import { Branch } from '../branches/branch.model.js';
import { Product, ProductVariant } from '../products/product.model.js';
import { evaluatePromotion } from '../promotions/promotion.service.js';
import { Promotion } from '../promotions/promotion.model.js';
import { Customer } from '../sales/sale.model.js';
import {
  cancelShippingOrder,
  createShippingOrder,
  deliverShippingOrder,
  dispatchShippingOrder,
} from '../shipping/shipping.service.js';
import { ShippingItem, ShippingOrder } from '../shipping/shipping.model.js';
import { Exchange, Return } from './return.model.js';
import { createExchange, createReturn } from './return.service.js';

const objectId = z.string().refine(isValidObjectId, 'معرّف غير صالح');

/* ---------------- Returns & exchanges ---------------- */
export const returnRouter = Router();
returnRouter.use(requireAuth);

returnRouter.post(
  '/',
  requirePermission('returns.create'),
  asyncHandler(async (req, res) => {
    const input = z
      .object({
        saleId: objectId,
        items: z
          .array(
            z.object({
              saleItemId: objectId,
              quantity: z.number().int().positive(),
              condition: z.enum(['resellable', 'damaged']),
            }),
          )
          .min(1),
        refundMethod: z.enum(['cash', 'bank', 'card']),
        reason: z.string().trim().min(2, 'سبب الإرجاع مطلوب'),
        idempotencyKey: z.string().trim().min(8).max(100),
      })
      .parse(req.body);
    const result = await createReturn(req.user!, input, req.ip ?? '');
    res.status(result.duplicate ? 200 : 201).json({ success: true, data: result });
  }),
);

returnRouter.get(
  '/',
  requirePermission('returns.view'),
  asyncHandler(async (req, res) => {
    const branchIds = scopedBranchIds(req.user!, parseQuery(req, { branchId: objectIdQuery.optional(), limit: z.coerce.number().int().min(1).max(200).optional(), search: searchQuery, status: z.enum(['pending', 'dispatched', 'delivered', 'cancelled']).optional() }).branchId ?? null);
    const filter: Record<string, unknown> = {};
    if (branchIds) filter.branchId = { $in: branchIds };
    const returns = await Return.find(filter).sort({ date: -1 }).limit(100).lean();
    res.json({
      success: true,
      data: returns.map((r) => ({
        id: String(r._id),
        number: r.number,
        saleId: String(r.saleId),
        saleNumber: r.saleNumber,
        totalRefund: r.totalRefund,
        receivableCredit: r.receivableCredit,
        cashRefund: r.cashRefund,
        refundMethod: r.refundMethod,
        reason: r.reason,
        date: r.date,
      })),
    });
  }),
);

returnRouter.post(
  '/exchange',
  requirePermission('returns.create'),
  asyncHandler(async (req, res) => {
    const input = z
      .object({
        saleId: objectId,
        returnItems: z
          .array(
            z.object({
              saleItemId: objectId,
              quantity: z.number().int().positive(),
              condition: z.enum(['resellable', 'damaged']),
            }),
          )
          .min(1),
        newItems: z
          .array(z.object({ variantId: objectId, quantity: z.number().int().positive() }))
          .min(1),
        payments: z
          .array(z.object({ method: z.enum(['cash', 'bank', 'card']), amount: z.number().int().min(0) }))
          .default([]),
        reason: z.string().trim().min(2, 'سبب الاستبدال مطلوب'),
        idempotencyKey: z.string().trim().min(8).max(100),
      })
      .parse(req.body);
    const result = await createExchange(req.user!, input, req.ip ?? '');
    res.status(result.duplicate ? 200 : 201).json({ success: true, data: result });
  }),
);

returnRouter.get(
  '/exchanges',
  requirePermission('returns.view'),
  asyncHandler(async (req, res) => {
    const branchIds = scopedBranchIds(req.user!, parseQuery(req, { branchId: objectIdQuery.optional(), limit: z.coerce.number().int().min(1).max(200).optional(), search: searchQuery, status: z.enum(['pending', 'dispatched', 'delivered', 'cancelled']).optional() }).branchId ?? null);
    const filter: Record<string, unknown> = {};
    if (branchIds) filter.branchId = { $in: branchIds };
    const exchanges = await Exchange.find(filter).sort({ date: -1 }).limit(100).lean();
    res.json({
      success: true,
      data: exchanges.map((e) => ({
        id: String(e._id),
        number: e.number,
        returnValue: e.returnValue,
        newSaleTotal: e.newSaleTotal,
        netPaidByCustomer: e.netPaidByCustomer,
        date: e.date,
      })),
    });
  }),
);

/* ---------------- Promotions ---------------- */
export const promotionRouter = Router();
promotionRouter.use(requireAuth);

const promotionSchema = z.object({
  name: z.string().trim().min(2),
  type: z.enum(['percent', 'fixed']),
  value: z.number().min(0),
  scope: z.enum(['all', 'product', 'category']).default('all'),
  targetId: objectId.nullable().optional(),
  minQuantity: z.number().int().min(0).default(0),
  minSubtotal: z.number().int().min(0).default(0),
  startDate: z.coerce.date(),
  endDate: z.coerce.date(),
  priority: z.number().int().default(0),
  stackableWithManual: z.boolean().default(false),
  isActive: z.boolean().default(true),
});

const serializePromotion = (p: Record<string, unknown>) => ({
  id: String(p._id),
  name: p.name,
  type: p.type,
  value: p.value,
  scope: p.scope,
  targetId: p.targetId ? String(p.targetId) : null,
  minQuantity: p.minQuantity,
  minSubtotal: p.minSubtotal,
  startDate: p.startDate,
  endDate: p.endDate,
  priority: p.priority,
  stackableWithManual: p.stackableWithManual,
  isActive: p.isActive,
});

promotionRouter.get(
  '/',
  requirePermission('promotions.view'),
  asyncHandler(async (_req, res) => {
    const promotions = await Promotion.find().sort({ priority: -1, createdAt: -1 }).lean();
    res.json({ success: true, data: promotions.map((p) => serializePromotion(p as unknown as Record<string, unknown>)) });
  }),
);

promotionRouter.post(
  '/',
  requirePermission('promotions.manage'),
  asyncHandler(async (req, res) => {
    const input = promotionSchema.parse(req.body);
    if (input.type === 'percent' && input.value > 100) throw ApiError.badRequest('نسبة العرض لا تتجاوز 100%');
    if (input.endDate < input.startDate) throw ApiError.badRequest('تاريخ النهاية قبل البداية');
    if (input.scope !== 'all' && !input.targetId) throw ApiError.badRequest('حدد المنتج أو التصنيف المستهدف');
    const promotion = await Promotion.create(input);
    await writeAudit({ userId: req.user!.id, action: 'promotion.create', entityType: 'Promotion', entityId: String(promotion._id), ip: req.ip ?? '' });
    res.status(201).json({ success: true, data: serializePromotion(promotion.toObject() as unknown as Record<string, unknown>) });
  }),
);

promotionRouter.put(
  '/:id',
  requirePermission('promotions.manage'),
  asyncHandler(async (req, res) => {
    const input = promotionSchema.partial().parse(req.body);
    const promotion = await Promotion.findByIdAndUpdate(req.params.id, input, { new: true, runValidators: true }).lean();
    if (!promotion) throw ApiError.notFound('العرض غير موجود');
    await writeAudit({ userId: req.user!.id, action: 'promotion.update', entityType: 'Promotion', entityId: String(req.params.id), ip: req.ip ?? '' });
    res.json({ success: true, data: serializePromotion(promotion as unknown as Record<string, unknown>) });
  }),
);

/** Preview the promotion a cart would get (server-evaluated, advisory). */
promotionRouter.post(
  '/preview',
  requirePermission('sales.create'),
  asyncHandler(async (req, res) => {
    const input = z
      .object({ items: z.array(z.object({ variantId: objectId, quantity: z.number().int().positive() })).min(1) })
      .parse(req.body);
    const lines = [];
    let subtotal = 0;
    for (const item of input.items) {
      const variant = await ProductVariant.findById(item.variantId).lean();
      if (!variant) continue;
      const product = await Product.findById(variant.productId).lean();
      if (!product) continue;
      const unitPrice = variant.salePrice ?? product.salePrice;
      const lineTotal = unitPrice * item.quantity;
      subtotal += lineTotal;
      lines.push({
        productId: String(product._id),
        categoryId: String(product.categoryId),
        quantity: item.quantity,
        lineTotal,
      });
    }
    const promotion = await evaluatePromotion(lines, subtotal);
    res.json({ success: true, data: { subtotal, promotion } });
  }),
);

/* ---------------- Shipping ---------------- */
export const shippingRouter = Router();
shippingRouter.use(requireAuth);

shippingRouter.post(
  '/',
  requirePermission('shipping.create'),
  asyncHandler(async (req, res) => {
    const input = z
      .object({
        branchId: objectId,
        customerId: objectId,
        address: z.string().trim().min(3, 'عنوان التسليم مطلوب'),
        phone: z.string().trim().max(30).optional(),
        note: z.string().trim().max(500).optional(),
        deliveryFee: z.number().int().min(0).default(0),
        items: z.array(z.object({ variantId: objectId, quantity: z.number().int().positive() })).min(1),
        idempotencyKey: z.string().trim().min(8).max(100),
      })
      .parse(req.body);
    const result = await createShippingOrder(req.user!, input, req.ip ?? '');
    res.status(result.duplicate ? 200 : 201).json({ success: true, data: result });
  }),
);

shippingRouter.get(
  '/',
  requirePermission('shipping.view'),
  asyncHandler(async (req, res) => {
    const branchIds = scopedBranchIds(req.user!, parseQuery(req, { branchId: objectIdQuery.optional(), limit: z.coerce.number().int().min(1).max(200).optional(), search: searchQuery, status: z.enum(['pending', 'dispatched', 'delivered', 'cancelled']).optional() }).branchId ?? null);
    const filter: Record<string, unknown> = {};
    if (branchIds) filter.branchId = { $in: branchIds };
    const { status } = parseQuery(req, { branchId: objectIdQuery.optional(), status: z.enum(['pending', 'dispatched', 'delivered', 'cancelled']).optional() });
    if (status) filter.status = status;
    const orders = await ShippingOrder.find(filter).sort({ date: -1 }).limit(100).lean();
    const [customers, branches] = await Promise.all([
      Customer.find({ _id: { $in: orders.map((o) => o.customerId) } }).lean(),
      Branch.find({ _id: { $in: orders.map((o) => o.branchId) } }).lean(),
    ]);
    const cMap = new Map(customers.map((c) => [String(c._id), c.name]));
    const bMap = new Map(branches.map((b) => [String(b._id), b.name]));
    res.json({
      success: true,
      data: orders.map((o) => ({
        id: String(o._id),
        number: o.number,
        branchName: bMap.get(String(o.branchId)) ?? '',
        customerName: cMap.get(String(o.customerId)) ?? '',
        address: o.address,
        phone: o.phone,
        subtotal: o.subtotal,
        deliveryFee: o.deliveryFee,
        total: o.total,
        collectedAmount: o.collectedAmount,
        status: o.status,
        date: o.date,
      })),
    });
  }),
);

shippingRouter.get(
  '/:id',
  requirePermission('shipping.view'),
  asyncHandler(async (req, res) => {
    const order = await ShippingOrder.findById(req.params.id).lean();
    if (!order) throw ApiError.notFound('طلب الشحن غير موجود');
    scopedBranchIds(req.user!, String(order.branchId));
    const items = await ShippingItem.find({ shippingOrderId: order._id }).lean();
    res.json({
      success: true,
      data: {
        id: String(order._id),
        number: order.number,
        status: order.status,
        total: order.total,
        collectedAmount: order.collectedAmount,
        items: items.map((i) => ({
          productName: i.productName,
          color: i.color,
          size: i.size,
          quantity: i.quantity,
          unitPrice: i.unitPrice,
          lineTotal: i.lineTotal,
        })),
      },
    });
  }),
);

shippingRouter.post(
  '/:id/dispatch',
  requirePermission('shipping.manage'),
  asyncHandler(async (req, res) => {
    await dispatchShippingOrder(req.user!, String(req.params.id), req.ip ?? '');
    res.json({ success: true, data: { dispatched: true } });
  }),
);

shippingRouter.post(
  '/:id/deliver',
  requirePermission('shipping.manage'),
  asyncHandler(async (req, res) => {
    const input = z
      .object({
        collectedAmount: z.number().int().min(0),
        method: z.enum(['cash', 'bank', 'card']).default('cash'),
      })
      .parse(req.body);
    await deliverShippingOrder(req.user!, String(req.params.id), input, req.ip ?? '');
    res.json({ success: true, data: { delivered: true } });
  }),
);

shippingRouter.post(
  '/:id/cancel',
  requirePermission('shipping.manage'),
  asyncHandler(async (req, res) => {
    await cancelShippingOrder(req.user!, String(req.params.id), req.ip ?? '');
    res.json({ success: true, data: { cancelled: true } });
  }),
);
