/**
 * centralizedPull.ts — Single centralized manual/on-demand pull service.
 *
 * Replaces ALL continuous `onSnapshot` collection listeners with a
 * governed `getDocs`/`getDoc` pull that respects a strict 5-minute
 * cooldown (`lastPullTimestamp` in localStorage). This eliminates the
 * listener explosion (386 peak listeners across 10 connections) that
 * exhausted the 50K daily Spark read limit.
 *
 * Key guarantees:
 *  • At most ONE pull runs at a time (single-flight mutex).
 *  • Automatic pulls are blocked within 5 minutes of the last pull
 *    (survives page reloads via localStorage — critical because
 *    `memoryLocalCache()` clears on every reload).
 *  • Manual "Sync Now" bypasses the cooldown.
 *  • `resource-exhausted` / quota errors fall back silently to local
 *    offline storage — no retry loops, no error toasts.
 *  • REST fallback only runs when the SDK actually fails with a
 *    network/transport error — never in parallel with SDK reads.
 */

import { db } from '@/config/firebase';
import { collection, doc, getDocs, getDoc } from 'firebase/firestore';
import { getActiveSchoolId } from '@/services/granularFirestoreSync';
import { firestoreErrorHint } from '@/services/firestoreTransport';

/** localStorage key for the last successful pull timestamp (ms epoch). */
const LAST_PULL_KEY = 'munyaka_last_pull_timestamp_v1';
/** Strict 5-minute cooldown between automatic pulls. */
const COOLDOWN_MS = 5 * 60 * 1000;

/**
 * Strict 5-minute cooldown shared by EVERY automatic pull path
 * (centralized pull, universal sync engine, public branding hydration).
 * Automatic triggers — page reload, tab focus, visibility change,
 * login, background poll — must not re-read Firestore within this
 * window of the last successful sync; only a manual "Sync Now"
 * (`force: true`) bypasses it. Persisted in localStorage so the
 * cooldown survives reloads (`memoryLocalCache()` clears on reload).
 */
export const AUTO_PULL_COOLDOWN_MS = COOLDOWN_MS;

/**
 * True when an automatic pull is allowed: no pull has run yet, or the
 * strict 5-minute cooldown since the last successful pull has elapsed.
 * Manual "Sync Now" callers bypass this check with `force: true`.
 */
export function canAutoPull(): boolean {
  return canPull();
}

/** Single-flight mutex — at most one pull in progress at any time. */
let pullInProgress = false;
/** Promise of the in-flight pull (overlapping callers coalesce). */
let pullInFlight: Promise<void> | null = null;

/**
 * Check whether an automatic pull is allowed (cooldown expired).
 * Returns true when no pull has run yet or 5 minutes have elapsed.
 */
export function canPull(): boolean {
  try {
    const last = localStorage.getItem(LAST_PULL_KEY);
    if (!last) return true;
    const ts = parseInt(last, 10);
    if (isNaN(ts)) return true;
    return Date.now() - ts >= COOLDOWN_MS;
  } catch {
    return true;
  }
}

/**
 * Record a successful pull timestamp. Called after every completed pull
 * (automatic or manual) so the 5-minute cooldown is enforced across
 * page reloads — essential because `memoryLocalCache()` clears on reload.
 */
export function recordPull(): void {
  try {
    localStorage.setItem(LAST_PULL_KEY, Date.now().toString());
  } catch {
    /* quota — cooldown is best-effort */
  }
}

/**
 * Get the timestamp of the last pull (ms epoch), or 0 if never pulled.
 */
export function getLastPullTimestamp(): number {
  try {
    const last = localStorage.getItem(LAST_PULL_KEY);
    return last ? parseInt(last, 10) || 0 : 0;
  } catch {
    return 0;
  }
}

/**
 * Check if an error is a quota / resource-exhausted error that should
 * be handled silently (fall back to local storage, no retry).
 */
export function isQuotaError(err: any): boolean {
  const code = String(err?.code || err?.message || '').toLowerCase();
  return (
    code.includes('resource-exhausted') ||
    code.includes('quota') ||
    code.includes('too many requests') ||
    code.includes('429')
  );
}

/**
 * Check if an error is a network/transport error where REST fallback
 * is appropriate (SDK stalled, deadline-exceeded, unavailable).
 */
