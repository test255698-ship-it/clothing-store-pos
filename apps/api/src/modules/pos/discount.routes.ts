import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler } from '../../common/async-handler.js';
import { assertDiscountAllowed } from '../../common/discount-policy.js';
import { requireAuth, requirePermission } from '../../common/middleware/auth.js';

/**
 * POS discount preview check. The authoritative check runs again inside
 * sale creation (Phase 6) — this endpoint only lets the cashier UI fail fast.
 */
export const discountRouter = Router();

discountRouter.post(
  '/discount-check',
  requireAuth,
  requirePermission('sales.create'),
  asyncHandler(async (req, res) => {
    const { percent } = z.object({ percent: z.number().min(0).max(100) }).parse(req.body);
    assertDiscountAllowed(req.user!, percent);
    res.json({
      success: true,
      data: { allowed: true, percent, maxDiscountPercent: req.user!.maxDiscountPercent },
    });
  }),
);
