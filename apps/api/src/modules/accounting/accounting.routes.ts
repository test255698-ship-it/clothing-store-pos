import { dateQuery, objectIdQuery, parseQuery, parseQueryLoose } from '../../common/query.js';
import { Router, type Request } from 'express';
import mongoose, { isValidObjectId } from 'mongoose';
import { z } from 'zod';
import { asyncHandler } from '../../common/async-handler.js';
import { canAccessBranch, hasPermission } from '../../common/auth-context.js';
import { ApiError } from '../../common/errors.js';
import { requireAuth, requirePermission, scopedBranchIds } from '../../common/middleware/auth.js';
import { writeAudit } from '../audit/audit.model.js';
import { Inventory } from '../inventory/inventory.model.js';
import { ProductVariant, nextSequence } from '../products/product.model.js';
import { Customer } from '../sales/sale.model.js';
import { Supplier } from '../suppliers/supplier.model.js';
import { ACC, Account, JournalEntry } from './accounting.model.js';
import { CashAccount, Expense, ExpenseCategory } from './finance.model.js';
import { ensureChartOfAccounts, postJournal } from './journal.service.js';
import {
  accountBalances,
  balanceSheet,
  cashFlow,
  generalLedger,
  incomeStatement,
  trialBalance,
  type ReportFilter,
} from './reports.service.js';

export const accountingRouter = Router();
accountingRouter.use(requireAuth);

const objectId = z.string().refine(isValidObjectId, 'معرّف غير صالح');

function reportFilter(req: Request): ReportFilter {
  const q = parseQueryLoose(req, { branchId: objectIdQuery.optional(), from: dateQuery, to: dateQuery });
  const branchId = q.branchId ?? null;
  scopedBranchIds(req.user!, branchId);
  return {
    branchId,
    from: q.from ? new Date(q.from) : null,
    to: q.to ? new Date(q.to) : null,
  };
}

/* ---------------- Chart of accounts ---------------- */
accountingRouter.get(
  '/accounts',
  requirePermission('accounting.view'),
  asyncHandler(async (req, res) => {
    await ensureChartOfAccounts();
    const balances = await accountBalances(reportFilter(req));
    const accounts = await Account.find().sort({ code: 1 }).lean();
    const balanceMap = new Map(balances.map((b) => [b.code, b]));
    res.json({
      success: true,
      data: accounts.map((a) => ({
        id: String(a._id),
        code: a.code,
        name: a.name,
        type: a.type,
        parentCode: a.parentCode ?? null,
        isSystem: a.isSystem,
        isActive: a.isActive,
        balance: balanceMap.get(a.code)?.balance ?? 0,
      })),
    });
  }),
);

accountingRouter.post(
  '/accounts',
  requirePermission('accounting.manage'),
  asyncHandler(async (req, res) => {
    const input = z
      .object({
        code: z.string().trim().min(3).max(12),
        name: z.string().trim().min(2),
        type: z.enum(['asset', 'liability', 'equity', 'revenue', 'expense']),
        parentCode: z.string().trim().nullable().optional(),
      })
      .parse(req.body);
    if (await Account.findOne({ code: input.code }).lean()) {
      throw ApiError.conflict('رمز الحساب مستخدم مسبقًا');
    }
    if (input.parentCode && !(await Account.findOne({ code: input.parentCode }).lean())) {
      throw ApiError.badRequest('الحساب الأب غير موجود');
    }
    const account = await Account.create({ ...input, isSystem: false });
    await writeAudit({ userId: req.user!.id, action: 'account.create', entityType: 'Account', entityId: String(account._id), ip: req.ip ?? '' });
    res.status(201).json({ success: true, data: { id: String(account._id), code: account.code, name: account.name } });
  }),
);

accountingRouter.put(
  '/accounts/:id',
  requirePermission('accounting.manage'),
  asyncHandler(async (req, res) => {
    const input = z.object({ name: z.string().trim().min(2).optional(), isActive: z.boolean().optional() }).parse(req.body);
    const account = await Account.findByIdAndUpdate(req.params.id, input, { new: true }).lean();
    if (!account) throw ApiError.notFound('الحساب غير موجود');
    res.json({ success: true, data: { id: String(account._id), name: account.name, isActive: account.isActive } });
  }),
);

