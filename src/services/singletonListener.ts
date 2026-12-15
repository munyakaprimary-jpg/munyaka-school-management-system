/**
 * singletonListener.ts — DEPRECATED module-level singleton guard.
 *
 * READ-BUDGET MIGRATION: continuous `onSnapshot` listeners are no
 * longer used anywhere in the app. All remote reads now flow through
 * the centralized pull (`centralizedPull.ts` — `getDoc`/`getDocs`
 * governed by a strict 5-minute cooldown plus a manual "Sync Now").
 * This module is kept ONLY for API compatibility with any legacy
 * import; `subscribeSingletonDoc` now delegates to the governed
 * pull-backed hub in `sharedFirestoreListeners.ts` instead of
 * attaching a continuous listener.
 */

import { db } from '@/config/firebase';
import { doc } from 'firebase/firestore';
import type { DocumentReference } from 'firebase/firestore';
import { subscribeSharedDoc } from '@/services/sharedFirestoreListeners';

/**
 * Subscribe to a single Firestore document.
 *
 * @deprecated Delegates to the centralized-pull-backed hub
 * (`sharedFirestoreListeners.subscribeSharedDoc`) — a governed
 * `getDoc` read under the strict 5-minute cooldown, NOT a continuous
 * `onSnapshot` listener. Kept for API compatibility only.
 *
 * @param ref - Document reference to read
 * @param onUpdate - Called with document data (or null if doc doesn't exist)
 * @param onError - Called on read errors
 * @returns Unsubscribe function (guaranteed cleanup)
 */
export function subscribeSingletonDoc(
  ref: DocumentReference,
  onUpdate: (data: Record<string, any> | null) => void,
  onError?: (err: any) => void,
): () => void {
  return subscribeSharedDoc(ref, onUpdate, onError);
}

/**
 * Convenience wrapper: subscribe to a document by its Firestore path.
 * The path must have an even number of segments.
 *
 * @deprecated See `subscribeSingletonDoc`.
 */
export function subscribeSingletonDocByPath(
  path: string,
  onUpdate: (data: Record<string, any> | null) => void,
  onError?: (err: any) => void,
): () => void {
  return subscribeSingletonDoc(doc(db, path), onUpdate, onError);
}

/**
 * Get the number of active singleton listeners (for diagnostics).
 * Always 0 — continuous listeners were removed in the read-budget
 * migration; reads now flow through the centralized pull.
 */
export function getActiveSingletonCount(): number {
  return 0;
}

/**
 * Force-detach ALL singleton listeners (used on logout / teardown).
 * No-op — there are no continuous listeners to detach after the
 * read-budget migration. Kept for API compatibility.
 */
export function detachAllSingletonListeners(): void {
  // Intentionally empty: no continuous listeners exist.
}
