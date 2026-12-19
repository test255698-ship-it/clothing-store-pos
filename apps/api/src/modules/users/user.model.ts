import { Schema, model, type InferSchemaType } from 'mongoose';

const userSchema = new Schema(
  {
    name: { type: String, required: true, trim: true },
    username: { type: String, required: true, unique: true, lowercase: true, trim: true },
    /** bcrypt hash. select:false so it never leaks in query results. */
    passwordHash: { type: String, required: true, select: false },
    roleId: { type: Schema.Types.ObjectId, ref: 'Role', required: true, index: true },
    /** Branches this user may access. Ignored for super admins (all branches). */
    branchIds: [{ type: Schema.Types.ObjectId, ref: 'Branch' }],
    /** Main manager: all branches + branch management. */
    isSuperAdmin: { type: Boolean, default: false },
    /** Max manual discount % this user may grant (enforced server-side). */
    maxDiscountPercent: { type: Number, default: 0, min: 0, max: 100 },
    isActive: { type: Boolean, default: true },
    mustChangePassword: { type: Boolean, default: false },
    lastLoginAt: { type: Date, default: null },
  },
  { timestamps: true },
);

export type UserDoc = InferSchemaType<typeof userSchema>;
export const User = model('User', userSchema);
