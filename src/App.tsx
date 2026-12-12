import React, { useCallback, useEffect, useState } from 'react';
import { AuthProvider, useAuth } from './context/AuthContext';
import { SocketProvider, useSocket } from './context/SocketContext';
import { ErrorBoundary, ReconnectionBanner } from './components/RoyalPrimitives';
import { Navbar, type AppRoute } from './components/Navbar';
import { LandingPage } from './pages/LandingPage';
import { ForgotPasswordPage, LoginPage, RegisterPage } from './pages/AuthPages';
import {
  DashboardPage,
  MatchDetailsPage,
  MatchHistoryPage,
  ProfilePage,
} from './pages/DashboardPages';
import { CreateRoomPage, JoinRoomPage, WaitingLobbyPage } from './pages/RoomPages';
import { GameTablePage } from './pages/GameTablePage';
import { apiRequest } from './lib/api';
import type { PublicGameState, PublicRoomState, RoleKey } from '../shared/gameTypes';

function parseLocationPath(): { route: AppRoute; param?: string } {
  const path = window.location.pathname;
  if (path.startsWith('/join/')) {
    const rawToken = path.slice('/join/'.length);
    try {
      return { route: 'join', param: decodeURIComponent(rawToken) };
    } catch {
      return { route: 'join', param: rawToken };
    }
  }
  if (path.startsWith('/lobby/')) {
    return { route: 'lobby', param: path.slice('/lobby/'.length) };
  }
  if (path.startsWith('/game/')) {
    return { route: 'game', param: path.slice('/game/'.length) };
  }
  if (path.startsWith('/matches/')) {
    return { route: 'match-detail', param: path.slice('/matches/'.length) };
  }
  switch (path) {
    case '/login':
      return { route: 'login' };
    case '/register':
      return { route: 'register' };
    case '/forgot-password':
      return { route: 'forgot' };
    case '/dashboard':
      return { route: 'dashboard' };
    case '/create':
      return { route: 'create' };
    case '/join':
      return { route: 'join' };
    case '/history':
      return { route: 'history' };
    case '/profile':
      return { route: 'profile' };
    default:
      return { route: 'landing' };
  }
}

function buildUrlPath(route: AppRoute, param?: string): string {
  switch (route) {
    case 'login':
      return '/login';
    case 'register':
      return '/register';
    case 'forgot':
      return '/forgot-password';
    case 'dashboard':
      return '/dashboard';
    case 'create':
      return '/create';
    case 'join':
      return param ? `/join/${encodeURIComponent(param)}` : '/join';
    case 'lobby':
      return param ? `/lobby/${param}` : '/dashboard';
    case 'game':
      return param ? `/game/${param}` : '/dashboard';
    case 'history':
      return '/history';
    case 'match-detail':
      return param ? `/matches/${param}` : '/history';
    case 'profile':
      return '/profile';
    default:
      return '/';
  }
}

