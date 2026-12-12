import React, { useState } from 'react';
import { Crown, Shield, Users, Zap } from 'lucide-react';
import { ROYAL_ASSETS, ROLE_ACCENTS } from '../lib/assets';
import { ROLE_LABELS, ROLE_POINTS, ROLE_SUBTITLES, type RoleKey } from '../../shared/gameTypes';
import { RoleArtwork, RoyalButton } from '../components/RoyalPrimitives';

const ROLE_ORDER: RoleKey[] = ['RAJA', 'RANI', 'POLICE', 'CHOR', 'MANTRI', 'SHIPAYI'];

export function LandingPage({
  onGetStarted,
  onSignIn,
  onJoinClick,
}: {
  onGetStarted: () => void;
  onSignIn: () => void;
  onJoinClick: () => void;
}) {
  const [backdropError, setBackdropError] = useState(false);

  return (
    <div className="min-h-[calc(100vh-4rem)] bg-[#060b16]">
      {/* Hero Section with full royal table backdrop */}
      <section className="relative overflow-hidden border-b border-[#d4af37]/20">
        {!backdropError && (
          <img
            src={ROYAL_ASSETS.tableBackdrop}
            alt="Royal velvet card table backdrop"
            referrerPolicy="no-referrer"
            onError={() => setBackdropError(true)}
            className="pointer-events-none absolute inset-0 h-full w-full object-cover opacity-55"
          />
        )}
        <div className="pointer-events-none absolute inset-0 bg-gradient-to-b from-[#060b16]/80 via-[#060b16]/55 to-[#060b16]" />

        <div className="relative mx-auto grid max-w-6xl grid-cols-1 items-center gap-12 px-4 py-16 sm:px-6 lg:grid-cols-12 lg:py-24">
          {/* Left copy column */}
          <div className="lg:col-span-6">
            <p className="mb-3 text-xs font-medium tracking-[0.2em] text-[#f5c84c] uppercase">
              Private Real-Time Multiplayer
            </p>
            <h1 className="font-royal text-4xl font-bold leading-[1.1] tracking-wide text-[#fff6dc] sm:text-5xl lg:text-[3.5rem]">
              Raja Rani Chor Police
            </h1>
            <p className="mt-5 max-w-xl text-base leading-relaxed text-[#cbb98a]">
              Create a private royal table for 4, 5, or 6 friends, invite them with one secure link,
              draw hidden role cards against a live 15-second clock, and catch the Chor in real time.
            </p>

            <div className="mt-8 flex flex-wrap items-center gap-3">
              <RoyalButton size="lg" onClick={onGetStarted}>
                Create Royal Account
              </RoyalButton>
              <RoyalButton variant="ghost" size="lg" onClick={onSignIn}>
                Sign In
              </RoyalButton>
            </div>

            <div className="mt-6 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[#a8966b]">
              <span>4–6 Players</span>
              <span aria-hidden="true">·</span>
              <span>Private Invite Links</span>
              <span aria-hidden="true">·</span>
              <span>Live Scoreboard</span>
              <span aria-hidden="true">·</span>
              <button
                type="button"
                onClick={onJoinClick}
                className="text-[#f5c84c] underline-offset-4 hover:underline cursor-pointer"
              >
                Have an invite code?
              </button>
            </div>
          </div>

          {/* Right fanned card showcase */}
          <div className="lg:col-span-6">
            <div className="relative mx-auto flex h-[340px] max-w-[460px] items-center justify-center sm:h-[380px]">
              {(['CHOR', 'POLICE', 'RANI', 'RAJA'] as RoleKey[]).map((role, idx) => {
                const offsets = [
                  { rot: '-16deg', tx: '-96px', ty: '18px', z: 10 },
                  { rot: '-5deg', tx: '-34px', ty: '4px', z: 20 },
                  { rot: '6deg', tx: '30px', ty: '4px', z: 30 },
                  { rot: '16deg', tx: '92px', ty: '16px', z: 40 },
                ][idx];
                const accent = ROLE_ACCENTS[role];
                return (
                  <div
                    key={role}
                    style={{
                      transform: `translateX(${offsets.tx}) translateY(${offsets.ty}) rotate(${offsets.rot})`,
                      zIndex: offsets.z,
                    }}
                    className={`absolute aspect-[3/4] w-36 overflow-hidden rounded-xl border-2 ${accent.border} bg-[#0b1324] shadow-[0_18px_40px_rgba(0,0,0,0.65)] transition-transform duration-300 hover:-translate-y-4 sm:w-44`}
                  >
                    <RoleArtwork role={role} alt={ROLE_LABELS[role]} />
                    <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-[#060b16] via-[#060b16]/85 to-transparent p-2.5 text-center">
                      <div className={`font-royal text-sm font-bold ${accent.text}`}>
                        {ROLE_LABELS[role]}
                      </div>
                      <div className="font-mono text-[11px] font-semibold text-[#f5c84c] tabular-nums">
                        {ROLE_POINTS[role]} pts
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </section>

      {/* How to Play */}
      <section id="rules" className="scroll-mt-16 mx-auto max-w-6xl px-4 py-16 sm:px-6">
        <div className="mb-10 max-w-xl">
          <h2 className="font-royal text-2xl font-bold text-[#f5c84c] sm:text-3xl">
            How a Round Unfolds
          </h2>
          <p className="mt-2 text-sm text-[#cbb98a]">
            Every round runs on a server-controlled clock with strictly hidden role assignments.
          </p>
        </div>

        <div className="grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-4">
          {[
            {
              icon: Users,
              title: '01. Gather the Court',
              body: 'Host creates a private room for 4, 5, or 6 players and configures total rounds (default 100).',
            },
            {
              icon: Zap,
              title: '02. 15-Second Draw',
              body: 'Each player claims one sealed card atomically. Unpicked seats receive an automatic random draw.',
            },
            {
              icon: Crown,
              title: '03. Raja & Police Reveal',
              body: 'Raja commands "Police! Police! Chor ko pakdo!" and Police answers "Ji Maharaj!" to begin the hunt.',
            },
            {
              icon: Shield,
              title: '04. Catch the Chor',
              body: 'Correct guess keeps all scores intact. Wrong guess swaps Police (500) and Chor (0) points only.',
            },
          ].map((step) => (
            <div
              key={step.title}
              className="rounded-xl border border-[#d4af37]/20 bg-[#0c1425] p-6"
            >
              <step.icon className="mb-4 h-5 w-5 text-[#f5c84c]" />
              <h3 className="font-royal text-base font-bold text-[#fff6dc]">{step.title}</h3>
              <p className="mt-2 text-sm leading-relaxed text-[#cbb98a]">{step.body}</p>
            </div>
          ))}
        </div>
      </section>

      {/* Role Points Reference */}
      <section id="roles" className="scroll-mt-16 border-t border-[#d4af37]/15 bg-[#09101f]/70">
        <div className="mx-auto max-w-6xl px-4 py-16 sm:px-6">
          <div className="mb-10 flex flex-wrap items-end justify-between gap-4">
            <div>
              <h2 className="font-royal text-2xl font-bold text-[#f5c84c] sm:text-3xl">
                Royal Roles & Points
              </h2>
              <p className="mt-2 text-sm text-[#cbb98a]">
                Mantri joins automatically at 5 players · Shipayi joins automatically at 6 players.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-6">
            {ROLE_ORDER.map((role) => {
              const accent = ROLE_ACCENTS[role];
              return (
                <div
                  key={role}
                  className={`overflow-hidden rounded-xl border ${accent.border}/50 bg-[#0b1324]`}
                >
                  <div className="aspect-[3/4] w-full overflow-hidden">
                    <RoleArtwork role={role} alt={ROLE_LABELS[role]} />
                  </div>
                  <div className="p-3 text-center">
                    <div className={`font-royal text-sm font-bold ${accent.text}`}>
                      {ROLE_LABELS[role]}
                    </div>
                    <div className="mt-0.5 text-[11px] text-[#a8966b] truncate">
                      {ROLE_SUBTITLES[role]}
                    </div>
                    <div className="mt-1 font-mono text-xs font-semibold text-[#f5c84c] tabular-nums">
                      +{ROLE_POINTS[role]} pts
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </section>

      {/* Quiet Footer */}
      <footer className="border-t border-[#d4af37]/15 bg-[#060b16] py-8 text-center text-xs text-[#8a7c5a]">
        <p>Raja Rani Chor Police · Private Real-Time Multiplayer Card Game</p>
      </footer>
    </div>
  );
}