accountingRouter.delete(
  '/accounts/:id',
  requirePermission('accounting.manage'),
  asyncHandler(async (req, res) => {
    const account = await Account.findById(req.params.id).lean();
    if (!account) throw ApiError.notFound('الحساب غير موجود');
    if (account.isSystem) throw ApiError.conflict('لا يمكن حذف حساب نظامي');
    const used = await JournalEntry.exists({ 'lines.accountCode': account.code });
    if (used) throw ApiError.conflict('لا يمكن حذف حساب مستخدم في قيود سابقة — عطّله بدلًا من ذلك');
    await Account.deleteOne({ _id: account._id });
    await writeAudit({ userId: req.user!.id, action: 'account.delete', entityType: 'Account', entityId: String(account._id), ip: req.ip ?? '' });
    res.json({ success: true, data: { deleted: true } });
  }),
);

/* ---------------- Journal entries ---------------- */
accountingRouter.get(
  '/journal',
  requirePermission('accounting.view'),
  asyncHandler(async (req, res) => {
    const filter = reportFilter(req);
    const query: Record<string, unknown> = {};
    if (filter.branchId) query.branchId = filter.branchId;
    const { sourceType } = parseQuery(req, { branchId: objectIdQuery.optional(), from: dateQuery, to: dateQuery, sourceType: z.string().trim().min(1).max(50).optional() });
    if (sourceType) query.sourceType = sourceType;
    const entries = await JournalEntry.find(query).sort({ date: -1, createdAt: -1 }).limit(200).lean();
    res.json({
      success: true,
      data: entries.map((e) => ({
        id: String(e._id),
        number: e.number,
        date: e.date,
        branchId: e.branchId ? String(e.branchId) : null,
        sourceType: e.sourceType,
        sourceId: e.sourceId,
        description: e.description,
        status: e.status,
        reversalOfId: e.reversalOfId ? String(e.reversalOfId) : null,
        totalDebit: e.lines.reduce((s, l) => s + l.debit, 0),
        lines: e.lines.map((l) => ({ accountCode: l.accountCode, debit: l.debit, credit: l.credit })),
      })),
    });
  }),
);

accountingRouter.post(
  '/journal',
  requirePermission('accounting.manage'),
  asyncHandler(async (req, res) => {
    const input = z
      .object({
        branchId: objectId.nullable().optional(),
        description: z.string().trim().min(2),
        lines: z
          .array(
            z.object({
              accountCode: z.string().trim().min(3),
              debit: z.number().int().min(0).default(0),
              credit: z.number().int().min(0).default(0),
            }),
          )
          .min(2),
        idempotencyKey: z.string().trim().min(8).max(100),
      })
      .parse(req.body);
    if (input.branchId && !canAccessBranch(req.user!, input.branchId)) throw ApiError.forbidden('فرع خارج صلاحياتك');
    const existing = await JournalEntry.findOne({ idempotencyKey: input.idempotencyKey }).lean();
    if (existing) {
      res.json({ success: true, data: { id: String(existing._id), number: existing.number, duplicate: true } });
      return;
    }
    const session = await mongoose.startSession();
    try {
      let journalId = '';
      await session.withTransaction(async () => {
        journalId = await postJournal(
          {
            branchId: input.branchId ?? null,
            sourceType: 'Manual',
            sourceId: input.idempotencyKey,
            description: input.description,
            lines: input.lines,
            createdBy: req.user!.id,
            idempotencyKey: input.idempotencyKey,
          },
          session,
        );
        await writeAudit(
          { userId: req.user!.id, action: 'journal.manual', entityType: 'JournalEntry', entityId: journalId, branchId: input.branchId ?? null, ip: req.ip ?? '' },
          session,
        );
      });
      const entry = await JournalEntry.findById(journalId).lean();
      res.status(201).json({ success: true, data: { id: journalId, number: entry?.number, duplicate: false } });
    } finally {
      await session.endSession();
    }
  }),
);

