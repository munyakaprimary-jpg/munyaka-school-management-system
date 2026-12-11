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
 *  1. `probeFirestoreConnection()` — a two-stage pre-flight diagnostic:
 *     a. A DIRECT REST `fetch` against the Firestore REST API
 *        (`GET /v1/projects/{projectId}/databases/(default)/documents/system_settings?key={apiKey}`,
 *        8s `AbortController` timeout) that bypasses the SDK entirely
 *        and reports the exact HTTP status/reason (403 rules, 404 bad
 *        project/database, network unreachable, …) instead of a generic
 *        "transport is stalled" timeout.
 *     b. Only if REST succeeds (200), the SDK write probe (15s budget)
 *        writes + reads back a tiny `_sync_ping` document under
 *        `schools/{schoolId}/settings/_sync_ping` and resolves with the
 *        exact Firebase error code (`permission-denied`, `unavailable`,
 *        `resource-exhausted`, `invalid-argument`, …).
 *     Universal Sync can then fail fast with the precise root cause
 *     instead of hanging in the SDK's offline queue.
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

import { db, firebaseConfig } from '@/config/firebase';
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

/** REST diagnostic budget — a direct fetch either answers fast or the network is unreachable. */
export const FIRESTORE_REST_PROBE_TIMEOUT_MS = 8000;
/** SDK write-probe budget (only runs after REST succeeds) — fail fast instead of hanging 120s/module. */
export const FIRESTORE_PROBE_TIMEOUT_MS = 15000;
/** @deprecated Kept for compatibility — the SDK probe now uses 15s. */
export const FIRESTORE_SDK_PROBE_TIMEOUT_MS = FIRESTORE_PROBE_TIMEOUT_MS;

export interface FirestoreProbeResult {
  ok: boolean;
  /** Bare Firebase error code, e.g. 'permission-denied', or 'http-403' for REST failures. */
  code: string;
  message: string;
  latencyMs: number;
  /** Which stage produced the result: 'rest' (direct fetch) or 'sdk' (SDK write probe). */
  stage?: 'rest' | 'sdk';
  /** HTTP status from the REST diagnostic, when applicable. */
  httpStatus?: number;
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
    // ── REST diagnostic codes (direct fetch, SDK bypassed) ─────────────
    case 'http-403':
      return 'The direct REST check was blocked — deploy the version-controlled firestore.rules (firebase deploy --only firestore:rules) so branding docs are publicly readable, and confirm the API key is unrestricted for this project in Google Cloud Console.';
    case 'http-404':
      return 'Project/database not found — confirm projectId "munyaka-school-portal" in src/config/firebase.ts and that a Firestore (default) database exists in the Firebase console.';
    case 'http-400':
      return 'Bad request — confirm apiKey/projectId/appId in src/config/firebase.ts are the values from the Firebase console (Project settings → Your apps → Web app).';
    case 'http-401':
      return 'API key rejected — confirm the apiKey in src/config/firebase.ts matches the Firebase console web app config.';
    case 'http-429':
      return 'Rate limited by Google — wait a minute and retry.';
    // ── SDK probe codes ────────────────────────────────────────────────
    case 'permission-denied':
      return 'Firestore rules rejected the write — deploy the version-controlled firestore.rules (firebase deploy --only firestore:rules) and confirm you are signed in.';
    case 'unavailable':
      return 'Firestore is unreachable — check the internet connection, then use “Reset Local Firestore Cache” below if writes keep hanging.';
    case 'resource-exhausted':
      return 'Firestore quota/rate limit reached — wait a minute and retry; the sync now commits in smaller batches.';
    case 'invalid-argument':
      return 'A payload was rejected as invalid (or the Firebase config is incomplete) — payloads are sanitized before every write; use “Reset Local Firestore Cache” to clear any poisoned queued mutation.';
    case 'deadline-exceeded':
      return 'The connection check timed out — if the REST diagnostic also timed out, the network/DNS/proxy is blocking Google APIs; if REST passed, the SDK transport is stalled — use “Reset Local Firestore Cache / Clear Pending Sync Queue” below, then retry.';
    case 'unauthenticated':
      return 'No authenticated session — sign in again (the app signs in anonymously on startup) and retry.';
    default:
      if (code.startsWith('http-')) {
        return 'Google returned an unexpected HTTP status — see the exact status in System Messages below.';
      }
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
 * Stage 1 — direct REST diagnostic. A plain `fetch` against the
 * Firestore REST API, completely bypassing the SDK's transport and
 * offline queue, so a stalled SDK can never mask the real cause.
 *
 * `GET /v1/projects/{projectId}/databases/(default)/documents/system_settings?key={apiKey}`
 *   - 200 → project exists, database exists, network + DNS fine.
 *   - 403 → Firestore Security Rules blocked the (unauthenticated) read,
 *           or the API key is restricted/invalid for this project.
 *   - 404 → invalid projectId, or the (default) database was never created.
 *   - 400 → malformed request (usually a bad/empty apiKey or projectId).
 *   - fetch throws / AbortError → network unreachable, DNS/proxy block,
 *           or the 8s timeout fired.
 *
 * Resolves (never rejects) with `{ ok, code, message, httpStatus? }`.
 */
export async function probeFirestoreRest(
  timeoutMs: number = FIRESTORE_REST_PROBE_TIMEOUT_MS,
): Promise<FirestoreProbeResult> {
  const startedAt = Date.now();
  const projectId = String(firebaseConfig?.projectId || '').trim();
  const apiKey = String(firebaseConfig?.apiKey || '').trim();
  if (!projectId || !apiKey) {
    return {
      ok: false,
      code: 'invalid-argument',
      stage: 'rest',
      message:
        `Firebase config incomplete — projectId="${projectId || '(empty)'}" apiKey="${apiKey ? 'set' : '(empty)'}". ` +
        `Check src/config/firebase.ts.`,
      latencyMs: Date.now() - startedAt,
    };
  }
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return {
      ok: false,
      code: 'unavailable',
      stage: 'rest',
      message: 'Browser is offline (navigator.onLine === false) — network unreachable.',
      latencyMs: Date.now() - startedAt,
    };
  }

