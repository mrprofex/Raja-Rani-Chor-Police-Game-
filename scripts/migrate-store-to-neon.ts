import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { and, eq, isNull } from 'drizzle-orm';
import { z } from 'zod';
import {
  AUTH_PROVIDERS,
  GAME_PHASES,
  MATCH_STATUSES,
  MEMBERSHIP_STATUSES,
  ROLE_KEYS,
  ROOM_STATUSES,
  gameEvents,
  gameRounds,
  matchPlayers,
  matches,
  passwordResets,
  roomMembers,
  rooms,
  roundCardSlots,
  roundRoles,
  users,
  type NewDbGameEvent,
  type NewDbGameRound,
  type NewDbMatch,
  type NewDbMatchPlayer,
  type NewDbPasswordReset,
  type NewDbRoom,
  type NewDbRoomMember,
  type NewDbRoundCardSlot,
  type NewDbRoundRole,
  type NewDbUser,
} from '../src/db/schema.ts';
import { closeDatabase, isDatabaseConfigured, withTransaction } from '../src/db/index.ts';

const SHA256_HEX_RE = /^[0-9a-f]{64}$/;
// Scrypt hash format written by server/auth.ts: `<32-hex salt>:<128-hex derived key>`
const SCRYPT_HASH_RE = /^[0-9a-f]{32}:[0-9a-f]{128}$/;

const isoDateString = z
  .string()
  .min(1)
  .refine((val) => !Number.isNaN(Date.parse(val)), { message: 'Invalid ISO date string' });

const storedUserSchema = z.object({
  id: z.string().min(1),
  displayName: z.string().min(1),
  email: z.string().email(),
  passwordHash: z.string().nullable(),
  googleId: z.string().min(1).nullable(),
  avatarUrl: z.string(),
  provider: z.enum(AUTH_PROVIDERS),
  soundEnabled: z.boolean(),
  soundVolume: z.number().min(0).max(1),
  createdAt: isoDateString,
  updatedAt: isoDateString,
});

const storedPasswordResetSchema = z.object({
  tokenHash: z.string().regex(SHA256_HEX_RE, 'Reset token must be a SHA-256 hex hash'),
  userId: z.string().min(1),
  expiresAt: z.number().int().positive(),
  used: z.boolean(),
});

const storedRoomSchema = z.object({
  id: z.string().min(1),
  roomCode: z.string().min(4).max(12),
  invitationTokenHash: z.string().regex(SHA256_HEX_RE, 'Invitation token must be a SHA-256 hex hash'),
  inviteTokenEncrypted: z.string().min(1),
  hostUserId: z.string().min(1),
  maxPlayers: z.number().int().min(4).max(6),
  totalRounds: z.number().int().min(1).max(500),
  roomStatus: z.enum(ROOM_STATUSES),
  activeMatchId: z.string().min(1).nullable(),
  createdAt: isoDateString,
  updatedAt: isoDateString,
});

const storedRoomMemberSchema = z.object({
  id: z.string().min(1),
  roomId: z.string().min(1),
  userId: z.string().min(1),
  displayName: z.string().min(1),
  avatarUrl: z.string(),
  isReady: z.boolean(),
  membershipStatus: z.enum(MEMBERSHIP_STATUSES),
  connected: z.boolean(),
  joinedAt: isoDateString,
  leftAt: isoDateString.nullable(),
});

const storedMatchPlayerSchema = z.object({
  id: z.string().min(1),
  matchId: z.string().min(1),
  userId: z.string().min(1),
  displayName: z.string().min(1),
  avatarUrl: z.string(),
  totalScore: z.number().int().min(0),
  finalRank: z.number().int().min(1).nullable(),
});

const storedCardSlotSchema = z.object({
  slotIndex: z.number().int().min(0).max(5),
  role: z.enum(ROLE_KEYS),
  claimedByUserId: z.string().min(1).nullable(),
  autoAssigned: z.boolean(),
});

const storedRoundRoleSchema = z.object({
  userId: z.string().min(1),
  role: z.enum(ROLE_KEYS),
  pointsAwarded: z.number().int().min(0),
});

