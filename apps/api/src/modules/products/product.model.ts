import { Schema, model, type InferSchemaType } from 'mongoose';

const categorySchema = new Schema(
  {
    name: { type: String, required: true, unique: true, trim: true },
    parentId: { type: Schema.Types.ObjectId, ref: 'Category', default: null },
    sortOrder: { type: Number, default: 0 },
    isActive: { type: Boolean, default: true },
  },
  { timestamps: true },
);
export const Category = model('Category', categorySchema);

const productSchema = new Schema(
  {
    name: { type: String, required: true, trim: true },
    sku: { type: String, required: true, unique: true, uppercase: true, trim: true },
    description: { type: String, trim: true, default: '' },
    categoryId: { type: Schema.Types.ObjectId, ref: 'Category', required: true, index: true },
    images: [{ type: String }],
    /** Default prices in minor units; variants may override. */
    purchasePrice: { type: Number, required: true, min: 0 },
    salePrice: { type: Number, required: true, min: 0 },
    minStockLevel: { type: Number, default: 5, min: 0 },
    status: { type: String, enum: ['active', 'inactive'], default: 'active', index: true },
  },
  { timestamps: true },
);
productSchema.index({ name: 'text', sku: 'text' });
export type ProductDoc = InferSchemaType<typeof productSchema>;
export const Product = model('Product', productSchema);

const variantSchema = new Schema(
  {
    productId: { type: Schema.Types.ObjectId, ref: 'Product', required: true, index: true },
    color: { type: String, required: true, trim: true },
    size: { type: String, required: true, trim: true },
    sku: { type: String, required: true, unique: true, uppercase: true, trim: true },
    /** Independent barcode per variant (generated internal EAN-13 or manufacturer). */
    barcode: { type: String, required: true, unique: true, trim: true },
    purchasePrice: { type: Number, default: null, min: 0 },
    salePrice: { type: Number, default: null, min: 0 },
    /** Weighted-average cost in minor units, updated by purchases (Phase 5). */
    avgCost: { type: Number, default: 0, min: 0 },
    isActive: { type: Boolean, default: true },
  },
  { timestamps: true },
);
variantSchema.index({ productId: 1, color: 1, size: 1 }, { unique: true });
export type VariantDoc = InferSchemaType<typeof variantSchema>;
export const ProductVariant = model('ProductVariant', variantSchema);

/** Atomic sequences: barcode generation now, document numbers in later phases. */
const counterSchema = new Schema({
  key: { type: String, required: true, unique: true },
  seq: { type: Number, default: 0 },
});
export const Counter = model('Counter', counterSchema);

export async function nextSequence(key: string): Promise<number> {
  const counter = await Counter.findOneAndUpdate(
    { key },
    { $inc: { seq: 1 } },
    { upsert: true, new: true },
  );
  return counter.seq;
}
