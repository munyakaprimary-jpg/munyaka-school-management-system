/**
 * persistentStore.ts — Dual-store persistence layer (IndexedDB + localStorage)
 *
 * This module provides a unified, backwards-compatible storage API backed by
 * IndexedDB for reliable structured persistence and localStorage for:
 *   • Synchronous read access (zero latency in hot paths)
 *   • Cross-tab synchronization via the `storage` event
 *
 * ─── Architecture ─────────────────────────────────────────────────────────
 *
 *   WRITE path:
 *     write(key, value)
 *       1. JSON.stringify → localStorage  ← synchronous, fires storage events
 *       2. IndexedDB put (fire-and-forget)  ← async, resilient
 *       3. In-memory cache update           ← synchronous
 *
 *   READ path:
 *     read<T>(key, fallback)
 *       1. Return from in-memory cache if present
 *       2. Else read localStorage (synchronous)
 *       3. Warm the cache from that value
 *
 *   This means all existing synchronous code paths (hooks, components) are
 *   never broken — they always get data from localStorage or the cache.
 *   The IndexedDB layer is a transparent write-through cache that survives
 *   browser tab close and allows future offline-first features.
 *
 * ─── Compatibility ─────────────────────────────────────────────────────────
 *
 *   The exported API is a drop-in replacement for the functions from
 *   `src/utils/storage.ts`. Existing code does not need to change.
 *
 *   New async operations are also exported for components that need bulk
 *   IndexedDB access (e.g. migrations, background sync).
 */

import { idbStore } from './idbStore';
import { SCHEMA_META_KEY } from './schemaMigrations';
import { getLocalStorage, safeParse, isQuotaExceeded, handleQuotaError } from '@/utils/storageUtils';
import {
  takePreOperationSnapshot,
  isEmptyValue,
  PROTECTED_STORAGE_KEYS,
  type ProtectedKey,
} from '@/utils/dataBackup';
import { normalizeKey, mergeDuplicateGradeRecords } from '@/utils/caseNormalize';
import {
  STAFF_ARRAY_KEYS,
  filterDeletedStaff,
} from '@/utils/staffTombstones';
import {
  filterTombstoned,
  tombstonedIdsFor,
} from '@/utils/deletedTombstones';
import { markDirty, staffSyncKey } from '@/services/incrementalSyncEngine';

// ─── In-memory cache ────────────────────────────────────────────────────────

const memoryCache = new Map<string, unknown>();

/**
 * localStorage key → tombstone collection. Keys listed here are filtered
 * against the unified tombstone registry on every read/write, so a
 * deleted Staff/Learner/Exam/Fee/Grade record can never be handed back
 * from cache or storage after `deleteEntity` tombstoned it.
 */
