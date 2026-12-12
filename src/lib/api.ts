let activeToken: string | null = null;
let activeAuthProvider: 'firebase' | 'session' | null = null;

const rawApiBase = (import.meta.env.VITE_API_URL as string | undefined)?.trim() || '';
const API_BASE_URL = rawApiBase.replace(/\/+$/, '');

export function getApiBaseUrl(): string {
  return API_BASE_URL;
}

export function setApiAuth(token: string | null, provider: 'firebase' | 'session' | null) {
  activeToken = token;
  activeAuthProvider = provider;
}

export function getApiAuth() {
  return { token: activeToken, provider: activeAuthProvider };
}

export async function apiRequest<T>(
  path: string,
  options: RequestInit = {}
): Promise<T> {
  const headers = new Headers(options.headers || {});
  if (!headers.has('Content-Type') && options.body) {
    headers.set('Content-Type', 'application/json');
  }
  if (activeToken) {
    headers.set('Authorization', `Bearer ${activeToken}`);
  }
  if (activeAuthProvider) {
    headers.set('X-Auth-Provider', activeAuthProvider);
  }

  const url = /^https?:\/\//i.test(path) ? path : `${API_BASE_URL}${path}`;
  const response = await fetch(url, {
    ...options,
    headers,
  });

  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message =
      (data && typeof data.error === 'string' && data.error) ||
      `Request failed (${response.status})`;
    throw new Error(message);
  }
  return data as T;
}