/** Reverse a posted entry with a documented mirror entry. Originals are never edited. */
accountingRouter.post(
  '/journal/:id/reverse',
  requirePermission('accounting.manage'),
  asyncHandler(async (req, res) => {
    const { reason } = z.object({ reason: z.string().trim().min(2) }).parse(req.body);
    const session = await mongoose.startSession();
    try {
      let reversalId = '';
      await session.withTransaction(async () => {
        const original = await JournalEntry.findById(req.params.id).session(session);
        if (!original) throw ApiError.notFound('القيد غير موجود');
        if (original.status === 'reversed') throw ApiError.conflict('القيد معكوس مسبقًا');
        reversalId = await postJournal(
          {
            branchId: original.branchId ? String(original.branchId) : null,
            sourceType: 'Reversal',
            sourceId: String(original._id),
            description: `عكس قيد ${original.number}: ${reason}`,
            lines: original.lines.map((l) => ({
              accountCode: l.accountCode,
              debit: l.credit,
              credit: l.debit,
              customerId: l.customerId ? String(l.customerId) : null,
              supplierId: l.supplierId ? String(l.supplierId) : null,
            })),
            createdBy: req.user!.id,
            reversalOfId: String(original._id),
          },
          session,
        );
        original.status = 'reversed';
        await original.save({ session });
        await writeAudit(
          { userId: req.user!.id, action: 'journal.reverse', entityType: 'JournalEntry', entityId: String(original._id), details: { reason, reversalId }, ip: req.ip ?? '' },
          session,
        );
      });
      res.status(201).json({ success: true, data: { reversalId } });
    } finally {
      await session.endSession();
    }
  }),
);

/* ---------------- Cash boxes & bank accounts ---------------- */
async function cashAccountBalance(accountCode: string): Promise<number> {
  const totals = await JournalEntry.aggregate([
    { $unwind: '$lines' },
    { $match: { 'lines.accountCode': accountCode } },
    { $group: { _id: null, debit: { $sum: '$lines.debit' }, credit: { $sum: '$lines.credit' } } },
  ]);
  return (totals[0]?.debit ?? 0) - (totals[0]?.credit ?? 0);
}

accountingRouter.get(
  '/cash-accounts',
  requirePermission('accounting.view'),
  asyncHandler(async (_req, res) => {
    await ensureChartOfAccounts();
    const accounts = await CashAccount.find({ isActive: true }).sort({ createdAt: 1 }).lean();
    const main = [
      { id: 'main-cash', name: 'الصندوق الرئيسي', type: 'cash', accountCode: ACC.CASH },
      { id: 'main-bank', name: 'البنك الرئيسي', type: 'bank', accountCode: ACC.BANK },
    ];
    const all = [
      ...main,
      ...accounts.map((a) => ({ id: String(a._id), name: a.name, type: a.type, accountCode: a.accountCode })),
    ];
    const data = await Promise.all(
      all.map(async (a) => ({ ...a, balance: await cashAccountBalance(a.accountCode) })),
    );
    res.json({ success: true, data });
  }),
);

accountingRouter.post(
  '/cash-accounts',
  requirePermission('accounting.manage'),
  asyncHandler(async (req, res) => {
    const input = z
      .object({
        name: z.string().trim().min(2),
        type: z.enum(['cash', 'bank']),
        branchId: objectId.nullable().optional(),
      })
      .parse(req.body);
    const parentCode = input.type === 'cash' ? ACC.CASH : ACC.BANK;
    const count = await CashAccount.countDocuments({ type: input.type });
    const accountCode = `${parentCode}-${count + 1}`;
    await Account.create({ code: accountCode, name: input.name, type: 'asset', parentCode, isSystem: false });
    const cashAccount = await CashAccount.create({ ...input, accountCode });
    await writeAudit({ userId: req.user!.id, action: 'cash-account.create', entityType: 'CashAccount', entityId: String(cashAccount._id), ip: req.ip ?? '' });
    res.status(201).json({ success: true, data: { id: String(cashAccount._id), accountCode } });
  }),
);