const KEY_TO_TOMBSTONE_COLLECTION: Record<string, string> = {
  // Learners
  'school_learners_data': 'learners',
  'munyaka_students': 'learners',
  'munyaka_learners_db': 'learners',
  'munyaka_learners': 'learners',
  'munyaka_learners_directory': 'learners',
  'munyaka_learners_v2': 'learners',
  'munyaka_app_learners_v1': 'learners',
  'munyaka_master_learner_list': 'learners',
  'munyaka_master_learners': 'learners',
  'cached_learners': 'learners',
  // Staff / users (legacy staff tombstones also apply via filterDeletedStaff)
  'munyaka_staff_directory': 'staff',
  'munyaka_staff': 'staff',
  'munyaka_staff_v2': 'staff',
  'munyaka_staff_db': 'staff',
  'munyaka_staff_registry': 'staff',
  'munyaka_staff_master': 'staff',
  'munyaka_staff_master_v2': 'staff',
  'munyaka_master_staff_list': 'staff',
  'munyaka_staff_backup': 'staff',
  'munyaka_staff_prereg': 'staff',
  'munyaka_staff_members': 'staff',
  'staff_registry': 'staff',
  'staff_list': 'staff',
  'staff': 'staff',
  'teachers': 'staff',
  'employees': 'staff',
  'staff_registry_data': 'staff',
  'munyaka_user_accounts': 'users',
  'cloud_users': 'users',
  // Exams / marks
  'munyaka_exam_types': 'exam_types',
  'exam_types': 'exam_types',
  'examTypes': 'exam_types',
  'all_set_exams': 'exam_creator_records',
  'assessments': 'exam_creator_records',
  'question_bank': 'exam_creator_records',
  'munyaka_exams': 'exam_creator_records',
  'exams': 'exam_creator_records',
  'munyaka_marks_records': 'marks',
  'munyaka_assessment_scores': 'marks',
  'marked_student_submissions': 'marks',
  'assessment_submissions': 'marks',
  'student_submissions': 'marks',
  'munyaka_completed_assessments': 'marks',
  'munyaka_report_cards': 'report_cards',
  'report_cards': 'report_cards',
  'term_reports': 'report_cards',
  'student_reports': 'report_cards',
  'reportCards': 'report_cards',
  // Fees
  'munyaka_fees_records': 'fees',
  'munyaka_transactions': 'fees',
  'munyaka_fee_payments_db': 'fees',
  'munyaka_payments': 'fees',
  'munyaka_fee_transactions': 'fees',
  'fee_records': 'fees',
  'payments': 'fees',
  'munyaka_fees': 'fees',
  'munyaka_student_fees': 'fees',
  'munyaka_payment_records': 'fees',
  'munyaka_fee_structures': 'fee_structures',
  'fee_structures': 'fee_structures',
  // Grades / streams / learning areas
  'munyaka_grades': 'grades',
  'grades': 'grades',
  'configured_streams': 'streams',
  'munyaka_flat_learning_areas_v2': 'learning_areas',
  'munyaka_learning_areas': 'learning_areas',
  'learning_areas': 'learning_areas',
  'cbc_learning_areas': 'learning_areas',
  'munyaka_cbc_learning_area_clusters': 'learning_areas',
  // Attendance
  'munyaka_attendance_records': 'attendance_records',
  'munyaka_attendance': 'attendance_records',
  'attendance_records': 'attendance_records',
  'student_attendance': 'attendance_records',
  'attendance': 'attendance_records',
  'daily_roll_call': 'attendance_records',
  'school_attendance_logs': 'attendance_records',
  'munyaka_staff_attendance': 'staff_attendance',
  'munyaka_teacher_attendance': 'staff_attendance',
  'munyaka_teacher_checkins': 'staff_attendance',
  'munyaka_staff_checkins': 'staff_attendance',
  'munyaka_checkins': 'staff_attendance',
  // Library / ICT / science / store
  'munyaka_library_inventory': 'library_records',
  'munyaka_library_books': 'library_records',
  'munyaka_library_circulation': 'library_records',
  'munyaka_library_loans': 'library_records',
  'school_library_inventory_v1': 'library_records',
  'school_library_logs_v1': 'library_records',
  'textbook_inventory': 'library_records',
  'library_inventory': 'library_records',
  'library_books': 'library_records',
  'munyaka_ict_assets': 'ict_lab_records',
  'munyaka_ict_logs': 'ict_lab_records',
  'munyaka_ict_lab': 'ict_lab_records',
  'ict_hardware_inventory': 'ict_lab_records',
  'munyaka_lab_accessories': 'ict_lab_records',
  'ict_accessories': 'ict_lab_records',
  'munyaka_ict_maintenance': 'ict_lab_records',
  'ict_maintenance_logs': 'ict_lab_records',
  'munyaka_science_lab_inventory': 'science_lab',
  'munyaka_science_lab': 'science_lab',
  'munyaka_store': 'store_records',
  'store_inventory': 'store_records',
  'munyaka_stationery': 'store_records',
  'stationery': 'store_records',
  'munyaka_consumables': 'store_records',
  'consumables': 'store_records',
  'munyaka_equipment': 'store_records',
  'equipment': 'store_records',
  'munyaka_inventory': 'store_records',
  'munyaka_asset_logs': 'store_records',
  'munyaka_store_items': 'store_records',
  // Promotions / transfers / comms / events / games / canteen / visitors / discipline
  'munyaka_promotions': 'learner_promotions',
  'promotion_history': 'learner_promotions',
  'promotion_logs': 'learner_promotions',
  'learner_promotions': 'learner_promotions',
  'munyaka_transferred_archive': 'transferred_learners',
  'munyaka_transferred_learners': 'transferred_learners',
  'munyaka_communications': 'communications',
  'communications': 'communications',
  'announcements': 'communications',
  'broadcasts': 'communications',
  'munyaka_events_v2': 'events_notices',
  'munyaka_events': 'events_notices',
  'munyaka_notices': 'events_notices',
  'munyaka_notices_v2': 'events_notices',
  'munyaka_notices_board': 'events_notices',
  'munyaka_posters': 'posters',
  'munyaka_games_v1': 'games_hub',
  'munyaka:games:meta': 'games_hub',
  'munyaka_canteen': 'canteen_records',
  'canteen_records': 'canteen_records',
  'munyaka_cafeteria': 'canteen_records',
  'cafeteria_records': 'canteen_records',
  'munyaka_visitors': 'visitors',
  'visitor_logs': 'visitors',
  'security_visitor_logs': 'visitors',
  'munyaka_discipline': 'discipline_records',
  'discipline_records': 'discipline_records',
  'munyaka_behavior_records': 'discipline_records',
  'behavior_records': 'discipline_records',
  'munyaka_subscriptions': 'subscriptions',
  'munyaka_billing_settings': 'subscriptions',
};