function RoyalAppInner() {
  const { user, authReady, logout } = useAuth();
  const { socket, connectionStatus, emitAck } = useSocket();

  const initial = parseLocationPath();
  const [route, setRoute] = useState<AppRoute>(initial.route);
  const [routeParam, setRouteParam] = useState<string | undefined>(initial.param);
  const [pendingInviteToken, setPendingInviteToken] = useState<string | undefined>(
    initial.route === 'join' ? initial.param : undefined
  );

  const [activeRoom, setActiveRoom] = useState<PublicRoomState | null>(null);
  const [activeGame, setActiveGame] = useState<PublicGameState | null>(null);
  const [activeMatchId, setActiveMatchId] = useState<string | undefined>(
    initial.route === 'match-detail' ? initial.param : undefined
  );
  const [toast, setToast] = useState<string | null>(null);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 3800);
  }, []);

  const navigate = useCallback((nextRoute: AppRoute, param?: string) => {
    setRoute(nextRoute);
    setRouteParam(param);
    if (nextRoute === 'join' && param) setPendingInviteToken(param);
    if (nextRoute === 'match-detail' && param) setActiveMatchId(param);
    const targetPath = buildUrlPath(nextRoute, param);
    if (window.location.pathname !== targetPath) {
      window.history.pushState({ route: nextRoute, param }, '', targetPath);
    }
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, []);

  // Safe browser back/forward handling — never removes a player from a match
  useEffect(() => {
    const onPopState = () => {
      const parsed = parseLocationPath();
      setRoute(parsed.route);
      setRouteParam(parsed.param);
      if (parsed.route === 'match-detail' && parsed.param) setActiveMatchId(parsed.param);
      if (parsed.route === 'join' && parsed.param) setPendingInviteToken(parsed.param);
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  // Redirect authenticated users off auth/landing pages when appropriate
  useEffect(() => {
    if (!authReady) return;
    if (user && (route === 'login' || route === 'register' || route === 'forgot')) {
      if (pendingInviteToken) {
        navigate('join', pendingInviteToken);
      } else {
        navigate('dashboard');
      }
    }
  }, [authReady, user, route, pendingInviteToken, navigate]);

  // Restore room/match state on direct link or page refresh
  useEffect(() => {
    if (!user) return;
    if ((route === 'lobby' || route === 'game') && routeParam) {
      const needFetch =
        (route === 'lobby' && (!activeRoom || activeRoom.id !== routeParam)) ||
        (route === 'game' && (!activeGame || activeGame.roomId !== routeParam));
      if (!needFetch) return;
      apiRequest<{ room: PublicRoomState; game: PublicGameState | null }>(
        `/api/rooms/${routeParam}/state`
      )
        .then((res) => {
          setActiveRoom(res.room);
          if (res.game) {
            setActiveGame(res.game);
            if (route === 'lobby' && res.game.status === 'IN_PROGRESS') {
              navigate('game', res.room.id);
            }
          }
        })
        .catch((err) => {
          showToast((err as Error).message);
          navigate('dashboard');
        });
    }
  }, [user, route, routeParam, activeRoom, activeGame, navigate, showToast]);

  // Real-time Socket.IO event wiring & reconnection recovery
  useEffect(() => {
    if (!socket) return;

    const handleRoomUpdated = (room: PublicRoomState) => {
      setActiveRoom(room);
      if (room.roomStatus === 'CANCELLED') {
        showToast('This room was cancelled by the host.');
        setActiveRoom(null);
        setActiveGame(null);
        navigate('dashboard');
      }
    };

    const handleHostChanged = (payload: { hostName: string; reason: string }) => {
      if (payload.reason === 'disconnected') {
        showToast(`${payload.hostName} is now the host (previous host disconnected).`);
      } else {
        showToast(`${payload.hostName} is now the room host.`);
      }
    };

    const handleGameStateRestored = (gameState: PublicGameState) => {
      setActiveGame(gameState);
      if (route === 'lobby' && gameState.status === 'IN_PROGRESS') {
        navigate('game', gameState.roomId);
      }
    };

    const handlePrivateRole = (payload: {
      matchId: string;
      role: RoleKey;
      slotIndex: number;
      autoAssigned: boolean;
    }) => {
      setActiveGame((prev) => {
        if (!prev || prev.matchId !== payload.matchId) return prev;
        return {
          ...prev,
          myRole: payload.role,
          myCardSlot: payload.slotIndex,
          myAutoAssigned: payload.autoAssigned,
          cardSlots: prev.cardSlots.map((slot) =>
            slot.slotIndex === payload.slotIndex
              ? { ...slot, revealedRole: payload.role, autoAssigned: payload.autoAssigned }
              : slot
          ),
        };
      });
    };

    const handleReconnectSync = () => {
      const targetRoomId = activeGame?.roomId || activeRoom?.id || routeParam;
      if (targetRoomId && (route === 'lobby' || route === 'game')) {
        emitAck<{ ok: boolean; room: PublicRoomState; game: PublicGameState | null }>(
          'game:request-state',
          { roomId: targetRoomId }
        )
          .then((res) => {
            if (res.room) setActiveRoom(res.room);
            if (res.game) setActiveGame(res.game);
          })
          .catch(() => {});
      }
    };

    socket.on('room:updated', handleRoomUpdated);
    socket.on('room:host-changed', handleHostChanged);
    socket.on('game:state-restored', handleGameStateRestored);
    socket.on('game:private-role', handlePrivateRole);
    socket.on('connect', handleReconnectSync);

    return () => {
      socket.off('room:updated', handleRoomUpdated);
      socket.off('room:host-changed', handleHostChanged);
      socket.off('game:state-restored', handleGameStateRestored);
      socket.off('game:private-role', handlePrivateRole);
      socket.off('connect', handleReconnectSync);
    };
  }, [socket, route, routeParam, activeRoom?.id, activeGame?.roomId, emitAck, navigate, showToast]);

  const handleOpenRoom = useCallback(
    (room: PublicRoomState, game?: PublicGameState | null) => {
      setActiveRoom(room);
      if (game) {
        setActiveGame(game);
        navigate('game', room.id);
      } else if (room.activeMatchId) {
        navigate('game', room.id);
      } else {
        setActiveGame(null);
        navigate('lobby', room.id);
      }
    },
    [navigate]
  );

  const handleLogout = async () => {
    await logout();
    setActiveRoom(null);
    setActiveGame(null);
    navigate('landing');
  };

  if (!authReady) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#060b16] text-[#f5c84c]">
        <div className="h-8 w-8 animate-spin rounded-full border-2 border-[#f5c84c] border-t-transparent" />
      </div>
    );
  }

  const protectedRoutes: AppRoute[] = [
    'dashboard',
    'create',
    'lobby',
    'game',
    'history',
    'match-detail',
    'profile',
  ];

  // Gate protected routes cleanly to Login
  const effectiveRoute: AppRoute =
    !user && protectedRoutes.includes(route) ? 'login' : route;

  const isGameTable = effectiveRoute === 'game' && activeGame !== null;

  return (
    <div className="min-h-screen w-full overflow-x-clip bg-[#060b16] text-[#f5ecd6]">
      {!isGameTable && (
        <Navbar
          route={effectiveRoute}
          user={user}
          onNavigate={(r) => navigate(r)}
          onLogout={handleLogout}
        />
      )}

      {user && <ReconnectionBanner status={connectionStatus} />}

      {toast && (
        <div className="fixed bottom-[max(1.25rem,env(safe-area-inset-bottom,0px))] left-1/2 z-[70] max-w-[calc(100vw-2rem)] -translate-x-1/2 rounded-xl border border-[#f5c84c]/45 bg-[#0d1629]/95 px-4 py-2.5 text-center text-xs font-medium text-[#fde68a] shadow-2xl">
          {toast}
        </div>
      )}

      {effectiveRoute === 'landing' && (
        <LandingPage
          onGetStarted={() => navigate(user ? 'dashboard' : 'register')}
          onSignIn={() => navigate(user ? 'dashboard' : 'login')}
          onJoinClick={() => navigate(user ? 'join' : 'login')}
        />
      )}

      {effectiveRoute === 'login' && (
        <LoginPage
          onNavigate={(r) => navigate(r)}
          onSuccess={() => {
            if (pendingInviteToken) navigate('join', pendingInviteToken);
            else navigate('dashboard');
          }}
        />
      )}

      {effectiveRoute === 'register' && (
        <RegisterPage
          onNavigate={(r) => navigate(r)}
          onSuccess={() => {
            if (pendingInviteToken) navigate('join', pendingInviteToken);
            else navigate('dashboard');
          }}
        />
      )}

      {effectiveRoute === 'forgot' && <ForgotPasswordPage onNavigate={(r) => navigate(r)} />}

      {effectiveRoute === 'dashboard' && user && (
        <DashboardPage
          onNavigate={(r) => navigate(r)}
          onOpenRoom={(room) => handleOpenRoom(room)}
          onViewMatch={(matchId) => navigate('match-detail', matchId)}
        />
      )}

      {effectiveRoute === 'create' && user && (
        <CreateRoomPage
          onBack={() => navigate('dashboard')}
          onCreated={(room) => handleOpenRoom(room)}
        />
      )}

      {effectiveRoute === 'join' && (
        <JoinRoomPage
          initialToken={pendingInviteToken}
          onBack={() => navigate(user ? 'dashboard' : 'landing')}
          onJoined={(room, game) => {
            setPendingInviteToken(undefined);
            handleOpenRoom(room, game);
          }}
        />
      )}

      {effectiveRoute === 'lobby' && user && activeRoom && (
        <WaitingLobbyPage
          room={activeRoom}
          onRoomChange={setActiveRoom}
          onGameStarted={(game) => {
            setActiveGame(game);
            navigate('game', game.roomId);
          }}
          onExitToDashboard={() => {
            setActiveRoom(null);
            setActiveGame(null);
            navigate('dashboard');
          }}
        />
      )}

      {effectiveRoute === 'game' && user && activeGame && (
        <GameTablePage
          game={activeGame}
          onGameChange={setActiveGame}
          onExitToDashboard={() => {
            setActiveRoom(null);
            setActiveGame(null);
            navigate('dashboard');
          }}
          onViewMatchDetails={(matchId) => {
            setActiveGame(null);
            navigate('match-detail', matchId);
          }}
        />
      )}

      {effectiveRoute === 'history' && user && (
        <MatchHistoryPage
          onBack={() => navigate('dashboard')}
          onViewMatch={(matchId) => navigate('match-detail', matchId)}
        />
      )}

      {effectiveRoute === 'match-detail' && user && activeMatchId && (
        <MatchDetailsPage
          matchId={activeMatchId}
          onBack={() => navigate('history')}
        />
      )}

      {effectiveRoute === 'profile' && user && (
        <ProfilePage onBack={() => navigate('dashboard')} />
      )}
    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <AuthProvider>
        <SocketProvider>
          <RoyalAppInner />
        </SocketProvider>
      </AuthProvider>
    </ErrorBoundary>
  );
}
