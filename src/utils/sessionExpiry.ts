/**
 * Session expiry — strict auth gate helpers.
 *
 * Every authenticated session persisted under `munyaka_session` carries
 * timing metadata stamped at login:
 *   - `issuedAt`     — when the session was created (ms epoch)
 *   - `lastActiveAt` — last observed user activity (ms epoch, throttled)
 *   - `expiresAt`    — absolute expiry (ms epoch) or null when the
 *                      configured idle timeout is Disabled / Off
 *
 * A session is only valid when it has a role AND is not expired:
 *   - `expiresAt` in the past            → expired
 *   - idle longer than the configured
 *     timeout since `lastActiveAt`       → expired (covers the app being
 *                                          closed / device asleep / tab
 *                                          hidden past the threshold)
 *   - no timing metadata at all (legacy
 *     sessions written by older builds)  → expired — the user must sign
 *                                          in again with their access code
 *
 * Clearing a session removes ONLY session/auth keys. Offline school data
 * (`learners`, `staff`, `posters`, `deletedTombstones`,
 * `lastSyncedHashes`, sync queues, settings, …) is NEVER touched here.
 */

/** localStorage key holding the configured idle timeout (minutes). */
export const IDLE_AUTO_LOGOUT_KEY = "munyaka_idle_auto_logout_minutes";

/** System-settings blob key (Settings page persists the full settings here). */
const SYSTEM_SETTINGS_KEY = "munyaka_system_settings";

/** Default idle timeout when nothing has been configured yet. */
const DEFAULT_IDLE_MINUTES = 15;

/** Window event dispatched whenever a session is cleared due to expiry. */
export const SESSION_EXPIRED_EVENT = "munyaka_session_expired";

/**
 * Every localStorage key that carries authentication/session state.
 * Clearing a session removes exactly these keys — never school data.
 */
export const SESSION_STORAGE_KEYS: readonly string[] = [
  "munyaka_session",
  "munyaka_auth_user",
  "munyaka_current_user",
  "munyaka_current_staff",
  "munyaka_admin_session",
  "munyaka_auth_state",
  "munyaka_user",
  "isAuthenticated",
  "userRole",
  "user_role",
  "saved_password",
  "munyaka_saved_password",
  "munyaka_remembered_user",
  "munyaka_rbac_permissions",
  "munyaka_staff_class_overrides",
  "jamlyan_operator_session",
  "munyaka_current_student_session",
  "munyaka_student_logged_in",
  "munyaka_portal_user",
  "active_learner",
];

/** Timing metadata stamped onto every session user object. */
export interface SessionTiming {
  issuedAt?: number;
  lastActiveAt?: number;
  expiresAt?: number | null;
}

/**
 * Resolve the configured idle timeout in minutes.
 *
 * Preference order:
 *  1. The dedicated `munyaka_idle_auto_logout_minutes` key written by
 *     "Save All Changes" in System Settings.
 *  2. `idleAutoLogoutMinutes` inside the `munyaka_system_settings` blob.
 *  3. The sensible default (15 minutes).
 *
 * Returns 0 when idle auto-logout is Disabled / Off.
 */
export const readIdleTimeoutMinutes = (): number => {
  if (typeof window === "undefined") return DEFAULT_IDLE_MINUTES;
  try {
    const direct = window.localStorage.getItem(IDLE_AUTO_LOGOUT_KEY);
    if (direct !== null && direct !== undefined && direct !== "") {
      const parsed = parseInt(direct, 10);
      if (!Number.isNaN(parsed)) return parsed;
    }

    for (const storageKey of [SYSTEM_SETTINGS_KEY, "munyaka_system_settings", "school_profile"]) {
      const blob = window.localStorage.getItem(storageKey);
      if (blob) {
        const parsed = JSON.parse(blob);
        const value = parsed?.idleAutoLogoutMinutes;
        if (typeof value === "number" && !Number.isNaN(value)) {
          return value;
        }
      }
    }
  } catch {
    /* storage may be unavailable — fall through to the default */
  }
  return DEFAULT_IDLE_MINUTES;
};

const toFiniteNumber = (value: unknown): number | null => {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
};