  const url =
    `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}` +
    `/databases/(default)/documents/system_settings?key=${encodeURIComponent(apiKey)}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
      cache: 'no-store',
    });
    clearTimeout(timer);
    const latencyMs = Date.now() - startedAt;
    if (res.ok) {
      return {
        ok: true,
        code: 'ok',
        stage: 'rest',
        httpStatus: res.status,
        message: `REST diagnostic OK (HTTP ${res.status}) — project "${projectId}" reachable.`,
        latencyMs,
      };
    }
    // Non-2xx: surface the exact status + Google's reason string.
    let detail = '';
    try {
      const body: any = await res.json();
      detail = String(body?.error?.message || body?.error?.status || '').trim();
    } catch {
      /* non-JSON error body — status text below still identifies the cause */
    }
    const reason =
      res.status === 403
        ? 'Firestore Security Rules blocked access (or the API key is restricted/invalid for this project)'
        : res.status === 404
          ? 'Invalid projectId or the (default) Firestore database has not been created'
          : res.status === 400
            ? 'Bad request — check projectId/apiKey in src/config/firebase.ts'
            : res.status === 401
              ? 'Unauthenticated — API key rejected'
              : res.status >= 500
                ? 'Google Firestore server error — retry shortly'
                : 'Unexpected HTTP response';
    return {
      ok: false,
      code: `http-${res.status}`,
      stage: 'rest',
      httpStatus: res.status,
      message: `HTTP ${res.status}: ${reason}${detail ? ` — ${detail}` : ''} (${res.statusText || 'no status text'}).`,
      latencyMs,
    };
  } catch (err: any) {
    clearTimeout(timer);
    const aborted = err?.name === 'AbortError';
    return {
      ok: false,
      code: aborted ? 'deadline-exceeded' : 'unavailable',
      stage: 'rest',
      message: aborted
        ? `REST diagnostic timed out after ${Math.round(timeoutMs / 1000)}s — network unreachable (DNS/proxy/firewall may be blocking firestore.googleapis.com).`
        : `Network unreachable — direct REST fetch to firestore.googleapis.com failed (${String(err?.message || err || 'unknown error')}). Check internet/DNS/proxy.`,
      latencyMs: Date.now() - startedAt,
    };
  }
}

/**
 * Two-stage pre-flight diagnostic (resolves, never rejects):
 *  1. Direct REST fetch (8s) — reports the exact HTTP status/reason.
 *  2. Only if REST succeeds (200): the SDK write probe (15s budget)
 *     writes + reads back a tiny `_sync_ping` doc and resolves with the
 *     exact Firebase error code.
 * This replaces the old blind 5s SDK probe, which could only ever say
 * "transport is stalled" because a hung SDK write never resolves.
 */
export async function probeFirestoreConnection(
  timeoutMs: number = FIRESTORE_PROBE_TIMEOUT_MS,
): Promise<FirestoreProbeResult> {
  const startedAt = Date.now();

  // ── Stage 1: direct REST diagnostic (bypasses the SDK entirely) ──────
  const rest = await probeFirestoreRest();
  if (!rest.ok) {
    return { ...rest, latencyMs: Date.now() - startedAt };
  }

  // ── Stage 2: SDK write probe (REST proved the network/project OK) ────
  const schoolId = getActiveSchoolId();
  const pingRef = doc(db, 'schools', schoolId, 'settings', '_sync_ping');
  try {
    const payload = sanitizeDocument(
      { ping: true, probedAt: new Date().toISOString() },
      `schools/${schoolId}/settings/_sync_ping`,
    );
    await withTimeout(setDoc(pingRef, payload, { merge: true }), timeoutMs, 'Firestore write probe');
    await withTimeout(getDocFromServer(pingRef), timeoutMs, 'Firestore read probe');
    // Best-effort cleanup so the probe doc never accumulates.
    deleteDoc(pingRef).catch(() => {});
    return {
      ok: true,
      code: 'ok',
      stage: 'sdk',
      httpStatus: rest.httpStatus,
      message: `Firestore reachable (REST ${rest.httpStatus ?? 200} OK, SDK write+read OK in ${Date.now() - startedAt}ms).`,
      latencyMs: Date.now() - startedAt,
    };
  } catch (err: any) {
    const code = firestoreErrorCode(err);
    return {
      ok: false,
      code,
      stage: 'sdk',
      httpStatus: rest.httpStatus,
      message:
        `REST diagnostic passed (HTTP ${rest.httpStatus ?? 200}) but the SDK write probe failed (${code}): ` +
        `${String(err?.message || err || code)}. The SDK transport/queue is stalled while the network is fine — ` +
        `use “Reset Local Firestore Cache / Clear Pending Sync Queue” below, then retry.`,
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
 * we delete every database whose name starts with `firestore/` plus the
 * `firebaseLocalStorageDb` database so the reset works regardless of
 * project/app naming. Cloud data and localStorage school data are
 * unaffected.
 */
async function deleteFirestoreIndexedDbDatabases(): Promise<number> {
  if (typeof indexedDB === 'undefined' || typeof indexedDB.databases !== 'function') return 0;
  let names: string[] = [];
  try {
    const dbs = await indexedDB.databases();
    names = (dbs || []).map((d) => d.name).filter((n): n is string => typeof n === 'string' && (n.startsWith('firestore/') || n === 'firebaseLocalStorageDb'));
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
