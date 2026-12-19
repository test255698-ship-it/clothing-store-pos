import { objectIdQuery, parseQuery } from '../../common/query.js';
import { Router } from 'express';
import { isValidObjectId } from 'mongoose';
import { z } from 'zod';
import { asyncHandler } from '../../common/async-handler.js';
import { canAccessBranch } from '../../common/auth-context.js';
import { ApiError } from '../../common/errors.js';
import { requireAuth, requireBranchAccess, requirePermission, scopedBranchIds } from '../../common/middleware/auth.js';
import { writeAudit } from '../audit/audit.model.js';
import { Branch } from './branch.model.js';

export const branchRouter = Router();
branchRouter.use(requireAuth);

const branchSchema = z.object({
  name: z.string().trim().min(2, 'اسم الفرع مطلوب'),
  code: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z0-9-]{2,10}$/, 'رمز الفرع أحرف إنجليزية وأرقام (2-10)'),
  address: z.string().trim().max(300).optional().default(''),
  phone: z.string().trim().max(30).optional().default(''),
  isMain: z.boolean().optional().default(false),
});

function serialize(b: Record<string, unknown>) {
  return {
    id: String(b._id),
    name: b.name,
    code: b.code,
    address: b.address,
    phone: b.phone,
    isMain: b.isMain,
    isActive: b.isActive,
    createdAt: b.createdAt,
  };
}

/** Scoped list: branch users see only their branches; super admin sees all. */
branchRouter.get(
  '/',
  requirePermission('branches.view'),
  asyncHandler(async (req, res) => {
    const ids = scopedBranchIds(req.user!, parseQuery(req, { branchId: objectIdQuery.optional() }).branchId ?? null);
    const filter: Record<string, unknown> = {};
    if (ids) filter._id = { $in: ids };
    const branches = await Branch.find(filter).sort({ isMain: -1, name: 1 }).lean();
    res.json({ success: true, data: branches.map(serialize) });
  }),
);

branchRouter.get(
  '/:branchId',
  requirePermission('branches.view'),
  requireBranchAccess('param', 'branchId'),
  asyncHandler(async (req, res) => {
    if (!isValidObjectId(req.params.branchId)) throw ApiError.notFound('الفرع غير موجود');
    const branch = await Branch.findById(req.params.branchId).lean();
    if (!branch) throw ApiError.notFound('الفرع غير موجود');
    res.json({ success: true, data: serialize(branch as unknown as Record<string, unknown>) });
  }),
);

branchRouter.post(
  '/',
  requirePermission('branches.manage'),
  asyncHandler(async (req, res) => {
    const input = branchSchema.parse(req.body);
    if (input.isMain) await Branch.updateMany({}, { isMain: false });
    const branch = await Branch.create(input);
    await writeAudit({ userId: req.user!.id, action: 'branch.create', entityType: 'Branch', entityId: String(branch._id), details: { code: branch.code }, ip: req.ip ?? '' });
    res.status(201).json({ success: true, data: serialize(branch.toObject() as unknown as Record<string, unknown>) });
  }),
);

branchRouter.put(
  '/:branchId',
  requirePermission('branches.manage'),
  asyncHandler(async (req, res) => {
    if (!canAccessBranch(req.user!, String(req.params.branchId))) throw ApiError.forbidden('ليس لديك صلاحية الوصول إلى هذا الفرع');
    const input = branchSchema.partial().extend({ isActive: z.boolean().optional() }).parse(req.body);
    if (input.isMain) await Branch.updateMany({}, { isMain: false });
    const branch = await Branch.findByIdAndUpdate(req.params.branchId, input, { new: true, runValidators: true }).lean();
    if (!branch) throw ApiError.notFound('الفرع غير موجود');
    await writeAudit({ userId: req.user!.id, action: 'branch.update', entityType: 'Branch', entityId: String(req.params.branchId), details: input, ip: req.ip ?? '' });
    res.json({ success: true, data: serialize(branch as unknown as Record<string, unknown>) });
  }),
);
