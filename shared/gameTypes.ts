export type RoleKey = 'RAJA' | 'RANI' | 'POLICE' | 'CHOR' | 'MANTRI' | 'SHIPAYI';

export type GamePhase =
  | 'WAITING'
  | 'READY'
  | 'CARD_SELECTION'
  | 'RAJA_REVEAL'
  | 'POLICE_REVEAL'
  | 'POLICE_GUESS'
  | 'RESULT_REVEAL'
  | 'SCOREBOARD'
  | 'NEXT_ROUND'
  | 'COMPLETED';

export type MembershipStatus = 'ACTIVE' | 'DISCONNECTED' | 'LEFT';

export type RoomStatus = 'WAITING' | 'IN_PROGRESS' | 'COMPLETED' | 'CANCELLED';

export const ROLE_POINTS: Record<RoleKey, number> = {
  RAJA: 1000,
  RANI: 800,
  POLICE: 500,
  CHOR: 0,
  MANTRI: 300,
  SHIPAYI: 100,
};

export const ROLE_LABELS: Record<RoleKey, string> = {
  RAJA: 'Raja',
  RANI: 'Rani',
  POLICE: 'Police',
  CHOR: 'Chor',
  MANTRI: 'Mantri',
  SHIPAYI: 'Shipayi',
};

export const ROLE_SUBTITLES: Record<RoleKey, string> = {
  RAJA: 'The Sovereign King',
  RANI: 'The Royal Queen',
  POLICE: 'Inspector of Justice',
  CHOR: 'The Elusive Thief',
  MANTRI: 'Royal Minister',
  SHIPAYI: 'Palace Guard',
};

export const SELECTION_DURATION_MS = 15_000;
export const POLICE_REVEAL_DURATION_MS = 2_400;
export const RESULT_REVEAL_DURATION_MS = 3_600;
export const SCOREBOARD_DURATION_MS = 5_500;
export const RAJA_AUTO_CONTINUE_MS = 45_000;
export const MIN_PLAYERS = 4;
export const MAX_PLAYERS = 6;
export const MIN_ROUNDS = 1;
export const MAX_ROUNDS = 500;
export const DEFAULT_ROUNDS = 100;

export function getRolesForPlayerCount(playerCount: number): RoleKey[] {
  if (playerCount === 4) {
    return ['RAJA', 'RANI', 'POLICE', 'CHOR'];
  }
  if (playerCount === 5) {
    return ['RAJA', 'RANI', 'POLICE', 'CHOR', 'MANTRI'];
  }
  if (playerCount === 6) {
    return ['RAJA', 'RANI', 'POLICE', 'CHOR', 'MANTRI', 'SHIPAYI'];
  }
  throw new Error(`Unsupported player count: ${playerCount}. Expected 4, 5, or 6.`);
}

export function shuffleArray<T>(items: T[], randomIndexFn?: (maxExclusive: number) => number): T[] {
  const result = [...items];
  for (let i = result.length - 1; i > 0; i--) {
    const j = randomIndexFn
      ? randomIndexFn(i + 1)
      : Math.floor(Math.random() * (i + 1));
    const tmp = result[i];
    result[i] = result[j];
    result[j] = tmp;
  }
  return result;
}

export interface RoundScoreResult {
  guessCorrect: boolean;
  policeUserId: string;
  selectedUserId: string;
  actualChorUserId: string;
  pointsByUserId: Record<string, number>;
}

/**
 * Authoritative scoring rules for Raja Rani Chor Police:
 * - Correct Police guess: every role keeps its base points.
 * - Wrong Police guess: ONLY Police and Chor swap points (Police -> 0, Chor -> 500).
 *   All other players (Raja, Rani, Mantri, Shipayi) keep their normal role points.
 */
export function calculateRoundScores(
  roleByUserId: Record<string, RoleKey>,
  policeUserId: string,
  selectedUserId: string,
  actualChorUserId: string
): RoundScoreResult {
  const userIds = Object.keys(roleByUserId);
  const roles = Object.values(roleByUserId);
  const uniqueRoles = new Set(roles);

  if (uniqueRoles.size !== roles.length) {
    throw new Error('Duplicate role detected in round assignments.');
  }
  if (roleByUserId[policeUserId] !== 'POLICE') {
    throw new Error('Specified policeUserId does not hold the POLICE role.');
  }
  if (roleByUserId[actualChorUserId] !== 'CHOR') {
    throw new Error('Specified actualChorUserId does not hold the CHOR role.');
  }
  if (!roleByUserId[selectedUserId]) {
    throw new Error('Selected player is not in this round.');
  }
  if (selectedUserId === policeUserId) {
    throw new Error('Police cannot guess themselves.');
  }
  if (roleByUserId[selectedUserId] === 'RAJA') {
    throw new Error('Police cannot guess the revealed Raja.');
  }

  const guessCorrect = selectedUserId === actualChorUserId;
  const pointsByUserId: Record<string, number> = {};

  for (const userId of userIds) {
    const role = roleByUserId[userId];
    if (guessCorrect) {
      pointsByUserId[userId] = ROLE_POINTS[role];
    } else if (role === 'POLICE') {
      pointsByUserId[userId] = ROLE_POINTS.CHOR; // 0
    } else if (role === 'CHOR') {
      pointsByUserId[userId] = ROLE_POINTS.POLICE; // 500
    } else {
      pointsByUserId[userId] = ROLE_POINTS[role];
    }
  }

  return {
    guessCorrect,
    policeUserId,
    selectedUserId,
    actualChorUserId,
    pointsByUserId,
  };
}