/** Apply tombstone filtering for a storage key (no-op when nothing tombstoned). */
function applyTombstoneFilter<T>(key: string, value: T): T {
  if (!Array.isArray(value)) return value;
  const collection = KEY_TO_TOMBSTONE_COLLECTION[key];
  if (!collection) return value;
  // Library family: filter against the UNION of sibling tombstones
  // (`library_records` + `library` + `library_books`) so a book deleted
  // under either collection can never ride a stale mirror back in.
  if (
    collection === 'library_records' ||
    collection === 'library' ||
    collection === 'library_books'
  ) {
    const ids = new Set<string>();
    for (const sibling of ['library_records', 'library', 'library_books']) {
      for (const cid of tombstonedIdsFor(sibling)) ids.add(cid);
    }
    if (ids.size === 0) return value;
    return filterTombstoned(collection, value as any[], ids) as unknown as T;
  }
  const ids = tombstonedIdsFor(collection);
  if (ids.size === 0 && collection !== 'staff' && collection !== 'users') return value;
  return filterTombstoned(collection, value as any[], ids) as unknown as T;
}

function cacheGet<T>(key: string): T | null {
  if (memoryCache.has(key)) {
    return memoryCache.get(key) as T;
  }
  return null;
}

function cacheSet<T>(key: string, value: T): void {
  memoryCache.set(key, value);
}

// ─── Read (localStorage-first, cache-warmed) ────────────────────────────────

/**
 * Read a value from storage. Returns `fallback` if not found.
 *
 * Priority: memory cache → localStorage → fallback
 * Writes through to cache on every read from localStorage.
 */
export function readStorage<T>(key: string, fallback: T): T {
  // 1. Memory cache hit — still tombstone-filtered, so a record deleted
  //    after this key was cached can never be handed back.
  const cached = cacheGet<T>(key);
  if (cached !== null && cached !== undefined) {
    if (Array.isArray(cached)) {
      const cleaned = applyTombstoneFilter(key, cached);
      if (cleaned !== cached) cacheSet(key, cleaned);
      return cleaned;
    }
    return cached;
  }

  // 2. localStorage
  const ls = getLocalStorage();
  if (ls) {
    const raw = ls.getItem(key);
    if (raw != null) {
      const parsed = safeParse<T>(raw, fallback);
      if (parsed !== null && parsed !== undefined) {
        // Staff keys: never hand back a tombstoned (deleted) staff member,
        // even if a stale copy is still sitting in localStorage.
        if (STAFF_ARRAY_KEYS.has(key) && Array.isArray(parsed)) {
          const cleaned = filterDeletedStaff(parsed as any[]);
          cacheSet(key, cleaned as unknown as T);
          return cleaned as unknown as T;
        }
        // Unified tombstones: learners, exams, fees, grades, … — a deleted
        // record is filtered out of every read, cache or storage alike.
        const tombstoneCleaned = applyTombstoneFilter(key, parsed);
        cacheSet(key, tombstoneCleaned);
        return tombstoneCleaned;
      }
    }
  }

  // 3. Fallback (ensure array keys like school_learners_data and munyaka_students never return null)
  if ((key === 'school_learners_data' || key === 'munyaka_students' || key === 'munyaka_learners_db') && Array.isArray(fallback) && fallback.length === 0) {
    return [] as unknown as T;
  }

  return fallback;
}

/**
 * Async read from IndexedDB only (bypasses localStorage).
 * Use this when you need fresh data not yet in the cache.
 */
export async function idbRead<T>(storeName: string, key: string): Promise<T | undefined> {
  try {
    return await idbStore.get<T>(storeName, key);
  } catch {
    return undefined;
  }
}

// ─── Write (write-through: localStorage + IndexedDB + cache) ────────────────

/**
 * Persist a value to both localStorage and IndexedDB.
 * Always fires `notifyDataChanged` so React hooks re-subscribe correctly.
 *
 * NON-DESTRUCTIVE GUARD: For protected keys (grades, streams, learners,
 * transferred archive, staff, settings), an incoming empty payload ([] or {})
 * never overwrites existing non-empty data. A pre-operation snapshot is taken
 * before any write to a protected key so data can always be rolled back.
 */
