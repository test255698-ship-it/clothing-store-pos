import { Schema, model, type InferSchemaType } from 'mongoose';

const promotionSchema = new Schema(
  {
    name: { type: String, required: true, trim: true },
    type: { type: String, enum: ['percent', 'fixed'], required: true },
    /** percent: 0-100; fixed: minor units off the eligible subtotal. */
    value: { type: Number, required: true, min: 0 },
    scope: { type: String, enum: ['all', 'product', 'category'], default: 'all' },
    targetId: { type: Schema.Types.ObjectId, default: null },
    minQuantity: { type: Number, default: 0, min: 0 },
    minSubtotal: { type: Number, default: 0, min: 0 },
    startDate: { type: Date, required: true },
    endDate: { type: Date, required: true },
    priority: { type: Number, default: 0 },
    stackableWithManual: { type: Boolean, default: false },
    isActive: { type: Boolean, default: true },
  },
  { timestamps: true },
);
export type PromotionDoc = InferSchemaType<typeof promotionSchema>;
export const Promotion = model('Promotion', promotionSchema);
