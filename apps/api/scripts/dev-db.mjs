/**
 * Local development MongoDB as a single-node REPLICA SET with persistent data
 * (./data/mongo at repo root). Transactions require a replica set; a plain
 * standalone mongod would silently break every financial operation.
 *
 * Usage:  npm run db:dev      (keep this terminal open)
 * Then:   npm run dev         (in another terminal)
 *
 * For production / shared dev, use MongoDB Atlas and set MONGODB_URI instead.
 */
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MongoMemoryReplSet } from 'mongodb-memory-server';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const dbPath = resolve(root, 'data/mongo');
mkdirSync(dbPath, { recursive: true });

const replSet = await MongoMemoryReplSet.create({
  replSet: { count: 1, name: 'rs0', dbName: 'clothing_pos', storageEngine: 'wiredTiger' },
  instanceOpts: [{ port: 27018, dbPath }],
});

console.log('Local MongoDB replica set ready (data persists in ./data/mongo)');
console.log('MONGODB_URI=mongodb://127.0.0.1:27018/clothing_pos?replicaSet=rs0');
console.log('Press Ctrl+C to stop.');

const stop = async () => {
  await replSet.stop({ doCleanup: false });
  process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
