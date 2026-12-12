import crypto from 'node:crypto';
import type { Server as SocketIOServer } from 'socket.io';
import {
  calculateRoundScores,
  computeFinalRankings,
  getRolesForPlayerCount,
  shuffleArray,
  MAX_PLAYERS,
  MAX_ROUNDS,
  MIN_PLAYERS,
  MIN_ROUNDS,
  POLICE_REVEAL_DURATION_MS,
  RAJA_AUTO_CONTINUE_MS,
  RESULT_REVEAL_DURATION_MS,
  SCOREBOARD_DURATION_MS,
  SELECTION_DURATION_MS,
  type GamePhase,
  type PublicCardSlot,
  type PublicGameState,
  type PublicMatchPlayer,
  type PublicRoomMember,
  type PublicRoomState,
  type PublicRoundResult,
  type RoleKey,
} from '../shared/gameTypes.ts';
import {
  addGameEvent,
  getDb,
  persistDbNow,
  type StoredCardSlot,
  type StoredGameRound,
  type StoredMatch,
  type StoredRoom,
  type StoredRoomMember,
  type StoredUser,
} from './store.ts';
import { decryptInviteToken, encryptInviteToken, hashToken } from './auth.ts';

function generateRoomCode(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = '';
  for (let i = 0; i < 6; i++) {
    out += chars[crypto.randomInt(chars.length)];
  }
  return out;
}