const storedGameRoundSchema = z.object({
  id: z.string().min(1),
  matchId: z.string().min(1),
  roundNumber: z.number().int().min(1),
  gamePhase: z.enum(GAME_PHASES),
  selectionDeadline: z.number().int().positive().nullable(),
  phaseDeadline: z.number().int().positive().nullable(),
  cardSlots: z.array(storedCardSlotSchema),
  roles: z.array(storedRoundRoleSchema),
  rajaUserId: z.string().min(1).nullable(),
  policeUserId: z.string().min(1).nullable(),
  selectedUserId: z.string().min(1).nullable(),
  actualChorUserId: z.string().min(1).nullable(),
  guessCorrect: z.boolean().nullable(),
  scoredAt: isoDateString.nullable(),
  completedAt: isoDateString.nullable(),
});

const storedMatchSchema = z.object({
  id: z.string().min(1),
  roomId: z.string().min(1),
  roomCode: z.string().min(4).max(12),
  status: z.enum(MATCH_STATUSES),
  currentRound: z.number().int().min(0),
  totalRounds: z.number().int().min(1).max(500),
  players: z.array(storedMatchPlayerSchema),
  rounds: z.array(storedGameRoundSchema),
  playAgainVotes: z.array(z.string().min(1)),
  startedAt: isoDateString,
  completedAt: isoDateString.nullable(),
});

const storedGameEventSchema = z.object({
  id: z.string().min(1),
  matchId: z.string().min(1),
  roundId: z.string().min(1).nullable(),
  eventType: z.string().min(1),
  eventData: z.record(z.string(), z.unknown()),
  createdAt: isoDateString,
});

const serverDatabaseSchema = z.object({
  users: z.record(z.string(), storedUserSchema),
  passwordResets: z.record(z.string(), storedPasswordResetSchema),
  rooms: z.record(z.string(), storedRoomSchema),
  roomMembers: z.array(storedRoomMemberSchema),
  matches: z.record(z.string(), storedMatchSchema),
  events: z.array(storedGameEventSchema),
});

export interface TableMigrationStats {
  attempted: number;
  inserted: number;
  skipped: number;
}

export interface MigrationPlan {
  users: NewDbUser[];
  passwordResets: NewDbPasswordReset[];
  rooms: NewDbRoom[];
  roomMembers: NewDbRoomMember[];
  matches: NewDbMatch[];
  matchPlayers: NewDbMatchPlayer[];
  gameRounds: NewDbGameRound[];
  roundCardSlots: NewDbRoundCardSlot[];
  roundRoles: NewDbRoundRole[];
  gameEvents: NewDbGameEvent[];
  roomActiveMatches: Array<{ roomId: string; activeMatchId: string }>;
}

export type TableName = keyof Omit<MigrationPlan, 'roomActiveMatches'>;

export const TABLE_ORDER: readonly TableName[] = [
  'users',
  'passwordResets',
  'rooms',
  'roomMembers',
  'matches',
  'matchPlayers',
  'gameRounds',
  'roundCardSlots',
  'roundRoles',
  'gameEvents',
] as const;

export interface MigrationReport {
  mode: 'dry-run' | 'apply';
  sourcePath: string;
  valid: boolean;
  committed: boolean;
  tables: Record<TableName, TableMigrationStats>;
  errors: string[];
  warnings: string[];
}

export interface CliOptions {
  mode: 'dry-run' | 'apply';
  sourcePath: string;
}

export function createEmptyTableStats(): Record<TableName, TableMigrationStats> {
  return {
    users: { attempted: 0, inserted: 0, skipped: 0 },
    passwordResets: { attempted: 0, inserted: 0, skipped: 0 },
    rooms: { attempted: 0, inserted: 0, skipped: 0 },
    roomMembers: { attempted: 0, inserted: 0, skipped: 0 },
    matches: { attempted: 0, inserted: 0, skipped: 0 },
    matchPlayers: { attempted: 0, inserted: 0, skipped: 0 },
    gameRounds: { attempted: 0, inserted: 0, skipped: 0 },
    roundCardSlots: { attempted: 0, inserted: 0, skipped: 0 },
    roundRoles: { attempted: 0, inserted: 0, skipped: 0 },
    gameEvents: { attempted: 0, inserted: 0, skipped: 0 },
  };
}