export interface RankablePlayer {
  userId: string;
  displayName: string;
  totalScore: number;
}

export interface RankedPlayer extends RankablePlayer {
  finalRank: number;
}

/**
 * Standard competition tie-ranking (1, 1, 3, 4) sorted deterministically
 * by totalScore descending, then displayName ascending.
 */
export function computeFinalRankings<T extends RankablePlayer>(players: T[]): Array<T & { finalRank: number }> {
  const sorted = [...players].sort((a, b) => {
    if (b.totalScore !== a.totalScore) return b.totalScore - a.totalScore;
    return a.displayName.localeCompare(b.displayName);
  });

  let currentRank = 1;
  return sorted.map((player, index) => {
    if (index > 0 && player.totalScore < sorted[index - 1].totalScore) {
      currentRank = index + 1;
    }
    return {
      ...player,
      finalRank: currentRank,
    };
  });
}

// Shared public DTOs sent over REST & Socket.IO (never containing hidden roles)

export interface PublicUser {
  id: string;
  displayName: string;
  email: string;
  avatarUrl?: string;
  provider: 'google' | 'password';
  soundEnabled: boolean;
  soundVolume: number;
  createdAt: string;
}

export interface PublicRoomMember {
  userId: string;
  displayName: string;
  avatarUrl?: string;
  isReady: boolean;
  connected: boolean;
  membershipStatus: MembershipStatus;
  joinedAt: string;
  isHost: boolean;
}

export interface PublicRoomState {
  id: string;
  roomCode: string;
  hostUserId: string;
  maxPlayers: number;
  totalRounds: number;
  roomStatus: RoomStatus;
  invitePath?: string; // Only returned to creator/authorized member
  members: PublicRoomMember[];
  activeMatchId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PublicCardSlot {
  slotIndex: number;
  claimedByUserId: string | null;
  claimedByName: string | null;
  autoAssigned: boolean;
  /** ONLY populated for revealed roles or when viewing own card after selection */
  revealedRole: RoleKey | null;
}

export interface PublicMatchPlayer {
  userId: string;
  displayName: string;
  avatarUrl?: string;
  totalScore: number;
  finalRank: number | null;
  connected: boolean;
  membershipStatus: MembershipStatus;
  hasSelectedCard: boolean;
  selectedSlotIndex: number | null;
  /** Publicly visible role ONLY when phase permits revealing that role */
  publicRole: RoleKey | null;
  roundPoints: number | null;
}

export interface PublicRoundResult {
  roundNumber: number;
  policeUserId: string;
  policeName: string;
  selectedUserId: string;
  selectedName: string;
  actualChorUserId: string;
  actualChorName: string;
  guessCorrect: boolean;
  entries: Array<{
    userId: string;
    displayName: string;
    role: RoleKey;
    roundPoints: number;
    totalScore: number;
    isHighestScorer: boolean;
  }>;
}

export interface PublicGameState {
  matchId: string;
  roomId: string;
  roomCode: string;
  hostUserId: string;
  status: 'IN_PROGRESS' | 'COMPLETED';
  phase: GamePhase;
  currentRound: number;
  totalRounds: number;
  maxPlayers: number;
  /** Server-calculated remaining milliseconds at emission time */
  remainingMs: number;
  deadlineAt: number | null;
  serverTime: number;
  /** Current viewer's private role for this round (never someone else's hidden role) */
  myRole: RoleKey | null;
  myAutoAssigned: boolean;
  myCardSlot: number | null;
  rajaUserId: string | null;
  policeUserId: string | null;
  cardSlots: PublicCardSlot[];
  players: PublicMatchPlayer[];
  roundResult: PublicRoundResult | null;
  startedAt: string;
  completedAt: string | null;
  durationSec: number;
  playAgainVotes: string[];
}

export interface DashboardStats {
  totalGamesPlayed: number;
  totalWins: number;
  firstPlaceFinishes: number;
  totalPointsEarned: number;
}

export interface MatchHistoryItem {
  matchId: string;
  roomId: string;
  roomCode: string;
  playerCount: number;
  totalRounds: number;
  status: 'IN_PROGRESS' | 'COMPLETED';
  finalScore: number;
  finalRank: number;
  winnerName: string;
  durationSec: number;
  startedAt: string;
  completedAt: string | null;
}

export interface MatchDetailDto {
  matchId: string;
  roomId: string;
  roomCode: string;
  playerCount: number;
  totalRounds: number;
  startedAt: string;
  completedAt: string | null;
  durationSec: number;
  players: Array<{
    userId: string;
    displayName: string;
    totalScore: number;
    finalRank: number;
  }>;
  rounds: Array<{
    roundNumber: number;
    policeName: string;
    selectedName: string;
    actualChorName: string;
    guessCorrect: boolean;
    roles: Array<{
      userId: string;
      displayName: string;
      role: RoleKey;
      pointsAwarded: number;
    }>;
  }>;
}
