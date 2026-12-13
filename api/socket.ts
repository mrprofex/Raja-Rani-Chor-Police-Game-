import http from 'node:http';
import crypto from 'node:crypto';
import { Server as SocketIOServer } from 'socket.io';
import { createAdapter } from '@socket.io/redis-adapter';
import { createClient } from 'redis';
import { z } from 'zod';
import { eq, and, ne, sql, inArray, asc, type SQL } from 'drizzle-orm';
import { authenticateNeonToken } from '../server/neonAuth.js';
import { getDatabase } from '../src/db/index.js';
import {
  users,
  rooms,
  roomMembers,
  matches,
  matchPlayers,
  gameRounds,
  roundCardSlots,
  roundRoles,
  type DbRoom,
  type DbMatch,
  type DbUser,
} from '../src/db/schema.js';
import {
  generateId,
  generateRoomCode,
  hashToken,
  encryptInviteToken,
  decryptInviteToken,
  toPublicUserFromDb,
} from '../server/crypto.js';
import {
  calculateRoundScores,
  computeFinalRankings,
  getRolesForPlayerCount,
  shuffleArray,
  SELECTION_DURATION_MS,
  POLICE_REVEAL_DURATION_MS,
  RESULT_REVEAL_DURATION_MS,
  SCOREBOARD_DURATION_MS,
  RAJA_AUTO_CONTINUE_MS,
  MIN_PLAYERS,
  MAX_PLAYERS,
  MIN_ROUNDS,
  MAX_ROUNDS,
  type RoleKey,
  type GamePhase,
} from '../shared/gameTypes.js';

// ─── CORS ──────────────────────────────────────────────────────────────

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

function isOriginAllowed(origin: string | undefined): boolean {
  if (!origin) return true;
  const normalized = origin.trim().replace(/\/+$/, '');
  const allowed = getAllowedOrigins();
  if (allowed.includes(normalized)) return true;
  const host = process.env.VERCEL_URL?.trim().replace(/\/+$/, '');
  if (host && normalized === `https://${host}`) return true;
  return false;
}

// ─── Redis (pub/sub for Socket.IO adapter) ─────────────────────────────

let pubClient: ReturnType<typeof createClient> | null = null;
let subClient: ReturnType<typeof createClient> | null = null;
let redisReady = false;
let redisInitPromise: Promise<void> | null = null;

async function ensureRedis() {
  if (redisInitPromise) return redisInitPromise;
  redisInitPromise = (async () => {
    const url = process.env.REDIS_URL;
    if (!url) {
      console.warn('[Socket] REDIS_URL not set; running without Redis adapter (single-instance only)');
      return;
    }
    try {
      pubClient = createClient({ url });
      subClient = pubClient.duplicate();
      await pubClient.connect();
      await subClient.connect();
      io.adapter(createAdapter(pubClient, subClient));
      redisReady = true;
      console.log('[Socket] Redis adapter attached');
    } catch (err) {
      console.error('[Socket] Redis connection failed; running without adapter (single-instance only)', err);
    }
  })();
  return redisInitPromise;
}

// ─── Socket.IO server ──────────────────────────────────────────────────

const server = http.createServer();
const io = new SocketIOServer(server, {
  path: '/api/socket',
  transports: ['websocket'],
  cors: {
    origin: (origin, callback) => {
      if (isOriginAllowed(origin)) {
        callback(null, true);
      } else {
        callback(new Error('CORS origin not allowed'));
      }
    },
    credentials: true,
  },
  pingInterval: 10000,
  pingTimeout: 20000,
});

// ─── Timers (per-instance) ─────────────────────────────────────────────

const timers = new Map<string, ReturnType<typeof setTimeout>>();

function clearTimer(matchId: string) {
  const t = timers.get(matchId);
  if (t) {
    clearTimeout(t);
    timers.delete(matchId);
  }
}

function scheduleTimer(matchId: string, delayMs: number, fn: () => void) {
  clearTimer(matchId);
  const handle = setTimeout(() => {
    timers.delete(matchId);
    try {
      fn();
    } catch (err) {
      console.error(`[Socket] Timer error for match ${matchId}:`, err);
    }
  }, Math.max(50, delayMs));
  timers.set(matchId, handle);
}

const createRoomSchema = z.object({
  maxPlayers: z.number().int().min(4).max(6),
  totalRounds: z.number().int().min(1).max(500).default(100),
});

const joinRoomSchema = z.object({
  inviteToken: z.string().trim().min(8).max(128).optional(),
  roomCode: z.string().trim().min(4).max(12).optional(),
  roomId: z.string().trim().min(4).max(128).optional(),
});

const socketReadySchema = z.object({
  roomId: z.string().min(1).max(128),
  isReady: z.boolean(),
});

const socketRoomIdSchema = z.object({
  roomId: z.string().min(1).max(128),
});

const socketTransferHostSchema = z.object({
  roomId: z.string().min(1).max(128),
  targetUserId: z.string().min(1).max(128),
});

const socketSelectCardSchema = z.object({
  matchId: z.string().min(1).max(128),
  slotIndex: z.number().int().min(0).max(5),
});

const socketMatchIdSchema = z.object({
  matchId: z.string().min(1).max(128),
});

const socketGuessSchema = z.object({
  matchId: z.string().min(1).max(128),
  targetUserId: z.string().min(1).max(128),
});

const socketNameSchema = z.object({
  roomId: z.string().min(1).max(128),
  displayName: z.string().trim().min(2).max(40),
});

// ─── Auth middleware ───────────────────────────────────────────────────

io.use(async (socket, next) => {
  const token = socket.handshake.auth?.token as string | undefined;
  const authType = socket.handshake.auth?.authType as 'firebase' | 'session' | undefined;
  try {
    const user = await authenticateNeonToken(token, authType);
    if (!user) {
      next(new Error('Unauthorized socket connection'));
      return;
    }
    socket.data.userId = user.id;
    socket.data.displayName = user.displayName;
    next();
  } catch {
    next(new Error('Unauthorized socket connection'));
  }
});

// ─── Helpers ───────────────────────────────────────────────────────────

function userRoom(userId: string) {
  return `user:${userId}`;
}

function getDb() {
  return getDatabase();
}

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

