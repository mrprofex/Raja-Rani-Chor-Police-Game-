import React, { Component, useState } from 'react';
import { Volume2, VolumeX, WifiOff, AlertTriangle } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { soundEngine } from '../lib/sound';
import { ROYAL_ASSETS, ROLE_ACCENTS } from '../lib/assets';
import type { RoleKey } from '../../shared/gameTypes';

interface RoyalButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'gold' | 'crimson' | 'ghost' | 'emerald';
  size?: 'sm' | 'md' | 'lg';
  loading?: boolean;
}

export function RoyalButton({
  variant = 'gold',
  size = 'md',
  loading = false,
  disabled,
  className = '',
  children,
  ...props
}: RoyalButtonProps) {
  const base =
    'inline-flex items-center justify-center gap-2 font-semibold whitespace-nowrap shrink-0 rounded-lg transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#f5c84c]/70 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer';

  const variants = {
    gold: 'bg-gradient-to-b from-[#f5c84c] to-[#c99924] text-[#0a0f1d] hover:from-[#ffd666] hover:to-[#d4af37] active:scale-[0.98] shadow-[0_6px_20px_rgba(212,175,55,0.28)]',
    crimson:
      'bg-gradient-to-b from-[#dc2626] to-[#991b1b] text-[#fff6dc] hover:from-[#ef4444] hover:to-[#b91c1c] active:scale-[0.98] shadow-[0_6px_18px_rgba(185,28,28,0.3)]',
    emerald:
      'bg-gradient-to-b from-[#10b981] to-[#047857] text-[#ecfdf5] hover:from-[#34d399] hover:to-[#059669] active:scale-[0.98]',
    ghost:
      'bg-[#111b30]/80 text-[#f5ecd6] border border-[#d4af37]/30 hover:border-[#f5c84c]/60 hover:bg-[#16233d] active:scale-[0.98]',
  };

  const sizes = {
    sm: 'px-3.5 py-2 text-xs min-h-[36px]',
    md: 'px-5 py-2.5 text-sm min-h-[44px]',
    lg: 'px-7 py-3 text-base min-h-[48px]',
  };

  return (
    <button
      disabled={disabled || loading}
      className={`${base} ${variants[variant]} ${sizes[size]} ${className}`}
      {...props}
    >
      {loading ? (
        <span className="inline-block h-4 w-4 animate-spin rounded-full border-2 border-current border-t-transparent" />
      ) : null}
      {children}
    </button>
  );
}

