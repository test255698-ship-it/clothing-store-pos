import mongoose, { type ClientSession } from 'mongoose';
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
import { Supplier } from '../suppliers/supplier.model.js';
import { Payment, Purchase, PurchaseItem } from './purchase.model.js';

export interface PurchaseInput {
  branchId: string;
  supplierId: string;
  items: { variantId: string; quantity: number; unitCost: number }[];
  discount: number;
  paidAmount: number;
  paymentMethod: 'cash' | 'bank' | 'card';
  note?: string;
  idempotencyKey: string;
}

async function totalVariantQuantity(variantId: string, session: ClientSession): Promise<number> {
  const rows = await Inventory.find({ variantId }).session(session).lean();
  return rows.reduce((sum, r) => sum + r.quantity, 0);
}

/**
 * Create a purchase invoice atomically:
 * stock in (per branch) + WAC update + supplier balance + payment +
 * balanced journal (Dr Inventory / Cr Payables; payment Dr Payables / Cr Cash —
 * a liability settlement, never an operating expense).
 * Idempotent on idempotencyKey: retries return the original invoice.
 */
export async function createPurchase(
  user: AuthUser,
  input: PurchaseInput,
  ip: string,
): Promise<{ id: string; number: string; total: number; remainingAmount: number; duplicate: boolean }> {
  if (!canAccessBranch(user, input.branchId)) {
    throw ApiError.forbidden('لا تستطيع الشراء لفرع خارج صلاحياتك');
  }
  const existing = await Purchase.findOne({ idempotencyKey: input.idempotencyKey }).lean();
  if (existing) {
    return {
      id: String(existing._id),
      number: existing.number,
      total: existing.total,
      remainingAmount: existing.remainingAmount,
      duplicate: true,
    };
  }

  const session = await mongoose.startSession();
  try {
    let result: { id: string; number: string; total: number; remainingAmount: number; duplicate: boolean } | undefined;
    await session.withTransaction(async () => {
      const [branch, supplier] = await Promise.all([
        Branch.findById(input.branchId).session(session).lean(),
        Supplier.findById(input.supplierId).session(session),
      ]);
      if (!branch || !branch.isActive) throw ApiError.badRequest('الفرع غير موجود أو معطّل');
      if (!supplier || !supplier.isActive) throw ApiError.badRequest('المورد غير موجود أو معطّل');

      // Merge duplicate variant lines
      const merged = new Map<string, { variantId: string; quantity: number; unitCost: number }>();
      for (const item of input.items) {
        const prev = merged.get(item.variantId);
        if (prev) {
          if (prev.unitCost !== item.unitCost) throw ApiError.badRequest('نفس الصنف بتكلفتين مختلفتين في نفس الفاتورة');
          prev.quantity += item.quantity;
        } else merged.set(item.variantId, { ...item });
      }
      const items = [...merged.values()];
      const subtotal = items.reduce((s, i) => s + i.quantity * i.unitCost, 0);
      if (input.discount > subtotal) throw ApiError.badRequest('الخصم أكبر من إجمالي الفاتورة');
      const total = subtotal - input.discount;
      if (input.paidAmount > total) throw ApiError.badRequest('المبلغ المدفوع أكبر من إجمالي الفاتورة');
      const remainingAmount = total - input.paidAmount;

      const year = new Date().getFullYear();
      const seq = await nextSequence(`purchase-${branch.code}-${year}`);
      const number = `PUR-${branch.code}-${year}-${String(seq).padStart(6, '0')}`;

      const [purchase] = await Purchase.create(
        [
          {
            number,
            branchId: input.branchId,
            supplierId: input.supplierId,
            subtotal,
            discount: input.discount,
            total,
            paidAmount: input.paidAmount,
            remainingAmount,
            paymentStatus: remainingAmount === 0 ? 'paid' : input.paidAmount > 0 ? 'partial' : 'unpaid',
            idempotencyKey: input.idempotencyKey,
            userId: user.id,
            note: input.note ?? '',
          },
        ],
        { session },
      );

      for (const item of items) {
        const variant = await ProductVariant.findById(item.variantId).session(session);
        if (!variant || !variant.isActive) throw ApiError.badRequest('أحد الأصناف غير موجود أو معطّل');
        const product = await Product.findById(variant.productId).session(session).lean();

        // Weighted-average cost across ALL branches (cost is global per variant).
        const qtyBefore = await totalVariantQuantity(item.variantId, session);
        const avgBefore = variant.avgCost || 0;
        const avgAfter =
          qtyBefore + item.quantity === 0
            ? item.unitCost
            : Math.round((qtyBefore * avgBefore + item.quantity * item.unitCost) / (qtyBefore + item.quantity));

        await PurchaseItem.create(
          [
            {
              purchaseId: purchase._id,
              variantId: item.variantId,
              productName: product?.name ?? '',
              color: variant.color,
              size: variant.size,
              barcode: variant.barcode,
              quantity: item.quantity,
              unitCost: item.unitCost,
              lineTotal: item.quantity * item.unitCost,
              avgCostBefore: avgBefore,
              avgCostAfter: avgAfter,
            },
          ],
          { session },
        );

        await applyStockChange(
          {
            branchId: input.branchId,
            variantId: item.variantId,
            delta: item.quantity,
            type: 'purchase',
            userId: user.id,
            unitCost: item.unitCost,
            sourceType: 'Purchase',
            sourceId: String(purchase._id),
            sourceNumber: number,
            ip,
          },
          session,
        );

        variant.avgCost = avgAfter;
        variant.purchasePrice = item.unitCost;
        await variant.save({ session });
      }

      supplier.balance += remainingAmount;
      await supplier.save({ session });

      if (total > 0) {
        await postJournal(
          {
            branchId: input.branchId,
            sourceType: 'Purchase',
            sourceId: String(purchase._id),
            description: `فاتورة شراء ${number} — ${supplier.name}`,
            lines: [
              { accountCode: ACC.INVENTORY, debit: total },
              { accountCode: ACC.PAYABLES, credit: total, supplierId: input.supplierId },
            ],
            createdBy: user.id,
          },
          session,
        );
      }

      if (input.paidAmount > 0) {
        const [payment] = await Payment.create(
          [
            {
              type: 'purchase',
              amount: input.paidAmount,
              method: input.paymentMethod,
              branchId: input.branchId,
              supplierId: input.supplierId,
              purchaseId: purchase._id,
              userId: user.id,
            },
          ],
          { session },
        );
        await postJournal(
          {
            branchId: input.branchId,
            sourceType: 'Payment',
            sourceId: String(payment._id),
            description: `دفعة فاتورة شراء ${number} — ${supplier.name}`,
            lines: [
              { accountCode: ACC.PAYABLES, debit: input.paidAmount, supplierId: input.supplierId },
              { accountCode: paymentAccountCode(input.paymentMethod), credit: input.paidAmount },
            ],
            createdBy: user.id,
          },
          session,
        );
      }

      await writeAudit(
        {
          userId: user.id,
          action: 'purchase.create',
          entityType: 'Purchase',
          entityId: String(purchase._id),
          branchId: input.branchId,
          details: { number, total, paidAmount: input.paidAmount, remainingAmount },
          ip,
        },
        session,
      );

      result = { id: String(purchase._id), number, total, remainingAmount, duplicate: false };
    });
    return result!;
  } catch (err) {
    // Concurrent duplicate submission: unique idempotency key lost the race.
    if (typeof err === 'object' && err !== null && (err as { code?: number }).code === 11000) {
      const existing = await Purchase.findOne({ idempotencyKey: input.idempotencyKey }).lean();
      if (existing) {
        return {
          id: String(existing._id),
          number: existing.number,
          total: existing.total,
          remainingAmount: existing.remainingAmount,
          duplicate: true,
        };
      }
    }
    throw err;
  } finally {
    await session.endSession();
  }
}

