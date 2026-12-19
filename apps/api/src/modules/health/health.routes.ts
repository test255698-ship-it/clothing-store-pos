import { Router } from 'express';
import { asyncHandler } from '../../common/async-handler.js';
import { checkDatabaseHealth } from '../../config/database.js';

export const healthRouter = Router();

/** Liveness: the process is up. Does not touch the database. */
healthRouter.get('/health', (_req, res) => {
  res.json({
    success: true,
    data: { status: 'ok', service: 'clothing-store-pos-api', timestamp: new Date().toISOString() },
  });
});

/**
 * Readiness: database actually connected AND able to run transactions
 * (replica set). Returns 503 when not ready so load balancers / the web UI
 * can tell the difference between "process up" and "system usable".
 */
healthRouter.get(
  '/health/ready',
  asyncHandler(async (_req, res) => {
    const db = await checkDatabaseHealth();
    const ready = db.connected && db.transactionsSupported;
    res.status(ready ? 200 : 503).json({
      success: ready,
      data: {
        status: ready ? 'ready' : 'not-ready',
        database: db,
        timestamp: new Date().toISOString(),
      },
    });
  }),
);
