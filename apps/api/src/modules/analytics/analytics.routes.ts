import { z } from 'zod';
import { dateQuery, objectIdQuery, paginationQuery, parseQuery, parseQueryLoose } from '../../common/query.js';
import ExcelJS from 'exceljs';
import { Router, type Request } from 'express';
import mongoose from 'mongoose';
import { asyncHandler } from '../../common/async-handler.js';
import { ApiError } from '../../common/errors.js';
import { requireAuth, requirePermission, scopedBranchIds } from '../../common/middleware/auth.js';
import { incomeStatement } from '../accounting/reports.service.js';
import { Branch } from '../branches/branch.model.js';
import { Inventory, StockMovement } from '../inventory/inventory.model.js';
import { Category, Product, ProductVariant } from '../products/product.model.js';
import { Payment, Purchase } from '../purchases/purchase.model.js';
import { Exchange, Return } from '../returns/return.model.js';
import { CashRegister, Customer, Sale, SaleItem } from '../sales/sale.model.js';
import { ShippingOrder } from '../shipping/shipping.model.js';
import { Supplier } from '../suppliers/supplier.model.js';
import { User } from '../users/user.model.js';

export const analyticsRouter = Router();
analyticsRouter.use(requireAuth, requirePermission('reports.view'));

const oid = (id: string) => new mongoose.Types.ObjectId(id);

interface Scope {
  branchIds: string[] | null;
  from: Date;
  to: Date;
  match: Record<string, unknown>;
}

function scope(req: Request): Scope {
  const q = parseQueryLoose(req, { branchId: objectIdQuery.optional(), from: dateQuery, to: dateQuery });
  const branchId = q.branchId ?? null;
  const branchIds = scopedBranchIds(req.user!, branchId);
  const now = new Date();
  const from = q.from ? new Date(q.from) : new Date(now.getFullYear(), now.getMonth(), 1);
  const to = q.to ? new Date(q.to) : now;
  const match: Record<string, unknown> = { date: { $gte: from, $lte: to } };
  if (branchIds) match.branchId = { $in: branchIds.map(oid) };
  return { branchIds, from, to, match };
}

async function sumBy(model: mongoose.Model<never>, match: Record<string, unknown>, field: string): Promise<number> {
  const rows = await (model as unknown as mongoose.Model<Record<string, unknown>>).aggregate([
    { $match: match },
    { $group: { _id: null, total: { $sum: `$${field}` }, count: { $sum: 1 } } },
  ]);
  return rows[0]?.total ?? 0;
}