export function writeStorage<T>(key: string, value: T): boolean {
  // Prevent writing null or undefined values to persistent store
  if (value === null || value === undefined) {
    console.warn(`[persistentStore] Attempted to write null/undefined to "${key}". Ignored.`);
    return false;
  }

  // Ensure learner arrays default to [] instead of null
  let valueToPersist = value;
  if ((key === 'school_learners_data' || key === 'munyaka_students' || key === 'munyaka_learners_db') && !Array.isArray(value)) {
    valueToPersist = ([] as unknown) as T;
  }

  // ── Non-destructive guard for protected keys ─────────────────────────────
  const protectedKey = PROTECTED_STORAGE_KEYS.includes(key as ProtectedKey);
  if (protectedKey) {
    // Take a safety snapshot before any write to a protected key.
    takePreOperationSnapshot();

    // Read the current value to compare.
    const ls = getLocalStorage();
    const currentRaw = ls ? ls.getItem(key) : null;
    let current: any = null;
    if (currentRaw) {
      try { current = JSON.parse(currentRaw); } catch { current = null; }
    }

    const incoming = valueToPersist as any;

    // If incoming is empty ([] or {}) and current is non-empty, BLOCK the write.
    // This prevents remote snapshots, empty payloads, or partial updates from
    // wiping grades, streams, learners, transferred archive, staff, or settings.
    if (isEmptyValue(incoming) && !isEmptyValue(current)) {
      console.warn(
        `[persistentStore] BLOCKED destructive write to "${key}": incoming payload is empty but existing data is non-empty. Data preserved.`,
      );
      return false;
    }

    // If incoming is an array and current is a non-empty array, merge by id
    // instead of replacing — preserves records that exist locally but not
    // in the incoming payload (e.g. transferred learners, archived learners).
    if (Array.isArray(incoming) && Array.isArray(current) && current.length > 0) {
      const merged = mergeArraysById(current, incoming);
      if (merged.length > 0) {
        valueToPersist = merged as unknown as T;
      }
    }

    // Staff keys: a deleted staff member must NEVER be merged back in by
    // the anti-wipe guard above (it preserves local-only records), nor by
    // an incoming payload that still carries them. Tombstoned records and
    // the synthetic `staff@munyaka.sc.ke` placeholder are always dropped.
    if (STAFF_ARRAY_KEYS.has(key) && Array.isArray(valueToPersist)) {
      valueToPersist = filterDeletedStaff(valueToPersist as any[]) as unknown as T;
    }

    // Unified tombstones: the anti-wipe merge above preserves local-only
    // records — a tombstoned record (learner, exam, fee, grade, …) must
    // never ride that merge back in, nor arrive via an incoming payload.
    if (Array.isArray(valueToPersist)) {
      valueToPersist = applyTombstoneFilter(key, valueToPersist);
    }

    // Grades keys: non-destructively merge any duplicate grade cards
    // (same name, different ids — e.g. created on two devices before
    // duplicate blocking existed) by unioning their streams. Nothing is
    // lost; the first record per name stays the base.
    if (
      (key === 'munyaka_grades' || key === 'configured_streams') &&
      Array.isArray(valueToPersist)
    ) {
      valueToPersist = mergeDuplicateGradeRecords(valueToPersist as any[]) as unknown as T;
    }
  }

  // Unified tombstones also bind non-protected array keys (marks, fees,
  // library, …): a tombstoned record is dropped before it is persisted,
  // cached, or diffed for sync — deletions can never resurrect.
  if (Array.isArray(valueToPersist)) {
    valueToPersist = applyTombstoneFilter(key, valueToPersist);
  }

  // ── Incremental-sync dirty tracking ──────────────────────────────────────
  // Diff the incoming array against the currently stored one (by record
  // identity, case-insensitive) and mark every NEW or CHANGED record
  // dirty so the next module sync pushes ONLY those records. Records
  // whose content is identical to what is already stored are NOT marked
  // — re-saving an unchanged array never dirties anything. Staff records
  // additionally get a fresh `updatedAt` stamp when they actually change.
  // This runs for every array write (staff, learners, grades, …) so all
  // add/edit paths are covered without touching each call site.
  if (Array.isArray(valueToPersist)) {
    try {
      const lsNow = getLocalStorage();
      const prevRaw = lsNow ? lsNow.getItem(key) : null;
      let prevList: any[] = [];
      if (prevRaw) {
        try {
          const p = JSON.parse(prevRaw);
          if (Array.isArray(p)) prevList = p;
        } catch { /* treat as empty */ }
      }
      const identityOf = (rec: any): string =>
        normalizeKey(
          rec?.id || rec?.admissionNumber || rec?.admissionNo || rec?.admNo ||
          rec?.learnerId || rec?.studentId || rec?.staffId || rec?.name || '',
        );
      const prevById = new Map<string, any>();
      prevList.forEach((rec: any, i: number) => {
        const id = identityOf(rec) || `_idx_${i}`;
        if (!prevById.has(id)) prevById.set(id, rec);
      });
      const isStaffKey = STAFF_ARRAY_KEYS.has(key);
      const collectionForKey = isStaffKey ? 'staff' : key;
      (valueToPersist as any[]).forEach((rec: any, i: number) => {
        if (!rec || typeof rec !== 'object') return;
        const id = identityOf(rec) || `_idx_${i}`;
        const prev = prevById.get(id);
        const changed = !prev || JSON.stringify(prev) !== JSON.stringify(rec);
        if (!changed) return;
        if (isStaffKey) {
          // Stamp updatedAt on the persisted copy + mark canonical id dirty.
          rec.updatedAt = new Date().toISOString();
          markDirty(staffSyncKey(rec));
        } else {
          const docId = String(rec.id || rec.admissionNumber || rec.admissionNo || rec.admNo || rec.learnerId || rec.studentId || rec.staffId || rec.name || '').trim();
          if (docId) markDirty(`${collectionForKey}/${docId}`);
        }
      });
    } catch {
      /* dirty tracking is best-effort — fingerprint compare still protects */
    }
  }

  const serialized = JSON.stringify(valueToPersist);

  // 1. localStorage (source of truth for synchronous reads)
  const ls = getLocalStorage();
  if (!ls) {
    console.warn(`[persistentStore] localStorage unavailable — write to "${key}" failed silently`);
  } else {
    try {
      ls.setItem(key, serialized);
    } catch (err) {
      if (isQuotaExceeded(err)) {
        handleQuotaError(key);
      } else {
        console.error(`[persistentStore] localStorage write failed for "${key}":`, err);
      }
    }
  }

  // 2. Memory cache
  cacheSet(key, valueToPersist);

  // 3. IndexedDB write-through (fire-and-forget with robust try/catch)
  // Staff keys: tombstoned records were already filtered above, so the
  // IDB `staff` store only ever receives live records from here.
  _idbWriteThru(key, valueToPersist).catch((err) => {
    // Gracefully handle IDB write failures (e.g. locked store, transaction abort)
    console.debug(`[persistentStore] IDB write-through background task caught error for "${key}":`, err);
  });

  // 4. Notify React subscribers
  notifyDataChanged(key);

  return true;
}

