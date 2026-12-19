import type { AuthUser } from './auth-context.js';
import { ApiError } from './errors.js';

/**
 * Cashier manual-discount limit, enforced on the SERVER.
 * Phase 6 checkout calls this again at sale creation — the POS preview
 * endpoint (POST /pos/discount-check) is advisory only.
 * Super admins are not limited by their personal cap.
 */
export function assertDiscountAllowed(user: AuthUser, requestedPercent: number): void {
  if (!Number.isFinite(requestedPercent) || requestedPercent < 0 || requestedPercent > 100) {
    throw ApiError.badRequest('نسبة الخصم يجب أن تكون بين 0 و100');
  }
  if (user.isSuperAdmin) return;
  if (requestedPercent > user.maxDiscountPercent) {
    throw new ApiError(
      403,
      'DISCOUNT_LIMIT_EXCEEDED',
      `تجاوزت حد الخصم المسموح لك (${user.maxDiscountPercent}%). يحتاج خصم أكبر إلى موافقة المدير.`,
      { maxDiscountPercent: user.maxDiscountPercent, requestedPercent },
    );
  }
}
