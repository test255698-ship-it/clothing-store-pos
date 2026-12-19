import mongoose from 'mongoose';
import { Account, JournalEntry } from './accounting.model.js';

export interface ReportFilter {
  branchId?: string | null;
  from?: Date | null;
  to?: Date | null;
}

function journalMatch(filter: ReportFilter): Record<string, unknown> {
  const match: Record<string, unknown> = {};
  if (filter.branchId) match.branchId = new mongoose.Types.ObjectId(filter.branchId);
  if (filter.from || filter.to) {
    match.date = {
      ...(filter.from ? { $gte: filter.from } : {}),
      ...(filter.to ? { $lte: filter.to } : {}),
    };
  }
  return match;
}

export interface AccountBalance {
  code: string;
  name: string;
  type: string;
  parentCode: string | null;
  totalDebit: number;
  totalCredit: number;
  /** Signed by normal balance: debit-normal types positive when debit>credit. */
  balance: number;
}

const DEBIT_NORMAL = new Set(['asset', 'expense']);

export async function accountBalances(filter: ReportFilter): Promise<AccountBalance[]> {
  const [accounts, totals] = await Promise.all([
    Account.find().sort({ code: 1 }).lean(),
    JournalEntry.aggregate([
      { $match: journalMatch(filter) },
      { $unwind: '$lines' },
      {
        $group: {
          _id: '$lines.accountCode',
          totalDebit: { $sum: '$lines.debit' },
          totalCredit: { $sum: '$lines.credit' },
        },
      },
    ]),
  ]);
  const byCode = new Map(totals.map((t) => [t._id as string, t]));
  return accounts.map((a) => {
    const t = byCode.get(a.code);
    const totalDebit = t?.totalDebit ?? 0;
    const totalCredit = t?.totalCredit ?? 0;
    return {
      code: a.code,
      name: a.name,
      type: a.type,
      parentCode: a.parentCode ?? null,
      totalDebit,
      totalCredit,
      balance: DEBIT_NORMAL.has(a.type) ? totalDebit - totalCredit : totalCredit - totalDebit,
    };
  });
}

export async function trialBalance(filter: ReportFilter) {
  const balances = await accountBalances(filter);
  const rows = balances.filter((b) => b.totalDebit !== 0 || b.totalCredit !== 0);
  return {
    basis: 'مجموع مدين/دائن كل حساب من القيود المرحلة ضمن الفترة والفرع المحددين',
    rows,
    totalDebit: rows.reduce((s, r) => s + r.totalDebit, 0),
    totalCredit: rows.reduce((s, r) => s + r.totalCredit, 0),
  };
}

export async function incomeStatement(filter: ReportFilter) {
  const balances = await accountBalances(filter);
  const revenue = balances.filter((b) => b.type === 'revenue');
  const expenses = balances.filter((b) => b.type === 'expense');
  const totalRevenue = revenue.reduce((s, r) => s + r.balance, 0);
  const totalExpenses = expenses.reduce((s, r) => s + r.balance, 0);
  const cogs = balances.find((b) => b.code === '5000')?.balance ?? 0;
  return {
    basis: 'إيرادات ومصروفات الفترة من القيود؛ الربح الإجمالي = الإيراد − تكلفة البضاعة المباعة',
    revenue,
    expenses,
    totalRevenue,
    cogs,
    grossProfit: totalRevenue - cogs,
    totalExpenses,
    netProfit: totalRevenue - totalExpenses,
  };
}

export async function balanceSheet(filter: ReportFilter) {
  const balances = await accountBalances(filter);
  const assets = balances.filter((b) => b.type === 'asset');
  const liabilities = balances.filter((b) => b.type === 'liability');
  const equity = balances.filter((b) => b.type === 'equity');
  const income = await incomeStatement(filter);
  const totalAssets = assets.reduce((s, r) => s + r.balance, 0);
  const totalLiabilities = liabilities.reduce((s, r) => s + r.balance, 0);
  const totalEquity = equity.reduce((s, r) => s + r.balance, 0) + income.netProfit;
  return {
    basis: 'أرصدة تراكمية حتى نهاية الفترة؛ صافي ربح الفترة ضمن حقوق الملكية',
    assets,
    liabilities,
    equity,
    retainedEarnings: income.netProfit,
    totalAssets,
    totalLiabilities,
    totalEquity,
    balanced: totalAssets === totalLiabilities + totalEquity,
  };
}

export async function generalLedger(accountCode: string, filter: ReportFilter) {
  const entries = await JournalEntry.find({
    ...journalMatch(filter),
    'lines.accountCode': accountCode,
  })
    .sort({ date: 1, createdAt: 1 })
    .lean();
  let running = 0;
  const rows = [];
  for (const entry of entries) {
    for (const line of entry.lines) {
      if (line.accountCode !== accountCode) continue;
      running += line.debit - line.credit;
      rows.push({
        date: entry.date,
        journalNumber: entry.number,
        sourceType: entry.sourceType,
        description: entry.description,
        debit: line.debit,
        credit: line.credit,
        balanceAfter: running,
      });
    }
  }
  return { accountCode, rows, closingBalance: running };
}

/** Cash flow from cash/bank journal lines classified by source operation. */
export async function cashFlow(filter: ReportFilter) {
  const entries = await JournalEntry.find(journalMatch(filter)).lean();
  const classify = (sourceType: string): 'operating' | 'investing' | 'financing' => {
    if (['Capital', 'CapitalWithdrawal'].includes(sourceType)) return 'financing';
    return 'operating';
  };
  const sections = {
    operating: { inflow: 0, outflow: 0, net: 0 },
    investing: { inflow: 0, outflow: 0, net: 0 },
    financing: { inflow: 0, outflow: 0, net: 0 },
  };
  for (const entry of entries) {
    for (const line of entry.lines) {
      if (!line.accountCode.startsWith('10')) continue; // 1000 cash, 1010 bank + sub-accounts
      const section = sections[classify(entry.sourceType)];
      section.inflow += line.debit;
      section.outflow += line.credit;
    }
  }
  for (const section of Object.values(sections)) section.net = section.inflow - section.outflow;
  return {
    basis: 'حركات حسابات الصندوق والبنك من القيود مصنفة حسب مصدر العملية (رأس المال تمويلي، والباقي تشغيلي)',
    ...sections,
    netChange: sections.operating.net + sections.investing.net + sections.financing.net,
  };
}
