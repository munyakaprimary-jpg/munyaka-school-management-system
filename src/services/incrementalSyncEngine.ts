/**
 * incrementalSyncEngine.ts — Per-record dirty tracking + content
 * fingerprinting for the manual module syncs in FirestoreSyncTab.
 *
 * Why this exists
 * ───────────────
 * The manual "Sync [Module]" handlers (Staff Registry, Learners, Grades,
 * Streams, Attendance, Library, …) used to re-push EVERY local record on
 * every run — even records that had not changed since the last sync.
 * That wasted Firestore writes, slowed large modules, and (combined with
 * the realtime engine's different doc-id scheme) created duplicate
 * documents for the same person/record.
 *
 * This engine adds two persisted structures:
 *
 *  1. `lastSyncedHashes` — a map keyed by `<collection>/<canonicalId>`
 *     (e.g. `staff/staff_tsc_12345`) holding the content fingerprint of
 *     the payload that was last CONFIRMED written to Firestore. A record
 *     whose normalized payload hashes to the stored value is unchanged
 *     and is never re-uploaded.
 *
 *  2. `dirtyQueue` — the set of `<collection>/<canonicalId>` keys that
 *     were created/edited/deleted locally since their last confirmed
 *     sync. Add/edit paths stamp `updatedAt` and mark the canonical id
 *     dirty; deletes (staff tombstones) mark it dirty too. A successful
 *     upsert/delete clears the dirty flag and records the new hash.
 *
 * Fingerprinting rules
 * ────────────────────
 *  - The payload is deep-sanitized first (`sanitizeDocument`), so the
 *    hash always describes exactly what Firestore receives.
 *  - Volatile sync bookkeeping fields (`syncedAt`, `synced_at`,
 *    `lastSyncedAt`, `updatedAt`, `updated_at`, `source`) are EXCLUDED
 *    from the fingerprint — otherwise every sync would look "changed"
 *    purely because the sync stamp moved.
 *  - Keys are sorted recursively (stable stringify) so object key order
 *    never produces a false "changed".
 *  - FNV-1a hash (same cheap algorithm the realtime engine uses) — this
 *    is change detection, not security.
 *
 * Safety invariants (preserved from the existing engines)
 * ────────────────────────────────────────────────────────
 *  - Hashes are recorded ONLY after the Firestore write is confirmed
 *    (batch commit resolved). A failed write leaves the record dirty so
 *    the next sync retries it.
 *  - An empty payload is never fingerprinted or written (anti-wipe).
 *  - Staff tombstones are honoured: a tombstoned record is never
 *    upserted; its cloud document is deleted once and the tombstone is
 *    then marked purged so it is not re-deleted on every sync.
 *  - This module is dependency-light (only `firestoreSanitize` +
 *    `staffTombstones` + `staffCanonicalUtils`) so it can be imported
 *    from both the sync tab and the staff write paths without cycles.
 */

import { sanitizeDocument } from '@/utils/firestoreSanitize';
import {
  readStaffTombstones,
  isTombstonedStaff,
  type StaffTombstone,
} from '@/utils/staffTombstones';
import { getCanonicalStaffId } from '@/utils/staffCanonicalUtils';

// ─── Persisted keys ─────────────────────────────────────────────────────────

export const LAST_SYNCED_HASHES_KEY = 'munyaka_last_synced_hashes_v1';
export const DIRTY_QUEUE_KEY = 'munyaka_dirty_queue_v1';
/** Tombstones whose cloud documents have already been deleted. */
export const PURGED_TOMBSTONES_KEY = 'munyaka_purged_staff_tombstones_v1';

// ─── Fingerprinting ─────────────────────────────────────────────────────────

/**
 * Fields that change on every sync attempt and must never make a record
 * look "modified". `updatedAt`/`updated_at` are excluded because the
 * manual handlers stamp them at write time; the dirty queue (not the
 * timestamp) is the source of truth for "needs pushing".
 */
const VOLATILE_FIELDS = new Set([
  'syncedAt',
  'synced_at',
  'lastSyncedAt',
  'lastSynced_at',
  'updatedAt',
  'updated_at',
  'source',
]);

