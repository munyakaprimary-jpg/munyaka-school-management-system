/**
 * Mobile / Teacher Authentication Service — LAN backend retired.
 *
 * Teacher authentication against a local LAN Express backend
 * (`POST /api/login`) has been removed. Staff sign-in is handled
 * locally by AuthContext against the staff registry, and data sync
 * runs over Firestore (`Pull` / `Sync (N)`) plus the Teacher QR /
 * `.json` Sync Packages for zero-internet offline backup.
 *
 * This module is kept as a thin compatibility shim so existing imports
 * (`teacherLogin`, `checkServerHealth`, `getLoginServerUrl`,
 * `isCapacitorNative`) keep working. `teacherLogin` now always fails
 * soft with a clear message directing users to the normal sign-in —
 * the Login page no longer calls it on its primary path.
 */

import { getApiBaseUrl } from '@/lib/apiBase';

// ─── Types ───────────────────────────────────────────────────────────────────

export interface TeacherUser {
  id: string;
  name: string;
  email?: string;
  phone?: string;
  role: string;
  staff_id?: string;
  tsc_number?: string;
  tscNumber?: string;
  staffId?: string;
  status?: string;
}

export interface LoginSuccess {
  success: true;
  token: string;
  user: TeacherUser;
}

export interface LoginFailure {
  success: false;
  error: string;
  /** Maps HTTP status to typed code for differentiated UI messages */
  code: 'INVALID_CREDENTIALS' | 'NETWORK_ERROR' | 'SERVER_ERROR' | 'ROLE_NOT_ALLOWED' | 'UNKNOWN';
  /** The raw server URL that was attempted (useful for diagnostics) */
  attemptedUrl?: string | null;
}

export type LoginResult = LoginSuccess | LoginFailure;

// ─── Environment detection ────────────────────────────────────────────────────

/**
 * Detects whether the app is running inside the native Capacitor Android WebView.
 */
export const isCapacitorNative = (): boolean => {
  if (typeof window === 'undefined') return false;

  // Primary: Capacitor runtime injects a `Capacitor` object on native platforms
  if ((window as any).Capacitor?.platform === 'android') return true;

  // Secondary: UA string check (useful in WebView when Capacitor object
  // hasn't been injected yet or is stripped in some build configurations)
  const ua = (window.navigator.userAgent || '').toLowerCase();
  if (ua.includes('capacitor') || ua.includes('android')) return true;

  // Tertiary: detect the Android WebView custom scheme
  if (window.location.protocol === 'android-webview:') return true;

  return false;
};

/**
 * Returns the effective API base URL for legacy callers.
 * LAN localStorage keys are retired and ignored; only an explicit
 * build-time `VITE_API_URL` override (via `getApiBaseUrl`) applies.
 */
export const getLoginServerUrl = (): string | null => {
  if (typeof window === 'undefined') return null;
  return getApiBaseUrl();
};

// ─── Core login function ──────────────────────────────────────────────────────

/**
 * LAN-backend teacher login is retired. Staff sign-in now happens
 * locally via AuthContext against the staff registry. This shim always
 * fails soft with guidance so any legacy caller degrades gracefully
 * instead of attempting a network call to a LAN server.
 */
export async function teacherLogin(
  _identifier: string,
  _password: string
): Promise<LoginResult> {
  return {
    success: false,
    error: 'LAN server sign-in has been retired. Please sign in with your staff credentials — data syncs via Firestore or Teacher Sync Packages.',
    code: 'NETWORK_ERROR',
    attemptedUrl: null,
  };
}

// ─── Convenience: check if the LAN server is reachable ─────────────────────

/**
 * LAN health checks are retired. Always reports unreachable with a
 * clear explanation so legacy callers (e.g. the Login page mount
 * check) stay silent in client-only mode.
 */
export async function checkServerHealth(): Promise<{
  reachable: boolean;
  latencyMs?: number;
  serverVersion?: string;
  error?: string;
}> {
  return {
    reachable: false,
    error: 'Health check disabled (offline / client-only mode)',
  };
}