export function parseCliArgs(argv: string[]): CliOptions {
  let hasDryRun = false;
  let hasApply = false;
  let sourcePath = path.resolve(process.cwd(), 'data', 'store.json');

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--dry-run') {
      hasDryRun = true;
    } else if (arg === '--apply') {
      hasApply = true;
    } else if (arg === '--source') {
      const next = argv[i + 1];
      if (!next) {
        throw new Error('Missing file path after --source.');
      }
      sourcePath = path.resolve(process.cwd(), next);
      i += 1;
    } else if (arg.startsWith('--source=')) {
      const value = arg.slice('--source='.length).trim();
      if (!value) {
        throw new Error('Missing file path for --source=.');
      }
      sourcePath = path.resolve(process.cwd(), value);
    } else {
      throw new Error(`Unknown argument: ${arg}. Supported flags: --dry-run, --apply, --source <path>.`);
    }
  }

  if (hasDryRun && hasApply) {
    throw new Error('Cannot specify both --dry-run and --apply at the same time.');
  }

  // Always default to safe read-only dry-run when no mode flag is supplied
  return {
    mode: hasApply ? 'apply' : 'dry-run',
    sourcePath,
  };
}

/**
 * Validates raw parsed JSON from data/store.json and builds a foreign-key-ordered
 * Drizzle migration plan without touching the filesystem or database.
 */