export function isTransportError(err: any): boolean {
  const code = String(err?.code || err?.message || '').toLowerCase();
  return (
    code.includes('deadline-exceeded') ||
    code.includes('unavailable') ||
    code.includes('aborted') ||
    code.includes('network') ||
    code.includes('failed to fetch')
  );
}

/**
 * Pull a single collection using `getDocs` (SDK first, REST fallback
 * only on transport failure — never in parallel).
 *
 * Returns the documents as `{ id, data }[]`, or `null` on failure.
 * Quota errors return `null` silently (caller falls back to local data).
 */
export async function pullCollection(
  collectionPath: string,
): Promise<Array<{ id: string; data: Record<string, any> }> | null> {
  // Ignore malformed/legacy paths (defense in depth — also enforced in
  // `pullCollections`): URL-encoded separators and the legacy
  // `settings_records` collection must never be read.
  if (
    collectionPath.includes('%2F') ||
    collectionPath.includes('%2f') ||
    collectionPath.includes('settings_records')
  ) {
    console.warn(
      `[CentralizedPull] Skipping malformed collection path: ${collectionPath}`,
    );
    return null;
  }
  const segments = collectionPath.split('/').filter(Boolean);
  if (segments.length === 0) return null;

  try {
    const colRef = collection(db, ...(segments as [string, ...string[]]));
    const snap = await getDocs(colRef);
    const docs: Array<{ id: string; data: Record<string, any> }> = [];
    snap.forEach((d) => {
      docs.push({ id: d.id, data: (d.data() || {}) as Record<string, any> });
    });
    return docs;
  } catch (err: any) {
    // Quota errors: silent fallback to local storage — no retry, no toast.
    // Stamp the cooldown so automatic triggers (reload/focus/login) do
    // not keep hammering an exhausted quota; manual "Sync Now" bypasses.
    if (isQuotaError(err)) {
      console.warn(
        `[CentralizedPull] Quota exhausted for ${collectionPath} — falling back to local storage silently.`,
      );
      recordPull();
      return null;
    }
    // Transport errors: REST fallback is appropriate here (SDK failed).
    if (isTransportError(err)) {
      console.warn(
        `[CentralizedPull] SDK read failed for ${collectionPath} (${err?.code || err?.message}) — REST fallback.`,
      );
      return pullCollectionViaRest(collectionPath);
    }
    // Other errors: log with hint, return null (local data preserved).
    const code = String(err?.code || err?.message || 'unknown');
    console.warn(
      `[CentralizedPull] Failed to pull ${collectionPath} (${code}): ${firestoreErrorHint(code.toLowerCase().includes('/') ? code.toLowerCase().split('/').pop() || code.toLowerCase() : code.toLowerCase())}`,
    );
    return null;
  }
}

/**
 * Pull a single document using `getDoc` (SDK first, REST fallback only
 * on transport failure).
 *
 * Returns the document data, or `null` if the document doesn't exist
 * or the read failed. Quota errors return `null` silently.
 */
export async function pullDocument(
  docPath: string,
): Promise<Record<string, any> | null> {
  // Ignore malformed/legacy paths (defense in depth): URL-encoded
  // separators and the legacy `settings_records` collection.
  if (
    docPath.includes('%2F') ||
    docPath.includes('%2f') ||
    docPath.includes('settings_records')
  ) {
    console.warn(`[CentralizedPull] Skipping malformed document path: ${docPath}`);
    return null;
  }
  const segments = docPath.split('/').filter(Boolean);
  if (segments.length < 2 || segments.length % 2 !== 0) return null;

  try {
    const docRef = doc(db, ...(segments as [string, ...string[]]));
    const snap = await getDoc(docRef);
    if (!snap.exists()) return null;
    return (snap.data() || {}) as Record<string, any>;
  } catch (err: any) {
    if (isQuotaError(err)) {
      console.warn(
        `[CentralizedPull] Quota exhausted for ${docPath} — falling back to local storage silently.`,
      );
      recordPull();
      return null;
    }
    if (isTransportError(err)) {
      console.warn(
        `[CentralizedPull] SDK read failed for ${docPath} (${err?.code || err?.message}) — REST fallback.`,
      );
      return pullDocumentViaRest(docPath);
    }
    const code = String(err?.code || err?.message || 'unknown');
    console.warn(
      `[CentralizedPull] Failed to pull ${docPath} (${code}): ${firestoreErrorHint(code.toLowerCase().includes('/') ? code.toLowerCase().split('/').pop() || code.toLowerCase() : code.toLowerCase())}`,
    );
    return null;
  }
}