/**
 * Cancel a purchase: stock out (must still be available in that branch),
 * WAC reversal, supplier balance reversal, refund of amounts paid, and
 * reversing journals. The original invoice stays, marked cancelled.
 */
export async function cancelPurchase(
  user: AuthUser,
  purchaseId: string,
  reason: string,
  ip: string,
): Promise<void> {
  const session = await mongoose.startSession();
  try {
    await session.withTransaction(async () => {
      const purchase = await Purchase.findById(purchaseId).session(session);
      if (!purchase) throw ApiError.notFound('فاتورة الشراء غير موجودة');
      if (!canAccessBranch(user, String(purchase.branchId))) throw ApiError.forbidden('فرع خارج صلاحياتك');
      if (purchase.status === 'cancelled') throw ApiError.conflict('الفاتورة ملغاة مسبقًا');

      const items = await PurchaseItem.find({ purchaseId: purchase._id }).session(session).lean();
      const supplier = await Supplier.findById(purchase.supplierId).session(session);
      if (!supplier) throw ApiError.notFound('المورد غير موجود');

      for (const item of items) {
        await applyStockChange(
          {
            branchId: String(purchase.branchId),
            variantId: String(item.variantId),
            delta: -item.quantity,
            type: 'purchase_cancel',
            userId: user.id,
            unitCost: item.unitCost,
            note: reason,
            sourceType: 'Purchase',
            sourceId: String(purchase._id),
            sourceNumber: purchase.number,
            ip,
          },
          session,
        );
        // Reverse this purchase's contribution to the weighted average.
        const variant = await ProductVariant.findById(item.variantId).session(session);
        if (variant) {
          const qtyAfterRemoval = await totalVariantQuantity(String(item.variantId), session);
          if (qtyAfterRemoval > 0) {
            const valueAfter =
              (qtyAfterRemoval + item.quantity) * (variant.avgCost || 0) - item.quantity * item.unitCost;
            variant.avgCost = Math.max(0, Math.round(valueAfter / qtyAfterRemoval));
          } else {
            variant.avgCost = item.avgCostBefore;
          }
          await variant.save({ session });
        }
      }

      supplier.balance = Math.max(0, supplier.balance - purchase.remainingAmount);
      await supplier.save({ session });

      if (purchase.total > 0) {
        await postJournal(
          {
            branchId: String(purchase.branchId),
            sourceType: 'PurchaseCancel',
            sourceId: String(purchase._id),
            description: `إلغاء فاتورة شراء ${purchase.number} — ${supplier.name}`,
            lines: [
              { accountCode: ACC.PAYABLES, debit: purchase.total, supplierId: String(purchase.supplierId) },
              { accountCode: ACC.INVENTORY, credit: purchase.total },
            ],
            createdBy: user.id,
          },
          session,
        );
      }
      if (purchase.paidAmount > 0) {
        const [refund] = await Payment.create(
          [
            {
              type: 'supplierRefund',
              amount: purchase.paidAmount,
              method: 'cash',
              branchId: purchase.branchId,
              supplierId: purchase.supplierId,
              purchaseId: purchase._id,
              userId: user.id,
              note: `استرداد عند إلغاء ${purchase.number}`,
            },
          ],
          { session },
        );
        await postJournal(
          {
            branchId: String(purchase.branchId),
            sourceType: 'Payment',
            sourceId: String(refund._id),
            description: `استرداد دفعة إلغاء ${purchase.number} — ${supplier.name}`,
            lines: [
              { accountCode: ACC.CASH, debit: purchase.paidAmount },
              { accountCode: ACC.PAYABLES, credit: purchase.paidAmount, supplierId: String(purchase.supplierId) },
            ],
            createdBy: user.id,
          },
          session,
        );
      }

      purchase.status = 'cancelled';
      purchase.cancelledBy = new mongoose.Types.ObjectId(user.id);
      purchase.cancelledAt = new Date();
      purchase.cancelReason = reason;
      await purchase.save({ session });

      await writeAudit(
        {
          userId: user.id,
          action: 'purchase.cancel',
          entityType: 'Purchase',
          entityId: String(purchase._id),
          branchId: String(purchase.branchId),
          details: { number: purchase.number, reason },
          ip,
        },
        session,
      );
    });
  } finally {
    await session.endSession();
  }
}

