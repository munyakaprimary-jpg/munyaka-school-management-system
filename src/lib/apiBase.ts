/**
 * API base URL resolution — LAN server support retired.
 *
 * The legacy local LAN server (`lan_server_url` / `server_ip` /
 * `munyaka_lan_server_url` in localStorage, plus the LAN Server Config
 * screens) has been removed. Firestore (`Pull` / `Sync (N)`) and the
 * Teacher QR / `.json` Sync Packages are now the official sync and
 * zero-internet offline backup paths.
 *
 * This module is kept as a thin compatibility shim so existing imports
 * (`getApiBaseUrl`, `getApiBase`, `getConfiguredServerUrl`,
 * `notifyServerUrlChanged`, `SERVER_URL_CHANGE_EVENT`) keep working.
 * It NEVER reads the retired LAN keys and NEVER falls back to a
 * hardcoded LAN address — it only honours an explicit build-time
 * `VITE_API_URL` override, otherwise it resolves against the current
 * origin host (loopback → localhost:5000 for local dev only).
 */

export const DEFAULT_PORT = 5000;

const isLoopbackHost = (host: string): boolean =>
  host === 'localhost' ||
  host === '127.0.0.1' ||
  host === '0.0.0.0' ||
  host === '::1';

const stripPort = (host: string): string => {
  const colonIndex = host.indexOf(':');
  return colonIndex === -1 ? host : host.slice(0, colonIndex);
};

const isAlreadyPrefixed = (value: string): boolean => /^https?:\/\//i.test(value);

const ensureProtocol = (value: string): string =>
  isAlreadyPrefixed(value) ? value : `http://${value}`;

const ensurePort = (value: string, port: number): string => {
  try {
    const u = new URL(ensureProtocol(value));
    if (!u.port) {
      u.port = String(port);
      return u.toString().replace(/\/$/, '');
    }
    return u.toString().replace(/\/$/, '');
  } catch {
    return value;
  }
};

/**
 * Returns the API base URL. Only an explicit build-time `VITE_API_URL`
 * override is honoured; retired LAN localStorage keys are ignored.
 */
export const getApiBaseUrl = (): string => {
  const envUrl = (import.meta as any)?.env?.VITE_API_URL as string | undefined;
  if (envUrl && String(envUrl || '').trim()) {
    return ensurePort(String(envUrl || '').trim(), DEFAULT_PORT);
  }

  if (typeof window === 'undefined' || !window.location?.hostname) {
    return `http://localhost:${DEFAULT_PORT}`;
  }

  const host = stripPort(window.location.hostname);
  if (isLoopbackHost(host)) {
    return `http://localhost:${DEFAULT_PORT}`;
  }
  return `http://${host}:${DEFAULT_PORT}`;
};

/**
 * Convenience getter for code paths that need a synchronous base URL.
 * Re-runs `getApiBaseUrl()` lazily on every access.
 */
export const getApiBase = (): string => getApiBaseUrl();

export { isLoopbackHost };

// ─── Server URL change notification (retired LAN compat) ──────────────────────

/**
 * The event name formerly fired when the LAN server URL changed.
 * Kept for import compatibility; nothing dispatches it any more.
 */
export const SERVER_URL_CHANGE_EVENT = 'munyaka:server-url-changed';

/**
 * Read the currently configured server URL. Mirrors `getApiBaseUrl`
 * (LAN localStorage keys are retired and ignored).
 */
export const getConfiguredServerUrl = (): string => getApiBaseUrl();

/**
 * No-op retained for import compatibility. LAN server URL changes no
 * longer exist — Firestore sync needs no runtime URL configuration.
 */
export const notifyServerUrlChanged = (_newUrl: string): void => {
  /* retired — intentionally a no-op */
};
