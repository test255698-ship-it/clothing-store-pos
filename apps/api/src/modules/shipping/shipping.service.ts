import mongoose from 'mongoose';
import type { AuthUser } from '../../common/auth-context.js';
import { canAccessBranch } from '../../common/auth-context.js';
import { ApiError } from '../../common/errors.js';
import { ACC } from '../accounting/accounting.model.js';
import { paymentAccountCode, postJournal } from '../accounting/journal.service.js';
import { writeAudit } from '../audit/audit.model.js';
import { Branch } from '../branches/branch.model.js';
import { Inventory } from '../inventory/inventory.model.js';
import { applyStockChange } from '../inventory/inventory.service.js';
import { Product, ProductVariant, nextSequence } from '../products/product.model.js';
import { Payment } from '../purchases/purchase.model.js';
import { Customer } from '../sales/sale.model.js';
import { ShippingItem, ShippingOrder } from './shipping.model.js';

/**
 * Shipping lifecycle (approved decision):
 * create  → reserve stock (reservedQuantity), NO revenue, NO stock-out.
 * dispatch→ release reservation, stock out + movements, revenue + COGS
 *           journals, customer owes the total.
 * deliver → collect payment (Dr Cash/Bank, Cr Receivables) — collection is
 *           not new revenue.
 * cancel  → only before dispatch; releases the reservation.
 */

export async function createShippingOrder(
  user: AuthUser,
  input: {
    branchId: string;
    customerId: string;
    address: string;
    phone?: string;
    note?: string;
    deliveryFee: number;
    items: { variantId: string; quantity: number }[];
    idempotencyKey: string;
  },
  ip: string,
) {
  if (!canAccessBranch(user, input.branchId)) throw ApiError.forbidden('فرع خارج صلاحياتك');
  const existing = await ShippingOrder.findOne({ idempotencyKey: input.idempotencyKey }).lean();
  if (existing) {
    return { id: String(existing._id), number: existing.number, total: existing.total, duplicate: true };
  }
  const session = await mongoose.startSession();
  try {
    let result: { id: string; number: string; total: number; duplicate: boolean } | undefined;
    await session.withTransaction(async () => {
      const branch = await Branch.findById(input.branchId).session(session).lean();
      if (!branch || !branch.isActive) throw ApiError.badRequest('الفرع غير موجود أو معطّل');
      const customer = await Customer.findById(input.customerId).session(session).lean();
      if (!customer || !customer.isActive) throw ApiError.badRequest('العميل غير موجود أو معطّل');

      const merged = new Map<string, number>();
      for (const item of input.items) merged.set(item.variantId, (merged.get(item.variantId) ?? 0) + item.quantity);

      const year = new Date().getFullYear();
      const seq = await nextSequence(`shipping-${branch.code}-${year}`);
      const number = `SHP-${branch.code}-${year}-${String(seq).padStart(6, '0')}`;

      let subtotal = 0;
      let totalCost = 0;
      const lines = [];
      for (const [variantId, quantity] of merged) {
        const variant = await ProductVariant.findById(variantId).session(session).lean();
        if (!variant || !variant.isActive) throw ApiError.badRequest('أحد الأصناف غير موجود أو معطّل');
        const product = await Product.findById(variant.productId).session(session).lean();
        if (!product || product.status !== 'active') throw ApiError.badRequest('أحد المنتجات معطّل');
        // Atomic reservation: only available (quantity - reserved) can be held.
        const reserved = await Inventory.findOneAndUpdate(
          {
            variantId,
            branchId: input.branchId,
            $expr: { $gte: [{ $subtract: ['$quantity', '$reservedQuantity'] }, quantity] },
          },
          { $inc: { reservedQuantity: quantity } },
          { new: true, session },
        );
        if (!reserved) {
          throw new ApiError(409, 'INSUFFICIENT_STOCK', `المخزون المتاح غير كافٍ لحجز ${product.name} ${variant.color}/${variant.size}`);
        }
        const unitPrice = variant.salePrice ?? product.salePrice;
        const unitCost = variant.avgCost || variant.purchasePrice || 0;
        subtotal += unitPrice * quantity;
        totalCost += unitCost * quantity;
        lines.push({
          variantId,
          productName: product.name,
          color: variant.color,
          size: variant.size,
          quantity,
          unitPrice,
          unitCost,
          lineTotal: unitPrice * quantity,
        });
      }

      const total = subtotal + input.deliveryFee;
      const [order] = await ShippingOrder.create(
        [
          {
            number,
            branchId: input.branchId,
            customerId: input.customerId,
            userId: user.id,
            address: input.address,
            phone: input.phone ?? customer.phone,
            note: input.note ?? '',
            subtotal,
            deliveryFee: input.deliveryFee,
            total,
            totalCost,
            idempotencyKey: input.idempotencyKey,
          },
        ],
        { session },
      );
      for (const line of lines) {
        await ShippingItem.create([{ shippingOrderId: order._id, ...line }], { session });
      }
      await writeAudit(
        {
          userId: user.id,
          action: 'shipping.create',
          entityType: 'ShippingOrder',
          entityId: String(order._id),
          branchId: input.branchId,
          details: { number, total },
          ip,
        },
        session,
      );
      result = { id: String(order._id), number, total, duplicate: false };
    });
    return result!;
  } finally {
    await session.endSession();
  }
}

async function loadOrder(user: AuthUser, orderId: string, session: mongoose.ClientSession) {
  const order = await ShippingOrder.findById(orderId).session(session);
  if (!order) throw ApiError.notFound('طلب الشحن غير موجود');
  if (!canAccessBranch(user, String(order.branchId))) throw ApiError.forbidden('فرع خارج صلاحياتك');
  return order;
}

