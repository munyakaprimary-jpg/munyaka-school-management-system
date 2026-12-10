/**
 * firestoreTransport.ts — Firestore transport health probe + safe local
 * cache / pending-queue recovery.
 *
 * Why this exists
 * ───────────────
 * When the Firestore WebChannel transport stalls (or a poisoned offline
 * mutation sits in the IndexedDB write queue), EVERY write hangs until
 * the caller's watchdog fires — Universal Sync then reports 27 modules
 * each "timing out after 120s", even tiny ones. That is a transport /
 * queue problem, not a data problem, and retrying module-by-module just
 * burns 27 × 120s.
 *
 * This module provides:
 *  1. `probeFirestoreConnection()` — a 5-second pre-flight health check
 *     that writes + reads back a tiny `_sync_ping` document under
 *     `schools/{schoolId}/settings/_sync_ping`. It resolves with the
 *     exact Firebase error code (`permission-denied`, `unavailable`,
 *     `resource-exhausted`, `invalid-argument`, …) instead of hanging,
 *     so Universal Sync can fail fast with a clear message.
 *  2. `resetLocalFirestoreCache()` — the safe recovery for a stuck
 *     offline write queue: terminates the Firestore client, clears the
 *     Firestore IndexedDB databases (the local cache + pending mutation
 *     queue), and reloads the app so Firestore re-initializes cleanly.
 *     It NEVER touches `localStorage` school data or any cloud data —
 *     the app's localStorage copy remains the source of truth and the
 *     next Universal Sync re-pushes it.
 *  3. `clearPendingSyncQueues()` — clears the app-level localStorage
 *     retry queues (SyncEngine / firestoreSync / granular / universal)
 *     without touching school data keys. Used by the recovery button
 *     alongside the cache reset, and safe to run on its own.
 *
 * The probe document is written with `setDoc(..., { merge: true })` and
 * deleted afterwards (best-effort) so it never accumulates.
 */

import { db } from '@/config/firebase';
import {
  doc,
  setDoc,
  getDocFromServer,
  deleteDoc,
  terminate,
  clearIndexedDbPersistence,
} from 'firebase/firestore';
import { getActiveSchoolId } from '@/services/granularFirestoreSync';
import { sanitizeDocument } from '@/utils/firestoreSanitize';

/** Pre-flight probe budget — fail fast instead of hanging 120s/module. */
export const FIRESTORE_PROBE_TIMEOUT_MS = 5000;

export interface FirestoreProbeResult {
  ok: boolean;
  /** Bare Firebase error code, e.g. 'permission-denied'. */
  code: string;
  message: string;
  latencyMs: number;
}

/** Extract the bare Firebase error code ('firestore/permission-denied' → 'permission-denied'). */
export function firestoreErrorCode(err: any): string {
  const raw = String(err?.code || err?.message || 'unknown');
  const bare = raw.includes('/') ? raw.split('/').pop() || raw : raw;
  return bare.toLowerCase();
}

/** Human-readable hint for the codes Universal Sync surfaces to the user. */
export function firestoreErrorHint(code: string): string {
  switch (code) {
    case 'permission-denied':
      return 'Firestore rules rejected the write — deploy the version-controlled firestore.rules (firebase deploy --only firestore:rules) and confirm you are signed in.';
    case 'unavailable':
      return 'Firestore is unreachable — check the internet connection, then use “Reset Local Firestore Cache” below if writes keep hanging.';
    case 'resource-exhausted':
      return 'Firestore quota/rate limit reached — wait a minute and retry; the sync now commits in smaller batches.';
    case 'invalid-argument':
      return 'A payload was rejected as invalid — payloads are sanitized before every write; use “Reset Local Firestore Cache” to clear any poisoned queued mutation.';
    case 'deadline-exceeded':
      return 'The connection probe timed out — the transport is stalled. Use “Reset Local Firestore Cache / Clear Pending Sync Queue” below, then retry.';
    case 'unauthenticated':
      return 'No authenticated session — sign in again (the app signs in anonymously on startup) and retry.';
    default:
      return 'Check the browser console for the exact Firebase error, or use “Reset Local Firestore Cache” below.';
  }
}

function withTimeout<T>(task: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      const err: any = new Error(`${label} timed out after ${Math.round(timeoutMs / 1000)}s`);
      err.code = 'deadline-exceeded';
      reject(err);
    }, timeoutMs);
    task.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

/**
 * 5-second pre-flight health/write probe. Writes a tiny sanitized
 * `_sync_ping` doc and reads it back from the server. Resolves (never
 * rejects) with `{ ok, code, message, latencyMs }` so callers can show
 * the exact Firebase error code immediately instead of letting 27
 * modules each hang for 120 seconds.
 */
