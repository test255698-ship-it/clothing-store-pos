import { existsSync } from 'node:fs';
import path from 'node:path';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import express, { type Express } from 'express';
import rateLimit from 'express-rate-limit';
import helmet from 'helmet';
import { pinoHttp } from 'pino-http';
import { errorHandler, notFoundHandler } from './common/middleware/error-handler.js';
import type { Env } from './config/env.js';
import { logger } from './config/logger.js';
import { createApiRouter } from './modules/index.js';
import { uploadsDir } from './modules/uploads/upload.routes.js';

export function createApp(env: Env): Express {
  const app = express();
  app.locals.env = env;
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  app.use(helmet());
  app.use(
    '/api',
    rateLimit({
      windowMs: 60_000,
      limit: env.NODE_ENV === 'test' ? 100_000 : 600,
      standardHeaders: true,
      legacyHeaders: false,
      message: { success: false, error: { code: 'RATE_LIMITED', message: 'طلبات كثيرة، حاول بعد قليل' } },
    }),
  );
  app.use(
    cors({
      origin: env.WEB_ORIGIN,
      credentials: true, // HttpOnly auth cookies (Phase 3)
    }),
  );
  app.use(express.json({ limit: '1mb' }));
  app.use(cookieParser());
  app.use(pinoHttp({ logger, autoLogging: { ignore: (req) => req.url === '/api/v1/health' } }));

  app.use('/uploads', express.static(uploadsDir, { maxAge: '7d', immutable: true }));
  app.use('/api/v1', createApiRouter());

  // Production: serve the built frontend from the same origin (cookies stay first-party).
  const webDist =
    process.env.WEB_DIST ??
    [
      path.resolve(process.cwd(), 'apps/web/dist'),
      path.resolve(process.cwd(), '../web/dist'),
      path.resolve(process.cwd(), 'web/dist'),
    ].find((candidate) => existsSync(candidate)) ??
    path.resolve(process.cwd(), 'apps/web/dist');
  if (env.NODE_ENV === 'production' && existsSync(webDist)) {
    app.use(express.static(webDist, { maxAge: '1d' }));
    app.get(/^(?!\/api\/|\/uploads\/).*/, (_req, res) => {
      res.sendFile(path.join(webDist, 'index.html'));
    });
  }

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