/** Custom SVG emblem for Mantri (300) and Shipayi (100) slots beyond the 6-image batch cap */
export function RoleCrestSvg({ role, className = 'w-20 h-20' }: { role: RoleKey; className?: string }) {
  if (role === 'MANTRI') {
    return (
      <svg viewBox="0 0 120 120" className={className} aria-label="Mantri Royal Crest">
        <defs>
          <linearGradient id="mantriGold" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor="#6ee7b7" />
            <stop offset="50%" stopColor="#f5c84c" />
            <stop offset="100%" stopColor="#059669" />
          </linearGradient>
        </defs>
        <circle cx="60" cy="60" r="52" fill="#06231b" stroke="url(#mantriGold)" strokeWidth="2.5" />
        <path
          d="M60 18 L70 38 L92 38 L76 52 L82 76 L60 63 L38 76 L44 52 L28 38 L50 38 Z"
          fill="#0c3d30"
          stroke="#f5c84c"
          strokeWidth="2"
        />
        {/* Royal Scroll & Quill */}
        <rect x="40" y="42" width="40" height="44" rx="5" fill="#fef3c7" stroke="#b45309" strokeWidth="2.5" />
        <line x1="48" y1="53" x2="72" y2="53" stroke="#78350f" strokeWidth="2.5" strokeLinecap="round" />
        <line x1="48" y1="62" x2="72" y2="62" stroke="#78350f" strokeWidth="2.5" strokeLinecap="round" />
        <line x1="48" y1="71" x2="64" y2="71" stroke="#78350f" strokeWidth="2.5" strokeLinecap="round" />
        <circle cx="60" cy="28" r="5" fill="#f5c84c" />
      </svg>
    );
  }
  if (role === 'SHIPAYI') {
    return (
      <svg viewBox="0 0 120 120" className={className} aria-label="Shipayi Guard Crest">
        <defs>
          <linearGradient id="shipayiGrad" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor="#d8b4fe" />
            <stop offset="50%" stopColor="#f5c84c" />
            <stop offset="100%" stopColor="#7e22ce" />
          </linearGradient>
        </defs>
        <circle cx="60" cy="60" r="52" fill="#1b0e2e" stroke="url(#shipayiGrad)" strokeWidth="2.5" />
        {/* Royal Shield & Crossed Spears */}
        <line x1="30" y1="90" x2="90" y2="28" stroke="#f5c84c" strokeWidth="3.5" strokeLinecap="round" />
        <line x1="90" y1="90" x2="30" y2="28" stroke="#f5c84c" strokeWidth="3.5" strokeLinecap="round" />
        <path
          d="M60 28 L86 38 V62 C86 78 73 90 60 96 C47 90 34 78 34 62 V38 Z"
          fill="#2e1065"
          stroke="#f5c84c"
          strokeWidth="2.5"
        />
        <path d="M60 40 L70 58 L60 76 L50 58 Z" fill="#f5c84c" opacity="0.9" />
      </svg>
    );
  }
  // Fallback crest for any role image failure
  return (
    <svg viewBox="0 0 120 120" className={className} aria-label={`${role} emblem`}>
      <circle cx="60" cy="60" r="50" fill="#0d1528" stroke="#f5c84c" strokeWidth="2.5" />
      <path d="M35 72 L42 42 L60 56 L78 42 L85 72 Z" fill="#f5c84c" opacity="0.9" />
      <rect x="35" y="76" width="50" height="8" rx="3" fill="#d4af37" />
    </svg>
  );
}

export function RoleArtwork({ role, alt }: { role: RoleKey; alt: string }) {
  const [imgFailed, setImgFailed] = useState(false);
  const src = ROYAL_ASSETS.roles[role];
  const accent = ROLE_ACCENTS[role];

  if (!src || imgFailed) {
    return (
      <div
        className={`flex h-full w-full flex-col items-center justify-center bg-gradient-to-b ${accent.surface} p-4`}
      >
        <RoleCrestSvg role={role} className="h-24 w-24 sm:h-28 sm:w-28" />
      </div>
    );
  }

  return (
    <img
      src={src}
      alt={alt}
      referrerPolicy="no-referrer"
      decoding="async"
      onError={() => setImgFailed(true)}
      className="h-full w-full object-cover object-top"
    />
  );
}

export function BrandCrownIcon({ className = 'h-6 w-6' }: { className?: string }) {
  return (
    <svg viewBox="0 0 36 36" className={className} fill="none" aria-hidden="true">
      <path
        d="M5 26L8 12L15 19L18 8L21 19L28 12L31 26H5Z"
        fill="url(#brandCrownGold)"
        stroke="#fef3c7"
        strokeWidth="1.2"
        strokeLinejoin="round"
      />
      <rect x="5" y="27" width="26" height="3.5" rx="1.5" fill="#d4af37" />
      <circle cx="18" cy="6" r="2" fill="#f5c84c" />
      <defs>
        <linearGradient id="brandCrownGold" x1="5" y1="8" x2="31" y2="27">
          <stop offset="0%" stopColor="#fde68a" />
          <stop offset="50%" stopColor="#f5c84c" />
          <stop offset="100%" stopColor="#b45309" />
        </linearGradient>
      </defs>
    </svg>
  );
}