/** Receipt / payment / transfer between cash & bank accounts, journal-backed. */
accountingRouter.post(
  '/cash-movements',
  requirePermission('accounting.manage'),
  asyncHandler(async (req, res) => {
    const input = z
      .object({
        kind: z.enum(['receipt', 'payment', 'transfer']),
        fromAccountCode: z.string().trim().optional(),
        toAccountCode: z.string().trim().optional(),
        counterAccountCode: z.string().trim().optional(),
        amount: z.number().int().positive(),
        branchId: objectId.nullable().optional(),
        note: z.string().trim().max(500).optional().default(''),
        idempotencyKey: z.string().trim().min(8).max(100),
      })
      .parse(req.body);
    const existing = await JournalEntry.findOne({ idempotencyKey: input.idempotencyKey }).lean();
    if (existing) {
      res.json({ success: true, data: { id: String(existing._id), duplicate: true } });
      return;
    }
    const session = await mongoose.startSession();
    try {
      let journalId = '';
      await session.withTransaction(async () => {
        let lines;
        let description = input.note;
        if (input.kind === 'transfer') {
          if (!input.fromAccountCode || !input.toAccountCode) throw ApiError.badRequest('حدد الحسابين');
          const balance = await cashAccountBalance(input.fromAccountCode);
          if (input.amount > balance) {
            throw new ApiError(409, 'INSUFFICIENT_FUNDS', `الرصيد المتاح ${balance} أقل من مبلغ التحويل`);
          }
          lines = [
            { accountCode: input.toAccountCode, debit: input.amount },
            { accountCode: input.fromAccountCode, credit: input.amount },
          ];
          description = description || `تحويل من ${input.fromAccountCode} إلى ${input.toAccountCode}`;
        } else if (input.kind === 'receipt') {
          if (!input.toAccountCode || !input.counterAccountCode) throw ApiError.badRequest('حدد الحسابين');
          lines = [
            { accountCode: input.toAccountCode, debit: input.amount },
            { accountCode: input.counterAccountCode, credit: input.amount },
          ];
          description = description || 'سند قبض';
        } else {
          if (!input.fromAccountCode || !input.counterAccountCode) throw ApiError.badRequest('حدد الحسابين');
          const balance = await cashAccountBalance(input.fromAccountCode);
          if (input.amount > balance) {
            throw new ApiError(409, 'INSUFFICIENT_FUNDS', `الرصيد المتاح ${balance} أقل من مبلغ الصرف`);
          }
          lines = [
            { accountCode: input.counterAccountCode, debit: input.amount },
            { accountCode: input.fromAccountCode, credit: input.amount },
          ];
          description = description || 'سند صرف';
        }
        journalId = await postJournal(
          {
            branchId: input.branchId ?? null,
            sourceType: input.kind === 'transfer' ? 'Transfer' : input.kind === 'receipt' ? 'Receipt' : 'PaymentVoucher',
            sourceId: input.idempotencyKey,
            description,
            lines,
            createdBy: req.user!.id,
            idempotencyKey: input.idempotencyKey,
          },
          session,
        );
      });
      res.status(201).json({ success: true, data: { id: journalId, duplicate: false } });
    } finally {
      await session.endSession();
    }
  }),
);

/* ---------------- Expenses ---------------- */
accountingRouter.get(
  '/expense-categories',
  requirePermission('expenses.view'),
  asyncHandler(async (_req, res) => {
    const categories = await ExpenseCategory.find({ isActive: true }).sort({ name: 1 }).lean();
    res.json({
      success: true,
      data: categories.map((c) => ({ id: String(c._id), name: c.name, accountCode: c.accountCode })),
    });
  }),
);

accountingRouter.post(
  '/expense-categories',
  requirePermission('expenses.manage'),
  asyncHandler(async (req, res) => {
    const { name } = z.object({ name: z.string().trim().min(2) }).parse(req.body);
    const count = await ExpenseCategory.countDocuments();
    const accountCode = `${ACC.OPERATING_EXPENSES}-${count + 1}`;
    await Account.create({ code: accountCode, name: `مصروفات: ${name}`, type: 'expense', parentCode: ACC.OPERATING_EXPENSES, isSystem: false });
    const category = await ExpenseCategory.create({ name, accountCode });
    res.status(201).json({ success: true, data: { id: String(category._id), name, accountCode } });
  }),
);