/**
 * Merge two arrays of records by id, preserving all fields from both sides.
 * Local records that are not in the incoming array are kept. Incoming records
 * overwrite local records with the same id. New incoming records are appended.
 * Transfer/archive flags (status, isTransferred, archived, transferDate),
 * stream names, grade levels, and teacher references are all preserved.
 */
function mergeArraysById<T extends Record<string, any>>(
  current: T[],
  incoming: T[],
): T[] {
  const merged = new Map<string, T>();

  // Identity key is case-insensitive so "ADM-001" and "adm-001" (or a
  // name differing only by case) merge into ONE record instead of
  // creating a duplicate. The stored record keeps its original casing.
  const identityKey = (rec: Record<string, any>): string =>
    normalizeKey(
      rec.id ||
      rec.admissionNumber ||
      rec.admissionNo ||
      rec.admNo ||
      rec.learnerId ||
      rec.studentId ||
      rec.staffId ||
      rec.name ||
      '',
    );

  // Start with all current records (preserves local-only data).
  for (const rec of current) {
    if (!rec || typeof rec !== 'object') continue;
    const id = identityKey(rec);
    if (id) merged.set(id, rec);
    else merged.set(`_idx_${merged.size}`, rec);
  }

  // Overlay incoming records — they win on id collision, but we preserve
  // any fields the incoming record doesn't carry (defense against partial
  // updates that only send a subset of fields).
  for (const rec of incoming) {
    if (!rec || typeof rec !== 'object') continue;
    const id = identityKey(rec);
    if (id && merged.has(id)) {
      const existing = merged.get(id)!;
      merged.set(id, { ...existing, ...rec });
    } else if (id) {
      merged.set(id, rec);
    } else {
      merged.set(`_idx_${merged.size}`, rec);
    }
  }

  return Array.from(merged.values());
}

/**
 * Dispatch a custom event so any subscribed hook recomputes.
 *
 * The Firestore auto-sync fan-out is deferred to a macrotask and batched:
 * previously every learner/library record called `queueMutation`
 * individually, and each call re-read, re-serialized and re-wrote the
 * ENTIRE pending-mutations queue (O(n²) main-thread work) synchronously
 * inside the notification path — a major contributor to the post-login
 * dashboard freeze. We now collect mutations and persist the queue once.
 */
export function notifyDataChanged(key?: string): void {
  if (typeof window === 'undefined') return;
  try {
    window.dispatchEvent(new CustomEvent('munyaka:data-changed', { detail: { key } }));
  } catch {
    /* no-op */
  }

  if (!key) return;
  const schedule =
    typeof window.requestIdleCallback === 'function'
      ? (cb: () => void) => window.requestIdleCallback(cb, { timeout: 2000 })
      : (cb: () => void) => window.setTimeout(cb, 0);

  schedule(() => {
    import('@/services/SyncEngine')
      .then(({ getPendingMutations, savePendingMutations, triggerDebouncedAutoSync }) => {
        const mutations: Array<{
          id: string;
          module: 'learners' | 'assessments' | 'library' | 'fees';
          action: 'set';
          docId: string;
          data: unknown;
          timestamp: number;
        }> = [];

        const push = (module: typeof mutations[number]['module'], docId: string, data: unknown) => {
          mutations.push({
            id: `${Date.now()}_${Math.random().toString(36).substr(2, 5)}`,
            module,
            action: 'set',
            docId,
            data,
            timestamp: Date.now(),
          });
        };

        try {
          const raw = localStorage.getItem(key);
          if (!raw) return;
          const parsed = JSON.parse(raw);

          if (key.includes('learner') || key.includes('student')) {
            if (Array.isArray(parsed)) {
              parsed.forEach((item: any) => {
                if (item && (item.id || item.admissionNumber)) {
                  push('learners', String(item.id || item.admissionNumber).replace(/[^a-z0-9_-]/gi, '_'), item);
                }
              });
            }
          } else if (key.includes('assessment') || key.includes('marks') || key.includes('score')) {
            push('assessments', `assessment_${key}_${Date.now()}`, { key, data: parsed, updatedAt: new Date().toISOString() });
          } else if (key.includes('library') || key.includes('book')) {
            if (Array.isArray(parsed)) {
              parsed.forEach((book: any) => {
                if (book && (book.id || book.isbn)) {
                  push('library', String(book.id || book.isbn).replace(/[^a-z0-9_-]/gi, '_'), book);
                }
              });
            }
          } else if (key.includes('fee') || key.includes('payment') || key.includes('transaction')) {
            push('fees', `fee_${key}_${Date.now()}`, { key, data: parsed, updatedAt: new Date().toISOString() });
          }
        } catch {
          return;
        }

        if (mutations.length === 0) return;
        try {
          savePendingMutations([...getPendingMutations(), ...mutations]);
          if (navigator.onLine) triggerDebouncedAutoSync();
        } catch {}
      })
      .catch(() => {});
  });
}