export function SoundController({ compact = false }: { compact?: boolean }) {
  const { soundEnabled, soundVolume, setSoundPrefs } = useAuth();
  const [open, setOpen] = useState(false);

  const toggleMute = () => {
    soundEngine.unlock();
    const next = !soundEnabled;
    setSoundPrefs(next, soundVolume);
    if (next) {
      soundEngine.play('cardSelect');
    }
  };

  return (
    <div className="relative flex items-center gap-1.5">
      <button
        type="button"
        onClick={toggleMute}
        aria-label={soundEnabled ? 'Mute game audio' : 'Enable game audio'}
        className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-[#d4af37]/30 bg-[#0d1629] text-[#f5c84c] transition-colors hover:border-[#f5c84c] sm:h-10 sm:w-10 cursor-pointer"
      >
        {soundEnabled ? <Volume2 className="h-4 w-4" /> : <VolumeX className="h-4 w-4 text-[#f87171]" />}
      </button>
      {!compact && (
        <>
          <button
            type="button"
            onClick={() => setOpen((v) => !v)}
            className="hidden sm:inline-flex items-center px-2 py-2 text-xs text-[#cbb98a] hover:text-[#f5c84c] whitespace-nowrap cursor-pointer"
          >
            {Math.round((soundEnabled ? soundVolume : 0) * 100)}%
          </button>
          {open && (
            <div className="absolute right-0 top-12 z-50 w-48 rounded-xl border border-[#d4af37]/35 bg-[#0c1425] p-3.5 shadow-2xl">
              <div className="mb-2 flex items-center justify-between text-xs text-[#e8d9b5]">
                <span>Volume</span>
                <span className="font-mono tabular-nums">{Math.round(soundVolume * 100)}%</span>
              </div>
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={soundEnabled ? soundVolume : 0}
                onChange={(e) => {
                  const val = parseFloat(e.target.value);
                  soundEngine.unlock();
                  setSoundPrefs(val > 0, val);
                }}
                className="w-full accent-[#f5c84c] cursor-pointer"
              />
            </div>
          )}
        </>
      )}
    </div>
  );
}

export function ReconnectionBanner({ status }: { status: string }) {
  if (status === 'connected' || status === 'disconnected') return null;
  return (
    <div
      role="status"
      className="fixed left-1/2 top-[calc(4.5rem+env(safe-area-inset-top,0px))] z-40 flex max-w-[calc(100vw-1.5rem)] -translate-x-1/2 items-center gap-2 rounded-lg border border-[#f5c84c]/50 bg-[#1a1305]/95 px-3.5 py-2 text-xs font-medium text-[#fde68a] shadow-2xl"
    >
      <WifiOff className="h-4 w-4 text-[#f5c84c]" />
      <span>{status === 'connecting' ? 'Connecting to royal table…' : 'Reconnecting… your seat and score are preserved.'}</span>
    </div>
  );
}

export function LeaveGameDialog({
  open,
  onStay,
  onLeave,
  busy = false,
}: {
  open: boolean;
  onStay: () => void;
  onLeave: () => void;
  busy?: boolean;
}) {
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/75 p-4">
      <div className="max-h-[90vh] w-full max-w-md overflow-y-auto rounded-2xl border border-[#d4af37]/40 bg-[#0b1324] p-5 sm:p-6 shadow-2xl">
        <div className="mb-3 flex items-center gap-3 text-[#f87171]">
          <AlertTriangle className="h-5 w-5 shrink-0" />
          <h3 className="font-royal text-lg font-bold text-[#fff6dc]">Leave Match?</h3>
        </div>
        <p className="mb-6 text-sm leading-relaxed text-[#cbb98a]">
          Are you sure you want to leave this match? Your completed round history will be preserved,
          but you will exit the active table.
        </p>
        <div className="flex flex-col-reverse gap-2.5 sm:flex-row sm:justify-end">
          <RoyalButton variant="ghost" onClick={onStay} disabled={busy}>
            Stay in Game
          </RoyalButton>
          <RoyalButton variant="crimson" onClick={onLeave} loading={busy}>
            Leave Game
          </RoyalButton>
        </div>
      </div>
    </div>
  );
}

export class ErrorBoundary extends Component<
  { children: React.ReactNode },
  { hasError: boolean; message: string }
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error) {
    return { hasError: true, message: error.message || 'An unexpected error occurred.' };
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="flex min-h-screen items-center justify-center bg-[#060b16] p-6 text-center text-[#f5ecd6]">
          <div className="max-w-md rounded-2xl border border-[#d4af37]/40 bg-[#0c1425] p-8">
            <h2 className="font-royal mb-2 text-2xl font-bold text-[#f5c84c]">Something Went Wrong</h2>
            <p className="mb-6 text-sm text-[#cbb98a]">{this.state.message}</p>
            <RoyalButton onClick={() => window.location.reload()}>Reload Page</RoyalButton>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
