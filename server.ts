import 'dotenv/config';
import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import express, { type Request, type Response, type NextFunction } from 'express';
import { Server as SocketIOServer } from 'socket.io';
import { z } from 'zod';
import {
  authenticateToken,
  checkRateLimit,
  hashPassword,
  hashToken,
  signSessionToken,
  toPublicUser,
  verifyPassword,
} from './server/auth.ts';
import { getDb, persistDbNow, type StoredUser } from './server/store.ts';
import { gameEngine } from './server/gameEngine.ts';
import type {
  DashboardStats,
  MatchDetailDto,
  MatchHistoryItem,
} from './shared/gameTypes.ts';

declare global {
  namespace Express {
    interface Request {
      authUser?: StoredUser;
    }
  }
}

const PORT = Number(process.env.PORT || 3000);
const isProduction = process.env.NODE_ENV === 'production';

// Zod Validation Schemas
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

async function requireAuth(req: Request, res: Response, next: NextFunction) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  const authType = req.headers['x-auth-provider'] === 'firebase'
    ? 'firebase'
    : req.headers['x-auth-provider'] === 'session'
      ? 'session'
      : undefined;

  const user = await authenticateToken(token, authType);
  if (!user) {
    res.status(401).json({ error: 'Authentication required. Please sign in again.' });
    return;
  }
  req.authUser = user;
  next();
}

