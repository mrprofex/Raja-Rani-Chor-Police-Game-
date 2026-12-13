import crypto from 'node:crypto';
import type { PublicUser } from '../shared/gameTypes.js';
import type { DbUser } from '../src/db/schema.js';

/**
 * Pure server-side cryptographic & formatting helpers shared by Vercel Functions.
 * Contains zero filesystem or JSON-store imports so production serverless bundles
 * never touch local disk.
 */

const configuredSecret = process.env.SESSION_SECRET?.trim() || '';
const fallbackSecret = process.env.AUTH_SECRET?.trim() || '';
let warnedMissingSecret = false;

function resolveSessionSecret(): string {
  if (configuredSecret.length >= 16) return configuredSecret;
  if (fallbackSecret.length >= 16) return fallbackSecret;
  return crypto.randomBytes(32).toString('hex');
}

export function hasPersistentSessionSecret(): boolean {
  return configuredSecret.length >= 16 || fallbackSecret.length >= 16;
}

const SESSION_SECRET = resolveSessionSecret();

if (!hasPersistentSessionSecret() && (process.env.VERCEL || process.env.NODE_ENV === 'production')) {
  if (!warnedMissingSecret) {
    warnedMissingSecret = true;
    console.warn(
      '[Auth] SESSION_SECRET (or AUTH_SECRET) is missing or shorter than 16 chars; ephemeral signing key active. Sessions will not survive serverless cold starts. Set SESSION_SECRET in Vercel Environment Variables.'
    );
  }
}

const INVITE_CIPHER_KEY = crypto
  .createHash('sha256')
  .update(`invite:${SESSION_SECRET}`)
  .digest();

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

export function generateRoomCode(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = '';
  for (let i = 0; i < 6; i++) {
    out += chars[crypto.randomInt(chars.length)];
  }
  return out;
}

export function generateId(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(8).toString('hex')}`;
}

export function toPublicUserFromDb(user: DbUser): PublicUser {
  return {
    id: user.id,
    displayName: user.displayName,
    email: user.email,
    avatarUrl: user.avatarUrl || undefined,
    provider: user.provider,
    soundEnabled: user.soundEnabled,
    soundVolume: user.soundVolume,
    createdAt: user.createdAt.toISOString(),
  };
}

// Best-effort per-instance burst limiter (distributed limiting requires Redis in Stage 3/4)
const rateBuckets = new Map<string, { count: number; resetAt: number }>();

export function checkBurstRateLimit(key: string, maxRequests: number, windowMs: number): boolean {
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
