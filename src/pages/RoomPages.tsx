import React, { useEffect, useState } from 'react';
import {
  ArrowLeft,
  Check,
  Copy,
  Crown,
  Link2,
  Share2,
  Trash2,
  UserCheck,
  Wifi,
  WifiOff,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useSocket } from '../context/SocketContext';
import { apiRequest } from '../lib/api';
import {
  DEFAULT_ROUNDS,
  MAX_ROUNDS,
  MIN_ROUNDS,
  type PublicGameState,
  type PublicRoomState,
} from '../../shared/gameTypes';
import { LeaveGameDialog, RoyalButton } from '../components/RoyalPrimitives';

export function CreateRoomPage({
  onBack,
  onCreated,
}: {
  onBack: () => void;
  onCreated: (room: PublicRoomState) => void;
}) {
  const { emitAck } = useSocket();
  const [maxPlayers, setMaxPlayers] = useState<4 | 5 | 6>(4);
  const [totalRounds, setTotalRounds] = useState(String(DEFAULT_ROUNDS));
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    const roundsNum = Number(totalRounds);
    if (!Number.isInteger(roundsNum) || roundsNum < MIN_ROUNDS || roundsNum > MAX_ROUNDS) {
      setError(`Rounds must be a whole number between ${MIN_ROUNDS} and ${MAX_ROUNDS}.`);
      return;
    }

    setLoading(true);
    try {
      const res = await emitAck<{ ok: boolean; room: PublicRoomState }>('room:create', {
        maxPlayers,
        totalRounds: roundsNum,
      });
      onCreated(res.room);
    } catch {
      // Fallback to REST if socket is still connecting
      try {
        const res = await apiRequest<{ room: PublicRoomState }>('/api/rooms', {
          method: 'POST',
          body: JSON.stringify({ maxPlayers, totalRounds: roundsNum }),
        });
        onCreated(res.room);
      } catch (err) {
        setError((err as Error).message);
      }
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="mx-auto max-w-xl px-4 py-10 sm:px-6">
      <button
        type="button"
        onClick={onBack}
        className="mb-4 inline-flex items-center gap-1.5 text-xs font-medium text-[#cbb98a] hover:text-[#f5c84c] cursor-pointer"
      >
        <ArrowLeft className="h-3.5 w-3.5" />
        Back to Dashboard
      </button>

      <div className="rounded-2xl border border-[#d4af37]/30 bg-[#0c1425] p-5 sm:p-8">
        <h1 className="font-royal text-2xl font-bold text-[#f5c84c]">Create Private Room</h1>
        <p className="mt-1.5 text-sm text-[#cbb98a]">
          Only invited friends with your shareable link or Room ID can join.
        </p>

        {error && (
          <div className="mt-5 rounded-lg border border-[#ef4444]/40 bg-[#3a0d12]/70 px-3.5 py-2.5 text-xs text-[#fecaca]">
            {error}
          </div>
        )}

        <form onSubmit={handleCreate} className="mt-6 space-y-6">
          <div>
            <label className="mb-2.5 block text-xs font-semibold text-[#e8d9b5]">Player Count</label>
            <div className="grid grid-cols-3 gap-3">
              {([4, 5, 6] as const).map((count) => {
                const active = maxPlayers === count;
                return (
                  <button
                    key={count}
                    type="button"
                    onClick={() => setMaxPlayers(count)}
                    className={`rounded-xl border p-4 text-center transition-colors cursor-pointer ${
                      active
                        ? 'border-[#f5c84c] bg-[#f5c84c]/15 text-[#fff6dc]'
                        : 'border-[#d4af37]/20 bg-[#060b16] text-[#cbb98a] hover:border-[#d4af37]/50'
                    }`}
                  >
                    <div className="font-mono text-2xl font-bold tabular-nums">{count}</div>
                    <div className="mt-1 text-[11px] text-[#a8966b]">
                      {count === 4 ? 'Core 4 Roles' : count === 5 ? '+ Mantri' : '+ Mantri & Shipayi'}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          <div>
            <label className="mb-2 block text-xs font-semibold text-[#e8d9b5]">
              Number of Rounds ({MIN_ROUNDS}–{MAX_ROUNDS})
            </label>
            <input
              type="number"
              min={MIN_ROUNDS}
              max={MAX_ROUNDS}
              required
              value={totalRounds}
              onChange={(e) => setTotalRounds(e.target.value)}
              className="w-full rounded-lg border border-[#d4af37]/25 bg-[#060b16] px-4 py-2.5 font-mono text-base text-[#fff6dc] tabular-nums focus:border-[#f5c84c] focus:outline-none"
            />
            <div className="mt-2.5 flex flex-wrap gap-2">
              {[5, 10, 25, 50, 100].map((preset) => (
                <button
                  key={preset}
                  type="button"
                  onClick={() => setTotalRounds(String(preset))}
                  className={`rounded-md border px-3 py-1 text-xs font-mono tabular-nums cursor-pointer ${
                    totalRounds === String(preset)
                      ? 'border-[#f5c84c] bg-[#f5c84c]/15 text-[#f5c84c]'
                      : 'border-[#d4af37]/20 text-[#cbb98a] hover:border-[#d4af37]/50'
                  }`}
                >
                  {preset}
                </button>
              ))}
            </div>
          </div>

          <div className="rounded-lg border border-[#d4af37]/15 bg-[#060b16]/70 px-4 py-3 text-xs text-[#cbb98a]">
            Visibility: <span className="font-semibold text-[#f5c84c]">Private Room Only</span>
          </div>

          <RoyalButton type="submit" size="lg" className="w-full" loading={loading}>
            Create Room & Get Invite Link
          </RoyalButton>
        </form>
      </div>
    </div>
  );
}

export function JoinRoomPage({
  initialToken,
  onBack,
  onJoined,
}: {
  initialToken?: string;
  onBack: () => void;
  onJoined: (room: PublicRoomState, game?: PublicGameState | null) => void;
}) {
  const { emitAck } = useSocket();
  const [input, setInput] = useState(initialToken || '');
  const [preview, setPreview] = useState<{
    roomCode: string;
    hostName: string;
    maxPlayers: number;
    currentPlayers: number;
    totalRounds: number;
    roomStatus: string;
  } | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!initialToken) return;
    apiRequest<typeof preview>(`/api/rooms/invite-info/${encodeURIComponent(initialToken)}`)
      .then((info) => setPreview(info))
      .catch((err) => setError((err as Error).message));
  }, [initialToken]);

  const handleJoin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    const raw = input.trim();
    if (!raw) {
      setError('Enter an invitation link or 6-character Room ID.');
      return;
    }

    // Parse full invite URL or raw token/code
    let inviteToken: string | undefined;
    let roomCode: string | undefined;
    if (raw.includes('/join/')) {
      inviteToken = raw.split('/join/')[1].split(/[?#]/)[0];
    } else if (/^[A-Z0-9]{6}$/i.test(raw)) {
      roomCode = raw.toUpperCase();
    } else {
      inviteToken = raw;
    }

    setLoading(true);
    try {
      const res = await emitAck<{
        ok: boolean;
        room: PublicRoomState;
        game: PublicGameState | null;
      }>('room:join', { inviteToken, roomCode });
      onJoined(res.room, res.game);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="mx-auto max-w-lg px-4 py-10 sm:px-6">
      <button
        type="button"
        onClick={onBack}
        className="mb-4 inline-flex items-center gap-1.5 text-xs font-medium text-[#cbb98a] hover:text-[#f5c84c] cursor-pointer"
      >
        <ArrowLeft className="h-3.5 w-3.5" />
        Back to Dashboard
      </button>

      <div className="rounded-2xl border border-[#d4af37]/30 bg-[#0c1425] p-5 sm:p-8">
        <h1 className="font-royal text-2xl font-bold text-[#f5c84c]">Join Private Room</h1>
        <p className="mt-1.5 text-sm text-[#cbb98a]">
          Paste your invitation link or enter the 6-character Room ID.
        </p>

        {preview && (
          <div className="mt-5 rounded-xl border border-[#f5c84c]/40 bg-[#1a1305]/60 p-4 text-xs text-[#e8d9b5]">
            <div className="font-royal text-sm font-bold text-[#f5c84c]">
              Room {preview.roomCode} · Host: {preview.hostName}
            </div>
            <div className="mt-1 text-[#cbb98a]">
              {preview.currentPlayers}/{preview.maxPlayers} players · {preview.totalRounds} rounds
            </div>
          </div>
        )}

        {error && (
          <div className="mt-5 rounded-lg border border-[#ef4444]/40 bg-[#3a0d12]/70 px-3.5 py-2.5 text-xs text-[#fecaca]">
            {error}
          </div>
        )}

        <form onSubmit={handleJoin} className="mt-6 space-y-5">
          <div>
            <label className="mb-1.5 block text-xs font-medium text-[#e8d9b5]">
              Invitation Link or Room ID
            </label>
            <input
              type="text"
              required
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="e.g. AB12CD or https://.../join/..."
              className="w-full rounded-lg border border-[#d4af37]/25 bg-[#060b16] px-4 py-2.5 font-mono text-sm text-[#fff6dc] placeholder-[#64748b] focus:border-[#f5c84c] focus:outline-none"
            />
          </div>
          <RoyalButton type="submit" size="lg" className="w-full" loading={loading}>
            Enter Lobby
          </RoyalButton>
        </form>
      </div>
    </div>
  );
}

export function WaitingLobbyPage({
  room,
  onRoomChange,
  onGameStarted,
  onExitToDashboard,
}: {
  room: PublicRoomState;
  onRoomChange: (room: PublicRoomState) => void;
  onGameStarted: (game: PublicGameState) => void;
  onExitToDashboard: () => void;
}) {
  const { user } = useAuth();
  const { emitAck } = useSocket();
  const [copied, setCopied] = useState(false);
  const [nameDraft, setNameDraft] = useState(user?.displayName || '');
  const [editingName, setEditingName] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [leaveOpen, setLeaveOpen] = useState(false);

  const me = room.members.find((m) => m.userId === user?.id);
  const isHost = room.hostUserId === user?.id;
  const isFull = room.members.length === room.maxPlayers;
  const allReady = room.members.every((m) => m.isReady);
  const allConnected = room.members.every((m) => m.connected);
  const canStart = isHost && isFull && room.members.length >= 4 && allReady && allConnected;

  const inviteUrl = room.invitePath
    ? `${window.location.origin}${room.invitePath}`
    : `${window.location.origin}/join/${room.roomCode}`;

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(inviteUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setError('Could not copy automatically. Please copy the link manually.');
    }
  };

  const handleShare = async () => {
    if (navigator.share) {
      try {
        await navigator.share({
          title: 'Join Raja Rani Chor Police',
          text: `Join my private royal card room (${room.roomCode})!`,
          url: inviteUrl,
        });
      } catch {
        // User dismissed native share sheet
      }
    } else {
      handleCopy();
    }
  };

  const toggleReady = async () => {
    setError('');
    setBusy(true);
    try {
      const res = await emitAck<{ ok: boolean; room: PublicRoomState }>('room:ready', {
        roomId: room.id,
        isReady: !me?.isReady,
      });
      onRoomChange(res.room);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleStart = async () => {
    setError('');
    setBusy(true);
    try {
      const res = await emitAck<{ ok: boolean; game: PublicGameState }>('room:start', {
        roomId: room.id,
      });
      onGameStarted(res.game);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleNameSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    try {
      const res = await emitAck<{ ok: boolean; room: PublicRoomState }>('room:update-name', {
        roomId: room.id,
        displayName: nameDraft.trim(),
      });
      onRoomChange(res.room);
      setEditingName(false);
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const handleTransferHost = async (targetUserId: string) => {
    setError('');
    try {
      const res = await emitAck<{ ok: boolean; room: PublicRoomState }>('room:transfer-host', {
        roomId: room.id,
        targetUserId,
      });
      onRoomChange(res.room);
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const handleCancelRoom = async () => {
    setError('');
    try {
      await emitAck('room:cancel', { roomId: room.id });
      onExitToDashboard();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const handleConfirmLeave = async () => {
    setBusy(true);
    try {
      await emitAck('room:leave', { roomId: room.id });
    } catch {
      // Proceed to dashboard even if already offline
    }
    setLeaveOpen(false);
    setBusy(false);
    onExitToDashboard();
  };

  return (
    <div className="mx-auto max-w-4xl px-4 py-8 sm:px-6">
      {/* Room Header */}
      <div className="mb-6 flex flex-wrap items-start justify-between gap-4 rounded-2xl border border-[#d4af37]/30 bg-[#0c1425] p-4 sm:p-6">
        <div>
          <p className="text-xs font-medium text-[#f5c84c]">Private Waiting Lobby</p>
          <h1 className="font-royal mt-1 text-3xl font-bold text-[#fff6dc] tracking-wide">
            Room <span className="font-mono text-[#f5c84c]">{room.roomCode}</span>
          </h1>
          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[#cbb98a]">
            <span>
              Host: {room.members.find((m) => m.isHost)?.displayName || '—'}
            </span>
            <span aria-hidden="true">·</span>
            <span className="tabular-nums">
              {room.members.length}/{room.maxPlayers} Players
            </span>
            <span aria-hidden="true">·</span>
            <span className="tabular-nums">{room.totalRounds} Rounds</span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <RoyalButton variant="ghost" size="sm" onClick={handleCopy}>
            {copied ? <Check className="h-4 w-4 text-[#34d399]" /> : <Copy className="h-4 w-4" />}
            {copied ? 'Copied' : 'Copy Invite Link'}
          </RoyalButton>
          {typeof navigator !== 'undefined' && typeof navigator.share === 'function' && (
            <RoyalButton variant="ghost" size="sm" onClick={handleShare}>
              <Share2 className="h-4 w-4" />
              Share
            </RoyalButton>
          )}
        </div>
      </div>

      {/* Shareable URL bar */}
      <div className="mb-6 flex items-center gap-2 rounded-xl border border-[#d4af37]/20 bg-[#060b16] px-4 py-3">
        <Link2 className="h-4 w-4 shrink-0 text-[#f5c84c]" />
        <input
          type="text"
          readOnly
          value={inviteUrl}
          className="w-full bg-transparent font-mono text-xs text-[#cbb98a] focus:outline-none"
        />
      </div>

      {error && (
        <div className="mb-6 rounded-xl border border-[#ef4444]/40 bg-[#3a0d12]/70 px-4 py-3 text-sm text-[#fecaca]">
          {error}
        </div>
      )}

      {/* Player Slots Grid */}
      <div className="mb-8 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {Array.from({ length: room.maxPlayers }).map((_, idx) => {
          const member = room.members[idx];
          if (!member) {
            return (
              <div
                key={`slot-${idx}`}
                className="flex min-h-[110px] flex-col items-center justify-center rounded-xl border border-dashed border-[#d4af37]/25 bg-[#0a1120]/60 p-5 text-center"
              >
                <span className="text-xs font-medium text-[#8a7c5a]">Open Seat {idx + 1}</span>
                <span className="mt-1 text-[11px] text-[#64748b]">Waiting for player…</span>
              </div>
            );
          }

          return (
            <div
              key={member.userId}
              className={`rounded-xl border p-5 ${
                member.userId === user?.id
                  ? 'border-[#f5c84c]/60 bg-[#141e36]'
                  : 'border-[#d4af37]/20 bg-[#0c1425]'
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    {member.isHost && <Crown className="h-4 w-4 text-[#f5c84c] shrink-0" />}
                    <span className="truncate font-semibold text-[#fff6dc]">
                      {member.displayName}
                    </span>
                  </div>
                  <div className="mt-1 flex items-center gap-2 text-xs">
                    <span
                      className={`inline-flex items-center gap-1 ${
                        member.connected ? 'text-[#34d399]' : 'text-[#f87171]'
                      }`}
                    >
                      {member.connected ? (
                        <Wifi className="h-3 w-3" />
                      ) : (
                        <WifiOff className="h-3 w-3" />
                      )}
                      {member.connected ? 'Connected' : 'Reconnecting'}
                    </span>
                    <span aria-hidden="true" className="text-[#64748b]">
                      ·
                    </span>
                    <span className={member.isReady ? 'text-[#f5c84c]' : 'text-[#94a3b8]'}>
                      {member.isReady ? 'Ready' : 'Not Ready'}
                    </span>
                  </div>
                </div>
              </div>

              {isHost && !member.isHost && member.connected && (
                <button
                  type="button"
                  onClick={() => handleTransferHost(member.userId)}
                  className="mt-3 text-xs font-medium text-[#cbb98a] hover:text-[#f5c84c] cursor-pointer"
                >
                  Transfer Host
                </button>
              )}
            </div>
          );
        })}
      </div>

      {/* Inline Display Name Update */}
      {editingName && (
        <form onSubmit={handleNameSave} className="mb-6 flex flex-wrap gap-2">
          <input
            type="text"
            required
            minLength={2}
            maxLength={40}
            value={nameDraft}
            onChange={(e) => setNameDraft(e.target.value)}
            className="flex-1 min-w-[200px] rounded-lg border border-[#d4af37]/30 bg-[#060b16] px-3.5 py-2 text-sm text-[#fff6dc] focus:border-[#f5c84c] focus:outline-none"
          />
          <RoyalButton type="submit" size="sm">
            Save Name
          </RoyalButton>
          <RoyalButton type="button" variant="ghost" size="sm" onClick={() => setEditingName(false)}>
            Cancel
          </RoyalButton>
        </form>
      )}

      {/* Action Footer */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[#d4af37]/20 pt-6">
        <div className="flex flex-wrap items-center gap-2.5">
          <RoyalButton variant="ghost" size="sm" onClick={() => setEditingName((v) => !v)}>
            Update Name
          </RoyalButton>
          <RoyalButton variant="crimson" size="sm" onClick={() => setLeaveOpen(true)}>
            Leave Game
          </RoyalButton>
          {isHost && (
            <RoyalButton variant="ghost" size="sm" onClick={handleCancelRoom}>
              <Trash2 className="h-4 w-4 text-[#f87171]" />
              Cancel Room
            </RoyalButton>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <RoyalButton
            variant={me?.isReady ? 'ghost' : 'emerald'}
            onClick={toggleReady}
            loading={busy}
          >
            <UserCheck className="h-4 w-4" />
            {me?.isReady ? 'Unready' : 'Mark Ready'}
          </RoyalButton>

          {isHost && (
            <RoyalButton onClick={handleStart} disabled={!canStart} loading={busy}>
              Start Game
            </RoyalButton>
          )}
        </div>
      </div>

      {isHost && !canStart && (
        <p className="mt-3 text-right text-xs text-[#a8966b]">
          {!isFull
            ? `Waiting for ${room.maxPlayers - room.members.length} more player(s) to join.`
            : !allConnected
              ? 'Waiting for all players to reconnect.'
              : 'All players must mark themselves Ready before starting.'}
        </p>
      )}

      <LeaveGameDialog
        open={leaveOpen}
        onStay={() => setLeaveOpen(false)}
        onLeave={handleConfirmLeave}
        busy={busy}
      />
    </div>
  );
}