/* ---------------- Dashboard overview ---------------- */
analyticsRouter.get(
  '/overview',
  asyncHandler(async (req, res) => {
    const s = scope(req);
    const todayStart = new Date();
    todayStart.setHours(0, 0, 0, 0);
    const todayMatch: Record<string, unknown> = { date: { $gte: todayStart } };
    if (s.branchIds) todayMatch.branchId = { $in: s.branchIds.map(oid) };

    const [
      todayAgg, periodAgg, collected, purchasesTotal, returnsAgg, exchangesCount,
      customersOwed, suppliersOwed, productCount, variantCount, shippingPending,
      income, inventoryRows, variants, products,
    ] = await Promise.all([
      Sale.aggregate([{ $match: todayMatch }, { $group: { _id: null, total: { $sum: '$total' }, count: { $sum: 1 } } }]),
      Sale.aggregate([
        { $match: s.match },
        { $group: { _id: null, total: { $sum: '$total' }, count: { $sum: 1 }, discounts: { $sum: '$discountTotal' } } },
      ]),
      Payment.aggregate([
        { $match: { ...s.match, type: { $in: ['sale', 'customerDebt', 'shipping'] } } },
        { $group: { _id: null, total: { $sum: '$amount' } } },
      ]),
      sumBy(Purchase as never, { ...s.match, status: 'completed' }, 'total'),
      Return.aggregate([{ $match: s.match }, { $group: { _id: null, total: { $sum: '$totalRefund' }, count: { $sum: 1 } } }]),
      Exchange.countDocuments(s.match),
      Customer.aggregate([{ $group: { _id: null, total: { $sum: '$balance' } } }]),
      Supplier.aggregate([{ $group: { _id: null, total: { $sum: '$balance' } } }]),
      Product.countDocuments({ status: 'active' }),
      ProductVariant.countDocuments({ isActive: true }),
      ShippingOrder.countDocuments({
        status: { $in: ['pending', 'dispatched'] },
        ...(s.branchIds ? { branchId: { $in: s.branchIds.map(oid) } } : {}),
      }),
      incomeStatement({
        branchId: s.branchIds && s.branchIds.length === 1 ? s.branchIds[0] : null,
        from: s.from,
        to: s.to,
      }),
      Inventory.find(s.branchIds ? { branchId: { $in: s.branchIds } } : {}).lean(),
      ProductVariant.find().lean(),
      Product.find().lean(),
    ]);

    const variantCost = new Map(variants.map((v) => [String(v._id), v.avgCost || v.purchasePrice || 0]));
    const variantProduct = new Map(variants.map((v) => [String(v._id), String(v.productId)]));
    const minStock = new Map(products.map((p) => [String(p._id), p.minStockLevel]));
    let stockValue = 0;
    let lowStock = 0;
    let outOfStock = 0;
    let reservedUnits = 0;
    for (const row of inventoryRows) {
      stockValue += row.quantity * (variantCost.get(String(row.variantId)) ?? 0);
      reservedUnits += row.reservedQuantity;
      const min = minStock.get(variantProduct.get(String(row.variantId)) ?? '') ?? 0;
      if (row.quantity === 0) outOfStock += 1;
      else if (min > 0 && row.quantity <= min) lowStock += 1;
    }

    const periodTotal = periodAgg[0]?.total ?? 0;
    const returnsTotal = returnsAgg[0]?.total ?? 0;
    res.json({
      success: true,
      data: {
        generatedAt: new Date().toISOString(),
        source: 'قاعدة البيانات والقيود المحاسبية المعتمدة',
        period: { from: s.from, to: s.to },
        todaySales: todayAgg[0]?.total ?? 0,
        todayInvoices: todayAgg[0]?.count ?? 0,
        todayAverageInvoice: todayAgg[0]?.count ? Math.round(todayAgg[0].total / todayAgg[0].count) : 0,
        periodSales: periodTotal,
        periodInvoices: periodAgg[0]?.count ?? 0,
        periodAverageInvoice: periodAgg[0]?.count ? Math.round(periodTotal / periodAgg[0].count) : 0,
        discounts: periodAgg[0]?.discounts ?? 0,
        returnsTotal,
        returnsCount: returnsAgg[0]?.count ?? 0,
        exchangesCount,
        netSales: periodTotal - returnsTotal,
        collected: collected[0]?.total ?? 0,
        customersOwed: customersOwed[0]?.total ?? 0,
        suppliersOwed: suppliersOwed[0]?.total ?? 0,
        purchasesTotal,
        expensesTotal: income.totalExpenses - income.cogs,
        netProfit: income.netProfit,
        grossProfit: income.grossProfit,
        revenue: income.totalRevenue,
        cogs: income.cogs,
        productCount,
        variantCount,
        stockValue,
        lowStock,
        outOfStock,
        reservedUnits,
        shippingInProgress: shippingPending,
      },
    });
  }),
);

