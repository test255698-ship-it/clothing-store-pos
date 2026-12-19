import { PERMISSIONS } from '@pos/shared';
import { Schema, model, type InferSchemaType } from 'mongoose';

const roleSchema = new Schema(
  {
    name: { type: String, required: true, unique: true, trim: true },
    description: { type: String, trim: true, default: '' },
    permissions: {
      type: [String],
      enum: [...PERMISSIONS],
      default: [],
    },
    /** System roles (admin/cashier/warehouse/accountant) cannot be deleted. */
    isSystem: { type: Boolean, default: false },
  },
  { timestamps: true },
);

export type RoleDoc = InferSchemaType<typeof roleSchema>;
export const Role = model('Role', roleSchema);
