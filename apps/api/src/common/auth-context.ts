import type { Permission } from '@pos/shared';

/** Authenticated principal attached to every protected request. */
export interface AuthUser {
  id: string;
  name: string;
  username: string;
  roleId: string;
  roleName: string;
  permissions: Permission[];
  branchIds: string[];
  isSuperAdmin: boolean;
  maxDiscountPercent: number;
  mustChangePassword: boolean;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

export function hasPermission(user: AuthUser, permission: Permission): boolean {
  return user.isSuperAdmin || user.permissions.includes(permission);
}

/** Branch-scope rule: super admin = all branches; others only assigned ones. */
export function canAccessBranch(user: AuthUser, branchId: string): boolean {
  return user.isSuperAdmin || user.branchIds.includes(branchId);
}
