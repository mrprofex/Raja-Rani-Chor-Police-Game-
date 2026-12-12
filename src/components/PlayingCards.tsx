import React, { useState } from 'react';
import { Check, Lock, ShieldAlert } from 'lucide-react';
import { ROYAL_ASSETS, ROLE_ACCENTS } from '../lib/assets';
import { ROLE_LABELS, ROLE_POINTS, ROLE_SUBTITLES, type RoleKey } from '../../shared/gameTypes';
import { RoleArtwork } from './RoyalPrimitives';

export function CardBackVisual({ label }: { label?: string }) {
  const [failed, setFailed] = useState(false);

  return (
    <div className="relative flex h-full w-full items-center justify-center bg-[#0a1324]">
      {!failed ? (
        <img
          src={ROYAL_ASSETS.cardBack}
          alt="Royal playing card back"
          referrerPolicy="no-referrer"
          decoding="async"
          onError={() => setFailed(true)}
          className="h-full w-full object-cover"
        />
      ) : (
        <div className="flex h-full w-full flex-col items-center justify-center border-2 border-[#d4af37]/50 bg-gradient-to-b from-[#3f0c14] via-[#131d36] to-[#080f1d] p-4">
          <div className="flex h-16 w-16 items-center justify-center rounded-full border border-[#f5c84c]/60">
            <span className="font-royal text-2xl font-bold text-[#f5c84c]">R</span>
          </div>
        </div>
      )}
      {label ? (
        <div className="absolute left-2 top-2 right-2 rounded-md bg-[#060b16]/90 px-2.5 py-1 text-left border border-[#d4af37]/40">
          <span className="block truncate text-xs font-semibold text-[#fff6dc]">{label}</span>
        </div>
      ) : null}
    </div>
  );
}

