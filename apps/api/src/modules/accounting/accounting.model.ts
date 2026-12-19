import { Schema, model, type InferSchemaType } from 'mongoose';

const accountSchema = new Schema(
  {
    code: { type: String, required: true, unique: true },
    name: { type: String, required: true },
    type: {
      type: String,
      enum: ['asset', 'liability', 'equity', 'revenue', 'expense'],
      required: true,
    },
    isSystem: { type: Boolean, default: true },
    parentCode: { type: String, default: null },
    isActive: { type: Boolean, default: true },
  },
  { timestamps: true },
);
export type AccountDoc = InferSchemaType<typeof accountSchema>;
export const Account = model('Account', accountSchema);

const journalEntrySchema = new Schema(
  {
    number: { type: String, required: true, unique: true },
    date: { type: Date, default: Date.now, index: true },
    branchId: { type: Schema.Types.ObjectId, ref: 'Branch', default: null, index: true },
    sourceType: { type: String, required: true, index: true },
    sourceId: { type: String, required: true, index: true },
    description: { type: String, trim: true, default: '' },
    lines: [
      {
        accountId: { type: Schema.Types.ObjectId, ref: 'Account', required: true },
        accountCode: { type: String, required: true },
        debit: { type: Number, default: 0, min: 0 },
        credit: { type: Number, default: 0, min: 0 },
        customerId: { type: Schema.Types.ObjectId, ref: 'Customer', default: null },
        supplierId: { type: Schema.Types.ObjectId, ref: 'Supplier', default: null },
      },
    ],
    status: { type: String, enum: ['posted', 'reversed'], default: 'posted' },
    reversalOfId: { type: Schema.Types.ObjectId, ref: 'JournalEntry', default: null },
    idempotencyKey: { type: String, unique: true, sparse: true },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  },
  { timestamps: true },
);
export type JournalEntryDoc = InferSchemaType<typeof journalEntrySchema>;
export const JournalEntry = model('JournalEntry', journalEntrySchema);

/** Chart of accounts (foundation; expense sub-accounts expand in Phase 8). */
export const CHART_OF_ACCOUNTS = [
  { code: '1000', name: 'الصندوق', type: 'asset' },
  { code: '1010', name: 'البنك', type: 'asset' },
  { code: '1100', name: 'ذمم العملاء', type: 'asset' },
  { code: '1200', name: 'المخزون', type: 'asset' },
  { code: '2000', name: 'ذمم الموردين', type: 'liability' },
  { code: '2100', name: 'ضريبة مستحقة', type: 'liability' },
  { code: '3000', name: 'رأس المال', type: 'equity' },
  { code: '3100', name: 'مسحوبات المالك', type: 'equity' },
  { code: '4000', name: 'إيراد المبيعات', type: 'revenue' },
  { code: '4010', name: 'خصومات المبيعات', type: 'revenue' },
  { code: '4020', name: 'مردودات المبيعات', type: 'revenue' },
  { code: '5000', name: 'تكلفة البضاعة المباعة', type: 'expense' },
  { code: '5100', name: 'مصروفات تشغيلية', type: 'expense' },
] as const;

export const ACC = {
  CASH: '1000',
  BANK: '1010',
  RECEIVABLES: '1100',
  INVENTORY: '1200',
  PAYABLES: '2000',
  TAX_PAYABLE: '2100',
  CAPITAL: '3000',
  OWNER_DRAWINGS: '3100',
  SALES_REVENUE: '4000',
  SALES_DISCOUNTS: '4010',
  SALES_RETURNS: '4020',
  COGS: '5000',
  OPERATING_EXPENSES: '5100',
} as const;
