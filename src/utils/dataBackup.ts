/**
 * dataBackup.ts — Rolling safety snapshots before destructive operations.
 *
 * Before any bulk sync, pull, or data normalization pass touches localStorage,
 * call `takePreOperationSnapshot()` to save a timestamped copy of the current
 * state. The last 2–3 snapshots are kept per protected key; older ones are
 * dropped. If a sync or normalization ever corrupts or wipes data, call
 * `restoreFromSnapshot()` to roll back to the most recent good snapshot.
 *
 * Protected keys cover every domain the user asked to safeguard:
 *   • grades, streams, learners, transferred archive, staff, settings
 *
 * Snapshots are stored under `munyaka_backup_<key>_<timestamp>` and an index
 * under `munyaka_backup_index_<key>` holds the ordered list of timestamps.
 */

const MAX_SNAPSHOTS_PER_KEY = 3;

/** Keys whose data must never be silently overwritten with empty values. */
export const PROTECTED_STORAGE_KEYS = [
  'school_learners_data',
  'munyaka_learners',
  'munyaka_learners_directory',
  'munyaka_learners_v2',
  'munyaka_students',
  'munyaka_transferred_archive',
  'munyaka_grades',
  'grades',
  'configured_streams',
  'munyaka_staff',
  'munyaka_staff_directory',
  'munyaka_staff_registry',
  'munyaka_system_settings',
  'munyaka_system_settings_v3',
  'school_profile',
  'munyaka_school_profile',
] as const;

export type ProtectedKey = (typeof PROTECTED_STORAGE_KEYS)[number];

