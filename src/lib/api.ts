/**
 * Central API Client — LAN server support retired.
 *
 * The legacy local LAN server (`admin_server_url` / `lan_server_url` /
 * `server_ip` in localStorage) has been removed. Firestore
 * (`Pull` / `Sync (N)`) and the Teacher QR / `.json` Sync Packages are
 * now the official sync and zero-internet offline backup paths.
 *
 * This module is kept as a thin compatibility shim so existing imports
 * (`api`, `ApiError`, `getApiBaseUrl`, `getApiBase`, `API_BASE_URL`,
 * `isServerConfigured`) keep working. It NEVER reads the retired LAN
 * keys and NEVER falls back to a hardcoded LAN address — it only
 * honours an explicit build-time `VITE_API_URL` override, otherwise it
 * resolves against the current origin host (loopback → localhost:5000
 * for local dev only). Requests still fail soft to the local cache /
 * offline mutation queue exactly as before.
 */

import { toast } from "@/components/ui/use-toast";

const DEFAULT_PORT = 5000;

export class ApiError extends Error {
  status: number;
  body: unknown;
  isOfflineFallback?: boolean;

  constructor(message: string, status: number, body: unknown, isOfflineFallback = false) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.body = body;
    this.isOfflineFallback = isOfflineFallback;
  }
}

const normalizeUrl = (url: string): string => {
  let cleaned = url.trim();
  if (!/^https?:\/\//i.test(cleaned)) {
    cleaned = `http://${cleaned}`;
  }
  if (!/(:\d+)$/.test(cleaned.replace(/\/+$/, ''))) {
    cleaned = `${cleaned.replace(/\/+$/, '')}:${DEFAULT_PORT}`;
  }
  return cleaned.replace(/\/+$/, '');
};

/**
 * Get dynamic API Base URL. Only an explicit build-time `VITE_API_URL`
 * override is honoured; retired LAN localStorage keys are ignored.
 */
export const getApiBaseUrl = (): string => {
  if (typeof window === 'undefined') {
    return `http://localhost:${DEFAULT_PORT}`;
  }

  const envUrl = (import.meta as any)?.env?.VITE_API_URL;
  if (envUrl && String(envUrl).trim()) {
    return normalizeUrl(String(envUrl).trim());
  }

  const hostname = window.location.hostname || 'localhost';
  if (hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '0.0.0.0') {
    return `http://localhost:${DEFAULT_PORT}`;
  }

  return `http://${hostname}:${DEFAULT_PORT}`;
};

/**
 * LAN server configuration is retired — there is nothing to configure.
 * Always returns true so legacy callers never block on a missing LAN URL.
 */
export const isServerConfigured = (): boolean => true;

// Global offline banner trigger flag to prevent toast spamming
let lastOfflineToastTime = 0;
const showOfflineBanner = () => {
  const now = Date.now();
  if (now - lastOfflineToastTime > 10000) { // Max once every 10s
    lastOfflineToastTime = now;
    toast({
      title: "Working Offline",
      description: "Changes saved locally to device storage. Sync will resume when reconnected.",
      className: "bg-amber-50 border-amber-200 text-amber-900 font-medium",
    });
  }
};

/**
 * Core Request wrapper with offline fallback and response interceptors
 */
async function request<T = unknown>(
  path: string,
  options: RequestInit = {}
): Promise<T> {
  const baseUrl = getApiBaseUrl();
  const url = `${baseUrl}${path}`;
  const method = (options.method || 'GET').toUpperCase();

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
    ...(options.headers as Record<string, string> | undefined),
  };

  // Inject Auth Token if present
  try {
    const token = localStorage.getItem('munyaka_auth_token');
    if (token && !headers['Authorization']) {
      headers['Authorization'] = `Bearer ${token}`;
    }
  } catch { /* ignore */ }

  let response: Response;
  try {
    response = await fetch(url, { ...options, headers, signal: options.signal || AbortSignal.timeout(6000) });
  } catch (err: any) {
    // Network error / unreachable / offline fallback
    showOfflineBanner();

    // Attempt offline cache lookup from localStorage
    const cacheKey = `offline_cache_${path.replace(/[^a-zA-Z0-9]/g, '_')}`;
    if (method === 'GET') {
      try {
        const cached = localStorage.getItem(cacheKey);
        if (cached) {
          const parsed = JSON.parse(cached);
          return parsed as T;
        }
      } catch { /* ignore cache read failure */ }
    } else if (method === 'POST' || method === 'PUT') {
      // Queue offline mutation
      try {
        const queueKey = 'offline_mutation_queue';
        const existingQueue = JSON.parse(localStorage.getItem(queueKey) || '[]');
        existingQueue.push({
          path,
          method,
          body: options.body,
          timestamp: Date.now()
        });
        localStorage.setItem(queueKey, JSON.stringify(existingQueue));
      } catch { /* ignore */ }
    }

    throw new ApiError(
      `Working Offline - Server unreachable at ${baseUrl}. Using local cache.`,
      503,
      { offline: true },
      true
    );
  }

  let body: any = null;
  const contentType = response.headers.get('content-type') || '';
  if (contentType.includes('application/json')) {
    body = await response.json().catch(() => null);
  } else {
    body = await response.text().catch(() => null);
  }

  // Cache successful GET responses for offline fallback
  if (response.ok && method === 'GET') {
    try {
      const cacheKey = `offline_cache_${path.replace(/[^a-zA-Z0-9]/g, '_')}`;
      localStorage.setItem(cacheKey, JSON.stringify(body));
    } catch { /* quota exceeded or private mode */ }
  }

  if (!response.ok) {
    const message =
      (body && typeof body === 'object' && (body.error || body.message)) ||
      `Request failed with status ${response.status}`;
    throw new ApiError(String(message), response.status, body);
  }

  return body as T;
}

export const api = {
  get: <T = unknown>(path: string, options?: RequestInit) => request<T>(path, { ...(options || {}), method: 'GET' }),
  post: <T = unknown>(path: string, data?: unknown, options?: RequestInit) =>
    request<T>(path, {
      ...(options || {}),
      method: 'POST',
      body: data === undefined ? undefined : JSON.stringify(data),
    }),
  put: <T = unknown>(path: string, data?: unknown, options?: RequestInit) =>
    request<T>(path, {
      ...(options || {}),
      method: 'PUT',
      body: data === undefined ? undefined : JSON.stringify(data),
    }),
  del: <T = unknown>(path: string, options?: RequestInit) => request<T>(path, { ...(options || {}), method: 'DELETE' }),
};

export const API_BASE_URL: string = getApiBaseUrl();
export const getApiBase = (): string => getApiBaseUrl();
