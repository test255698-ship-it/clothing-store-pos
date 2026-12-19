import bcrypt from 'bcryptjs';
import { Router } from 'express';
import { isValidObjectId } from 'mongoose';
import { z } from 'zod';
import { asyncHandler } from '../../common/async-handler.js';
import { escapeRegExp, paginationQuery, parseQuery, searchQuery } from '../../common/query.js';
import { ApiError } from '../../common/errors.js';
import { requireAuth, requirePermission } from '../../common/middleware/auth.js';
import { writeAudit } from '../audit/audit.model.js';
import { revokeAllUserSessions } from '../auth/token.service.js';
import { Branch } from '../branches/branch.model.js';
import { Role } from '../roles/role.model.js';
import { User } from './user.model.js';

export const userRouter = Router();
userRouter.use(requireAuth);

const objectId = z.string().refine(isValidObjectId, 'معرّف غير صالح');

const createUserSchema = z.object({
  name: z.string().trim().min(2, 'الاسم مطلوب'),
  username: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9._-]{3,30}$/, 'اسم المستخدم أحرف إنجليزية وأرقام (3-30)'),
  password: z.string().min(8, 'كلمة المرور 8 أحرف على الأقل'),
  roleId: objectId,
  branchIds: z.array(objectId).default([]),
  isSuperAdmin: z.boolean().default(false),
  maxDiscountPercent: z.number().min(0).max(100).default(0),
});

const updateUserSchema = createUserSchema
  .omit({ password: true, username: true })
  .partial()
  .extend({ isActive: z.boolean().optional(), password: z.string().min(8).optional() });

async function validateRoleAndBranches(roleId?: string, branchIds?: string[]): Promise<void> {
  if (roleId) {
    const role = await Role.findById(roleId).lean();
    if (!role) throw ApiError.badRequest('الدور المحدد غير موجود');
  }
  if (branchIds && branchIds.length > 0) {
    const count = await Branch.countDocuments({ _id: { $in: branchIds } });
    if (count !== new Set(branchIds).size) throw ApiError.badRequest('أحد الفروع المحددة غير موجود');
  }
}

function serialize(u: Record<string, unknown>, roleName?: string) {
  return {
    id: String(u._id),
    name: u.name,
    username: u.username,
    roleId: String(u.roleId),
    roleName: roleName ?? null,
    branchIds: ((u.branchIds as unknown[]) ?? []).map(String),
    isSuperAdmin: u.isSuperAdmin,
    maxDiscountPercent: u.maxDiscountPercent,
    isActive: u.isActive,
    mustChangePassword: u.mustChangePassword,
    lastLoginAt: u.lastLoginAt,
    createdAt: u.createdAt,
  };
}

userRouter.get(
  '/',
  requirePermission('users.view'),
  asyncHandler(async (req, res) => {
    const { page, limit, search = '' } = parseQuery(req, { ...paginationQuery(), search: searchQuery });
    const filter: Record<string, unknown> = {};
    if (search) filter.$or = [{ name: new RegExp(escapeRegExp(search), 'i') }, { username: new RegExp(escapeRegExp(search), 'i') }];
    // Branch-scoped managers only see users of their branches (super admin sees all).
    if (!req.user!.isSuperAdmin) {
      filter.$or = [...((filter.$or as unknown[]) ?? []), { branchIds: { $in: req.user!.branchIds } }];
      if (!search) filter.$or = [{ branchIds: { $in: req.user!.branchIds } }];
    }
    const [users, total] = await Promise.all([
      User.find(filter).sort({ name: 1 }).skip((page - 1) * limit).limit(limit).lean(),
      User.countDocuments(filter),
    ]);
    const roles = await Role.find({ _id: { $in: users.map((u) => u.roleId) } }).lean();
    const roleName = new Map(roles.map((r) => [String(r._id), r.name]));
    res.json({
      success: true,
      data: users.map((u) => serialize(u as unknown as Record<string, unknown>, roleName.get(String(u.roleId)))),
      meta: { page, limit, total, totalPages: Math.ceil(total / limit) },
    });
  }),
);

userRouter.post(
  '/',
  requirePermission('users.manage'),
  asyncHandler(async (req, res) => {
    const input = createUserSchema.parse(req.body);
    // Only a super admin may create another super admin or assign branches
    // outside their own scope.
    if (input.isSuperAdmin && !req.user!.isSuperAdmin) {
      throw ApiError.forbidden('فقط المدير الرئيسي يستطيع إنشاء مدير رئيسي');
    }
    if (!req.user!.isSuperAdmin) {
      const outside = input.branchIds.filter((b) => !req.user!.branchIds.includes(b));
      if (outside.length > 0) throw ApiError.forbidden('لا تستطيع إسناد فروع خارج نطاقك');
    }
    await validateRoleAndBranches(input.roleId, input.branchIds);
    const user = await User.create({
      name: input.name,
      username: input.username,
      passwordHash: await bcrypt.hash(input.password, 12),
      roleId: input.roleId,
      branchIds: input.branchIds,
      isSuperAdmin: input.isSuperAdmin,
      maxDiscountPercent: input.maxDiscountPercent,
      mustChangePassword: true,
    });
    await writeAudit({ userId: req.user!.id, action: 'user.create', entityType: 'User', entityId: String(user._id), details: { username: user.username }, ip: req.ip ?? '' });
    res.status(201).json({ success: true, data: serialize(user.toObject() as unknown as Record<string, unknown>) });
  }),
);

userRouter.put(
  '/:id',
  requirePermission('users.manage'),
  asyncHandler(async (req, res) => {
    const input = updateUserSchema.parse(req.body);
    const target = await User.findById(req.params.id);
    if (!target) throw ApiError.notFound('المستخدم غير موجود');

    if (input.isSuperAdmin && !req.user!.isSuperAdmin) {
      throw ApiError.forbidden('فقط المدير الرئيسي يستطيع منح صلاحية مدير رئيسي');
    }
    // Protect the last active super admin from deactivation/demotion.
    const losingSuper =
      target.isSuperAdmin && (input.isSuperAdmin === false || input.isActive === false);
    if (losingSuper) {
      const others = await User.countDocuments({
        isSuperAdmin: true,
        isActive: true,
        _id: { $ne: target._id },
      });
      if (others === 0) throw ApiError.conflict('لا يمكن تعطيل أو تخفيض آخر مدير رئيسي مفعّل');
    }
    if (String(target._id) === req.user!.id && input.isActive === false) {
      throw ApiError.conflict('لا تستطيع تعطيل حسابك بنفسك');
    }

    await validateRoleAndBranches(input.roleId, input.branchIds);
    const { password, ...rest } = input;
    Object.assign(target, rest);
    if (password) {
      target.passwordHash = await bcrypt.hash(password, 12);
      target.mustChangePassword = true;
    }
    await target.save();
    if (password || input.isActive === false) await revokeAllUserSessions(String(target._id));
    await writeAudit({ userId: req.user!.id, action: 'user.update', entityType: 'User', entityId: String(target._id), details: { fields: Object.keys(input) }, ip: req.ip ?? '' });
    res.json({ success: true, data: serialize(target.toObject() as unknown as Record<string, unknown>) });
  }),
);
