import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  formatMigrationReport,
  parseCliArgs,
  runMigration,
  validateAndBuildMigrationPlan,
} from '../scripts/migrate-store-to-neon.ts';
import {
  isPooledNeonConnectionString,
  isDatabaseConfigured,
} from '../src/db/index.ts';
import { schema } from '../src/db/schema.ts';

const VALID_SCRYPT_HASH = `${'a'.repeat(32)}:${'b'.repeat(128)}`;
const VALID_SHA256_A = '1'.repeat(64);
const VALID_SHA256_B = '2'.repeat(64);
const ISO_NOW = '2026-12-12T10:00:00.000Z';

function buildSampleStore() {
  const users = {
    u1: {
      id: 'u1',
      displayName: 'Raja Host',
      email: 'raja@example.com',
      passwordHash: VALID_SCRYPT_HASH,
      googleId: null,
      avatarUrl: '',
      provider: 'password',
      soundEnabled: true,
      soundVolume: 0.7,
      createdAt: ISO_NOW,
      updatedAt: ISO_NOW,
    },
    u2: {
      id: 'u2',
      displayName: 'Rani',
      email: 'rani@example.com',
      passwordHash: null,
      googleId: 'g-uid-2',
      avatarUrl: 'https://example.com/a.png',
      provider: 'google',
      soundEnabled: true,
      soundVolume: 0.5,
      createdAt: ISO_NOW,
      updatedAt: ISO_NOW,
    },
    u3: {
      id: 'u3',
      displayName: 'Police',
      email: 'police@example.com',
      passwordHash: VALID_SCRYPT_HASH,
      googleId: null,
      avatarUrl: '',
      provider: 'password',
      soundEnabled: false,
      soundVolume: 0.65,
      createdAt: ISO_NOW,
      updatedAt: ISO_NOW,
    },
    u4: {
      id: 'u4',
      displayName: 'Chor',
      email: 'chor@example.com',
      passwordHash: VALID_SCRYPT_HASH,
      googleId: null,
      avatarUrl: '',
      provider: 'password',
      soundEnabled: true,
      soundVolume: 0.65,
      createdAt: ISO_NOW,
      updatedAt: ISO_NOW,
    },
  };

  return {
    users,
    passwordResets: {
      [VALID_SHA256_B]: {
        tokenHash: VALID_SHA256_B,
        userId: 'u1',
        expiresAt: Date.now() + 600_000,
        used: false,
      },
    },
    rooms: {
      room_1: {
        id: 'room_1',
        roomCode: 'ABCD23',
        invitationTokenHash: VALID_SHA256_A,
        inviteTokenEncrypted: 'iv:tag:cipher',
        hostUserId: 'u1',
        maxPlayers: 4,
        totalRounds: 10,
        roomStatus: 'IN_PROGRESS',
        activeMatchId: 'match_1',
        createdAt: ISO_NOW,
        updatedAt: ISO_NOW,
      },
    },
    roomMembers: [
      { id: 'mem_1', roomId: 'room_1', userId: 'u1', displayName: 'Raja Host', avatarUrl: '', isReady: true, membershipStatus: 'ACTIVE', connected: true, joinedAt: ISO_NOW, leftAt: null },
      { id: 'mem_2', roomId: 'room_1', userId: 'u2', displayName: 'Rani', avatarUrl: '', isReady: true, membershipStatus: 'ACTIVE', connected: true, joinedAt: ISO_NOW, leftAt: null },
      { id: 'mem_3', roomId: 'room_1', userId: 'u3', displayName: 'Police', avatarUrl: '', isReady: true, membershipStatus: 'ACTIVE', connected: true, joinedAt: ISO_NOW, leftAt: null },
      { id: 'mem_4', roomId: 'room_1', userId: 'u4', displayName: 'Chor', avatarUrl: '', isReady: true, membershipStatus: 'ACTIVE', connected: true, joinedAt: ISO_NOW, leftAt: null },
    ],
    matches: {
      match_1: {
        id: 'match_1',
        roomId: 'room_1',
        roomCode: 'ABCD23',
        status: 'IN_PROGRESS',
        currentRound: 1,
        totalRounds: 10,
        players: [
          { id: 'mp_1', matchId: 'match_1', userId: 'u1', displayName: 'Raja Host', avatarUrl: '', totalScore: 1000, finalRank: null },
          { id: 'mp_2', matchId: 'match_1', userId: 'u2', displayName: 'Rani', avatarUrl: '', totalScore: 800, finalRank: null },
          { id: 'mp_3', matchId: 'match_1', userId: 'u3', displayName: 'Police', avatarUrl: '', totalScore: 500, finalRank: null },
          { id: 'mp_4', matchId: 'match_1', userId: 'u4', displayName: 'Chor', avatarUrl: '', totalScore: 0, finalRank: null },
        ],
        rounds: [
          {
            id: 'rnd_1',
            matchId: 'match_1',
            roundNumber: 1,
            gamePhase: 'SCOREBOARD',
            selectionDeadline: null,
            phaseDeadline: Date.now() + 5000,
            cardSlots: [
              { slotIndex: 0, role: 'RAJA', claimedByUserId: 'u1', autoAssigned: false },
              { slotIndex: 1, role: 'RANI', claimedByUserId: 'u2', autoAssigned: false },
              { slotIndex: 2, role: 'POLICE', claimedByUserId: 'u3', autoAssigned: false },
              { slotIndex: 3, role: 'CHOR', claimedByUserId: 'u4', autoAssigned: true },
            ],
            roles: [
              { userId: 'u1', role: 'RAJA', pointsAwarded: 1000 },
              { userId: 'u2', role: 'RANI', pointsAwarded: 800 },
              { userId: 'u3', role: 'POLICE', pointsAwarded: 500 },
              { userId: 'u4', role: 'CHOR', pointsAwarded: 0 },
            ],
            rajaUserId: 'u1',
            policeUserId: 'u3',
            selectedUserId: 'u4',
            actualChorUserId: 'u4',
            guessCorrect: true,
            scoredAt: ISO_NOW,
            completedAt: ISO_NOW,
          },
        ],
        playAgainVotes: [],
        startedAt: ISO_NOW,
        completedAt: null,
      },
    },
    events: [
      {
        id: '1765533600000-abc123',
        matchId: 'match_1',
        roundId: 'rnd_1',
        eventType: 'GUESS_SUBMITTED',
        eventData: { guessCorrect: true },
        createdAt: ISO_NOW,
      },
    ],
  };
}

