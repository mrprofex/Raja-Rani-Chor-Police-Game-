import React from 'react';
import { BrandCrownIcon, RoyalButton, SoundController } from './RoyalPrimitives';
import type { PublicUser } from '../../shared/gameTypes';

export type AppRoute =
  | 'landing'
  | 'login'
  | 'register'
  | 'forgot'
  | 'dashboard'
  | 'create'
  | 'join'
  | 'lobby'
  | 'game'
  | 'history'
  | 'match-detail'
  | 'profile';

interface NavbarProps {
  route: AppRoute;
  user: PublicUser | null;
  onNavigate: (route: AppRoute) => void;
  onLogout: () => void;
}

export function Navbar({ route, user, onNavigate, onLogout }: NavbarProps) {
  return (
    <header className="sticky top-0 z-40 w-full border-b border-[#d4af37]/20 bg-[#060b16]/95 backdrop-blur-md">
      <div className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-2 px-3 sm:gap-6 sm:px-6">
        {/* Zone 1: Single-line Brand wordmark */}
        <button
          type="button"
          onClick={() => onNavigate(user ? 'dashboard' : 'landing')}
          className="flex min-w-0 items-center gap-2 text-left sm:gap-2.5 cursor-pointer"
        >
          <BrandCrownIcon className="h-6 w-6 shrink-0" />
          <span className="font-royal truncate text-sm font-bold tracking-wide text-[#f5c84c] sm:text-lg whitespace-nowrap">
            Raja Rani Chor Police
          </span>
        </button>

        {/* Zone 2: Clean single-line typography nav links */}
        {user ? (
          <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-[#cbb98a]">
            <button
              type="button"
              onClick={() => onNavigate('dashboard')}
              className={`whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                route === 'dashboard' ? 'text-[#f5c84c]' : 'hover:text-[#fff6dc]'
              }`}
            >
              Dashboard
            </button>
            <button
              type="button"
              onClick={() => onNavigate('create')}
              className={`whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                route === 'create' ? 'text-[#f5c84c]' : 'hover:text-[#fff6dc]'
              }`}
            >
              Create Room
            </button>
            <button
              type="button"
              onClick={() => onNavigate('join')}
              className={`whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                route === 'join' ? 'text-[#f5c84c]' : 'hover:text-[#fff6dc]'
              }`}
            >
              Join Game
            </button>
            <button
              type="button"
              onClick={() => onNavigate('history')}
              className={`whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                route === 'history' || route === 'match-detail'
                  ? 'text-[#f5c84c]'
                  : 'hover:text-[#fff6dc]'
              }`}
            >
              History
            </button>
            <button
              type="button"
              onClick={() => onNavigate('profile')}
              className={`whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                route === 'profile' ? 'text-[#f5c84c]' : 'hover:text-[#fff6dc]'
              }`}
            >
              Profile
            </button>
          </nav>
        ) : (
          <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-[#cbb98a]">
            <a href="#rules" className="hover:text-[#fff6dc] transition-colors whitespace-nowrap shrink-0">
              Rules
            </a>
            <a href="#roles" className="hover:text-[#fff6dc] transition-colors whitespace-nowrap shrink-0">
              Roles
            </a>
            <button
              type="button"
              onClick={() => onNavigate('login')}
              className="hover:text-[#fff6dc] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              Sign In
            </button>
          </nav>
        )}

        {/* Zone 3: Primary action + compact audio */}
        <div className="flex items-center gap-2.5 shrink-0">
          <SoundController compact />
          {user ? (
            <RoyalButton variant="ghost" size="sm" onClick={onLogout}>
              Logout
            </RoyalButton>
          ) : (
            <RoyalButton size="sm" onClick={() => onNavigate('register')}>
              Play Now
            </RoyalButton>
          )}
        </div>
      </div>
    </header>
  );
}
