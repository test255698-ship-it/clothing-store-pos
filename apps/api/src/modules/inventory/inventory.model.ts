import { Schema, model, type InferSchemaType } from 'mongoose';

/** Stock is per variant PER BRANCH — branches never share quantities. */
const inventorySchema = new Schema(
  {
    variantId: { type: Schema.Types.ObjectId, ref: 'ProductVariant', required: true },
    branchId: { type: Schema.Types.ObjectId, ref: 'Branch', required: true },
    quantity: { type: Number, default: 0, min: 0 },
    reservedQuantity: { type: Number, default: 0, min: 0 },
  },
  { timestamps: true },
);
inventorySchema.index({ variantId: 1, branchId: 1 }, { unique: true });
inventorySchema.index({ branchId: 1, quantity: 1 });
export type InventoryDoc = InferSchemaType<typeof inventorySchema>;
export const Inventory = model('Inventory', inventorySchema);

export const MOVEMENT_TYPES = [
  'opening',
  'adjustment',
  'stocktake',
  'purchase',
  'sale',
  'return',
  'transfer_out',
  'transfer_in',
  'purchase_cancel',
  'sale_cancel',
] as const;

const stockMovementSchema = new Schema(
  {
    variantId: { type: Schema.Types.ObjectId, ref: 'ProductVariant', required: true },
    branchId: { type: Schema.Types.ObjectId, ref: 'Branch', required: true },
    type: { type: String, enum: [...MOVEMENT_TYPES], required: true },
    quantityDelta: { type: Number, required: true },
    quantityAfter: { type: Number, required: true },
    unitCost: { type: Number, default: 0 },
    sourceType: { type: String, default: null },
    sourceId: { type: String, default: null },
    sourceNumber: { type: String, default: null },
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    note: { type: String, trim: true, default: '' },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);
stockMovementSchema.index({ variantId: 1, createdAt: -1 });
stockMovementSchema.index({ branchId: 1, createdAt: -1 });
stockMovementSchema.index({ sourceType: 1, sourceId: 1 });
export type StockMovementDoc = InferSchemaType<typeof stockMovementSchema>;
export const StockMovement = model('StockMovement', stockMovementSchema);

const stocktakeSchema = new Schema(
  {
    branchId: { type: Schema.Types.ObjectId, ref: 'Branch', required: true, index: true },
    status: { type: String, enum: ['open', 'completed', 'cancelled'], default: 'open', index: true },
    items: [
      {
        variantId: { type: Schema.Types.ObjectId, ref: 'ProductVariant', required: true },
        expectedQuantity: { type: Number, required: true },
        countedQuantity: { type: Number, default: null },
      },
    ],
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    completedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    completedAt: { type: Date, default: null },
    note: { type: String, trim: true, default: '' },
  },
  { timestamps: true },
);
export type StocktakeDoc = InferSchemaType<typeof stocktakeSchema>;
export const Stocktake = model('Stocktake', stocktakeSchema);