/* ---------------- Charts ---------------- */
analyticsRouter.get(
  '/charts',
  asyncHandler(async (req, res) => {
    const s = scope(req);
    const [daily, monthly, byBranch, byCategory, topProducts, slowProducts, expensesByCategory, profitTrend, branches, categories] =
      await Promise.all([
        Sale.aggregate([
          { $match: s.match },
          { $group: { _id: { $dateToString: { format: '%Y-%m-%d', date: '$date' } }, total: { $sum: '$total' }, count: { $sum: 1 } } },
          { $sort: { _id: 1 } },
        ]),
        Sale.aggregate([
          { $match: s.match },
          { $group: { _id: { $dateToString: { format: '%Y-%m', date: '$date' } }, total: { $sum: '$total' }, count: { $sum: 1 } } },
          { $sort: { _id: 1 } },
        ]),
        Sale.aggregate([
          { $match: s.match },
          { $group: { _id: '$branchId', total: { $sum: '$total' }, count: { $sum: 1 } } },
        ]),
        SaleItem.aggregate([
          { $lookup: { from: 'sales', localField: 'saleId', foreignField: '_id', as: 'sale' } },
          { $unwind: '$sale' },
          {
            $match: {
              'sale.date': { $gte: s.from, $lte: s.to },
              ...(s.branchIds ? { 'sale.branchId': { $in: s.branchIds.map(oid) } } : {}),
            },
          },
          { $lookup: { from: 'productvariants', localField: 'variantId', foreignField: '_id', as: 'variant' } },
          { $unwind: { path: '$variant', preserveNullAndEmptyArrays: true } },
          { $lookup: { from: 'products', localField: 'variant.productId', foreignField: '_id', as: 'product' } },
          { $unwind: { path: '$product', preserveNullAndEmptyArrays: true } },
          { $group: { _id: '$product.categoryId', total: { $sum: '$lineTotal' }, quantity: { $sum: '$quantity' } } },
          { $sort: { total: -1 } },
        ]),
        SaleItem.aggregate([
          { $lookup: { from: 'sales', localField: 'saleId', foreignField: '_id', as: 'sale' } },
          { $unwind: '$sale' },
          {
            $match: {
              'sale.date': { $gte: s.from, $lte: s.to },
              ...(s.branchIds ? { 'sale.branchId': { $in: s.branchIds.map(oid) } } : {}),
            },
          },
          { $lookup: { from: 'productvariants', localField: 'variantId', foreignField: '_id', as: 'variant' } },
          { $unwind: { path: '$variant', preserveNullAndEmptyArrays: true } },
          { $group: { _id: '$variant.productId', name: { $first: '$productName' }, quantity: { $sum: '$quantity' }, total: { $sum: '$lineTotal' } } },
          { $sort: { quantity: -1 } },
          { $limit: 10 },
        ]),
        (async () => {
          const sold = await SaleItem.aggregate([
            { $lookup: { from: 'productvariants', localField: 'variantId', foreignField: '_id', as: 'variant' } },
            { $unwind: { path: '$variant', preserveNullAndEmptyArrays: true } },
            { $group: { _id: '$variant.productId', quantity: { $sum: '$quantity' } } },
          ]);
          const soldMap = new Map(sold.map((x) => [String(x._id), x.quantity]));
          const all = await Product.find({ status: 'active' }).select('name').lean();
          return all
            .map((p) => ({ productId: String(p._id), name: p.name, quantity: soldMap.get(String(p._id)) ?? 0 }))
            .sort((a, b) => a.quantity - b.quantity)
            .slice(0, 10);
        })(),
        (async () => {
          const { Expense, ExpenseCategory } = await import('../accounting/finance.model.js');
          const grouped = await Expense.aggregate([
            { $match: { ...s.match, status: 'approved' } },
            { $group: { _id: '$categoryId', total: { $sum: '$amount' } } },
            { $sort: { total: -1 } },
          ]);
          const cats = await ExpenseCategory.find().lean();
          const cMap = new Map(cats.map((c) => [String(c._id), c.name]));
          return grouped.map((g) => ({ name: cMap.get(String(g._id)) ?? 'أخرى', total: g.total }));
        })(),
        (async () => {
          const { JournalEntry } = await import('../accounting/accounting.model.js');
          const rows = await JournalEntry.aggregate([
            {
              $match: {
                date: { $gte: s.from, $lte: s.to },
                ...(s.branchIds ? { branchId: { $in: s.branchIds.map(oid) } } : {}),
              },
            },
            { $unwind: '$lines' },
            {
              $group: {
                _id: {
                  month: { $dateToString: { format: '%Y-%m', date: '$date' } },
                  accountCode: '$lines.accountCode',
                },
                debit: { $sum: '$lines.debit' },
                credit: { $sum: '$lines.credit' },
              },
            },
          ]);
          const byMonth = new Map<string, { month: string; revenue: number; cogs: number; expenses: number; netProfit: number }>();
          for (const row of rows) {
            const entry = byMonth.get(row._id.month) ?? { month: row._id.month, revenue: 0, cogs: 0, expenses: 0, netProfit: 0 };
            const code: string = row._id.accountCode;
            if (code.startsWith('4')) entry.revenue += row.credit - row.debit;
            else if (code === '5000') entry.cogs += row.debit - row.credit;
            else if (code.startsWith('5')) entry.expenses += row.debit - row.credit;
            byMonth.set(row._id.month, entry);
          }
          return [...byMonth.values()]
            .map((e) => ({ ...e, netProfit: e.revenue - e.cogs - e.expenses }))
            .sort((a, b) => a.month.localeCompare(b.month));
        })(),
        Branch.find().lean(),
        Category.find().lean(),
      ]);

    const branchName = new Map(branches.map((b) => [String(b._id), b.name]));
    const categoryName = new Map(categories.map((c) => [String(c._id), c.name]));
    res.json({
      success: true,
      data: {
        dailySales: daily.map((d) => ({ day: d._id, total: d.total, count: d.count })),
        monthlySales: monthly.map((d) => ({ month: d._id, total: d.total, count: d.count })),
        branchSales: byBranch.map((b) => ({
          branchId: String(b._id),
          name: branchName.get(String(b._id)) ?? 'فرع',
          total: b.total,
          count: b.count,
          averageInvoice: b.count ? Math.round(b.total / b.count) : 0,
        })),
        categorySales: byCategory.map((c) => ({
          name: categoryName.get(String(c._id)) ?? 'بدون تصنيف',
          total: c.total,
          quantity: c.quantity,
        })),
        topProducts: topProducts.map((p) => ({ productId: String(p._id), name: p.name, quantity: p.quantity, total: p.total })),
        slowProducts,
        expensesByCategory,
        profitTrend,
      },
    });
  }),
);

