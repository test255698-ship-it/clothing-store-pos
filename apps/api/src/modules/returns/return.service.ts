import mongoose from 'mongoose';
import type { AuthUser } from '../../common/auth-context.js';
import { canAccessBranch } from '../../common/auth-context.js';
import { ApiError } from '../../common/errors.js';
import { ACC } from '../accounting/accounting.model.js';
import { paymentAccountCode, postJournal, type JournalLineInput } from '../accounting/journal.service.js';
import { writeAudit } from '../audit/audit.model.js';
import { Branch } from '../branches/branch.model.js';
import { applyStockChange } from '../inventory/inventory.service.js';
import { nextSequence } from '../products/product.model.js';
import { Payment } from '../purchases/purchase.model.js';
import { CashRegister, Customer, Sale, SaleItem } from '../sales/sale.model.js';
import { createSale } from '../sales/sale.service.js';
import { Exchange, Return, ReturnItem } from './return.model.js';

export interface ReturnInput {
  saleId: string;
  items: { saleItemId: string; quantity: number; condition: 'resellable' | 'damaged' }[];
  refundMethod: 'cash' | 'bank' | 'card' | 'exchange';
  reason: string;
  idempotencyKey: string;
}

export interface ReturnResult {
  id: string;
  number: string;
  totalRefund: number;
  receivableCredit: number;
  cashRefund: number;
  duplicate: boolean;
}

/**
 * Return against an original sale invoice, atomically:
 * quantity validation vs previously returned, restock by condition
 * (damaged items are NOT restocked), refund split between reducing the
 * customer's receivable first and cash/bank refund of the rest, reversing
 * journals, audit. Cash refunds require an open register.
 */
