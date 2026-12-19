import { createApp } from './app.js';
import { checkDatabaseHealth, connectDatabase, disconnectDatabase } from './config/database.js';
import { loadEnv } from './config/env.js';
import { logger } from './config/logger.js';

async function main(): Promise<void> {
  const env = loadEnv();
  await connectDatabase(env.MONGODB_URI);

  const db = await checkDatabaseHealth();
  if (!db.transactionsSupported) {
    logger.warn(
      'MongoDB is NOT a replica set — multi-document transactions are unavailable. ' +
        'Financial/inventory operations require a replica set (Atlas or `npm run db:dev`).',
    );
  }

  // Optional scheduled backups (settings.backupIntervalHours > 0)
  const { Settings } = await import('./modules/system/system.model.js');
  const { createBackupFile } = await import('./modules/system/backup.service.js');
  const { Backup } = await import('./modules/system/system.model.js');
  const scheduleBackup = async () => {
    const settings = await Settings.findOne({ key: 'store' }).lean();
    const hours = settings?.backupIntervalHours ?? 0;
    if (hours > 0) {
      setTimeout(
        () => {
          void createBackupFile()
            .then((result) => Backup.create({ ...result, note: 'مجدولة' }))
            .then(() => logger.info('Scheduled backup completed'))
            .catch((err: unknown) => logger.error({ err }, 'Scheduled backup failed'))
            .finally(() => void scheduleBackup());
        },
        hours * 3600_000,
      ).unref();
    }
  };
  void scheduleBackup();

  const app = createApp(env);
  const server = app.listen(env.PORT, () => {
    logger.info({ port: env.PORT, env: env.NODE_ENV }, 'API listening');
  });

  const shutdown = (signal: string) => {
    logger.info({ signal }, 'Shutting down');
    server.close(() => {
      void disconnectDatabase().then(() => process.exit(0));
    });
    setTimeout(() => process.exit(1), 10_000).unref();
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

main().catch((err: unknown) => {
  logger.fatal({ err }, 'Failed to start API');
  process.exit(1);
});
