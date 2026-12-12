import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { initializeApp, getApps, getApp } from 'firebase-admin/app';
import { getAuth as getAdminAuth } from 'firebase-admin/auth';
import { getDb, persistDbNow, type StoredUser } from './store.ts';
import type { PublicUser } from '../shared/gameTypes.ts';

// Eagerly resolve secret from env or generate strong ephemeral key (never hardcoded)
const SESSION_SECRET =
  process.env.SESSION_SECRET && process.env.SESSION_SECRET.length >= 16
    ? process.env.SESSION_SECRET
    : crypto.randomBytes(32).toString('hex');

// Derive symmetric encryption key solely for re-displaying private invite links to authorized host
const INVITE_CIPHER_KEY = crypto.createHash('sha256').update(`invite:${SESSION_SECRET}`).digest();

let firebaseProjectId: string | null = null;
try {
  const cfgPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
  if (fs.existsSync(cfgPath)) {
    const raw = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as { projectId?: string };
    if (raw.projectId && raw.projectId !== 'remixed-project-id') {
      firebaseProjectId = raw.projectId;
    }
  }
} catch (err) {
  console.warn('[Auth] Could not load firebase-applet-config.json:', err);
}

function ensureFirebaseAdmin() {
  if (!firebaseProjectId) return null;
  const app = getApps().length
    ? getApp()
    : initializeApp({ projectId: firebaseProjectId });
  return getAdminAuth(app);
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

export function verifyPassword(password: string, storedHash: string | null): boolean {
  if (!storedHash || !storedHash.includes(':')) return false;
  const [salt, keyHex] = storedHash.split(':');
  if (!salt || !keyHex) return false;
  const keyBuf = Buffer.from(keyHex, 'hex');
  const derived = crypto.scryptSync(password, salt, 64);
  if (keyBuf.length !== derived.length) return false;
  return crypto.timingSafeEqual(keyBuf, derived);
}

export function hashToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
}

export function encryptInviteToken(token: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', INVITE_CIPHER_KEY, iv);
  const encrypted = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
}

export function decryptInviteToken(payload: string): string | null {
  try {
    const parts = payload.split(':');
    if (parts.length !== 3) return null;
    const iv = Buffer.from(parts[0], 'hex');
    const tag = Buffer.from(parts[1], 'hex');
    const data = Buffer.from(parts[2], 'hex');
    const decipher = crypto.createDecipheriv('aes-256-gcm', INVITE_CIPHER_KEY, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
  } catch {
    return null;
  }
}

export function signSessionToken(userId: string): string {
  const payload = Buffer.from(
    JSON.stringify({
      sub: userId,
      exp: Date.now() + 1000 * 60 * 60 * 24 * 7, // 7 days
      jti: crypto.randomBytes(8).toString('hex'),
    })
  ).toString('base64url');
  const sig = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(payload)
    .digest('base64url');
  return `${payload}.${sig}`;
}

export function verifySessionToken(token: string): { userId: string } | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [payload, sig] = parts;
  const expectedSig = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(payload)
    .digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expectedSig);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const decoded = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
      sub?: string;
      exp?: number;
    };
    if (!decoded.sub || !decoded.exp || decoded.exp < Date.now()) return null;
    return { userId: decoded.sub };
  } catch {
    return null;
  }
}

export function toPublicUser(user: StoredUser): PublicUser {
  return {
    id: user.id,
    displayName: user.displayName,
    email: user.email,
    avatarUrl: user.avatarUrl || undefined,
    provider: user.provider,
    soundEnabled: user.soundEnabled,
    soundVolume: user.soundVolume,
    createdAt: user.createdAt,
  };
}

export async function authenticateToken(
  token: string | undefined | null,
  authType?: 'firebase' | 'session'
): Promise<StoredUser | null> {
  if (!token || typeof token !== 'string' || token.length < 10) return null;
  const db = getDb();

  // Try explicit session token first or when authType === 'session'
  if (authType !== 'firebase') {
    const verified = verifySessionToken(token);
    if (verified) {
      const user = db.users[verified.userId];
      if (user) return user;
    }
    if (authType === 'session') return null;
  }

  // Cryptographically verify Firebase ID token (zero IAM required)
  try {
    const adminAuth = ensureFirebaseAdmin();
    if (!adminAuth) return null;
    const decoded = await adminAuth.verifyIdToken(token);
    if (!decoded.uid) return null;

    let user = db.users[decoded.uid];
    const now = new Date().toISOString();
    const safeName =
      (decoded.name && decoded.name.trim().slice(0, 40)) ||
      (decoded.email && decoded.email.split('@')[0].slice(0, 40)) ||
      'Royal Player';
    const email = (decoded.email || `${decoded.uid}@google.local`).toLowerCase();

    if (!user) {
      user = {
        id: decoded.uid,
        displayName: safeName,
        email,
        passwordHash: null,
        googleId: decoded.uid,
        avatarUrl: decoded.picture || '',
        provider: 'google',
        soundEnabled: true,
        soundVolume: 0.65,
        createdAt: now,
        updatedAt: now,
      };
      db.users[decoded.uid] = user;
      persistDbNow();
    } else if (decoded.picture && !user.avatarUrl) {
      user.avatarUrl = decoded.picture;
      user.updatedAt = now;
      persistDbNow();
    }
    return user;
  } catch {
    return null;
  }
}

// Simple in-memory sliding-window rate limiter for auth & room endpoints
const rateBuckets = new Map<string, { count: number; resetAt: number }>();

export function checkRateLimit(key: string, maxRequests: number, windowMs: number): boolean {
  const now = Date.now();
  const entry = rateBuckets.get(key);
  if (!entry || entry.resetAt <= now) {
    rateBuckets.set(key, { count: 1, resetAt: now + windowMs });
    return true;
  }
  if (entry.count >= maxRequests) return false;
  entry.count += 1;
  return true;
}
