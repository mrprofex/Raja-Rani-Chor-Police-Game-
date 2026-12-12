import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { onAuthStateChanged } from 'firebase/auth';
import {
  auth,
  saveSoundPreferencesToFirestore,
  signInWithGooglePopup,
  signOutFirebase,
  syncUserProfileToFirestore,
  testConnection,
} from '../lib/firebase';
import { apiRequest, setApiAuth } from '../lib/api';
import { soundEngine } from '../lib/sound';
import type { PublicUser } from '../../shared/gameTypes';

interface AuthContextValue {
  user: PublicUser | null;
  authToken: string | null;
  authProvider: 'firebase' | 'session' | null;
  authReady: boolean;
  soundEnabled: boolean;
  soundVolume: number;
  loginWithEmail: (email: string, password: string) => Promise<void>;
  registerWithEmail: (displayName: string, email: string, password: string) => Promise<void>;
  loginWithGoogle: () => Promise<void>;
  logout: () => Promise<void>;
  updateProfile: (updates: { displayName?: string; soundEnabled?: boolean; soundVolume?: number }) => Promise<void>;
  setSoundPrefs: (enabled: boolean, volume: number) => void;
  refreshUser: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<PublicUser | null>(null);
  const [authToken, setAuthToken] = useState<string | null>(null);
  const [authProvider, setAuthProvider] = useState<'firebase' | 'session' | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [soundEnabled, setSoundEnabled] = useState(true);
  const [soundVolume, setSoundVolume] = useState(0.65);

  // Sync audio prefs immediately into Web Audio engine
  useEffect(() => {
    soundEngine.configure(soundEnabled, soundVolume);
  }, [soundEnabled, soundVolume]);

  // Verify Firestore connectivity on boot and restore Firebase or session Auth across refreshes
  useEffect(() => {
    const SESSION_STORAGE_KEY = 'rrcp_session_token';
    testConnection().catch(() => {});

    const unsubscribe = onAuthStateChanged(auth, async (fbUser) => {
      if (fbUser) {
        try {
          window.localStorage.removeItem(SESSION_STORAGE_KEY);
          const idToken = await fbUser.getIdToken();
          setApiAuth(idToken, 'firebase');
          const { user: serverUser } = await apiRequest<{ user: PublicUser }>('/api/auth/me');
          setAuthToken(idToken);
          setAuthProvider('firebase');
          setUser(serverUser);
          setSoundEnabled(serverUser.soundEnabled);
          setSoundVolume(serverUser.soundVolume);

          // Mirror user profile into Firestore (non-blocking)
          syncUserProfileToFirestore({
            uid: fbUser.uid,
            displayName: serverUser.displayName,
            email: serverUser.email,
            avatarUrl: serverUser.avatarUrl,
            soundEnabled: serverUser.soundEnabled,
            soundVolume: serverUser.soundVolume,
          }).catch(() => {});
        } catch {
          setApiAuth(null, null);
          setUser(null);
          setAuthToken(null);
          setAuthProvider(null);
        }
        setAuthReady(true);
        return;
      }

      // Restore email/password session token across refresh when no Firebase user is active
      let savedToken: string | null = null;
      try {
        savedToken = window.localStorage.getItem(SESSION_STORAGE_KEY);
      } catch {
        savedToken = null;
      }
      if (savedToken) {
        try {
          setApiAuth(savedToken, 'session');
          const { user: serverUser } = await apiRequest<{ user: PublicUser }>('/api/auth/me');
          setAuthToken(savedToken);
          setAuthProvider('session');
          setUser(serverUser);
          setSoundEnabled(serverUser.soundEnabled);
          setSoundVolume(serverUser.soundVolume);
        } catch {
          try {
            window.localStorage.removeItem(SESSION_STORAGE_KEY);
          } catch {
            // ignore storage errors
          }
          setApiAuth(null, null);
          setUser(null);
          setAuthToken(null);
          setAuthProvider(null);
        }
      }
      setAuthReady(true);
    });

    return () => unsubscribe();
  }, []);

  const refreshUser = useCallback(async () => {
    if (!authToken) return;
    const { user: updated } = await apiRequest<{ user: PublicUser }>('/api/auth/me');
    setUser(updated);
    setSoundEnabled(updated.soundEnabled);
    setSoundVolume(updated.soundVolume);
  }, [authToken]);

