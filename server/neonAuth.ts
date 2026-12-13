import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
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

const CERTS_URL = 'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';
const CERTS_TTL_MS = 60 * 60 * 1000;

interface CertsCache {
  certs: Record<string, string>;
  fetchedAt: number;
}

let certsCache: CertsCache | null = null;

async function fetchGoogleCerts(): Promise<Record<string, string>> {
  const now = Date.now();
  if (certsCache && now - certsCache.fetchedAt < CERTS_TTL_MS) {
    return certsCache.certs;
  }

  const response = await fetch(CERTS_URL);
  if (!response.ok) {
    throw new Error(`Failed to fetch Google public certs: ${response.status}`);
  }
  const certs: Record<string, string> = await response.json();
  certsCache = { certs, fetchedAt: now };
  return certs;
}

async function verifyFirebaseIdToken(token: string, projectId: string): Promise<{
  uid: string;
  email: string;
  name?: string;
  picture?: string;
} | null> {
  const parts = token.split('.');
  if (parts.length !== 3) return null;

  let header: { alg?: string; kid?: string; typ?: string };
  try {
    header = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  if (header.alg !== 'RS256' || !header.kid) return null;

  let payload: {
    iss?: string;
    aud?: string;
    exp?: number;
    sub?: string;
    email?: string;
    name?: string;
    picture?: string;
  };
  try {
    payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
  } catch {
    return null;
  }

  const expectedIssuer = `https://securetoken.google.com/${projectId}`;
  if (payload.iss !== expectedIssuer) return null;
  if (payload.aud !== projectId) return null;
  if (!payload.exp || payload.exp * 1000 <= Date.now()) return null;
  if (!payload.sub) return null;

  const certs = await fetchGoogleCerts();
  const certPem = certs[header.kid];
  if (!certPem) return null;

  const publicKey = crypto.createPublicKey(certPem);
  const signingInput = `${parts[0]}.${parts[1]}`;
  const signature = Buffer.from(parts[2], 'base64url');

  try {
    const valid = crypto.verify('sha256', Buffer.from(signingInput, 'utf8'), publicKey, signature);
    if (!valid) return null;
  } catch {
    return null;
  }

  return {
    uid: payload.sub,
    email: payload.email || `${payload.sub}@google.local`,
    name: payload.name,
    picture: payload.picture,
  };
}

export async function authenticateNeonToken(
  token: string | undefined | null,
  authType?: 'firebase' | 'session'
): Promise<DbUser | null> {
  if (!isDatabaseConfigured()) {
    throw new DatabaseNotConfiguredError();
  }
  if (!token || typeof token !== 'string' || token.length < 10) return null;

  const db = getDatabase();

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

  const projectId = resolveFirebaseProjectId();
  if (!projectId) return null;

  let decoded;
  try {
    decoded = await verifyFirebaseIdToken(token, projectId);
  } catch {
    return null;
  }
  if (!decoded || !decoded.uid) return null;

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