/** Stable stringify (sorted keys) — identical semantics to the realtime engine. */
function stableStringify(value: any): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(',')}}`;
}

/** FNV-1a hash — cheap change detection without crypto overhead. */
function hashString(str: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}

/**
 * Normalize a payload for fingerprinting: deep-sanitize (exactly what
 * Firestore will receive), then drop volatile sync-bookkeeping fields at
 * the root. Returns the sanitized payload to write AND its fingerprint.
 */
export function fingerprintPayload(payload: Record<string, any>): {
  clean: Record<string, any>;
  hash: string;
} {
  const clean = sanitizeDocument(payload || {}, 'incremental-sync');
  const comparable: Record<string, any> = {};
  for (const k of Object.keys(clean)) {
    if (!VOLATILE_FIELDS.has(k)) comparable[k] = clean[k];
  }
  return { clean, hash: hashString(stableStringify(comparable)) };
}

// ─── lastSyncedHashes store ─────────────────────────────────────────────────

export function readLastSyncedHashes(): Record<string, string> {
  try {
    const raw = localStorage.getItem(LAST_SYNCED_HASHES_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function writeLastSyncedHashes(hashes: Record<string, string>): void {
  try {
    localStorage.setItem(LAST_SYNCED_HASHES_KEY, JSON.stringify(hashes));
  } catch {
    /* quota — hashes are an optimisation; worst case a record re-pushes once */
  }
}

/** True when `hash` matches the last confirmed-synced fingerprint for `key`. */
export function isUnchanged(key: string, hash: string): boolean {
  return readLastSyncedHashes()[key] === hash;
}

/** True when a fingerprint was previously recorded for `key` (record synced before). */
export function hasSyncedHash(key: string): boolean {
  return key in readLastSyncedHashes();
}

/**
 * Record the confirmed-synced fingerprint for `key`. Call ONLY after the
 * Firestore write for that record has been confirmed.
 */
export function recordSyncedHash(key: string, hash: string): void {
  const hashes = readLastSyncedHashes();
  if (hashes[key] !== hash) {
    hashes[key] = hash;
    writeLastSyncedHashes(hashes);
  }
}

/**
 * Record many confirmed-synced fingerprints in ONE persisted write.
 * Used by the Firestore pull path, which stamps the hash of every
 * pulled record so the delta engines treat the hydrated local state as
 * already-synced (no re-push storm after a fresh install / APK update).
 */
export function recordSyncedHashes(entries: Record<string, string>): void {
  const hashes = readLastSyncedHashes();
  let changed = false;
  for (const [key, hash] of Object.entries(entries)) {
    if (key && hash && hashes[key] !== hash) {
      hashes[key] = hash;
      changed = true;
    }
  }
  if (changed) writeLastSyncedHashes(hashes);
}

/** Drop the fingerprint for `key` (record deleted from the cloud). */
export function forgetSyncedHash(key: string): void {
  const hashes = readLastSyncedHashes();
  if (key in hashes) {
    delete hashes[key];
    writeLastSyncedHashes(hashes);
  }
}

// ─── dirtyQueue store ───────────────────────────────────────────────────────

export function readDirtyQueue(): string[] {
  try {
    const raw = localStorage.getItem(DIRTY_QUEUE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((v) => typeof v === 'string') : [];
  } catch {
    return [];
  }
}

function writeDirtyQueue(queue: string[]): void {
  try {
    localStorage.setItem(DIRTY_QUEUE_KEY, JSON.stringify(queue));
  } catch {
    /* quota — dirty flags are best-effort; fingerprint compare still protects */
  }
}

/**
 * Mark `<collection>/<canonicalId>` dirty (created/edited/deleted since
 * its last confirmed sync). Called by add/edit/delete paths.
 */
export function markDirty(key: string): void {
  if (!key) return;
  const queue = readDirtyQueue();
  if (!queue.includes(key)) {
    queue.push(key);
    writeDirtyQueue(queue);
  }
}

/** Clear the dirty flag for `key` after its write/delete is confirmed. */
export function clearDirty(key: string): void {
  const queue = readDirtyQueue();
  const next = queue.filter((k) => k !== key);
  if (next.length !== queue.length) writeDirtyQueue(next);
}

export function isDirty(key: string): boolean {
  return readDirtyQueue().includes(key);
}

// ─── Staff helpers ──────────────────────────────────────────────────────────

/** Canonical hash/dirty key for a staff record: `staff/<canonicalId>`. */
export function staffSyncKey(record: any): string {
  return `staff/${getCanonicalStaffId(record || {})}`;
}

/**
 * Stamp `updatedAt` on a staff record and mark its canonical id dirty.
 * Returns a NEW record object (the input is not mutated). Call this on
 * every staff add/edit path so the next Staff Directory sync knows the
 * record changed even before fingerprint comparison.
 */
export function stampStaffDirty<T extends Record<string, any>>(record: T): T {
  const stamped = { ...record, updatedAt: new Date().toISOString() };
  markDirty(staffSyncKey(stamped));
  return stamped;
}

/** Mark a staff record dirty without stamping (e.g. after a remote merge). */
export function markStaffDirty(record: any): void {
  if (!record || typeof record !== 'object') return;
  markDirty(staffSyncKey(record));
}

// ─── Tombstone purge tracking ───────────────────────────────────────────────

/**
 * Stable identity for a tombstone so we can remember which ones have
 * already been purged from the cloud. Tombstones are matched by their
 * identifier sets; the fingerprint is over the sorted ids+emails.
 */
function tombstoneFingerprint(t: StaffTombstone): string {
  const ids = [...(t.ids || [])].map((v) => String(v).trim().toLowerCase()).filter(Boolean).sort();
  const emails = [...(t.emails || [])].map((v) => String(v).trim().toLowerCase()).filter(Boolean).sort();
  return hashString(stableStringify({ ids, emails }));
}

function readPurgedTombstoneFingerprints(): string[] {
  try {
    const raw = localStorage.getItem(PURGED_TOMBSTONES_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((v) => typeof v === 'string') : [];
  } catch {
    return [];
  }
}

function writePurgedTombstoneFingerprints(list: string[]): void {
  try {
    localStorage.setItem(PURGED_TOMBSTONES_KEY, JSON.stringify(list));
  } catch {
    /* quota — worst case a tombstone delete re-runs once (idempotent) */
  }
}

/** True when this tombstone's cloud documents were already deleted. */
export function isTombstonePurged(t: StaffTombstone): boolean {
  return readPurgedTombstoneFingerprints().includes(tombstoneFingerprint(t));
}

/** Remember that this tombstone's cloud documents have been deleted. */
export function markTombstonePurged(t: StaffTombstone): void {
  const fp = tombstoneFingerprint(t);
  const list = readPurgedTombstoneFingerprints();
  if (!list.includes(fp)) {
    list.push(fp);
    writePurgedTombstoneFingerprints(list);
  }
}

/**
 * Tombstones that still need their cloud documents deleted (present in
 * `deletedStaffTombstones` but not yet purged). The Staff Directory sync
 * deletes ONLY these — never a blanket collection wipe.
 */
export function pendingStaffTombstones(): StaffTombstone[] {
  return readStaffTombstones().filter((t) => !isTombstonePurged(t));
}

/** Re-exported for callers that need the tombstone check without importing twice. */
export { isTombstonedStaff };

// ─── Granular check-in helpers ──────────────────────────────────────────────
// The granular check-in path (schools/{schoolId}/checkins/{date}_{slug})
// previously bypassed this engine entirely: every clock-in/out re-wrote
// the Firestore document even when nothing had changed, concurrent
// writes raced each other, and the onSnapshot echo of our own write
// re-entered local state unchecked. These helpers give check-ins the
// same guarantees the module syncs already had — content fingerprint
// dedup (`lastSyncedHashes`), a single-flight write mutex, and a
// remote-echo guard — keyed by the full Firestore document path so the
// hash store stays unambiguous across collections.

/** Canonical hash/dirty key for a granular check-in document. */
export function checkInSyncKey(schoolId: string, docKey: string): string {
  return `checkins/${schoolId}/${docKey}`;
}

/**
 * Fingerprint a granular check-in payload for delta dedup. Reuses
 * `fingerprintPayload` (deep-sanitize + volatile-field exclusion), so
 * `updatedAt` churn alone never makes an unchanged check-in look
 * modified. Returns the sanitized payload to write AND its hash.
 */
export function fingerprintCheckIn(payload: Record<string, any>): {
  clean: Record<string, any>;
  hash: string;
} {
  return fingerprintPayload(payload || {});
}

/** True when this exact check-in payload was already confirmed synced. */
export function isCheckInUnchanged(schoolId: string, docKey: string, hash: string): boolean {
  return isUnchanged(checkInSyncKey(schoolId, docKey), hash);
}

/** Record a check-in payload's fingerprint after its write is confirmed. */
export function recordCheckInSynced(schoolId: string, docKey: string, hash: string): void {
  recordSyncedHash(checkInSyncKey(schoolId, docKey), hash);
}

/** Drop a check-in document's fingerprint (document deleted remotely). */
export function forgetCheckInSynced(schoolId: string, docKey: string): void {
  forgetSyncedHash(checkInSyncKey(schoolId, docKey));
}

/**
 * Single-flight write mutex for granular check-ins. Concurrent
 * clock-in/out calls (double-taps, morning+afternoon bursts, offline
 * queue flush racing a live write) are serialized through one promise
 * chain instead of racing `setDoc` calls against each other. Each
 * caller still receives its own result/rejection; a failed write never
 * poisons the chain for the next caller.
 */
let checkInWriteChain: Promise<unknown> = Promise.resolve();

export function runCheckInWrite<T>(task: () => Promise<T>): Promise<T> {
  const run = checkInWriteChain.then(task, task);
  // Keep the chain alive regardless of this write's outcome.
  checkInWriteChain = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

/**
 * Remote-echo guard for granular check-ins. `subscribeStaffCheckIns`
 * mirrors every remote document into the local check-in store; without
 * this guard our OWN just-written document echoes back through
 * onSnapshot and is re-applied as if it were new remote evidence
 * (re-triggering snapshot rebuilds and, on other devices, looking like
 * a fresh edit). The guard is the check-in analogue of the universal
 * engine's `applyingRemote` flag + hash store: a remote document whose
 * fingerprint matches the last confirmed-synced hash for its key is
 * our own echo and must be skipped. Returns true when the document is
 * a genuine remote change that should be applied locally.
 */
export function shouldApplyRemoteCheckIn(
  schoolId: string,
  docKey: string,
  payload: Record<string, any>,
): boolean {
  const { hash } = fingerprintCheckIn(payload || {});
  return !isCheckInUnchanged(schoolId, docKey, hash);
}

// ─── Sync summary ───────────────────────────────────────────────────────────

export interface ModuleSyncSummary {
  /** Records that did not exist in `lastSyncedHashes` and were pushed. */
  added: number;
  /** Records whose fingerprint changed and were re-pushed. */
  updated: number;
  /** Records skipped because their fingerprint matched. */
  unchangedSkipped: number;
  /** Records deleted from the cloud (tombstones / explicit deletes). */
  deleted: number;
}

/**
 * Format a module sync summary for a toast, e.g.
 * `"Staff Directory synced: 1 added, 1 updated, 14 unchanged skipped"`.
 * Zero-count parts are omitted; when nothing changed at all the message
 * still reports the skipped count so the user sees the sync ran.
 */
export function formatSyncSummary(label: string, s: ModuleSyncSummary): string {
  const parts: string[] = [];
  if (s.added > 0) parts.push(`${s.added} added`);
  if (s.updated > 0) parts.push(`${s.updated} updated`);
  if (s.deleted > 0) parts.push(`${s.deleted} deleted`);
  if (s.unchangedSkipped > 0) parts.push(`${s.unchangedSkipped} unchanged skipped`);
  if (parts.length === 0) parts.push('nothing to push — all records unchanged');
  return `${label} synced: ${parts.join(', ')}`;
}