/* ---------------- Branch analytics ---------------- */
analyticsRouter.get(
  '/branches',
  asyncHandler(async (req, res) => {
    const s = scope(req);
    const branches = await Branch.find(s.branchIds ? { _id: { $in: s.branchIds } } : {}).lean();
    const data = await Promise.all(
      branches.map(async (branch) => {
        const branchMatch = { ...s.match, branchId: branch._id };
        const [salesAgg, returnsTotal, inventoryRows, variants, income] = await Promise.all([
          Sale.aggregate([
            { $match: branchMatch },
            { $group: { _id: null, total: { $sum: '$total' }, count: { $sum: 1 } } },
          ]),
          sumBy(Return as never, branchMatch, 'totalRefund'),
          Inventory.find({ branchId: branch._id }).lean(),
          ProductVariant.find().lean(),
          incomeStatement({ branchId: String(branch._id), from: s.from, to: s.to }),
        ]);
        const cost = new Map(variants.map((v) => [String(v._id), v.avgCost || v.purchasePrice || 0]));
        const stockValue = inventoryRows.reduce(
          (sum, r) => sum + r.quantity * (cost.get(String(r.variantId)) ?? 0),
          0,
        );
        const total = salesAgg[0]?.total ?? 0;
        const count = salesAgg[0]?.count ?? 0;
        return {
          branchId: String(branch._id),
          name: branch.name,
          code: branch.code,
          sales: total,
          invoices: count,
          averageInvoice: count ? Math.round(total / count) : 0,
          returns: returnsTotal,
          netSales: total - returnsTotal,
          netProfit: income.netProfit,
          stockUnits: inventoryRows.reduce((sum, r) => sum + r.quantity, 0),
          stockValue,
        };
      }),
    );
    res.json({ success: true, data });
  }),
);

