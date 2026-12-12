import React from 'react';
import { Award, Crown, Medal, Trophy } from 'lucide-react';
import { ROLE_LABELS, type PublicMatchPlayer, type PublicRoundResult } from '../../shared/gameTypes';
import { ROLE_ACCENTS } from '../lib/assets';
import { RoyalButton } from './RoyalPrimitives';

export function ScoreboardTable({
  roundResult,
  autoAdvanceSeconds,
}: {
  roundResult: PublicRoundResult;
  autoAdvanceSeconds?: number;
}) {
  return (
    <div className="w-full max-w-3xl rounded-2xl border border-[#d4af37]/40 bg-[#0b1324]/95 p-5 sm:p-7 shadow-2xl">
      <div className="mb-5 flex flex-wrap items-baseline justify-between gap-2 border-b border-[#d4af37]/20 pb-3">
        <div>
          <h3 className="font-royal text-xl sm:text-2xl font-bold text-[#f5c84c]">
            Round {roundResult.roundNumber} Scoreboard
          </h3>
          <p className="mt-1 text-xs text-[#cbb98a]">
            {roundResult.guessCorrect
              ? `Correct guess by ${roundResult.policeName} · Chor was ${roundResult.actualChorName}`
              : `Wrong guess by ${roundResult.policeName} · Police & Chor exchanged points`}
          </p>
        </div>
        {autoAdvanceSeconds !== undefined && autoAdvanceSeconds > 0 && (
          <span className="font-mono text-xs text-[#f5c84c] tabular-nums">
            Next round in {autoAdvanceSeconds}s
          </span>
        )}
      </div>

      <div className="overflow-x-auto">
        <table className="w-full min-w-[420px] border-collapse text-left text-sm">
          <thead>
            <tr className="border-b border-[#d4af37]/20 text-xs font-semibold text-[#cbb98a]">
              <th className="py-2.5 pr-3">Player</th>
              <th className="py-2.5 px-3">Role</th>
              <th className="py-2.5 px-3 text-right">Round Points</th>
              <th className="py-2.5 pl-3 text-right">Total Points</th>
            </tr>
          </thead>
          <tbody>
            {roundResult.entries.map((entry, idx) => {
              const accent = ROLE_ACCENTS[entry.role];
              return (
                <tr
                  key={entry.userId}
                  className={`border-b border-[#d4af37]/10 transition-colors ${
                    entry.isHighestScorer ? 'bg-[#f5c84c]/10' : idx % 2 === 0 ? 'bg-transparent' : 'bg-white/[0.02]'
                  }`}
                >
                  <td className="py-3 pr-3 font-medium text-[#fff6dc]">
                    <span className="inline-flex items-center gap-2">
                      {entry.isHighestScorer && <Crown className="h-4 w-4 text-[#f5c84c] shrink-0" />}
                      <span className="truncate max-w-[150px]">{entry.displayName}</span>
                    </span>
                  </td>
                  <td className={`py-3 px-3 font-semibold ${accent.text}`}>
                    {ROLE_LABELS[entry.role]}
                  </td>
                  <td className="py-3 px-3 text-right font-mono font-semibold tabular-nums">
                    <span className={entry.roundPoints > 0 ? 'text-[#34d399]' : 'text-[#94a3b8]'}>
                      +{entry.roundPoints}
                    </span>
                  </td>
                  <td className="py-3 pl-3 text-right font-mono font-bold text-[#f5c84c] tabular-nums">
                    {entry.totalScore.toLocaleString()}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function WinnerPodium({
  players,
  totalRounds,
  durationSec,
  playAgainVotes,
  myUserId,
  onPlayAgain,
  onReturnDashboard,
  onViewDetails,
}: {
  players: PublicMatchPlayer[];
  totalRounds: number;
  durationSec: number;
  playAgainVotes: string[];
  myUserId: string;
  onPlayAgain: () => void;
  onReturnDashboard: () => void;
  onViewDetails: () => void;
}) {
  const sorted = [...players].sort((a, b) => {
    const rankA = a.finalRank ?? 99;
    const rankB = b.finalRank ?? 99;
    if (rankA !== rankB) return rankA - rankB;
    return b.totalScore - a.totalScore;
  });

  const winner = sorted[0];
  const mins = Math.floor(durationSec / 60);
  const secs = durationSec % 60;
  const voted = playAgainVotes.includes(myUserId);

  return (
    <div className="w-full max-w-4xl rounded-2xl border border-[#f5c84c]/50 bg-[#0b1324]/95 p-6 sm:p-10 shadow-2xl">
      <div className="mb-8 text-center">
        <Crown className="mx-auto mb-3 h-12 w-12 text-[#f5c84c]" />
        <p className="text-xs font-medium tracking-wider text-[#f5c84c]">Match Complete</p>
        <h2 className="font-royal mt-1 text-3xl sm:text-4xl font-bold text-[#fff6dc]">
          {winner?.displayName || 'Champion'} Wins!
        </h2>
        <p className="mt-2 text-sm text-[#cbb98a]">
          {totalRounds} {totalRounds === 1 ? 'Round' : 'Rounds'} · Duration {mins}m {secs}s
        </p>
      </div>

      {/* Top 3 Podium Cards */}
      <div className="mb-8 grid grid-cols-1 gap-4 sm:grid-cols-3 items-end">
        {sorted.slice(0, 3).map((player) => {
          const rank = player.finalRank ?? 1;
          const isFirst = rank === 1;
          const isSecond = rank === 2;
          const border = isFirst
            ? 'border-[#f5c84c] bg-gradient-to-b from-[#332308]/90 to-[#0d1528]'
            : isSecond
              ? 'border-[#cbd5e1]/70 bg-gradient-to-b from-[#1e293b]/80 to-[#0d1528]'
              : 'border-[#d97706]/70 bg-gradient-to-b from-[#2b180b]/80 to-[#0d1528]';
          const Icon = isFirst ? Trophy : isSecond ? Medal : Award;
          const iconColor = isFirst
            ? 'text-[#f5c84c]'
            : isSecond
              ? 'text-[#e2e8f0]'
              : 'text-[#fb923c]';

          return (
            <div
              key={player.userId}
              className={`rounded-xl border p-5 text-center ${border} ${
                isFirst ? 'sm:order-2 sm:pb-8' : isSecond ? 'sm:order-1' : 'sm:order-3'
              }`}
            >
              <Icon className={`mx-auto mb-2 h-8 w-8 ${iconColor}`} />
              <div className={`font-royal text-sm font-bold ${iconColor}`}>
                {rank === 1 ? '1st Place' : rank === 2 ? '2nd Place' : `${rank}th Place`}
              </div>
              <div className="mt-2 truncate text-lg font-bold text-[#fff6dc]">{player.displayName}</div>
              <div className="mt-1 font-mono text-2xl font-bold text-[#f5c84c] tabular-nums">
                {player.totalScore.toLocaleString()}
              </div>
              <div className="text-xs text-[#cbb98a]">points</div>
            </div>
          );
        })}
      </div>

      {/* Full Leaderboard Table */}
      <div className="mb-8 overflow-x-auto border-t border-[#d4af37]/20 pt-5">
        <table className="w-full min-w-[360px] text-left text-sm">
          <thead>
            <tr className="border-b border-[#d4af37]/20 text-xs font-semibold text-[#cbb98a]">
              <th className="py-2 pr-3">Rank</th>
              <th className="py-2 px-3">Player</th>
              <th className="py-2 pl-3 text-right">Final Score</th>
            </tr>
          </thead>
          <tbody>
            {sorted.map((p) => (
              <tr key={p.userId} className="border-b border-[#d4af37]/10">
                <td className="py-3 pr-3 font-mono font-bold text-[#f5c84c] tabular-nums">
                  #{p.finalRank ?? 1}
                </td>
                <td className="py-3 px-3 font-medium text-[#fff6dc]">{p.displayName}</td>
                <td className="py-3 pl-3 text-right font-mono font-bold text-[#fff6dc] tabular-nums">
                  {p.totalScore.toLocaleString()}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Actions */}
      <div className="flex flex-wrap items-center justify-center gap-3">
        <RoyalButton onClick={onPlayAgain} disabled={voted}>
          {voted
            ? `Waiting for consent (${playAgainVotes.length}/${players.length})`
            : 'Play Again'}
        </RoyalButton>
        <RoyalButton variant="ghost" onClick={onViewDetails}>
          View Match Details
        </RoyalButton>
        <RoyalButton variant="ghost" onClick={onReturnDashboard}>
          Return to Dashboard
        </RoyalButton>
      </div>
    </div>
  );
}
