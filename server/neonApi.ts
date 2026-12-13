import crypto from 'node:crypto';
import express, { type NextFunction, type Request, type Response } from 'express';
import { and, desc, eq, inArray, ne, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  type DashboardStats,
  type GamePhase,
  type MatchDetailDto,
  type MatchHistoryItem,
  type PublicCardSlot,
  type PublicGameState,
  type PublicMatchPlayer,
  type PublicRoomMember,
  type PublicRoomState,
  type PublicRoundResult,
  type RoleKey,
} from '../shared/gameTypes.js';
import { getDatabase, isDatabaseConfigured, withTransaction } from '../src/db/index.js';
import {
  gameRounds,
  matchPlayers,
  matches,
  passwordResets,
  roomMembers,
  rooms,
  roundCardSlots,
  roundRoles,
  users,
  type DbRoom,
  type DbUser,
} from '../src/db/schema.js';
import {
  checkBurstRateLimit,
  decryptInviteToken,
  encryptInviteToken,
  generateId,
  generateRoomCode,
  hashPassword,
  hashToken,
  signSessionToken,
  toPublicUserFromDb,
  verifyPassword,
} from './crypto.js';
import { authenticateNeonToken, DatabaseNotConfiguredError } from './neonAuth.js';

interface NeonAuthRequest extends Request {
  neonUser?: DbUser;
}

// Validation schemas matching existing REST contract
const registerSchema = z.object({
  displayName: z.string().trim().min(2).max(40),
  email: z.string().trim().email().max(160),
  password: z.string().min(6).max(128),
});

const loginSchema = z.object({
  email: z.string().trim().email().max(160),
  password: z.string().min(1).max(128),
});

const forgotSchema = z.object({
  email: z.string().trim().email().max(160),
});

const resetSchema = z.object({
  token: z.string().min(16).max(128),
  newPassword: z.string().min(6).max(128),
});

const updateProfileSchema = z.object({
  displayName: z.string().trim().min(2).max(40).optional(),
  soundEnabled: z.boolean().optional(),
  soundVolume: z.number().min(0).max(1).optional(),
});

const createRoomSchema = z.object({
  maxPlayers: z.number().int().min(4).max(6),
  totalRounds: z.number().int().min(1).max(500).default(100),
});

const joinRoomSchema = z.object({
  inviteToken: z.string().trim().min(8).max(128).optional(),
  roomCode: z.string().trim().min(4).max(12).optional(),
  roomId: z.string().trim().min(4).max(128).optional(),
});

function getPgErrorCode(err: unknown): string | undefined {
  if (!err || typeof err !== 'object') return undefined;
  const direct = (err as { code?: unknown }).code;
  if (typeof direct === 'string') return direct;
  const cause = (err as { cause?: unknown }).cause;
  if (cause && typeof cause === 'object') {
    const nested = (cause as { code?: unknown }).code;
    if (typeof nested === 'string') return nested;
  }
  return undefined;
}

function getAllowedOrigins(): string[] {
  const fromEnv = [
    ...(process.env.CORS_ORIGIN || '').split(','),
    ...(process.env.CLIENT_URL || '').split(','),
    ...(process.env.APP_URL || '').split(','),
  ]
    .map((o) => o.trim().replace(/\/+$/, ''))
    .filter((o) => o && o !== 'MY_APP_URL');

  if (process.env.VERCEL_URL) {
    fromEnv.push(`https://${process.env.VERCEL_URL.trim().replace(/\/+$/, '')}`);
  }
  return Array.from(new Set(fromEnv));
}

function isOriginAllowed(req: Request, origin: string | undefined): boolean {
  if (!origin) return true; // same-origin / non-browser requests
  const normalized = origin.trim().replace(/\/+$/, '');
  const allowed = getAllowedOrigins();
  if (allowed.includes(normalized)) return true;

  // Always allow same-origin requests matching forwarded host / Host header
  const host = (req.headers['x-forwarded-host'] || req.headers.host || '')
    .toString()
    .split(',')[0]
    .trim();
  if (host) {
    const proto = (req.headers['x-forwarded-proto'] || 'https').toString().split(',')[0].trim();
    if (normalized === `${proto}://${host}` || normalized === `https://${host}` || normalized === `http://${host}`) {
      return true;
    }
  }
  return false;
}

function getClientIp(req: Request): string {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.trim()) {
    return forwarded.split(',')[0].trim();
  }
  return req.ip || 'unknown';
}

function asyncHandler(
  fn: (req: NeonAuthRequest, res: Response, next: NextFunction) => Promise<void>
) {
  return (req: Request, res: Response, next: NextFunction) => {
    Promise.resolve(fn(req as NeonAuthRequest, res, next)).catch(next);
  };
}

function ensureDbMiddleware(_req: Request, res: Response, next: NextFunction) {
  if (!isDatabaseConfigured()) {
    res.status(503).json({
      error: 'Database is not configured. Set the pooled Neon DATABASE_URL environment variable and redeploy.',
    });
    return;
  }
  next();
}

