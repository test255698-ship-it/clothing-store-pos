import { createGzip, gunzipSync } from 'node:zlib';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import mongoose from 'mongoose';

/**
 * Full-database backup as gzipped JSON of every collection (EJSON-safe via
 * a replacer for ObjectId/Date). Files live outside the web root in
 * apps/api/backups and are only reachable through authenticated admin APIs.
 */
export function backupDir(): string {
  return process.env.BACKUP_DIR ?? path.resolve(process.cwd(), 'backups');
}

function serialize(value: unknown): unknown {
  if (value instanceof mongoose.Types.ObjectId) return { $oid: value.toString() };
  if (value instanceof Date) return { $date: value.toISOString() };
  if (Array.isArray(value)) return value.map(serialize);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, serialize(v)]),
    );
  }
  return value;
}

function deserialize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(deserialize);
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    if (typeof obj.$oid === 'string' && Object.keys(obj).length === 1) {
      return new mongoose.Types.ObjectId(obj.$oid);
    }
    if (typeof obj.$date === 'string' && Object.keys(obj).length === 1) {
      return new Date(obj.$date);
    }
    return Object.fromEntries(Object.entries(obj).map(([k, v]) => [k, deserialize(v)]));
  }
  return value;
}

export async function createBackupFile(): Promise<{
  fileName: string;
  sizeBytes: number;
  collections: number;
  documents: number;
}> {
  const db = mongoose.connection.db;
  if (!db) throw new Error('قاعدة البيانات غير متصلة');
  const collections = await db.listCollections().toArray();
  const dump: Record<string, unknown[]> = {};
  let documents = 0;
  for (const { name } of collections) {
    const docs = await db.collection(name).find().toArray();
    dump[name] = docs.map(serialize);
    documents += docs.length;
  }
  const payload = JSON.stringify({
    createdAt: new Date().toISOString(),
    database: db.databaseName,
    collections: dump,
  });
  const gzipped = await new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = [];
    const gzip = createGzip();
    gzip.on('data', (chunk: Buffer) => chunks.push(chunk));
    gzip.on('end', () => resolve(Buffer.concat(chunks)));
    gzip.on('error', reject);
    gzip.end(payload);
  });
  await mkdir(backupDir(), { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const fileName = `backup-${stamp}.json.gz`;
  const filePath = path.join(backupDir(), fileName);
  await writeFile(filePath, gzipped, { mode: 0o600 });
  const { size } = await stat(filePath);
  return { fileName, sizeBytes: size, collections: collections.length, documents };
}

/**
 * Restore into a SEPARATE database for verification. Refuses to target the
 * live database name — production restore is a deliberate manual operation
 * documented in the README, never an API accident.
 */
export async function restoreBackupToTestDatabase(
  fileName: string,
  targetDatabase: string,
): Promise<{ collections: number; documents: number }> {
  const liveName = mongoose.connection.db?.databaseName;
  if (!targetDatabase || targetDatabase === liveName) {
    throw new Error('الاستعادة عبر API مسموحة فقط في قاعدة منفصلة للاختبار، لا في قاعدة التشغيل');
  }
  if (!/^[\w-]+$/.test(targetDatabase)) throw new Error('اسم قاعدة غير صالح');
  const safeName = path.basename(fileName);
  const raw = await readFile(path.join(backupDir(), safeName));
  const parsed = JSON.parse(gunzipSync(raw).toString('utf8')) as {
    collections: Record<string, unknown[]>;
  };
  const target = mongoose.connection.useDb(targetDatabase, { useCache: false });
  let documents = 0;
  let collections = 0;
  for (const [name, docs] of Object.entries(parsed.collections)) {
    await target.db!.collection(name).deleteMany({});
    if (docs.length > 0) {
      await target.db!.collection(name).insertMany(docs.map(deserialize) as Record<string, unknown>[]);
    }
    documents += docs.length;
    collections += 1;
  }
  return { collections, documents };
}
