"use client";

import { useEffect, useRef } from "react";
import { useNavigate } from "react-router-dom";
import { showWarning } from "@/utils/toast";
import {
  readIdleTimeoutMinutes,
  isSessionValid,
  touchSessionActivity,
  expireSession,
} from "@/utils/sessionExpiry";

/** localStorage key holding the configured idle timeout (minutes). */
export const IDLE_AUTO_LOGOUT_KEY = "munyaka_idle_auto_logout_minutes";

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
    const raw = window.localStorage.getItem("munyaka_session");
    if (!raw) return false;
    // A stored session only counts while it is active and non-expired.
    return isSessionValid(JSON.parse(raw));
  } catch {
    return false;
  }
};

/**
 * The idle-timeout resolver now lives in `utils/sessionExpiry`
 * (`readIdleTimeoutMinutes`) so the strict auth gate and this tracker
 * always agree on the configured threshold.
 */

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
      // Clear every session key (never offline school data) and notify
      // AuthContext via the session-expired event so React auth state
      // resets immediately — no protected route can keep rendering.
      expireSession();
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

      // Record activity on the persisted session (throttled) so the
      // idle window survives reloads and app restarts.
      touchSessionActivity();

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
