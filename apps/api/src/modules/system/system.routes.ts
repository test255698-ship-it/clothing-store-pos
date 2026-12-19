import { Router } from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';
import { asyncHandler } from '../../common/async-handler.js';
import { ApiError } from '../../common/errors.js';
import { requireAuth, requirePermission } from '../../common/middleware/auth.js';
import { ACC, JournalEntry } from '../accounting/accounting.model.js';
import { accountBalances } from '../accounting/reports.service.js';
import { writeAudit } from '../audit/audit.model.js';
import { Inventory } from '../inventory/inventory.model.js';
import { ProductVariant } from '../products/product.model.js';
import { Purchase } from '../purchases/purchase.model.js';
import { Customer, Sale, SaleItem } from '../sales/sale.model.js';
import { Supplier } from '../suppliers/supplier.model.js';
import { createBackupFile, restoreBackupToTestDatabase } from './backup.service.js';
import { Backup, Settings } from './system.model.js';

export const systemRouter = Router();

async function getSettings() {
  const existing = await Settings.findOne({ key: 'store' }).lean();
  if (existing) return existing;
  const created = await Settings.create({ key: 'store' });
  return created.toObject();
}

function serializeSettings(s: Record<string, unknown>) {
  return {
    storeName: s.storeName,
    logoUrl: s.logoUrl,
    phone: s.phone,
    address: s.address,
    currency: s.currency,
    currencySymbol: s.currencySymbol,
    taxEnabled: s.taxEnabled,
    taxPercent: s.taxPercent,
    invoiceFooter: s.invoiceFooter,
    receiptWidthMm: s.receiptWidthMm,
    labelSize: s.labelSize,
    lowStockAlertsEnabled: s.lowStockAlertsEnabled,
    backupIntervalHours: s.backupIntervalHours,
  };
}

/** Public store identity for receipts/reports (no sensitive data). */
systemRouter.get(
  '/settings/public',
  asyncHandler(async (_req, res) => {
    const s = await getSettings();
    res.json({
      success: true,
      data: {
        storeName: s.storeName,
        logoUrl: s.logoUrl,
        phone: s.phone,
        address: s.address,
        currencySymbol: s.currencySymbol,
        invoiceFooter: s.invoiceFooter,
        receiptWidthMm: s.receiptWidthMm,
      },
    });
  }),
);

systemRouter.use(requireAuth);

systemRouter.get(
  '/settings',
  requirePermission('settings.manage'),
  asyncHandler(async (_req, res) => {
    res.json({ success: true, data: serializeSettings(await getSettings() as never) });
  }),
);

systemRouter.put(
  '/settings',
  requirePermission('settings.manage'),
  asyncHandler(async (req, res) => {
    const input = z
      .object({
        storeName: z.string().trim().min(2).max(100).optional(),
        logoUrl: z.string().trim().max(500).optional(),
        phone: z.string().trim().max(30).optional(),
        address: z.string().trim().max(300).optional(),
        currency: z.string().trim().min(3).max(3).optional(),
        currencySymbol: z.string().trim().min(1).max(5).optional(),
        taxEnabled: z.boolean().optional(),
        taxPercent: z.number().min(0).max(100).optional(),
        invoiceFooter: z.string().trim().max(200).optional(),
        receiptWidthMm: z.union([z.literal(58), z.literal(80)]).optional(),
        labelSize: z.enum(['50x30', '40x30', '58x40']).optional(),
        lowStockAlertsEnabled: z.boolean().optional(),
        backupIntervalHours: z.number().int().min(0).max(720).optional(),
      })
      .parse(req.body);
    await getSettings();
    const updated = await Settings.findOneAndUpdate(
      { key: 'store' },
      { ...input, updatedBy: req.user!.id },
      { new: true },
    ).lean();
    await writeAudit({
      userId: req.user!.id,
      action: 'settings.update',
      entityType: 'Settings',
      entityId: 'store',
      details: input as Record<string, unknown>,
      ip: req.ip ?? '',
    });
    res.json({ success: true, data: serializeSettings(updated as never) });
  }),
);

/* ---------------- Backups ---------------- */
systemRouter.get(
  '/backups',
  requirePermission('settings.manage'),
  asyncHandler(async (_req, res) => {
    const backups = await Backup.find().sort({ createdAt: -1 }).limit(50).lean();
    res.json({
      success: true,
      data: backups.map((b) => ({
        id: String(b._id),
        fileName: b.fileName,
        sizeBytes: b.sizeBytes,
        collections: b.collections,
        documents: b.documents,
        status: b.status,
        createdAt: b.createdAt,
      })),
    });
  }),
);

