import fs from 'node:fs';
import path from 'node:path';
import type {
  GamePhase,
  MembershipStatus,
  RoleKey,
  RoomStatus,
} from '../shared/gameTypes.ts';

export interface StoredUser {
  id: string;
  displayName: string;
  email: string;
  passwordHash: string | null;
  googleId: string | null;
  avatarUrl: string;
  provider: 'google' | 'password';
  soundEnabled: boolean;
  soundVolume: number;
  createdAt: string;
  updatedAt: string;
}

export interface StoredPasswordReset {
  tokenHash: string;
  userId: string;
  expiresAt: number;
  used: boolean;
}

export interface StoredRoom {
  id: string;
  roomCode: string;
  invitationTokenHash: string;
  /** Stored only for host invite link retrieval inside authenticated room session */
  inviteTokenEncrypted: string;
  hostUserId: string;
  maxPlayers: number;
  totalRounds: number;
  roomStatus: RoomStatus;
  activeMatchId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface StoredRoomMember {
  id: string;
  roomId: string;
  userId: string;
  displayName: string;
  avatarUrl: string;
  isReady: boolean;
  membershipStatus: MembershipStatus;
  connected: boolean;
  joinedAt: string;
  leftAt: string | null;
}

export interface StoredMatchPlayer {
  id: string;
  matchId: string;
  userId: string;
  displayName: string;
  avatarUrl: string;
  totalScore: number;
  finalRank: number | null;
}

export interface StoredCardSlot {
  slotIndex: number;
  role: RoleKey;
  claimedByUserId: string | null;
  autoAssigned: boolean;
}

export interface StoredRoundRole {
  userId: string;
  role: RoleKey;
  pointsAwarded: number;
}

export interface StoredGameRound {
  id: string;
  matchId: string;
  roundNumber: number;
  gamePhase: GamePhase;
  selectionDeadline: number | null;
  phaseDeadline: number | null;
  cardSlots: StoredCardSlot[];
  roles: StoredRoundRole[];
  rajaUserId: string | null;
  policeUserId: string | null;
  selectedUserId: string | null;
  actualChorUserId: string | null;
  guessCorrect: boolean | null;
  scoredAt: string | null;
  completedAt: string | null;
}

export interface StoredGameEvent {
  id: string;
  matchId: string;
  roundId: string | null;
  eventType: string;
  eventData: Record<string, unknown>;
  createdAt: string;
}

export interface StoredMatch {
  id: string;
  roomId: string;
  roomCode: string;
  status: 'IN_PROGRESS' | 'COMPLETED';
  currentRound: number;
  totalRounds: number;
  players: StoredMatchPlayer[];
  rounds: StoredGameRound[];
  playAgainVotes: string[];
  startedAt: string;
  completedAt: string | null;
}

export interface ServerDatabase {
  users: Record<string, StoredUser>;
  passwordResets: Record<string, StoredPasswordReset>;
  rooms: Record<string, StoredRoom>;
  roomMembers: StoredRoomMember[];
  matches: Record<string, StoredMatch>;
  events: StoredGameEvent[];
}

const DATA_DIR = path.resolve(process.cwd(), 'data');
const STORE_PATH = path.resolve(DATA_DIR, 'store.json');

function createEmptyDb(): ServerDatabase {
  return {
    users: {},
    passwordResets: {},
    rooms: {},
    roomMembers: [],
    matches: {},
    events: [],
  };
}

let dbCache: ServerDatabase | null = null;
let saveQueued = false;

export function getDb(): ServerDatabase {
  if (dbCache) return dbCache;
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    if (fs.existsSync(STORE_PATH)) {
      const raw = fs.readFileSync(STORE_PATH, 'utf8');
      const parsed = JSON.parse(raw) as Partial<ServerDatabase>;
      dbCache = {
        users: parsed.users || {},
        passwordResets: parsed.passwordResets || {},
        rooms: parsed.rooms || {},
        roomMembers: Array.isArray(parsed.roomMembers) ? parsed.roomMembers : [],
        matches: parsed.matches || {},
        events: Array.isArray(parsed.events) ? parsed.events : [],
      };
      return dbCache;
    }
  } catch (err) {
    console.error('[Store] Failed to load store.json, starting fresh:', err);
  }
  dbCache = createEmptyDb();
  persistDbNow();
  return dbCache;
}

export function persistDbNow(): void {
  if (!dbCache) return;
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    const tmpPath = `${STORE_PATH}.${process.pid}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(dbCache), 'utf8');
    fs.renameSync(tmpPath, STORE_PATH);
  } catch (err) {
    console.error('[Store] Failed to persist store.json:', err);
  }
}

export function schedulePersistDb(): void {
  if (saveQueued) return;
  saveQueued = true;
  setImmediate(() => {
    saveQueued = false;
    persistDbNow();
  });
}

export function addGameEvent(
  matchId: string,
  roundId: string | null,
  eventType: string,
  eventData: Record<string, unknown>
): void {
  const db = getDb();
  db.events.push({
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    matchId,
    roundId,
    eventType,
    eventData,
    createdAt: new Date().toISOString(),
  });
  // Keep event log bounded
  if (db.events.length > 5000) {
    db.events = db.events.slice(-4000);
  }
}