export async function probeFirestoreConnection(
  timeoutMs: number = FIRESTORE_PROBE_TIMEOUT_MS,
): Promise<FirestoreProbeResult> {
  const startedAt = Date.now();
  const schoolId = getActiveSchoolId();
  const pingRef = doc(db, 'schools', schoolId, 'settings', '_sync_ping');
  try {
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      return {
        ok: false,
        code: 'unavailable',
        message: 'Browser is offline (navigator.onLine === false).',
        latencyMs: Date.now() - startedAt,
      };
    }
    const payload = sanitizeDocument(
      { ping: true, probedAt: new Date().toISOString() },
      `schools/${schoolId}/settings/_sync_ping`,
    );
    await withTimeout(setDoc(pingRef, payload, { merge: true }), timeoutMs, 'Firestore write probe');
    await withTimeout(getDocFromServer(pingRef), timeoutMs, 'Firestore read probe');
    // Best-effort cleanup so the probe doc never accumulates.
    deleteDoc(pingRef).catch(() => {});
    return { ok: true, code: 'ok', message: 'Firestore reachable', latencyMs: Date.now() - startedAt };
  } catch (err: any) {
    const code = firestoreErrorCode(err);
    return {
      ok: false,
      code,
      message: String(err?.message || err || code),
      latencyMs: Date.now() - startedAt,
    };
  }
}

/**
 * App-level localStorage retry queues (NOT school data). Clearing these
 * drops stuck/poisoned retry entries; the underlying school records in
 * localStorage are untouched and re-push on the next Universal Sync.
 */
const PENDING_QUEUE_KEYS = [
  'munyaka_offline_pending_mutations', // SyncEngine
  'jamlyan_firestore_sync_queue_v1', // firestoreSync
  'jamlyan_granular_firestore_sync_queue_v3', // granularFirestoreSync
  'jamlyan_universal_sync_queue_v1', // universalFirestoreSync
] as const;

/** Count queued mutations across all app-level retry queues. */
export function countPendingSyncQueueItems(): number {
  let total = 0;
  for (const key of PENDING_QUEUE_KEYS) {
    try {
      const raw = localStorage.getItem(key);
      if (!raw) continue;
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) total += parsed.length;
    } catch {
      /* ignore malformed queue */
    }
  }
  return total;
}

/**
 * Clear every app-level pending-sync retry queue. Returns how many
 * queued mutations were dropped. School data keys in localStorage are
 * never touched — only the four retry-queue keys above.
 */
export function clearPendingSyncQueues(): number {
  let dropped = 0;
  for (const key of PENDING_QUEUE_KEYS) {
    try {
      const raw = localStorage.getItem(key);
      if (raw) {
        try {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed)) dropped += parsed.length;
        } catch {
          dropped += 1;
        }
      }
      localStorage.removeItem(key);
    } catch {
      /* ignore */
    }
  }
  try {
    window.dispatchEvent(new CustomEvent('munyaka:pending-mutations-updated', { detail: { count: 0 } }));
  } catch {
    /* ignore */
  }
  return dropped;
}

/**
 * Delete the Firestore IndexedDB databases (local cache + offline
 * mutation queue). Firestore names its databases
 * `firestore/<projectId>/<appName>` (plus multi-tab leader variants);
 * we delete every database whose name starts with `firestore/` so the
 * reset works regardless of project/app naming. Cloud data and
 * localStorage school data are unaffected.
 */
async function deleteFirestoreIndexedDbDatabases(): Promise<number> {
  if (typeof indexedDB === 'undefined' || typeof indexedDB.databases !== 'function') return 0;
  let names: string[] = [];
  try {
    const dbs = await indexedDB.databases();
    names = (dbs || []).map((d) => d.name).filter((n): n is string => typeof n === 'string' && n.startsWith('firestore/'));
  } catch {
    return 0;
  }
  let deleted = 0;
  await Promise.all(
    names.map(
      (name) =>
        new Promise<void>((resolve) => {
          try {
            const req = indexedDB.deleteDatabase(name);
            req.onsuccess = () => {
              deleted++;
              resolve();
            };
            req.onerror = () => resolve();
            req.onblocked = () => resolve();
          } catch {
            resolve();
          }
        }),
    ),
  );
  return deleted;
}

/**
 * Safe recovery for a stuck Firestore transport / poisoned offline
 * write queue:
 *  1. Clears the app-level pending-sync retry queues (localStorage
 *     queue keys only — school data untouched).
 *  2. Terminates the Firestore client and clears its IndexedDB
 *     persistence (local cache + queued mutations).
 *  3. Reloads the page so Firestore re-initializes with the long-
 *     polling transport and an empty mutation queue.
 *
 * NEVER deletes localStorage school data or any cloud documents.
 * Resolves with a summary; the caller typically reloads immediately
 * after (pass `{ reload: false }` to skip the reload, e.g. in tests).
 */
export async function resetLocalFirestoreCache(
  options: { reload?: boolean } = {},
): Promise<{ clearedQueueItems: number; deletedDatabases: number; reloaded: boolean }> {
  const clearedQueueItems = clearPendingSyncQueues();

  let deletedDatabases = 0;
  try {
    await terminate(db);
  } catch {
    /* already terminated — fine */
  }
  try {
    await clearIndexedDbPersistence(db);
  } catch {
    /* persistence may not be enabled in this context — fall through to raw IDB delete */
  }
  deletedDatabases = await deleteFirestoreIndexedDbDatabases();

  let reloaded = false;
  if (options.reload !== false && typeof window !== 'undefined') {
    reloaded = true;
    window.location.reload();
  }
  return { clearedQueueItems, deletedDatabases, reloaded };
}
