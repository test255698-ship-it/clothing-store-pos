import { Schema, model, type InferSchemaType } from 'mongoose';

/** A named cash box or bank account, backed by its own GL sub-account. */
const cashAccountSchema = new Schema(
  {
    name: { type: String, required: true, trim: true },
    type: { type: String, enum: ['cash', 'bank'], required: true },
    accountCode: { type: String, required: true, unique: true },
    branchId: { type: Schema.Types.ObjectId, ref: 'Branch', default: null },
    isActive: { type: Boolean, default: true },
  },
  { timestamps: true },
);
export type CashAccountDoc = InferSchemaType<typeof cashAccountSchema>;
export const CashAccount = model('CashAccount', cashAccountSchema);

const expenseCategorySchema = new Schema(
  {
    name: { type: String, required: true, trim: true, unique: true },
    accountCode: { type: String, required: true, unique: true },
    isActive: { type: Boolean, default: true },
  },
  { timestamps: true },
);
export type ExpenseCategoryDoc = InferSchemaType<typeof expenseCategorySchema>;
export const ExpenseCategory = model('ExpenseCategory', expenseCategorySchema);

const expenseSchema = new Schema(
  {
    number: { type: String, required: true, unique: true },
    categoryId: { type: Schema.Types.ObjectId, ref: 'ExpenseCategory', required: true },
    amount: { type: Number, required: true, min: 1 },
    branchId: { type: Schema.Types.ObjectId, ref: 'Branch', required: true, index: true },
    paidFromAccountCode: { type: String, required: true },
    date: { type: Date, default: Date.now, index: true },
    note: { type: String, trim: true, default: '' },
    attachmentUrl: { type: String, trim: true, default: '' },
    status: { type: String, enum: ['pending', 'approved', 'rejected'], default: 'pending', index: true },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    approvedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    journalEntryId: { type: Schema.Types.ObjectId, ref: 'JournalEntry', default: null },
    idempotencyKey: { type: String, required: true, unique: true },
  },
  { timestamps: true },
);
export type ExpenseDoc = InferSchemaType<typeof expenseSchema>;
export const Expense = model('Expense', expenseSchema);