/**
 * REST fallback for collection reads — only invoked when the SDK
 * actually fails with a transport error (never in parallel).
 */
async function pullCollectionViaRest(
  collectionPath: string,
): Promise<Array<{ id: string; data: Record<string, any> }> | null> {
  try {
    const { firebaseConfig } = await import('@/config/firebase');
    const projectId = String(firebaseConfig?.projectId || '').trim();
    const apiKey = String(firebaseConfig?.apiKey || '').trim();
    if (!projectId || !apiKey) return null;

    const url =
      `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}` +
      `/databases/(default)/documents/${encodeURIComponent(collectionPath)}` +
      `?key=${encodeURIComponent(apiKey)}`;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
      const res = await fetch(url, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal: controller.signal,
        cache: 'no-store',
      });
      clearTimeout(timer);
      if (!res.ok) return null;
      const body: any = await res.json();
      const docsJson: any[] = Array.isArray(body?.documents) ? body.documents : [];
      const docs: Array<{ id: string; data: Record<string, any> }> = [];
      for (const d of docsJson) {
        const plain = restDocumentToPlain(d);
        if (plain) docs.push(plain);
      }
      return docs;
    } catch {
      clearTimeout(timer);
      return null;
    }
  } catch {
    return null;
  }
}

/**
 * REST fallback for document reads — only invoked when the SDK
 * actually fails with a transport error.
 */
async function pullDocumentViaRest(
  docPath: string,
): Promise<Record<string, any> | null> {
  try {
    const { firebaseConfig } = await import('@/config/firebase');
    const projectId = String(firebaseConfig?.projectId || '').trim();
    const apiKey = String(firebaseConfig?.apiKey || '').trim();
    if (!projectId || !apiKey) return null;

    const url =
      `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}` +
      `/databases/(default)/documents/${encodeURIComponent(docPath)}` +
      `?key=${encodeURIComponent(apiKey)}`;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
      const res = await fetch(url, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal: controller.signal,
        cache: 'no-store',
      });
      clearTimeout(timer);
      if (!res.ok) return null;
      const body: any = await res.json();
      const plain = restDocumentToPlain(body);
      return plain ? plain.data : null;
    } catch {
      clearTimeout(timer);
      return null;
    }
  } catch {
    return null;
  }
}

/** Convert a Firestore REST `Value` object back to a plain JS value. */
function fromFirestoreRestValue(value: any): any {
  if (!value || typeof value !== 'object') return null;
  if ('stringValue' in value) return value.stringValue;
  if ('integerValue' in value) {
    const n = Number(value.integerValue);
    return Number.isFinite(n) ? n : 0;
  }
  if ('doubleValue' in value) {
    const n = Number(value.doubleValue);
    return Number.isFinite(n) ? n : null;
  }
  if ('booleanValue' in value) return Boolean(value.booleanValue);
  if ('nullValue' in value) return null;
  if ('timestampValue' in value) return value.timestampValue;
  if ('arrayValue' in value) {
    const values = Array.isArray(value.arrayValue?.values) ? value.arrayValue.values : [];
    return values.map(fromFirestoreRestValue);
  }
  if ('mapValue' in value) {
    const fields = value.mapValue?.fields || {};
    const out: Record<string, any> = {};
    for (const k of Object.keys(fields)) out[k] = fromFirestoreRestValue(fields[k]);
    return out;
  }
  return null;
}

/** Convert a REST document (`{ name, fields, updateTime }`) to `{ id, data }`. */
function restDocumentToPlain(docJson: any): { id: string; data: Record<string, any> } | null {
  if (!docJson || typeof docJson !== 'object') return null;
  const name = String(docJson.name || '');
  const id = name.split('/').pop() || '';
  if (!id) return null;
  const fields = docJson.fields || {};
  const data: Record<string, any> = {};
  for (const k of Object.keys(fields)) data[k] = fromFirestoreRestValue(fields[k]);
  if (docJson.updateTime && data.updatedAt === undefined) data.updatedAt = docJson.updateTime;
  return { id, data };
}