const tempFiles: string[] = [];

afterEach(() => {
  for (const file of tempFiles.splice(0)) {
    try {
      fs.unlinkSync(file);
    } catch {
      // ignore cleanup failures
    }
  }
});

describe('Neon Schema & Database Client Foundation', () => {
  it('exposes all 10 required Drizzle tables', () => {
    expect(Object.keys(schema).sort()).toEqual([
      'gameEvents',
      'gameRounds',
      'matchPlayers',
      'matches',
      'passwordResets',
      'roomMembers',
      'rooms',
      'roundCardSlots',
      'roundRoles',
      'users',
    ]);
  });

  it('detects pooled Neon connection strings safely', () => {
    expect(
      isPooledNeonConnectionString('postgresql://user:pass@ep-cool-pooler.ap-southeast-1.aws.neon.tech/db?sslmode=require')
    ).toBe(true);
    expect(
      isPooledNeonConnectionString('postgresql://user:pass@ep-cool.ap-southeast-1.aws.neon.tech/db?sslmode=require')
    ).toBe(false);
    expect(isPooledNeonConnectionString('not-a-url')).toBe(false);
  });

  it('does not require DATABASE_URL during unit tests', () => {
    const prev = process.env.DATABASE_URL;
    delete process.env.DATABASE_URL;
    try {
      expect(isDatabaseConfigured()).toBe(false);
    } finally {
      if (prev !== undefined) process.env.DATABASE_URL = prev;
    }
  });
});

