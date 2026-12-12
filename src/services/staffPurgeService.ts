/**
 * staffPurgeService.ts — Unified staff deletion.
 *
 * One purge path shared by the Staff & Teacher Registry and the Admin
 * Control Center (Unified Auth), so deleting a person from either screen
 * removes them everywhere, identically:
 *
 *   1. Collect every identifier/alias of the target from ALL local stores
 *      (records for the same person often carry different ids per store).
 *   2. Persist a tombstone (`deletedStaffTombstones`) so seeding, sync
 *      pulls and anti-wipe merges can never resurrect them.
 *   3. Remove matching records from every staff/auth localStorage key,
 *      including `munyaka_central_db.staff` and the `munyaka_users`
 *      object-map (keyed by email / staffId).
 *   4. Scrub backup snapshots so a restore cannot bring them back.
 *   5. Drop queued sync mutations that would re-create the record, and
 *      queue explicit Firestore deletes for the `staff` and `users`
 *      collections (school-scoped + top-level) when online.
 *   6. Delete matching records from the IndexedDB `staff` store.
 *   7. Revoke the person's session if they are signed in on this device.
 *
 * The local purge is synchronous and complete even offline; Firestore
 * deletes are best-effort (queued for the next flush when offline).
 */

import { db } from '@/config/firebase';
import { doc, deleteDoc } from 'firebase/firestore';
import { getActiveSchoolId } from '@/services/granularFirestoreSync';
import { idbStore } from '@/services/idbStore';
import { invalidateStorageCache } from '@/services/persistentStore';
import { deleteEntity } from '@/services/cascadeDelete';
import { getCanonicalStaffId } from '@/utils/staffCanonicalUtils';
import {
  STAFF_STORAGE_KEYS,
  addStaffTombstone,
  collectStaffIdentifiers,
  isCurrentSessionStaff,
  type StaffTombstone,
} from '@/utils/staffTombstones';
import { PENDING_SYNC_KEY } from '@/utils/storage';

export interface StaffPurgeResult {
  /** The merged record that was purged (all aliases combined). */
  target: any;
  tombstone: StaffTombstone | null;
  /** localStorage keys that had at least one record removed. */
  cleanedKeys: string[];
  /** Firestore document ids deleted (or queued) across collections. */
  firestoreDocIds: string[];
  /** True when the purged person was signed in on this device. */
  sessionRevoked: boolean;
}

const SESSION_KEYS = [
  'munyaka_current_user',
  'munyaka_session',
  'munyaka_auth_user',
  'munyaka_current_staff',
  'munyaka_user',
  'munyaka_admin_session',
];

/** Sync queues that must never re-create a deleted staff record. */
const SYNC_QUEUE_KEYS = [
  PENDING_SYNC_KEY, // munyaka_pending_sync (utils/storage outbox)
  'jamlyan_universal_sync_queue_v1',
  'munyaka_offline_pending_mutations',
  'munyaka_sync_queue',
  'jamlyan_firestore_sync_queue_v1',
  'jamlyan_granular_firestore_sync_queue_v3',
] as const;

const norm = (v: unknown): string => String(v ?? '').trim().toLowerCase();

function parseArray(raw: string | null): any[] | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** Does this record match any of the collected identifiers? */
function recordMatches(record: any, ids: Set<string>, emails: Set<string>): boolean {
  if (!record || typeof record !== 'object') return false;
  const found = collectStaffIdentifiers(record);
  if (found.ids.some((v) => ids.has(v) || emails.has(v))) return true;
  if (found.emails.some((v) => emails.has(v) || ids.has(v))) return true;
  return false;
}

/**
 * Gather every record (across all staff stores) that belongs to the same
 * person as `seed`, merging their identifiers so the purge matches even
 * when stores disagree on the id.
 */
