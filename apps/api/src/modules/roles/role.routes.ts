import { PERMISSIONS } from '@pos/shared';
import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler } from '../../common/async-handler.js';
import { ApiError } from '../../common/errors.js';
import { requireAuth, requirePermission } from '../../common/middleware/auth.js';
import { writeAudit } from '../audit/audit.model.js';
import { User } from '../users/user.model.js';
import { Role } from './role.model.js';

export const roleRouter = Router();
roleRouter.use(requireAuth);

const roleSchema = z.object({
  name: z.string().trim().min(2, 'اسم الدور مطلوب'),
  description: z.string().trim().max(300).optional().default(''),
  permissions: z.array(z.enum(PERMISSIONS)).default([]),
});

function serialize(r: Record<string, unknown>) {
  return {
    id: String(r._id),
    name: r.name,
    description: r.description,
    permissions: r.permissions,
    isSystem: r.isSystem,
  };
}

roleRouter.get(
  '/',
  requirePermission('roles.view'),
  asyncHandler(async (_req, res) => {
    const roles = await Role.find().sort({ name: 1 }).lean();
    res.json({ success: true, data: roles.map((r) => serialize(r as unknown as Record<string, unknown>)) });
  }),
);

roleRouter.post(
  '/',
  requirePermission('roles.manage'),
  asyncHandler(async (req, res) => {
    const input = roleSchema.parse(req.body);
    const role = await Role.create({ ...input, isSystem: false });
    await writeAudit({ userId: req.user!.id, action: 'role.create', entityType: 'Role', entityId: String(role._id), ip: req.ip ?? '' });
    res.status(201).json({ success: true, data: serialize(role.toObject() as unknown as Record<string, unknown>) });
  }),
);

roleRouter.put(
  '/:id',
  requirePermission('roles.manage'),
  asyncHandler(async (req, res) => {
    const input = roleSchema.partial().parse(req.body);
    const role = await Role.findByIdAndUpdate(req.params.id, input, { new: true, runValidators: true }).lean();
    if (!role) throw ApiError.notFound('الدور غير موجود');
    await writeAudit({ userId: req.user!.id, action: 'role.update', entityType: 'Role', entityId: String(req.params.id), details: { permissions: input.permissions }, ip: req.ip ?? '' });
    res.json({ success: true, data: serialize(role as unknown as Record<string, unknown>) });
  }),
);

roleRouter.delete(
  '/:id',
  requirePermission('roles.manage'),
  asyncHandler(async (req, res) => {
    const role = await Role.findById(req.params.id);
    if (!role) throw ApiError.notFound('الدور غير موجود');
    if (role.isSystem) throw ApiError.conflict('لا يمكن حذف دور نظام أساسي');
    const inUse = await User.countDocuments({ roleId: role._id });
    if (inUse > 0) throw ApiError.conflict(`الدور مستخدم من ${inUse} مستخدم، انقلهم لدور آخر أولًا`);
    await role.deleteOne();
    await writeAudit({ userId: req.user!.id, action: 'role.delete', entityType: 'Role', entityId: String(req.params.id), ip: req.ip ?? '' });
    res.json({ success: true, data: { deleted: true } });
  }),
);