/**
 * Centralized pull entry point — replaces ALL `onSnapshot` collection
 * listeners. Pulls the given collections via `getDocs`/`getDoc`,
 * governed by the 5-minute cooldown.
 *
 * @param collections - Array of collection paths to pull (e.g. `schools/munyaka-primary-js/learners`)
 * @param options.force - When true, bypasses the cooldown (manual "Sync Now")
 * @param options.onCollection - Callback invoked per collection with its docs (or null on failure)
 *
 * Single-flight: overlapping callers coalesce onto one in-flight pull.
 * Automatic pulls within the cooldown window are skipped silently.
 */
export async function pullCollections(
  collections: string[],
  options?: {
    force?: boolean;
    onCollection?: (collectionPath: string, docs: Array<{ id: string; data: Record<string, any> }> | null) => void;
  },
): Promise<void> {
  // Coalesce overlapping pulls.
  if (pullInFlight) return pullInFlight;

  // Cooldown guard (automatic pulls only — manual Sync Now bypasses).
  if (!options?.force && !canPull()) {
    return;
  }

  const run = (async (): Promise<void> => {
    pullInProgress = true;
    try {
      for (const collectionPath of collections) {
        // Skip malformed/legacy paths (defense in depth).
        if (
          collectionPath.includes('%2F') ||
          collectionPath.includes('settings_records') ||
          collectionPath.includes('%2f')
        ) {
          console.warn(
            `[CentralizedPull] Skipping malformed collection path: ${collectionPath}`,
          );
          continue;
        }
        const docs = await pullCollection(collectionPath);
        options?.onCollection?.(collectionPath, docs);
      }
      // Record the pull timestamp so the 5-minute cooldown applies
      // across page reloads (memoryLocalCache clears on reload).
      recordPull();
    } catch (err: any) {
      // Quota errors are silent — local data is the fallback. Stamp the
      // cooldown so automatic triggers stop hammering the exhausted
      // quota until the window passes (manual "Sync Now" still bypasses).
      if (isQuotaError(err)) {
        recordPull();
      } else {
        console.warn('[CentralizedPull] Pull failed:', err?.code || err?.message || err);
      }
    } finally {
      pullInProgress = false;
      if (pullInFlight === run) pullInFlight = null;
    }
  })();

  pullInFlight = run;
  return run;
}

/**
 * Pull a single document through the centralized service (cooldown-aware).
 * Used for lightweight single-doc reads (settings/general, active_license, etc.).
 *
 * @param docPath - Full document path (even segments, e.g. `schools/munyaka-primary-js/settings/general`)
 * @param options.force - Bypass cooldown (manual Sync Now)
 */
export async function pullDocumentGoverned(
  docPath: string,
  options?: { force?: boolean },
): Promise<Record<string, any> | null> {
  if (!options?.force && !canPull()) {
    return null;
  }
  const data = await pullDocument(docPath);
  if (data !== null) {
    recordPull();
  }
  return data;
}

/**
 * Governed collection pull for automatic (non-manual) callers: returns
 * `null` WITHOUT touching Firestore when the strict 5-minute cooldown
 * is active, so mount/login/focus paths never re-read full collections
 * within the window. Manual "Sync Now" callers pass `{ force: true }`
 * to bypass. Quota errors fail silently to `null` (offline fallback)
 * and stamp the cooldown via `pullCollection`.
 */
export async function pullCollectionGoverned(
  collectionPath: string,
  options?: { force?: boolean },
): Promise<Array<{ id: string; data: Record<string, any> }> | null> {
  if (!options?.force && !canPull()) {
    return null;
  }
  const docs = await pullCollection(collectionPath);
  if (docs !== null) {
    recordPull();
  }
  return docs;
}

/**
 * Check whether a pull is currently in progress.
 */
export function isPullInProgress(): boolean {
  return pullInProgress;
}

/**
 * Force-clear the cooldown (used by manual "Sync Now" to allow an
 * immediate pull even within the 5-minute window).
 */
export function clearCooldown(): void {
  try {
    localStorage.removeItem(LAST_PULL_KEY);
  } catch {
    /* ignore */
  }
}
