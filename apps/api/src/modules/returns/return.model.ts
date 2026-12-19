import { Schema, model, type InferSchemaType } from 'mongoose';

const returnSchema = new Schema(
  {
    number: { type: String, required: true, unique: true },
    saleId: { type: Schema.Types.ObjectId, ref: 'Sale', required: true, index: true },
    saleNumber: { type: String, required: true },
    branchId: { type: Schema.Types.ObjectId, ref: 'Branch', required: true, index: true },
    customerId: { type: Schema.Types.ObjectId, ref: 'Customer', default: null },
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    registerId: { type: Schema.Types.ObjectId, ref: 'CashRegister', default: null },
    totalRefund: { type: Number, required: true, min: 0 },
    receivableCredit: { type: Number, default: 0, min: 0 },
    cashRefund: { type: Number, default: 0, min: 0 },
    refundMethod: { type: String, enum: ['cash', 'bank', 'card', 'exchange'], required: true },
    reason: { type: String, trim: true, required: true },
    exchangeId: { type: Schema.Types.ObjectId, ref: 'Exchange', default: null },
    idempotencyKey: { type: String, required: true, unique: true },
    date: { type: Date, default: Date.now, index: true },
  },
  { timestamps: true },
);
export type ReturnDoc = InferSchemaType<typeof returnSchema>;
export const Return = model('Return', returnSchema);

const returnItemSchema = new Schema(
  {
    returnId: { type: Schema.Types.ObjectId, ref: 'Return', required: true, index: true },
    saleItemId: { type: Schema.Types.ObjectId, ref: 'SaleItem', required: true },
    variantId: { type: Schema.Types.ObjectId, ref: 'ProductVariant', required: true },
    productName: { type: String, required: true },
    color: { type: String, required: true },
    size: { type: String, required: true },
    quantity: { type: Number, required: true, min: 1 },
    condition: { type: String, enum: ['resellable', 'damaged'], required: true },
    refundPerUnit: { type: Number, required: true, min: 0 },
    lineRefund: { type: Number, required: true, min: 0 },
    unitCost: { type: Number, required: true, min: 0 },
  },
  { timestamps: true },
);
export type ReturnItemDoc = InferSchemaType<typeof returnItemSchema>;
export const ReturnItem = model('ReturnItem', returnItemSchema);

const exchangeSchema = new Schema(
  {
    number: { type: String, required: true, unique: true },
    branchId: { type: Schema.Types.ObjectId, ref: 'Branch', required: true, index: true },
    customerId: { type: Schema.Types.ObjectId, ref: 'Customer', default: null },
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    originalSaleId: { type: Schema.Types.ObjectId, ref: 'Sale', required: true },
    returnId: { type: Schema.Types.ObjectId, ref: 'Return', required: true },
    newSaleId: { type: Schema.Types.ObjectId, ref: 'Sale', required: true },
    returnValue: { type: Number, required: true, min: 0 },
    newSaleTotal: { type: Number, required: true, min: 0 },
    netPaidByCustomer: { type: Number, required: true },
    idempotencyKey: { type: String, required: true, unique: true },
    date: { type: Date, default: Date.now, index: true },
  },
  { timestamps: true },
);
export type ExchangeDoc = InferSchemaType<typeof exchangeSchema>;
export const Exchange = model('Exchange', exchangeSchema);
