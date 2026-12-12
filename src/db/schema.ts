import {
  bigint,
  boolean,
  check,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import type {
  GamePhase,
  MembershipStatus,
  RoleKey,
  RoomStatus,
} from '../../shared/gameTypes.ts';

/**
 * Raja Rani Chor Police — Neon PostgreSQL Schema (Drizzle ORM)
 *
 * Source of truth: server/store.ts, data/store.json, and shared/gameTypes.ts.
 *
 * Notable fidelity choices:
 * - String primary keys (`text`) preserve existing IDs verbatim (`usr_*`, Firebase UIDs,
 *   `room_*`, `mem_*`, `match_*`, `mp_*`, `rnd_*`, `<epochMs>-<rand>`).
 * - Deadlines / reset expiries (`expires_at`, `selection_deadline`, `phase_deadline`)
 *   use `bigint` epoch milliseconds to match `server/store.ts` with zero drift.
 * - `round_card_slots` and `round_roles` are normalized from embedded arrays on
 *   `StoredGameRound` using composite primary keys and uniqueness constraints so
 *   duplicate card-slot claims and duplicate roles are blocked at the DB level.
 * - Never stores plaintext passwords or raw password-reset tokens.
 */

export const AUTH_PROVIDERS = ['google', 'password'] as const;
export const ROOM_STATUSES = ['WAITING', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED'] as const satisfies readonly RoomStatus[];
export const MEMBERSHIP_STATUSES = ['ACTIVE', 'DISCONNECTED', 'LEFT'] as const satisfies readonly MembershipStatus[];
export const MATCH_STATUSES = ['IN_PROGRESS', 'COMPLETED'] as const;
export const ROLE_KEYS = ['RAJA', 'RANI', 'POLICE', 'CHOR', 'MANTRI', 'SHIPAYI'] as const satisfies readonly RoleKey[];
export const GAME_PHASES = [
  'WAITING',
  'READY',
  'CARD_SELECTION',
  'RAJA_REVEAL',
  'POLICE_REVEAL',
  'POLICE_GUESS',
  'RESULT_REVEAL',
  'SCOREBOARD',
  'NEXT_ROUND',
  'COMPLETED',
] as const satisfies readonly GamePhase[];

export const users = pgTable(
  'users',
  {
    id: text('id').primaryKey(),
    displayName: text('display_name').notNull(),
    email: text('email').notNull(),
    /** Scrypt `salt:hex` digest only; null for Google-only accounts. */
    passwordHash: text('password_hash'),
    googleId: text('google_id'),
    avatarUrl: text('avatar_url').notNull().default(''),
    provider: text('provider').$type<'google' | 'password'>().notNull(),
    soundEnabled: boolean('sound_enabled').notNull().default(true),
    soundVolume: doublePrecision('sound_volume').notNull().default(0.65),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('users_email_lower_uidx').on(sql`lower(${table.email})`),
    uniqueIndex('users_google_id_uidx')
      .on(table.googleId)
      .where(sql`${table.googleId} is not null`),
    check('users_provider_chk', sql`${table.provider} in ('google', 'password')`),
    check('users_sound_volume_chk', sql`${table.soundVolume} >= 0 and ${table.soundVolume} <= 1`),
  ]
);

export const passwordResets = pgTable(
  'password_resets',
  {
    /** SHA-256 hex digest of reset token; raw tokens are never stored. */
    tokenHash: text('token_hash').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    /** Epoch milliseconds when the reset token expires. */
    expiresAt: bigint('expires_at', { mode: 'number' }).notNull(),
    used: boolean('used').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  },
  (table) => [
    index('password_resets_user_id_idx').on(table.userId),
    index('password_resets_expires_at_idx').on(table.expiresAt),
    check(
      'password_resets_token_hash_sha256_chk',
      sql`char_length(${table.tokenHash}) = 64 and ${table.tokenHash} ~ '^[0-9a-f]{64}$'`
    ),
  ]
);

export const rooms = pgTable(
  'rooms',
  {
    id: text('id').primaryKey(),
    roomCode: text('room_code').notNull(),
    /** SHA-256 hex digest of the private invitation token. */
    invitationTokenHash: text('invitation_token_hash').notNull(),
    /** AES-256-GCM ciphertext (`iv:tag:data`) for authenticated member invite-link retrieval. */
    inviteTokenEncrypted: text('invite_token_encrypted').notNull(),
    hostUserId: text('host_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    maxPlayers: integer('max_players').notNull(),
    totalRounds: integer('total_rounds').notNull(),
    roomStatus: text('room_status').$type<RoomStatus>().notNull(),
    activeMatchId: text('active_match_id').references((): AnyPgColumn => matches.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('rooms_room_code_uidx').on(table.roomCode),
    uniqueIndex('rooms_invitation_token_hash_uidx').on(table.invitationTokenHash),
    index('rooms_host_user_id_idx').on(table.hostUserId),
    index('rooms_status_updated_idx').on(table.roomStatus, table.updatedAt),
    check('rooms_max_players_chk', sql`${table.maxPlayers} between 4 and 6`),
    check('rooms_total_rounds_chk', sql`${table.totalRounds} between 1 and 500`),
    check(
      'rooms_room_status_chk',
      sql`${table.roomStatus} in ('WAITING', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED')`
    ),
  ]
);

export const roomMembers = pgTable(
  'room_members',
  {
    id: text('id').primaryKey(),
    roomId: text('room_id')
      .notNull()
      .references(() => rooms.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    displayName: text('display_name').notNull(),
    avatarUrl: text('avatar_url').notNull().default(''),
    isReady: boolean('is_ready').notNull().default(false),
    membershipStatus: text('membership_status').$type<MembershipStatus>().notNull(),
    connected: boolean('connected').notNull().default(false),
    joinedAt: timestamp('joined_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
    leftAt: timestamp('left_at', { withTimezone: true, mode: 'date' }),
  },
  (table) => [
    uniqueIndex('room_members_room_user_uidx').on(table.roomId, table.userId),
    index('room_members_user_status_idx').on(table.userId, table.membershipStatus),
    index('room_members_room_status_idx').on(table.roomId, table.membershipStatus),
    check(
      'room_members_status_chk',
      sql`${table.membershipStatus} in ('ACTIVE', 'DISCONNECTED', 'LEFT')`
    ),
  ]
);

export const matches = pgTable(
  'matches',
  {
    id: text('id').primaryKey(),
    roomId: text('room_id')
      .notNull()
      .references(() => rooms.id, { onDelete: 'restrict' }),
    roomCode: text('room_code').notNull(),
    status: text('status').$type<'IN_PROGRESS' | 'COMPLETED'>().notNull(),
    currentRound: integer('current_round').notNull().default(0),
    totalRounds: integer('total_rounds').notNull(),
    playAgainVotes: jsonb('play_again_votes')
      .$type<string[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    startedAt: timestamp('started_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
    completedAt: timestamp('completed_at', { withTimezone: true, mode: 'date' }),
  },
  (table) => [
    index('matches_room_id_idx').on(table.roomId),
    index('matches_status_idx').on(table.status),
    index('matches_started_at_idx').on(table.startedAt),
    check('matches_status_chk', sql`${table.status} in ('IN_PROGRESS', 'COMPLETED')`),
    check('matches_current_round_chk', sql`${table.currentRound} >= 0`),
    check('matches_total_rounds_chk', sql`${table.totalRounds} between 1 and 500`),
  ]
);

export const matchPlayers = pgTable(
  'match_players',
  {
    id: text('id').primaryKey(),
    matchId: text('match_id')
      .notNull()
      .references(() => matches.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    displayName: text('display_name').notNull(),
    avatarUrl: text('avatar_url').notNull().default(''),
    totalScore: integer('total_score').notNull().default(0),
    finalRank: integer('final_rank'),
  },
  (table) => [
    uniqueIndex('match_players_match_user_uidx').on(table.matchId, table.userId),
    index('match_players_user_id_idx').on(table.userId),
    index('match_players_match_score_idx').on(table.matchId, table.totalScore),
    check('match_players_total_score_chk', sql`${table.totalScore} >= 0`),
    check(
      'match_players_final_rank_chk',
      sql`${table.finalRank} is null or ${table.finalRank} >= 1`
    ),
  ]
);

export const gameRounds = pgTable(
  'game_rounds',
  {
    id: text('id').primaryKey(),
    matchId: text('match_id')
      .notNull()
      .references(() => matches.id, { onDelete: 'cascade' }),
    roundNumber: integer('round_number').notNull(),
    gamePhase: text('game_phase').$type<GamePhase>().notNull(),
    /** Epoch milliseconds deadline for card selection. */
    selectionDeadline: bigint('selection_deadline', { mode: 'number' }),
    /** Epoch milliseconds deadline for current phase auto-advance. */
    phaseDeadline: bigint('phase_deadline', { mode: 'number' }),
    rajaUserId: text('raja_user_id').references(() => users.id, { onDelete: 'restrict' }),
    policeUserId: text('police_user_id').references(() => users.id, { onDelete: 'restrict' }),
    selectedUserId: text('selected_user_id').references(() => users.id, { onDelete: 'restrict' }),
    actualChorUserId: text('actual_chor_user_id').references(() => users.id, { onDelete: 'restrict' }),
    guessCorrect: boolean('guess_correct'),
    scoredAt: timestamp('scored_at', { withTimezone: true, mode: 'date' }),
    completedAt: timestamp('completed_at', { withTimezone: true, mode: 'date' }),
  },
  (table) => [
    uniqueIndex('game_rounds_match_round_uidx').on(table.matchId, table.roundNumber),
    index('game_rounds_phase_deadline_idx').on(table.gamePhase, table.phaseDeadline),
    index('game_rounds_selection_deadline_idx').on(table.gamePhase, table.selectionDeadline),
    check('game_rounds_round_number_chk', sql`${table.roundNumber} >= 1`),
    check(
      'game_rounds_phase_chk',
      sql`${table.gamePhase} in ('WAITING', 'READY', 'CARD_SELECTION', 'RAJA_REVEAL', 'POLICE_REVEAL', 'POLICE_GUESS', 'RESULT_REVEAL', 'SCOREBOARD', 'NEXT_ROUND', 'COMPLETED')`
    ),
  ]
);

/**
 * Server-only card slots for a round.
 * Never expose `role` to clients except according to phase & ownership privacy rules.
 *
 * Double-claim prevention:
 * - Primary key `(round_id, slot_index)` prevents duplicate slots.
 * - Unique `(round_id, role)` prevents duplicate roles inside a round.
 * - Partial unique `(round_id, claimed_by_user_id) WHERE claimed_by_user_id IS NOT NULL`
 *   prevents any player from claiming more than one slot in the same round.
 */
export const roundCardSlots = pgTable(
  'round_card_slots',
  {
    roundId: text('round_id')
      .notNull()
      .references(() => gameRounds.id, { onDelete: 'cascade' }),
    slotIndex: integer('slot_index').notNull(),
    role: text('role').$type<RoleKey>().notNull(),
    claimedByUserId: text('claimed_by_user_id').references(() => users.id, { onDelete: 'restrict' }),
    autoAssigned: boolean('auto_assigned').notNull().default(false),
  },
  (table) => [
    primaryKey({ name: 'round_card_slots_pk', columns: [table.roundId, table.slotIndex] }),
    uniqueIndex('round_card_slots_round_role_uidx').on(table.roundId, table.role),
    uniqueIndex('round_card_slots_round_claimer_uidx')
      .on(table.roundId, table.claimedByUserId)
      .where(sql`${table.claimedByUserId} is not null`),
    check('round_card_slots_slot_index_chk', sql`${table.slotIndex} between 0 and 5`),
    check(
      'round_card_slots_role_chk',
      sql`${table.role} in ('RAJA', 'RANI', 'POLICE', 'CHOR', 'MANTRI', 'SHIPAYI')`
    ),
  ]
);

/**
 * Server-only assigned role and score snapshot per player per round.
 */
export const roundRoles = pgTable(
  'round_roles',
  {
    roundId: text('round_id')
      .notNull()
      .references(() => gameRounds.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    role: text('role').$type<RoleKey>().notNull(),
    pointsAwarded: integer('points_awarded').notNull().default(0),
  },
  (table) => [
    primaryKey({ name: 'round_roles_pk', columns: [table.roundId, table.userId] }),
    uniqueIndex('round_roles_round_role_uidx').on(table.roundId, table.role),
    index('round_roles_user_id_idx').on(table.userId),
    check(
      'round_roles_role_chk',
      sql`${table.role} in ('RAJA', 'RANI', 'POLICE', 'CHOR', 'MANTRI', 'SHIPAYI')`
    ),
    check('round_roles_points_chk', sql`${table.pointsAwarded} >= 0`),
  ]
);

export const gameEvents = pgTable(
  'game_events',
  {
    id: text('id').primaryKey(),
    matchId: text('match_id')
      .notNull()
      .references(() => matches.id, { onDelete: 'cascade' }),
    roundId: text('round_id').references(() => gameRounds.id, { onDelete: 'set null' }),
    eventType: text('event_type').notNull(),
    eventData: jsonb('event_data')
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  },
  (table) => [
    index('game_events_match_created_idx').on(table.matchId, table.createdAt),
    index('game_events_round_id_idx').on(table.roundId),
  ]
);

export const schema = {
  users,
  passwordResets,
  rooms,
  roomMembers,
  matches,
  matchPlayers,
  gameRounds,
  roundCardSlots,
  roundRoles,
  gameEvents,
};

export type DbUser = typeof users.$inferSelect;
export type NewDbUser = typeof users.$inferInsert;
export type DbPasswordReset = typeof passwordResets.$inferSelect;
export type NewDbPasswordReset = typeof passwordResets.$inferInsert;
export type DbRoom = typeof rooms.$inferSelect;
export type NewDbRoom = typeof rooms.$inferInsert;
export type DbRoomMember = typeof roomMembers.$inferSelect;
export type NewDbRoomMember = typeof roomMembers.$inferInsert;
export type DbMatch = typeof matches.$inferSelect;
export type NewDbMatch = typeof matches.$inferInsert;
export type DbMatchPlayer = typeof matchPlayers.$inferSelect;
export type NewDbMatchPlayer = typeof matchPlayers.$inferInsert;
export type DbGameRound = typeof gameRounds.$inferSelect;
export type NewDbGameRound = typeof gameRounds.$inferInsert;
export type DbRoundCardSlot = typeof roundCardSlots.$inferSelect;
export type NewDbRoundCardSlot = typeof roundCardSlots.$inferInsert;
export type DbRoundRole = typeof roundRoles.$inferSelect;
export type NewDbRoundRole = typeof roundRoles.$inferInsert;
export type DbGameEvent = typeof gameEvents.$inferSelect;
export type NewDbGameEvent = typeof gameEvents.$inferInsert;
