import { Router } from 'express';
import { authRouter } from './auth/auth.routes.js';
import { branchRouter } from './branches/branch.routes.js';
import { categoryRouter } from './categories/category.routes.js';
import { inventoryRouter } from './inventory/inventory.routes.js';
import { productRouter } from './products/product.routes.js';
import { purchaseRouter } from './purchases/purchase.routes.js';
import { customerRouter, registerRouter, saleRouter } from './sales/sale.routes.js';
import { accountingRouter } from './accounting/accounting.routes.js';
import { analyticsRouter } from './analytics/analytics.routes.js';
import { systemRouter } from './system/system.routes.js';
import { promotionRouter, returnRouter, shippingRouter } from './returns/return.routes.js';
import { supplierRouter } from './suppliers/supplier.routes.js';
import { uploadRouter } from './uploads/upload.routes.js';
import { healthRouter } from './health/health.routes.js';
import { discountRouter } from './pos/discount.routes.js';
import { roleRouter } from './roles/role.routes.js';
import { userRouter } from './users/user.routes.js';

/**
 * Module registry. Each domain module owns its routes/controller/service/model
 * and is mounted here as its phase lands:
 *   Phase 3 (done): auth, users, roles, branches (+ discount policy check)
 *   Phase 4: categories, products, inventory (+ barcode labels)
 *   Phase 5: suppliers, purchases
 *   Phase 6: sales (POS), cash-register
 *   Phase 7: returns, promotions, shipping
 *   Phase 8: accounting, customers, expenses
 *   Phase 9: dashboard, reports
 *   Phase 10: audit UI, settings, backup
 */
export function createApiRouter(): Router {
  const router = Router();
  router.use(healthRouter);
  router.use('/auth', authRouter);
  router.use('/branches', branchRouter);
  router.use('/roles', roleRouter);
  router.use('/users', userRouter);
  router.use('/pos', discountRouter);
  router.use('/categories', categoryRouter);
  router.use('/products', productRouter);
  router.use('/inventory', inventoryRouter);
  router.use('/uploads', uploadRouter);
  router.use('/suppliers', supplierRouter);
  router.use('/purchases', purchaseRouter);
  router.use('/customers', customerRouter);
  router.use('/registers', registerRouter);
  router.use('/sales', saleRouter);
  router.use('/returns', returnRouter);
  router.use('/promotions', promotionRouter);
  router.use('/shipping', shippingRouter);
  router.use('/accounting', accountingRouter);
  router.use('/analytics', analyticsRouter);
  router.use('/system', systemRouter);
  return router;
}