/* ---------------- Sales report ---------------- */
async function salesReport(req: Request) {
  const s = scope(req);
  const match: Record<string, unknown> = { ...s.match };
  const q = parseQuery(req, { ...paginationQuery(100, 50), branchId: objectIdQuery.optional(), from: dateQuery, to: dateQuery, cashierId: objectIdQuery.optional(), customerId: objectIdQuery.optional(), productId: objectIdQuery.optional(), categoryId: objectIdQuery.optional(), paymentStatus: z.enum(['paid', 'partial', 'unpaid']).optional(), method: z.enum(['cash', 'bank', 'card']).optional() });
  if (q.cashierId) match.cashierId = oid(q.cashierId);
  if (q.paymentStatus) match.paymentStatus = q.paymentStatus;
  if (q.customerId) match.customerId = oid(q.customerId);

  if (q.productId || q.categoryId) {
    const itemMatch: Record<string, unknown> = {};
    if (q.productId) {
      const variants = await ProductVariant.find({ productId: q.productId }).select('_id').lean();
      itemMatch.variantId = { $in: variants.map((v) => v._id) };
    }
    if (q.categoryId) {
      const products = await Product.find({ categoryId: q.categoryId }).select('_id').lean();
      const variants = await ProductVariant.find({ productId: { $in: products.map((p) => p._id) } }).select('_id').lean();
      itemMatch.variantId = { $in: variants.map((v) => v._id) };
    }
    const saleIds = await SaleItem.distinct('saleId', itemMatch);
    match._id = { $in: saleIds };
  }
  if (q.method) {
    const paymentSaleIds = await Payment.distinct('saleId', {
      method: q.method,
      type: 'sale',
      date: { $gte: s.from, $lte: s.to },
    });
    match._id = { $in: paymentSaleIds.filter(Boolean) };
  }

  const { page, limit } = q;
  const [rows, total, agg, returnsTotal, byMethod] = await Promise.all([
    Sale.find(match).sort({ date: -1 }).skip((page - 1) * limit).limit(limit).lean(),
    Sale.countDocuments(match),
    Sale.aggregate([
      { $match: match },
      {
        $group: {
          _id: null,
          subtotal: { $sum: '$subtotal' },
          discounts: { $sum: '$discountTotal' },
          total: { $sum: '$total' },
          paid: { $sum: '$paidAmount' },
          remaining: { $sum: '$remainingAmount' },
          count: { $sum: 1 },
        },
      },
    ]),
    sumBy(Return as never, s.match, 'totalRefund'),
    Payment.aggregate([
      { $match: { ...s.match, type: { $in: ['sale', 'customerDebt', 'shipping'] } } },
      { $group: { _id: '$method', total: { $sum: '$amount' }, count: { $sum: 1 } } },
    ]),
  ]);
  const branches = await Branch.find().lean();
  const users = await User.find().select('name username').lean();
  const bMap = new Map(branches.map((b) => [String(b._id), b.name]));
  const uMap = new Map(users.map((u) => [String(u._id), u.name]));
  const gross = agg[0]?.total ?? 0;
  return {
    rows: rows.map((r) => ({
      id: String(r._id),
      number: r.number,
      date: r.date,
      branchName: bMap.get(String(r.branchId)) ?? '',
      cashierName: uMap.get(String(r.cashierId)) ?? '',
      subtotal: r.subtotal,
      discountTotal: r.discountTotal,
      total: r.total,
      paidAmount: r.paidAmount,
      remainingAmount: r.remainingAmount,
      paymentStatus: r.paymentStatus,
    })),
    pagination: { page, limit, total },
    totals: {
      subtotal: agg[0]?.subtotal ?? 0,
      discounts: agg[0]?.discounts ?? 0,
      grossSales: gross,
      returns: returnsTotal,
      netSales: gross - returnsTotal,
      paid: agg[0]?.paid ?? 0,
      remaining: agg[0]?.remaining ?? 0,
      count: agg[0]?.count ?? 0,
    },
    byMethod: byMethod.map((m) => ({ method: m._id, total: m.total, count: m.count })),
  };
}
analyticsRouter.get(
  '/reports/sales',
  asyncHandler(async (req, res) => {
    res.json({ success: true, data: await salesReport(req) });
  }),
);

/* ---------------- Inventory report ---------------- */
analyticsRouter.get(
  '/reports/inventory',
  asyncHandler(async (req, res) => {
    const s = scope(req);
    const { page, limit } = parseQuery(req, { ...paginationQuery(100, 50), branchId: objectIdQuery.optional(), from: dateQuery, to: dateQuery });
    const filter = s.branchIds ? { branchId: { $in: s.branchIds } } : {};
    const [rows, total, allRows, variants, products, branches, movements] = await Promise.all([
      Inventory.find(filter).skip((page - 1) * limit).limit(limit).lean(),
      Inventory.countDocuments(filter),
      Inventory.find(filter).lean(),
      ProductVariant.find().lean(),
      Product.find().lean(),
      Branch.find().lean(),
      StockMovement.aggregate([
        { $match: s.match },
        { $group: { _id: '$type', delta: { $sum: '$delta' }, count: { $sum: 1 } } },
      ]),
    ]);
    const vMap = new Map(variants.map((v) => [String(v._id), v]));
    const pMap = new Map(products.map((p) => [String(p._id), p]));
    const bMap = new Map(branches.map((b) => [String(b._id), b.name]));
    const enrich = (r: (typeof rows)[number]) => {
      const variant = vMap.get(String(r.variantId));
      const product = variant ? pMap.get(String(variant.productId)) : undefined;
      const avgCost = variant?.avgCost || variant?.purchasePrice || 0;
      return {
        productName: product?.name ?? '',
        color: variant?.color ?? '',
        size: variant?.size ?? '',
        barcode: variant?.barcode ?? '',
        branchName: bMap.get(String(r.branchId)) ?? '',
        quantity: r.quantity,
        reservedQuantity: r.reservedQuantity,
        available: r.quantity - r.reservedQuantity,
        avgCost,
        stockValue: r.quantity * avgCost,
        minStockLevel: product?.minStockLevel ?? 0,
        status:
          r.quantity === 0 ? 'out' : product && product.minStockLevel > 0 && r.quantity <= product.minStockLevel ? 'low' : 'ok',
      };
    };
    const enrichedAll = allRows.map(enrich);
    res.json({
      success: true,
      data: {
        rows: rows.map(enrich),
        pagination: { page, limit, total },
        totals: {
          stockValue: enrichedAll.reduce((sum, r) => sum + r.stockValue, 0),
          units: enrichedAll.reduce((sum, r) => sum + r.quantity, 0),
          reservedUnits: enrichedAll.reduce((sum, r) => sum + r.reservedQuantity, 0),
          lowStock: enrichedAll.filter((r) => r.status === 'low').length,
          outOfStock: enrichedAll.filter((r) => r.status === 'out').length,
        },
        movements: movements.map((m) => ({ type: m._id, netDelta: m.delta, count: m.count })),
        note: 'المقارنة بالفعلي تتم عبر الجرد (Stocktake) في صفحة المخزون؛ المحجوز لطلبات الشحن معروض منفصلًا',
      },
    });
  }),
);