/**
 * Drop a key from the in-memory cache only (localStorage/IDB untouched).
 * Used by the staff purge so a stale cached staff array can never be
 * handed back by readStorage after deletion.
 */
export function invalidateStorageCache(key: string): void {
  memoryCache.delete(key);
}

/**
 * Re-exported so delete paths can drop stale cached arrays for every key
 * a collection mirrors (see `deleteEntity` in cascadeDelete.ts).
 */
export { KEY_TO_TOMBSTONE_COLLECTION };

/**
 * Drop-in replacement for localStorage.setItem with change notification.
 * Alias for writeStorage — call this from any mutation site.
 */
export function lsSet<T>(key: string, value: T): boolean {
  return writeStorage(key, value);
}

/**
 * Remove a key from all three layers.
 */
export function removeStorage(key: string): boolean {
  const ls = getLocalStorage();
  if (ls) {
    try {
      ls.removeItem(key);
    } catch (err) {
      console.error(`[persistentStore] Failed to remove "${key}":`, err);
      return false;
    }
  }
  memoryCache.delete(key);
  _idbDeleteByKey(key).catch(() => {});
  notifyDataChanged(key);
  return true;
}

/**
 * Wipe ALL app data from localStorage + IndexedDB + memory cache.
 */
export function clearAllStorage(): void {
  const ls = getLocalStorage();
  try {
    if (ls) ls.clear();
  } catch (err) {
    console.error('[persistentStore] Failed to clear storage:', err);
  }
  memoryCache.clear();
  // Clear every store in IDB
  const storeNames = [
    'learners', 'staff', 'staff_prereg', 'grades', 'streams', 'exam_types',
    'learning_areas', 'learning_area_clusters', 'assessment_scores', 'exams',
    'marks_records', 'fee_ledgers', 'fee_structures', 'transactions',
    'attendance_v2', 'staff_attendance', 'library_books', 'library_issues',
    'ict_assets', 'asset_logs', 'notices', 'messages', 'portfolio_artifacts',
    'promotions', 'transfers', 'system_settings', 'subscriptions',
  ];
  for (const name of storeNames) {
    idbStore.clearStore(name).catch(() => {});
  }
}

// ─── Async bulk operations (IndexedDB) ──────────────────────────────────────

/**
 * Read all records from an IndexedDB store.
 */
export async function idbGetAll<T>(storeName: string): Promise<T[]> {
  try {
    return await idbStore.getAll<T>(storeName);
  } catch {
    return [];
  }
}

/**
 * Write a single record to an IndexedDB store.
 */
export async function idbPut<T extends object>(storeName: string, value: T): Promise<void> {
  await idbStore.put(storeName, value);
}

/**
 * Write many records to an IndexedDB store in one transaction.
 */
export async function idbPutMany<T extends object>(storeName: string, records: T[]): Promise<void> {
  await idbStore.putMany(storeName, records);
}

/**
 * Delete a record from an IndexedDB store by key.
 */
export async function idbDelete(storeName: string, key: IDBValidKey): Promise<void> {
  await idbStore.delete(storeName, key);
}

// ─── Key → IDB store name mapping ───────────────────────────────────────────

/**
 * Maps localStorage keys to their corresponding IndexedDB store names.
 * Used by the write-through logic.
 */
