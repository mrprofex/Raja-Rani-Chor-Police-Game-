import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import apiHandler from '../api/index.js';
import {
  decryptInviteToken,
  encryptInviteToken,
  hashPassword,
  hashToken,
  signSessionToken,
  verifyPassword,
  verifySessionToken,
} from '../server/crypto.js';

let server: http.Server;
let baseUrl: string;
const prevDatabaseUrl = process.env.DATABASE_URL;

beforeAll(async () => {
  delete process.env.DATABASE_URL;
  server = http.createServer(apiHandler);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address() as { port: number };
  baseUrl = `http://127.0.0.1:${addr.port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  if (prevDatabaseUrl !== undefined) {
    process.env.DATABASE_URL = prevDatabaseUrl;
  } else {
    delete process.env.DATABASE_URL;
  }
});

describe('Vercel Functions API Entry Point (api/index.ts)', () => {
  it('routes GET /api/health to JSON without requiring DB credentials', async () => {
    const res = await fetch(`${baseUrl}/api/health`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('application/json');
    const body = (await res.json()) as {
      status: string;
      runtime: string;
      databaseConfigured: boolean;
    };
    expect(body.status).toBe('ok');
    expect(body.runtime).toBe('vercel-functions');
    expect(body.databaseConfigured).toBe(false);
  });

  it('routes POST /api/auth/register to JSON 503 (not 405 or HTML) when DATABASE_URL is unset', async () => {
    const res = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        displayName: 'Test Player',
        email: 'test@example.com',
        password: 'password123',
      }),
    });
    expect(res.status).toBe(503);
    expect(res.headers.get('content-type')).toContain('application/json');
    const body = (await res.json()) as { error: string };
    expect(body.error).toContain('DATABASE_URL');
  });

  it('returns JSON 503 for other stateful API endpoints when DATABASE_URL is unset', async () => {
    const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'a@b.com', password: 'pw' }),
    });
    expect(loginRes.status).toBe(503);
    expect(loginRes.headers.get('content-type')).toContain('application/json');

    const meRes = await fetch(`${baseUrl}/api/auth/me`);
    expect(meRes.status).toBe(503);
    expect(meRes.headers.get('content-type')).toContain('application/json');

    const inviteRes = await fetch(`${baseUrl}/api/rooms/invite-info/nonexistent`);
    expect(inviteRes.status).toBe(503);
    expect(inviteRes.headers.get('content-type')).toContain('application/json');
  });

  it('enforces same-origin CORS and rejects disallowed cross-origin preflights without wildcard *', async () => {
    const allowed = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'OPTIONS',
      headers: { Origin: baseUrl },
    });
    expect(allowed.status).toBe(204);
    expect(allowed.headers.get('access-control-allow-origin')).toBe(baseUrl);
    expect(allowed.headers.get('access-control-allow-origin')).not.toBe('*');

    const denied = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'OPTIONS',
      headers: { Origin: 'https://evil-untrusted.example' },
    });
    expect(denied.status).toBe(403);
  });

  it('configures vercel.json to route /api/* to /api/index and excludes /api from SPA rewrite', () => {
    const vercelCfg = JSON.parse(
      fs.readFileSync(path.resolve(process.cwd(), 'vercel.json'), 'utf8')
    ) as { rewrites: Array<{ source: string; destination: string }> };

    expect(vercelCfg.rewrites).toEqual(
      expect.arrayContaining([
        { source: '/api/(.*)', destination: '/api/index' },
      ])
    );
    const spaRewrite = vercelCfg.rewrites.find((r) => r.destination === '/index.html');
    expect(spaRewrite).toBeDefined();
    expect(spaRewrite!.source).not.toBe('/(.*)');
  });

  it('keeps Vercel API modules strictly free of data/store.json imports or reads', () => {
    for (const file of ['api/index.ts', 'server/neonApi.ts', 'server/neonAuth.ts', 'server/crypto.ts']) {
      const content = fs.readFileSync(path.resolve(process.cwd(), file), 'utf8');
      expect(content).not.toMatch(/from\s+['"][^'"]*store(?:\.[jt]s)?['"]/);
      expect(content).not.toMatch(/readFileSync\([^)]*store\.json/);
      expect(content).not.toMatch(/writeFileSync\([^)]*store\.json/);
    }
  });
});

describe('Serverless Crypto Helpers (server/crypto.ts)', () => {
  it('hashes and verifies scrypt passwords cleanly', () => {
    const hash = hashPassword('royal-secret-123');
    expect(hash).toMatch(/^[0-9a-f]{32}:[0-9a-f]{128}$/);
    expect(verifyPassword('royal-secret-123', hash)).toBe(true);
    expect(verifyPassword('wrong-password', hash)).toBe(false);
    expect(verifyPassword('royal-secret-123', null)).toBe(false);
  });

  it('encrypts/decrypts invite tokens and signs/verifies session tokens', () => {
    const rawInvite = 'invite_token_abc123';
    const enc = encryptInviteToken(rawInvite);
    expect(enc).not.toContain(rawInvite);
    expect(decryptInviteToken(enc)).toBe(rawInvite);

    const tokenHash = hashToken(rawInvite);
    expect(tokenHash).toMatch(/^[0-9a-f]{64}$/);

    const session = signSessionToken('usr_test_1');
    expect(verifySessionToken(session)).toEqual({ userId: 'usr_test_1' });
    expect(verifySessionToken(`${session}x`)).toBeNull();
  });
});