async function postExpenseJournal(expenseId: string, userId: string, session: mongoose.ClientSession) {
  const expense = await Expense.findById(expenseId).session(session);
  if (!expense) throw ApiError.notFound('المصروف غير موجود');
  if (expense.journalEntryId) return String(expense.journalEntryId);
  const category = await ExpenseCategory.findById(expense.categoryId).session(session).lean();
  const balance = await cashAccountBalance(expense.paidFromAccountCode);
  if (expense.amount > balance) {
    throw new ApiError(409, 'INSUFFICIENT_FUNDS', `رصيد حساب الدفع ${balance} أقل من المصروف`);
  }
  const journalId = await postJournal(
    {
      branchId: String(expense.branchId),
      sourceType: 'Expense',
      sourceId: String(expense._id),
      description: `مصروف ${expense.number} — ${category?.name ?? ''} ${expense.note}`.trim(),
      lines: [
        { accountCode: category?.accountCode ?? ACC.OPERATING_EXPENSES, debit: expense.amount },
        { accountCode: expense.paidFromAccountCode, credit: expense.amount },
      ],
      createdBy: userId,
      idempotencyKey: `expense-${expense.idempotencyKey}`,
    },
    session,
  );
  expense.journalEntryId = new mongoose.Types.ObjectId(journalId);
  expense.status = 'approved';
  expense.approvedBy = new mongoose.Types.ObjectId(userId);
  await expense.save({ session });
  return journalId;
}

accountingRouter.get(
  '/expenses',
  requirePermission('expenses.view'),
  asyncHandler(async (req, res) => {
    const branchIds = scopedBranchIds(req.user!, parseQueryLoose(req, { branchId: objectIdQuery.optional(), from: dateQuery, to: dateQuery }).branchId ?? null);
    const filter: Record<string, unknown> = {};
    if (branchIds) filter.branchId = { $in: branchIds };
    const expenses = await Expense.find(filter).sort({ date: -1 }).limit(200).lean();
    const categories = await ExpenseCategory.find().lean();
    const cMap = new Map(categories.map((c) => [String(c._id), c.name]));
    res.json({
      success: true,
      data: expenses.map((e) => ({
        id: String(e._id),
        number: e.number,
        categoryName: cMap.get(String(e.categoryId)) ?? '',
        amount: e.amount,
        branchId: String(e.branchId),
        paidFromAccountCode: e.paidFromAccountCode,
        date: e.date,
        note: e.note,
        status: e.status,
      })),
    });
  }),
);

accountingRouter.post(
  '/expenses',
  requirePermission('expenses.view'),
  asyncHandler(async (req, res) => {
    const input = z
      .object({
        categoryId: objectId,
        amount: z.number().int().positive(),
        branchId: objectId,
        paidFromAccountCode: z.string().trim().min(3),
        date: z.coerce.date().optional(),
        note: z.string().trim().max(500).optional().default(''),
        attachmentUrl: z.string().trim().max(500).optional().default(''),
        idempotencyKey: z.string().trim().min(8).max(100),
      })
      .parse(req.body);
    if (!canAccessBranch(req.user!, input.branchId)) throw ApiError.forbidden('فرع خارج صلاحياتك');
    const existing = await Expense.findOne({ idempotencyKey: input.idempotencyKey }).lean();
    if (existing) {
      res.json({ success: true, data: { id: String(existing._id), number: existing.number, status: existing.status, duplicate: true } });
      return;
    }
    const session = await mongoose.startSession();
    try {
      let expenseId = '';
      let number = '';
      let status = 'pending';
      await session.withTransaction(async () => {
        const year = new Date().getFullYear();
        const seq = await nextSequence(`expense-${year}`);
        number = `EXP-${year}-${String(seq).padStart(6, '0')}`;
        const [expense] = await Expense.create(
          [{ ...input, number, createdBy: req.user!.id, date: input.date ?? new Date() }],
          { session },
        );
        expenseId = String(expense._id);
        // Managers approve (and post) immediately; others leave it pending.
        if (hasPermission(req.user!, 'expenses.manage')) {
          await postExpenseJournal(expenseId, req.user!.id, session);
          status = 'approved';
        }
        await writeAudit(
          { userId: req.user!.id, action: 'expense.create', entityType: 'Expense', entityId: expenseId, branchId: input.branchId, details: { number, amount: input.amount, status }, ip: req.ip ?? '' },
          session,
        );
      });
      res.status(201).json({ success: true, data: { id: expenseId, number, status, duplicate: false } });
    } finally {
      await session.endSession();
    }
  }),
);