/* ---------------- Customers & suppliers report ---------------- */
analyticsRouter.get(
  '/reports/parties',
  asyncHandler(async (req, res) => {
    const s = scope(req);
    const [topCustomers, debtors, supplierPurchases, supplierDebtors, aging] = await Promise.all([
      Sale.aggregate([
        { $match: { ...s.match, customerId: { $ne: null } } },
        { $group: { _id: '$customerId', total: { $sum: '$total' }, count: { $sum: 1 } } },
        { $sort: { total: -1 } },
        { $limit: 10 },
      ]),
      Customer.find({ balance: { $gt: 0 } }).sort({ balance: -1 }).limit(50).lean(),
      Purchase.aggregate([
        { $match: { ...s.match, status: 'completed' } },
        { $group: { _id: '$supplierId', total: { $sum: '$total' }, count: { $sum: 1 } } },
        { $sort: { total: -1 } },
        { $limit: 10 },
      ]),
      Supplier.find({ balance: { $gt: 0 } }).sort({ balance: -1 }).limit(50).lean(),
      Sale.aggregate([
        { $match: { remainingAmount: { $gt: 0 }, ...(s.branchIds ? { branchId: { $in: s.branchIds.map(oid) } } : {}) } },
        {
          $group: {
            _id: {
              $cond: [
                { $gte: ['$date', new Date(Date.now() - 30 * 86400000)] },
                '0-30 يوم',
                {
                  $cond: [
                    { $gte: ['$date', new Date(Date.now() - 60 * 86400000)] },
                    '31-60 يوم',
                    { $cond: [{ $gte: ['$date', new Date(Date.now() - 90 * 86400000)] }, '61-90 يوم', 'أكثر من 90 يوم'] },
                  ],
                },
              ],
            },
            total: { $sum: '$remainingAmount' },
            count: { $sum: 1 },
          },
        },
      ]),
    ]);
    const customers = await Customer.find().select('name').lean();
    const suppliers = await Supplier.find().select('name').lean();
    const cMap = new Map(customers.map((c) => [String(c._id), c.name]));
    const sMap = new Map(suppliers.map((x) => [String(x._id), x.name]));
    res.json({
      success: true,
      data: {
        topCustomers: topCustomers.map((c) => ({
          customerId: String(c._id),
          name: cMap.get(String(c._id)) ?? '',
          total: c.total,
          invoices: c.count,
        })),
        customerDebtors: debtors.map((c) => ({ id: String(c._id), name: c.name, phone: c.phone, balance: c.balance })),
        debtAging: aging.map((a) => ({ bucket: a._id, total: a.total, invoices: a.count })),
        agingNote: 'أعمار الديون محسوبة من تاريخ الفاتورة (لا تواريخ استحقاق منفصلة في النظام)',
        topSuppliers: supplierPurchases.map((x) => ({
          supplierId: String(x._id),
          name: sMap.get(String(x._id)) ?? '',
          total: x.total,
          invoices: x.count,
        })),
        supplierDebtors: supplierDebtors.map((x) => ({ id: String(x._id), name: x.name, balance: x.balance })),
      },
    });
  }),
);