describe('Store-to-Neon Migration Script', () => {
  it('defaults to --dry-run when no mode flag is passed and rejects conflicting flags', () => {
    expect(parseCliArgs([]).mode).toBe('dry-run');
    expect(parseCliArgs(['--dry-run']).mode).toBe('dry-run');
    expect(parseCliArgs(['--apply']).mode).toBe('apply');
    expect(() => parseCliArgs(['--dry-run', '--apply'])).toThrow();
    expect(() => parseCliArgs(['--unknown'])).toThrow();
  });

  it('validates a complete 4-player match and defers circular room activeMatchId linkage', () => {
    const sample = buildSampleStore();
    const { plan, errors } = validateAndBuildMigrationPlan(sample);

    expect(errors).toEqual([]);
    expect(plan).not.toBeNull();
    expect(plan!.users).toHaveLength(4);
    expect(plan!.passwordResets).toHaveLength(1);
    expect(plan!.rooms).toHaveLength(1);
    expect(plan!.rooms[0].activeMatchId).toBeNull();
    expect(plan!.roomActiveMatches).toEqual([{ roomId: 'room_1', activeMatchId: 'match_1' }]);
    expect(plan!.roomMembers).toHaveLength(4);
    expect(plan!.matches).toHaveLength(1);
    expect(plan!.matchPlayers).toHaveLength(4);
    expect(plan!.gameRounds).toHaveLength(1);
    expect(plan!.roundCardSlots).toHaveLength(4);
    expect(plan!.roundRoles).toHaveLength(4);
    expect(plan!.gameEvents).toHaveLength(1);
  });

  it('rejects duplicate card-slot claims by the same player', () => {
    const sample = buildSampleStore();
    sample.matches.match_1.rounds[0].cardSlots[1].claimedByUserId = 'u1';
    const { plan, errors } = validateAndBuildMigrationPlan(sample);
    expect(plan).toBeNull();
    expect(errors.some((e) => e.includes('Duplicate card-slot claim'))).toBe(true);
  });

  it('rejects plaintext passwords and non-SHA256 reset tokens', () => {
    const badPasswordStore = buildSampleStore();
    badPasswordStore.users.u1.passwordHash = 'secret123';
    const pwResult = validateAndBuildMigrationPlan(badPasswordStore);
    expect(pwResult.plan).toBeNull();
    expect(pwResult.errors.some((e) => e.includes('invalid scrypt passwordHash'))).toBe(true);

    const badResetStore = buildSampleStore();
    badResetStore.passwordResets = {
      'plain-token-value': {
        tokenHash: 'plain-token-value',
        userId: 'u1',
        expiresAt: Date.now() + 10_000,
        used: false,
      },
    };
    const resetResult = validateAndBuildMigrationPlan(badResetStore);
    expect(resetResult.plan).toBeNull();
    expect(resetResult.errors.some((e) => e.includes('SHA-256 hex hash'))).toBe(true);
  });

  it('rejects orphaned room members and duplicate case-insensitive emails', () => {
    const orphanStore = buildSampleStore();
    orphanStore.roomMembers[0].userId = 'missing_user';
    const orphanRes = validateAndBuildMigrationPlan(orphanStore);
    expect(orphanRes.plan).toBeNull();
    expect(orphanRes.errors.some((e) => e.includes('missing userId'))).toBe(true);

    const dupEmailStore = buildSampleStore();
    dupEmailStore.users.u2.email = 'RAJA@EXAMPLE.COM';
    const dupRes = validateAndBuildMigrationPlan(dupEmailStore);
    expect(dupRes.plan).toBeNull();
    expect(dupRes.errors.some((e) => e.includes('Duplicate user email'))).toBe(true);
  });

  it('runs --dry-run against an isolated temp file without modifying it or exposing secrets', async () => {
    const tmpFile = path.join(os.tmpdir(), `rrcp-migration-test-${Date.now()}.json`);
    const sample = buildSampleStore();
    const serialized = JSON.stringify(sample);
    fs.writeFileSync(tmpFile, serialized, 'utf8');
    tempFiles.push(tmpFile);

    const report = await runMigration({ mode: 'dry-run', sourcePath: tmpFile });
    const formatted = formatMigrationReport(report);

    expect(report.valid).toBe(true);
    expect(report.committed).toBe(false);
    expect(report.errors).toEqual([]);
    expect(report.tables.users.attempted).toBe(4);
    expect(report.tables.roundCardSlots.attempted).toBe(4);
    expect(formatted).toContain('DRY-RUN');
    expect(formatted).not.toContain(VALID_SCRYPT_HASH);
    expect(formatted).not.toContain(VALID_SHA256_B);
    expect(formatted).not.toContain('iv:tag:cipher');
    expect(fs.readFileSync(tmpFile, 'utf8')).toBe(serialized);
  });

  it('warns on empty --dry-run and refuses --apply on an empty store', async () => {
    const tmpFile = path.join(os.tmpdir(), `rrcp-empty-store-${Date.now()}.json`);
    const emptyPayload = JSON.stringify({
      users: {},
      passwordResets: {},
      rooms: {},
      roomMembers: [],
      matches: {},
      events: [],
    });
    fs.writeFileSync(tmpFile, emptyPayload, 'utf8');
    tempFiles.push(tmpFile);

    const dryReport = await runMigration({ mode: 'dry-run', sourcePath: tmpFile });
    expect(dryReport.valid).toBe(true);
    expect(dryReport.committed).toBe(false);
    expect(dryReport.warnings.some((w) => w.includes('0 records'))).toBe(true);

    const applyReport = await runMigration({ mode: 'apply', sourcePath: tmpFile });
    expect(applyReport.committed).toBe(false);
    expect(applyReport.errors.some((e) => e.includes('Refusing --apply on an empty store'))).toBe(true);
    expect(fs.readFileSync(tmpFile, 'utf8')).toBe(emptyPayload);
  });
});
