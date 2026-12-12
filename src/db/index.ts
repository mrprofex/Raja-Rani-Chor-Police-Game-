import { Pool, neonConfig } from '@neondatabase/serverless';
import { drizzle, type NeonDatabase } from 'drizzle-orm/neon-serverless';
import ws from 'ws';
import { schema } from './schema.ts';

// Configure WebSocket constructor for Neon serverless pooling in Node.js / Vercel Functions.
// Supports full interactive transactions (`db.transaction`, `SELECT ... FOR UPDATE`).
neonConfig.webSocketConstructor = ws;

export type AppDatabase = NeonDatabase<typeof schema>;
export type AppTransaction = Parameters<Parameters<AppDatabase['transaction']>[0]>[0];

interface GlobalDbCache {
  pool?: Pool;
  db?: AppDatabase;
  connectionString?: string;
}

const globalForDb = globalThis as typeof globalThis & { __rrcpNeonDb?: GlobalDbCache };

function getConfiguredConnectionString(): string | null {
  const url = process.env.DATABASE_URL?.trim();
  return url ? url : null;
}

export function isDatabaseConfigured(): boolean {
  return getConfiguredConnectionString() !== null;
}

export function isPooledNeonConnectionString(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.hostname.includes('-pooler.');
  } catch {
    return false;
  }
}

function parsePoolMax(): number {
  const raw = Number(process.env.DB_POOL_MAX);
  if (Number.isInteger(raw) && raw >= 1 && raw <= 10) return raw;
  // Keep per-instance pool size small for Vercel Function concurrency against Neon pooler
  return 2;
}

/**
 * Lazily returns the shared Neon PostgreSQL Pool.
 * Throws only when called without DATABASE_URL configured so build/lint/tests remain credential-free.
 */
export function getPool(): Pool {
  const connectionString = getConfiguredConnectionString();
  if (!connectionString) {
    throw new Error('DATABASE_URL is not configured. Set it to your pooled Neon PostgreSQL connection string.');
  }

  const cache = globalForDb.__rrcpNeonDb;
  if (cache?.pool && cache.connectionString === connectionString) {
    return cache.pool;
  }

  if (process.env.NODE_ENV === 'production' && !isPooledNeonConnectionString(connectionString)) {
    console.warn(
      '[DB] DATABASE_URL does not appear to use a Neon pooled host (-pooler). Use the pooled connection string for Vercel Functions.'
    );
  }

  const pool = new Pool({
    connectionString,
    max: parsePoolMax(),
    idleTimeoutMillis: 10_000,
    connectionTimeoutMillis: 10_000,
  });

  const db = drizzle({ client: pool, schema });
  globalForDb.__rrcpNeonDb = { pool, db, connectionString };
  return pool;
}

/**
 * Lazily returns the typed Drizzle ORM client backed by the pooled Neon connection.
 */
export function getDatabase(): AppDatabase {
  const connectionString = getConfiguredConnectionString();
  if (!connectionString) {
    throw new Error('DATABASE_URL is not configured. Set it to your pooled Neon PostgreSQL connection string.');
  }

  const cache = globalForDb.__rrcpNeonDb;
  if (cache?.db && cache.connectionString === connectionString) {
    return cache.db;
  }

  getPool();
  return globalForDb.__rrcpNeonDb!.db!;
}

/**
 * Execute work inside a single PostgreSQL transaction on the pooled Neon connection.
 */
export async function withTransaction<T>(fn: (tx: AppTransaction) => Promise<T>): Promise<T> {
  const db = getDatabase();
  return db.transaction(fn);
}

/**
 * Gracefully close the cached pool (used by standalone scripts like migration CLI).
 */
export async function closeDatabase(): Promise<void> {
  const cache = globalForDb.__rrcpNeonDb;
  if (cache?.pool) {
    await cache.pool.end();
    globalForDb.__rrcpNeonDb = undefined;
  }
}
