import mongoose from 'mongoose';
import type { AuthUser } from '../../common/auth-context.js';
import { canAccessBranch } from '../../common/auth-context.js';
import { assertDiscountAllowed } from '../../common/discount-policy.js';
import { ApiError } from '../../common/errors.js';
import { ACC } from '../accounting/accounting.model.js';
import { paymentAccountCode, postJournal, type JournalLineInput } from '../accounting/journal.service.js';
import { writeAudit } from '../audit/audit.model.js';
import { Branch } from '../branches/branch.model.js';
import { applyStockChange } from '../inventory/inventory.service.js';
import { Product, ProductVariant, nextSequence } from '../products/product.model.js';
import { evaluatePromotion } from '../promotions/promotion.service.js';
import { Payment } from '../purchases/purchase.model.js';
import { CashRegister, Customer, Sale, SaleItem } from './sale.model.js';

export interface SaleInput {
  branchId: string;
  customerId?: string | null;
  items: { variantId: string; quantity: number }[];
  discountPercent: number;
  discountReason?: string;
  payments: { method: 'cash' | 'bank' | 'card' | 'credit'; amount: number }[];
  idempotencyKey: string;
}

export interface SaleResult {
  id: string;
  number: string;
  subtotal: number;
  discountTotal: number;
  total: number;
  paidAmount: number;
  remainingAmount: number;
  duplicate: boolean;
}

/**
 * Complete a sale atomically. Prices and cost come from the database only —
 * the client sends variant ids, quantities, a discount percent and payments.
 * Requires an open register session for this cashier in this branch.
 */
