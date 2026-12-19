import { Schema, model, type InferSchemaType } from 'mongoose';

const shippingOrderSchema = new Schema(
  {
    number: { type: String, required: true, unique: true },
    branchId: { type: Schema.Types.ObjectId, ref: 'Branch', required: true, index: true },
    customerId: { type: Schema.Types.ObjectId, ref: 'Customer', required: true, index: true },
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    address: { type: String, trim: true, required: true },
    phone: { type: String, trim: true, default: '' },
    note: { type: String, trim: true, default: '' },
    subtotal: { type: Number, required: true, min: 0 },
    deliveryFee: { type: Number, default: 0, min: 0 },
    total: { type: Number, required: true, min: 0 },
    totalCost: { type: Number, required: true, min: 0 },
    collectedAmount: { type: Number, default: 0, min: 0 },
    status: {
      type: String,
      enum: ['pending', 'dispatched', 'delivered', 'cancelled'],
      default: 'pending',
      index: true,
    },
    idempotencyKey: { type: String, required: true, unique: true },
    dispatchedAt: { type: Date, default: null },
    deliveredAt: { type: Date, default: null },
    cancelledAt: { type: Date, default: null },
    date: { type: Date, default: Date.now, index: true },
  },
  { timestamps: true },
);
export type ShippingOrderDoc = InferSchemaType<typeof shippingOrderSchema>;
export const ShippingOrder = model('ShippingOrder', shippingOrderSchema);

const shippingItemSchema = new Schema(
  {
    shippingOrderId: { type: Schema.Types.ObjectId, ref: 'ShippingOrder', required: true, index: true },
    variantId: { type: Schema.Types.ObjectId, ref: 'ProductVariant', required: true },
    productName: { type: String, required: true },
    color: { type: String, required: true },
    size: { type: String, required: true },
    quantity: { type: Number, required: true, min: 1 },
    unitPrice: { type: Number, required: true, min: 0 },
    unitCost: { type: Number, required: true, min: 0 },
    lineTotal: { type: Number, required: true, min: 0 },
  },
  { timestamps: true },
);
export type ShippingItemDoc = InferSchemaType<typeof shippingItemSchema>;
export const ShippingItem = model('ShippingItem', shippingItemSchema);