export function validateAndBuildMigrationPlan(raw: unknown): {
  plan: MigrationPlan | null;
  errors: string[];
  warnings: string[];
} {
  const errors: string[] = [];
  const warnings: string[] = [];

  const parsed = serverDatabaseSchema.safeParse(raw);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      const loc = issue.path.length ? issue.path.join('.') : '<root>';
      errors.push(`Schema validation failed at ${loc}: ${issue.message}`);
    }
    return { plan: null, errors, warnings };
  }

  const data = parsed.data;
  const userIds = new Set<string>();
  const emailsLower = new Set<string>();
  const googleIds = new Set<string>();

  const plan: MigrationPlan = {
    users: [],
    passwordResets: [],
    rooms: [],
    roomMembers: [],
    matches: [],
    matchPlayers: [],
    gameRounds: [],
    roundCardSlots: [],
    roundRoles: [],
    gameEvents: [],
    roomActiveMatches: [],
  };

  // 1. Validate users
  for (const [key, user] of Object.entries(data.users)) {
    if (key !== user.id) {
      errors.push(`users key "${key}" does not match user.id "${user.id}".`);
      continue;
    }
    const emailLower = user.email.trim().toLowerCase();
    if (emailsLower.has(emailLower)) {
      errors.push(`Duplicate user email detected for user "${user.id}".`);
      continue;
    }
    if (user.googleId !== null) {
      if (googleIds.has(user.googleId)) {
        errors.push(`Duplicate googleId detected for user "${user.id}".`);
        continue;
      }
      googleIds.add(user.googleId);
    }
    if (user.provider === 'password') {
      if (!user.passwordHash) {
        errors.push(`Password user "${user.id}" is missing passwordHash.`);
        continue;
      }
      if (!SCRYPT_HASH_RE.test(user.passwordHash)) {
        errors.push(`User "${user.id}" has an invalid scrypt passwordHash format (refusing possible plaintext password).`);
        continue;
      }
    } else if (user.passwordHash !== null && !SCRYPT_HASH_RE.test(user.passwordHash)) {
      errors.push(`User "${user.id}" has an invalid scrypt passwordHash format.`);
      continue;
    }

    userIds.add(user.id);
    emailsLower.add(emailLower);

    plan.users.push({
      id: user.id,
      displayName: user.displayName,
      email: emailLower,
      passwordHash: user.passwordHash,
      googleId: user.googleId,
      avatarUrl: user.avatarUrl,
      provider: user.provider,
      soundEnabled: user.soundEnabled,
      soundVolume: user.soundVolume,
      createdAt: new Date(user.createdAt),
      updatedAt: new Date(user.updatedAt),
    });
  }

  // 2. Validate password resets (must reference valid users; SHA-256 hash only)
  for (const [key, reset] of Object.entries(data.passwordResets)) {
    if (key !== reset.tokenHash) {
      errors.push(`passwordResets key does not match entry tokenHash for user "${reset.userId}".`);
      continue;
    }
    if (!userIds.has(reset.userId)) {
      errors.push(`passwordResets entry references missing userId "${reset.userId}".`);
      continue;
    }
    if (reset.expiresAt < Date.now() && !reset.used) {
      warnings.push(`Expired unused password reset found for user "${reset.userId}".`);
    }
    plan.passwordResets.push({
      tokenHash: reset.tokenHash,
      userId: reset.userId,
      expiresAt: reset.expiresAt,
      used: reset.used,
    });
  }

  // 3. Validate rooms (insert with activeMatchId=null first, then link after matches)
  const roomIds = new Set<string>();
  const roomCodes = new Set<string>();
  const inviteHashes = new Set<string>();
  const matchIds = new Set(Object.keys(data.matches));

  for (const [key, room] of Object.entries(data.rooms)) {
    if (key !== room.id) {
      errors.push(`rooms key "${key}" does not match room.id "${room.id}".`);
      continue;
    }
    const normalizedCode = room.roomCode.trim().toUpperCase();
    if (roomCodes.has(normalizedCode)) {
      errors.push(`Duplicate roomCode "${normalizedCode}" detected in rooms.`);
      continue;
    }
    if (inviteHashes.has(room.invitationTokenHash)) {
      errors.push(`Duplicate invitationTokenHash detected for room "${room.id}".`);
      continue;
    }
    if (!userIds.has(room.hostUserId)) {
      errors.push(`Room "${room.id}" references missing hostUserId "${room.hostUserId}".`);
      continue;
    }
    if (room.activeMatchId !== null) {
      if (!matchIds.has(room.activeMatchId)) {
        errors.push(`Room "${room.id}" references missing activeMatchId "${room.activeMatchId}".`);
        continue;
      }
      if (data.matches[room.activeMatchId]?.roomId !== room.id) {
        errors.push(`Room "${room.id}" activeMatchId "${room.activeMatchId}" belongs to a different room.`);
        continue;
      }
    }

    roomIds.add(room.id);
    roomCodes.add(normalizedCode);
    inviteHashes.add(room.invitationTokenHash);

    plan.rooms.push({
      id: room.id,
      roomCode: normalizedCode,
      invitationTokenHash: room.invitationTokenHash,
      inviteTokenEncrypted: room.inviteTokenEncrypted,
      hostUserId: room.hostUserId,
      maxPlayers: room.maxPlayers,
      totalRounds: room.totalRounds,
      roomStatus: room.roomStatus,
      activeMatchId: null,
      createdAt: new Date(room.createdAt),
      updatedAt: new Date(room.updatedAt),
    });

    if (room.activeMatchId !== null) {
      plan.roomActiveMatches.push({
        roomId: room.id,
        activeMatchId: room.activeMatchId,
      });
    }
  }

  // 4. Validate room members
  const memberIds = new Set<string>();
  const roomUserPairs = new Set<string>();

  for (const member of data.roomMembers) {
    if (memberIds.has(member.id)) {
      errors.push(`Duplicate roomMember id "${member.id}".`);
      continue;
    }
    if (!roomIds.has(member.roomId)) {
      errors.push(`roomMember "${member.id}" references missing roomId "${member.roomId}".`);
      continue;
    }
    if (!userIds.has(member.userId)) {
      errors.push(`roomMember "${member.id}" references missing userId "${member.userId}".`);
      continue;
    }
    const pairKey = `${member.roomId}::${member.userId}`;
    if (roomUserPairs.has(pairKey)) {
      errors.push(`Duplicate room membership for room "${member.roomId}" and user "${member.userId}".`);
      continue;
    }

    memberIds.add(member.id);
    roomUserPairs.add(pairKey);

    plan.roomMembers.push({
      id: member.id,
      roomId: member.roomId,
      userId: member.userId,
      displayName: member.displayName,
      avatarUrl: member.avatarUrl,
      isReady: member.isReady,
      membershipStatus: member.membershipStatus,
      connected: member.connected,
      joinedAt: new Date(member.joinedAt),
      leftAt: member.leftAt ? new Date(member.leftAt) : null,
    });
  }

  // 5. Validate matches, match_players, game_rounds, round_card_slots, round_roles
  const matchPlayerIds = new Set<string>();
  const roundIds = new Set<string>();
  const roundMatchById = new Map<string, string>();

  for (const [key, match] of Object.entries(data.matches)) {
    if (key !== match.id) {
      errors.push(`matches key "${key}" does not match match.id "${match.id}".`);
      continue;
    }
    if (!roomIds.has(match.roomId)) {
      errors.push(`Match "${match.id}" references missing roomId "${match.roomId}".`);
      continue;
    }

    const matchUserIds = new Set<string>();
    for (const mp of match.players) {
      if (mp.matchId !== match.id) {
        errors.push(`matchPlayer "${mp.id}" has matchId "${mp.matchId}", expected "${match.id}".`);
        continue;
      }
      if (matchPlayerIds.has(mp.id)) {
        errors.push(`Duplicate matchPlayer id "${mp.id}".`);
        continue;
      }
      if (!userIds.has(mp.userId)) {
        errors.push(`matchPlayer "${mp.id}" references missing userId "${mp.userId}".`);
        continue;
      }
      if (matchUserIds.has(mp.userId)) {
        errors.push(`Duplicate player "${mp.userId}" in match "${match.id}".`);
        continue;
      }
      matchPlayerIds.add(mp.id);
      matchUserIds.add(mp.userId);
      plan.matchPlayers.push({
        id: mp.id,
        matchId: match.id,
        userId: mp.userId,
        displayName: mp.displayName,
        avatarUrl: mp.avatarUrl,
        totalScore: mp.totalScore,
        finalRank: mp.finalRank,
      });
    }

    for (const voterId of match.playAgainVotes) {
      if (!matchUserIds.has(voterId)) {
        warnings.push(`Match "${match.id}" playAgainVotes contains non-participant "${voterId}".`);
      }
    }

    plan.matches.push({
      id: match.id,
      roomId: match.roomId,
      roomCode: match.roomCode.trim().toUpperCase(),
      status: match.status,
      currentRound: match.currentRound,
      totalRounds: match.totalRounds,
      playAgainVotes: match.playAgainVotes,
      startedAt: new Date(match.startedAt),
      completedAt: match.completedAt ? new Date(match.completedAt) : null,
    });

    const roundNumbers = new Set<number>();
    for (const round of match.rounds) {
      if (round.matchId !== match.id) {
        errors.push(`Round "${round.id}" has matchId "${round.matchId}", expected "${match.id}".`);
        continue;
      }
      if (roundIds.has(round.id)) {
        errors.push(`Duplicate round id "${round.id}".`);
        continue;
      }
      if (roundNumbers.has(round.roundNumber)) {
        errors.push(`Duplicate roundNumber ${round.roundNumber} in match "${match.id}".`);
        continue;
      }

      const roleRefs: Array<[string, string | null]> = [
        ['rajaUserId', round.rajaUserId],
        ['policeUserId', round.policeUserId],
        ['selectedUserId', round.selectedUserId],
        ['actualChorUserId', round.actualChorUserId],
      ];
      for (const [field, uid] of roleRefs) {
        if (uid !== null && !matchUserIds.has(uid)) {
          errors.push(`Round "${round.id}" ${field} "${uid}" is not a participant in match "${match.id}".`);
        }
      }

      roundIds.add(round.id);
      roundNumbers.add(round.roundNumber);
      roundMatchById.set(round.id, match.id);

      plan.gameRounds.push({
        id: round.id,
        matchId: match.id,
        roundNumber: round.roundNumber,
        gamePhase: round.gamePhase,
        selectionDeadline: round.selectionDeadline,
        phaseDeadline: round.phaseDeadline,
        rajaUserId: round.rajaUserId,
        policeUserId: round.policeUserId,
        selectedUserId: round.selectedUserId,
        actualChorUserId: round.actualChorUserId,
        guessCorrect: round.guessCorrect,
        scoredAt: round.scoredAt ? new Date(round.scoredAt) : null,
        completedAt: round.completedAt ? new Date(round.completedAt) : null,
      });

      const slotIndices = new Set<number>();
      const slotRoles = new Set<string>();
      const slotClaimers = new Set<string>();
      for (const slot of round.cardSlots) {
        if (slotIndices.has(slot.slotIndex)) {
          errors.push(`Duplicate slotIndex ${slot.slotIndex} in round "${round.id}".`);
          continue;
        }
        if (slotRoles.has(slot.role)) {
          errors.push(`Duplicate role "${slot.role}" in cardSlots of round "${round.id}".`);
          continue;
        }
        if (slot.claimedByUserId !== null) {
          if (!matchUserIds.has(slot.claimedByUserId)) {
            errors.push(`Card slot ${slot.slotIndex} in round "${round.id}" claimed by non-participant "${slot.claimedByUserId}".`);
            continue;
          }
          if (slotClaimers.has(slot.claimedByUserId)) {
            errors.push(`Duplicate card-slot claim by user "${slot.claimedByUserId}" in round "${round.id}".`);
            continue;
          }
          slotClaimers.add(slot.claimedByUserId);
        }
        slotIndices.add(slot.slotIndex);
        slotRoles.add(slot.role);

        plan.roundCardSlots.push({
          roundId: round.id,
          slotIndex: slot.slotIndex,
          role: slot.role,
          claimedByUserId: slot.claimedByUserId,
          autoAssigned: slot.autoAssigned,
        });
      }

      const assignedRoleUsers = new Set<string>();
      const assignedRoles = new Set<string>();
      for (const rr of round.roles) {
        if (!matchUserIds.has(rr.userId)) {
          errors.push(`Round role for user "${rr.userId}" in round "${round.id}" is not a participant in match "${match.id}".`);
          continue;
        }
        if (assignedRoleUsers.has(rr.userId)) {
          errors.push(`Duplicate round role assignment for user "${rr.userId}" in round "${round.id}".`);
          continue;
        }
        if (assignedRoles.has(rr.role)) {
          errors.push(`Duplicate role "${rr.role}" assigned in round "${round.id}".`);
          continue;
        }
        assignedRoleUsers.add(rr.userId);
        assignedRoles.add(rr.role);

        plan.roundRoles.push({
          roundId: round.id,
          userId: rr.userId,
          role: rr.role,
          pointsAwarded: rr.pointsAwarded,
        });
      }
    }
  }

  // 6. Validate game events
  const eventIds = new Set<string>();
  for (const event of data.events) {
    if (eventIds.has(event.id)) {
      errors.push(`Duplicate gameEvent id "${event.id}".`);
      continue;
    }
    if (!matchIds.has(event.matchId)) {
      errors.push(`gameEvent "${event.id}" references missing matchId "${event.matchId}".`);
      continue;
    }
    if (event.roundId !== null) {
      const roundMatchId = roundMatchById.get(event.roundId);
      if (!roundMatchId) {
        errors.push(`gameEvent "${event.id}" references missing roundId "${event.roundId}".`);
        continue;
      }
      if (roundMatchId !== event.matchId) {
        errors.push(`gameEvent "${event.id}" roundId "${event.roundId}" belongs to match "${roundMatchId}", not "${event.matchId}".`);
        continue;
      }
    }
    eventIds.add(event.id);
    plan.gameEvents.push({
      id: event.id,
      matchId: event.matchId,
      roundId: event.roundId,
      eventType: event.eventType,
      eventData: event.eventData,
      createdAt: new Date(event.createdAt),
    });
  }

  if (errors.length > 0) {
    return { plan: null, errors, warnings };
  }

  return { plan, errors, warnings };
}