async function buildPublicRoomState(room: DbRoom, viewerUserId?: string) {
  const db = getDb();
  const rows = await db
    .select()
    .from(roomMembers)
    .where(and(eq(roomMembers.roomId, room.id), ne(roomMembers.membershipStatus, 'LEFT')));

  const sorted = [...rows].sort((a, b) => a.joinedAt.getTime() - b.joinedAt.getTime());
  const members = sorted.map((m) => ({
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

async function broadcastRoomUpdate(roomId: string) {
  if (!io) return;
  const db = getDb();
  const [room] = await db.select().from(rooms).where(eq(rooms.id, roomId)).limit(1);
  if (!room) return;
  const rows = await db
    .select()
    .from(roomMembers)
    .where(and(eq(roomMembers.roomId, roomId), ne(roomMembers.membershipStatus, 'LEFT')));

  for (const m of rows) {
    const payload = await buildPublicRoomState(room, m.userId);
    io.to(userRoom(m.userId)).emit('room:updated', payload);
  }
}

async function buildClientGameStateFromDb(matchId: string, room: DbRoom, viewerUserId: string) {
  const db = getDb();
  const [match] = await db.select().from(matches).where(eq(matches.id, matchId)).limit(1);
  if (!match) return null;

  const [playersRows, memberRows, roundRow] = await Promise.all([
    db.select().from(matchPlayers).where(eq(matchPlayers.matchId, match.id)),
    db.select().from(roomMembers).where(eq(roomMembers.roomId, room.id)),
    match.currentRound > 0
      ? db
          .select()
          .from(gameRounds)
          .where(and(eq(gameRounds.matchId, match.id), eq(gameRounds.roundNumber, match.currentRound)))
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
  const phase: GamePhase = match.status === 'COMPLETED' ? 'COMPLETED' : roundRow?.gamePhase || 'CARD_SELECTION';

  const revealAllRoles = phase === 'RESULT_REVEAL' || phase === 'SCOREBOARD' || phase === 'COMPLETED';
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

  const cardSlots = sortedSlots.map((slot) => {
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

  const players = playersRows.map((mp) => {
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
        member?.membershipStatus === 'LEFT' ? 'LEFT' : connected ? 'ACTIVE' : 'DISCONNECTED',
      hasSelectedCard: slot !== null,
      selectedSlotIndex: slot?.slotIndex ?? null,
      publicRole,
      roundPoints: revealAllRoles && rr ? rr.pointsAwarded : null,
    };
  });

  let roundResult = null;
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
    phase === 'CARD_SELECTION' ? roundRow?.selectionDeadline ?? null : roundRow?.phaseDeadline ?? null;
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

async function broadcastGameState(matchId: string) {
  if (!io) return;
  const db = getDb();
  const [match] = await db.select().from(matches).where(eq(matches.id, matchId)).limit(1);
  if (!match) return;
  const [room] = await db.select().from(rooms).where(eq(rooms.id, match.roomId)).limit(1);
  if (!room) return;

  const playersRows = await db.select().from(matchPlayers).where(eq(matchPlayers.matchId, match.id));
  for (const mp of playersRows) {
    const personalized = await buildClientGameStateFromDb(matchId, room, mp.userId);
    io.to(userRoom(mp.userId)).emit('game:state-restored', personalized);
  }
}

function emitPrivateRole(
  userId: string,
  matchId: string,
  roundNumber: number,
  role: RoleKey,
  slotIndex: number,
  autoAssigned: boolean
) {
  if (!io) return;
  io.to(userRoom(userId)).emit('game:private-role', {
    matchId,
    roundNumber,
    role,
    slotIndex,
    autoAssigned,
  });
}

async function autoTransferHost(roomId: string, reason: 'disconnected' | 'left') {
  const db = getDb();
  const [room] = await db.select().from(rooms).where(eq(rooms.id, roomId)).limit(1);
  if (!room) return;

  const candidates = await db
    .select()
    .from(roomMembers)
    .where(
      and(
        eq(roomMembers.roomId, roomId),
        ne(roomMembers.userId, room.hostUserId),
        ne(roomMembers.membershipStatus, 'LEFT'),
        eq(roomMembers.connected, true)
      )
    )
    .orderBy(asc(roomMembers.joinedAt));

  if (candidates.length > 0) {
    const nextHost = candidates[0];
    await db.update(rooms).set({ hostUserId: nextHost.userId }).where(eq(rooms.id, roomId));

    io.to(roomId).emit('room:host-changed', {
      roomId,
      hostUserId: nextHost.userId,
      hostName: nextHost.displayName,
      reason,
    });
  }
}

// ─── Game logic helpers ────────────────────────────────────────────────

async function startNextRoundInternal(matchId: string, roomId: string) {
  const db = getDb();
  const [match] = await db.select().from(matches).where(eq(matches.id, matchId)).limit(1);
  if (!match) return;

  const nextRoundNumber = match.currentRound + 1;
  const existingRound = await db
    .select()
    .from(gameRounds)
    .where(and(eq(gameRounds.matchId, match.id), eq(gameRounds.roundNumber, nextRoundNumber)))
    .limit(1);
  if (existingRound.length > 0) return;

  const players = await db.select().from(matchPlayers).where(eq(matchPlayers.matchId, match.id));
  const roles = getRolesForPlayerCount(players.length);
  const shuffledRoles = shuffleArray(roles, (max) => Math.floor(Math.random() * max));

  const cardSlots = shuffledRoles.map((role, idx) => ({
    slotIndex: idx,
    role,
    claimedByUserId: null as string | null,
    autoAssigned: false,
  }));

  const deadline = Date.now() + SELECTION_DURATION_MS;
  const [round] = await db
    .insert(gameRounds)
    .values({
      id: generateId('rnd'),
      matchId,
      roundNumber: nextRoundNumber,
      gamePhase: 'CARD_SELECTION',
      selectionDeadline: deadline,
      phaseDeadline: deadline,
      rajaUserId: null,
      policeUserId: null,
      selectedUserId: null,
      actualChorUserId: null,
      guessCorrect: null,
      scoredAt: null,
      completedAt: null,
    })
    .returning();

  await db.update(matches).set({ currentRound: nextRoundNumber }).where(eq(matches.id, match.id));

  await Promise.all(
    cardSlots.map((s) =>
      db.insert(roundCardSlots).values({
        roundId: round.id,
        slotIndex: s.slotIndex,
        role: s.role,
        claimedByUserId: null,
        autoAssigned: false,
      })
    )
  );

  io.to(roomId).emit('game:round-started', {
    matchId: match.id,
    roundNumber: nextRoundNumber,
    totalRounds: match.totalRounds,
    deadlineAt: deadline,
  });

  scheduleTimer(match.id, SELECTION_DURATION_MS, () => {
    handleSelectionTimeout(match.id, nextRoundNumber);
  });
}

async function handleSelectionTimeout(matchId: string, roundNumber: number) {
  const db = getDb();
  const [match] = await db.select().from(matches).where(eq(matches.id, matchId)).limit(1);
  if (!match || match.status !== 'IN_PROGRESS') return;

  const [round] = await db
    .select()
    .from(gameRounds)
    .where(and(eq(gameRounds.matchId, match.id), eq(gameRounds.roundNumber, roundNumber)))
    .limit(1);
  if (!round || round.gamePhase !== 'CARD_SELECTION') return;

  const assignedSlots = await db
    .select()
    .from(roundCardSlots)
    .where(
      and(
        eq(roundCardSlots.roundId, round.id),
        sql`${roundCardSlots.claimedByUserId} IS NOT NULL`
      )
    );
  const assignedUsers = new Set(assignedSlots.map((s) => s.claimedByUserId!));

  const players = await db.select().from(matchPlayers).where(eq(matchPlayers.matchId, match.id));
  const missingPlayers = players.filter((p) => !assignedUsers.has(p.userId));

  const availableSlots = await db
    .select()
    .from(roundCardSlots)
    .where(
      and(
        eq(roundCardSlots.roundId, round.id),
        sql`${roundCardSlots.claimedByUserId} IS NULL`
      )
    );

  const shuffledAvailable = shuffleArray(availableSlots, (max) => Math.floor(Math.random() * max));

  for (let i = 0; i < missingPlayers.length; i++) {
    const player = missingPlayers[i];
    const slot = shuffledAvailable[i];
    if (!slot) continue;

    const role = slot.role;
    await db
      .update(roundCardSlots)
      .set({ claimedByUserId: player.userId, autoAssigned: true })
      .where(and(eq(roundCardSlots.roundId, round.id), eq(roundCardSlots.slotIndex, slot.slotIndex)));

    await db.insert(roundRoles).values({
      roundId: round.id,
      userId: player.userId,
      role,
      pointsAwarded: 0,
    });

    if (role === 'RAJA') {
      await db.update(gameRounds).set({ rajaUserId: player.userId }).where(eq(gameRounds.id, round.id));
    }
    if (role === 'POLICE') {
      await db.update(gameRounds).set({ policeUserId: player.userId }).where(eq(gameRounds.id, round.id));
    }
    if (role === 'CHOR') {
      await db.update(gameRounds).set({ actualChorUserId: player.userId }).where(eq(gameRounds.id, round.id));
    }

    emitPrivateRole(player.userId, match.id, round.roundNumber, role, slot.slotIndex, true);
  }

  await enterRajaRevealPhase(match, round);
}

async function enterRajaRevealPhase(match: DbMatch, round: { id: string; roundNumber: number; gamePhase: GamePhase; rajaUserId: string | null }) {
  const db = getDb();
  if (round.gamePhase !== 'CARD_SELECTION') return;

  clearTimer(match.id);
  await db
    .update(gameRounds)
    .set({
      gamePhase: 'RAJA_REVEAL',
      selectionDeadline: null,
      phaseDeadline: Date.now() + RAJA_AUTO_CONTINUE_MS,
    })
    .where(eq(gameRounds.id, round.id));

  const [rajaPlayer] = await db
    .select()
    .from(matchPlayers)
    .where(and(eq(matchPlayers.matchId, match.id), eq(matchPlayers.userId, round.rajaUserId!)))
    .limit(1);

  io.to(match.roomId).emit('game:cards-assigned', {
    matchId: match.id,
    roundNumber: round.roundNumber,
  });
  io.to(match.roomId).emit('game:raja-revealed', {
    matchId: match.id,
    roundNumber: round.roundNumber,
    rajaUserId: round.rajaUserId,
    rajaName: rajaPlayer?.displayName || '',
  });

  await broadcastGameState(match.id);

  scheduleTimer(match.id, RAJA_AUTO_CONTINUE_MS, () => {
    advanceRajaToPolice(match.id, round.roundNumber, null);
  });
}

async function advanceRajaToPolice(matchId: string, roundNumber: number, _actorUserId: string | null) {
  const db = getDb();
  const [match] = await db.select().from(matches).where(eq(matches.id, matchId)).limit(1);
  if (!match || match.status !== 'IN_PROGRESS') return;

  const [round] = await db
    .select()
    .from(gameRounds)
    .where(and(eq(gameRounds.matchId, match.id), eq(gameRounds.roundNumber, roundNumber)))
    .limit(1);
  if (!round || round.gamePhase !== 'RAJA_REVEAL') return;

  clearTimer(matchId);
  await db
    .update(gameRounds)
    .set({
      gamePhase: 'POLICE_REVEAL',
      phaseDeadline: Date.now() + POLICE_REVEAL_DURATION_MS,
    })
    .where(eq(gameRounds.id, round.id));

  const [policePlayer] = await db
    .select()
    .from(matchPlayers)
    .where(and(eq(matchPlayers.matchId, match.id), eq(matchPlayers.userId, round.policeUserId!)))
    .limit(1);

  io.to(match.roomId).emit('game:police-revealed', {
    matchId: match.id,
    roundNumber: round.roundNumber,
    policeUserId: round.policeUserId,
    policeName: policePlayer?.displayName || '',
  });

  await broadcastGameState(match.id);

  scheduleTimer(matchId, POLICE_REVEAL_DURATION_MS, () => {
    advancePoliceRevealToGuess(matchId, roundNumber);
  });
}

async function advancePoliceRevealToGuess(matchId: string, roundNumber: number) {
  const db = getDb();
  const [match] = await db.select().from(matches).where(eq(matches.id, matchId)).limit(1);
  if (!match || match.status !== 'IN_PROGRESS') return;

  const [round] = await db
    .select()
    .from(gameRounds)
    .where(and(eq(gameRounds.matchId, match.id), eq(gameRounds.roundNumber, roundNumber)))
    .limit(1);
  if (!round || round.gamePhase !== 'POLICE_REVEAL') return;

  await db
    .update(gameRounds)
    .set({ gamePhase: 'POLICE_GUESS', phaseDeadline: null })
    .where(eq(gameRounds.id, round.id));

  await broadcastGameState(match.id);
}

async function advanceResultToScoreboard(matchId: string, roundNumber: number) {
  const db = getDb();
  const [match] = await db.select().from(matches).where(eq(matches.id, matchId)).limit(1);
  if (!match || match.status !== 'IN_PROGRESS') return;

  const [round] = await db
    .select()
    .from(gameRounds)
    .where(and(eq(gameRounds.matchId, match.id), eq(gameRounds.roundNumber, roundNumber)))
    .limit(1);
  if (!round || round.gamePhase !== 'RESULT_REVEAL') return;

  await db
    .update(gameRounds)
    .set({
      gamePhase: 'SCOREBOARD',
      phaseDeadline: Date.now() + SCOREBOARD_DURATION_MS,
      completedAt: new Date(),
    })
    .where(eq(gameRounds.id, round.id));

  io.to(match.roomId).emit('game:round-completed', {
    matchId: match.id,
    roundNumber: round.roundNumber,
    nextActionAt: Date.now() + SCOREBOARD_DURATION_MS,
  });

  await broadcastGameState(match.id);

  scheduleTimer(matchId, SCOREBOARD_DURATION_MS, () => {
    advanceAfterScoreboard(matchId, roundNumber);
  });
}

async function advanceAfterScoreboard(matchId: string, roundNumber: number) {
  const db = getDb();
  const [match] = await db.select().from(matches).where(eq(matches.id, matchId)).limit(1);
  if (!match || match.status !== 'IN_PROGRESS') return;

  const [round] = await db
    .select()
    .from(gameRounds)
    .where(and(eq(gameRounds.matchId, match.id), eq(gameRounds.roundNumber, roundNumber)))
    .limit(1);
  if (!round || round.gamePhase !== 'SCOREBOARD') return;

  if (match.currentRound >= match.totalRounds) {
    await completeMatch(match);
  } else {
    await startNextRoundInternal(match.id, match.roomId);
    await broadcastGameState(match.id);
  }
}

async function completeMatch(match: DbMatch) {
  clearTimer(match.id);
  const db = getDb();

  const players = await db.select().from(matchPlayers).where(eq(matchPlayers.matchId, match.id));
  const ranked = computeFinalRankings(players);

  for (const r of ranked) {
    await db
      .update(matchPlayers)
      .set({ finalRank: r.finalRank })
      .where(and(eq(matchPlayers.matchId, match.id), eq(matchPlayers.userId, r.userId)));
  }

  const now = new Date();
  await db.update(matches).set({ status: 'COMPLETED', completedAt: now }).where(eq(matches.id, match.id));
  await db.update(rooms).set({ roomStatus: 'COMPLETED', updatedAt: now }).where(eq(rooms.id, match.roomId));

  io.to(match.roomId).emit('game:match-completed', {
    matchId: match.id,
    rankings: ranked.map((r) => ({
      userId: r.userId,
      displayName: r.displayName,
      totalScore: r.totalScore,
      finalRank: r.finalRank,
    })),
  });

  await broadcastRoomUpdate(match.roomId);
  await broadcastGameState(match.id);
}

// ─── Connection ────────────────────────────────────────────────────────

io.on('connection', (socket) => {
  const userId = socket.data.userId as string;
  const displayName = socket.data.displayName as string;

  socket.join(userRoom(userId));

  (async () => {
    const db = getDb();
    const rows = await db
      .select()
      .from(roomMembers)
      .where(and(eq(roomMembers.userId, userId), ne(roomMembers.membershipStatus, 'LEFT')));

    for (const m of rows) {
      socket.join(m.roomId);
      await db
        .update(roomMembers)
        .set({ connected: true, membershipStatus: 'ACTIVE', displayName })
        .where(eq(roomMembers.id, m.id));
    }

    for (const m of rows) {
      await broadcastRoomUpdate(m.roomId);
      const room = await db.select().from(rooms).where(eq(rooms.id, m.roomId)).limit(1).then((r) => r[0]);
      if (room?.activeMatchId) {
        await broadcastGameState(room.activeMatchId);
      }
    }
  })();

  // ── room:create ──
  socket.on('room:create', async (payload, ack) => {
    const parsed = createRoomSchema.safeParse(payload);
    if (!parsed.success) {
      ack?.({ ok: false, error: parsed.error.issues[0]?.message || 'Invalid room settings.' });
      return;
    }

    const db = getDb();
    const [user] = await db.select().from(users).where(eq(users.id, userId)).limit(1);
    if (!user) {
      ack?.({ ok: false, error: 'User not found.' });
      return;
    }

    const maxPlayers = parsed.data.maxPlayers;
    const totalRounds = parsed.data.totalRounds;

    if (maxPlayers < MIN_PLAYERS || maxPlayers > MAX_PLAYERS) {
      ack?.({ ok: false, error: `Player count must be between ${MIN_PLAYERS} and ${MAX_PLAYERS}.` });
      return;
    }
    if (!Number.isInteger(totalRounds) || totalRounds < MIN_ROUNDS || totalRounds > MAX_ROUNDS) {
      ack?.({ ok: false, error: `Rounds must be a whole number between ${MIN_ROUNDS} and ${MAX_ROUNDS}.` });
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
        createdRoom = await db.transaction(async (tx) => {
          const [roomRow] = await tx
            .insert(rooms)
            .values({
              id: roomId,
              roomCode,
              invitationTokenHash: hashToken(rawInviteToken),
              inviteTokenEncrypted: encryptInviteToken(rawInviteToken),
              hostUserId: user.id,
              maxPlayers,
              totalRounds,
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
            connected: true,
            joinedAt: now,
            leftAt: null,
          });

          return roomRow;
        });
        break;
      } catch (err) {
        if (getPgErrorCode(err) === '23505' && attempt < 4) {
          continue;
        }
        throw err;
      }
    }

    if (!createdRoom) {
      ack?.({ ok: false, error: 'Could not allocate a unique room code. Please try again.' });
      return;
    }

    socket.join(createdRoom.id);
    const publicRoom = await buildPublicRoomState(createdRoom, userId);
    io.to(userRoom(userId)).emit('room:created', publicRoom);
    io.to(createdRoom.id).emit('room:player-joined', {
      roomId: createdRoom.id,
      userId: user.id,
      displayName: user.displayName,
    });
    ack?.({ ok: true, room: publicRoom, inviteToken: rawInviteToken });
  });

  // ── room:join ──
  socket.on('room:join', async (payload, ack) => {
    const parsed = joinRoomSchema.safeParse(payload);
    if (!parsed.success) {
      ack?.({ ok: false, error: 'Invalid join request.' });
      return;
    }

    const db = getDb();
    const { inviteToken, roomCode, roomId } = parsed.data;
    if (!inviteToken && !roomCode && !roomId) {
      ack?.({ ok: false, error: 'Provide a valid invitation link or Room ID.' });
      return;
    }

    const [user] = await db.select().from(users).where(eq(users.id, userId)).limit(1);
    if (!user) {
      ack?.({ ok: false, error: 'User not found.' });
      return;
    }

    const joinedRoom = await db.transaction(async (tx) => {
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
          .where(and(eq(rooms.roomCode, roomCode.trim().toUpperCase()), ne(rooms.roomStatus, 'CANCELLED')))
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

      const existingRows = await tx.select().from(roomMembers).where(eq(roomMembers.roomId, room.id));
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

    socket.join(joinedRoom.id);
    const publicRoom = await buildPublicRoomState(joinedRoom, userId);
    const match = joinedRoom.activeMatchId
      ? await db.select().from(matches).where(eq(matches.id, joinedRoom.activeMatchId)).limit(1).then((r) => r[0])
      : null;
    const game = match ? await buildClientGameStateFromDb(match.id, joinedRoom, userId) : null;

    io.to(joinedRoom.id).emit('room:player-joined', {
      roomId: joinedRoom.id,
      userId: user.id,
      displayName: user.displayName,
    });

    ack?.({ ok: true, room: publicRoom, game });
  });

  // ── room:ready ──
  socket.on('room:ready', async (payload, ack) => {
    const parsed = socketReadySchema.safeParse(payload);
    if (!parsed.success) {
      ack?.({ ok: false, error: 'Invalid ready payload.' });
      return;
    }

    const db = getDb();
    const [room] = await db.select().from(rooms).where(eq(rooms.id, parsed.data.roomId)).limit(1);
    if (!room) {
      ack?.({ ok: false, error: 'Room not found.' });
      return;
    }
    if (room.roomStatus !== 'WAITING') {
      ack?.({ ok: false, error: 'Cannot change ready state after the match has started.' });
      return;
    }

    const [member] = await db
      .select()
      .from(roomMembers)
      .where(
        and(
          eq(roomMembers.roomId, parsed.data.roomId),
          eq(roomMembers.userId, userId),
          ne(roomMembers.membershipStatus, 'LEFT')
        )
      )
      .limit(1);
    if (!member) {
      ack?.({ ok: false, error: 'You are not a member of this room.' });
      return;
    }

    await db
      .update(roomMembers)
      .set({ isReady: parsed.data.isReady, connected: true, membershipStatus: 'ACTIVE' })
      .where(eq(roomMembers.id, member.id));
    await db.update(rooms).set({ updatedAt: new Date() }).where(eq(rooms.id, parsed.data.roomId));

    await broadcastRoomUpdate(parsed.data.roomId);
    ack?.({ ok: true, room: await buildPublicRoomState(room, userId) });
  });

  // ── room:update-name ──
  socket.on('room:update-name', async (payload, ack) => {
    const parsed = socketNameSchema.safeParse(payload);
    if (!parsed.success) {
      ack?.({ ok: false, error: 'Display name must be 2–40 characters.' });
      return;
    }

    const db = getDb();
    const [room] = await db.select().from(rooms).where(eq(rooms.id, parsed.data.roomId)).limit(1);
    if (!room) {
      ack?.({ ok: false, error: 'Room not found.' });
      return;
    }

    const trimmed = parsed.data.displayName.trim().slice(0, 40);
    if (trimmed.length < 2) {
      ack?.({ ok: false, error: 'Display name must be at least 2 characters.' });
      return;
    }

    const [member] = await db
      .select()
      .from(roomMembers)
      .where(
        and(
          eq(roomMembers.roomId, parsed.data.roomId),
          eq(roomMembers.userId, userId),
          ne(roomMembers.membershipStatus, 'LEFT')
        )
      )
      .limit(1);
    if (!member) {
      ack?.({ ok: false, error: 'You are not a member of this room.' });
      return;
    }

    const conflict = await db
      .select()
      .from(roomMembers)
      .where(
        and(
          eq(roomMembers.roomId, parsed.data.roomId),
          ne(roomMembers.userId, userId),
          ne(roomMembers.membershipStatus, 'LEFT'),
          sql`lower(${roomMembers.displayName}) = ${trimmed.toLowerCase()}`
        )
      )
      .limit(1);
    if (conflict.length > 0) {
      ack?.({ ok: false, error: 'Another player in this room already uses that name.' });
      return;
    }

    const now = new Date();
    await db.update(roomMembers).set({ displayName: trimmed }).where(eq(roomMembers.id, member.id));
    await db.update(users).set({ displayName: trimmed, updatedAt: now }).where(eq(users.id, userId));

    if (room.activeMatchId) {
      await db
        .update(matchPlayers)
        .set({ displayName: trimmed })
        .where(
          and(eq(matchPlayers.matchId, room.activeMatchId), eq(matchPlayers.userId, userId))
        );
    }

    await db.update(rooms).set({ updatedAt: now }).where(eq(rooms.id, parsed.data.roomId));
    await broadcastRoomUpdate(parsed.data.roomId);
    if (room.activeMatchId) {
      await broadcastGameState(room.activeMatchId);
    }
    ack?.({ ok: true, room: await buildPublicRoomState(room, userId) });
  });

  // ── room:transfer-host ──
  socket.on('room:transfer-host', async (payload, ack) => {
    const parsed = socketTransferHostSchema.safeParse(payload);
    if (!parsed.success) {
      ack?.({ ok: false, error: 'Invalid transfer host request.' });
      return;
    }

    const db = getDb();
    const [room] = await db.select().from(rooms).where(eq(rooms.id, parsed.data.roomId)).limit(1);
    if (!room) {
      ack?.({ ok: false, error: 'Room not found.' });
      return;
    }
    if (room.hostUserId !== userId) {
      ack?.({ ok: false, error: 'Only the current host can transfer host privileges.' });
      return;
    }
    if (parsed.data.targetUserId === userId) {
      ack?.({ ok: false, error: 'You are already the host.' });
      return;
    }

    const [target] = await db
      .select()
      .from(roomMembers)
      .where(
        and(
          eq(roomMembers.roomId, parsed.data.roomId),
          eq(roomMembers.userId, parsed.data.targetUserId),
          ne(roomMembers.membershipStatus, 'LEFT')
        )
      )
      .limit(1);
    if (!target) {
      ack?.({ ok: false, error: 'Selected player is not active in this room.' });
      return;
    }

    const now = new Date();
    await db
      .update(rooms)
      .set({ hostUserId: parsed.data.targetUserId, updatedAt: now })
      .where(eq(rooms.id, parsed.data.roomId));

    io.to(parsed.data.roomId).emit('room:host-changed', {
      roomId: parsed.data.roomId,
      hostUserId: parsed.data.targetUserId,
      hostName: target.displayName,
      reason: 'manual',
    });
    await broadcastRoomUpdate(parsed.data.roomId);
    if (room.activeMatchId) {
      await broadcastGameState(room.activeMatchId);
    }
    ack?.({ ok: true, room: await buildPublicRoomState(room, userId) });
  });

  // ── room:cancel ──
  socket.on('room:cancel', async (payload, ack) => {
    const parsed = socketRoomIdSchema.safeParse(payload);
    if (!parsed.success) {
      ack?.({ ok: false, error: 'Invalid room ID.' });
      return;
    }

    const db = getDb();
    const [room] = await db.select().from(rooms).where(eq(rooms.id, parsed.data.roomId)).limit(1);
    if (!room) {
      ack?.({ ok: false, error: 'Room not found.' });
      return;
    }
    if (room.hostUserId !== userId) {
      ack?.({ ok: false, error: 'Only the host can cancel this room.' });
      return;
    }
    if (room.roomStatus === 'IN_PROGRESS') {
      ack?.({ ok: false, error: 'Cannot cancel a room while a match is actively in progress.' });
      return;
    }

    await db
      .update(rooms)
      .set({ roomStatus: 'CANCELLED', updatedAt: new Date() })
      .where(eq(rooms.id, parsed.data.roomId));
    await broadcastRoomUpdate(parsed.data.roomId);
    ack?.({ ok: true });
  });

  // ── room:start ──
  socket.on('room:start', async (payload, ack) => {
    const parsed = socketRoomIdSchema.safeParse(payload);
    if (!parsed.success) {
      ack?.({ ok: false, error: 'Invalid room ID.' });
      return;
    }

    const db = getDb();
    const [room] = await db.select().from(rooms).where(eq(rooms.id, parsed.data.roomId)).limit(1);
    if (!room) {
      ack?.({ ok: false, error: 'Room not found.' });
      return;
    }
    if (room.hostUserId !== userId) {
      ack?.({ ok: false, error: 'Only the room host can start the game.' });
      return;
    }
    if (room.roomStatus === 'IN_PROGRESS') {
      ack?.({ ok: false, error: 'A match is already in progress in this room.' });
      return;
    }
    if (room.roomStatus === 'CANCELLED') {
      ack?.({ ok: false, error: 'This room has been cancelled.' });
      return;
    }

    const activeMembers = await db
      .select()
      .from(roomMembers)
      .where(and(eq(roomMembers.roomId, parsed.data.roomId), ne(roomMembers.membershipStatus, 'LEFT')));
    if (activeMembers.length < MIN_PLAYERS) {
      ack?.({ ok: false, error: `At least ${MIN_PLAYERS} players are required to start.` });
      return;
    }
    if (activeMembers.length !== room.maxPlayers) {
      ack?.({ ok: false, error: `Waiting for all players (${activeMembers.length}/${room.maxPlayers} joined).` });
      return;
    }
    const allReady = activeMembers.every((m) => m.isReady);
    if (!allReady) {
      ack?.({ ok: false, error: 'All players must mark themselves Ready before starting.' });
      return;
    }
    const allConnected = activeMembers.every((m) => m.connected);
    if (!allConnected) {
      ack?.({ ok: false, error: 'All players must be connected before starting the match.' });
      return;
    }

    const matchId = generateId('match');
    const now = new Date();

    const match = await db.transaction(async (tx) => {
      const [matchRow] = await tx
        .insert(matches)
        .values({
          id: matchId,
          roomId: room.id,
          roomCode: room.roomCode,
          status: 'IN_PROGRESS',
          currentRound: 0,
          totalRounds: room.totalRounds,
          playAgainVotes: [],
          startedAt: now,
          completedAt: null,
        })
        .returning();

      const playerInserts = activeMembers.map((m) =>
        tx.insert(matchPlayers).values({
          id: generateId('mp'),
          matchId,
          userId: m.userId,
          displayName: m.displayName,
          avatarUrl: m.avatarUrl || '',
          totalScore: 0,
          finalRank: null,
        })
      );
      await Promise.all(playerInserts);

      await tx
        .update(rooms)
        .set({ roomStatus: 'IN_PROGRESS', activeMatchId: matchId, updatedAt: now })
        .where(eq(rooms.id, room.id));

      return matchRow;
    });

    await startNextRoundInternal(matchId, room.id);

    io.to(parsed.data.roomId).emit('game:started', { matchId, roomId: room.id });
    await broadcastGameState(matchId);
    ack?.({ ok: true, matchId });
  });

  // ── room:leave ──
  socket.on('room:leave', async (payload, ack) => {
    const parsed = socketRoomIdSchema.safeParse(payload);
    if (!parsed.success) {
      ack?.({ ok: false, error: 'Invalid room ID.' });
      return;
    }

    const db = getDb();
    const [room] = await db.select().from(rooms).where(eq(rooms.id, parsed.data.roomId)).limit(1);
    if (!room) {
      ack?.({ ok: true });
      return;
    }

    const [member] = await db
      .select()
      .from(roomMembers)
      .where(
        and(
          eq(roomMembers.roomId, parsed.data.roomId),
          eq(roomMembers.userId, userId),
          ne(roomMembers.membershipStatus, 'LEFT')
        )
      )
      .limit(1);
    if (!member) {
      ack?.({ ok: true });
      return;
    }

    const now = new Date();
    await db
      .update(roomMembers)
      .set({ membershipStatus: 'LEFT', connected: false, isReady: false, leftAt: now })
      .where(eq(roomMembers.id, member.id));
    await db.update(rooms).set({ updatedAt: now }).where(eq(rooms.id, parsed.data.roomId));

    if (room.hostUserId === userId) {
      await autoTransferHost(parsed.data.roomId, 'left');
    }

    socket.leave(parsed.data.roomId);
    await broadcastRoomUpdate(parsed.data.roomId);
    if (room.activeMatchId) {
      await broadcastGameState(room.activeMatchId);
    }
    ack?.({ ok: true });
  });

  // ── game:select-card ──
  socket.on('game:select-card', async (payload, ack) => {
    const parsed = socketSelectCardSchema.safeParse(payload);
    if (!parsed.success) {
      ack?.({ ok: false, error: 'Invalid card selection.' });
      return;
    }

    const db = getDb();
    const [match] = await db.select().from(matches).where(eq(matches.id, parsed.data.matchId)).limit(1);
    if (!match || match.status !== 'IN_PROGRESS') {
      ack?.({ ok: false, error: 'Match is not active.' });
      return;
    }

    const [round] = await db
      .select()
      .from(gameRounds)
      .where(and(eq(gameRounds.matchId, match.id), eq(gameRounds.roundNumber, match.currentRound)))
      .limit(1);
    if (!round || round.gamePhase !== 'CARD_SELECTION') {
      ack?.({ ok: false, error: 'Card selection phase has ended.' });
      return;
    }

    const isPlayer = await db
      .select()
      .from(matchPlayers)
      .where(and(eq(matchPlayers.matchId, match.id), eq(matchPlayers.userId, userId)))
      .limit(1);
    if (isPlayer.length === 0) {
      ack?.({ ok: false, error: 'You are not a participant in this match.' });
      return;
    }

    const alreadyPicked = await db
      .select()
      .from(roundCardSlots)
      .where(and(eq(roundCardSlots.roundId, round.id), eq(roundCardSlots.claimedByUserId, userId)))
      .limit(1);
    if (alreadyPicked.length > 0) {
      ack?.({ ok: false, error: 'You have already selected your card for this round.' });
      return;
    }

    const [slot] = await db
      .select()
      .from(roundCardSlots)
      .where(and(eq(roundCardSlots.roundId, round.id), eq(roundCardSlots.slotIndex, parsed.data.slotIndex)))
      .limit(1);
    if (!slot) {
      ack?.({ ok: false, error: 'Invalid card selection.' });
      return;
    }
    if (slot.claimedByUserId !== null) {
      ack?.({ ok: false, error: 'That card has already been taken by another player.' });
      return;
    }

    const role = slot.role;

    await db
      .update(roundCardSlots)
      .set({ claimedByUserId: userId, autoAssigned: false })
      .where(and(eq(roundCardSlots.roundId, round.id), eq(roundCardSlots.slotIndex, parsed.data.slotIndex)));

    await db.insert(roundRoles).values({
      roundId: round.id,
      userId,
      role,
      pointsAwarded: 0,
    });

    if (role === 'RAJA') {
      await db.update(gameRounds).set({ rajaUserId: userId }).where(eq(gameRounds.id, round.id));
    }
    if (role === 'POLICE') {
      await db.update(gameRounds).set({ policeUserId: userId }).where(eq(gameRounds.id, round.id));
    }
    if (role === 'CHOR') {
      await db.update(gameRounds).set({ actualChorUserId: userId }).where(eq(gameRounds.id, round.id));
    }

    io.to(match.roomId).emit('game:card-selected', {
      matchId: match.id,
      roundNumber: round.roundNumber,
      slotIndex: parsed.data.slotIndex,
      claimedByUserId: userId,
    });

    emitPrivateRole(userId, match.id, round.roundNumber, role, parsed.data.slotIndex, false);

    const allSlots = await db.select().from(roundCardSlots).where(eq(roundCardSlots.roundId, round.id));
    if (allSlots.every((s) => s.claimedByUserId !== null)) {
      await enterRajaRevealPhase(match, round);
    } else {
      await broadcastGameState(match.id);
    }

    ack?.({ ok: true, slotIndex: parsed.data.slotIndex, myRole: role, autoAssigned: false });
  });

  // ── game:continue-raja-phase ──
  socket.on('game:continue-raja-phase', async (payload, ack) => {
    const parsed = socketMatchIdSchema.safeParse(payload);
    if (!parsed.success) {
      ack?.({ ok: false, error: 'Invalid match ID.' });
      return;
    }

    const db = getDb();
    const [match] = await db.select().from(matches).where(eq(matches.id, parsed.data.matchId)).limit(1);
    if (!match || match.status !== 'IN_PROGRESS') {
      ack?.({ ok: false, error: 'Match is not active.' });
      return;
    }

    const [round] = await db
      .select()
      .from(gameRounds)
      .where(and(eq(gameRounds.matchId, match.id), eq(gameRounds.roundNumber, match.currentRound)))
      .limit(1);
    if (!round || round.gamePhase !== 'RAJA_REVEAL') {
      ack?.({ ok: false, error: 'Not currently in Raja reveal phase.' });
      return;
    }
    if (round.rajaUserId !== userId) {
      ack?.({ ok: false, error: 'Only the revealed Raja can continue to the Police phase.' });
      return;
    }

    await advanceRajaToPolice(match.id, round.roundNumber, userId);
    ack?.({ ok: true });
  });

  // ── game:submit-guess ──
  socket.on('game:submit-guess', async (payload, ack) => {
    const parsed = socketGuessSchema.safeParse(payload);
    if (!parsed.success) {
      ack?.({ ok: false, error: 'Invalid guess payload.' });
      return;
    }

    const db = getDb();
    const [match] = await db.select().from(matches).where(eq(matches.id, parsed.data.matchId)).limit(1);
    if (!match || match.status !== 'IN_PROGRESS') {
      ack?.({ ok: false, error: 'Match is not active.' });
      return;
    }

    const [round] = await db
      .select()
      .from(gameRounds)
      .where(and(eq(gameRounds.matchId, match.id), eq(gameRounds.roundNumber, match.currentRound)))
      .limit(1);
    if (!round || round.gamePhase !== 'POLICE_GUESS') {
      ack?.({ ok: false, error: 'Guessing is not allowed in the current phase.' });
      return;
    }
    if (round.scoredAt !== null || round.selectedUserId !== null) {
      ack?.({ ok: false, error: 'Guess has already been submitted for this round.' });
      return;
    }
    if (round.policeUserId !== userId) {
      ack?.({ ok: false, error: 'Only the Police player can submit the guess.' });
      return;
    }
    if (parsed.data.targetUserId === userId) {
      ack?.({ ok: false, error: 'Police cannot select themselves.' });
      return;
    }
    if (parsed.data.targetUserId === round.rajaUserId) {
      ack?.({ ok: false, error: 'Police cannot select the revealed Raja.' });
      return;
    }

    const [targetPlayer] = await db
      .select()
      .from(matchPlayers)
      .where(and(eq(matchPlayers.matchId, match.id), eq(matchPlayers.userId, parsed.data.targetUserId)))
      .limit(1);
    if (!targetPlayer) {
      ack?.({ ok: false, error: 'Selected player is not in this match.' });
      return;
    }

    const roleRows = await db.select().from(roundRoles).where(eq(roundRoles.roundId, round.id));
    const roleByUserId: Record<string, RoleKey> = {};
    for (const r of roleRows) {
      roleByUserId[r.userId] = r.role;
    }

    const scoreOutcome = calculateRoundScores(
      roleByUserId,
      round.policeUserId!,
      parsed.data.targetUserId,
      round.actualChorUserId!
    );

    const nowIso = new Date();
    await db
      .update(gameRounds)
      .set({
        selectedUserId: parsed.data.targetUserId,
        guessCorrect: scoreOutcome.guessCorrect,
        scoredAt: nowIso,
        gamePhase: 'RESULT_REVEAL',
        phaseDeadline: Date.now() + RESULT_REVEAL_DURATION_MS,
      })
      .where(eq(gameRounds.id, round.id));

    for (const rr of roleRows) {
      const awarded = scoreOutcome.pointsByUserId[rr.userId] ?? 0;
      await db
        .update(roundRoles)
        .set({ pointsAwarded: awarded })
        .where(and(eq(roundRoles.roundId, round.id), eq(roundRoles.userId, rr.userId)));

      const [mp] = await db
        .select()
        .from(matchPlayers)
        .where(and(eq(matchPlayers.matchId, match.id), eq(matchPlayers.userId, rr.userId)))
        .limit(1);
      if (mp) {
        await db
          .update(matchPlayers)
          .set({ totalScore: mp.totalScore + awarded })
          .where(
            and(eq(matchPlayers.matchId, match.id), eq(matchPlayers.userId, rr.userId))
          );
      }
    }

    const policeName = targetPlayer.displayName;
    const [chorPlayer] = await db
      .select()
      .from(matchPlayers)
      .where(and(eq(matchPlayers.matchId, match.id), eq(matchPlayers.userId, round.actualChorUserId!)))
      .limit(1);

    const updatedPlayers = await db.select().from(matchPlayers).where(eq(matchPlayers.matchId, match.id));

    const roundResult = {
      roundNumber: round.roundNumber,
      policeUserId: round.policeUserId || '',
      policeName: (await db
        .select()
        .from(matchPlayers)
        .where(and(eq(matchPlayers.matchId, match.id), eq(matchPlayers.userId, round.policeUserId!)))
        .limit(1)
        .then((r) => r[0]?.displayName || 'Police')),
      selectedUserId: parsed.data.targetUserId,
      selectedName: targetPlayer.displayName,
      actualChorUserId: round.actualChorUserId || '',
      actualChorName: chorPlayer?.displayName || 'Chor',
      guessCorrect: scoreOutcome.guessCorrect,
      entries: updatedPlayers.map((mp) => {
        const rr = roleRows.find((r) => r.userId === mp.userId);
        return {
          userId: mp.userId,
          displayName: mp.displayName,
          role: rr?.role || ('CHOR' as RoleKey),
          roundPoints: scoreOutcome.pointsByUserId[mp.userId] ?? 0,
          totalScore: mp.totalScore,
          isHighestScorer: false,
        };
      }),
    };

    io.to(match.roomId).emit('game:guess-result', {
      matchId: match.id,
      roundNumber: round.roundNumber,
      result: roundResult,
    });

    io.to(match.roomId).emit('game:score-updated', {
      matchId: match.id,
      roundNumber: round.roundNumber,
      scores: updatedPlayers.map((p) => ({ userId: p.userId, totalScore: p.totalScore })),
    });

    await broadcastGameState(match.id);

    scheduleTimer(match.id, RESULT_REVEAL_DURATION_MS, () => {
      advanceResultToScoreboard(match.id, round.roundNumber);
    });

    ack?.({ ok: true, result: roundResult });
  });

  // ── game:play-again ──
  socket.on('game:play-again', async (payload, ack) => {
    const parsed = socketMatchIdSchema.safeParse(payload);
    if (!parsed.success) {
      ack?.({ ok: false, error: 'Invalid match ID.' });
      return;
    }

    const db = getDb();
    const [match] = await db.select().from(matches).where(eq(matches.id, parsed.data.matchId)).limit(1);
    if (!match || match.status !== 'COMPLETED') {
      ack?.({ ok: false, error: 'Play Again is only available after a match finishes.' });
      return;
    }

    const isPlayer = await db
      .select()
      .from(matchPlayers)
      .where(and(eq(matchPlayers.matchId, match.id), eq(matchPlayers.userId, userId)))
      .limit(1);
    if (isPlayer.length === 0) {
      ack?.({ ok: false, error: 'Only match participants can vote to play again.' });
      return;
    }

    const votes = match.playAgainVotes || [];
    if (!votes.includes(userId)) {
      votes.push(userId);
      await db.update(matches).set({ playAgainVotes: votes }).where(eq(matches.id, match.id));
    }

    const [room] = await db.select().from(rooms).where(eq(rooms.id, match.roomId)).limit(1);
    const activeMembers = await db
      .select()
      .from(roomMembers)
      .where(and(eq(roomMembers.roomId, match.roomId), ne(roomMembers.membershipStatus, 'LEFT')));

    const eligibleIds = activeMembers.map((m) => m.userId);
    const allConsented =
      eligibleIds.length >= MIN_PLAYERS &&
      eligibleIds.length === (room?.maxPlayers ?? 0) &&
      eligibleIds.every((id) => votes.includes(id));

    if (allConsented && room) {
      await db.update(rooms).set({ roomStatus: 'WAITING', activeMatchId: null }).where(eq(rooms.id, room.id));
      await db.update(roomMembers).set({ isReady: true }).where(eq(roomMembers.roomId, room.id));
      await db.update(matches).set({ playAgainVotes: [] }).where(eq(matches.id, match.id));

      const newMatchId = generateId('match');
      const now = new Date();

      await db.insert(matches).values({
        id: newMatchId,
        roomId: room.id,
        roomCode: room.roomCode,
        status: 'IN_PROGRESS',
        currentRound: 0,
        totalRounds: room.totalRounds,
        playAgainVotes: [],
        startedAt: now,
        completedAt: null,
      });

      const playerInserts = activeMembers.map((m) =>
        db.insert(matchPlayers).values({
          id: generateId('mp'),
          matchId: newMatchId,
          userId: m.userId,
          displayName: m.displayName,
          avatarUrl: m.avatarUrl || '',
          totalScore: 0,
          finalRank: null,
        })
      );
      await Promise.all(playerInserts);

      await db.update(rooms).set({ roomStatus: 'IN_PROGRESS', activeMatchId: newMatchId }).where(eq(rooms.id, room.id));

      await startNextRoundInternal(newMatchId, room.id);

      io.to(room.id).emit('game:started', { matchId: newMatchId, roomId: room.id });
      await broadcastGameState(newMatchId);
      ack?.({ ok: true, started: true, newMatchId, votes });
      return;
    }

    await broadcastGameState(match.id);
    ack?.({ ok: true, started: false, votes });
  });

  // ── game:request-state ──
  socket.on('game:request-state', async (payload, ack) => {
    const parsed = socketRoomIdSchema.safeParse(payload);
    if (!parsed.success) {
      ack?.({ ok: false, error: 'Invalid room ID.' });
      return;
    }

    const db = getDb();
    const [room] = await db.select().from(rooms).where(eq(rooms.id, parsed.data.roomId)).limit(1);
    if (!room) {
      ack?.({ ok: false, error: 'Room not found.' });
      return;
    }

    const [membership] = await db
      .select()
      .from(roomMembers)
      .where(
        and(
          eq(roomMembers.roomId, parsed.data.roomId),
          eq(roomMembers.userId, userId),
          ne(roomMembers.membershipStatus, 'LEFT')
        )
      )
      .limit(1);
    if (!membership) {
      ack?.({ ok: false, error: 'Not authorized for this room.' });
      return;
    }

    socket.join(parsed.data.roomId);
    const match = room.activeMatchId
      ? await db.select().from(matches).where(eq(matches.id, room.activeMatchId)).limit(1).then((r) => r[0])
      : null;
    const roomState = await buildPublicRoomState(room, userId);
    const gameState = match ? await buildClientGameStateFromDb(match.id, room, userId) : null;

    if (gameState) {
      io.to(userRoom(userId)).emit('game:state-restored', gameState);
    }
    ack?.({ ok: true, room: roomState, game: gameState });
  });

  // ── disconnect ──
  socket.on('disconnect', async () => {
    const db = getDb();
    const roomsForUser = await db
      .select()
      .from(roomMembers)
      .where(and(eq(roomMembers.userId, userId), ne(roomMembers.membershipStatus, 'LEFT')));

    const touchedRooms = new Set<string>();
    for (const member of roomsForUser) {
      await db
        .update(roomMembers)
        .set({ connected: false, membershipStatus: 'DISCONNECTED' })
        .where(eq(roomMembers.id, member.id));
      touchedRooms.add(member.roomId);

      const room = await db.select().from(rooms).where(eq(rooms.id, member.roomId)).limit(1).then((r) => r[0]);
      if (room && room.hostUserId === userId) {
        await autoTransferHost(member.roomId, 'disconnected');
      }
    }

    for (const roomId of touchedRooms) {
      io.to(roomId).emit('room:player-disconnected', { roomId, userId });
      await broadcastRoomUpdate(roomId);
      const room = await db.select().from(rooms).where(eq(rooms.id, roomId)).limit(1).then((r) => r[0]);
      if (room?.activeMatchId) {
        await broadcastGameState(room.activeMatchId);
      }
    }
  });
});

// ─── Export ────────────────────────────────────────────────────────────

/**
 * Vercel Node.js WebSocket integration.
 * Exports the HTTP server with Socket.IO attached.
 * Vercel routes WebSocket upgrade requests to this server automatically.
 */

// Initialize Redis adapter (non-blocking). In production, REDIS_URL is set and
// the adapter attaches quickly; cross-instance communication works once connected.
// If Redis is unavailable, the server runs in single-instance mode with a clear warning.
ensureRedis();

export default server;