const requireNeonAuth = asyncHandler(async (req, res, next) => {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  const providerHeader = req.headers['x-auth-provider'];
  const authType =
    providerHeader === 'firebase'
      ? 'firebase'
      : providerHeader === 'session'
        ? 'session'
        : undefined;

  const user = await authenticateNeonToken(token, authType);
  if (!user) {
    res.status(401).json({ error: 'Authentication required. Please sign in again.' });
    return;
  }
  req.neonUser = user;
  next();
});

async function buildPublicRoomStateFromDb(
  room: DbRoom,
  viewerUserId?: string
): Promise<PublicRoomState> {
  const db = getDatabase();
  const rows = await db
    .select()
    .from(roomMembers)
    .where(and(eq(roomMembers.roomId, room.id), ne(roomMembers.membershipStatus, 'LEFT')));

  const sorted = [...rows].sort((a, b) => a.joinedAt.getTime() - b.joinedAt.getTime());
  const members: PublicRoomMember[] = sorted.map((m) => ({
    userId: m.userId,
    displayName: m.displayName,
    avatarUrl: m.avatarUrl || undefined,
    isReady: m.isReady,
    connected: m.connected,
    membershipStatus: m.membershipStatus,
    joinedAt: m.joinedAt.toISOString(),
    isHost: m.userId === room.hostUserId,
  }));

  let invitePath: string | undefined;
  const isMember = Boolean(viewerUserId && members.some((m) => m.userId === viewerUserId));
  if (isMember) {
    const decrypted = decryptInviteToken(room.inviteTokenEncrypted);
    if (decrypted) {
      invitePath = `/join/${decrypted}`;
    }
  }

  return {
    id: room.id,
    roomCode: room.roomCode,
    hostUserId: room.hostUserId,
    maxPlayers: room.maxPlayers,
    totalRounds: room.totalRounds,
    roomStatus: room.roomStatus,
    invitePath,
    members,
    activeMatchId: room.activeMatchId,
    createdAt: room.createdAt.toISOString(),
    updatedAt: room.updatedAt.toISOString(),
  };
}