function generateId(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(8).toString('hex')}`;
}

export class RoyalGameEngine {
  private io: SocketIOServer | null = null;
  private roomTimers = new Map<string, ReturnType<typeof setTimeout>>();
  // Track userId -> set of active socket IDs for accurate multi-tab presence
  private userSockets = new Map<string, Set<string>>();

  attachIO(io: SocketIOServer) {
    this.io = io;
    this.recoverActiveMatches();
  }

  registerSocket(userId: string, socketId: string) {
    let set = this.userSockets.get(userId);
    if (!set) {
      set = new Set();
      this.userSockets.set(userId, set);
    }
    set.add(socketId);
  }

  unregisterSocket(userId: string, socketId: string): boolean {
    const set = this.userSockets.get(userId);
    if (!set) return false;
    set.delete(socketId);
    if (set.size === 0) {
      this.userSockets.delete(userId);
      return true; // user went completely offline
    }
    return false;
  }

  isUserConnected(userId: string): boolean {
    const set = this.userSockets.get(userId);
    return !!set && set.size > 0;
  }

  private clearTimer(matchId: string) {
    const t = this.roomTimers.get(matchId);
    if (t) {
      clearTimeout(t);
      this.roomTimers.delete(matchId);
    }
  }

  private scheduleTimer(matchId: string, delayMs: number, fn: () => void) {
    this.clearTimer(matchId);
    const safeDelay = Math.max(50, delayMs);
    const handle = setTimeout(() => {
      this.roomTimers.delete(matchId);
      try {
        fn();
      } catch (err) {
        console.error(`[GameEngine] Timer callback error for match ${matchId}:`, err);
      }
    }, safeDelay);
    this.roomTimers.set(matchId, handle);
  }

  /**
   * Recover all active matches & timers after a server restart using persisted timestamps.
   */
  private recoverActiveMatches() {
    const db = getDb();
    const now = Date.now();
    // Mark all members disconnected until sockets reconnect
    for (const member of db.roomMembers) {
      if (member.membershipStatus !== 'LEFT') {
        member.connected = this.isUserConnected(member.userId);
      }
    }

    for (const match of Object.values(db.matches)) {
      if (match.status !== 'IN_PROGRESS') continue;
      const round = this.getCurrentRound(match);
      if (!round) continue;

      if (round.gamePhase === 'CARD_SELECTION' && round.selectionDeadline) {
        const remaining = round.selectionDeadline - now;
        this.scheduleTimer(match.id, remaining, () => this.handleSelectionTimeout(match.id, round.roundNumber));
      } else if (round.gamePhase === 'RAJA_REVEAL' && round.phaseDeadline) {
        const remaining = round.phaseDeadline - now;
        this.scheduleTimer(match.id, remaining, () => this.advanceRajaToPolice(match.id, round.roundNumber, null));
      } else if (round.gamePhase === 'POLICE_REVEAL' && round.phaseDeadline) {
        const remaining = round.phaseDeadline - now;
        this.scheduleTimer(match.id, remaining, () => this.advancePoliceRevealToGuess(match.id, round.roundNumber));
      } else if (round.gamePhase === 'RESULT_REVEAL' && round.phaseDeadline) {
        const remaining = round.phaseDeadline - now;
        this.scheduleTimer(match.id, remaining, () => this.advanceResultToScoreboard(match.id, round.roundNumber));
      } else if (round.gamePhase === 'SCOREBOARD' && round.phaseDeadline) {
        const remaining = round.phaseDeadline - now;
        this.scheduleTimer(match.id, remaining, () => this.advanceAfterScoreboard(match.id, round.roundNumber));
      }
    }
    persistDbNow();
  }

  // ---------- ROOM MANAGEMENT ----------

  createRoom(user: StoredUser, maxPlayers: number, totalRounds: number): { room: PublicRoomState; inviteToken: string } {
    if (maxPlayers < MIN_PLAYERS || maxPlayers > MAX_PLAYERS) {
      throw new Error(`Player count must be between ${MIN_PLAYERS} and ${MAX_PLAYERS}.`);
    }
    if (!Number.isInteger(totalRounds) || totalRounds < MIN_ROUNDS || totalRounds > MAX_ROUNDS) {
      throw new Error(`Rounds must be a whole number between ${MIN_ROUNDS} and ${MAX_ROUNDS}.`);
    }

    const db = getDb();
    let roomCode = generateRoomCode();
    const existingCodes = new Set(Object.values(db.rooms).map((r) => r.roomCode));
    while (existingCodes.has(roomCode)) {
      roomCode = generateRoomCode();
    }

    const rawInviteToken = crypto.randomBytes(24).toString('base64url');
    const now = new Date().toISOString();
    const roomId = generateId('room');

    const storedRoom: StoredRoom = {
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
    };

    const member: StoredRoomMember = {
      id: generateId('mem'),
      roomId,
      userId: user.id,
      displayName: user.displayName,
      avatarUrl: user.avatarUrl || '',
      isReady: true, // Host defaults to ready (can still toggle)
      membershipStatus: 'ACTIVE',
      connected: this.isUserConnected(user.id),
      joinedAt: now,
      leftAt: null,
    };

    db.rooms[roomId] = storedRoom;
    db.roomMembers.push(member);
    persistDbNow();

    return {
      room: this.buildPublicRoomState(storedRoom, user.id),
      inviteToken: rawInviteToken,
    };
  }

  getRoomByInviteToken(rawToken: string): StoredRoom | null {
    const db = getDb();
    const tokenHash = hashToken(rawToken.trim());
    return (
      Object.values(db.rooms).find((r) => r.invitationTokenHash === tokenHash) || null
    );
  }

  getRoomByCode(roomCode: string): StoredRoom | null {
    const db = getDb();
    const normalized = roomCode.trim().toUpperCase();
    return (
      Object.values(db.rooms).find((r) => r.roomCode === normalized && r.roomStatus !== 'CANCELLED') || null
    );
  }

  joinRoom(params: {
    user: StoredUser;
    roomId?: string;
    inviteToken?: string;
    roomCode?: string;
  }): PublicRoomState {
    const db = getDb();
    let room: StoredRoom | null = null;

    if (params.inviteToken) {
      room = this.getRoomByInviteToken(params.inviteToken);
      if (!room) throw new Error('Invalid or expired invitation link.');
    } else if (params.roomCode) {
      room = this.getRoomByCode(params.roomCode);
      if (!room) throw new Error('No active room found with that Room ID.');
    } else if (params.roomId) {
      room = db.rooms[params.roomId] || null;
      if (!room) throw new Error('Room not found.');
    }

    if (!room) throw new Error('Room not found.');
    if (room.roomStatus === 'CANCELLED') {
      throw new Error('This room has been cancelled by the host.');
    }

    const existingMember = db.roomMembers.find(
      (m) => m.roomId === room!.id && m.userId === params.user.id
    );

    if (existingMember && existingMember.membershipStatus !== 'LEFT') {
      // Reconnecting existing member — allowed even if match is active!
      existingMember.connected = true;
      existingMember.membershipStatus = 'ACTIVE';
      existingMember.displayName = params.user.displayName;
      if (params.user.avatarUrl) existingMember.avatarUrl = params.user.avatarUrl;
      room.updatedAt = new Date().toISOString();
      persistDbNow();
      this.broadcastRoomUpdate(room.id);
      return this.buildPublicRoomState(room, params.user.id);
    }

    // New member attempting to enter: require room to be WAITING and not full
    if (room.roomStatus === 'IN_PROGRESS') {
      throw new Error('This match has already started. New players cannot join an active match.');
    }
    if (room.roomStatus === 'COMPLETED') {
      throw new Error('This match has already completed.');
    }

    // Enforce invite-only access for new players unless joining via roomCode/inviteToken
    const activeMembers = db.roomMembers.filter(
      (m) => m.roomId === room!.id && m.membershipStatus !== 'LEFT'
    );
    if (activeMembers.length >= room.maxPlayers) {
      throw new Error(`This room is full (${room.maxPlayers}/${room.maxPlayers} players).`);
    }

    // Prevent duplicate display names among active players inside the same room
    const nameTaken = activeMembers.some(
      (m) => m.displayName.toLowerCase() === params.user.displayName.trim().toLowerCase()
    );
    const assignedName = nameTaken
      ? `${params.user.displayName.trim().slice(0, 32)} ${activeMembers.length + 1}`
      : params.user.displayName.trim().slice(0, 40);

    const now = new Date().toISOString();
    if (existingMember && existingMember.membershipStatus === 'LEFT') {
      existingMember.membershipStatus = 'ACTIVE';
      existingMember.connected = true;
      existingMember.isReady = false;
      existingMember.leftAt = null;
      existingMember.joinedAt = now;
      existingMember.displayName = assignedName;
    } else {
      db.roomMembers.push({
        id: generateId('mem'),
        roomId: room.id,
        userId: params.user.id,
        displayName: assignedName,
        avatarUrl: params.user.avatarUrl || '',
        isReady: false,
        membershipStatus: 'ACTIVE',
        connected: true,
        joinedAt: now,
        leftAt: null,
      });
    }

    room.updatedAt = now;
    persistDbNow();

    this.broadcastRoomUpdate(room.id);
    this.io?.to(room.id).emit('room:player-joined', {
      roomId: room.id,
      userId: params.user.id,
      displayName: assignedName,
    });

    return this.buildPublicRoomState(room, params.user.id);
  }

  setMemberReady(userId: string, roomId: string, isReady: boolean): PublicRoomState {
    const db = getDb();
    const room = db.rooms[roomId];
    if (!room) throw new Error('Room not found.');
    if (room.roomStatus !== 'WAITING') {
      throw new Error('Cannot change ready state after the match has started.');
    }
    const member = db.roomMembers.find(
      (m) => m.roomId === roomId && m.userId === userId && m.membershipStatus !== 'LEFT'
    );
    if (!member) throw new Error('You are not a member of this room.');

    member.isReady = isReady;
    member.connected = true;
    member.membershipStatus = 'ACTIVE';
    room.updatedAt = new Date().toISOString();
    persistDbNow();

    this.broadcastRoomUpdate(roomId);
    return this.buildPublicRoomState(room, userId);
  }

  updateMemberDisplayName(userId: string, roomId: string, newName: string): PublicRoomState {
    const db = getDb();
    const room = db.rooms[roomId];
    if (!room) throw new Error('Room not found.');
    const trimmed = newName.trim().slice(0, 40);
    if (trimmed.length < 2) throw new Error('Display name must be at least 2 characters.');

    const member = db.roomMembers.find(
      (m) => m.roomId === roomId && m.userId === userId && m.membershipStatus !== 'LEFT'
    );
    if (!member) throw new Error('You are not a member of this room.');

    const conflict = db.roomMembers.some(
      (m) =>
        m.roomId === roomId &&
        m.userId !== userId &&
        m.membershipStatus !== 'LEFT' &&
        m.displayName.toLowerCase() === trimmed.toLowerCase()
    );
    if (conflict) throw new Error('Another player in this room already uses that name.');

    member.displayName = trimmed;
    const user = db.users[userId];
    if (user) {
      user.displayName = trimmed;
      user.updatedAt = new Date().toISOString();
    }
    if (room.activeMatchId && db.matches[room.activeMatchId]) {
      const mp = db.matches[room.activeMatchId].players.find((p) => p.userId === userId);
      if (mp) mp.displayName = trimmed;
    }
    room.updatedAt = new Date().toISOString();
    persistDbNow();
    this.broadcastRoomUpdate(roomId);
    if (room.activeMatchId) {
      this.broadcastGameState(room.activeMatchId);
    }
    return this.buildPublicRoomState(room, userId);
  }

  transferHost(actorUserId: string, roomId: string, targetUserId: string): PublicRoomState {
    const db = getDb();
    const room = db.rooms[roomId];
    if (!room) throw new Error('Room not found.');
    if (room.hostUserId !== actorUserId) {
      throw new Error('Only the current host can transfer host privileges.');
    }
    if (targetUserId === actorUserId) {
      throw new Error('You are already the host.');
    }
    const target = db.roomMembers.find(
      (m) => m.roomId === roomId && m.userId === targetUserId && m.membershipStatus !== 'LEFT'
    );
    if (!target) throw new Error('Selected player is not active in this room.');

    room.hostUserId = targetUserId;
    room.updatedAt = new Date().toISOString();
    persistDbNow();

    this.io?.to(roomId).emit('room:host-changed', {
      roomId,
      hostUserId: targetUserId,
      hostName: target.displayName,
      reason: 'manual',
    });
    this.broadcastRoomUpdate(roomId);
    if (room.activeMatchId) this.broadcastGameState(room.activeMatchId);
    return this.buildPublicRoomState(room, actorUserId);
  }

  cancelRoom(actorUserId: string, roomId: string): void {
    const db = getDb();
    const room = db.rooms[roomId];
    if (!room) throw new Error('Room not found.');
    if (room.hostUserId !== actorUserId) {
      throw new Error('Only the host can cancel this room.');
    }
    if (room.roomStatus === 'IN_PROGRESS') {
      throw new Error('Cannot cancel a room while a match is actively in progress.');
    }
    room.roomStatus = 'CANCELLED';
    room.updatedAt = new Date().toISOString();
    persistDbNow();
    this.broadcastRoomUpdate(roomId);
  }

  /**
   * Intentional departure initiated ONLY by explicit Leave Game confirmation.
   * Preserves historical scores and completed round records.
   */
  leaveRoomExplicitly(userId: string, roomId: string): void {
    const db = getDb();
    const room = db.rooms[roomId];
    if (!room) return;
    const member = db.roomMembers.find(
      (m) => m.roomId === roomId && m.userId === userId && m.membershipStatus !== 'LEFT'
    );
    if (!member) return;

    member.membershipStatus = 'LEFT';
    member.connected = false;
    member.isReady = false;
    member.leftAt = new Date().toISOString();
    room.updatedAt = new Date().toISOString();

    if (room.hostUserId === userId) {
      this.autoTransferHost(room, 'left');
    }

    persistDbNow();
    this.broadcastRoomUpdate(roomId);
    if (room.activeMatchId) {
      this.broadcastGameState(room.activeMatchId);
    }
  }

  /**
   * Temporary disconnect (tab close, minimize, network drop).
   * NEVER removes the player from the room or match!
   * Automatically transfers host if the host disconnects (and does not reclaim on reconnect).
   */
  handleUserDisconnected(userId: string) {
    const db = getDb();
    const touchedRooms: string[] = [];

    for (const member of db.roomMembers) {
      if (member.userId === userId && member.membershipStatus !== 'LEFT') {
        member.connected = false;
        member.membershipStatus = 'DISCONNECTED';
        touchedRooms.push(member.roomId);

        const room = db.rooms[member.roomId];
        if (room && room.hostUserId === userId) {
          this.autoTransferHost(room, 'disconnected');
        }
      }
    }

    if (touchedRooms.length > 0) {
      persistDbNow();
      for (const roomId of new Set(touchedRooms)) {
        this.io?.to(roomId).emit('room:player-disconnected', { roomId, userId });
        this.broadcastRoomUpdate(roomId);
        const room = db.rooms[roomId];
        if (room?.activeMatchId) {
          this.broadcastGameState(room.activeMatchId);
        }
      }
    }
  }

  handleUserReconnected(userId: string) {
    const db = getDb();
    const touchedRooms: string[] = [];

    for (const member of db.roomMembers) {
      if (member.userId === userId && member.membershipStatus !== 'LEFT') {
        member.connected = true;
        member.membershipStatus = 'ACTIVE';
        touchedRooms.push(member.roomId);
      }
    }

    if (touchedRooms.length > 0) {
      persistDbNow();
      for (const roomId of new Set(touchedRooms)) {
        this.broadcastRoomUpdate(roomId);
        const room = db.rooms[roomId];
        if (room?.activeMatchId) {
          this.broadcastGameState(room.activeMatchId);
        }
      }
    }
  }

  private autoTransferHost(room: StoredRoom, reason: 'disconnected' | 'left') {
    const db = getDb();
    const candidates = db.roomMembers
      .filter(
        (m) =>
          m.roomId === room.id &&
          m.userId !== room.hostUserId &&
          m.membershipStatus !== 'LEFT' &&
          m.connected
      )
      .sort((a, b) => new Date(a.joinedAt).getTime() - new Date(b.joinedAt).getTime());

    if (candidates.length > 0) {
      const nextHost = candidates[0];
      room.hostUserId = nextHost.userId;
      room.updatedAt = new Date().toISOString();
      this.io?.to(room.id).emit('room:host-changed', {
        roomId: room.id,
        hostUserId: nextHost.userId,
        hostName: nextHost.displayName,
        reason,
      });
    }
  }

  // ---------- MATCH START & ROUND ENGINE ----------

  startMatch(actorUserId: string, roomId: string): PublicGameState {
    const db = getDb();
    const room = db.rooms[roomId];
    if (!room) throw new Error('Room not found.');
    if (room.hostUserId !== actorUserId) {
      throw new Error('Only the room host can start the game.');
    }
    if (room.roomStatus === 'IN_PROGRESS') {
      throw new Error('A match is already in progress in this room.');
    }
    if (room.roomStatus === 'CANCELLED') {
      throw new Error('This room has been cancelled.');
    }

    const activeMembers = db.roomMembers.filter(
      (m) => m.roomId === roomId && m.membershipStatus !== 'LEFT'
    );
    if (activeMembers.length < MIN_PLAYERS) {
      throw new Error(`At least ${MIN_PLAYERS} players are required to start.`);
    }
    if (activeMembers.length !== room.maxPlayers) {
      throw new Error(
        `Waiting for all players (${activeMembers.length}/${room.maxPlayers} joined).`
      );
    }
    const allReady = activeMembers.every((m) => m.isReady);
    if (!allReady) {
      throw new Error('All players must mark themselves Ready before starting.');
    }
    const allConnected = activeMembers.every((m) => m.connected || this.isUserConnected(m.userId));
    if (!allConnected) {
      throw new Error('All players must be connected before starting the match.');
    }

    const matchId = generateId('match');
    const now = new Date().toISOString();

    const match: StoredMatch = {
      id: matchId,
      roomId: room.id,
      roomCode: room.roomCode,
      status: 'IN_PROGRESS',
      currentRound: 0,
      totalRounds: room.totalRounds,
      players: activeMembers.map((m) => ({
        id: generateId('mp'),
        matchId,
        userId: m.userId,
        displayName: m.displayName,
        avatarUrl: m.avatarUrl || '',
        totalScore: 0,
        finalRank: null,
      })),
      rounds: [],
      playAgainVotes: [],
      startedAt: now,
      completedAt: null,
    };

    room.roomStatus = 'IN_PROGRESS';
    room.activeMatchId = matchId;
    room.updatedAt = now;
    db.matches[matchId] = match;

    addGameEvent(matchId, null, 'MATCH_STARTED', {
      roomCode: room.roomCode,
      playerCount: match.players.length,
      totalRounds: match.totalRounds,
    });

    this.startNextRoundInternal(match);
    persistDbNow();

    this.broadcastRoomUpdate(roomId);
    this.io?.to(roomId).emit('game:started', { matchId, roomId });
    this.broadcastGameState(matchId);

    const state = this.buildClientGameState(match, actorUserId);
    return state;
  }

  private getCurrentRound(match: StoredMatch): StoredGameRound | null {
    if (!match.rounds.length) return null;
    return match.rounds.find((r) => r.roundNumber === match.currentRound) || null;
  }

  private startNextRoundInternal(match: StoredMatch) {
    const nextRoundNumber = match.currentRound + 1;
    // Prevent duplicate round creation
    if (match.rounds.some((r) => r.roundNumber === nextRoundNumber)) {
      return;
    }

    const roles = getRolesForPlayerCount(match.players.length);
    const shuffledRoles = shuffleArray(roles, (max) => crypto.randomInt(max));

    const cardSlots: StoredCardSlot[] = shuffledRoles.map((role, idx) => ({
      slotIndex: idx,
      role,
      claimedByUserId: null,
      autoAssigned: false,
    }));

    const deadline = Date.now() + SELECTION_DURATION_MS;
    const round: StoredGameRound = {
      id: generateId('rnd'),
      matchId: match.id,
      roundNumber: nextRoundNumber,
      gamePhase: 'CARD_SELECTION',
      selectionDeadline: deadline,
      phaseDeadline: deadline,
      cardSlots,
      roles: [],
      rajaUserId: null,
      policeUserId: null,
      selectedUserId: null,
      actualChorUserId: null,
      guessCorrect: null,
      scoredAt: null,
      completedAt: null,
    };

    match.currentRound = nextRoundNumber;
    match.rounds.push(round);

    addGameEvent(match.id, round.id, 'ROUND_STARTED', {
      roundNumber: nextRoundNumber,
      selectionDeadline: deadline,
    });

    this.scheduleTimer(match.id, SELECTION_DURATION_MS, () => {
      this.handleSelectionTimeout(match.id, nextRoundNumber);
    });

    this.io?.to(match.roomId).emit('game:round-started', {
      matchId: match.id,
      roundNumber: nextRoundNumber,
      totalRounds: match.totalRounds,
      deadlineAt: deadline,
    });
  }

  selectCard(userId: string, matchId: string, slotIndex: number): { slotIndex: number; myRole: RoleKey; autoAssigned: boolean } {
    const db = getDb();
    const match = db.matches[matchId];
    if (!match || match.status !== 'IN_PROGRESS') {
      throw new Error('Match is not active.');
    }
    const round = this.getCurrentRound(match);
    if (!round || round.gamePhase !== 'CARD_SELECTION') {
      throw new Error('Card selection phase has ended.');
    }
    const isPlayer = match.players.some((p) => p.userId === userId);
    if (!isPlayer) {
      throw new Error('You are not a participant in this match.');
    }

    // Prevent changing already selected card
    const alreadyPicked = round.cardSlots.find((s) => s.claimedByUserId === userId);
    if (alreadyPicked) {
      throw new Error('You have already selected your card for this round.');
    }

    const slot = round.cardSlots.find((s) => s.slotIndex === slotIndex);
    if (!slot) {
      throw new Error('Invalid card selection.');
    }
    if (slot.claimedByUserId !== null) {
      throw new Error('That card has already been taken by another player.');
    }

    // Atomic reservation (single-threaded Node event loop)
    slot.claimedByUserId = userId;
    slot.autoAssigned = false;

    round.roles.push({
      userId,
      role: slot.role,
      pointsAwarded: 0,
    });

    if (slot.role === 'RAJA') round.rajaUserId = userId;
    if (slot.role === 'POLICE') round.policeUserId = userId;
    if (slot.role === 'CHOR') round.actualChorUserId = userId;

    persistDbNow();

    // Notify room ONLY that this slot was taken (never reveal role!)
    this.io?.to(match.roomId).emit('game:card-selected', {
      matchId,
      roundNumber: round.roundNumber,
      slotIndex,
      claimedByUserId: userId,
    });

    // Send private role ONLY to the player who picked it
    this.emitPrivateRole(userId, matchId, round.roundNumber, slot.role, slotIndex, false);

    // If everyone has picked, immediately advance to RAJA_REVEAL
    if (round.cardSlots.every((s) => s.claimedByUserId !== null)) {
      this.enterRajaRevealPhase(match, round);
    } else {
      this.broadcastGameState(matchId);
    }

    return { slotIndex, myRole: slot.role, autoAssigned: false };
  }

  private handleSelectionTimeout(matchId: string, roundNumber: number) {
    const db = getDb();
    const match = db.matches[matchId];
    if (!match || match.status !== 'IN_PROGRESS') return;
    const round = match.rounds.find((r) => r.roundNumber === roundNumber);
    if (!round || round.gamePhase !== 'CARD_SELECTION') return;

    const assignedUsers = new Set(
      round.cardSlots.filter((s) => s.claimedByUserId !== null).map((s) => s.claimedByUserId!)
    );
    const missingPlayers = match.players.filter((p) => !assignedUsers.has(p.userId));
    const availableSlots = shuffleArray(
      round.cardSlots.filter((s) => s.claimedByUserId === null),
      (max) => crypto.randomInt(max)
    );

    missingPlayers.forEach((player, idx) => {
      const slot = availableSlots[idx];
      if (!slot) return;
      slot.claimedByUserId = player.userId;
      slot.autoAssigned = true;
      round.roles.push({
        userId: player.userId,
        role: slot.role,
        pointsAwarded: 0,
      });
      if (slot.role === 'RAJA') round.rajaUserId = player.userId;
      if (slot.role === 'POLICE') round.policeUserId = player.userId;
      if (slot.role === 'CHOR') round.actualChorUserId = player.userId;

      this.emitPrivateRole(
        player.userId,
        match.id,
        round.roundNumber,
        slot.role,
        slot.slotIndex,
        true
      );
    });

    this.enterRajaRevealPhase(match, round);
  }

  private enterRajaRevealPhase(match: StoredMatch, round: StoredGameRound) {
    if (round.gamePhase !== 'CARD_SELECTION') return;
    this.clearTimer(match.id);
    round.gamePhase = 'RAJA_REVEAL';
    round.selectionDeadline = null;
    round.phaseDeadline = Date.now() + RAJA_AUTO_CONTINUE_MS;

    const rajaPlayer = match.players.find((p) => p.userId === round.rajaUserId);
    addGameEvent(match.id, round.id, 'RAJA_REVEALED', {
      rajaUserId: round.rajaUserId,
      rajaName: rajaPlayer?.displayName || '',
    });

    persistDbNow();

    this.io?.to(match.roomId).emit('game:cards-assigned', {
      matchId: match.id,
      roundNumber: round.roundNumber,
    });
    this.io?.to(match.roomId).emit('game:raja-revealed', {
      matchId: match.id,
      roundNumber: round.roundNumber,
      rajaUserId: round.rajaUserId,
      rajaName: rajaPlayer?.displayName || '',
    });

    this.broadcastGameState(match.id);

    // Gentle safety fallback so disconnected Raja never blocks the match forever
    this.scheduleTimer(match.id, RAJA_AUTO_CONTINUE_MS, () => {
      this.advanceRajaToPolice(match.id, round.roundNumber, null);
    });
  }

  continueRajaPhase(userId: string, matchId: string): void {
    const db = getDb();
    const match = db.matches[matchId];
    if (!match || match.status !== 'IN_PROGRESS') {
      throw new Error('Match is not active.');
    }
    const round = this.getCurrentRound(match);
    if (!round || round.gamePhase !== 'RAJA_REVEAL') {
      throw new Error('Not currently in Raja reveal phase.');
    }
    if (round.rajaUserId !== userId) {
      throw new Error('Only the revealed Raja can continue to the Police phase.');
    }
    this.advanceRajaToPolice(matchId, round.roundNumber, userId);
  }

  private advanceRajaToPolice(matchId: string, roundNumber: number, _actorUserId: string | null) {
    const db = getDb();
    const match = db.matches[matchId];
    if (!match || match.status !== 'IN_PROGRESS') return;
    const round = match.rounds.find((r) => r.roundNumber === roundNumber);
    if (!round || round.gamePhase !== 'RAJA_REVEAL') return;

    this.clearTimer(matchId);
    round.gamePhase = 'POLICE_REVEAL';
    round.phaseDeadline = Date.now() + POLICE_REVEAL_DURATION_MS;

    const policePlayer = match.players.find((p) => p.userId === round.policeUserId);
    addGameEvent(match.id, round.id, 'POLICE_REVEALED', {
      policeUserId: round.policeUserId,
      policeName: policePlayer?.displayName || '',
    });

    persistDbNow();

    this.io?.to(match.roomId).emit('game:police-revealed', {
      matchId: match.id,
      roundNumber: round.roundNumber,
      policeUserId: round.policeUserId,
      policeName: policePlayer?.displayName || '',
    });

    this.broadcastGameState(matchId);

    this.scheduleTimer(matchId, POLICE_REVEAL_DURATION_MS, () => {
      this.advancePoliceRevealToGuess(matchId, roundNumber);
    });
  }

  private advancePoliceRevealToGuess(matchId: string, roundNumber: number) {
    const db = getDb();
    const match = db.matches[matchId];
    if (!match || match.status !== 'IN_PROGRESS') return;
    const round = match.rounds.find((r) => r.roundNumber === roundNumber);
    if (!round || round.gamePhase !== 'POLICE_REVEAL') return;

    round.gamePhase = 'POLICE_GUESS';
    round.phaseDeadline = null;
    persistDbNow();
    this.broadcastGameState(matchId);
  }

  submitPoliceGuess(userId: string, matchId: string, targetUserId: string): PublicRoundResult {
    const db = getDb();
    const match = db.matches[matchId];
    if (!match || match.status !== 'IN_PROGRESS') {
      throw new Error('Match is not active.');
    }
    const round = this.getCurrentRound(match);
    if (!round || round.gamePhase !== 'POLICE_GUESS') {
      throw new Error('Guessing is not allowed in the current phase.');
    }
    // Idempotency / duplicate-guess protection
    if (round.scoredAt !== null || round.selectedUserId !== null) {
      throw new Error('Guess has already been submitted for this round.');
    }
    if (round.policeUserId !== userId) {
      throw new Error('Only the Police player can submit the guess.');
    }
    if (targetUserId === userId) {
      throw new Error('Police cannot select themselves.');
    }
    if (targetUserId === round.rajaUserId) {
      throw new Error('Police cannot select the revealed Raja.');
    }
    const targetPlayer = match.players.find((p) => p.userId === targetUserId);
    if (!targetPlayer) {
      throw new Error('Selected player is not in this match.');
    }

    const roleByUserId: Record<string, RoleKey> = {};
    for (const r of round.roles) {
      roleByUserId[r.userId] = r.role;
    }

    const scoreOutcome = calculateRoundScores(
      roleByUserId,
      round.policeUserId!,
      targetUserId,
      round.actualChorUserId!
    );

    const nowIso = new Date().toISOString();
    round.selectedUserId = targetUserId;
    round.guessCorrect = scoreOutcome.guessCorrect;
    round.scoredAt = nowIso;
    round.gamePhase = 'RESULT_REVEAL';
    round.phaseDeadline = Date.now() + RESULT_REVEAL_DURATION_MS;

    // Update each player's round points & cumulative total atomically (exactly once)
    for (const r of round.roles) {
      const awarded = scoreOutcome.pointsByUserId[r.userId] ?? 0;
      r.pointsAwarded = awarded;
      const mp = match.players.find((p) => p.userId === r.userId);
      if (mp) {
        mp.totalScore += awarded;
      }
    }

    addGameEvent(match.id, round.id, 'GUESS_SUBMITTED', {
      policeUserId: userId,
      selectedUserId: targetUserId,
      actualChorUserId: round.actualChorUserId,
      guessCorrect: scoreOutcome.guessCorrect,
      pointsByUserId: scoreOutcome.pointsByUserId,
    });

    persistDbNow();

    const roundResult = this.buildRoundResult(match, round);

    this.io?.to(match.roomId).emit('game:guess-result', {
      matchId: match.id,
      roundNumber: round.roundNumber,
      result: roundResult,
    });
    this.io?.to(match.roomId).emit('game:score-updated', {
      matchId: match.id,
      roundNumber: round.roundNumber,
      scores: match.players.map((p) => ({
        userId: p.userId,
        totalScore: p.totalScore,
      })),
    });

    this.broadcastGameState(match.id);

    this.scheduleTimer(match.id, RESULT_REVEAL_DURATION_MS, () => {
      this.advanceResultToScoreboard(match.id, round.roundNumber);
    });

    return roundResult;
  }

  private advanceResultToScoreboard(matchId: string, roundNumber: number) {
    const db = getDb();
    const match = db.matches[matchId];
    if (!match || match.status !== 'IN_PROGRESS') return;
    const round = match.rounds.find((r) => r.roundNumber === roundNumber);
    if (!round || round.gamePhase !== 'RESULT_REVEAL') return;

    round.gamePhase = 'SCOREBOARD';
    round.phaseDeadline = Date.now() + SCOREBOARD_DURATION_MS;
    round.completedAt = new Date().toISOString();
    persistDbNow();

    this.io?.to(match.roomId).emit('game:round-completed', {
      matchId: match.id,
      roundNumber: round.roundNumber,
      nextActionAt: round.phaseDeadline,
    });

    this.broadcastGameState(matchId);

    this.scheduleTimer(matchId, SCOREBOARD_DURATION_MS, () => {
      this.advanceAfterScoreboard(matchId, roundNumber);
    });
  }

  private advanceAfterScoreboard(matchId: string, roundNumber: number) {
    const db = getDb();
    const match = db.matches[matchId];
    if (!match || match.status !== 'IN_PROGRESS') return;
    const round = match.rounds.find((r) => r.roundNumber === roundNumber);
    if (!round || round.gamePhase !== 'SCOREBOARD') return;

    if (match.currentRound >= match.totalRounds) {
      this.completeMatch(match);
    } else {
      this.startNextRoundInternal(match);
      persistDbNow();
      this.broadcastGameState(matchId);
    }
  }

  private completeMatch(match: StoredMatch) {
    this.clearTimer(match.id);
    const db = getDb();
    const ranked = computeFinalRankings(match.players);
    for (const r of ranked) {
      const mp = match.players.find((p) => p.userId === r.userId);
      if (mp) {
        mp.finalRank = r.finalRank;
      }
    }

    const now = new Date().toISOString();
    match.status = 'COMPLETED';
    match.completedAt = now;
    match.playAgainVotes = [];

    const room = db.rooms[match.roomId];
    if (room) {
      room.roomStatus = 'COMPLETED';
      room.updatedAt = now;
    }

    addGameEvent(match.id, null, 'MATCH_COMPLETED', {
      rankings: ranked.map((r) => ({
        userId: r.userId,
        displayName: r.displayName,
        totalScore: r.totalScore,
        finalRank: r.finalRank,
      })),
    });

    persistDbNow();

    this.io?.to(match.roomId).emit('game:match-completed', {
      matchId: match.id,
      rankings: ranked.map((r) => ({
        userId: r.userId,
        displayName: r.displayName,
        totalScore: r.totalScore,
        finalRank: r.finalRank,
      })),
    });

    this.broadcastRoomUpdate(match.roomId);
    this.broadcastGameState(match.id);
  }

  /**
   * Play Again consent flow: creates a NEW match inside the same room without overwriting previous results.
   */
  votePlayAgain(userId: string, matchId: string): { started: boolean; newMatchId?: string; votes: string[] } {
    const db = getDb();
    const match = db.matches[matchId];
    if (!match || match.status !== 'COMPLETED') {
      throw new Error('Play Again is only available after a match finishes.');
    }
    const isPlayer = match.players.some((p) => p.userId === userId);
    if (!isPlayer) {
      throw new Error('Only match participants can vote to play again.');
    }

    if (!match.playAgainVotes.includes(userId)) {
      match.playAgainVotes.push(userId);
    }

    const room = db.rooms[match.roomId];
    const activeMembers = db.roomMembers.filter(
      (m) => m.roomId === match.roomId && m.membershipStatus !== 'LEFT'
    );

    const eligibleIds = activeMembers.map((m) => m.userId);
    const allConsented =
      eligibleIds.length >= MIN_PLAYERS &&
      eligibleIds.length === room?.maxPlayers &&
      eligibleIds.every((id) => match.playAgainVotes.includes(id));

    if (allConsented && room) {
      room.roomStatus = 'WAITING';
      room.activeMatchId = null;
      for (const m of activeMembers) {
        m.isReady = true;
      }
      persistDbNow();
      const newState = this.startMatch(room.hostUserId, room.id);
      return { started: true, newMatchId: newState.matchId, votes: match.playAgainVotes };
    }

    persistDbNow();
    this.broadcastGameState(matchId);
    return { started: false, votes: match.playAgainVotes };
  }

  // ---------- STATE SERIALIZATION (STRICT ROLE PRIVACY) ----------

  buildPublicRoomState(room: StoredRoom, viewerUserId?: string): PublicRoomState {
    const db = getDb();
    const members: PublicRoomMember[] = db.roomMembers
      .filter((m) => m.roomId === room.id && m.membershipStatus !== 'LEFT')
      .sort((a, b) => new Date(a.joinedAt).getTime() - new Date(b.joinedAt).getTime())
      .map((m) => ({
        userId: m.userId,
        displayName: m.displayName,
        avatarUrl: m.avatarUrl || undefined,
        isReady: m.isReady,
        connected: m.connected || this.isUserConnected(m.userId),
        membershipStatus: m.connected || this.isUserConnected(m.userId) ? 'ACTIVE' : m.membershipStatus,
        joinedAt: m.joinedAt,
        isHost: m.userId === room.hostUserId,
      }));

    const isMember =
      viewerUserId && members.some((m) => m.userId === viewerUserId);
    let invitePath: string | undefined;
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
      createdAt: room.createdAt,
      updatedAt: room.updatedAt,
    };
  }

  private buildRoundResult(match: StoredMatch, round: StoredGameRound): PublicRoundResult {
    const policePlayer = match.players.find((p) => p.userId === round.policeUserId);
    const selectedPlayer = match.players.find((p) => p.userId === round.selectedUserId);
    const chorPlayer = match.players.find((p) => p.userId === round.actualChorUserId);

    const maxPoints = Math.max(...round.roles.map((r) => r.pointsAwarded), 0);

    const entries = match.players
      .map((p) => {
        const rr = round.roles.find((r) => r.userId === p.userId);
        return {
          userId: p.userId,
          displayName: p.displayName,
          role: rr?.role || 'CHOR',
          roundPoints: rr?.pointsAwarded ?? 0,
          totalScore: p.totalScore,
          isHighestScorer: (rr?.pointsAwarded ?? 0) === maxPoints && maxPoints > 0,
        };
      })
      .sort((a, b) => b.totalScore - a.totalScore);

    return {
      roundNumber: round.roundNumber,
      policeUserId: round.policeUserId || '',
      policeName: policePlayer?.displayName || 'Police',
      selectedUserId: round.selectedUserId || '',
      selectedName: selectedPlayer?.displayName || 'Unknown',
      actualChorUserId: round.actualChorUserId || '',
      actualChorName: chorPlayer?.displayName || 'Chor',
      guessCorrect: Boolean(round.guessCorrect),
      entries,
    };
  }

  buildClientGameState(match: StoredMatch, viewerUserId: string): PublicGameState {
    const db = getDb();
    const room = db.rooms[match.roomId];
    const round = this.getCurrentRound(match);
    const now = Date.now();

    const phase: GamePhase =
      match.status === 'COMPLETED'
        ? 'COMPLETED'
        : round?.gamePhase || 'CARD_SELECTION';

    const revealAllRoles =
      phase === 'RESULT_REVEAL' ||
      phase === 'SCOREBOARD' ||
      phase === 'COMPLETED';
    const revealRaja =
      revealAllRoles ||
      phase === 'RAJA_REVEAL' ||
      phase === 'POLICE_REVEAL' ||
      phase === 'POLICE_GUESS';
    const revealPolice =
      revealAllRoles ||
      phase === 'POLICE_REVEAL' ||
      phase === 'POLICE_GUESS';

    const mySlot = round?.cardSlots.find((s) => s.claimedByUserId === viewerUserId) || null;

    const cardSlots: PublicCardSlot[] = (round?.cardSlots || []).map((slot) => {
      let revealedRole: RoleKey | null = null;
      if (revealAllRoles) {
        revealedRole = slot.role;
      } else if (revealRaja && slot.role === 'RAJA') {
        revealedRole = 'RAJA';
      } else if (revealPolice && slot.role === 'POLICE') {
        revealedRole = 'POLICE';
      } else if (slot.claimedByUserId === viewerUserId) {
        // Player can see ONLY their own role privately
        revealedRole = slot.role;
      }

      const claimant = slot.claimedByUserId
        ? match.players.find((p) => p.userId === slot.claimedByUserId)
        : null;

      return {
        slotIndex: slot.slotIndex,
        claimedByUserId: slot.claimedByUserId,
        claimedByName: claimant?.displayName || null,
        autoAssigned: slot.claimedByUserId === viewerUserId ? slot.autoAssigned : false,
        revealedRole,
      };
    });

    const players: PublicMatchPlayer[] = match.players.map((mp) => {
      const member = db.roomMembers.find(
        (m) => m.roomId === match.roomId && m.userId === mp.userId
      );
      const slot = round?.cardSlots.find((s) => s.claimedByUserId === mp.userId) || null;
      const rr = round?.roles.find((r) => r.userId === mp.userId) || null;

      let publicRole: RoleKey | null = null;
      if (slot) {
        if (revealAllRoles) publicRole = slot.role;
        else if (revealRaja && slot.role === 'RAJA') publicRole = 'RAJA';
        else if (revealPolice && slot.role === 'POLICE') publicRole = 'POLICE';
      }

      const connected =
        (member?.membershipStatus !== 'LEFT' && (member?.connected || this.isUserConnected(mp.userId))) ||
        false;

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

    const deadlineAt =
      phase === 'CARD_SELECTION'
        ? round?.selectionDeadline ?? null
        : round?.phaseDeadline ?? null;
    const remainingMs = deadlineAt ? Math.max(0, deadlineAt - now) : 0;

    const endMs = match.completedAt ? new Date(match.completedAt).getTime() : now;
    const startMs = new Date(match.startedAt).getTime();
    const durationSec = Math.max(0, Math.round((endMs - startMs) / 1000));

    return {
      matchId: match.id,
      roomId: match.roomId,
      roomCode: match.roomCode,
      hostUserId: room?.hostUserId || '',
      status: match.status,
      phase,
      currentRound: match.currentRound,
      totalRounds: match.totalRounds,
      maxPlayers: match.players.length,
      remainingMs,
      deadlineAt,
      serverTime: now,
      myRole: mySlot?.role || null,
      myAutoAssigned: mySlot?.autoAssigned || false,
      myCardSlot: mySlot?.slotIndex ?? null,
      rajaUserId: revealRaja ? round?.rajaUserId ?? null : null,
      policeUserId: revealPolice ? round?.policeUserId ?? null : null,
      cardSlots,
      players,
      roundResult:
        revealAllRoles && round && round.scoredAt
          ? this.buildRoundResult(match, round)
          : null,
      startedAt: match.startedAt,
      completedAt: match.completedAt,
      durationSec,
      playAgainVotes: match.playAgainVotes,
    };
  }

  getActiveMatchForRoom(roomId: string): StoredMatch | null {
    const db = getDb();
    const room = db.rooms[roomId];
    if (!room || !room.activeMatchId) return null;
    return db.matches[room.activeMatchId] || null;
  }

  // ---------- BROADCAST HELPERS ----------

  private emitPrivateRole(
    userId: string,
    matchId: string,
    roundNumber: number,
    role: RoleKey,
    slotIndex: number,
    autoAssigned: boolean
  ) {
    if (!this.io) return;
    const socketIds = this.userSockets.get(userId);
    if (!socketIds) return;
    for (const sid of socketIds) {
      this.io.to(sid).emit('game:private-role', {
        matchId,
        roundNumber,
        role,
        slotIndex,
        autoAssigned,
      });
    }
  }

  broadcastRoomUpdate(roomId: string) {
    if (!this.io) return;
    const db = getDb();
    const room = db.rooms[roomId];
    if (!room) return;
    const members = db.roomMembers.filter(
      (m) => m.roomId === roomId && m.membershipStatus !== 'LEFT'
    );
    for (const m of members) {
      const socketIds = this.userSockets.get(m.userId);
      if (!socketIds) continue;
      const payload = this.buildPublicRoomState(room, m.userId);
      for (const sid of socketIds) {
        this.io.to(sid).emit('room:updated', payload);
      }
    }
  }

  broadcastGameState(matchId: string) {
    if (!this.io) return;
    const db = getDb();
    const match = db.matches[matchId];
    if (!match) return;
    for (const mp of match.players) {
      const socketIds = this.userSockets.get(mp.userId);
      if (!socketIds) continue;
      const personalized = this.buildClientGameState(match, mp.userId);
      for (const sid of socketIds) {
        this.io.to(sid).emit('game:state-restored', personalized);
      }
    }
  }

  sendStateToUser(userId: string, matchId: string) {
    if (!this.io) return;
    const db = getDb();
    const match = db.matches[matchId];
    if (!match) return;
    if (!match.players.some((p) => p.userId === userId)) return;
    const socketIds = this.userSockets.get(userId);
    if (!socketIds) return;
    const personalized = this.buildClientGameState(match, userId);
    for (const sid of socketIds) {
      this.io.to(sid).emit('game:state-restored', personalized);
    }
  }
}

export const gameEngine = new RoyalGameEngine();