function collectTargetRecords(seed: any): { merged: any; ids: Set<string>; emails: Set<string> } {
  const ids = new Set<string>();
  const emails = new Set<string>();
  const absorb = (rec: any) => {
    const found = collectStaffIdentifiers(rec);
    found.ids.forEach((v) => ids.add(v));
    found.emails.forEach((v) => emails.add(v));
  };

  absorb(seed);
  // Canonical Firestore doc id is itself an identifier other stores may use.
  try {
    const canonical = norm(getCanonicalStaffId(seed));
    if (canonical) ids.add(canonical);
  } catch {
    /* ignore */
  }

  // Two passes: absorbing a matched record can surface new identifiers
  // (e.g. a different email in the auth store) that match further records.
  for (let pass = 0; pass < 3; pass++) {
    let grew = false;
    for (const key of STAFF_STORAGE_KEYS) {
      const list = parseArray(localStorage.getItem(key));
      if (!list) continue;
      for (const rec of list) {
        if (!recordMatches(rec, ids, emails)) continue;
        const before = ids.size + emails.size;
        absorb(rec);
        if (ids.size + emails.size > before) grew = true;
      }
    }
    // munyaka_users is an object map keyed by email/staffId.
    try {
      const raw = localStorage.getItem('munyaka_users');
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          for (const rec of Object.values(parsed)) {
            if (!recordMatches(rec, ids, emails)) continue;
            const before = ids.size + emails.size;
            absorb(rec);
            if (ids.size + emails.size > before) grew = true;
          }
        }
      }
    } catch {
      /* ignore */
    }
    if (!grew) break;
  }

  const merged: any = { ...(seed || {}) };
  // Keep the richest identity fields for Firestore doc-id derivation.
  if (!merged.email) {
    const firstEmail = Array.from(emails).find((e) => e.includes('@'));
    if (firstEmail) merged.email = firstEmail;
  }
  return { merged, ids, emails };
}

/** Remove matching records from one localStorage array key. */
function purgeArrayKey(key: string, ids: Set<string>, emails: Set<string>): boolean {
  const raw = localStorage.getItem(key);
  const list = parseArray(raw);
  if (!list) return false;
  const kept = list.filter((rec) => !recordMatches(rec, ids, emails));
  if (kept.length === list.length) return false;
  try {
    localStorage.setItem(key, JSON.stringify(kept));
  } catch {
    /* quota — best effort */
  }
  return true;
}

/** Remove matching entries from the `munyaka_users` object map. */
function purgeUsersObjectMap(ids: Set<string>, emails: Set<string>): boolean {
  try {
    const raw = localStorage.getItem('munyaka_users');
    if (!raw) return false;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false;
    let changed = false;
    for (const [mapKey, rec] of Object.entries(parsed)) {
      const keyNorm = norm(mapKey);
      if (
        ids.has(keyNorm) ||
        emails.has(keyNorm) ||
        recordMatches(rec, ids, emails)
      ) {
        delete parsed[mapKey];
        changed = true;
      }
    }
    if (changed) localStorage.setItem('munyaka_users', JSON.stringify(parsed));
    return changed;
  } catch {
    return false;
  }
}

/** Remove the person from `munyaka_central_db.staff` if present. */
function purgeCentralDb(ids: Set<string>, emails: Set<string>): boolean {
  try {
    const raw = localStorage.getItem('munyaka_central_db');
    if (!raw) return false;
    const central = JSON.parse(raw);
    if (!central || !Array.isArray(central.staff)) return false;
    const kept = central.staff.filter((rec: any) => !recordMatches(rec, ids, emails));
    if (kept.length === central.staff.length) return false;
    central.staff = kept;
    localStorage.setItem('munyaka_central_db', JSON.stringify(central));
    return true;
  } catch {
    return false;
  }
}

/**
 * Scrub pre-operation backup snapshots (`munyaka_backup_<key>_<ts>`) so a
 * later restore cannot resurrect the deleted person.
 */
function purgeBackupSnapshots(ids: Set<string>, emails: Set<string>): void {
  try {
    const keys: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith('munyaka_backup_') && !k.startsWith('munyaka_backup_index_')) {
        keys.push(k);
      }
    }
    for (const key of keys) {
      const list = parseArray(localStorage.getItem(key));
      if (!list) continue;
      const kept = list.filter((rec) => !recordMatches(rec, ids, emails));
      if (kept.length !== list.length) {
        try {
          localStorage.setItem(key, JSON.stringify(kept));
        } catch {
          /* ignore */
        }
      }
    }
  } catch {
    /* ignore */
  }
}

/**
 * Drop queued sync mutations that would re-create the deleted person, and
 * append explicit delete mutations so the cloud copy is removed on the
 * next flush (works offline too — the queue persists).
 */
