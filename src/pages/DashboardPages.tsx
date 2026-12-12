import React, { useEffect, useState } from 'react';
import { ArrowLeft, ChevronRight, Crown, Plus, Users } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { apiRequest } from '../lib/api';
import {
  ROLE_LABELS,
  type DashboardStats,
  type MatchDetailDto,
  type MatchHistoryItem,
  type PublicRoomState,
} from '../../shared/gameTypes';
import { ROLE_ACCENTS } from '../lib/assets';
import { RoyalButton } from '../components/RoyalPrimitives';
import type { AppRoute } from '../components/Navbar';

interface DashboardPayload {
  stats: DashboardStats;
  history: MatchHistoryItem[];
  myRooms: PublicRoomState[];
}

export function DashboardPage({
  onNavigate,
  onOpenRoom,
  onViewMatch,
}: {
  onNavigate: (route: AppRoute) => void;
  onOpenRoom: (room: PublicRoomState) => void;
  onViewMatch: (matchId: string) => void;
}) {
  const { user } = useAuth();
  const [data, setData] = useState<DashboardPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    let mounted = true;
    setLoading(true);
    apiRequest<DashboardPayload>('/api/dashboard')
      .then((res) => {
        if (mounted) setData(res);
      })
      .catch((err) => {
        if (mounted) setError((err as Error).message);
      })
      .finally(() => {
        if (mounted) setLoading(false);
      });
    return () => {
      mounted = false;
    };
  }, []);

  const stats = data?.stats || {
    totalGamesPlayed: 0,
    totalWins: 0,
    firstPlaceFinishes: 0,
    totalPointsEarned: 0,
  };

  return (
    <div className="mx-auto max-w-6xl px-4 py-10 sm:px-6">
      {/* Header row */}
      <div className="mb-8 flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-xs font-medium text-[#f5c84c]">Royal Player Hub</p>
          <h1 className="font-royal mt-1 text-3xl font-bold text-[#fff6dc]">
            Welcome, {user?.displayName}
          </h1>
          <p className="mt-1 text-xs text-[#a8966b] font-mono">
            Account ID: {user?.id.slice(0, 18)}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <RoyalButton onClick={() => onNavigate('create')}>
            <Plus className="h-4 w-4" />
            Create New Game
          </RoyalButton>
          <RoyalButton variant="ghost" onClick={() => onNavigate('join')}>
            <Users className="h-4 w-4" />
            Join Game
          </RoyalButton>
        </div>
      </div>

      {error && (
        <div className="mb-6 rounded-xl border border-[#ef4444]/40 bg-[#3a0d12]/70 px-4 py-3 text-sm text-[#fecaca]">
          {error}
        </div>
      )}

      {/* Database-backed Stats Strip */}
      <div className="mb-10 grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
        {[
          { label: 'Total Games Played', value: stats.totalGamesPlayed.toLocaleString() },
          { label: 'Total Wins', value: stats.totalWins.toLocaleString() },
          { label: 'First-Place Finishes', value: stats.firstPlaceFinishes.toLocaleString() },
          { label: 'Total Points Earned', value: stats.totalPointsEarned.toLocaleString() },
        ].map((item) => (
          <div
            key={item.label}
            className="min-w-0 rounded-xl border border-[#d4af37]/20 bg-[#0c1425] p-4 sm:p-5"
          >
            <div className="text-[11px] font-medium text-[#a8966b] sm:text-xs">{item.label}</div>
            <div className="mt-2 font-mono text-xl font-bold text-[#f5c84c] tabular-nums sm:text-3xl">
              {loading ? '—' : item.value}
            </div>
          </div>
        ))}
      </div>

      {/* My Active Rooms */}
      {data && data.myRooms.length > 0 && (
        <section className="mb-10">
          <h2 className="font-royal mb-4 text-xl font-bold text-[#f5c84c]">My Active Rooms</h2>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
            {data.myRooms.map((room) => (
              <button
                key={room.id}
                type="button"
                onClick={() => onOpenRoom(room)}
                className="flex flex-col rounded-xl border border-[#d4af37]/25 bg-[#0c1425] p-5 text-left transition-colors hover:border-[#f5c84c] cursor-pointer"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-base font-bold text-[#f5c84c]">{room.roomCode}</span>
                  <span className="text-xs text-[#cbb98a]">
                    {room.roomStatus === 'IN_PROGRESS'
                      ? 'Match Live'
                      : room.roomStatus === 'WAITING'
                        ? 'Waiting Lobby'
                        : 'Completed'}
                  </span>
                </div>
                <div className="mt-2 text-xs text-[#a8966b]">
                  {room.members.length}/{room.maxPlayers} players · {room.totalRounds} rounds
                </div>
                <div className="mt-4 inline-flex items-center gap-1 text-xs font-semibold text-[#f5c84c]">
                  <span>{room.roomStatus === 'IN_PROGRESS' ? 'Rejoin Match' : 'Open Lobby'}</span>
                  <ChevronRight className="h-3.5 w-3.5" />
                </div>
              </button>
            ))}
          </div>
        </section>
      )}

      {/* Recent Matches */}
      <section>
        <div className="mb-4 flex items-center justify-between">
          <h2 className="font-royal text-xl font-bold text-[#f5c84c]">Recent Matches</h2>
          <button
            type="button"
            onClick={() => onNavigate('history')}
            className="text-xs font-medium text-[#cbb98a] hover:text-[#f5c84c] cursor-pointer"
          >
            View all history
          </button>
        </div>

        {loading ? (
          <div className="rounded-xl border border-[#d4af37]/20 bg-[#0c1425] p-8 text-center text-sm text-[#a8966b]">
            Loading your match records…
          </div>
        ) : !data || data.history.length === 0 ? (
          <div className="rounded-xl border border-[#d4af37]/20 bg-[#0c1425] p-10 text-center">
            <Crown className="mx-auto mb-3 h-8 w-8 text-[#d4af37]/60" />
            <p className="text-sm font-medium text-[#fff6dc]">No completed matches yet</p>
            <p className="mt-1 text-xs text-[#a8966b]">
              Create a private room and invite 3–5 friends to start playing.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto rounded-xl border border-[#d4af37]/20 bg-[#0c1425]">
            <table className="w-full min-w-[540px] border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-[#d4af37]/15 text-xs font-semibold text-[#a8966b]">
                  <th className="px-4 py-3">Room</th>
                  <th className="px-4 py-3">Players</th>
                  <th className="px-4 py-3">Rounds</th>
                  <th className="px-4 py-3">Winner</th>
                  <th className="px-4 py-3 text-right">Your Score</th>
                  <th className="px-4 py-3 text-right">Rank</th>
                </tr>
              </thead>
              <tbody>
                {data.history.slice(0, 8).map((item) => (
                  <tr
                    key={item.matchId}
                    onClick={() => onViewMatch(item.matchId)}
                    className="border-b border-[#d4af37]/10 transition-colors hover:bg-white/[0.03] cursor-pointer"
                  >
                    <td className="px-4 py-3 font-mono font-semibold text-[#f5c84c]">
                      {item.roomCode}
                    </td>
                    <td className="px-4 py-3 text-[#cbb98a] tabular-nums">{item.playerCount}</td>
                    <td className="px-4 py-3 text-[#cbb98a] tabular-nums">{item.totalRounds}</td>
                    <td className="px-4 py-3 text-[#fff6dc]">{item.winnerName}</td>
                    <td className="px-4 py-3 text-right font-mono font-semibold text-[#f5c84c] tabular-nums">
                      {item.finalScore.toLocaleString()}
                    </td>
                    <td className="px-4 py-3 text-right font-mono text-[#cbb98a] tabular-nums">
                      {item.status === 'COMPLETED' ? `#${item.finalRank}` : 'Live'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}

export function MatchHistoryPage({
  onBack,
  onViewMatch,
}: {
  onBack: () => void;
  onViewMatch: (matchId: string) => void;
}) {
  const [history, setHistory] = useState<MatchHistoryItem[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    apiRequest<DashboardPayload>('/api/dashboard')
      .then((res) => setHistory(res.history))
      .finally(() => setLoading(false));
  }, []);

  return (
    <div className="mx-auto max-w-5xl px-4 py-10 sm:px-6">
      <button
        type="button"
        onClick={onBack}
        className="mb-4 inline-flex items-center gap-1.5 text-xs font-medium text-[#cbb98a] hover:text-[#f5c84c] cursor-pointer"
      >
        <ArrowLeft className="h-3.5 w-3.5" />
        Back to Dashboard
      </button>
      <h1 className="font-royal mb-6 text-3xl font-bold text-[#f5c84c]">Match History</h1>

      {loading ? (
        <div className="rounded-xl border border-[#d4af37]/20 bg-[#0c1425] p-8 text-center text-sm text-[#a8966b]">
          Loading history…
        </div>
      ) : history.length === 0 ? (
        <div className="rounded-xl border border-[#d4af37]/20 bg-[#0c1425] p-10 text-center text-sm text-[#cbb98a]">
          You have not played any matches yet.
        </div>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-[#d4af37]/20 bg-[#0c1425]">
          <table className="w-full min-w-[600px] border-collapse text-left text-sm">
            <thead>
              <tr className="border-b border-[#d4af37]/15 text-xs font-semibold text-[#a8966b]">
                <th className="px-4 py-3">Date</th>
                <th className="px-4 py-3">Room</th>
                <th className="px-4 py-3">Players</th>
                <th className="px-4 py-3">Rounds</th>
                <th className="px-4 py-3">Winner</th>
                <th className="px-4 py-3 text-right">Score</th>
                <th className="px-4 py-3 text-right">Rank</th>
              </tr>
            </thead>
            <tbody>
              {history.map((m) => (
                <tr
                  key={m.matchId}
                  onClick={() => onViewMatch(m.matchId)}
                  className="border-b border-[#d4af37]/10 hover:bg-white/[0.03] cursor-pointer"
                >
                  <td className="px-4 py-3 text-xs text-[#a8966b]">
                    {new Date(m.startedAt).toLocaleDateString()}
                  </td>
                  <td className="px-4 py-3 font-mono font-semibold text-[#f5c84c]">{m.roomCode}</td>
                  <td className="px-4 py-3 text-[#cbb98a] tabular-nums">{m.playerCount}</td>
                  <td className="px-4 py-3 text-[#cbb98a] tabular-nums">{m.totalRounds}</td>
                  <td className="px-4 py-3 text-[#fff6dc]">{m.winnerName}</td>
                  <td className="px-4 py-3 text-right font-mono font-semibold text-[#f5c84c] tabular-nums">
                    {m.finalScore.toLocaleString()}
                  </td>
                  <td className="px-4 py-3 text-right font-mono text-[#cbb98a] tabular-nums">
                    {m.status === 'COMPLETED' ? `#${m.finalRank}` : 'Live'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export function MatchDetailsPage({
  matchId,
  onBack,
}: {
  matchId: string;
  onBack: () => void;
}) {
  const [match, setMatch] = useState<MatchDetailDto | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    apiRequest<{ match: MatchDetailDto }>(`/api/matches/${matchId}`)
      .then((res) => setMatch(res.match))
      .catch((err) => setError((err as Error).message));
  }, [matchId]);

  return (
    <div className="mx-auto max-w-5xl px-4 py-10 sm:px-6">
      <button
        type="button"
        onClick={onBack}
        className="mb-4 inline-flex items-center gap-1.5 text-xs font-medium text-[#cbb98a] hover:text-[#f5c84c] cursor-pointer"
      >
        <ArrowLeft className="h-3.5 w-3.5" />
        Back
      </button>

      {error && (
        <div className="rounded-xl border border-[#ef4444]/40 bg-[#3a0d12]/70 p-4 text-sm text-[#fecaca]">
          {error}
        </div>
      )}

      {!match && !error && (
        <div className="rounded-xl border border-[#d4af37]/20 bg-[#0c1425] p-8 text-center text-sm text-[#a8966b]">
          Loading match details…
        </div>
      )}

      {match && (
        <div className="space-y-8">
          <div className="rounded-2xl border border-[#d4af37]/30 bg-[#0c1425] p-6">
            <h1 className="font-royal text-2xl font-bold text-[#f5c84c]">
              Room {match.roomCode} · Match Details
            </h1>
            <p className="mt-1 text-xs text-[#cbb98a]">
              {match.playerCount} Players · {match.totalRounds} Rounds ·{' '}
              {Math.floor(match.durationSec / 60)}m {match.durationSec % 60}s duration
            </p>

            <div className="mt-6 overflow-x-auto">
              <table className="w-full min-w-[360px] text-left text-sm">
                <thead>
                  <tr className="border-b border-[#d4af37]/20 text-xs text-[#a8966b]">
                    <th className="py-2">Rank</th>
                    <th className="py-2">Player</th>
                    <th className="py-2 text-right">Final Score</th>
                  </tr>
                </thead>
                <tbody>
                  {match.players.map((p) => (
                    <tr key={p.userId} className="border-b border-[#d4af37]/10">
                      <td className="py-2.5 font-mono text-[#f5c84c] tabular-nums">#{p.finalRank}</td>
                      <td className="py-2.5 font-medium text-[#fff6dc]">{p.displayName}</td>
                      <td className="py-2.5 text-right font-mono font-bold text-[#f5c84c] tabular-nums">
                        {p.totalScore.toLocaleString()}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div>
            <h2 className="font-royal mb-4 text-xl font-bold text-[#f5c84c]">
              Completed Rounds ({match.rounds.length})
            </h2>
            <div className="space-y-3">
              {match.rounds.map((r) => (
                <div
                  key={r.roundNumber}
                  className="rounded-xl border border-[#d4af37]/20 bg-[#0c1425] p-4"
                >
                  <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                    <span className="font-royal text-sm font-bold text-[#fff6dc]">
                      Round {r.roundNumber}
                    </span>
                    <span
                      className={`text-xs font-semibold ${
                        r.guessCorrect ? 'text-[#34d399]' : 'text-[#f87171]'
                      }`}
                    >
                      {r.guessCorrect ? 'SAHI PAKDE' : 'GALAT PAKDE'} · {r.policeName} guessed{' '}
                      {r.selectedName} (Chor: {r.actualChorName})
                    </span>
                  </div>
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6 text-xs">
                    {r.roles.map((rr) => (
                      <div key={rr.userId} className="rounded-lg bg-[#060b16] p-2.5">
                        <div className="truncate font-medium text-[#fff6dc]">{rr.displayName}</div>
                        <div className={`font-semibold ${ROLE_ACCENTS[rr.role].text}`}>
                          {ROLE_LABELS[rr.role]}
                        </div>
                        <div className="font-mono text-[#f5c84c] tabular-nums">
                          +{rr.pointsAwarded}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export function ProfilePage({ onBack }: { onBack: () => void }) {
  const { user, soundEnabled, soundVolume, updateProfile } = useAuth();
  const [displayName, setDisplayName] = useState(user?.displayName || '');
  const [savedMsg, setSavedMsg] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSavedMsg('');
    setSaving(true);
    try {
      await updateProfile({
        displayName: displayName.trim(),
        soundEnabled,
        soundVolume,
      });
      setSavedMsg('Profile saved.');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="mx-auto max-w-2xl px-4 py-10 sm:px-6">
      <button
        type="button"
        onClick={onBack}
        className="mb-4 inline-flex items-center gap-1.5 text-xs font-medium text-[#cbb98a] hover:text-[#f5c84c] cursor-pointer"
      >
        <ArrowLeft className="h-3.5 w-3.5" />
        Back to Dashboard
      </button>

      <div className="rounded-2xl border border-[#d4af37]/30 bg-[#0c1425] p-7">
        <h1 className="font-royal mb-1 text-2xl font-bold text-[#f5c84c]">Player Profile</h1>
        <p className="mb-6 break-all font-mono text-xs text-[#a8966b]">
          ID: {user?.id} · Provider: {user?.provider === 'google' ? 'Google' : 'Email & Password'}
        </p>

        {error && (
          <div className="mb-4 rounded-lg border border-[#ef4444]/40 bg-[#3a0d12]/70 px-3.5 py-2.5 text-xs text-[#fecaca]">
            {error}
          </div>
        )}
        {savedMsg && (
          <div className="mb-4 rounded-lg border border-[#10b981]/40 bg-[#062e23]/70 px-3.5 py-2.5 text-xs text-[#a7f3d0]">
            {savedMsg}
          </div>
        )}

        <form onSubmit={handleSave} className="space-y-5">
          <div>
            <label className="mb-1.5 block text-xs font-medium text-[#e8d9b5]">Display Name</label>
            <input
              type="text"
              required
              minLength={2}
              maxLength={40}
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              className="w-full rounded-lg border border-[#d4af37]/25 bg-[#060b16] px-3.5 py-2.5 text-sm text-[#fff6dc] focus:border-[#f5c84c] focus:outline-none"
            />
          </div>

          <div>
            <label className="mb-1.5 block text-xs font-medium text-[#e8d9b5]">Email</label>
            <input
              type="email"
              readOnly
              value={user?.email || ''}
              className="w-full rounded-lg border border-[#d4af37]/15 bg-[#060b16]/60 px-3.5 py-2.5 text-sm text-[#94a3b8]"
            />
          </div>

          <RoyalButton type="submit" loading={saving}>
            Save Profile
          </RoyalButton>
        </form>
      </div>
    </div>
  );
}