export function loadStoreJson(sourcePath: string): unknown {
  if (!fs.existsSync(sourcePath)) {
    throw new Error(`Source store file not found: ${sourcePath}`);
  }
  const raw = fs.readFileSync(sourcePath, 'utf8');
  try {
    return JSON.parse(raw) as unknown;
  } catch (err) {
    throw new Error(`Failed to parse JSON at ${sourcePath}: ${(err as Error).message}`);
  }
}

export async function applyMigrationPlan(plan: MigrationPlan): Promise<Record<TableName, TableMigrationStats>> {
  const tables = createEmptyTableStats();

  await withTransaction(async (tx) => {
    // 1. users
    tables.users.attempted = plan.users.length;
    if (plan.users.length > 0) {
      const inserted = await tx
        .insert(users)
        .values(plan.users)
        .onConflictDoNothing()
        .returning({ id: users.id });
      tables.users.inserted = inserted.length;
      tables.users.skipped = plan.users.length - inserted.length;
    }

    // 2. password_resets
    tables.passwordResets.attempted = plan.passwordResets.length;
    if (plan.passwordResets.length > 0) {
      const inserted = await tx
        .insert(passwordResets)
        .values(plan.passwordResets)
        .onConflictDoNothing()
        .returning({ tokenHash: passwordResets.tokenHash });
      tables.passwordResets.inserted = inserted.length;
      tables.passwordResets.skipped = plan.passwordResets.length - inserted.length;
    }

    // 3. rooms (active_match_id set after matches insert to satisfy circular FK cleanly)
    const insertedRoomIds = new Set<string>();
    tables.rooms.attempted = plan.rooms.length;
    if (plan.rooms.length > 0) {
      const inserted = await tx
        .insert(rooms)
        .values(plan.rooms)
        .onConflictDoNothing()
        .returning({ id: rooms.id });
      for (const row of inserted) insertedRoomIds.add(row.id);
      tables.rooms.inserted = inserted.length;
      tables.rooms.skipped = plan.rooms.length - inserted.length;
    }

    // 4. room_members
    tables.roomMembers.attempted = plan.roomMembers.length;
    if (plan.roomMembers.length > 0) {
      const inserted = await tx
        .insert(roomMembers)
        .values(plan.roomMembers)
        .onConflictDoNothing()
        .returning({ id: roomMembers.id });
      tables.roomMembers.inserted = inserted.length;
      tables.roomMembers.skipped = plan.roomMembers.length - inserted.length;
    }

    // 5. matches
    tables.matches.attempted = plan.matches.length;
    if (plan.matches.length > 0) {
      const inserted = await tx
        .insert(matches)
        .values(plan.matches)
        .onConflictDoNothing()
        .returning({ id: matches.id });
      tables.matches.inserted = inserted.length;
      tables.matches.skipped = plan.matches.length - inserted.length;
    }

    // 5b. Restore active_match_id ONLY for rooms newly inserted in this run (never overwrite existing prod rows)
    for (const link of plan.roomActiveMatches) {
      if (!insertedRoomIds.has(link.roomId)) continue;
      await tx
        .update(rooms)
        .set({ activeMatchId: link.activeMatchId })
        .where(and(eq(rooms.id, link.roomId), isNull(rooms.activeMatchId)));
    }

    // 6. match_players
    tables.matchPlayers.attempted = plan.matchPlayers.length;
    if (plan.matchPlayers.length > 0) {
      const inserted = await tx
        .insert(matchPlayers)
        .values(plan.matchPlayers)
        .onConflictDoNothing()
        .returning({ id: matchPlayers.id });
      tables.matchPlayers.inserted = inserted.length;
      tables.matchPlayers.skipped = plan.matchPlayers.length - inserted.length;
    }

    // 7. game_rounds
    tables.gameRounds.attempted = plan.gameRounds.length;
    if (plan.gameRounds.length > 0) {
      const inserted = await tx
        .insert(gameRounds)
        .values(plan.gameRounds)
        .onConflictDoNothing()
        .returning({ id: gameRounds.id });
      tables.gameRounds.inserted = inserted.length;
      tables.gameRounds.skipped = plan.gameRounds.length - inserted.length;
    }

    // 8. round_card_slots
    tables.roundCardSlots.attempted = plan.roundCardSlots.length;
    if (plan.roundCardSlots.length > 0) {
      const inserted = await tx
        .insert(roundCardSlots)
        .values(plan.roundCardSlots)
        .onConflictDoNothing()
        .returning({ roundId: roundCardSlots.roundId, slotIndex: roundCardSlots.slotIndex });
      tables.roundCardSlots.inserted = inserted.length;
      tables.roundCardSlots.skipped = plan.roundCardSlots.length - inserted.length;
    }

    // 9. round_roles
    tables.roundRoles.attempted = plan.roundRoles.length;
    if (plan.roundRoles.length > 0) {
      const inserted = await tx
        .insert(roundRoles)
        .values(plan.roundRoles)
        .onConflictDoNothing()
        .returning({ roundId: roundRoles.roundId, userId: roundRoles.userId });
      tables.roundRoles.inserted = inserted.length;
      tables.roundRoles.skipped = plan.roundRoles.length - inserted.length;
    }

    // 10. game_events
    tables.gameEvents.attempted = plan.gameEvents.length;
    if (plan.gameEvents.length > 0) {
      const inserted = await tx
        .insert(gameEvents)
        .values(plan.gameEvents)
        .onConflictDoNothing()
        .returning({ id: gameEvents.id });
      tables.gameEvents.inserted = inserted.length;
      tables.gameEvents.skipped = plan.gameEvents.length - inserted.length;
    }
  });

  return tables;
}