const LS_KEY_TO_IDB_STORE: Record<string, string> = {
  'school_learners_data': 'learners',
  'munyaka_students': 'learners',
  'munyaka_students_master': 'learners',
  'munyaka_staff_directory': 'staff',
  'munyaka_staff': 'staff',
  'munyaka_staff_prereg': 'staff_prereg',
  'munyaka_grades': 'grades',
  'munyaka_exam_types': 'exam_types',
  'munyaka_learning_areas': 'learning_areas',
  'munyaka_cbc_learning_areas': 'learning_areas',
  'munyaka_assessment_scores': 'assessment_scores',
  'all_set_exams': 'exams',
  'munyaka_fee_structures': 'fee_structures',
  'munyaka_fees_records': 'fee_ledgers',
  'munyaka_student_fees': 'fee_ledgers',
  'munyaka_fees': 'fee_ledgers',
  'munyaka_payments': 'transactions',
  'munyaka_transactions': 'transactions',
  'munyaka_library_books': 'library_books',
  'munyaka_ict_assets': 'ict_assets',
  'munyaka_notices': 'notices',
  'munyaka_posters': 'notices',
  'munyaka_messages': 'messages',
  'munyaka_portfolio_artifacts': 'portfolio_artifacts',
  'munyaka_promotions': 'promotions',
  'munyaka_transfers': 'transfers',
  'munyaka_system_settings_v3': 'system_settings',
  'munyaka_subscriptions': 'subscriptions',
  'munyaka_billing_settings': 'subscriptions',
};

/**
 * Maps IndexedDB store names back to canonical localStorage keys.
 * Used when loading from IDB to warm the localStorage cache.
 */
const IDB_STORE_TO_LS_KEY: Record<string, string> = Object.fromEntries(
  Object.entries(LS_KEY_TO_IDB_STORE).map(([ls, idb]) => [idb, ls])
);

// ─── Internal IndexedDB write-through ───────────────────────────────────────

async function _idbWriteThru(key: string, value: unknown): Promise<void> {
  if (value === null || value === undefined) return;
  const storeName = LS_KEY_TO_IDB_STORE[key];
  if (!storeName) return;

  try {
    // value can be an array, object, or primitive
    if (Array.isArray(value)) {
      // Bulk-write each item individually so IDB's keyPath works correctly
      const records = value.filter((item): item is Record<string, unknown> =>
        item !== null && typeof item === 'object'
      );
      if (records.length > 0) {
        await idbStore.putMany(storeName, records);
      }
    } else if (typeof value === 'object') {
      // Single object with a keyPath field
      await idbStore.put(storeName, value as Record<string, unknown>);
    }
  } catch (err) {
    // Graceful fallback: catch IDB write-through failures (e.g. quota, locked store, transaction abort) without crashing
    console.debug(`[persistentStore] IDB write-through skipped/failed for "${key}":`, err);
  }
}

async function _idbDeleteByKey(key: string): Promise<void> {
  const storeName = LS_KEY_TO_IDB_STORE[key];
  if (!storeName) return;
  // We can't know the IDB key without parsing the data, so we clear the store.
  // This is acceptable because this function is only called from removeStorage()
  // which is typically for manual user actions (e.g. clearing an individual record).
  await idbStore.clearStore(storeName);
}

// ─── Seed data hydration ────────────────────────────────────────────────────

import { INITIAL_SEED_DATA } from '@/data/initialSeedData';

/**
 * Hydrate every primary store from INITIAL_SEED_DATA if localStorage is empty.
 * Called at app startup after migrations complete.
 *
 * DISABLED: No automatic seeding from INITIAL_SEED_DATA. When localStorage is empty,
 * state stays strictly as [] (pure empty state).
 */
export function hydrateFromSeed(): void {
  // Deliberately empty - no seeding from INITIAL_SEED_DATA
  // When localStorage is empty, state stays as [] (pure empty state)
}

// ─── Persistence helpers (typed CRUD, mirrors utils/storage.ts) ─────────────

export { generateId } from '@/utils/storage';

// ─── Typed store accessors ──────────────────────────────────────────────────

export interface Student {
  id: string;
  admNo?: string;
  admissionNumber?: string;
  name?: string;
  grade?: string;
  gradeLevel?: string;
  class?: string;
  stream?: string;
  classStream?: string;
  gender?: string;
  guardian?: string;
  phone?: string;
  status?: string;
  schoolId?: string;
  isArchived?: boolean;
  deletedAt?: string;
  assessment?: string;
  [key: string]: unknown;
}

export interface PaymentRecord {
  id: string;
  studentId?: string;
  studentName?: string;
  amount?: number;
  paid?: number;
  total?: number;
  method?: string;
  ref?: string;
  category?: string;
  date?: string;
  status?: string;
  [key: string]: unknown;
}

export interface UserSettings {
  general?: {
    schoolName?: string;
    motto?: string;
    postalAddress?: string;
    phone?: string;
    email?: string;
    location?: string;
    maintenanceMode?: boolean;
  };
  academic?: {
    activeYear?: string;
    activeTerm?: string;
    termStartDate?: string;
    termEndDate?: string;
    gradingScale?: Array<{
      level: string;
      descriptor: string;
      min: number;
      max: number;
      points: number;
    }>;
  };
  permissions?: Record<string, unknown>;
  geofence?: { lat: number; lng: number; radius: number };
  geofenceEnabled?: boolean;
  [key: string]: unknown;
}

