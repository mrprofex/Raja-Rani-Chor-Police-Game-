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

  const contentType = response.headers.get('content-type') || '';
  const isJson = contentType.includes('application/json');
  const data = isJson ? await response.json().catch(() => ({})) : {};

  if (!response.ok || (path.startsWith('/api/') && !isJson)) {
    const misconfigured =
      path.startsWith('/api/') &&
      !API_BASE_URL &&
      (response.status === 405 || contentType.includes('text/html'));
    const message = misconfigured
      ? 'API endpoint is not responding with JSON. Confirm Vercel Functions routing for /api/* is deployed and DATABASE_URL is configured.'
      : (data && typeof data.error === 'string' && data.error) ||
        `Request failed (${response.status})`;
    throw new Error(message);
  }
  return data as T;
}