/* ---------------- Cashiers & shifts report ---------------- */
analyticsRouter.get(
  '/reports/cashiers',
  asyncHandler(async (req, res) => {
    const s = scope(req);
    const [byCashier, discounts, returnsByCashier, paymentsByCashier, registers, users, branches] = await Promise.all([
      Sale.aggregate([
        { $match: s.match },
        {
          $group: {
            _id: '$cashierId',
            total: { $sum: '$total' },
            count: { $sum: 1 },
            discounts: { $sum: '$discountTotal' },
          },
        },
        { $sort: { total: -1 } },
      ]),
      Sale.aggregate([
        { $match: { ...s.match, discountTotal: { $gt: 0 } } },
        { $group: { _id: '$cashierId', count: { $sum: 1 } } },
      ]),
      Return.aggregate([
        { $match: s.match },
        { $group: { _id: '$userId', total: { $sum: '$totalRefund' }, count: { $sum: 1 } } },
      ]),
      Payment.aggregate([
        { $match: { ...s.match, type: { $in: ['sale', 'customerDebt', 'shipping'] } } },
        { $group: { _id: { userId: '$userId', method: '$method' }, total: { $sum: '$amount' } } },
      ]),
      CashRegister.find(s.branchIds ? { branchId: { $in: s.branchIds } } : {})
        .sort({ openedAt: -1 })
        .limit(100)
        .lean(),
      User.find().select('name username').lean(),
      Branch.find().lean(),
    ]);
    const uMap = new Map(users.map((u) => [String(u._id), u.name]));
    const bMap = new Map(branches.map((b) => [String(b._id), b.name]));
    const discountCount = new Map(discounts.map((d) => [String(d._id), d.count]));
    const returnMap = new Map(returnsByCashier.map((r) => [String(r._id), r]));
    const methodMap = new Map<string, Record<string, number>>();
    for (const p of paymentsByCashier) {
      const key = String(p._id.userId);
      methodMap.set(key, { ...(methodMap.get(key) ?? {}), [p._id.method]: p.total });
    }
    res.json({
      success: true,
      data: {
        cashiers: byCashier.map((c) => ({
          cashierId: String(c._id),
          name: uMap.get(String(c._id)) ?? '',
          sales: c.total,
          invoices: c.count,
          averageInvoice: c.count ? Math.round(c.total / c.count) : 0,
          discounts: c.discounts,
          discountInvoices: discountCount.get(String(c._id)) ?? 0,
          returns: returnMap.get(String(c._id))?.total ?? 0,
          returnsCount: returnMap.get(String(c._id))?.count ?? 0,
          byMethod: methodMap.get(String(c._id)) ?? {},
        })),
        registers: registers.map((r) => ({
          id: String(r._id),
          cashierName: uMap.get(String(r.userId)) ?? '',
          branchName: bMap.get(String(r.branchId)) ?? '',
          status: r.status,
          openedAt: r.openedAt,
          closedAt: r.closedAt,
          openingCash: r.openingCash,
          expectedCash: r.expectedCash,
          countedCash: r.countedCash,
          difference: r.difference,
          differenceReason: r.differenceReason,
          salesCount: r.salesCount,
          salesTotal: r.salesTotal,
        })),
      },
    });
  }),
);