export async function createReturn(user: AuthUser, input: ReturnInput, ip: string): Promise<ReturnResult> {
  const existing = await Return.findOne({ idempotencyKey: input.idempotencyKey }).lean();
  if (existing) {
    return {
      id: String(existing._id),
      number: existing.number,
      totalRefund: existing.totalRefund,
      receivableCredit: existing.receivableCredit,
      cashRefund: existing.cashRefund,
      duplicate: true,
    };
  }

  const session = await mongoose.startSession();
  try {
    let result: ReturnResult | undefined;
    await session.withTransaction(async () => {
      const sale = await Sale.findById(input.saleId).session(session);
      if (!sale) throw ApiError.notFound('فاتورة البيع الأصلية غير موجودة');
      if (!canAccessBranch(user, String(sale.branchId))) throw ApiError.forbidden('فرع خارج صلاحياتك');
      if (sale.status === 'cancelled') throw ApiError.badRequest('لا يمكن الإرجاع من فاتورة ملغاة');
      const branch = await Branch.findById(sale.branchId).session(session).lean();

      let register = null;
      if (input.refundMethod === 'cash') {
        register = await CashRegister.findOne({
          branchId: sale.branchId,
          userId: user.id,
          status: 'open',
        }).session(session);
        if (!register) {
          throw new ApiError(409, 'NO_OPEN_REGISTER', 'الاسترداد النقدي يتطلب وردية صندوق مفتوحة');
        }
      }

      // Effective refund per unit reflects the invoice discount/promotion.
      const discountFactor = sale.subtotal > 0 ? sale.total / sale.subtotal : 1;
      const lines: {
        saleItemId: string;
        variantId: string;
        productName: string;
        color: string;
        size: string;
        quantity: number;
        condition: 'resellable' | 'damaged';
        refundPerUnit: number;
        lineRefund: number;
        unitCost: number;
      }[] = [];
      let totalRefund = 0;
      let resellableCost = 0;

      for (const requested of input.items) {
        const saleItem = await SaleItem.findById(requested.saleItemId).session(session);
        if (!saleItem || String(saleItem.saleId) !== String(sale._id)) {
          throw ApiError.badRequest('أحد البنود لا ينتمي لهذه الفاتورة');
        }
        const returnable = saleItem.quantity - saleItem.returnedQuantity;
        if (requested.quantity > returnable) {
          throw new ApiError(
            409,
            'RETURN_QUANTITY_EXCEEDED',
            `الكمية المرتجعة تتجاوز المتبقي القابل للإرجاع (${returnable}) لصنف ${saleItem.productName}`,
            { returnable },
          );
        }
        const refundPerUnit = Math.round(saleItem.unitPrice * discountFactor);
        const lineRefund = refundPerUnit * requested.quantity;
        totalRefund += lineRefund;
        if (requested.condition === 'resellable') resellableCost += saleItem.unitCost * requested.quantity;
        lines.push({
          saleItemId: String(saleItem._id),
          variantId: String(saleItem.variantId),
          productName: saleItem.productName,
          color: saleItem.color,
          size: saleItem.size,
          quantity: requested.quantity,
          condition: requested.condition,
          refundPerUnit,
          lineRefund,
          unitCost: saleItem.unitCost,
        });
        saleItem.returnedQuantity += requested.quantity;
        await saleItem.save({ session });
      }

      // Refund first settles what the customer still owes on this invoice.
      const receivableCredit = Math.min(totalRefund, sale.remainingAmount);
      const cashRefund = totalRefund - receivableCredit;

      const year = new Date().getFullYear();
      const seq = await nextSequence(`return-${branch?.code ?? 'B'}-${year}`);
      const number = `RET-${branch?.code ?? 'B'}-${year}-${String(seq).padStart(6, '0')}`;

      const [ret] = await Return.create(
        [
          {
            number,
            saleId: sale._id,
            saleNumber: sale.number,
            branchId: sale.branchId,
            customerId: sale.customerId,
            userId: user.id,
            registerId: register?._id ?? null,
            totalRefund,
            receivableCredit,
            cashRefund: input.refundMethod === 'exchange' ? 0 : cashRefund,
            refundMethod: input.refundMethod,
            reason: input.reason,
            idempotencyKey: input.idempotencyKey,
          },
        ],
        { session },
      );

      for (const line of lines) {
        await ReturnItem.create([{ returnId: ret._id, ...line }], { session });
        if (line.condition === 'resellable') {
          await applyStockChange(
            {
              branchId: String(sale.branchId),
              variantId: line.variantId,
              delta: line.quantity,
              type: 'return',
              userId: user.id,
              unitCost: line.unitCost,
              note: `مرتجع ${number} (${input.reason})`,
              sourceType: 'Return',
              sourceId: String(ret._id),
              sourceNumber: number,
              ip,
            },
            session,
          );
        }
      }

      if (receivableCredit > 0) {
        sale.remainingAmount -= receivableCredit;
        if (sale.remainingAmount === 0 && sale.paidAmount > 0) sale.paymentStatus = 'paid';
        await sale.save({ session });
        if (sale.customerId) {
          const customer = await Customer.findById(sale.customerId).session(session);
          if (customer) {
            customer.balance = Math.max(0, customer.balance - receivableCredit);
            await customer.save({ session });
          }
        }
      }

      if (cashRefund > 0 && input.refundMethod !== 'exchange') {
        await Payment.create(
          [
            {
              type: 'refund',
              amount: cashRefund,
              method: input.refundMethod,
              branchId: sale.branchId,
              customerId: sale.customerId,
              saleId: sale._id,
              registerId: register?._id ?? null,
              userId: user.id,
              note: `استرداد مرتجع ${number}`,
            },
          ],
          { session },
        );
      }

      // Journal: Dr Sales Returns / Cr Receivables (credit part) /
      // Cr Cash-Bank (refund part) / Cr Receivables (exchange credit).
      if (totalRefund > 0) {
        const journalLines: JournalLineInput[] = [
          { accountCode: ACC.SALES_RETURNS, debit: totalRefund },
        ];
        if (input.refundMethod === 'exchange') {
          journalLines.push({
            accountCode: ACC.RECEIVABLES,
            credit: totalRefund,
            customerId: sale.customerId ? String(sale.customerId) : null,
          });
        } else {
          if (receivableCredit > 0) {
            journalLines.push({
              accountCode: ACC.RECEIVABLES,
              credit: receivableCredit,
              customerId: sale.customerId ? String(sale.customerId) : null,
            });
          }
          if (cashRefund > 0) {
            journalLines.push({
              accountCode: paymentAccountCode(input.refundMethod),
              credit: cashRefund,
            });
          }
        }
        await postJournal(
          {
            branchId: String(sale.branchId),
            sourceType: 'Return',
            sourceId: String(ret._id),
            description: `مرتجع ${number} من فاتورة ${sale.number}`,
            lines: journalLines,
            createdBy: user.id,
          },
          session,
        );
      }
      // COGS reversal only for resellable stock returning to inventory.
      if (resellableCost > 0) {
        await postJournal(
          {
            branchId: String(sale.branchId),
            sourceType: 'ReturnCOGS',
            sourceId: String(ret._id),
            description: `عكس تكلفة مرتجع ${number}`,
            lines: [
              { accountCode: ACC.INVENTORY, debit: resellableCost },
              { accountCode: ACC.COGS, credit: resellableCost },
            ],
            createdBy: user.id,
          },
          session,
        );
      }

      await writeAudit(
        {
          userId: user.id,
          action: 'return.create',
          entityType: 'Return',
          entityId: String(ret._id),
          branchId: String(sale.branchId),
          details: { number, saleNumber: sale.number, totalRefund, receivableCredit, cashRefund },
          ip,
        },
        session,
      );

      result = {
        id: String(ret._id),
        number,
        totalRefund,
        receivableCredit,
        cashRefund: input.refundMethod === 'exchange' ? 0 : cashRefund,
        duplicate: false,
      };
    });
    return result!;
  } catch (err) {
    if (typeof err === 'object' && err !== null && (err as { code?: number }).code === 11000) {
      const existing = await Return.findOne({ idempotencyKey: input.idempotencyKey }).lean();
      if (existing) {
        return {
          id: String(existing._id),
          number: existing.number,
          totalRefund: existing.totalRefund,
          receivableCredit: existing.receivableCredit,
          cashRefund: existing.cashRefund,
          duplicate: true,
        };
      }
    }
    throw err;
  } finally {
    await session.endSession();
  }
}