/** Pay down a supplier's outstanding balance (liability settlement). */
export async function paySupplier(
  user: AuthUser,
  input: { supplierId: string; branchId: string; amount: number; method: 'cash' | 'bank' | 'card'; note?: string },
  ip: string,
): Promise<{ balanceAfter: number }> {
  if (!canAccessBranch(user, input.branchId)) throw ApiError.forbidden('فرع خارج صلاحياتك');
  const session = await mongoose.startSession();
  try {
    let balanceAfter = 0;
    await session.withTransaction(async () => {
      const supplier = await Supplier.findById(input.supplierId).session(session);
      if (!supplier || !supplier.isActive) throw ApiError.badRequest('المورد غير موجود أو معطّل');
      if (input.amount > supplier.balance) {
        throw ApiError.badRequest(`المبلغ أكبر من المستحق للمورد (${supplier.balance})`);
      }
      supplier.balance -= input.amount;
      balanceAfter = supplier.balance;
      await supplier.save({ session });
      const [payment] = await Payment.create(
        [
          {
            type: 'supplierDebt',
            amount: input.amount,
            method: input.method,
            branchId: input.branchId,
            supplierId: input.supplierId,
            userId: user.id,
            note: input.note ?? '',
          },
        ],
        { session },
      );
      await postJournal(
        {
          branchId: input.branchId,
          sourceType: 'Payment',
          sourceId: String(payment._id),
          description: `تسديد مستحقات مورد — ${supplier.name}`,
          lines: [
            { accountCode: ACC.PAYABLES, debit: input.amount, supplierId: input.supplierId },
            { accountCode: paymentAccountCode(input.method), credit: input.amount },
          ],
          createdBy: user.id,
        },
        session,
      );
      await writeAudit(
        {
          userId: user.id,
          action: 'supplier.payment',
          entityType: 'Supplier',
          entityId: input.supplierId,
          branchId: input.branchId,
          details: { amount: input.amount, balanceAfter },
          ip,
        },
        session,
      );
    });
    return { balanceAfter };
  } finally {
    await session.endSession();
  }
}