function scrubSyncQueues(
  ids: Set<string>,
  emails: Set<string>,
  firestoreDocIds: string[],
  schoolId: string,
): void {
  for (const queueKey of SYNC_QUEUE_KEYS) {
    try {
      const raw = localStorage.getItem(queueKey);
      if (!raw) continue;
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) continue;

      const kept = parsed.filter((item: any) => {
        if (!item || typeof item !== 'object') return true;
        // utils/storage outbox shape: { id, type, action, payload }
        const payload = item.payload;
        if (payload && recordMatches(payload, ids, emails)) return false;
        if (item.type === 'staff' && ids.has(norm(item.id))) return false;
        // Universal queue shape: { collectionPath, docId, action, data }
        const collectionPath = String(item.collectionPath || '');
        const docId = String(item.docId || '');
        const isStaffOrUsers =
          collectionPath.endsWith('/staff') ||
          collectionPath.endsWith('/users') ||
          collectionPath === 'staff' ||
          collectionPath === 'users';
        if (isStaffOrUsers) {
          if (firestoreDocIds.includes(docId)) return false;
          if (item.data && recordMatches(item.data, ids, emails)) return false;
          if (ids.has(norm(docId)) || emails.has(norm(docId))) return false;
        }
        // SyncEngine shape: { module: 'users', docId, data }
        if (item.module === 'users' && item.data && recordMatches(item.data, ids, emails)) {
          return false;
        }
        return true;
      });

      // Append explicit deletes for the universal queue so the cloud docs
      // are removed even if we are currently offline.
      if (queueKey === 'jamlyan_universal_sync_queue_v1') {
        const now = Date.now();
        for (const docId of firestoreDocIds) {
          for (const collection of ['staff', 'users']) {
            kept.push({
              id: `${now}_${Math.random().toString(36).slice(2, 8)}`,
              moduleKey: collection === 'staff' ? 'staff' : 'users',
              collectionPath: `schools/${schoolId}/${collection}`,
              docId,
              action: 'delete',
              queuedAt: now,
              attempts: 0,
            });
          }
        }
      }

      if (kept.length !== parsed.length) {
        localStorage.setItem(queueKey, JSON.stringify(kept));
      }
    } catch {
      /* ignore malformed queues */
    }
  }
}

/** Delete matching records from the IndexedDB `staff` store (best-effort). */
async function purgeIdbStaff(ids: Set<string>, emails: Set<string>): Promise<void> {
  try {
    const all = await idbStore.getAll<any>('staff');
    for (const rec of all || []) {
      if (recordMatches(rec, ids, emails)) {
        const key = (rec as any)?.id;
        if (key != null) {
          try {
            await idbStore.delete('staff', key as IDBValidKey);
          } catch {
            /* ignore */
          }
        }
      }
    }
  } catch {
    /* IDB unavailable — localStorage purge already applied */
  }
}

/** Derive every Firestore doc id this person may exist under. */
function deriveFirestoreDocIds(target: any, ids: Set<string>): string[] {
  const docIds = new Set<string>();
  const add = (v: unknown) => {
    const s = String(v ?? '').trim();
    if (s) docIds.add(s);
  };

  add(target?.id);
  add(target?.staffId || target?.staff_id);
  add(target?.canonicalId);
  try {
    add(getCanonicalStaffId(target));
  } catch {
    /* ignore */
  }
  // FirestoreSyncTab writes `staff_<canonical-slug>` doc ids.
  try {
    const canonical = getCanonicalStaffId(target);
    add(`staff_${String(canonical).toLowerCase().replace(/[^a-z0-9]/g, '_')}`);
  } catch {
    /* ignore */
  }
  // SyncEngine writes users under MUN-#### ids.
  for (const v of ids) {
    if (/^mun-\d+$/i.test(v)) add(v.toUpperCase());
  }
  return Array.from(docIds);
}

/** Best-effort immediate Firestore deletes (school-scoped + top-level). */
async function deleteFirestoreDocs(docIds: string[], schoolId: string): Promise<void> {
  if (!docIds.length) return;
  const paths: Array<[string, string]> = [];
  for (const docId of docIds) {
    paths.push(['staff', docId]);
    paths.push(['users', docId]);
    paths.push([`schools/${schoolId}/staff`, docId]);
    paths.push([`schools/${schoolId}/users`, docId]);
  }
  await Promise.allSettled(
    paths.map(([collectionPath, docId]) =>
      deleteDoc(doc(db, `${collectionPath}/${docId}`)),
    ),
  );
}