export interface Subscription {
  id: string;
  plan?: string;
  status?: string;
  startDate?: string;
  endDate?: string;
  amount?: number;
  [key: string]: unknown;
}

export interface LearningAreaCluster {
  id: string;
  name: string;
  description?: string;
  learningAreas: Array<{
    id: string;
    name: string;
    type: 'Core' | 'Elective';
    periodsPerWeek?: number;
    description?: string;
  }>;
}

export const STORAGE_KEYS = {
  STUDENTS: 'school_learners_data',
  STUDENTS_LEGACY: 'munyaka_students',
  CBC_LEARNING_AREAS: 'munyaka_learning_areas',
  PAYMENT_RECORDS: 'munyaka_fees_records',
  TRANSACTIONS: 'munyaka_transactions',
  USER_SETTINGS: 'munyaka_system_settings_v3',
  SUBSCRIPTIONS: 'munyaka_subscriptions',
  BILLING_SETTINGS: 'munyaka_billing_settings',
  STAFF: 'munyaka_staff_directory',
  STAFF_PREREG: 'munyaka_staff_prereg',
  ATTENDANCE: 'munyaka_attendance_records',
  GRADES: 'munyaka_grades',
  EXAM_TYPES: 'munyaka_exam_types',
  ASSESSMENT_SCORES: 'munyaka_assessment_scores',
  LIBRARY_BOOKS: 'munyaka_library_books',
  ICT_ASSETS: 'munyaka_ict_assets',
  HYDRATION_DONE: 'munyaka_hydration_done',
  SCHEMA_VERSION: 'munyaka_schema_version',
  APP_SEED_VERSION: 'app_seed_version',
} as const;

export const CURRENT_SCHEMA_VERSION_PERSISTENT = 'persistent-storage-v1';

// ─── Typed read helpers ─────────────────────────────────────────────────────

export function getStudents(): Student[] {
  return readStorage<Student[]>(STORAGE_KEYS.STUDENTS, []);
}

export function getLearningAreas(): LearningAreaCluster[] {
  return readStorage<LearningAreaCluster[]>(STORAGE_KEYS.CBC_LEARNING_AREAS, []);
}

export function getPaymentRecords(): PaymentRecord[] {
  return readStorage<PaymentRecord[]>(STORAGE_KEYS.PAYMENT_RECORDS, []);
}

export function getTransactions(): PaymentRecord[] {
  return readStorage<PaymentRecord[]>(STORAGE_KEYS.TRANSACTIONS, []);
}

export function getUserSettings(): UserSettings {
  return readStorage<UserSettings>(STORAGE_KEYS.USER_SETTINGS, {} as UserSettings);
}

export function getSubscriptions(): Subscription[] {
  return readStorage<Subscription[]>(STORAGE_KEYS.SUBSCRIPTIONS, []);
}

// ─── Typed write helpers ─────────────────────────────────────────────────────

export function setStudents(students: Student[]): boolean {
  const ok = writeStorage(STORAGE_KEYS.STUDENTS, students);
  if (ok) writeStorage(STORAGE_KEYS.STUDENTS_LEGACY, students);
  return ok;
}

export function setLearningAreas(areas: LearningAreaCluster[]): boolean {
  return writeStorage(STORAGE_KEYS.CBC_LEARNING_AREAS, areas);
}

export function setPaymentRecords(records: PaymentRecord[]): boolean {
  return writeStorage(STORAGE_KEYS.PAYMENT_RECORDS, records);
}

export function setTransactions(txs: PaymentRecord[]): boolean {
  return writeStorage(STORAGE_KEYS.TRANSACTIONS, txs);
}

export function setUserSettings(settings: UserSettings): boolean {
  return writeStorage(STORAGE_KEYS.USER_SETTINGS, settings);
}

export function setSubscriptions(subs: Subscription[]): boolean {
  return writeStorage(STORAGE_KEYS.SUBSCRIPTIONS, subs);
}

export function patchUserSettings(patch: Partial<UserSettings>): boolean {
  const current = getUserSettings();
  const merged: UserSettings = { ...current, ...patch };
  return writeStorage(STORAGE_KEYS.USER_SETTINGS, merged);
}

// ─── Storage size inspection ─────────────────────────────────────────────────

export function getStorageSizes(): Record<string, number> {
  const ls = getLocalStorage();
  if (!ls) return {};
  const out: Record<string, number> = {};
  for (let i = 0; i < ls.length; i++) {
    const k = ls.key(i);
    if (!k) continue;
    out[k] = (ls.getItem(k) ?? '').length;
  }
  return out;
}

export function isHydrated(): boolean {
  const ls = getLocalStorage();
  if (!ls) return false;
  return ls.getItem(STORAGE_KEYS.HYDRATION_DONE) === 'true';
}

export function markHydrated(): void {
  writeStorage(STORAGE_KEYS.HYDRATION_DONE, true);
  writeStorage(STORAGE_KEYS.SCHEMA_VERSION, CURRENT_SCHEMA_VERSION_PERSISTENT);
}