accountingRouter.post(
  '/expenses/:id/approve',
  requirePermission('expenses.manage'),
  asyncHandler(async (req, res) => {
    const session = await mongoose.startSession();
    try {
      await session.withTransaction(async () => {
        const expense = await Expense.findById(req.params.id).session(session).lean();
        if (!expense) throw ApiError.notFound('المصروف غير موجود');
        if (!canAccessBranch(req.user!, String(expense.branchId))) throw ApiError.forbidden('فرع خارج صلاحياتك');
        await postExpenseJournal(String(req.params.id), req.user!.id, session);
      });
      res.json({ success: true, data: { approved: true } });
    } finally {
      await session.endSession();
    }
  }),
);

/* ---------------- Capital & equity ---------------- */
accountingRouter.post(
  '/capital',
  requirePermission('accounting.manage'),
  asyncHandler(async (req, res) => {
    const input = z
      .object({
        kind: z.enum(['opening', 'addition', 'withdrawal']),
        amount: z.number().int().positive(),
        accountCode: z.string().trim().min(3).default(ACC.CASH),
        branchId: objectId.nullable().optional(),
        note: z.string().trim().max(500).optional().default(''),
        idempotencyKey: z.string().trim().min(8).max(100),
      })
      .parse(req.body);
    const existing = await JournalEntry.findOne({ idempotencyKey: input.idempotencyKey }).lean();
    if (existing) {
      res.json({ success: true, data: { id: String(existing._id), duplicate: true } });
      return;
    }
    const session = await mongoose.startSession();
    try {
      let journalId = '';
      await session.withTransaction(async () => {
        if (input.kind === 'withdrawal') {
          const balance = await cashAccountBalance(input.accountCode);
          if (input.amount > balance) throw new ApiError(409, 'INSUFFICIENT_FUNDS', 'الرصيد أقل من مبلغ السحب');
        }
        const lines =
          input.kind === 'withdrawal'
            ? [
                { accountCode: ACC.OWNER_DRAWINGS, debit: input.amount },
                { accountCode: input.accountCode, credit: input.amount },
              ]
            : [
                { accountCode: input.accountCode, debit: input.amount },
                { accountCode: ACC.CAPITAL, credit: input.amount },
              ];
        journalId = await postJournal(
          {
            branchId: input.branchId ?? null,
            sourceType: input.kind === 'withdrawal' ? 'CapitalWithdrawal' : 'Capital',
            sourceId: input.idempotencyKey,
            description:
              input.note ||
              (input.kind === 'opening' ? 'رأس مال افتتاحي' : input.kind === 'addition' ? 'إضافة رأس مال' : 'سحب مالك'),
            lines,
            createdBy: req.user!.id,
            idempotencyKey: input.idempotencyKey,
          },
          session,
        );
        await writeAudit(
          { userId: req.user!.id, action: `capital.${input.kind}`, entityType: 'JournalEntry', entityId: journalId, details: { amount: input.amount }, ip: req.ip ?? '' },
          session,
        );
      });
      res.status(201).json({ success: true, data: { id: journalId, duplicate: false } });
    } finally {
      await session.endSession();
    }
  }),
);

