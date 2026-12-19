import mongoose from 'mongoose';
import { logger } from './logger.js';

export async function connectDatabase(uri: string): Promise<void> {
  mongoose.set('strictQuery', true);
  await mongoose.connect(uri, {
    serverSelectionTimeoutMS: 10_000,
  });
  const { host, name } = mongoose.connection;
  logger.info({ host, db: name }, 'Connected to MongoDB');
}

export async function disconnectDatabase(): Promise<void> {
  await mongoose.disconnect();
}

export interface DatabaseHealth {
  connected: boolean;
  dbName: string | null;
  replicaSet: string | null;
  /** Financial/inventory operations require multi-document transactions. */
  transactionsSupported: boolean;
}

export async function checkDatabaseHealth(): Promise<DatabaseHealth> {
  const conn = mongoose.connection;
  if (conn.readyState !== 1 || !conn.db) {
    return { connected: false, dbName: null, replicaSet: null, transactionsSupported: false };
  }
  // `hello` reveals replica-set membership (setName). A standalone mongod has
  // no setName and does NOT support transactions — we surface that loudly
  // instead of failing later inside a sale.
  const hello = await conn.db.admin().command({ hello: 1 });
  const replicaSet: string | null = typeof hello.setName === 'string' ? hello.setName : null;
  return {
    connected: true,
    dbName: conn.name,
    replicaSet,
    transactionsSupported: replicaSet !== null,
  };
}