export async function dispatchShippingOrder(user: AuthUser, orderId: string, ip: string) {
  const session = await mongoose.startSession();
  try {
    await session.withTransaction(async () => {
      const order = await loadOrder(user, orderId, session);
      if (order.status !== 'pending') throw ApiError.conflict('لا يمكن شحن طلب ليس قيد الانتظار');
      const items = await ShippingItem.find({ shippingOrderId: order._id }).session(session).lean();

      for (const item of items) {
        await Inventory.updateOne(
          { variantId: item.variantId, branchId: order.branchId },
          { $inc: { reservedQuantity: -item.quantity } },
          { session },
        );
        await applyStockChange(
          {
            branchId: String(order.branchId),
            variantId: String(item.variantId),
            delta: -item.quantity,
            type: 'sale',
            userId: user.id,
            unitCost: item.unitCost,
            note: `شحن طلب ${order.number}`,
            sourceType: 'ShippingOrder',
            sourceId: String(order._id),
            sourceNumber: order.number,
            ip,
          },
          session,
        );
      }

      const customer = await Customer.findById(order.customerId).session(session);
      if (customer) {
        customer.balance += order.total;
        await customer.save({ session });
      }
      if (order.total > 0) {
        await postJournal(
          {
            branchId: String(order.branchId),
            sourceType: 'ShippingOrder',
            sourceId: String(order._id),
            description: `إيراد شحن ${order.number}`,
            lines: [
              { accountCode: ACC.RECEIVABLES, debit: order.total, customerId: String(order.customerId) },
              { accountCode: ACC.SALES_REVENUE, credit: order.total },
            ],
            createdBy: user.id,
          },
          session,
        );
      }
      if (order.totalCost > 0) {
        await postJournal(
          {
            branchId: String(order.branchId),
            sourceType: 'ShippingCOGS',
            sourceId: String(order._id),
            description: `تكلفة شحن ${order.number}`,
            lines: [
              { accountCode: ACC.COGS, debit: order.totalCost },
              { accountCode: ACC.INVENTORY, credit: order.totalCost },
            ],
            createdBy: user.id,
          },
          session,
        );
      }
      order.status = 'dispatched';
      order.dispatchedAt = new Date();
      await order.save({ session });
      await writeAudit(
        { userId: user.id, action: 'shipping.dispatch', entityType: 'ShippingOrder', entityId: String(order._id), branchId: String(order.branchId), details: { number: order.number }, ip },
        session,
      );
    });
  } finally {
    await session.endSession();
  }
}

export async function deliverShippingOrder(
  user: AuthUser,
  orderId: string,
  input: { collectedAmount: number; method: 'cash' | 'bank' | 'card' },
  ip: string,
) {
  const session = await mongoose.startSession();
  try {
    await session.withTransaction(async () => {
      const order = await loadOrder(user, orderId, session);
      if (order.status !== 'dispatched') throw ApiError.conflict('لا يمكن تسليم طلب لم يُشحن');
      if (input.collectedAmount > order.total - order.collectedAmount) {
        throw ApiError.badRequest('المبلغ المحصّل أكبر من المتبقي');
      }
      if (input.collectedAmount > 0) {
        await Payment.create(
          [
            {
              type: 'shipping',
              amount: input.collectedAmount,
              method: input.method,
              branchId: order.branchId,
              customerId: order.customerId,
              shippingOrderId: order._id,
              userId: user.id,
              note: `تحصيل طلب شحن ${order.number}`,
            },
          ],
          { session },
        );
        await postJournal(
          {
            branchId: String(order.branchId),
            sourceType: 'ShippingCollection',
            sourceId: String(order._id),
            description: `تحصيل شحن ${order.number}`,
            lines: [
              { accountCode: paymentAccountCode(input.method), debit: input.collectedAmount },
              { accountCode: ACC.RECEIVABLES, credit: input.collectedAmount, customerId: String(order.customerId) },
            ],
            createdBy: user.id,
          },
          session,
        );
        const customer = await Customer.findById(order.customerId).session(session);
        if (customer) {
          customer.balance = Math.max(0, customer.balance - input.collectedAmount);
          await customer.save({ session });
        }
        order.collectedAmount += input.collectedAmount;
      }
      order.status = 'delivered';
      order.deliveredAt = new Date();
      await order.save({ session });
      await writeAudit(
        { userId: user.id, action: 'shipping.deliver', entityType: 'ShippingOrder', entityId: String(order._id), branchId: String(order.branchId), details: { number: order.number, collectedAmount: input.collectedAmount }, ip },
        session,
      );
    });
  } finally {
    await session.endSession();
  }
}

export async function cancelShippingOrder(user: AuthUser, orderId: string, ip: string) {
  const session = await mongoose.startSession();
  try {
    await session.withTransaction(async () => {
      const order = await loadOrder(user, orderId, session);
      if (order.status !== 'pending') {
        throw ApiError.conflict('لا يمكن إلغاء طلب بعد شحنه — استخدم المرتجعات');
      }
      const items = await ShippingItem.find({ shippingOrderId: order._id }).session(session).lean();
      for (const item of items) {
        await Inventory.updateOne(
          { variantId: item.variantId, branchId: order.branchId },
          { $inc: { reservedQuantity: -item.quantity } },
          { session },
        );
      }
      order.status = 'cancelled';
      order.cancelledAt = new Date();
      await order.save({ session });
      await writeAudit(
        { userId: user.id, action: 'shipping.cancel', entityType: 'ShippingOrder', entityId: String(order._id), branchId: String(order.branchId), details: { number: order.number }, ip },
        session,
      );
    });
  } finally {
    await session.endSession();
  }
}