/** Read the ordered timestamp index for a protected key. */
function readIndex(key: ProtectedKey): number[] {
  try {
    const raw = localStorage.getItem(`munyaka_backup_index_${key}`);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeIndex(key: ProtectedKey, timestamps: number[]): void {
  try {
    localStorage.setItem(
      `munyaka_backup_index_${key}`,
      JSON.stringify(timestamps.slice(-MAX_SNAPSHOTS_PER_KEY)),
    );
  } catch {
    /* quota — best effort */
  }
}

/** Read a single snapshot payload. */
function readSnapshot(key: ProtectedKey, timestamp: number): any | null {
  try {
    const raw = localStorage.getItem(`munyaka_backup_${key}_${timestamp}`);
    if (!raw) return null;
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/** Write a single snapshot payload. */
function writeSnapshot(key: ProtectedKey, timestamp: number, data: any): void {
  try {
    localStorage.setItem(
      `munyaka_backup_${key}_${timestamp}`,
      JSON.stringify(data),
    );
  } catch {
    /* quota — best effort */
  }
}

/** Drop the oldest snapshot when we exceed the limit. */
function pruneSnapshots(key: ProtectedKey, timestamps: number[]): void {
  while (timestamps.length > MAX_SNAPSHOTS_PER_KEY) {
    const oldest = timestamps.shift();
    if (oldest !== undefined) {
      try {
        localStorage.removeItem(`munyaka_backup_${key}_${oldest}`);
      } catch {
        /* ignore */
      }
    }
  }
}

/**
 * Minimum gap between full snapshots. The realtime sync engine calls
 * `takePreOperationSnapshot()` before EVERY remote merge (27+ modules,
 * each firing on every snapshot), which used to re-clone and re-write
 * every protected key dozens of times per minute — a major source of
 * main-thread jank and localStorage quota churn. A snapshot taken within
 * this window already covers the current state, so repeat calls are
 * cheap no-ops. Explicit bulk operations (Universal Sync, clear, restore)
 * can pass `{ force: true }` to always snapshot.
 */
const SNAPSHOT_MIN_INTERVAL_MS = 60_000;
let lastSnapshotAt = 0;

/**
 * Take a timestamped safety snapshot of every protected key that currently
 * has non-empty data. Returns the timestamp used (so callers can log it).
 *
 * Safe to call before any bulk sync, pull, or normalization pass. If a key
 * is missing or empty, it is skipped — we never back up "nothing".
 *
 * Lightweight by design: the raw localStorage string is copied verbatim
 * (no JSON parse + re-stringify of multi-MB learner payloads), unchanged
 * keys are skipped via a cheap length+hash fingerprint, and repeat calls
 * within `SNAPSHOT_MIN_INTERVAL_MS` are no-ops unless `force` is set.
 */
export function takePreOperationSnapshot(options?: { force?: boolean }): number {
  const now = Date.now();
  if (!options?.force && lastSnapshotAt > 0 && now - lastSnapshotAt < SNAPSHOT_MIN_INTERVAL_MS) {
    return lastSnapshotAt;
  }
  const timestamp = now;
  let backedUp = 0;

  for (const key of PROTECTED_STORAGE_KEYS) {
    try {
      const raw = localStorage.getItem(key);
      if (!raw) continue;
      // Cheap emptiness check on the raw string — avoids parsing
      // multi-megabyte payloads just to discover they are "[]"/"{}".
      const trimmed = raw.trim();
      if (trimmed === '' || trimmed === '[]' || trimmed === '{}' || trimmed === 'null') continue;

      // Skip keys whose content is unchanged since the newest snapshot:
      // fingerprint = length + first/last 64 chars (cheap, no full hash).
      const index = readIndex(key);
      const newest = index.length > 0 ? index[index.length - 1] : null;
      if (newest !== null) {
        try {
          const prevRaw = localStorage.getItem(`munyaka_backup_${key}_${newest}`);
          if (
            prevRaw !== null &&
            prevRaw.length === raw.length &&
            prevRaw.slice(0, 64) === raw.slice(0, 64) &&
            prevRaw.slice(-64) === raw.slice(-64)
          ) {
            continue;
          }
        } catch {
          /* fall through and snapshot */
        }
      }

      index.push(timestamp);
      // Copy the raw string verbatim — snapshots are stored as JSON text,
      // so this is byte-identical to the previous parse+stringify result
      // without the CPU cost.
      try {
        localStorage.setItem(`munyaka_backup_${key}_${timestamp}`, raw);
      } catch {
        /* quota — best effort */
      }
      writeIndex(key, index);
      pruneSnapshots(key, index);
      backedUp++;
    } catch {
      /* skip unreadable keys */
    }
  }

  lastSnapshotAt = timestamp;
  if (backedUp > 0) {
    console.log(
      `[dataBackup] Took pre-operation snapshot (${timestamp}) for ${backedUp} protected key(s).`,
    );
  }

  return timestamp;
}

/**
 * Restore the most recent snapshot for a given protected key, overwriting
 * its current localStorage value. Returns `true` when a restore happened.
 *
 * Use this only when you are certain the current data is corrupt or missing
 * and you want to roll back to the last known-good snapshot.
 */
export function restoreFromSnapshot(key: ProtectedKey): boolean {
  const index = readIndex(key);
  if (index.length === 0) return false;

  // Try newest first
  for (let i = index.length - 1; i >= 0; i--) {
    const ts = index[i];
    const data = readSnapshot(key, ts);
    if (data != null) {
      try {
        localStorage.setItem(key, JSON.stringify(data));
        console.warn(
          `[dataBackup] Restored ${key} from snapshot ${ts} (${Array.isArray(data) ? data.length : Object.keys(data).length} record(s)).`,
        );
        window.dispatchEvent(new Event('storage'));
        window.dispatchEvent(new CustomEvent('munyaka:data-changed'));
        return true;
      } catch {
        /* try next snapshot */
      }
    }
  }

  return false;
}

/**
 * Restore every protected key from its most recent snapshot. Returns the
 * number of keys that were restored.
 */
export function restoreAllFromSnapshots(): number {
  let restored = 0;
  for (const key of PROTECTED_STORAGE_KEYS) {
    if (restoreFromSnapshot(key)) restored++;
  }
  return restored;
}

/**
 * List all available snapshots with metadata (key, timestamp, record count).
 * Useful for a UI recovery screen.
 */
export function listSnapshots(): Array<{
  key: string;
  timestamp: number;
  recordCount: number;
}> {
  const out: Array<{ key: string; timestamp: number; recordCount: number }> = [];
  for (const key of PROTECTED_STORAGE_KEYS) {
    const index = readIndex(key);
    for (const ts of index) {
      const data = readSnapshot(key, ts);
      const count =
        data == null
          ? 0
          : Array.isArray(data)
            ? data.length
            : typeof data === 'object'
              ? Object.keys(data).length
              : 1;
      out.push({ key, timestamp: ts, recordCount: count });
    }
  }
  return out.sort((a, b) => b.timestamp - a.timestamp);
}

/**
 * Clear all backup snapshots (e.g. after a confirmed successful sync).
 * Safe to call at any time — backups are a safety net, not primary storage.
 */
export function clearAllSnapshots(): void {
  for (const key of PROTECTED_STORAGE_KEYS) {
    const index = readIndex(key);
    for (const ts of index) {
      try {
        localStorage.removeItem(`munyaka_backup_${key}_${ts}`);
      } catch {
        /* ignore */
      }
    }
    try {
      localStorage.removeItem(`munyaka_backup_index_${key}`);
    } catch {
      /* ignore */
    }
  }
}

/**
 * Check whether a value is "empty" (null, undefined, empty array, or empty
 * object) — used by callers to decide whether to skip a destructive write.
 */
export function isEmptyValue(value: any): boolean {
  if (value == null) return true;
  if (Array.isArray(value)) return value.length === 0;
  if (typeof value === 'object') return Object.keys(value).length === 0;
  return false;
}

/**
 * Check whether a localStorage key currently holds non-empty data.
 */
export function hasProtectedData(key: ProtectedKey): boolean {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return false;
    const parsed = JSON.parse(raw);
    return !isEmptyValue(parsed);
  } catch {
    return false;
  }
}