async function buildClientGameStateFromDb(
  matchId: string,
  room: DbRoom,
  viewerUserId: string
): Promise<PublicGameState | null> {
  const db = getDatabase();
  const [match] = await db.select().from(matches).where(eq(matches.id, matchId)).limit(1);
  if (!match) return null;

  const [playersRows, memberRows, roundRow] = await Promise.all([
    db.select().from(matchPlayers).where(eq(matchPlayers.matchId, match.id)),
    db.select().from(roomMembers).where(eq(roomMembers.roomId, room.id)),
    match.currentRound > 0
      ? db
          .select()
          .from(gameRounds)
          .where(
            and(
              eq(gameRounds.matchId, match.id),
              eq(gameRounds.roundNumber, match.currentRound)
            )
          )
          .limit(1)
          .then((r) => r[0] || null)
      : Promise.resolve(null),
  ]);

  const [slotRows, roleRows] = roundRow
    ? await Promise.all([
        db.select().from(roundCardSlots).where(eq(roundCardSlots.roundId, roundRow.id)),
        db.select().from(roundRoles).where(eq(roundRoles.roundId, roundRow.id)),
      ])
    : [[], []];

  const now = Date.now();
  const phase: GamePhase =
    match.status === 'COMPLETED' ? 'COMPLETED' : roundRow?.gamePhase || 'CARD_SELECTION';

  const revealAllRoles =
    phase === 'RESULT_REVEAL' || phase === 'SCOREBOARD' || phase === 'COMPLETED';
  const revealRaja =
    revealAllRoles ||
    phase === 'RAJA_REVEAL' ||
    phase === 'POLICE_REVEAL' ||
    phase === 'POLICE_GUESS';
  const revealPolice =
    revealAllRoles || phase === 'POLICE_REVEAL' || phase === 'POLICE_GUESS';

  const playerByUser = new Map(playersRows.map((p) => [p.userId, p]));
  const memberByUser = new Map(memberRows.map((m) => [m.userId, m]));
  const roleByUser = new Map(roleRows.map((r) => [r.userId, r]));
  const sortedSlots = [...slotRows].sort((a, b) => a.slotIndex - b.slotIndex);
  const mySlot = sortedSlots.find((s) => s.claimedByUserId === viewerUserId) || null;

  const cardSlots: PublicCardSlot[] = sortedSlots.map((slot) => {
    let revealedRole: RoleKey | null = null;
    if (revealAllRoles) {
      revealedRole = slot.role;
    } else if (revealRaja && slot.role === 'RAJA') {
      revealedRole = 'RAJA';
    } else if (revealPolice && slot.role === 'POLICE') {
      revealedRole = 'POLICE';
    } else if (slot.claimedByUserId === viewerUserId) {
      revealedRole = slot.role;
    }

    const claimant = slot.claimedByUserId ? playerByUser.get(slot.claimedByUserId) : null;
    return {
      slotIndex: slot.slotIndex,
      claimedByUserId: slot.claimedByUserId,
      claimedByName: claimant?.displayName || null,
      autoAssigned: slot.claimedByUserId === viewerUserId ? slot.autoAssigned : false,
      revealedRole,
    };
  });

  const players: PublicMatchPlayer[] = playersRows.map((mp) => {
    const member = memberByUser.get(mp.userId);
    const slot = sortedSlots.find((s) => s.claimedByUserId === mp.userId) || null;
    const rr = roleByUser.get(mp.userId) || null;

    let publicRole: RoleKey | null = null;
    if (slot) {
      if (revealAllRoles) publicRole = slot.role;
      else if (revealRaja && slot.role === 'RAJA') publicRole = 'RAJA';
      else if (revealPolice && slot.role === 'POLICE') publicRole = 'POLICE';
    }

    const connected = Boolean(member && member.membershipStatus !== 'LEFT' && member.connected);
    return {
      userId: mp.userId,
      displayName: mp.displayName,
      avatarUrl: mp.avatarUrl || undefined,
      totalScore: mp.totalScore,
      finalRank: mp.finalRank,
      connected,
      membershipStatus:
        member?.membershipStatus === 'LEFT'
          ? 'LEFT'
          : connected
            ? 'ACTIVE'
            : 'DISCONNECTED',
      hasSelectedCard: slot !== null,
      selectedSlotIndex: slot?.slotIndex ?? null,
      publicRole,
      roundPoints: revealAllRoles && rr ? rr.pointsAwarded : null,
    };
  });

  let roundResult: PublicRoundResult | null = null;
  if (revealAllRoles && roundRow && roundRow.scoredAt) {
    const maxPoints = Math.max(...roleRows.map((r) => r.pointsAwarded), 0);
    const entries = playersRows
      .map((p) => {
        const rr = roleByUser.get(p.userId);
        return {
          userId: p.userId,
          displayName: p.displayName,
          role: rr?.role || ('CHOR' as RoleKey),
          roundPoints: rr?.pointsAwarded ?? 0,
          totalScore: p.totalScore,
          isHighestScorer: (rr?.pointsAwarded ?? 0) === maxPoints && maxPoints > 0,
        };
      })
      .sort((a, b) => b.totalScore - a.totalScore);

    roundResult = {
      roundNumber: roundRow.roundNumber,
      policeUserId: roundRow.policeUserId || '',
      policeName: playerByUser.get(roundRow.policeUserId || '')?.displayName || 'Police',
      selectedUserId: roundRow.selectedUserId || '',
      selectedName: playerByUser.get(roundRow.selectedUserId || '')?.displayName || 'Unknown',
      actualChorUserId: roundRow.actualChorUserId || '',
      actualChorName: playerByUser.get(roundRow.actualChorUserId || '')?.displayName || 'Chor',
      guessCorrect: Boolean(roundRow.guessCorrect),
      entries,
    };
  }

  const deadlineAt =
    phase === 'CARD_SELECTION'
      ? roundRow?.selectionDeadline ?? null
      : roundRow?.phaseDeadline ?? null;
  const remainingMs = deadlineAt ? Math.max(0, deadlineAt - now) : 0;
  const endMs = match.completedAt ? match.completedAt.getTime() : now;
  const durationSec = Math.max(0, Math.round((endMs - match.startedAt.getTime()) / 1000));

  return {
    matchId: match.id,
    roomId: match.roomId,
    roomCode: match.roomCode,
    hostUserId: room.hostUserId,
    status: match.status,
    phase,
    currentRound: match.currentRound,
    totalRounds: match.totalRounds,
    maxPlayers: playersRows.length,
    remainingMs,
    deadlineAt,
    serverTime: now,
    myRole: mySlot?.role || null,
    myAutoAssigned: mySlot?.autoAssigned || false,
    myCardSlot: mySlot?.slotIndex ?? null,
    rajaUserId: revealRaja ? roundRow?.rajaUserId ?? null : null,
    policeUserId: revealPolice ? roundRow?.policeUserId ?? null : null,
    cardSlots,
    players,
    roundResult,
    startedAt: match.startedAt.toISOString(),
    completedAt: match.completedAt ? match.completedAt.toISOString() : null,
    durationSec,
    playAgainVotes: Array.isArray(match.playAgainVotes) ? match.playAgainVotes : [],
  };
}

