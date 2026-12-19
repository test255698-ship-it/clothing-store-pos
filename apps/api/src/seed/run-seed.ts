import { connectDatabase, disconnectDatabase } from '../config/database.js';
import { loadEnv } from '../config/env.js';
import { logger } from '../config/logger.js';
import { seedFoundation } from './seed.js';

const env = loadEnv();
await connectDatabase(env.MONGODB_URI);
if (process.env.NODE_ENV === 'production' && process.env.ALLOW_DEMO_SEED !== 'true') {
    throw new Error(
      'Refusing demo seed in production. Create the super admin with strong SEED_*_PASSWORD values and ALLOW_DEMO_SEED=true once, then remove it.',
    );
  }
  await seedFoundation();
logger.info('Foundation seed complete (roles, main branch, demo users)');
await disconnectDatabase();
