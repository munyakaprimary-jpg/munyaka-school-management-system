import { useState, useEffect, useRef } from 'react';
import { pullDocument, canPull, isQuotaError } from '@/services/centralizedPull';

/**
 * Unified Teacher Portal Lock State Hook
 *
 * Single source of truth: `isTeacherAppLocked` from localStorage.
 * The Teacher Portal Locked screen ONLY triggers when this flag is explicitly true.
 *
 * Reads `system_settings/global_lock` through the centralized pull
 * (`getDoc`, strict 5-minute cooldown) — no continuous listener.
 * A manual "Sync Now" re-reads it via `pullDocumentGoverned`.
 *
 * Debug: console.debug `[LockGuard] isTeacherAppLocked:` and its source
 *   (`localStorage` vs `Firestore`) when evaluating the Teacher Portal route.
 */

export function useTeacherPortalLockState() {
  const [isLocked, setIsLocked] = useState<boolean>(() => {
    try {
      const locked = localStorage.getItem('isTeacherAppLocked') === 'true';
      console.debug(
        `[LockGuard] isTeacherAppLocked: ${locked} (source: localStorage)`
      );
      return locked;
    } catch {
      return false;
    }
  });

  const isLockedRef = useRef(isLocked);
  isLockedRef.current = isLocked;

  useEffect(() => {
    let cancelled = false;

    const applyRemote = (data: Record<string, any> | null) => {
      try {
        const storedLocal = localStorage.getItem('isTeacherAppLocked');

        // If localStorage explicitly says unlocked, keep it unlocked.
        // This is the exact disconnect fix: Firestore must not re-lock
        // after the operator has manually unlocked via Jamlyan Analytics.
        if (storedLocal === 'false') {
          if (isLockedRef.current !== false) {
            setIsLocked(false);
          }
          console.debug(
            `[LockGuard] isTeacherAppLocked: false (source: localStorage — Firestore ignored)`
          );
          return;
        }

        if (data) {
          const firestoreLocked = Boolean(
            data?.isTeacherAppLocked ??
            data?.teacherAppLocked ??
            data?.locked
          );

          if (firestoreLocked) {
            setIsLocked(true);
            localStorage.setItem('isTeacherAppLocked', 'true');
            console.debug(
              `[LockGuard] isTeacherAppLocked: true (source: Firestore)`
            );
          } else {
            setIsLocked(false);
            localStorage.setItem('isTeacherAppLocked', 'false');
            console.debug(
              `[LockGuard] isTeacherAppLocked: false (source: Firestore)`
            );
          }
        }
      } catch (err) {
        console.warn('[LockGuard] Firestore snapshot handler error:', err);
      }
    };

    // Centralized pull (getDoc) governed by the strict 5-minute
    // cooldown — no continuous listener. Quota errors fail silently
    // to the localStorage copy.
    (async () => {
      if (!canPull()) return;
      try {
        const data = await pullDocument('system_settings/global_lock');
        if (!cancelled) applyRemote(data);
      } catch (err: any) {
        if (!isQuotaError(err)) {
          console.warn('[LockGuard] Firestore pull failed:', err);
        }
      }
    })();

    // Sync localStorage changes (storage event fires in OTHER tabs)
    const handleStorage = () => {
      try {
        const locked = localStorage.getItem('isTeacherAppLocked') === 'true';
        if (isLockedRef.current !== locked) {
          setIsLocked(locked);
          console.debug(
            `[LockGuard] isTeacherAppLocked: ${locked} (source: localStorage storage event)`
          );
        }
      } catch {
        // ignore
      }
    };

    window.addEventListener('storage', handleStorage);

    return () => {
      cancelled = true;
      window.removeEventListener('storage', handleStorage);
    };
  }, []);

  return isLocked;
}
