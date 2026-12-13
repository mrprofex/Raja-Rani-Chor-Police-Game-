import { describe, expect, it, afterEach, beforeEach } from 'vitest';
import { io as createIOClient } from 'socket.io-client';
import http from 'node:http';
import { AddressInfo } from 'node:net';
import server from '../api/socket.ts';

describe('Socket.IO Server Integration', () => {
  let testServer: http.Server;
  let port: number;
  let ioClient: ReturnType<typeof createIOClient> | null = null;

  beforeEach(async () => {
    return new Promise<void>((resolve, reject) => {
      testServer = server as http.Server;
      testServer.listen(0, () => {
        const addr = testServer.address() as AddressInfo;
        port = addr.port;
        resolve();
      });
      testServer.on('error', reject);
    });
  });

  afterEach(async () => {
    if (ioClient) {
      ioClient.disconnect();
      ioClient = null;
    }
    return new Promise<void>((resolve) => {
      testServer.close(() => resolve());
    });
  });

  it('exports an http.Server instance', () => {
    expect(server).toBeInstanceOf(http.Server);
  });

  it('rejects unauthenticated Socket.IO connections', async () => {
    await new Promise<void>((resolve, reject) => {
      ioClient = createIOClient(`http://localhost:${port}`, {
        path: '/api/socket',
        transports: ['polling', 'websocket'],
        reconnection: false,
        auth: {},
        timeout: 5000,
      });

      ioClient.on('connect_error', (err) => {
        expect(err.message).toContain('Unauthorized');
        resolve();
      });

      ioClient.on('connect', () => {
        reject(new Error('Unauthenticated connection should be rejected'));
      });
    });
  });

  it('rejects Socket.IO connections with invalid auth token', async () => {
    await new Promise<void>((resolve, reject) => {
      ioClient = createIOClient(`http://localhost:${port}`, {
        path: '/api/socket',
        transports: ['polling', 'websocket'],
        reconnection: false,
        auth: { token: 'invalid-token', authType: 'session' },
        timeout: 5000,
      });

      ioClient.on('connect_error', (err) => {
        expect(err.message).toContain('Unauthorized');
        resolve();
      });

      ioClient.on('connect', () => {
        reject(new Error('Invalid token connection should be rejected'));
      });
    });
  });
});