/* ---------------- Excel export ---------------- */
analyticsRouter.get(
  '/export/:report.xlsx',
  asyncHandler(async (req, res) => {
    const report = req.params.report;
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('Report');
    const money = (v: number) => v / 100;

    if (report === 'sales') {
      const data = await salesReport({ ...req, query: { ...req.query, page: '1', limit: '100' } } as unknown as Request);
      sheet.columns = [
        { header: 'رقم الفاتورة', key: 'number', width: 22 },
        { header: 'التاريخ', key: 'date', width: 14 },
        { header: 'الفرع', key: 'branch', width: 16 },
        { header: 'الكاشير', key: 'cashier', width: 16 },
        { header: 'المجموع الفرعي', key: 'subtotal', width: 14 },
        { header: 'الخصم', key: 'discount', width: 12 },
        { header: 'الإجمالي', key: 'total', width: 14 },
        { header: 'المدفوع', key: 'paid', width: 14 },
        { header: 'المتبقي', key: 'remaining', width: 14 },
      ];
      for (const row of data.rows) {
        sheet.addRow({
          number: row.number,
          date: new Date(row.date).toISOString().slice(0, 10),
          branch: row.branchName,
          cashier: row.cashierName,
          subtotal: money(row.subtotal),
          discount: money(row.discountTotal),
          total: money(row.total),
          paid: money(row.paidAmount),
          remaining: money(row.remainingAmount),
        });
      }
      sheet.addRow({ number: 'الإجمالي', total: money(data.totals.grossSales), discount: money(data.totals.discounts) });
      sheet.addRow({ number: 'المرتجعات', total: money(data.totals.returns) });
      sheet.addRow({ number: 'صافي المبيعات', total: money(data.totals.netSales) });
    } else if (report === 'inventory') {
      const s = scope(req);
      const [rows, variants, products, branches] = await Promise.all([
        Inventory.find(s.branchIds ? { branchId: { $in: s.branchIds } } : {}).limit(5000).lean(),
        ProductVariant.find().lean(),
        Product.find().lean(),
        Branch.find().lean(),
      ]);
      const vMap = new Map(variants.map((v) => [String(v._id), v]));
      const pMap = new Map(products.map((p) => [String(p._id), p]));
      const bMap = new Map(branches.map((b) => [String(b._id), b.name]));
      sheet.columns = [
        { header: 'المنتج', key: 'product', width: 24 },
        { header: 'اللون/المقاس', key: 'variant', width: 16 },
        { header: 'الباركود', key: 'barcode', width: 18 },
        { header: 'الفرع', key: 'branch', width: 16 },
        { header: 'الكمية', key: 'quantity', width: 10 },
        { header: 'المحجوز', key: 'reserved', width: 10 },
        { header: 'متوسط التكلفة', key: 'avgCost', width: 14 },
        { header: 'قيمة المخزون', key: 'value', width: 14 },
      ];
      for (const row of rows) {
        const variant = vMap.get(String(row.variantId));
        const product = variant ? pMap.get(String(variant.productId)) : undefined;
        const avgCost = variant?.avgCost || variant?.purchasePrice || 0;
        sheet.addRow({
          product: product?.name ?? '',
          variant: `${variant?.color ?? ''}/${variant?.size ?? ''}`,
          barcode: variant?.barcode ?? '',
          branch: bMap.get(String(row.branchId)) ?? '',
          quantity: row.quantity,
          reserved: row.reservedQuantity,
          avgCost: money(avgCost),
          value: money(row.quantity * avgCost),
        });
      }
    } else {
      throw ApiError.notFound('تقرير غير معروف للتصدير');
    }


    // ---- Workbook styling: RTL, title, styled header, banded rows, totals ----
    sheet.views = [{ rightToLeft: true, state: 'frozen', ySplit: 2 }];
    sheet.insertRow(1, [`تقرير ${report === 'sales' ? 'المبيعات' : 'المخزون'} — ${new Date().toLocaleDateString('ar-PS')}`]);
    sheet.mergeCells(1, 1, 1, sheet.columns.length);
    const title = sheet.getRow(1);
    title.font = { bold: true, size: 14, color: { argb: 'FFFFFFFF' } };
    title.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E3A5F' } };
    title.alignment = { horizontal: 'center', vertical: 'middle' };
    title.height = 28;
    const header = sheet.getRow(2);
    header.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    header.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF2563EB' } };
    header.alignment = { horizontal: 'center', vertical: 'middle' };
    header.height = 22;
    sheet.autoFilter = { from: { row: 2, column: 1 }, to: { row: 2, column: sheet.columns.length } };
    sheet.eachRow((row, rowNumber) => {
      if (rowNumber <= 2) return;
      const isTotal = ['الإجمالي', 'المرتجعات', 'صافي المبيعات'].includes(String(row.getCell(1).value ?? ''));
      row.eachCell((cell) => {
        cell.alignment = { horizontal: 'center', vertical: 'middle' };
        cell.border = { top: { style: 'thin', color: { argb: 'FFCBD5E1' } }, bottom: { style: 'thin', color: { argb: 'FFCBD5E1' } }, left: { style: 'thin', color: { argb: 'FFCBD5E1' } }, right: { style: 'thin', color: { argb: 'FFCBD5E1' } } };
        if (typeof cell.value === 'number') cell.numFmt = '#,##0.00';
        if (isTotal) { cell.font = { bold: true }; cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFDBEAFE' } }; }
        else if (rowNumber % 2 === 0) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF1F5F9' } };
      });
    });
    sheet.pageSetup = { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0, paperSize: 9 };
    sheet.pageSetup.printTitlesRow = '1:2';

    const buffer = await workbook.xlsx.writeBuffer();
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${report}-report.xlsx"`);
    res.send(Buffer.from(buffer));
  }),
);
