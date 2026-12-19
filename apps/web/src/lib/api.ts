import type { ApiResponse, Permission } from '@pos/shared';

export class ApiClientError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

let refreshing: Promise<boolean> | null = null;

async function tryRefresh(): Promise<boolean> {
  refreshing ??= fetch('/api/v1/auth/refresh', { method: 'POST', credentials: 'include' })
    .then((r) => r.ok)
    .catch(() => false)
    .finally(() => {
      refreshing = null;
    });
  return refreshing;
}

async function request<T>(path: string, init: RequestInit = {}, retry = true): Promise<T> {
  const res = await fetch(path, {
    credentials: 'include',
    headers: { 'Content-Type': 'application/json', ...(init.headers ?? {}) },
    ...init,
  });
  if (res.status === 401 && retry && !path.includes('/auth/')) {
    if (await tryRefresh()) return request<T>(path, init, false);
  }
  const body = (await res.json().catch(() => null)) as ApiResponse<T> | null;
  if (!body || !body.success) {
    throw new ApiClientError(
      res.status,
      body && !body.success ? body.error.code : 'UNKNOWN',
      body && !body.success ? body.error.message : 'حدث خطأ غير متوقع',
    );
  }
  return body.data;
}

export const apiGet = <T>(path: string) => request<T>(path);
export const apiPost = <T>(path: string, data?: unknown) =>
  request<T>(path, { method: 'POST', body: data === undefined ? undefined : JSON.stringify(data) });
export const apiPut = <T>(path: string, data: unknown) =>
  request<T>(path, { method: 'PUT', body: JSON.stringify(data) });
export const apiDelete = <T>(path: string) => request<T>(path, { method: 'DELETE' });

export interface MeUser {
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

export interface MeBranch {
  id: string;
  name: string;
  code: string;
  isMain: boolean;
}

export interface MeResponse {
  user: MeUser;
  branches: MeBranch[];
}

export function can(user: MeUser | undefined, permission: Permission): boolean {
  return !!user && (user.isSuperAdmin || user.permissions.includes(permission));
}
