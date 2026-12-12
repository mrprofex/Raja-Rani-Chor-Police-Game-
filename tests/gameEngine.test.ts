import { describe, expect, it } from 'vitest';
import {
  calculateRoundScores,
  computeFinalRankings,
  getRolesForPlayerCount,
  ROLE_POINTS,
  shuffleArray,
  type RoleKey,
} from '../shared/gameTypes.ts';

describe('Role Distribution Rules', () => {
  it('assigns exact 4 mandatory roles with no duplicates', () => {
    const roles = getRolesForPlayerCount(4);
    expect(roles).toEqual(['RAJA', 'RANI', 'POLICE', 'CHOR']);
    expect(new Set(roles).size).toBe(4);
  });

  it('automatically includes Mantri for 5 players', () => {
    const roles = getRolesForPlayerCount(5);
    expect(roles).toEqual(['RAJA', 'RANI', 'POLICE', 'CHOR', 'MANTRI']);
    expect(new Set(roles).size).toBe(5);
  });

  it('automatically includes Mantri and Shipayi for 6 players', () => {
    const roles = getRolesForPlayerCount(6);
    expect(roles).toEqual(['RAJA', 'RANI', 'POLICE', 'CHOR', 'MANTRI', 'SHIPAYI']);
    expect(new Set(roles).size).toBe(6);
  });

  it('rejects unsupported player counts', () => {
    expect(() => getRolesForPlayerCount(3)).toThrow();
    expect(() => getRolesForPlayerCount(7)).toThrow();
  });

  it('shuffles without losing or duplicating roles', () => {
    const roles = getRolesForPlayerCount(6);
    const shuffled = shuffleArray(roles);
    expect(shuffled).toHaveLength(6);
    expect(new Set(shuffled).size).toBe(6);
    expect([...shuffled].sort()).toEqual([...roles].sort());
  });
});

describe('Authoritative Scoring Engine', () => {
  it('awards normal points when Police correctly catches the Chor (6 players)', () => {
    const roleByUserId: Record<string, RoleKey> = {
      u1: 'RAJA',
      u2: 'RANI',
      u3: 'POLICE',
      u4: 'CHOR',
      u5: 'MANTRI',
      u6: 'SHIPAYI',
    };
    const result = calculateRoundScores(roleByUserId, 'u3', 'u4', 'u4');
    expect(result.guessCorrect).toBe(true);
    expect(result.pointsByUserId).toEqual({
      u1: ROLE_POINTS.RAJA,
      u2: ROLE_POINTS.RANI,
      u3: ROLE_POINTS.POLICE,
      u4: ROLE_POINTS.CHOR,
      u5: ROLE_POINTS.MANTRI,
      u6: ROLE_POINTS.SHIPAYI,
    });
  });

  it('exchanges ONLY Police and Chor points on a wrong guess (Rani, Mantri, Shipayi unchanged)', () => {
    const roleByUserId: Record<string, RoleKey> = {
      u1: 'RAJA',
      u2: 'RANI',
      u3: 'POLICE',
      u4: 'CHOR',
      u5: 'MANTRI',
      u6: 'SHIPAYI',
    };
    // Police accuses Rani (wrong!)
    const result = calculateRoundScores(roleByUserId, 'u3', 'u2', 'u4');
    expect(result.guessCorrect).toBe(false);
    expect(result.pointsByUserId).toEqual({
      u1: 1000, // Raja unchanged
      u2: 800,  // Rani (falsely accused) STILL gets 800
      u3: 0,    // Police gets Chor's 0
      u4: 500,  // Chor gets Police's 500
      u5: 300,  // Mantri unchanged
      u6: 100,  // Shipayi unchanged
    });
  });

  it('prevents Police from guessing themselves or the revealed Raja', () => {
    const roleByUserId: Record<string, RoleKey> = {
      u1: 'RAJA',
      u2: 'RANI',
      u3: 'POLICE',
      u4: 'CHOR',
    };
    expect(() => calculateRoundScores(roleByUserId, 'u3', 'u3', 'u4')).toThrow();
    expect(() => calculateRoundScores(roleByUserId, 'u3', 'u1', 'u4')).toThrow();
  });

  it('rejects duplicate role maps', () => {
    const badMap: Record<string, RoleKey> = {
      u1: 'RAJA',
      u2: 'RAJA',
      u3: 'POLICE',
      u4: 'CHOR',
    };
    expect(() => calculateRoundScores(badMap, 'u3', 'u4', 'u4')).toThrow();
  });
});

describe('Final Tie-Ranking Logic', () => {
  it('assigns equal ranks for tied scores using standard competition ranking', () => {
    const ranked = computeFinalRankings([
      { userId: 'a', displayName: 'Aman', totalScore: 2500 },
      { userId: 'b', displayName: 'Bharat', totalScore: 3000 },
      { userId: 'c', displayName: 'Chirag', totalScore: 3000 },
      { userId: 'd', displayName: 'Dev', totalScore: 1500 },
    ]);

    expect(ranked.map((r) => [r.displayName, r.totalScore, r.finalRank])).toEqual([
      ['Bharat', 3000, 1],
      ['Chirag', 3000, 1],
      ['Aman', 2500, 3],
      ['Dev', 1500, 4],
    ]);
  });
});
