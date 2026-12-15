/**
 * singletonListener.ts — Module-level singleton guard for lightweight
 * Firestore listeners.
 *
 * Enforces at most ONE `onSnapshot` listener per document path per
 * browser tab, with guaranteed `unsubscribe()` cleanup. This is the
 * ONLY sanctioned way to retain a continuous listener (e.g. for
 * `settings/general` or a sync-version document) after the migration
 * away from unbounded per-component `onSnapshot` subscriptions.
 *
 * Guarantees:
 *  • At most 1 underlying listener per path, ever (module-level guard).
 *  • Reference-counted: the listener attaches on first subscriber and
 *    detaches when the last subscriber leaves.
 *  • Guaranteed cleanup: `unsubscribe()` is always called on detach.
 *  • Snapshots are cached and replayed to late subscribers so a
 *    freshly mounted component renders instantly without a fresh read.
 */

import { db } from '@/config/firebase';
import { doc, onSnapshot } from 'firebase/firestore';
import type { DocumentReference } from 'firebase/firestore';

interface SingletonEntry {
  unsubscribe: (() => void) | null;
  subscribers: Set<(data: Record<string, any> | null) => void>;
  errorSubscribers: Set<(err: any) => void>;
  lastData: Record<string, any> | null;
  hasSnapshot: boolean;
}

/** Module-level registry — one entry per document path. */
const registry = new Map<string, SingletonEntry>();

function getEntry(path: string): SingletonEntry {
  let entry = registry.get(path);
  if (!entry) {
    entry = {
      unsubscribe: null,
      subscribers: new Set(),
      errorSubscribers: new Set(),
      lastData: null,
      hasSnapshot: false,
    };
    registry.set(path, entry);
  }
  return entry;
}

/**
 * Subscribe to a single Firestore document through the singleton guard.
 * At most ONE underlying `onSnapshot` listener exists per path per tab.
 *
 * @param ref - Document reference to listen to
 * @param onUpdate - Called with document data (or null if doc doesn't exist)
 * @param onError - Called on listener errors
 * @returns Unsubscribe function (guaranteed cleanup)
 */
export function subscribeSingletonDoc(
  ref: DocumentReference,
  onUpdate: (data: Record<string, any> | null) => void,
  onError?: (err: any) => void,
): () => void {
  const path = ref.path;
  const entry = getEntry(path);
  entry.subscribers.add(onUpdate);
  if (onError) entry.errorSubscribers.add(onError);

  // Attach the underlying listener ONLY if none exists (singleton guard).
  if (!entry.unsubscribe) {
    try {
      entry.unsubscribe = onSnapshot(
        ref,
        (snap) => {
          const data = snap.exists() ? (snap.data() as Record<string, any>) : null;
          entry.lastData = data;
          entry.hasSnapshot = true;
          for (const cb of Array.from(entry.subscribers)) {
            try {
              cb(data);
            } catch {
              /* one bad subscriber must not starve the others */
            }
          }
        },
        (err) => {
          for (const cb of Array.from(entry.errorSubscribers)) {
            try {
              cb(err);
            } catch {
              /* ignore */
            }
          }
        },
      );
    } catch {
      entry.unsubscribe = null;
    }
  }

  // Replay cached snapshot to late subscribers (no fresh read needed).
  if (entry.hasSnapshot) {
    try {
      onUpdate(entry.lastData);
    } catch {
      /* ignore */
    }
  }

  return () => {
    entry.subscribers.delete(onUpdate);
    if (onError) entry.errorSubscribers.delete(onError);
    // Detach when the last subscriber leaves — guaranteed cleanup.
    if (entry.subscribers.size === 0 && entry.unsubscribe) {
      try {
        entry.unsubscribe();
      } catch {
        /* ignore */
      }
      entry.unsubscribe = null;
      entry.lastData = null;
      entry.hasSnapshot = false;
      registry.delete(path);
    }
  };
}

/**
 * Convenience wrapper: subscribe to a document by its Firestore path.
 * The path must have an even number of segments.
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
 */
export function getActiveSingletonCount(): number {
  let count = 0;
  for (const entry of registry.values()) {
    if (entry.unsubscribe) count++;
  }
  return count;
}

/**
 * Force-detach ALL singleton listeners (used on logout / teardown).
 * Guarantees every underlying `onSnapshot` is unsubscribed.
 */
export function detachAllSingletonListeners(): void {
  for (const [path, entry] of registry.entries()) {
    if (entry.unsubscribe) {
      try {
        entry.unsubscribe();
      } catch {
        /* ignore */
      }
      entry.unsubscribe = null;
    }
    entry.subscribers.clear();
    entry.errorSubscribers.clear();
    entry.lastData = null;
    entry.hasSnapshot = false;
    registry.delete(path);
  }
}
