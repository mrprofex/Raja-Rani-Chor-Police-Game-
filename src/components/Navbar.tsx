import React, { useState } from 'react';
import { Menu, X } from 'lucide-react';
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
  const [menuOpen, setMenuOpen] = useState(false);

  const handleNav = (target: AppRoute) => {
    setMenuOpen(false);
    onNavigate(target);
  };

  const handleLogoutClick = () => {
    setMenuOpen(false);
    onLogout();
  };

  return (
    <header className="sticky top-0 z-50 w-full border-b border-[#d4af37]/25 bg-[#060b16] pt-[env(safe-area-inset-top,0px)] shadow-[0_6px_24px_rgba(0,0,0,0.45)]">
      <div className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-2 pl-[max(0.75rem,env(safe-area-inset-left,0px))] pr-[max(0.75rem,env(safe-area-inset-right,0px))] sm:gap-6 sm:px-6">
        {/* Zone 1: Brand wordmark (shrinks safely on narrow phones without pushing actions off screen) */}
        <button
          type="button"
          onClick={() => handleNav(user ? 'dashboard' : 'landing')}
          className="flex min-w-0 flex-1 items-center gap-1.5 text-left sm:flex-initial sm:gap-2.5 cursor-pointer"
          aria-label="Raja Rani Chor Police Home"
        >
          <BrandCrownIcon className="h-5 w-5 shrink-0 sm:h-6 sm:w-6" />
          <span className="font-royal truncate text-[13px] font-bold tracking-wide text-[#f5c84c] min-[400px]:text-sm sm:text-lg">
            Raja Rani Chor Police
          </span>
        </button>

        {/* Zone 2: Desktop single-line navigation links */}
        {user ? (
          <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-[#cbb98a]">
            <button
              type="button"
              onClick={() => handleNav('dashboard')}
              className={`whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                route === 'dashboard' ? 'text-[#f5c84c]' : 'hover:text-[#fff6dc]'
              }`}
            >
              Dashboard
            </button>
            <button
              type="button"
              onClick={() => handleNav('create')}
              className={`whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                route === 'create' ? 'text-[#f5c84c]' : 'hover:text-[#fff6dc]'
              }`}
            >
              Create Room
            </button>
            <button
              type="button"
              onClick={() => handleNav('join')}
              className={`whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                route === 'join' ? 'text-[#f5c84c]' : 'hover:text-[#fff6dc]'
              }`}
            >
              Join Game
            </button>
            <button
              type="button"
              onClick={() => handleNav('history')}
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
              onClick={() => handleNav('profile')}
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
              onClick={() => handleNav('login')}
              className="hover:text-[#fff6dc] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              Sign In
            </button>
          </nav>
        )}

        {/* Zone 3: Primary action + compact audio + mobile hamburger menu */}
        <div className="flex shrink-0 items-center gap-1.5 sm:gap-2.5">
          <SoundController compact />
          {user ? (
            <RoyalButton
              variant="ghost"
              size="sm"
              className="!min-h-[36px] !px-2.5 text-xs sm:!px-3.5"
              onClick={handleLogoutClick}
            >
              Logout
            </RoyalButton>
          ) : (
            <RoyalButton
              size="sm"
              className="!min-h-[36px] !px-2.5 text-xs sm:!px-3.5"
              onClick={() => handleNav('register')}
            >
              Play Now
            </RoyalButton>
          )}
          <button
            type="button"
            onClick={() => setMenuOpen((v) => !v)}
            aria-label={menuOpen ? 'Close menu' : 'Open navigation menu'}
            aria-expanded={menuOpen}
            className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-[#d4af37]/30 bg-[#0d1629] text-[#f5c84c] transition-colors hover:border-[#f5c84c] md:hidden cursor-pointer"
          >
            {menuOpen ? <X className="h-4 w-4" /> : <Menu className="h-4 w-4" />}
          </button>
        </div>
      </div>

      {/* Responsive Mobile Navigation Drawer */}
      {menuOpen && (
        <nav
          aria-label="Mobile navigation"
          className="border-t border-[#d4af37]/20 bg-[#080f1e] px-4 py-3 shadow-xl md:hidden"
        >
          {user ? (
            <div className="grid grid-cols-1 gap-1 text-sm font-medium text-[#e8d9b5]">
              {[
                { key: 'dashboard' as AppRoute, label: 'Dashboard' },
                { key: 'create' as AppRoute, label: 'Create Room' },
                { key: 'join' as AppRoute, label: 'Join Game' },
                { key: 'history' as AppRoute, label: 'Match History' },
                { key: 'profile' as AppRoute, label: 'Profile' },
              ].map((item) => {
                const active =
                  route === item.key || (item.key === 'history' && route === 'match-detail');
                return (
                  <button
                    key={item.key}
                    type="button"
                    onClick={() => handleNav(item.key)}
                    className={`w-full rounded-lg px-3 py-2.5 text-left transition-colors cursor-pointer ${
                      active
                        ? 'bg-[#f5c84c]/15 text-[#f5c84c]'
                        : 'hover:bg-white/[0.04] hover:text-[#fff6dc]'
                    }`}
                  >
                    {item.label}
                  </button>
                );
              })}
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-1 text-sm font-medium text-[#e8d9b5]">
              <a
                href="#rules"
                onClick={() => setMenuOpen(false)}
                className="w-full rounded-lg px-3 py-2.5 text-left hover:bg-white/[0.04] hover:text-[#fff6dc]"
              >
                Rules
              </a>
              <a
                href="#roles"
                onClick={() => setMenuOpen(false)}
                className="w-full rounded-lg px-3 py-2.5 text-left hover:bg-white/[0.04] hover:text-[#fff6dc]"
              >
                Roles
              </a>
              <button
                type="button"
                onClick={() => handleNav('login')}
                className="w-full rounded-lg px-3 py-2.5 text-left hover:bg-white/[0.04] hover:text-[#fff6dc] cursor-pointer"
              >
                Sign In
              </button>
              <button
                type="button"
                onClick={() => handleNav('join')}
                className="w-full rounded-lg px-3 py-2.5 text-left text-[#f5c84c] hover:bg-white/[0.04] cursor-pointer"
              >
                Have an Invite Code?
              </button>
            </div>
          )}
        </nav>
      )}
    </header>
  );
}