export interface ExchangeInput {
  saleId: string;
  returnItems: { saleItemId: string; quantity: number; condition: 'resellable' | 'damaged' }[];
  newItems: { variantId: string; quantity: number }[];
  payments: { method: 'cash' | 'bank' | 'card'; amount: number }[];
  reason: string;
  idempotencyKey: string;
}

/**
 * Exchange = linked return (as store credit) + new sale consuming that
 * credit, with the difference paid by or refunded to the customer.
 * Both documents reference the exchange record.
 */
export async function createExchange(user: AuthUser, input: ExchangeInput, ip: string) {
  const existing = await Exchange.findOne({ idempotencyKey: input.idempotencyKey }).lean();
  if (existing) {
    return {
      id: String(existing._id),
      number: existing.number,
      returnValue: existing.returnValue,
      newSaleTotal: existing.newSaleTotal,
      netPaidByCustomer: existing.netPaidByCustomer,
      duplicate: true,
    };
  }
  const originalSale = await Sale.findById(input.saleId).lean();
  if (!originalSale) throw ApiError.notFound('فاتورة البيع الأصلية غير موجودة');

  const ret = await createReturn(
    user,
    {
      saleId: input.saleId,
      items: input.returnItems,
      refundMethod: 'exchange',
      reason: input.reason,
      idempotencyKey: `${input.idempotencyKey}-return`,
    },
    ip,
  );

  // The new sale is paid by exchange credit first; customer payments cover
  // the rest (validated by the sale service against the real total).
  const paidByCustomer = input.payments.reduce((s, p) => s + p.amount, 0);
  const sale = await createSale(
    user,
    {
      branchId: String(originalSale.branchId),
      customerId: originalSale.customerId ? String(originalSale.customerId) : null,
      items: input.newItems,
      discountPercent: 0,
      payments: [
        { method: 'credit' as const, amount: ret.totalRefund },
        ...input.payments,
      ].filter((p) => p.amount > 0),
      idempotencyKey: `${input.idempotencyKey}-sale`,
    },
    ip,
  ).catch(async (err) => {
    // If the new sale cannot complete, surface the error; the return stands
    // as store credit and is documented (never silently lost).
    throw err;
  });

  const netPaidByCustomer = paidByCustomer - Math.max(0, ret.totalRefund - sale.total);
  const branch = await Branch.findById(originalSale.branchId).lean();
  const year = new Date().getFullYear();
  const seq = await nextSequence(`exchange-${branch?.code ?? 'B'}-${year}`);
  const number = `EXC-${branch?.code ?? 'B'}-${year}-${String(seq).padStart(6, '0')}`;
  const exchange = await Exchange.create({
    number,
    branchId: originalSale.branchId,
    customerId: originalSale.customerId,
    userId: user.id,
    originalSaleId: originalSale._id,
    returnId: ret.id,
    newSaleId: sale.id,
    returnValue: ret.totalRefund,
    newSaleTotal: sale.total,
    netPaidByCustomer,
    idempotencyKey: input.idempotencyKey,
  });
  await Return.updateOne({ _id: ret.id }, { exchangeId: exchange._id });
  await writeAudit({
    userId: user.id,
    action: 'exchange.create',
    entityType: 'Exchange',
    entityId: String(exchange._id),
    branchId: String(originalSale.branchId),
    details: { number, returnValue: ret.totalRefund, newSaleTotal: sale.total, netPaidByCustomer },
    ip,
  });
  return {
    id: String(exchange._id),
    number,
    returnId: ret.id,
    newSaleId: sale.id,
    newSaleNumber: sale.number,
    returnValue: ret.totalRefund,
    newSaleTotal: sale.total,
    netPaidByCustomer,
    duplicate: false,
  };
}