export async function createSale(user: AuthUser, input: SaleInput, ip: string): Promise<SaleResult> {
  if (!canAccessBranch(user, input.branchId)) {
    throw ApiError.forbidden('لا تستطيع البيع من فرع خارج صلاحياتك');
  }
  assertDiscountAllowed(user, input.discountPercent);
  if (input.discountPercent > 0 && !input.discountReason?.trim()) {
    throw ApiError.badRequest('سبب الخصم مطلوب');
  }

  const existing = await Sale.findOne({ idempotencyKey: input.idempotencyKey }).lean();
  if (existing) {
    return {
      id: String(existing._id),
      number: existing.number,
      subtotal: existing.subtotal,
      discountTotal: existing.discountTotal,
      total: existing.total,
      paidAmount: existing.paidAmount,
      remainingAmount: existing.remainingAmount,
      duplicate: true,
    };
  }

  const session = await mongoose.startSession();
  try {
    let result: SaleResult | undefined;
    await session.withTransaction(async () => {
      const branch = await Branch.findById(input.branchId).session(session).lean();
      if (!branch || !branch.isActive) throw ApiError.badRequest('الفرع غير موجود أو معطّل');

      const register = await CashRegister.findOne({
        branchId: input.branchId,
        userId: user.id,
        status: 'open',
      }).session(session);
      if (!register) {
        throw new ApiError(409, 'NO_OPEN_REGISTER', 'لا توجد وردية صندوق مفتوحة. افتح وردية قبل البيع.');
      }

      let customer = null;
      if (input.customerId) {
        customer = await Customer.findById(input.customerId).session(session);
        if (!customer || !customer.isActive) throw ApiError.badRequest('العميل غير موجود أو معطّل');
      }

      // Merge duplicate variant lines; price everything server-side.
      const merged = new Map<string, number>();
      for (const item of input.items) merged.set(item.variantId, (merged.get(item.variantId) ?? 0) + item.quantity);

      const lines: {
        variantId: string;
        productId: string;
        categoryId: string;
        productName: string;
        color: string;
        size: string;
        barcode: string;
        quantity: number;
        unitPrice: number;
        unitCost: number;
        lineTotal: number;
      }[] = [];
      let subtotal = 0;
      let totalCost = 0;
      for (const [variantId, quantity] of merged) {
        const variant = await ProductVariant.findById(variantId).session(session).lean();
        if (!variant || !variant.isActive) throw ApiError.badRequest('أحد الأصناف غير موجود أو معطّل');
        const product = await Product.findById(variant.productId).session(session).lean();
        if (!product || product.status !== 'active') throw ApiError.badRequest('أحد المنتجات معطّل');
        const unitPrice = variant.salePrice ?? product.salePrice;
        const unitCost = variant.avgCost || variant.purchasePrice || 0;
        lines.push({
          variantId,
          productId: String(product._id),
          categoryId: String(product.categoryId),
          productName: product.name,
          color: variant.color,
          size: variant.size,
          barcode: variant.barcode,
          quantity,
          unitPrice,
          unitCost,
          lineTotal: unitPrice * quantity,
        });
        subtotal += unitPrice * quantity;
        totalCost += unitCost * quantity;
      }

      const manualDiscount = Math.round((subtotal * input.discountPercent) / 100);
      const promotion = await evaluatePromotion(lines, subtotal, session);
      // No unauthorized stacking: promotion + manual only when the
      // promotion explicitly allows it; otherwise the larger one applies.
      let discountTotal = manualDiscount;
      let promotionDiscount = 0;
      if (promotion) {
        if (promotion.stackableWithManual) {
          promotionDiscount = promotion.discount;
          discountTotal = Math.min(subtotal, manualDiscount + promotionDiscount);
        } else if (promotion.discount >= manualDiscount) {
          promotionDiscount = promotion.discount;
          discountTotal = promotion.discount;
        }
      }
      const total = subtotal - discountTotal;
      // Store credit (exchange) is capped at the invoice total; any excess
      // stays as customer credit on the receivables account.
      const nonCreditPaid = input.payments.filter((p) => p.method !== 'credit').reduce((s, p) => s + p.amount, 0);
      const creditRequested = input.payments.filter((p) => p.method === 'credit').reduce((s, p) => s + p.amount, 0);
      const creditApplied = Math.min(creditRequested, Math.max(0, total - nonCreditPaid));
      const effectivePayments = [
        ...input.payments.filter((p) => p.method !== 'credit'),
        ...(creditApplied > 0 ? [{ method: 'credit' as const, amount: creditApplied }] : []),
      ];
      const paidAmount = nonCreditPaid + creditApplied;
      if (paidAmount > total) throw ApiError.badRequest('المدفوع أكبر من إجمالي الفاتورة');
      const remainingAmount = total - paidAmount;
      if (remainingAmount > 0 && !customer) {
        throw ApiError.badRequest('البيع الآجل أو الجزئي يتطلب اختيار عميل');
      }
      if (customer && remainingAmount > 0 && customer.creditLimit > 0 && customer.balance + remainingAmount > customer.creditLimit) {
        throw new ApiError(409, 'CREDIT_LIMIT_EXCEEDED', 'تجاوز حد الائتمان المسموح للعميل', {
          creditLimit: customer.creditLimit,
          balance: customer.balance,
        });
      }

      const year = new Date().getFullYear();
      const seq = await nextSequence(`sale-${branch.code}-${year}`);
      const number = `INV-${branch.code}-${year}-${String(seq).padStart(6, '0')}`;

      const [sale] = await Sale.create(
        [
          {
            number,
            branchId: input.branchId,
            customerId: input.customerId ?? null,
            cashierId: user.id,
            registerId: register._id,
            subtotal,
            discountTotal,
            discountPercent: input.discountPercent,
            discountReason: input.discountReason ?? '',
            discountApprovedBy: input.discountPercent > 0 ? user.id : null,
            promotionId: promotionDiscount > 0 ? promotion!.promotionId : null,
            promotionName: promotionDiscount > 0 ? promotion!.name : '',
            promotionDiscount,
            total,
            paidAmount,
            remainingAmount,
            totalCost,
            paymentStatus: remainingAmount === 0 ? 'paid' : paidAmount > 0 ? 'partial' : 'unpaid',
            idempotencyKey: input.idempotencyKey,
          },
        ],
        { session },
      );

      for (const line of lines) {
        const { productId: _p, categoryId: _c, ...itemLine } = line;
        await SaleItem.create([{ saleId: sale._id, ...itemLine }], { session });
        await applyStockChange(
          {
            branchId: input.branchId,
            variantId: line.variantId,
            delta: -line.quantity,
            type: 'sale',
            userId: user.id,
            unitCost: line.unitCost,
            sourceType: 'Sale',
            sourceId: String(sale._id),
            sourceNumber: number,
            ip,
          },
          session,
        );
      }

      for (const payment of effectivePayments) {
        if (payment.amount === 0) continue;
        await Payment.create(
          [
            {
              type: 'sale',
              amount: payment.amount,
              method: payment.method,
              branchId: input.branchId,
              customerId: input.customerId ?? null,
              saleId: sale._id,
              registerId: register._id,
              userId: user.id,
            },
          ],
          { session },
        );
      }

      if (customer && remainingAmount > 0) {
        customer.balance += remainingAmount;
        await customer.save({ session });
      }

      // Journal 1: revenue side. Dr Cash/Bank (paid) + Dr Receivables
      // (remaining) + Dr Sales Discounts = Cr Sales Revenue (subtotal).
      if (subtotal > 0) {
        const journalLines: JournalLineInput[] = [];
        for (const payment of effectivePayments) {
          if (payment.amount > 0) {
            journalLines.push({ accountCode: paymentAccountCode(payment.method), debit: payment.amount });
          }
        }
        if (remainingAmount > 0) {
          journalLines.push({ accountCode: ACC.RECEIVABLES, debit: remainingAmount, customerId: input.customerId });
        }
        if (discountTotal > 0) journalLines.push({ accountCode: ACC.SALES_DISCOUNTS, debit: discountTotal });
        journalLines.push({ accountCode: ACC.SALES_REVENUE, credit: subtotal });
        await postJournal(
          {
            branchId: input.branchId,
            sourceType: 'Sale',
            sourceId: String(sale._id),
            description: `فاتورة بيع ${number}`,
            lines: journalLines,
            createdBy: user.id,
          },
          session,
        );
      }
      // Journal 2: cost side. Dr COGS / Cr Inventory at snapshot cost.
      if (totalCost > 0) {
        await postJournal(
          {
            branchId: input.branchId,
            sourceType: 'SaleCOGS',
            sourceId: String(sale._id),
            description: `تكلفة بضاعة مباعة ${number}`,
            lines: [
              { accountCode: ACC.COGS, debit: totalCost },
              { accountCode: ACC.INVENTORY, credit: totalCost },
            ],
            createdBy: user.id,
          },
          session,
        );
      }

      await writeAudit(
        {
          userId: user.id,
          action: 'sale.create',
          entityType: 'Sale',
          entityId: String(sale._id),
          branchId: input.branchId,
          details: {
            number,
            total,
            paidAmount,
            remainingAmount,
            discountPercent: input.discountPercent,
            discountReason: input.discountReason ?? '',
          },
          ip,
        },
        session,
      );

      result = {
        id: String(sale._id),
        number,
        subtotal,
        discountTotal,
        total,
        paidAmount,
        remainingAmount,
        duplicate: false,
      };
    });
    return result!;
  } catch (err) {
    if (typeof err === 'object' && err !== null && (err as { code?: number }).code === 11000) {
      const existing = await Sale.findOne({ idempotencyKey: input.idempotencyKey }).lean();
      if (existing) {
        return {
          id: String(existing._id),
          number: existing.number,
          subtotal: existing.subtotal,
          discountTotal: existing.discountTotal,
          total: existing.total,
          paidAmount: existing.paidAmount,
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
