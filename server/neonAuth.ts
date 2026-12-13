import fs from 'node:fs';
import path from 'node:path';
import { eq, sql } from 'drizzle-orm';
import { getApp, getApps, initializeApp } from 'firebase-admin/app';
import { getAuth as getAdminAuth } from 'firebase-admin/auth';
import { getDatabase, isDatabaseConfigured } from '../src/db/index.js';
import { users, type DbUser } from '../src/db/schema.js';
import { verifySessionToken } from './crypto.js';

export class DatabaseNotConfiguredError extends Error {
  constructor() {
    super('Database is not configured. Set the pooled Neon DATABASE_URL environment variable and redeploy.');
    this.name = 'DatabaseNotConfiguredError';
  }
}

function resolveFirebaseProjectId(): string | null {
  const envId =
    process.env.FIREBASE_PROJECT_ID?.trim() ||
    process.env.VITE_FIREBASE_PROJECT_ID?.trim() ||
    '';
  if (envId) return envId;

  try {
    const cfgPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
    if (fs.existsSync(cfgPath)) {
      const raw = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as { projectId?: string };
      if (raw.projectId && raw.projectId !== 'remixed-project-id') {
        return raw.projectId;
      }
    }
  } catch {
    // Ignore missing/unreadable local config file on serverless runtimes
  }
  return null;
}

function ensureFirebaseAdmin() {
  const projectId = resolveFirebaseProjectId();
  if (!projectId) return null;
  const app = getApps().length ? getApp() : initializeApp({ projectId });
  return getAdminAuth(app);
}

/**
 * Verifies a custom HMAC Bearer token or Firebase Google ID token directly against
 * Neon PostgreSQL. Never reads or writes data/store.json.
 */
export async function authenticateNeonToken(
  token: string | undefined | null,
  authType?: 'firebase' | 'session'
): Promise<DbUser | null> {
  if (!isDatabaseConfigured()) {
    throw new DatabaseNotConfiguredError();
  }
  if (!token || typeof token !== 'string' || token.length < 10) return null;

  const db = getDatabase();

  // 1. Custom email/password HMAC session token
  if (authType !== 'firebase') {
    const verified = verifySessionToken(token);
    if (verified) {
      const [user] = await db
        .select()
        .from(users)
        .where(eq(users.id, verified.userId))
        .limit(1);
      if (user) return user;
    }
    if (authType === 'session') return null;
  }

  // 2. Cryptographically verify Firebase ID token (zero IAM service account required)
  const adminAuth = ensureFirebaseAdmin();
  if (!adminAuth) return null;

  let decoded;
  try {
    decoded = await adminAuth.verifyIdToken(token);
  } catch {
    return null;
  }
  if (!decoded.uid) return null;

  const [existing] = await db
    .select()
    .from(users)
    .where(eq(users.id, decoded.uid))
    .limit(1);

  const safeName =
    (decoded.name && decoded.name.trim().slice(0, 40)) ||
    (decoded.email && decoded.email.split('@')[0].slice(0, 40)) ||
    'Royal Player';
  const email = (decoded.email || `${decoded.uid}@google.local`).toLowerCase();
  const picture = decoded.picture || '';
  const now = new Date();

  if (existing) {
    if (picture && !existing.avatarUrl) {
      const [updated] = await db
        .update(users)
        .set({ avatarUrl: picture, updatedAt: now })
        .where(eq(users.id, existing.id))
        .returning();
      return updated || existing;
    }
    return existing;
  }

  // Race-safe insert across concurrent serverless invocations
  const [inserted] = await db
    .insert(users)
    .values({
      id: decoded.uid,
      displayName: safeName,
      email,
      passwordHash: null,
      googleId: decoded.uid,
      avatarUrl: picture,
      provider: 'google',
      soundEnabled: true,
      soundVolume: 0.65,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoNothing()
    .returning();

  if (inserted) return inserted;

  // Concurrent request may have created the account or matched an existing email
  const [byId] = await db
    .select()
    .from(users)
    .where(eq(users.id, decoded.uid))
    .limit(1);
  if (byId) return byId;

  const [byEmail] = await db
    .select()
    .from(users)
    .where(sql`lower(${users.email}) = ${email}`)
    .limit(1);
  if (byEmail && byEmail.provider === 'google') return byEmail;

  return null;
}
