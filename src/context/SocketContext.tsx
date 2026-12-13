import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { io, type Socket } from 'socket.io-client';
import { useAuth } from './AuthContext';

export type ConnectionStatus = 'disconnected' | 'connecting' | 'connected' | 'reconnecting';

interface AckResponse {
  ok: boolean;
  error?: string;
  [key: string]: unknown;
}

interface SocketContextValue {
  socket: Socket | null;
  connectionStatus: ConnectionStatus;
  emitAck: <T = AckResponse>(event: string, payload?: unknown) => Promise<T>;
}

const SocketContext = createContext<SocketContextValue | null>(null);

export function SocketProvider({ children }: { children: React.ReactNode }) {
  const { authToken, authProvider, user } = useAuth();
  const [socket, setSocket] = useState<Socket | null>(null);
  const [connectionStatus, setConnectionStatus] = useState<ConnectionStatus>('disconnected');
  const socketRef = useRef<Socket | null>(null);

  useEffect(() => {
    if (!authToken || !user) {
      if (socketRef.current) {
        socketRef.current.disconnect();
        socketRef.current = null;
      }
      setSocket(null);
      setConnectionStatus('disconnected');
      return;
    }

    const envSocketUrl = (
      (import.meta.env.VITE_SOCKET_URL as string | undefined)?.trim() ||
      (import.meta.env.VITE_API_URL as string | undefined)?.trim() ||
      ''
    ).replace(/\/+$/, '');
    const socketUrl = envSocketUrl || window.location.origin;

    setConnectionStatus('connecting');
    const s = io(socketUrl, {
      auth: {
        token: authToken,
        authType: authProvider || 'session',
      },
      path: '/api/socket/socket.io',
      transports: ['websocket'],
      withCredentials: true,
      reconnection: true,
      reconnectionAttempts: Infinity,
      reconnectionDelay: 1000,
      reconnectionDelayMax: 5000,
    });

    socketRef.current = s;
    setSocket(s);

    s.on('connect', () => {
      setConnectionStatus('connected');
    });

    s.on('disconnect', () => {
      setConnectionStatus('reconnecting');
    });

    s.io.on('reconnect_attempt', () => {
      setConnectionStatus('reconnecting');
    });

    s.io.on('reconnect', () => {
      setConnectionStatus('connected');
    });

    s.on('connect_error', () => {
      setConnectionStatus('reconnecting');
    });

    return () => {
      s.removeAllListeners();
      s.disconnect();
      socketRef.current = null;
    };
  }, [authToken, authProvider, user?.id]);

  const emitAck = useCallback(
    <T = AckResponse>(event: string, payload?: unknown): Promise<T> => {
      return new Promise<T>((resolve, reject) => {
        const s = socketRef.current;
        if (!s || !s.connected) {
          reject(new Error('Reconnecting to game server. Please try again in a moment.'));
          return;
        }
        s.timeout(10000).emit(event, payload, (err: Error | null, res: AckResponse) => {
          if (err) {
            reject(new Error('Server request timed out. Please try again.'));
            return;
          }
          if (res && res.ok === false) {
            reject(new Error(res.error || 'Action could not be completed.'));
            return;
          }
          resolve(res as T);
        });
      });
    },
    []
  );

  return (
    <SocketContext.Provider value={{ socket, connectionStatus, emitAck }}>
      {children}
    </SocketContext.Provider>
  );
}

export function useSocket() {
  const ctx = useContext(SocketContext);
  if (!ctx) throw new Error('useSocket must be used inside SocketProvider');
  return ctx;
}