export function createNeonApiApp(): express.Express {
  const app = express();
  app.set('trust proxy', 1);

  // Explicit CORS (same-origin allowed automatically; never wildcard * with credentials)
  app.use((req, res, next) => {
    const origin = req.headers.origin;
    if (origin && isOriginAllowed(req, origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PATCH,PUT,DELETE,OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Auth-Provider');
    }
    if (req.method === 'OPTIONS') {
      if (origin && !isOriginAllowed(req, origin)) {
        res.status(403).json({ error: 'CORS origin denied.' });
        return;
      }
      res.sendStatus(204);
      return;
    }
    next();
  });

  app.use(express.json({ limit: '100kb' }));

  // ---------- HEALTH (no DB credentials required to report readiness) ----------
  app.get('/api/health', (_req, res) => {
    res.json({
      status: 'ok',
      runtime: 'vercel-functions',
      databaseConfigured: isDatabaseConfigured(),
      realtime: 'requires-stage-3-4-websocket-integration',
      time: new Date().toISOString(),
    });
  });

  // Require Neon DATABASE_URL on every stateful API route (never fall back to data/store.json)
  app.use('/api', ensureDbMiddleware);

  // ---------- AUTH ROUTES ----------
  app.post(
    '/api/auth/register',
    asyncHandler(async (req, res) => {
      const ip = getClientIp(req);
      if (!checkBurstRateLimit(`reg:${ip}`, 15, 60_000)) {
        res.status(429).json({ error: 'Too many registration attempts. Please wait a minute.' });
        return;
      }

      const parsed = registerSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid registration details.' });
        return;
      }

      const email = parsed.data.email.toLowerCase();
      const db = getDatabase();
      const [existing] = await db
        .select({ id: users.id })
        .from(users)
        .where(sql`lower(${users.email}) = ${email}`)
        .limit(1);
      if (existing) {
        res.status(409).json({ error: 'An account with this email already exists.' });
        return;
      }

      const now = new Date();
      const id = `usr_${crypto.randomBytes(10).toString('hex')}`;
      try {
        const [created] = await db
          .insert(users)
          .values({
            id,
            displayName: parsed.data.displayName,
            email,
            passwordHash: hashPassword(parsed.data.password),
            googleId: null,
            avatarUrl: '',
            provider: 'password',
            soundEnabled: true,
            soundVolume: 0.65,
            createdAt: now,
            updatedAt: now,
          })
          .returning();

        const sessionToken = signSessionToken(created.id);
        res.status(201).json({ token: sessionToken, user: toPublicUserFromDb(created) });
      } catch (err) {
        if (getPgErrorCode(err) === '23505') {
          res.status(409).json({ error: 'An account with this email already exists.' });
          return;
        }
        throw err;
      }
    })
  );

  app.post(
    '/api/auth/login',
    asyncHandler(async (req, res) => {
      const ip = getClientIp(req);
      if (!checkBurstRateLimit(`login:${ip}`, 20, 60_000)) {
        res.status(429).json({ error: 'Too many sign-in attempts. Please wait a minute.' });
        return;
      }

      const parsed = loginSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Please provide a valid email and password.' });
        return;
      }

      const email = parsed.data.email.toLowerCase();
      const db = getDatabase();
      const [user] = await db
        .select()
        .from(users)
        .where(sql`lower(${users.email}) = ${email}`)
        .limit(1);

      if (!user || !user.passwordHash || !verifyPassword(parsed.data.password, user.passwordHash)) {
        res.status(401).json({ error: 'Invalid email or password.' });
        return;
      }

      const sessionToken = signSessionToken(user.id);
      res.json({ token: sessionToken, user: toPublicUserFromDb(user) });
    })
  );

  app.post(
    '/api/auth/forgot-password',
    asyncHandler(async (req, res) => {
      const ip = getClientIp(req);
      if (!checkBurstRateLimit(`fp:${ip}`, 10, 60_000)) {
        res.status(429).json({ error: 'Too many reset requests. Please wait a minute.' });
        return;
      }

      const parsed = forgotSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Please enter a valid email address.' });
        return;
      }

      const email = parsed.data.email.toLowerCase();
      const db = getDatabase();
      const [user] = await db
        .select({ id: users.id, provider: users.provider })
        .from(users)
        .where(and(sql`lower(${users.email}) = ${email}`, eq(users.provider, 'password')))
        .limit(1);

      // Avoid leaking account existence
      if (!user) {
        res.json({
          message: 'If an email/password account matches, a reset link has been generated.',
        });
        return;
      }

      const rawResetToken = crypto.randomBytes(20).toString('hex');
      const tokenHash = hashToken(rawResetToken);
      await db.insert(passwordResets).values({
        tokenHash,
        userId: user.id,
        expiresAt: Date.now() + 1000 * 60 * 20, // 20 minutes
        used: false,
      });

      const hideInlineToken =
        Boolean(process.env.SMTP_HOST) ||
        Boolean(process.env.VERCEL) ||
        process.env.NODE_ENV === 'production';

      res.json({
        message: hideInlineToken
          ? 'If an email/password account matches, reset instructions have been processed.'
          : 'Password reset token created. Enter it below to choose a new password.',
        resetToken: hideInlineToken ? undefined : rawResetToken,
      });
    })
  );

  app.post(
    '/api/auth/reset-password',
    asyncHandler(async (req, res) => {
      const parsed = resetSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Valid reset token and new password (min 6 chars) are required.' });
        return;
      }

      const tokenHash = hashToken(parsed.data.token);
      const outcome = await withTransaction(async (tx) => {
        const [entry] = await tx
          .select()
          .from(passwordResets)
          .where(eq(passwordResets.tokenHash, tokenHash))
          .for('update')
          .limit(1);

        if (!entry || entry.used || entry.expiresAt < Date.now()) {
          return 'invalid' as const;
        }

        const [updatedUser] = await tx
          .update(users)
          .set({
            passwordHash: hashPassword(parsed.data.newPassword),
            updatedAt: new Date(),
          })
          .where(eq(users.id, entry.userId))
          .returning({ id: users.id });

        if (!updatedUser) {
          return 'not_found' as const;
        }

        await tx
          .update(passwordResets)
          .set({ used: true })
          .where(eq(passwordResets.tokenHash, tokenHash));

        return 'ok' as const;
      });

      if (outcome === 'invalid') {
        res.status(400).json({ error: 'Reset token is invalid or has expired.' });
        return;
      }
      if (outcome === 'not_found') {
        res.status(404).json({ error: 'Account not found.' });
        return;
      }
      res.json({ message: 'Your password has been updated. You can now sign in.' });
    })
  );

  app.get('/api/auth/me', requireNeonAuth, (req, res) => {
    const user = (req as NeonAuthRequest).neonUser!;
    res.json({ user: toPublicUserFromDb(user) });
  });

  app.patch(
    '/api/auth/profile',
    requireNeonAuth,
    asyncHandler(async (req, res) => {
      const parsed = updateProfileSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid profile update.' });
        return;
      }

      const authUser = req.neonUser!;
      const updated = await withTransaction(async (tx) => {
        const setPayload: Partial<typeof users.$inferInsert> = {
          updatedAt: new Date(),
        };
        if (parsed.data.displayName !== undefined) setPayload.displayName = parsed.data.displayName;
        if (parsed.data.soundEnabled !== undefined) setPayload.soundEnabled = parsed.data.soundEnabled;
        if (parsed.data.soundVolume !== undefined) setPayload.soundVolume = parsed.data.soundVolume;

        const [row] = await tx
          .update(users)
          .set(setPayload)
          .where(eq(users.id, authUser.id))
          .returning();

        if (!row) return null;

        if (parsed.data.displayName !== undefined) {
          await tx
            .update(roomMembers)
            .set({ displayName: parsed.data.displayName })
            .where(
              and(
                eq(roomMembers.userId, authUser.id),
                ne(roomMembers.membershipStatus, 'LEFT')
              )
            );
        }
        return row;
      });

      if (!updated) {
        res.status(404).json({ error: 'User not found.' });
        return;
      }
      res.json({ user: toPublicUserFromDb(updated) });
    })
  );

  // ---------- DASHBOARD & MATCH HISTORY ----------
  app.get(
    '/api/dashboard',
    requireNeonAuth,
    asyncHandler(async (req, res) => {
      const userId = req.neonUser!.id;
      const db = getDatabase();

      const myMatchLinks = await db
        .select({ matchId: matchPlayers.matchId })
        .from(matchPlayers)
        .where(eq(matchPlayers.userId, userId));

      const matchIds = myMatchLinks.map((r) => r.matchId);
      const userMatches =
        matchIds.length > 0
          ? await db
              .select()
              .from(matches)
              .where(inArray(matches.id, matchIds))
              .orderBy(desc(matches.startedAt))
          : [];

      const allPlayers =
        matchIds.length > 0
          ? await db
              .select()
              .from(matchPlayers)
              .where(inArray(matchPlayers.matchId, matchIds))
          : [];

      const playersByMatch = new Map<string, typeof allPlayers>();
      for (const mp of allPlayers) {
        const list = playersByMatch.get(mp.matchId) || [];
        list.push(mp);
        playersByMatch.set(mp.matchId, list);
      }

      let totalGamesPlayed = 0;
      let totalWins = 0;
      let firstPlaceFinishes = 0;
      let totalPointsEarned = 0;

      for (const match of userMatches) {
        if (match.status !== 'COMPLETED') continue;
        totalGamesPlayed += 1;
        const me = (playersByMatch.get(match.id) || []).find((p) => p.userId === userId);
        if (me) {
          totalPointsEarned += me.totalScore;
          if (me.finalRank === 1) {
            totalWins += 1;
            firstPlaceFinishes += 1;
          }
        }
      }

      const stats: DashboardStats = {
        totalGamesPlayed,
        totalWins,
        firstPlaceFinishes,
        totalPointsEarned,
      };

      const history: MatchHistoryItem[] = userMatches.slice(0, 50).map((match) => {
        const participants = playersByMatch.get(match.id) || [];
        const me = participants.find((p) => p.userId === userId);
        const winner = [...participants].sort(
          (a, b) => (a.finalRank ?? 99) - (b.finalRank ?? 99)
        )[0];
        const endMs = match.completedAt ? match.completedAt.getTime() : Date.now();
        return {
          matchId: match.id,
          roomId: match.roomId,
          roomCode: match.roomCode,
          playerCount: participants.length,
          totalRounds: match.totalRounds,
          status: match.status,
          finalScore: me?.totalScore ?? 0,
          finalRank: me?.finalRank ?? 0,
          winnerName: match.status === 'COMPLETED' ? winner?.displayName || '—' : 'In Progress',
          durationSec: Math.max(0, Math.round((endMs - match.startedAt.getTime()) / 1000)),
          startedAt: match.startedAt.toISOString(),
          completedAt: match.completedAt ? match.completedAt.toISOString() : null,
        };
      });

      const memberships = await db
        .select({ roomId: roomMembers.roomId })
        .from(roomMembers)
        .where(and(eq(roomMembers.userId, userId), ne(roomMembers.membershipStatus, 'LEFT')));

      const roomIds = memberships.map((m) => m.roomId);
      const roomRows =
        roomIds.length > 0
          ? await db
              .select()
              .from(rooms)
              .where(and(inArray(rooms.id, roomIds), ne(rooms.roomStatus, 'CANCELLED')))
              .orderBy(desc(rooms.updatedAt))
              .limit(12)
          : [];

      const myRooms = await Promise.all(
        roomRows.map((room) => buildPublicRoomStateFromDb(room, userId))
      );

      res.json({ stats, history, myRooms });
    })
  );

  app.get(
    '/api/matches/:matchId',
    requireNeonAuth,
    asyncHandler(async (req, res) => {
      const userId = req.neonUser!.id;
      const matchId = String(req.params.matchId || '');
      const db = getDatabase();

      const [match] = await db.select().from(matches).where(eq(matches.id, matchId)).limit(1);
      if (!match) {
        res.status(404).json({ error: 'Match not found.' });
        return;
      }

      const playersRows = await db
        .select()
        .from(matchPlayers)
        .where(eq(matchPlayers.matchId, match.id));
      const isParticipant = playersRows.some((p) => p.userId === userId);
      if (!isParticipant) {
        res.status(403).json({ error: 'You are not authorized to view this match.' });
        return;
      }

      const roundRows = await db
        .select()
        .from(gameRounds)
        .where(eq(gameRounds.matchId, match.id))
        .orderBy(gameRounds.roundNumber);

      // Only expose full role details for scored/completed rounds (never leak active hidden roles!)
      const scoredRounds = roundRows.filter((r) => r.scoredAt !== null);
      const scoredRoundIds = scoredRounds.map((r) => r.id);
      const roleRows =
        scoredRoundIds.length > 0
          ? await db
              .select()
              .from(roundRoles)
              .where(inArray(roundRoles.roundId, scoredRoundIds))
          : [];

      const rolesByRound = new Map<string, typeof roleRows>();
      for (const rr of roleRows) {
        const list = rolesByRound.get(rr.roundId) || [];
        list.push(rr);
        rolesByRound.set(rr.roundId, list);
      }

      const nameMap = new Map(playersRows.map((p) => [p.userId, p.displayName]));
      const endMs = match.completedAt ? match.completedAt.getTime() : Date.now();

      const detail: MatchDetailDto = {
        matchId: match.id,
        roomId: match.roomId,
        roomCode: match.roomCode,
        playerCount: playersRows.length,
        totalRounds: match.totalRounds,
        startedAt: match.startedAt.toISOString(),
        completedAt: match.completedAt ? match.completedAt.toISOString() : null,
        durationSec: Math.max(0, Math.round((endMs - match.startedAt.getTime()) / 1000)),
        players: [...playersRows]
          .sort((a, b) => b.totalScore - a.totalScore)
          .map((p) => ({
            userId: p.userId,
            displayName: p.displayName,
            totalScore: p.totalScore,
            finalRank: p.finalRank ?? 1,
          })),
        rounds: scoredRounds.map((r) => ({
          roundNumber: r.roundNumber,
          policeName: nameMap.get(r.policeUserId || '') || 'Police',
          selectedName: nameMap.get(r.selectedUserId || '') || 'Player',
          actualChorName: nameMap.get(r.actualChorUserId || '') || 'Chor',
          guessCorrect: Boolean(r.guessCorrect),
          roles: (rolesByRound.get(r.id) || []).map((rr) => ({
            userId: rr.userId,
            displayName: nameMap.get(rr.userId) || 'Player',
            role: rr.role,
            pointsAwarded: rr.pointsAwarded,
          })),
        })),
      };

      res.json({ match: detail });
    })
  );

  // ---------- ROOM ROUTES ----------
  app.post(
    '/api/rooms',
    requireNeonAuth,
    asyncHandler(async (req, res) => {
      const user = req.neonUser!;
      if (!checkBurstRateLimit(`room:${user.id}`, 12, 60_000)) {
        res.status(429).json({ error: 'Too many rooms created recently. Please wait.' });
        return;
      }

      const parsed = createRoomSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid room settings.' });
        return;
      }

      let createdRoom: DbRoom | null = null;
      let rawInviteToken = '';

      for (let attempt = 0; attempt < 5; attempt++) {
        const roomCode = generateRoomCode();
        rawInviteToken = crypto.randomBytes(24).toString('base64url');
        const roomId = generateId('room');
        const now = new Date();

        try {
          createdRoom = await withTransaction(async (tx) => {
            const [roomRow] = await tx
              .insert(rooms)
              .values({
                id: roomId,
                roomCode,
                invitationTokenHash: hashToken(rawInviteToken),
                inviteTokenEncrypted: encryptInviteToken(rawInviteToken),
                hostUserId: user.id,
                maxPlayers: parsed.data.maxPlayers,
                totalRounds: parsed.data.totalRounds,
                roomStatus: 'WAITING',
                activeMatchId: null,
                createdAt: now,
                updatedAt: now,
              })
              .returning();

            await tx.insert(roomMembers).values({
              id: generateId('mem'),
              roomId,
              userId: user.id,
              displayName: user.displayName,
              avatarUrl: user.avatarUrl || '',
              isReady: true,
              membershipStatus: 'ACTIVE',
              connected: false,
              joinedAt: now,
              leftAt: null,
            });

            return roomRow;
          });
          break;
        } catch (err) {
          if (getPgErrorCode(err) === '23505' && attempt < 4) {
            continue; // retry rare room code collision
          }
          throw err;
        }
      }

      if (!createdRoom) {
        res.status(500).json({ error: 'Could not allocate a unique room code. Please try again.' });
        return;
      }

      const publicRoom = await buildPublicRoomStateFromDb(createdRoom, user.id);
      res.status(201).json({ room: publicRoom, inviteToken: rawInviteToken });
    })
  );

  // Public invite preview (never returns private invite token or hidden game state)
  app.get(
    '/api/rooms/invite-info/:token',
    asyncHandler(async (req, res) => {
      const token = String(req.params.token || '').trim();
      if (!token) {
        res.status(404).json({ error: 'Invalid or expired invitation link.' });
        return;
      }
      const db = getDatabase();
      const [room] = await db
        .select()
        .from(rooms)
        .where(eq(rooms.invitationTokenHash, hashToken(token)))
        .limit(1);

      if (!room || room.roomStatus === 'CANCELLED') {
        res.status(404).json({ error: 'Invalid or expired invitation link.' });
        return;
      }

      const [memberRows, [host]] = await Promise.all([
        db
          .select({ id: roomMembers.id })
          .from(roomMembers)
          .where(and(eq(roomMembers.roomId, room.id), ne(roomMembers.membershipStatus, 'LEFT'))),
        db
          .select({ displayName: users.displayName })
          .from(users)
          .where(eq(users.id, room.hostUserId))
          .limit(1),
      ]);

      res.json({
        roomId: room.id,
        roomCode: room.roomCode,
        hostName: host?.displayName || 'Host',
        maxPlayers: room.maxPlayers,
        currentPlayers: memberRows.length,
        totalRounds: room.totalRounds,
        roomStatus: room.roomStatus,
      });
    })
  );

  app.post(
    '/api/rooms/join',
    requireNeonAuth,
    asyncHandler(async (req, res) => {
      const parsed = joinRoomSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Provide a valid invitation link or Room ID.' });
        return;
      }
      const { inviteToken, roomCode, roomId } = parsed.data;
      if (!inviteToken && !roomCode && !roomId) {
        res.status(400).json({ error: 'Provide a valid invitation link or Room ID.' });
        return;
      }

      const user = req.neonUser!;
      const joinedRoom = await withTransaction(async (tx) => {
        let room: DbRoom | undefined;
        if (inviteToken) {
          const [found] = await tx
            .select()
            .from(rooms)
            .where(eq(rooms.invitationTokenHash, hashToken(inviteToken.trim())))
            .for('update')
            .limit(1);
          if (!found) throw new Error('Invalid or expired invitation link.');
          room = found;
        } else if (roomCode) {
          const [found] = await tx
            .select()
            .from(rooms)
            .where(
              and(
                eq(rooms.roomCode, roomCode.trim().toUpperCase()),
                ne(rooms.roomStatus, 'CANCELLED')
              )
            )
            .for('update')
            .limit(1);
          if (!found) throw new Error('No active room found with that Room ID.');
          room = found;
        } else if (roomId) {
          const [found] = await tx
            .select()
            .from(rooms)
            .where(eq(rooms.id, roomId.trim()))
            .for('update')
            .limit(1);
          if (!found) throw new Error('Room not found.');
          room = found;
        }

        if (!room) throw new Error('Room not found.');
        if (room.roomStatus === 'CANCELLED') {
          throw new Error('This room has been cancelled by the host.');
        }

        const existingRows = await tx
          .select()
          .from(roomMembers)
          .where(eq(roomMembers.roomId, room.id));
        const existingMember = existingRows.find((m) => m.userId === user.id);
        const now = new Date();

        if (existingMember && existingMember.membershipStatus !== 'LEFT') {
          await tx
            .update(roomMembers)
            .set({
              connected: true,
              membershipStatus: 'ACTIVE',
              displayName: user.displayName,
              avatarUrl: user.avatarUrl || existingMember.avatarUrl,
            })
            .where(eq(roomMembers.id, existingMember.id));
          const [updatedRoom] = await tx
            .update(rooms)
            .set({ updatedAt: now })
            .where(eq(rooms.id, room.id))
            .returning();
          return updatedRoom || room;
        }

        if (room.roomStatus === 'IN_PROGRESS') {
          throw new Error('This match has already started. New players cannot join an active match.');
        }
        if (room.roomStatus === 'COMPLETED') {
          throw new Error('This match has already completed.');
        }

        const activeMembers = existingRows.filter((m) => m.membershipStatus !== 'LEFT');
        if (activeMembers.length >= room.maxPlayers) {
          throw new Error(`This room is full (${room.maxPlayers}/${room.maxPlayers} players).`);
        }

        const nameTaken = activeMembers.some(
          (m) => m.displayName.toLowerCase() === user.displayName.trim().toLowerCase()
        );
        const assignedName = nameTaken
          ? `${user.displayName.trim().slice(0, 32)} ${activeMembers.length + 1}`
          : user.displayName.trim().slice(0, 40);

        if (existingMember && existingMember.membershipStatus === 'LEFT') {
          await tx
            .update(roomMembers)
            .set({
              membershipStatus: 'ACTIVE',
              connected: true,
              isReady: false,
              leftAt: null,
              joinedAt: now,
              displayName: assignedName,
              avatarUrl: user.avatarUrl || existingMember.avatarUrl,
            })
            .where(eq(roomMembers.id, existingMember.id));
        } else {
          await tx.insert(roomMembers).values({
            id: generateId('mem'),
            roomId: room.id,
            userId: user.id,
            displayName: assignedName,
            avatarUrl: user.avatarUrl || '',
            isReady: false,
            membershipStatus: 'ACTIVE',
            connected: true,
            joinedAt: now,
            leftAt: null,
          });
        }

        const [updatedRoom] = await tx
          .update(rooms)
          .set({ updatedAt: now })
          .where(eq(rooms.id, room.id))
          .returning();
        return updatedRoom || room;
      });

      const publicRoom = await buildPublicRoomStateFromDb(joinedRoom, user.id);
      res.json({ room: publicRoom });
    })
  );

  app.get(
    '/api/rooms/:roomId/state',
    requireNeonAuth,
    asyncHandler(async (req, res) => {
      const userId = req.neonUser!.id;
      const roomId = String(req.params.roomId || '');
      const db = getDatabase();

      const [room] = await db.select().from(rooms).where(eq(rooms.id, roomId)).limit(1);
      if (!room) {
        res.status(404).json({ error: 'Room not found.' });
        return;
      }

      const [membership] = await db
        .select({ id: roomMembers.id })
        .from(roomMembers)
        .where(
          and(
            eq(roomMembers.roomId, roomId),
            eq(roomMembers.userId, userId),
            ne(roomMembers.membershipStatus, 'LEFT')
          )
        )
        .limit(1);

      if (!membership) {
        res.status(403).json({ error: 'You are not a member of this private room.' });
        return;
      }

      const [publicRoom, game] = await Promise.all([
        buildPublicRoomStateFromDb(room, userId),
        room.activeMatchId
          ? buildClientGameStateFromDb(room.activeMatchId, room, userId)
          : Promise.resolve(null),
      ]);

      res.json({ room: publicRoom, game });
    })
  );

  // Unknown API route guard — always return JSON, never index.html
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  // Global JSON error handler (never leaks stack traces or credentials)
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof DatabaseNotConfiguredError) {
      res.status(503).json({ error: err.message });
      return;
    }
    if (err && typeof err === 'object' && 'type' in err && (err as { type?: string }).type === 'entity.parse.failed') {
      res.status(400).json({ error: 'Invalid JSON request body.' });
      return;
    }
    const message = err instanceof Error ? err.message : 'Unexpected server error.';
    if (
      message.includes('Invalid or expired invitation') ||
      message.includes('No active room found') ||
      message.includes('Room not found') ||
      message.includes('cancelled') ||
      message.includes('already started') ||
      message.includes('already completed') ||
      message.includes('room is full')
    ) {
      res.status(400).json({ error: message });
      return;
    }
    console.error('[Vercel API] Unhandled error:', err instanceof Error ? err.name : 'Error');
    res.status(500).json({ error: 'Internal server error. Please try again.' });
  });

  return app;
}

const app = createNeonApiApp();
export default app;