async function startServer() {
  const app = express();
  app.set('trust proxy', 1);
  const configuredOrigins = [
    ...(process.env.CORS_ORIGIN || '').split(','),
    ...(process.env.CLIENT_URL || '').split(','),
    ...(process.env.APP_URL || '').split(','),
  ]
    .map((o) => o.trim().replace(/\/+$/, ''))
    .filter((o) => o && o !== 'MY_APP_URL');

  const isOriginAllowed = (origin: string | undefined): boolean => {
    if (!origin) return true; // non-browser clients / same-origin
    if (configuredOrigins.length === 0) return true; // no allowlist set (local/preview dev)
    const normalized = origin.trim().replace(/\/+$/, '');
    return configuredOrigins.includes(normalized);
  };

  app.use((req, res, next) => {
    const origin = req.headers.origin;
    if (origin && isOriginAllowed(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PATCH,PUT,DELETE,OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Auth-Provider');
    }
    if (req.method === 'OPTIONS') {
      if (origin && !isOriginAllowed(origin)) {
        res.status(403).json({ error: 'CORS origin denied.' });
        return;
      }
      res.sendStatus(204);
      return;
    }
    next();
  });

  app.use(express.json({ limit: '100kb' }));

  const server = http.createServer(app);
  const io = new SocketIOServer(server, {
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

  gameEngine.attachIO(io);

  // ---------- HEALTH ----------
  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok', time: new Date().toISOString() });
  });

  // ---------- AUTH ROUTES ----------
  app.post('/api/auth/register', (req, res) => {
    const ip = req.ip || 'local';
    if (!checkRateLimit(`reg:${ip}`, 15, 60_000)) {
      res.status(429).json({ error: 'Too many registration attempts. Please wait a minute.' });
      return;
    }

    const parsed = registerSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid registration details.' });
      return;
    }

    const db = getDb();
    const email = parsed.data.email.toLowerCase();
    const exists = Object.values(db.users).some((u) => u.email.toLowerCase() === email);
    if (exists) {
      res.status(409).json({ error: 'An account with this email already exists.' });
      return;
    }

    const now = new Date().toISOString();
    const id = `usr_${crypto.randomBytes(10).toString('hex')}`;
    const user: StoredUser = {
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
    };

    db.users[id] = user;
    persistDbNow();

    const sessionToken = signSessionToken(id);
    res.status(201).json({ token: sessionToken, user: toPublicUser(user) });
  });

  app.post('/api/auth/login', (req, res) => {
    const ip = req.ip || 'local';
    if (!checkRateLimit(`login:${ip}`, 20, 60_000)) {
      res.status(429).json({ error: 'Too many sign-in attempts. Please wait a minute.' });
      return;
    }

    const parsed = loginSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Please provide a valid email and password.' });
      return;
    }

    const db = getDb();
    const email = parsed.data.email.toLowerCase();
    const user = Object.values(db.users).find((u) => u.email.toLowerCase() === email);
    if (!user || !user.passwordHash || !verifyPassword(parsed.data.password, user.passwordHash)) {
      res.status(401).json({ error: 'Invalid email or password.' });
      return;
    }

    const sessionToken = signSessionToken(user.id);
    res.json({ token: sessionToken, user: toPublicUser(user) });
  });

  app.post('/api/auth/forgot-password', (req, res) => {
    const ip = req.ip || 'local';
    if (!checkRateLimit(`fp:${ip}`, 10, 60_000)) {
      res.status(429).json({ error: 'Too many reset requests. Please wait a minute.' });
      return;
    }
    const parsed = forgotSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Please enter a valid email address.' });
      return;
    }
    const db = getDb();
    const user = Object.values(db.users).find(
      (u) => u.email.toLowerCase() === parsed.data.email.toLowerCase() && u.provider === 'password'
    );
    // Avoid exposing account existence, while returning reset token in dev preview when no SMTP is configured
    if (!user) {
      res.json({
        message: 'If an email/password account matches, a reset link has been generated.',
      });
      return;
    }

    const rawResetToken = crypto.randomBytes(20).toString('hex');
    const tokenHash = hashToken(rawResetToken);
    db.passwordResets[tokenHash] = {
      tokenHash,
      userId: user.id,
      expiresAt: Date.now() + 1000 * 60 * 20, // 20 minutes
      used: false,
    };
    persistDbNow();

    res.json({
      message: 'Password reset token created. Enter it below to choose a new password.',
      // Shown only when no external SMTP mail server is configured
      resetToken: process.env.SMTP_HOST ? undefined : rawResetToken,
    });
  });

  app.post('/api/auth/reset-password', (req, res) => {
    const parsed = resetSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Valid reset token and new password (min 6 chars) are required.' });
      return;
    }
    const db = getDb();
    const tokenHash = hashToken(parsed.data.token);
    const entry = db.passwordResets[tokenHash];
    if (!entry || entry.used || entry.expiresAt < Date.now()) {
      res.status(400).json({ error: 'Reset token is invalid or has expired.' });
      return;
    }
    const user = db.users[entry.userId];
    if (!user) {
      res.status(404).json({ error: 'Account not found.' });
      return;
    }
    user.passwordHash = hashPassword(parsed.data.newPassword);
    user.updatedAt = new Date().toISOString();
    entry.used = true;
    persistDbNow();
    res.json({ message: 'Your password has been updated. You can now sign in.' });
  });

  app.get('/api/auth/me', requireAuth, (req, res) => {
    res.json({ user: toPublicUser(req.authUser!) });
  });

  app.patch('/api/auth/profile', requireAuth, (req, res) => {
    const parsed = updateProfileSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid profile update.' });
      return;
    }
    const db = getDb();
    const user = db.users[req.authUser!.id];
    if (!user) {
      res.status(404).json({ error: 'User not found.' });
      return;
    }

    if (parsed.data.displayName !== undefined) {
      user.displayName = parsed.data.displayName;
      // Keep displayName synced in active room memberships
      for (const m of db.roomMembers) {
        if (m.userId === user.id && m.membershipStatus !== 'LEFT') {
          m.displayName = parsed.data.displayName;
        }
      }
    }
    if (parsed.data.soundEnabled !== undefined) {
      user.soundEnabled = parsed.data.soundEnabled;
    }
    if (parsed.data.soundVolume !== undefined) {
      user.soundVolume = parsed.data.soundVolume;
    }
    user.updatedAt = new Date().toISOString();
    persistDbNow();
    res.json({ user: toPublicUser(user) });
  });

  // ---------- DASHBOARD & HISTORY ----------
  app.get('/api/dashboard', requireAuth, (req, res) => {
    const userId = req.authUser!.id;
    const db = getDb();

    const userMatches = Object.values(db.matches)
      .filter((m) => m.players.some((p) => p.userId === userId))
      .sort((a, b) => new Date(b.startedAt).getTime() - new Date(a.startedAt).getTime());

    const completed = userMatches.filter((m) => m.status === 'COMPLETED');
    let totalWins = 0;
    let firstPlaceFinishes = 0;
    let totalPointsEarned = 0;

    for (const match of completed) {
      const me = match.players.find((p) => p.userId === userId);
      if (me) {
        totalPointsEarned += me.totalScore;
        if (me.finalRank === 1) {
          totalWins += 1;
          firstPlaceFinishes += 1;
        }
      }
    }

    const stats: DashboardStats = {
      totalGamesPlayed: completed.length,
      totalWins,
      firstPlaceFinishes,
      totalPointsEarned,
    };

    const history: MatchHistoryItem[] = userMatches.slice(0, 50).map((match) => {
      const me = match.players.find((p) => p.userId === userId);
      const winner = [...match.players].sort((a, b) => (a.finalRank ?? 99) - (b.finalRank ?? 99))[0];
      const startMs = new Date(match.startedAt).getTime();
      const endMs = match.completedAt ? new Date(match.completedAt).getTime() : Date.now();
      return {
        matchId: match.id,
        roomId: match.roomId,
        roomCode: match.roomCode,
        playerCount: match.players.length,
        totalRounds: match.totalRounds,
        status: match.status,
        finalScore: me?.totalScore ?? 0,
        finalRank: me?.finalRank ?? 0,
        winnerName: match.status === 'COMPLETED' ? winner?.displayName || '—' : 'In Progress',
        durationSec: Math.max(0, Math.round((endMs - startMs) / 1000)),
        startedAt: match.startedAt,
        completedAt: match.completedAt,
      };
    });

    const myRooms = db.roomMembers
      .filter((m) => m.userId === userId && m.membershipStatus !== 'LEFT')
      .map((m) => db.rooms[m.roomId])
      .filter((r): r is NonNullable<typeof r> => !!r && r.roomStatus !== 'CANCELLED')
      .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime())
      .slice(0, 12)
      .map((r) => gameEngine.buildPublicRoomState(r, userId));

    res.json({ stats, history, myRooms });
  });

  app.get('/api/matches/:matchId', requireAuth, (req, res) => {
    const userId = req.authUser!.id;
    const matchId = req.params.matchId;
    const db = getDb();
    const match = db.matches[matchId];
    if (!match) {
      res.status(404).json({ error: 'Match not found.' });
      return;
    }
    const isParticipant = match.players.some((p) => p.userId === userId);
    if (!isParticipant) {
      res.status(403).json({ error: 'You are not authorized to view this match.' });
      return;
    }

    const startMs = new Date(match.startedAt).getTime();
    const endMs = match.completedAt ? new Date(match.completedAt).getTime() : Date.now();
    const nameMap = new Map(match.players.map((p) => [p.userId, p.displayName]));

    const detail: MatchDetailDto = {
      matchId: match.id,
      roomId: match.roomId,
      roomCode: match.roomCode,
      playerCount: match.players.length,
      totalRounds: match.totalRounds,
      startedAt: match.startedAt,
      completedAt: match.completedAt,
      durationSec: Math.max(0, Math.round((endMs - startMs) / 1000)),
      players: [...match.players]
        .sort((a, b) => b.totalScore - a.totalScore)
        .map((p) => ({
          userId: p.userId,
          displayName: p.displayName,
          totalScore: p.totalScore,
          finalRank: p.finalRank ?? 1,
        })),
      // Only expose full role details for completed/scored rounds (never leak active hidden round roles!)
      rounds: match.rounds
        .filter((r) => r.scoredAt !== null)
        .map((r) => ({
          roundNumber: r.roundNumber,
          policeName: nameMap.get(r.policeUserId || '') || 'Police',
          selectedName: nameMap.get(r.selectedUserId || '') || 'Player',
          actualChorName: nameMap.get(r.actualChorUserId || '') || 'Chor',
          guessCorrect: Boolean(r.guessCorrect),
          roles: r.roles.map((rr) => ({
            userId: rr.userId,
            displayName: nameMap.get(rr.userId) || 'Player',
            role: rr.role,
            pointsAwarded: rr.pointsAwarded,
          })),
        })),
    };

    res.json({ match: detail });
  });

  // ---------- ROOM ROUTES ----------
  app.post('/api/rooms', requireAuth, (req, res) => {
    const user = req.authUser!;
    if (!checkRateLimit(`room:${user.id}`, 12, 60_000)) {
      res.status(429).json({ error: 'Too many rooms created recently. Please wait.' });
      return;
    }
    const parsed = createRoomSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid room settings.' });
      return;
    }
    try {
      const result = gameEngine.createRoom(user, parsed.data.maxPlayers, parsed.data.totalRounds);
      res.status(201).json(result);
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  // Public preview of invite token validity (never exposes secret token or hidden data)
  app.get('/api/rooms/invite-info/:token', (req, res) => {
    const token = req.params.token;
    const room = gameEngine.getRoomByInviteToken(token);
    if (!room || room.roomStatus === 'CANCELLED') {
      res.status(404).json({ error: 'Invalid or expired invitation link.' });
      return;
    }
    const db = getDb();
    const memberCount = db.roomMembers.filter(
      (m) => m.roomId === room.id && m.membershipStatus !== 'LEFT'
    ).length;
    const host = db.users[room.hostUserId];
    res.json({
      roomId: room.id,
      roomCode: room.roomCode,
      hostName: host?.displayName || 'Host',
      maxPlayers: room.maxPlayers,
      currentPlayers: memberCount,
      totalRounds: room.totalRounds,
      roomStatus: room.roomStatus,
    });
  });

  app.post('/api/rooms/join', requireAuth, (req, res) => {
    const parsed = joinRoomSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Provide a valid invitation link or Room ID.' });
      return;
    }
    try {
      const room = gameEngine.joinRoom({
        user: req.authUser!,
        inviteToken: parsed.data.inviteToken,
        roomCode: parsed.data.roomCode,
        roomId: parsed.data.roomId,
      });
      res.json({ room });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.get('/api/rooms/:roomId/state', requireAuth, (req, res) => {
    const userId = req.authUser!.id;
    const roomId = req.params.roomId;
    const db = getDb();
    const room = db.rooms[roomId];
    if (!room) {
      res.status(404).json({ error: 'Room not found.' });
      return;
    }
    const isMember = db.roomMembers.some(
      (m) => m.roomId === roomId && m.userId === userId && m.membershipStatus !== 'LEFT'
    );
    if (!isMember) {
      res.status(403).json({ error: 'You are not a member of this private room.' });
      return;
    }
    const activeMatch = gameEngine.getActiveMatchForRoom(roomId);
    res.json({
      room: gameEngine.buildPublicRoomState(room, userId),
      game: activeMatch ? gameEngine.buildClientGameState(activeMatch, userId) : null,
    });
  });

  // ---------- SOCKET.IO AUTHENTICATION & EVENTS ----------
  io.use(async (socket, next) => {
    const token = socket.handshake.auth?.token as string | undefined;
    const authType = socket.handshake.auth?.authType as 'firebase' | 'session' | undefined;
    const user = await authenticateToken(token, authType);
    if (!user) {
      next(new Error('Unauthorized socket connection'));
      return;
    }
    socket.data.userId = user.id;
    socket.data.displayName = user.displayName;
    next();
  });

  io.on('connection', (socket) => {
    const userId = socket.data.userId as string;
    gameEngine.registerSocket(userId, socket.id);
    gameEngine.handleUserReconnected(userId);

    // Re-join Socket.IO rooms for every room this user belongs to
    const db = getDb();
    for (const m of db.roomMembers) {
      if (m.userId === userId && m.membershipStatus !== 'LEFT') {
        socket.join(m.roomId);
      }
    }

    const withUser = () => getDb().users[userId];

    socket.on('room:create', (payload, ack) => {
      const parsed = createRoomSchema.safeParse(payload);
      if (!parsed.success) {
        ack?.({ ok: false, error: parsed.error.issues[0]?.message || 'Invalid room settings.' });
        return;
      }
      try {
        const user = withUser();
        if (!user) throw new Error('User not found.');
        const res = gameEngine.createRoom(user, parsed.data.maxPlayers, parsed.data.totalRounds);
        socket.join(res.room.id);
        socket.emit('room:created', res);
        ack?.({ ok: true, ...res });
      } catch (err) {
        ack?.({ ok: false, error: (err as Error).message });
      }
    });

    socket.on('room:join', (payload, ack) => {
      const parsed = joinRoomSchema.safeParse(payload);
      if (!parsed.success) {
        ack?.({ ok: false, error: 'Invalid join request.' });
        return;
      }
      try {
        const user = withUser();
        if (!user) throw new Error('User not found.');
        const room = gameEngine.joinRoom({
          user,
          inviteToken: parsed.data.inviteToken,
          roomCode: parsed.data.roomCode,
          roomId: parsed.data.roomId,
        });
        socket.join(room.id);
        const match = gameEngine.getActiveMatchForRoom(room.id);
        const game = match ? gameEngine.buildClientGameState(match, userId) : null;
        ack?.({ ok: true, room, game });
      } catch (err) {
        ack?.({ ok: false, error: (err as Error).message });
      }
    });

    socket.on('room:ready', (payload, ack) => {
      const parsed = socketReadySchema.safeParse(payload);
      if (!parsed.success) {
        ack?.({ ok: false, error: 'Invalid ready payload.' });
        return;
      }
      try {
        const room = gameEngine.setMemberReady(userId, parsed.data.roomId, parsed.data.isReady);
        ack?.({ ok: true, room });
      } catch (err) {
        ack?.({ ok: false, error: (err as Error).message });
      }
    });

    socket.on('room:update-name', (payload, ack) => {
      const parsed = socketNameSchema.safeParse(payload);
      if (!parsed.success) {
        ack?.({ ok: false, error: 'Display name must be 2–40 characters.' });
        return;
      }
      try {
        const room = gameEngine.updateMemberDisplayName(userId, parsed.data.roomId, parsed.data.displayName);
        ack?.({ ok: true, room });
      } catch (err) {
        ack?.({ ok: false, error: (err as Error).message });
      }
    });

    socket.on('room:transfer-host', (payload, ack) => {
      const parsed = socketTransferHostSchema.safeParse(payload);
      if (!parsed.success) {
        ack?.({ ok: false, error: 'Invalid transfer host request.' });
        return;
      }
      try {
        const room = gameEngine.transferHost(userId, parsed.data.roomId, parsed.data.targetUserId);
        ack?.({ ok: true, room });
      } catch (err) {
        ack?.({ ok: false, error: (err as Error).message });
      }
    });

    socket.on('room:cancel', (payload, ack) => {
      const parsed = socketRoomIdSchema.safeParse(payload);
      if (!parsed.success) {
        ack?.({ ok: false, error: 'Invalid room ID.' });
        return;
      }
      try {
        gameEngine.cancelRoom(userId, parsed.data.roomId);
        ack?.({ ok: true });
      } catch (err) {
        ack?.({ ok: false, error: (err as Error).message });
      }
    });

    socket.on('room:start', (payload, ack) => {
      const parsed = socketRoomIdSchema.safeParse(payload);
      if (!parsed.success) {
        ack?.({ ok: false, error: 'Invalid room ID.' });
        return;
      }
      try {
        const game = gameEngine.startMatch(userId, parsed.data.roomId);
        ack?.({ ok: true, game });
      } catch (err) {
        ack?.({ ok: false, error: (err as Error).message });
      }
    });

    socket.on('room:leave', (payload, ack) => {
      const parsed = socketRoomIdSchema.safeParse(payload);
      if (!parsed.success) {
        ack?.({ ok: false, error: 'Invalid room ID.' });
        return;
      }
      gameEngine.leaveRoomExplicitly(userId, parsed.data.roomId);
      socket.leave(parsed.data.roomId);
      ack?.({ ok: true });
    });

    socket.on('game:select-card', (payload, ack) => {
      const parsed = socketSelectCardSchema.safeParse(payload);
      if (!parsed.success) {
        ack?.({ ok: false, error: 'Invalid card selection.' });
        return;
      }
      try {
        const res = gameEngine.selectCard(userId, parsed.data.matchId, parsed.data.slotIndex);
        ack?.({ ok: true, ...res });
      } catch (err) {
        ack?.({ ok: false, error: (err as Error).message });
      }
    });

    socket.on('game:continue-raja-phase', (payload, ack) => {
      const parsed = socketMatchIdSchema.safeParse(payload);
      if (!parsed.success) {
        ack?.({ ok: false, error: 'Invalid match ID.' });
        return;
      }
      try {
        gameEngine.continueRajaPhase(userId, parsed.data.matchId);
        ack?.({ ok: true });
      } catch (err) {
        ack?.({ ok: false, error: (err as Error).message });
      }
    });

    socket.on('game:submit-guess', (payload, ack) => {
      const parsed = socketGuessSchema.safeParse(payload);
      if (!parsed.success) {
        ack?.({ ok: false, error: 'Invalid guess payload.' });
        return;
      }
      try {
        const result = gameEngine.submitPoliceGuess(userId, parsed.data.matchId, parsed.data.targetUserId);
        ack?.({ ok: true, result });
      } catch (err) {
        ack?.({ ok: false, error: (err as Error).message });
      }
    });

    socket.on('game:play-again', (payload, ack) => {
      const parsed = socketMatchIdSchema.safeParse(payload);
      if (!parsed.success) {
        ack?.({ ok: false, error: 'Invalid match ID.' });
        return;
      }
      try {
        const result = gameEngine.votePlayAgain(userId, parsed.data.matchId);
        ack?.({ ok: true, ...result });
      } catch (err) {
        ack?.({ ok: false, error: (err as Error).message });
      }
    });

    socket.on('game:request-state', (payload, ack) => {
      const parsed = socketRoomIdSchema.safeParse(payload);
      if (!parsed.success) {
        ack?.({ ok: false, error: 'Invalid room ID.' });
        return;
      }
      const store = getDb();
      const room = store.rooms[parsed.data.roomId];
      if (!room) {
        ack?.({ ok: false, error: 'Room not found.' });
        return;
      }
      const isMember = store.roomMembers.some(
        (m) => m.roomId === room.id && m.userId === userId && m.membershipStatus !== 'LEFT'
      );
      if (!isMember) {
        ack?.({ ok: false, error: 'Not authorized for this room.' });
        return;
      }
      socket.join(room.id);
      const match = gameEngine.getActiveMatchForRoom(room.id);
      const roomState = gameEngine.buildPublicRoomState(room, userId);
      const gameState = match ? gameEngine.buildClientGameState(match, userId) : null;
      if (gameState) {
        socket.emit('game:state-restored', gameState);
      }
      ack?.({ ok: true, room: roomState, game: gameState });
    });

    socket.on('disconnect', () => {
      const wentOffline = gameEngine.unregisterSocket(userId, socket.id);
      if (wentOffline) {
        gameEngine.handleUserDisconnected(userId);
      }
    });
  });

  // ---------- VITE DEV MIDDLEWARE / PRODUCTION STATIC ----------
  if (!isProduction) {
    app.use('/api', (_req, res) => {
      res.status(404).json({ error: 'API endpoint not found.' });
    });
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.get('*', (req, res) => {
        if (req.path.startsWith('/api/')) {
          res.status(404).json({ error: 'API endpoint not found.' });
          return;
        }
        res.sendFile(path.resolve(distDir, 'index.html'));
      });
    }
  }

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`[Raja Rani Chor Police] Server listening on port ${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('[Server] Fatal startup error:', err);
  process.exit(1);
});
