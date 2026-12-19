import type { Permission } from '@pos/shared';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { envFromRequest } from '../../config/env.js';
import { Role } from '../../modules/roles/role.model.js';
import { User } from '../../modules/users/user.model.js';
import { ACCESS_COOKIE, verifyAccessToken } from '../../modules/auth/token.service.js';
import { canAccessBranch, hasPermission, type AuthUser } from '../auth-context.js';
import { ApiError } from '../errors.js';

/**
 * Authentication: verify JWT cookie, then load the CURRENT user + role from
 * the database on every request — deactivation and permission changes take
 * effect immediately, not when the token expires.
 */
export async function requireAuth(req: Request, _res: Response, next: NextFunction): Promise<void> {
  try {
    const token = (req.cookies as Record<string, string> | undefined)?.[ACCESS_COOKIE];
    if (!token) throw ApiError.unauthorized();

    const userId = verifyAccessToken(envFromRequest(req), token);
    if (!userId) throw ApiError.unauthorized('انتهت الجلسة، سجّل الدخول من جديد');

    const user = await User.findById(userId).lean();
    if (!user || !user.isActive) throw ApiError.unauthorized('الحساب غير مفعّل');

    const role = await Role.findById(user.roleId).lean();
    if (!role) throw ApiError.unauthorized('الدور غير موجود');

    req.user = {
      id: String(user._id),
      name: user.name,
      username: user.username,
      roleId: String(user.roleId),
      roleName: role.name,
      permissions: (role.permissions ?? []) as Permission[],
      branchIds: (user.branchIds ?? []).map(String),
      isSuperAdmin: user.isSuperAdmin ?? false,
      maxDiscountPercent: user.maxDiscountPercent ?? 0,
      mustChangePassword: user.mustChangePassword ?? false,
    };
    next();
  } catch (err) {
    next(err);
  }
}

export function requirePermission(...permissions: Permission[]): RequestHandler {
  return (req, _res, next) => {
    if (!req.user) return next(ApiError.unauthorized());
    const allowed = permissions.some((p) => hasPermission(req.user as AuthUser, p));
    if (!allowed) return next(ApiError.forbidden());
    next();
  };
}

/**
 * Branch-scope guard. Reads the target branch from (in order) route param,
 * query, body, or x-branch-id header and rejects access outside the user's
 * assigned branches. Super admin passes for any branch.
 * When no branch is specified and the user is branch-scoped, `req.branchScope`
 * semantics are handled by services via `scopedBranchIds()`.
 */
export function requireBranchAccess(source: 'param' | 'query' | 'body' | 'header' = 'param', key = 'branchId'): RequestHandler {
  return (req, _res, next) => {
    if (!req.user) return next(ApiError.unauthorized());
    const raw =
      source === 'param'
        ? req.params[key]
        : source === 'query'
          ? (req.query[key] as string | undefined)
          : source === 'body'
            ? (req.body as Record<string, unknown> | undefined)?.[key]
            : req.header('x-branch-id');
    if (typeof raw !== 'string' || !raw) return next(ApiError.badRequest('يجب تحديد الفرع'));
    if (!canAccessBranch(req.user, raw)) {
      return next(ApiError.forbidden('ليس لديك صلاحية الوصول إلى هذا الفرع'));
    }
    next();
  };
}

/**
 * Branch ids a list/report query may include:
 * - super admin with a requested branch → [that branch]; without → null (all)
 * - scoped user with a requested branch → [that branch] if assigned, else throw
 * - scoped user without → their assigned branches
 */
export function scopedBranchIds(user: AuthUser, requested?: string | null): string[] | null {
  if (requested) {
    if (!canAccessBranch(user, requested)) {
      throw ApiError.forbidden('ليس لديك صلاحية الوصول إلى هذا الفرع');
    }
    return [requested];
  }
  return user.isSuperAdmin ? null : user.branchIds;
}