/**
 * Stamp fresh timing metadata onto a session user at login time.
 * Returns a new object — the input is never mutated.
 */
export const stampSession = <T extends Record<string, unknown>>(user: T): T & SessionTiming => {
  const now = Date.now();
  const idleMinutes = readIdleTimeoutMinutes();
  return {
    ...user,
    issuedAt: now,
    lastActiveAt: now,
    expiresAt: idleMinutes > 0 ? now + idleMinutes * 60 * 1000 : null,
  };
};

/**
 * True when a session user object represents an active, non-expired
 * authenticated session. Legacy sessions without any timing metadata
 * are treated as expired so opening/reopening the app via a link can
 * never land directly on a previously visited protected page.
 */
export const isSessionValid = (
  user: Record<string, unknown> | null | undefined,
  now: number = Date.now(),
): boolean => {
  if (!user || typeof user !== "object") return false;
  if (!String((user as any).role || "").trim()) return false;

  const expiresAt = toFiniteNumber((user as any).expiresAt);
  if (expiresAt !== null && now >= expiresAt) return false;

  const lastActiveAt = toFiniteNumber((user as any).lastActiveAt);
  const issuedAt = toFiniteNumber((user as any).issuedAt);

  // Legacy session (written before timing metadata existed): expired.
  if (lastActiveAt === null && issuedAt === null && expiresAt === null) return false;

  const idleMinutes = readIdleTimeoutMinutes();
  if (idleMinutes > 0) {
    const lastSeen = lastActiveAt ?? issuedAt;
    if (lastSeen !== null && now - lastSeen >= idleMinutes * 60 * 1000) return false;
  }

  return true;
};

/** Throttle window for `lastActiveAt` refreshes (ms). */
const ACTIVITY_TOUCH_THROTTLE_MS = 30_000;

/**
 * Refresh `lastActiveAt` (and `expiresAt`) on the persisted session after
 * user activity. Throttled so activity events don't rewrite storage on
 * every keystroke. Returns the updated session user, or null when there
 * is no valid session to touch.
 */
export const touchSessionActivity = (): Record<string, unknown> | null => {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem("munyaka_session");
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!isSessionValid(parsed)) return null;

    const now = Date.now();
    const lastActiveAt = toFiniteNumber(parsed.lastActiveAt) ?? toFiniteNumber(parsed.issuedAt) ?? 0;
    if (now - lastActiveAt < ACTIVITY_TOUCH_THROTTLE_MS) return parsed;

    const idleMinutes = readIdleTimeoutMinutes();
    const updated = {
      ...parsed,
      lastActiveAt: now,
      expiresAt: idleMinutes > 0 ? now + idleMinutes * 60 * 1000 : null,
    };
    window.localStorage.setItem("munyaka_session", JSON.stringify(updated));
    return updated;
  } catch {
    return null;
  }
};

/**
 * Clear every session/auth key. Offline school data collections are
 * deliberately left untouched.
 */
export const clearSessionKeys = (): void => {
  if (typeof window === "undefined") return;
  try {
    for (const key of SESSION_STORAGE_KEYS) {
      window.localStorage.removeItem(key);
    }
  } catch {
    /* storage may be unavailable in private mode — best effort */
  }
};

/**
 * Expire the current session: clear all session keys and notify the app
 * (AuthContext listens for this event and resets React auth state so no
 * protected route can render the previous screen).
 */
export const expireSession = (): void => {
  clearSessionKeys();
  try {
    window.dispatchEvent(new Event(SESSION_EXPIRED_EVENT));
  } catch {
    /* non-fatal */
  }
};

/**
 * Read and validate the persisted session from localStorage.
 * Returns the session user when valid, otherwise null (and clears any
 * stale/expired session keys so a later load cannot resurrect them).
 */
export const readValidStoredSession = (): Record<string, unknown> | null => {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem("munyaka_session");
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Record<string, unknown> | null;
    if (parsed && typeof parsed === "object" && isSessionValid(parsed)) {
      return parsed;
    }
    // Stale, malformed, or expired session — clear it so the app lands
    // on the login screen instead of a previously visited page.
    expireSession();
    return null;
  } catch {
    expireSession();
    return null;
  }
};