systemRouter.post(
  '/backups',
  requirePermission('settings.manage'),
  asyncHandler(async (req, res) => {
    const result = await createBackupFile();
    const record = await Backup.create({ ...result, createdBy: req.user!.id });
    await writeAudit({
      userId: req.user!.id,
      action: 'backup.create',
      entityType: 'Backup',
      entityId: String(record._id),
      details: result,
      ip: req.ip ?? '',
    });
    res.status(201).json({ success: true, data: { id: String(record._id), ...result } });
  }),
);

systemRouter.post(
  '/backups/:id/restore-test',
  requirePermission('settings.manage'),
  asyncHandler(async (req, res) => {
    if (!req.user!.isSuperAdmin) throw ApiError.forbidden('الاستعادة للمدير الرئيسي فقط');
    const { targetDatabase } = z
      .object({ targetDatabase: z.string().trim().min(3).max(60) })
      .parse(req.body);
    const backup = await Backup.findById(req.params.id).lean();
    if (!backup) throw ApiError.notFound('النسخة غير موجودة');
    const result = await restoreBackupToTestDatabase(backup.fileName, targetDatabase);
    await writeAudit({
      userId: req.user!.id,
      action: 'backup.restore-test',
      entityType: 'Backup',
      entityId: String(backup._id),
      details: { targetDatabase, ...result },
      ip: req.ip ?? '',
    });
    res.json({ success: true, data: { targetDatabase, ...result } });
  }),
);

/* ---------------- Data integrity audit ---------------- */
systemRouter.get(
  '/integrity',
  requirePermission('settings.manage'),
  asyncHandler(async (_req, res) => {
    const [journals, balances, customers, suppliers, inventoryRows, variants, saleNumbers, purchaseNumbers, orphanItems, negativeStock] =
      await Promise.all([
        JournalEntry.find().select('number lines').lean(),
        accountBalances({}),
        Customer.find().select('balance').lean(),
        Supplier.find().select('balance').lean(),
        Inventory.find().lean(),
        ProductVariant.find().lean(),
        Sale.aggregate([{ $group: { _id: '$number', count: { $sum: 1 } } }, { $match: { count: { $gt: 1 } } }]),
        Purchase.aggregate([{ $group: { _id: '$number', count: { $sum: 1 } } }, { $match: { count: { $gt: 1 } } }]),
        SaleItem.aggregate([
          { $lookup: { from: 'sales', localField: 'saleId', foreignField: '_id', as: 'sale' } },
          { $match: { sale: { $size: 0 } } },
          { $count: 'count' },
        ]),
        Inventory.countDocuments({ quantity: { $lt: 0 } }),
      ]);
    const unbalanced = journals.filter(
      (j) => j.lines.reduce((s, l) => s + l.debit, 0) !== j.lines.reduce((s, l) => s + l.credit, 0),
    );
    const byCode = new Map(balances.map((b) => [b.code, b.balance]));
    const customerSubledger = customers.reduce((s, c) => s + c.balance, 0);
    const supplierSubledger = suppliers.reduce((s, x) => s + x.balance, 0);
    const variantCost = new Map(variants.map((v) => [String(v._id), v.avgCost || v.purchasePrice || 0]));
    const stockValue = inventoryRows.reduce(
      (s, r) => s + r.quantity * (variantCost.get(String(r.variantId)) ?? 0),
      0,
    );
    const inventoryDifference = (byCode.get(ACC.INVENTORY) ?? 0) - stockValue;
    res.json({
      success: true,
      data: {
        generatedAt: new Date().toISOString(),
        journalsChecked: journals.length,
        unbalancedJournals: unbalanced.map((j) => j.number),
        receivablesDifference: (byCode.get(ACC.RECEIVABLES) ?? 0) - customerSubledger,
        payablesDifference: (byCode.get(ACC.PAYABLES) ?? 0) - supplierSubledger,
        inventoryDifference,
        inventoryDifferenceNote:
          inventoryDifference === 0
            ? 'حساب المخزون مطابق لقيمة المخزون بمتوسط التكلفة'
            : 'فرق محتمل المصدر: مخزون افتتاحي/تسويات قبل تفعيل القيود أو تقريب متوسط التكلفة — يُعالج بقيد تسوية موثق بعد الجرد، لا بتعديل أرصدة',
        cashBalance: byCode.get(ACC.CASH) ?? 0,
        bankBalance: byCode.get(ACC.BANK) ?? 0,
        duplicateSaleNumbers: saleNumbers.map((x) => x._id),
        duplicatePurchaseNumbers: purchaseNumbers.map((x) => x._id),
        orphanSaleItems: orphanItems[0]?.count ?? 0,
        negativeStockRows: negativeStock,
        healthy:
          unbalanced.length === 0 &&
          saleNumbers.length === 0 &&
          purchaseNumbers.length === 0 &&
          (orphanItems[0]?.count ?? 0) === 0 &&
          negativeStock === 0,
      },
    });
  }),
);

export { mongoose };