export function InteractiveRoleCard({
  slotIndex,
  claimedByName,
  isMine,
  isRevealed,
  revealedRole,
  topLeftName,
  selectable,
  selectedTarget,
  disabled,
  autoAssigned,
  shuffleDeal = false,
  suspense = false,
  onClick,
}: {
  slotIndex?: number;
  claimedByName?: string | null;
  isMine?: boolean;
  isRevealed: boolean;
  revealedRole: RoleKey | null;
  topLeftName?: string | null;
  selectable?: boolean;
  selectedTarget?: boolean;
  disabled?: boolean;
  autoAssigned?: boolean;
  shuffleDeal?: boolean;
  suspense?: boolean;
  onClick?: () => void;
}) {
  const accent = revealedRole ? ROLE_ACCENTS[revealedRole] : null;
  const isFlipped = isRevealed && Boolean(revealedRole) && !suspense;

  // Deterministic staggered shuffle offset for natural card-table dealing feel
  const idx = slotIndex ?? 0;
  const shuffleStyle = shuffleDeal
    ? ({
        animationDelay: `${idx * 65}ms`,
        '--shuffle-x': `${(idx % 2 === 0 ? -1 : 1) * (18 + (idx % 3) * 10)}px`,
        '--shuffle-rot': `${(idx % 2 === 0 ? -1 : 1) * (7 + idx * 1.5)}deg`,
      } as React.CSSProperties)
    : undefined;

  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled || !onClick}
      style={shuffleStyle}
      className={`card-perspective group relative aspect-[3/4] w-full max-w-[190px] rounded-[14px] text-left transition-transform duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#f5c84c] ${
        shuffleDeal ? 'animate-card-shuffle' : ''
      } ${suspense ? 'animate-card-suspense' : ''} ${
        selectable && !disabled
          ? 'cursor-pointer hover:-translate-y-2.5 hover:scale-[1.03] active:scale-[0.96]'
          : disabled
            ? 'cursor-default'
            : 'cursor-pointer'
      } ${selectedTarget ? 'scale-[1.04] -translate-y-2' : ''}`}
      aria-label={
        topLeftName
          ? `Player ${topLeftName} card`
          : slotIndex !== undefined
            ? `Royal card ${slotIndex + 1}`
            : 'Playing card'
      }
    >
      <div className={`card-inner ${isFlipped ? 'is-flipped' : ''}`}>
        {/* Back Face */}
        <div
          className={`card-face border-2 transition-shadow duration-200 ${
            selectedTarget
              ? 'border-[#f5c84c] royal-glow'
              : isMine
                ? 'border-[#f5c84c]/90 royal-glow'
                : selectable && !disabled
                  ? 'border-[#d4af37]/55 group-hover:border-[#f5c84c] group-hover:shadow-[0_14px_34px_rgba(245,200,76,0.28)] shadow-[0_10px_28px_rgba(0,0,0,0.5)]'
                  : 'border-[#d4af37]/30'
          }`}
        >
          <CardBackVisual label={topLeftName || undefined} />

          {/* Status Footer during Selection */}
          {!topLeftName && claimedByName && (
            <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-[#060b16] via-[#060b16]/90 to-transparent px-2.5 pb-2.5 pt-6">
              <div className="flex items-center justify-center gap-1.5 text-xs font-semibold text-[#f5c84c]">
                {isMine ? <Check className="h-3.5 w-3.5" /> : <Lock className="h-3.5 w-3.5" />}
                <span className="truncate">{isMine ? 'Your Card' : claimedByName}</span>
              </div>
              {isMine && autoAssigned && (
                <div className="mt-0.5 text-center text-[10px] text-[#fde68a]">Auto-assigned</div>
              )}
            </div>
          )}

          {/* Unclaimed prompt */}
          {!topLeftName && !claimedByName && selectable && (
            <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-[#060b16]/95 to-transparent px-2 pb-2.5 pt-6 text-center">
              <span className="text-xs font-semibold text-[#f5c84c] group-hover:text-[#fde68a]">
                Tap to Select
              </span>
            </div>
          )}

          {/* Police Suspect Target overlay */}
          {topLeftName && selectable && !disabled && (
            <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-[#3a0d12]/95 via-[#060b16]/75 to-transparent px-2.5 pb-2.5 pt-6 text-center">
              <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#fecaca]">
                <ShieldAlert className="h-3.5 w-3.5" />
                {selectedTarget ? 'Selected Suspect' : 'Accuse Chor'}
              </span>
            </div>
          )}
        </div>

        {/* Front Face (Revealed Role) */}
        <div
          className={`card-face card-face-front border-2 ${accent?.border || 'border-[#f5c84c]'} ${
            accent?.glow || ''
          } bg-[#0b1222]`}
        >
          {revealedRole && (
            <div className="relative flex h-full w-full flex-col">
              <div className="relative flex-1 overflow-hidden">
                <RoleArtwork role={revealedRole} alt={`${ROLE_LABELS[revealedRole]} role card`} />
                <div className="pointer-events-none absolute inset-x-0 bottom-0 h-20 bg-gradient-to-t from-[#060b16] via-[#060b16]/85 to-transparent" />
              </div>

              {(topLeftName || claimedByName) && (
                <div className="absolute left-2 top-2 right-2 rounded-md border border-[#d4af37]/40 bg-[#060b16]/90 px-2 py-0.5">
                  <span className="block truncate text-xs font-semibold text-[#fff6dc]">
                    {topLeftName || claimedByName}
                  </span>
                </div>
              )}

              <div className="bg-[#060b16] px-2.5 pb-2.5 pt-1 text-center">
                <div className={`font-royal text-base sm:text-lg font-bold tracking-wide ${accent?.text}`}>
                  {ROLE_LABELS[revealedRole]}
                </div>
                <div className="mt-0.5 flex items-center justify-center gap-1.5 text-[11px] text-[#cbb98a]">
                  <span className="truncate">{ROLE_SUBTITLES[revealedRole]}</span>
                </div>
                <div className="mt-1 font-mono text-xs font-semibold text-[#f5c84c] tabular-nums">
                  {ROLE_POINTS[revealedRole]} pts
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </button>
  );
}

export function CountdownTimer({ seconds, total = 15 }: { seconds: number; total?: number }) {
  const clamped = Math.max(0, Math.min(total, seconds));
  const isUrgent = clamped <= 5 && clamped > 0;
  const pct = Math.max(0, Math.min(100, (clamped / total) * 100));
  const radius = 34;
  const circumference = 2 * Math.PI * radius;
  const strokeOffset = circumference * (1 - pct / 100);

  return (
    <div className={`flex flex-col items-center ${isUrgent ? 'animate-urgent-pulse' : ''}`}>
      <div className="relative flex h-20 w-20 items-center justify-center">
        <svg className="h-full w-full -rotate-90" viewBox="0 0 80 80" aria-hidden="true">
          <circle
            cx="40"
            cy="40"
            r={radius}
            fill="rgba(11,19,36,0.9)"
            stroke="rgba(24,36,62,0.95)"
            strokeWidth="5"
          />
          <circle
            cx="40"
            cy="40"
            r={radius}
            fill="none"
            stroke={isUrgent ? '#ef4444' : '#f5c84c'}
            strokeWidth="5"
            strokeLinecap="round"
            strokeDasharray={circumference}
            strokeDashoffset={strokeOffset}
            className="transition-all duration-200"
          />
        </svg>
        <span
          className={`absolute font-mono text-3xl font-bold tabular-nums ${
            isUrgent ? 'text-[#fca5a5]' : 'text-[#f5c84c]'
          }`}
        >
          {clamped}
        </span>
      </div>
      <div className="mt-2 h-1.5 w-32 overflow-hidden rounded-full bg-[#18243e]">
        <div
          className={`h-full transition-all duration-200 ${
            isUrgent ? 'bg-[#ef4444]' : 'bg-[#f5c84c]'
          }`}
          style={{ width: `${pct}%` }}
        />
      </div>
    </div>
  );
}