  const loginWithEmail = useCallback(async (email: string, password: string) => {
    soundEngine.unlock();
    const res = await apiRequest<{ token: string; user: PublicUser }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    });
    try {
      window.localStorage.setItem('rrcp_session_token', res.token);
    } catch {
      // ignore storage errors
    }
    setApiAuth(res.token, 'session');
    setAuthToken(res.token);
    setAuthProvider('session');
    setUser(res.user);
    setSoundEnabled(res.user.soundEnabled);
    setSoundVolume(res.user.soundVolume);
  }, []);

  const registerWithEmail = useCallback(
    async (displayName: string, email: string, password: string) => {
      soundEngine.unlock();
      const res = await apiRequest<{ token: string; user: PublicUser }>('/api/auth/register', {
        method: 'POST',
        body: JSON.stringify({ displayName, email, password }),
      });
      try {
        window.localStorage.setItem('rrcp_session_token', res.token);
      } catch {
        // ignore storage errors
      }
      setApiAuth(res.token, 'session');
      setAuthToken(res.token);
      setAuthProvider('session');
      setUser(res.user);
      setSoundEnabled(res.user.soundEnabled);
      setSoundVolume(res.user.soundVolume);
    },
    []
  );

  const loginWithGoogle = useCallback(async () => {
    soundEngine.unlock();
    const { user: fbUser, idToken } = await signInWithGooglePopup();
    setApiAuth(idToken, 'firebase');
    const { user: serverUser } = await apiRequest<{ user: PublicUser }>('/api/auth/me');
    setAuthToken(idToken);
    setAuthProvider('firebase');
    setUser(serverUser);
    setSoundEnabled(serverUser.soundEnabled);
    setSoundVolume(serverUser.soundVolume);

    syncUserProfileToFirestore({
      uid: fbUser.uid,
      displayName: serverUser.displayName,
      email: serverUser.email,
      avatarUrl: serverUser.avatarUrl,
      soundEnabled: serverUser.soundEnabled,
      soundVolume: serverUser.soundVolume,
    }).catch(() => {});
  }, []);

  const logout = useCallback(async () => {
    if (authProvider === 'firebase') {
      await signOutFirebase().catch(() => {});
    }
    try {
      window.localStorage.removeItem('rrcp_session_token');
    } catch {
      // ignore storage errors
    }
    setApiAuth(null, null);
    setAuthToken(null);
    setAuthProvider(null);
    setUser(null);
  }, [authProvider]);

  const updateProfile = useCallback(
    async (updates: { displayName?: string; soundEnabled?: boolean; soundVolume?: number }) => {
      const { user: updated } = await apiRequest<{ user: PublicUser }>('/api/auth/profile', {
        method: 'PATCH',
        body: JSON.stringify(updates),
      });
      setUser(updated);
      setSoundEnabled(updated.soundEnabled);
      setSoundVolume(updated.soundVolume);

      if (authProvider === 'firebase' && auth.currentUser) {
        saveSoundPreferencesToFirestore(
          auth.currentUser.uid,
          updated.soundEnabled,
          updated.soundVolume
        ).catch(() => {});
      }
    },
    [authProvider]
  );

  const setSoundPrefs = useCallback(
    (enabled: boolean, volume: number) => {
      const clamped = Math.min(1, Math.max(0, volume));
      setSoundEnabled(enabled);
      setSoundVolume(clamped);
      soundEngine.configure(enabled, clamped);
      if (user) {
        apiRequest('/api/auth/profile', {
          method: 'PATCH',
          body: JSON.stringify({ soundEnabled: enabled, soundVolume: clamped }),
        }).catch(() => {});
        if (authProvider === 'firebase' && auth.currentUser) {
          saveSoundPreferencesToFirestore(auth.currentUser.uid, enabled, clamped).catch(() => {});
        }
      }
    },
    [user, authProvider]
  );

  return (
    <AuthContext.Provider
      value={{
        user,
        authToken,
        authProvider,
        authReady,
        soundEnabled,
        soundVolume,
        loginWithEmail,
        registerWithEmail,
        loginWithGoogle,
        logout,
        updateProfile,
        setSoundPrefs,
        refreshUser,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
