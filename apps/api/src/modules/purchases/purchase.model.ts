import { Schema, model, type InferSchemaType } from 'mongoose';

const purchaseSchema = new Schema(
  {
    number: { type: String, required: true, unique: true },
    branchId: { type: Schema.Types.ObjectId, ref: 'Branch', required: true, index: true },
    supplierId: { type: Schema.Types.ObjectId, ref: 'Supplier', required: true, index: true },
    subtotal: { type: Number, required: true, min: 0 },
    discount: { type: Number, default: 0, min: 0 },
    total: { type: Number, required: true, min: 0 },
    paidAmount: { type: Number, default: 0, min: 0 },
    remainingAmount: { type: Number, required: true, min: 0 },
    paymentStatus: { type: String, enum: ['paid', 'partial', 'unpaid'], required: true },
    status: { type: String, enum: ['completed', 'cancelled'], default: 'completed', index: true },
    idempotencyKey: { type: String, required: true, unique: true },
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    note: { type: String, trim: true, default: '' },
    date: { type: Date, default: Date.now, index: true },
    cancelledBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    cancelledAt: { type: Date, default: null },
    cancelReason: { type: String, trim: true, default: '' },
  },
  { timestamps: true },
);
export type PurchaseDoc = InferSchemaType<typeof purchaseSchema>;
export const Purchase = model('Purchase', purchaseSchema);

const purchaseItemSchema = new Schema(
  {
    purchaseId: { type: Schema.Types.ObjectId, ref: 'Purchase', required: true, index: true },
    variantId: { type: Schema.Types.ObjectId, ref: 'ProductVariant', required: true, index: true },
    productName: { type: String, required: true },
    color: { type: String, required: true },
    size: { type: String, required: true },
    barcode: { type: String, required: true },
    quantity: { type: Number, required: true, min: 1 },
    unitCost: { type: Number, required: true, min: 0 },
    lineTotal: { type: Number, required: true, min: 0 },
    avgCostBefore: { type: Number, required: true },
    avgCostAfter: { type: Number, required: true },
  },
  { timestamps: true },
);
export type PurchaseItemDoc = InferSchemaType<typeof purchaseItemSchema>;
export const PurchaseItem = model('PurchaseItem', purchaseItemSchema);

const paymentSchema = new Schema(
  {
    type: {
      type: String,
      enum: ['purchase', 'supplierDebt', 'supplierRefund', 'sale', 'customerDebt', 'shipping', 'refund'],
      required: true,
      index: true,
    },
    amount: { type: Number, required: true, min: 1 },
    method: { type: String, enum: ['cash', 'bank', 'card', 'credit'], required: true },
    branchId: { type: Schema.Types.ObjectId, ref: 'Branch', default: null, index: true },
    supplierId: { type: Schema.Types.ObjectId, ref: 'Supplier', default: null, index: true },
    customerId: { type: Schema.Types.ObjectId, ref: 'Customer', default: null },
    purchaseId: { type: Schema.Types.ObjectId, ref: 'Purchase', default: null },
    saleId: { type: Schema.Types.ObjectId, ref: 'Sale', default: null },
    registerId: { type: Schema.Types.ObjectId, ref: 'CashRegister', default: null, index: true },
    shippingOrderId: { type: Schema.Types.ObjectId, ref: 'ShippingOrder', default: null, index: true },
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    note: { type: String, trim: true, default: '' },
    idempotencyKey: { type: String, unique: true, sparse: true },
    date: { type: Date, default: Date.now, index: true },
  },
  { timestamps: true },
);
export type PaymentDoc = InferSchemaType<typeof paymentSchema>;
export const Payment = model('Payment', paymentSchema);
