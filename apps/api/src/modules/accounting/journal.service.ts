import type { ClientSession } from 'mongoose';
import { ApiError } from '../../common/errors.js';
import { nextSequence } from '../products/product.model.js';
import { Account, CHART_OF_ACCOUNTS, JournalEntry } from './accounting.model.js';

export interface JournalLineInput {
  accountCode: string;
  debit?: number;
  credit?: number;
  customerId?: string | null;
  supplierId?: string | null;
}

export async function ensureChartOfAccounts(session?: ClientSession): Promise<void> {
  for (const account of CHART_OF_ACCOUNTS) {
    await Account.updateOne(
      { code: account.code },
      { $setOnInsert: { ...account, isSystem: true } },
      { upsert: true, session },
    );
  }
}

/**
 * Post a balanced double-entry journal inside the caller's transaction.
 * Rejects unbalanced entries — accounting integrity is enforced here, once.
 */
export async function postJournal(
  input: {
    branchId?: string | null;
    sourceType: string;
    sourceId: string;
    description: string;
    lines: JournalLineInput[];
    createdBy: string;
    reversalOfId?: string | null;
    idempotencyKey?: string | null;
  },
  session: ClientSession,
): Promise<string> {
  const totalDebit = input.lines.reduce((s, l) => s + (l.debit ?? 0), 0);
  const totalCredit = input.lines.reduce((s, l) => s + (l.credit ?? 0), 0);
  if (totalDebit !== totalCredit || totalDebit === 0) {
    throw new ApiError(500, 'UNBALANCED_JOURNAL', `قيد غير متوازن: مدين ${totalDebit} ≠ دائن ${totalCredit}`);
  }
  await ensureChartOfAccounts(session);
  const accounts = await Account.find({ code: { $in: input.lines.map((l) => l.accountCode) } })
    .session(session)
    .lean();
  const byCode = new Map(accounts.map((a) => [a.code, a]));
  const year = new Date().getFullYear();
  const seq = await nextSequence(`journal-${year}`);
  const [entry] = await JournalEntry.create(
    [
      {
        number: `JE-${year}-${String(seq).padStart(6, '0')}`,
        branchId: input.branchId ?? null,
        sourceType: input.sourceType,
        sourceId: input.sourceId,
        description: input.description,
        lines: input.lines.map((l) => {
          const account = byCode.get(l.accountCode);
          if (!account) throw new ApiError(500, 'ACCOUNT_NOT_FOUND', `الحساب ${l.accountCode} غير موجود`);
          return {
            accountId: account._id,
            accountCode: l.accountCode,
            debit: l.debit ?? 0,
            credit: l.credit ?? 0,
            customerId: l.customerId ?? null,
            supplierId: l.supplierId ?? null,
          };
        }),
        reversalOfId: input.reversalOfId ?? null,
        ...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {}),
        createdBy: input.createdBy,
      },
    ],
    { session },
  );
  return String(entry._id);
}

/** Cash/bank account code for a payment method. */
export function paymentAccountCode(method: 'cash' | 'bank' | 'card' | 'credit'): string {
  if (method === 'cash') return '1000';
  if (method === 'credit') return '1100'; // store credit settles against receivables
  return '1010';
}