/* ---------------- Reports ---------------- */
accountingRouter.get(
  '/reports/trial-balance',
  requirePermission('accounting.view'),
  asyncHandler(async (req, res) => {
    res.json({ success: true, data: await trialBalance(reportFilter(req)) });
  }),
);
accountingRouter.get(
  '/reports/income-statement',
  requirePermission('accounting.view'),
  asyncHandler(async (req, res) => {
    res.json({ success: true, data: await incomeStatement(reportFilter(req)) });
  }),
);
accountingRouter.get(
  '/reports/balance-sheet',
  requirePermission('accounting.view'),
  asyncHandler(async (req, res) => {
    res.json({ success: true, data: await balanceSheet(reportFilter(req)) });
  }),
);
accountingRouter.get(
  '/reports/ledger/:accountCode',
  requirePermission('accounting.view'),
  asyncHandler(async (req, res) => {
    res.json({ success: true, data: await generalLedger(String(req.params.accountCode), reportFilter(req)) });
  }),
);
accountingRouter.get(
  '/reports/cash-flow',
  requirePermission('accounting.view'),
  asyncHandler(async (req, res) => {
    res.json({ success: true, data: await cashFlow(reportFilter(req)) });
  }),
);
accountingRouter.get(
  '/reports/expenses',
  requirePermission('expenses.view'),
  asyncHandler(async (req, res) => {
    const branchIds = scopedBranchIds(req.user!, parseQueryLoose(req, { branchId: objectIdQuery.optional(), from: dateQuery, to: dateQuery }).branchId ?? null);
    const filter: Record<string, unknown> = { status: 'approved' };
    if (branchIds) filter.branchId = { $in: branchIds };
    const range = parseQuery(req, { branchId: objectIdQuery.optional(), from: dateQuery, to: dateQuery });
    if (range.from || range.to) {
      filter.date = {
        ...(range.from ? { $gte: new Date(range.from) } : {}),
        ...(range.to ? { $lte: new Date(range.to) } : {}),
      };
    }
    const grouped = await Expense.aggregate([
      { $match: filter },
      { $group: { _id: '$categoryId', total: { $sum: '$amount' }, count: { $sum: 1 } } },
    ]);
    const categories = await ExpenseCategory.find().lean();
    const cMap = new Map(categories.map((c) => [String(c._id), c.name]));
    res.json({
      success: true,
      data: {
        basis: 'المصروفات المعتمدة فقط ضمن الفترة والفرع',
        rows: grouped.map((g) => ({
          categoryName: cMap.get(String(g._id)) ?? '',
          total: g.total,
          count: g.count,
        })),
        total: grouped.reduce((s, g) => s + g.total, 0),
      },
    });
  }),
);

/** Reconcile subledgers and control accounts; differences must be zero. */
accountingRouter.get(
  '/reconciliation',
  requirePermission('accounting.view'),
  asyncHandler(async (_req, res) => {
    const balances = await accountBalances({});
    const byCode = new Map(balances.map((b) => [b.code, b.balance]));
    const [customers, suppliers, inventoryRows, variants] = await Promise.all([
      Customer.find().lean(),
      Supplier.find().lean(),
      Inventory.find().lean(),
      ProductVariant.find().lean(),
    ]);
    const customerSubledger = customers.reduce((s, c) => s + c.balance, 0);
    const supplierSubledger = suppliers.reduce((s, x) => s + x.balance, 0);
    const variantCost = new Map(variants.map((v) => [String(v._id), v.avgCost || v.purchasePrice || 0]));
    const stockValue = inventoryRows.reduce(
      (s, r) => s + r.quantity * (variantCost.get(String(r.variantId)) ?? 0),
      0,
    );
    res.json({
      success: true,
      data: {
        receivables: {
          controlAccount: byCode.get(ACC.RECEIVABLES) ?? 0,
          subledger: customerSubledger,
          difference: (byCode.get(ACC.RECEIVABLES) ?? 0) - customerSubledger,
        },
        payables: {
          controlAccount: byCode.get(ACC.PAYABLES) ?? 0,
          subledger: supplierSubledger,
          difference: (byCode.get(ACC.PAYABLES) ?? 0) - supplierSubledger,
        },
        inventory: {
          controlAccount: byCode.get(ACC.INVENTORY) ?? 0,
          stockValueAtAvgCost: stockValue,
          difference: (byCode.get(ACC.INVENTORY) ?? 0) - stockValue,
          note: 'قد يظهر فرق من مخزون افتتاحي/تسويات Phase 4 قبل تفعيل القيود، ومن تقريب متوسط التكلفة',
        },
        cash: { balance: byCode.get(ACC.CASH) ?? 0 },
        bank: { balance: byCode.get(ACC.BANK) ?? 0 },
      },
    });
  }),
);
