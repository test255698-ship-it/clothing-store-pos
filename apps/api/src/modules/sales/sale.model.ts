import { Schema, model, type InferSchemaType } from 'mongoose';

const customerSchema = new Schema(
  {
    name: { type: String, required: true, trim: true },
    phone: { type: String, trim: true, default: '', index: true },
    address: { type: String, trim: true, default: '' },
    notes: { type: String, trim: true, default: '' },
    /** Amount owed BY the customer, minor units. */
    balance: { type: Number, default: 0, min: 0 },
    creditLimit: { type: Number, default: 0, min: 0 },
    isActive: { type: Boolean, default: true },
  },
  { timestamps: true },
);
customerSchema.index({ name: 'text', phone: 'text' });
export type CustomerDoc = InferSchemaType<typeof customerSchema>;
export const Customer = model('Customer', customerSchema);

const cashRegisterSchema = new Schema(
  {
    branchId: { type: Schema.Types.ObjectId, ref: 'Branch', required: true, index: true },
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    status: { type: String, enum: ['open', 'closed'], default: 'open', index: true },
    openingCash: { type: Number, required: true, min: 0 },
    openedAt: { type: Date, default: Date.now },
    closedAt: { type: Date, default: null },
    expectedCash: { type: Number, default: null },
    countedCash: { type: Number, default: null },
    difference: { type: Number, default: null },
    differenceReason: { type: String, trim: true, default: '' },
    totalsByMethod: {
      cash: { type: Number, default: 0 },
      bank: { type: Number, default: 0 },
      card: { type: Number, default: 0 },
    },
    salesCount: { type: Number, default: 0 },
    salesTotal: { type: Number, default: 0 },
  },
  { timestamps: true },
);
export type CashRegisterDoc = InferSchemaType<typeof cashRegisterSchema>;
export const CashRegister = model('CashRegister', cashRegisterSchema);

const saleSchema = new Schema(
  {
    number: { type: String, required: true, unique: true },
    branchId: { type: Schema.Types.ObjectId, ref: 'Branch', required: true, index: true },
    customerId: { type: Schema.Types.ObjectId, ref: 'Customer', default: null, index: true },
    cashierId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    registerId: { type: Schema.Types.ObjectId, ref: 'CashRegister', required: true, index: true },
    subtotal: { type: Number, required: true, min: 0 },
    discountTotal: { type: Number, default: 0, min: 0 },
    discountPercent: { type: Number, default: 0, min: 0, max: 100 },
    discountReason: { type: String, trim: true, default: '' },
    discountApprovedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    promotionId: { type: Schema.Types.ObjectId, ref: 'Promotion', default: null },
    promotionName: { type: String, trim: true, default: '' },
    promotionDiscount: { type: Number, default: 0, min: 0 },
    total: { type: Number, required: true, min: 0 },
    paidAmount: { type: Number, default: 0, min: 0 },
    remainingAmount: { type: Number, required: true, min: 0 },
    totalCost: { type: Number, required: true, min: 0 },
    paymentStatus: { type: String, enum: ['paid', 'partial', 'unpaid'], required: true },
    status: { type: String, enum: ['completed', 'cancelled'], default: 'completed', index: true },
    idempotencyKey: { type: String, required: true, unique: true },
    date: { type: Date, default: Date.now, index: true },
  },
  { timestamps: true },
);
export type SaleDoc = InferSchemaType<typeof saleSchema>;
export const Sale = model('Sale', saleSchema);

const saleItemSchema = new Schema(
  {
    saleId: { type: Schema.Types.ObjectId, ref: 'Sale', required: true, index: true },
    variantId: { type: Schema.Types.ObjectId, ref: 'ProductVariant', required: true, index: true },
    productName: { type: String, required: true },
    color: { type: String, required: true },
    size: { type: String, required: true },
    barcode: { type: String, required: true },
    quantity: { type: Number, required: true, min: 1 },
    unitPrice: { type: Number, required: true, min: 0 },
    /** Cost snapshot at sale time (WAC). Never exposed to cashiers. */
    unitCost: { type: Number, required: true, min: 0 },
    lineTotal: { type: Number, required: true, min: 0 },
    returnedQuantity: { type: Number, default: 0, min: 0 },
  },
  { timestamps: true },
);
export type SaleItemDoc = InferSchemaType<typeof saleItemSchema>;
export const SaleItem = model('SaleItem', saleItemSchema);