export async function runMigration(options: CliOptions): Promise<MigrationReport> {
  const report: MigrationReport = {
    mode: options.mode,
    sourcePath: options.sourcePath,
    valid: false,
    committed: false,
    tables: createEmptyTableStats(),
    errors: [],
    warnings: [],
  };

  let raw: unknown;
  try {
    raw = loadStoreJson(options.sourcePath);
  } catch (err) {
    report.errors.push((err as Error).message);
    return report;
  }

  const { plan, errors, warnings } = validateAndBuildMigrationPlan(raw);
  report.errors.push(...errors);
  report.warnings.push(...warnings);

  if (!plan || errors.length > 0) {
    return report;
  }

  let totalRecords = 0;
  report.valid = true;
  for (const name of TABLE_ORDER) {
    report.tables[name].attempted = plan[name].length;
    totalRecords += plan[name].length;
  }

  if (totalRecords === 0) {
    const emptyMsg =
      'Source store contains 0 records across all tables. Restore your backup or pass --source <path>.';
    if (options.mode === 'dry-run') {
      report.warnings.push(emptyMsg);
      return report;
    }
    report.errors.push(`Refusing --apply on an empty store: ${emptyMsg}`);
    return report;
  }

  if (options.mode === 'dry-run') {
    return report;
  }

  if (!isDatabaseConfigured()) {
    report.errors.push('DATABASE_URL is not set. Aborting --apply without making any changes.');
    return report;
  }

  try {
    report.tables = await applyMigrationPlan(plan);
    report.committed = true;
  } catch (err) {
    report.errors.push(`Transaction failed and was rolled back: ${(err as Error).message}`);
  } finally {
    await closeDatabase();
  }

  return report;
}