/** Revoke the session if the purged person is signed in on this device. */
function revokeSessionIfTarget(ids: Set<string>, emails: Set<string>): boolean {
  let revoked = false;
  for (const key of SESSION_KEYS) {
    try {
      const raw = localStorage.getItem(key);
      if (!raw) continue;
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && recordMatches(parsed, ids, emails)) {
        localStorage.removeItem(key);
        revoked = true;
      }
    } catch {
      /* ignore */
    }
  }
  return revoked;
}

/**
 * Purge a staff member from every store. Synchronous local purge +
 * tombstone; IndexedDB and Firestore cleanup run alongside (Firestore
 * deletes are also queued in the universal sync queue for offline flush).
 *
 * Returns null when the target is the currently signed-in user — callers
 * should disable/hide the delete action for that row instead.
 */
export async function purgeStaffMember(seed: any): Promise<StaffPurgeResult | null> {
  if (!seed || typeof seed !== 'object') return null;
  if (isCurrentSessionStaff(seed)) return null;

  const { merged, ids, emails } = collectTargetRecords(seed);
  if (ids.size === 0 && emails.size === 0) return null;

  // 0. Unified cascade delete — tombstones the canonical id (+ every
  //    alias) in the shared registry, scrubs attendance/check-in lists,
  //    allocations and backup snapshots, queues the 4-segment Firestore
  //    deletes (`schools/<school>/staff/<id>` + `users` mirror), cleans
  //    `lastSyncedHashes`, and fires the reactive fan-out. The detailed
  //    local purge below then removes the remaining auth-store mirrors
  //    (object maps, central DB) exactly as before.
  const cascade = await deleteEntity('staff', merged.id || merged.staffId || merged.email, {
    record: merged,
    identifiers: [...ids, ...emails],
    docIds: deriveFirestoreDocIds(merged, ids),
    mirrorCollections: ['users'],
    includeTopLevel: true,
    skipLocalPurge: false,
  });

  // 1. Tombstone FIRST — every later merge/pull filters on this.
  const tombstone = addStaffTombstone(merged);

  // 2. localStorage mirrors (staff arrays + auth stores).
  const cleanedKeys: string[] = [];
  for (const key of STAFF_STORAGE_KEYS) {
    if (key === 'munyaka_users') continue; // handled as object map below
    if (purgeArrayKey(key, ids, emails)) cleanedKeys.push(key);
  }
  if (purgeUsersObjectMap(ids, emails)) cleanedKeys.push('munyaka_users');
  if (purgeCentralDb(ids, emails)) cleanedKeys.push('munyaka_central_db');

  // Drop stale in-memory cache entries so readStorage can never hand the
  // deleted person back from persistentStore's cache.
  for (const key of STAFF_STORAGE_KEYS) {
    try {
      invalidateStorageCache(key);
    } catch {
      /* ignore */
    }
  }

  // 3. Backup snapshots can no longer resurrect them.
  purgeBackupSnapshots(ids, emails);

  // 4. Firestore doc ids + queue scrubbing (offline-safe deletes queued).
  const schoolId = getActiveSchoolId();
  const firestoreDocIds = deriveFirestoreDocIds(merged, ids);
  scrubSyncQueues(ids, emails, firestoreDocIds, schoolId);

  // 5. Session revocation for this device.
  const sessionRevoked = revokeSessionIfTarget(ids, emails);

  // 6. IndexedDB + Firestore (best-effort, awaited so callers can toast
  //    accurately; failures never undo the local purge).
  await purgeIdbStaff(ids, emails);
  if (typeof navigator === 'undefined' || navigator.onLine) {
    await deleteFirestoreDocs(firestoreDocIds, schoolId);
  }

  // 7. Notify every listener (same-tab + cross-tab via storage events).
  try {
    window.dispatchEvent(new Event('munyaka_staff_updated'));
    window.dispatchEvent(new Event('staff-changed'));
    window.dispatchEvent(new CustomEvent('munyaka:data-changed', { detail: { key: 'munyaka_staff' } }));
    window.dispatchEvent(new CustomEvent('jamlyan:universal-queue-updated', { detail: {} }));
  } catch {
    /* ignore */
  }

  void cascade;
  return { target: merged, tombstone, cleanedKeys, firestoreDocIds, sessionRevoked };
}
