import { Schema, model, type InferSchemaType } from 'mongoose';

const branchSchema = new Schema(
  {
    name: { type: String, required: true, trim: true },
    /** Short code used in document numbers, e.g. INV-B1-2026-000001 */
    code: { type: String, required: true, unique: true, uppercase: true, trim: true },
    address: { type: String, trim: true, default: '' },
    phone: { type: String, trim: true, default: '' },
    isMain: { type: Boolean, default: false },
    isActive: { type: Boolean, default: true },
  },
  { timestamps: true },
);

export type BranchDoc = InferSchemaType<typeof branchSchema>;
export const Branch = model('Branch', branchSchema);