export function formatMigrationReport(report: MigrationReport): string {
  const lines: string[] = [
    `=== Raja Rani Chor Police — Store → Neon Migration (${report.mode.toUpperCase()}) ===`,
    `Source: ${report.sourcePath} (read-only; never modified or deleted)`,
    `Validation: ${report.valid ? 'PASSED' : 'FAILED'}`,
    `Database Write: ${report.mode === 'dry-run' ? 'SKIPPED (dry-run)' : report.committed ? 'COMMITTED' : 'NOT COMMITTED'}`,
    '',
    'Table Counts:',
  ];

  for (const name of TABLE_ORDER) {
    const s = report.tables[name];
    if (report.mode === 'dry-run') {
      lines.push(`  - ${name.padEnd(16)} ready=${s.attempted}`);
    } else {
      lines.push(`  - ${name.padEnd(16)} attempted=${s.attempted} inserted=${s.inserted} skipped=${s.skipped}`);
    }
  }

  if (report.warnings.length > 0) {
    lines.push('', `Warnings (${report.warnings.length}):`);
    for (const w of report.warnings) lines.push(`  ! ${w}`);
  }

  if (report.errors.length > 0) {
    lines.push('', `Errors (${report.errors.length}):`);
    for (const e of report.errors) lines.push(`  x ${e}`);
  }

  return lines.join('\n');
}

function isExecutedDirectly(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  return import.meta.url === pathToFileURL(path.resolve(entry)).href;
}

async function main() {
  const options = parseCliArgs(process.argv.slice(2));
  const report = await runMigration(options);
  console.log(formatMigrationReport(report));
  if (!report.valid || report.errors.length > 0) {
    process.exitCode = 1;
  }
}

if (isExecutedDirectly()) {
  main().catch((err) => {
    console.error('[Migration] Fatal error:', (err as Error).message);
    process.exitCode = 1;
  });
}
