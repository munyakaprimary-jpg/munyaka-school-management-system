"use client";

import { useEffect, useRef } from "react";
import { useNavigate } from "react-router-dom";
import { showWarning } from "@/utils/toast";

/** localStorage key holding the configured idle timeout (minutes). */
export const IDLE_AUTO_LOGOUT_KEY = "munyaka_idle_auto_logout_minutes";

/** System-settings blob key (Settings page persists the full settings here). */
const SYSTEM_SETTINGS_KEY = "munyaka_system_settings";

/** Default idle timeout when nothing has been configured yet. */
const DEFAULT_IDLE_MINUTES = 15;

const ACTIVITY_EVENTS: (keyof DocumentEventMap)[] = [
  "pointerdown",
  "keydown",
  "scroll",
  "touchstart",
  "wheel",
];

/**
 * Read the current authentication state from localStorage without going
 * through React context. We need this because the inactivity hook is
 * called from inside `AuthProvider` itself, which caused the
 * `useAuth must be used within AuthProvider` runtime error: the hook
 * tried to consume the context before the provider's children mounted.
 *
 * Reading directly from the same storage key the provider uses
 * (`munyaka_session`) keeps the two implementations in lockstep and
 * avoids the circular dependency.
 */
const readIsAuthenticated = (): boolean => {
  if (typeof window === "undefined") return false;
  try {
    return !!window.localStorage.getItem("munyaka_session");
  } catch {
    return false;
  }
};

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
const readIdleTimeoutMinutes = (): number => {
  if (typeof window === "undefined") return DEFAULT_IDLE_MINUTES;
  try {
    const direct = window.localStorage.getItem(IDLE_AUTO_LOGOUT_KEY);
    if (direct !== null && direct !== undefined && direct !== '') {
      const parsed = parseInt(direct, 10);
      if (!Number.isNaN(parsed)) return parsed;
    }

    for (const storageKey of [SYSTEM_SETTINGS_KEY, 'munyaka_system_settings', 'school_profile']) {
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

/**
 * useInactivityTimeout
 *
 * Watches for user activity across the document. When the configured
 * idle timeout (System Settings → Security & Auth → Idle Auto-Logout)
 * elapses with no activity, the session is cleared and the user is
 * returned to the Cover page (`/login` with `showCover` state) with a
 * toast explaining the inactivity logout.
 *
 * - The tracker only runs while a user is signed in; it re-reads the
 *   auth flag and the configured timeout on every activity event, so
 *   signing out (or changing the setting) takes effect immediately.
 * - Any monitored activity event (`pointerdown`, `keydown`, `scroll`,
 *   `touchstart`, `wheel`) resets the countdown.
 * - All event listeners and timers are cleaned up on unmount, so there
 *   are no leaks or duplicate timers after a manual logout.
 */
export const useInactivityTimeout = (): void => {
  const navigate = useNavigate();
  const timeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const clearTimer = () => {
      if (timeoutRef.current !== null) {
        clearTimeout(timeoutRef.current);
        timeoutRef.current = null;
      }
    };

    const handleTimeout = () => {
      timeoutRef.current = null;
      // Only perform the logout if the user is still logged in.
      if (!readIsAuthenticated()) return;

      const minutes = readIdleTimeoutMinutes();
      try {
        window.localStorage.removeItem("munyaka_session");
        window.localStorage.removeItem("munyaka_auth_user");
        window.localStorage.removeItem("munyaka_current_user");
      } catch {
        /* storage may be unavailable in private mode — best effort */
      }
      showWarning(
        `You have been logged out due to ${minutes} minute${minutes === 1 ? "" : "s"} of inactivity.`
      );
      // Land on the Cover page (Login renders the cover first when
      // `showCover` navigation state is present).
      navigate("/login", { replace: true, state: { showCover: true } });
    };

    const handleActivity = () => {
      // Never run the tracker while unauthenticated.
      if (!readIsAuthenticated()) {
        clearTimer();
        return;
      }

      const minutes = readIdleTimeoutMinutes();
      // Disabled / Off — no countdown.
      if (minutes <= 0) {
        clearTimer();
        return;
      }

      clearTimer();
      timeoutRef.current = setTimeout(handleTimeout, minutes * 60 * 1000);
    };

    // Initial arm so a session that's already authenticated gets
    // monitored immediately. If the user isn't signed in, we still
    // subscribe to activity events so the next successful login
    // starts the timer on their first interaction.
    handleActivity();

    ACTIVITY_EVENTS.forEach((event) => {
      document.addEventListener(event, handleActivity, { passive: true });
    });

    return () => {
      clearTimer();
      ACTIVITY_EVENTS.forEach((event) => {
        document.removeEventListener(event, handleActivity);
      });
    };
  }, [navigate]);
};

export default useInactivityTimeout;
