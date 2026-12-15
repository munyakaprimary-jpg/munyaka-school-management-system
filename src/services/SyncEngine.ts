/**
 * SyncEngine for Firestore cloud synchronization with debounced auto-sync, offline queueing, and reconnect listeners.
 */
import { db } from '@/lib/firebaseClient';
import { collection, doc, setDoc, writeBatch, deleteDoc } from 'firebase/firestore';
import { pullCollectionGoverned } from '@/services/centralizedPull';
import {
  isEmptyValue,
} from '@/utils/dataBackup';
import { sanitizeDocument } from '@/utils/firestoreSanitize';
import {
  fingerprintPayload,
  isUnchanged,
  hasSyncedHash,
  recordSyncedHash,
  clearDirty,
} from '@/services/incrementalSyncEngine';
import { isRecordTombstoned } from '@/utils/deletedTombstones';
import { firestoreErrorHint } from '@/services/firestoreTransport';

export interface ConnectionStatus {
  isOnline: boolean;
  serverReachable: boolean;
  latency: number | null;
  lastChecked: Date;
  serverUrl: string | null;
}

interface PendingMutation {
  id: string;
  module: 'learners' | 'transfers' | 'assessments' | 'library' | 'fees' | 'communication' | 'events' | 'timetables' | 'users';
  action: 'set' | 'delete';
  docId: string;
  data?: any;
  timestamp: number;
  attempts?: number;
}

const PENDING_MUTATIONS_KEY = 'munyaka_offline_pending_mutations';
const LAST_SYNC_STATUS_KEY = 'munyaka_last_sync_status';
const DEAD_LETTER_KEY = 'munyaka_sync_engine_dead_letter_v1';

/** Firestore codes that will never succeed on retry with the same payload. */
const SYNC_ENGINE_NON_TRANSIENT_CODES = new Set([
  'invalid-argument',
  'permission-denied',
  'not-found',
  'already-exists',
  'failed-precondition',
  'out-of-range',
  'unimplemented',
  'data-loss',
]);

/** Max push attempts per queued mutation before it is dead-lettered. */
const SYNC_ENGINE_MAX_ATTEMPTS = 3;

/** In-flight flush promise — overlapping callers coalesce onto one round. */
let flushInFlight: Promise<{ successCount: number; failedCount: number }> | null = null;

export const getPendingMutations = (): PendingMutation[] => {
  try {
    const raw = localStorage.getItem(PENDING_MUTATIONS_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
};

export const savePendingMutations = (mutations: PendingMutation[]) => {
  try {
    localStorage.setItem(PENDING_MUTATIONS_KEY, JSON.stringify(mutations));
    window.dispatchEvent(new CustomEvent('munyaka:pending-mutations-updated', { detail: { count: mutations.length } }));
  } catch (err) {
    console.error('Failed to save pending mutations:', err);
  }
};

export const queueMutation = (mutation: Omit<PendingMutation, 'id' | 'timestamp'>) => {
  const mutations = getPendingMutations();
  const newMut: PendingMutation = {
    ...mutation,
    id: `${Date.now()}_${Math.random().toString(36).substr(2, 5)}`,
    timestamp: Date.now()
  };
  mutations.push(newMut);
  savePendingMutations(mutations);

  // Trigger debounced auto-sync if online
  if (navigator.onLine) {
    triggerDebouncedAutoSync();
  }
};

let debounceTimer: any = null;

export const triggerDebouncedAutoSync = () => {
  if (debounceTimer) {
    clearTimeout(debounceTimer);
  }
  debounceTimer = setTimeout(async () => {
    await flushOfflineQueue();
  }, 2000); // 2 second debounce
};

export const flushOfflineQueue = async (): Promise<{ successCount: number; failedCount: number }> => {
  if (!navigator.onLine) {
    return { successCount: 0, failedCount: 0 };
  }

  // Single-flight: overlapping callers (online/focus/visibility bursts +
  // the debounced auto-sync) coalesce onto the same in-flight round.
  if (flushInFlight) return flushInFlight;
  const run = flushOfflineQueueOnce();
  flushInFlight = run;
  try {
    return await run;
  } finally {
    if (flushInFlight === run) flushInFlight = null;
  }
};

async function flushOfflineQueueOnce(): Promise<{ successCount: number; failedCount: number }> {
  if (!navigator.onLine) {
    return { successCount: 0, failedCount: 0 };
  }

  const mutations = getPendingMutations();
  if (mutations.length === 0) {
    return { successCount: 0, failedCount: 0 };
  }

  let successCount = 0;
  let failedCount = 0;
  const remainingMutations: PendingMutation[] = [];
  const deadLetter: Array<{ module: string; docId: string; action: string; code: string; message: string; attempts: number }> = [];

  // Single configured Firestore instance (long-polling + persistence).
  // Never fall back to getFirestore() — that would initialize Firestore
  // with default settings and break the configured transport.
  const dbInstance = db;

  for (const mut of mutations) {
    const attempts = (mut.attempts || 0) + 1;
    try {
      let colName = mut.module;
      if (mut.module === 'learners') colName = 'learners' as any;
      if (mut.module === 'transfers') colName = 'transfers' as any;
      if (mut.module === 'assessments') colName = 'assessment_marks' as any;
      if (mut.module === 'library') colName = 'library_books' as any;
      if (mut.module === 'fees') colName = 'fees' as any;
      if (mut.module === 'communication') colName = 'communications' as any;
      if (mut.module === 'events') colName = 'events_notices' as any;
      if (mut.module === 'timetables') colName = 'timetables' as any;
      if (mut.module === 'users') colName = 'users' as any;

      const docRef = doc(dbInstance, colName, mut.docId);

      // Unified tombstone binding: a queued `set` for a tombstoned record
      // must never resurrect it in Firestore — drop it (the explicit
      // 4-segment delete queued by `deleteEntity` owns removal).
      if (
        mut.action === 'set' &&
        mut.data &&
        isRecordTombstoned(String(colName), { ...mut.data, id: mut.docId })
      ) {
        successCount++;
        continue;
      }

      if (mut.action === 'delete') {
        await deleteDoc(docRef);
      } else if (mut.action === 'set' && mut.data) {
        // NON-DESTRUCTIVE GUARD: Never push an empty payload ({} or []) to
        // Firestore — that would wipe the remote document with merge: true.
        const incoming = mut.data as any;
        const isEmptyIncoming =
          incoming == null ||
          (Array.isArray(incoming) && incoming.length === 0) ||
          (typeof incoming === 'object' && Object.keys(incoming).length === 0);
        if (isEmptyIncoming) {
          console.warn(
            `[SyncEngine] BLOCKED empty payload push to ${mut.module}/${mut.docId}. Data preserved.`,
          );
          failedCount++;
          remainingMutations.push({ ...mut, attempts });
          continue;
        }
        await setDoc(docRef, sanitizeDocument({ ...mut.data, lastSyncedAt: new Date().toISOString() }, `${colName}/${mut.docId}`), { merge: true });
      }
      successCount++;
    } catch (err: any) {
      const raw = String(err?.code || err?.message || 'unknown');
      const bare = raw.includes('/') ? raw.split('/').pop() || raw : raw;
      const code = bare.toLowerCase();
      const nonTransient = SYNC_ENGINE_NON_TRANSIENT_CODES.has(code);

      console.error(
        `[SyncEngine] Failed to flush mutation for ${mut.module} (${mut.docId}) (${code}): ${firestoreErrorHint(code)}`,
        err,
      );

      if (nonTransient || attempts >= SYNC_ENGINE_MAX_ATTEMPTS) {
        // Permanent failure (or retries exhausted): dead-letter instead of
        // looping forever. The mutation stays visible for inspection but
        // is removed from the active retry queue.
        deadLetter.push({
          module: mut.module,
          docId: mut.docId,
          action: mut.action,
          code,
          message: String(err?.message || err),
          attempts,
        });
        failedCount++;
      } else {
        // Transient failure: keep in queue with incremented attempts for
        // the next flush round (online/focus/visibility or debounced auto-sync).
        remainingMutations.push({ ...mut, attempts });
        failedCount++;
      }
    }
  }

  // Persist dead-lettered mutations (best-effort) so they can be
  // inspected/retried manually via the Sync UI.
  try {
    const raw = localStorage.getItem(DEAD_LETTER_KEY);
    const list: any[] = raw ? JSON.parse(raw) : [];
    const arr = Array.isArray(list) ? list : [];
    for (const d of deadLetter) {
      arr.push({ ...d, deadLetteredAt: new Date().toISOString() });
    }
    // Cap the dead-letter store.
    while (arr.length > 50) arr.shift();
    localStorage.setItem(DEAD_LETTER_KEY, JSON.stringify(arr));
  } catch {
    /* best-effort */
  }

  savePendingMutations(remainingMutations);

  try {
    localStorage.setItem(LAST_SYNC_STATUS_KEY, JSON.stringify({
      lastSyncedAt: new Date().toISOString(),
      successCount,
      failedCount,
      pendingCount: remainingMutations.length
    }));
    window.dispatchEvent(new CustomEvent('munyaka:sync-status-updated', {
      detail: { pendingCount: remainingMutations.length, lastSynced: new Date() }
    }));
  } catch {}

  return { successCount, failedCount };
};

// Initialize auto-sync listeners on window load / reconnect
export const initAutoSyncListeners = () => {
  if (typeof window === 'undefined') return () => {};

  const handleOnline = () => {
    console.log('App came online, flushing pending Firestore mutations...');
    flushOfflineQueue();
  };

  window.addEventListener('online', handleOnline);

  // Periodic check if there are pending mutations and we are online
  const interval = setInterval(() => {
    if (navigator.onLine && getPendingMutations().length > 0) {
      flushOfflineQueue();
    }
  }, 30000);

  return () => {
    window.removeEventListener('online', handleOnline);
    clearInterval(interval);
  };
};

// ─── Firestore auto-sync lifecycle (LAN heartbeat retired) ────────────────────
// The legacy LAN auto-sync/heartbeat/register-device functions have been
// removed. What remains is the Firestore offline-queue flush on reconnect,
// which is the official sync path (alongside Pull / Sync (N) and the
// Teacher QR / .json Sync Packages).

export const startAutoSync = (_syncInterval = 30000) => {
  return initAutoSyncListeners();
};
export const stopAutoSync = () => {};
export const setupAutoSyncOnReconnect = () => {
  return initAutoSyncListeners();
};

export const subscribeToConnectionStatus = (callback: (status: ConnectionStatus) => void) => {
  const update = () => {
    callback({
      isOnline: navigator.onLine,
      serverReachable: navigator.onLine,
      latency: null,
      lastChecked: new Date(),
      serverUrl: null,
    });
  };
  update();
  window.addEventListener('online', update);
  window.addEventListener('offline', update);
  return () => {
    window.removeEventListener('online', update);
    window.removeEventListener('offline', update);
  };
};

/**
 * Syncs user accounts to Firestore cloud collection `users`.
 */
export const syncUsersToCloud = async (): Promise<{ success: boolean; count: number; error?: string }> => {
  try {
    const rawStaffData =
      localStorage.getItem('munyaka_staff') ||
      localStorage.getItem('munyaka_staff_registry') ||
      localStorage.getItem('staff_registry') ||
      localStorage.getItem('staff_list') ||
      localStorage.getItem('munyaka_staff_directory') ||
      localStorage.getItem('munyaka_staff_db') ||
      localStorage.getItem('munyaka_staff_master_v2') ||
      localStorage.getItem('munyaka_master_staff_list') ||
      localStorage.getItem('munyaka_user_accounts') ||
      '[]';
    
    let staffList = JSON.parse(rawStaffData);
    if (!Array.isArray(staffList)) {
      staffList = [];
    }

    const recordsToSync: any[] = [];

    staffList.forEach((staff: any, index: number) => {
      if (!staff) return;
      const numStr = String(index + 1).padStart(4, '0');
      const docId = staff.id && String(staff.id).startsWith('MUN-') ? staff.id : `MUN-${numStr}`;
      
      const authUser = {
        id: docId,
        userId: docId,
        fullName: staff.fullName || staff.name,
        email: staff.email || `${docId.toLowerCase()}@munyaka.sc.ke`,
        role: staff.role || 'Teacher',
        status: 'Active',
        updatedAt: new Date().toISOString()
      };

      recordsToSync.push(authUser);
    });

    localStorage.setItem('munyaka_users', JSON.stringify(recordsToSync));

    // ── Incremental: push ONLY new/modified user records. The fingerprint
    // excludes `updatedAt` (stamped fresh above), so unchanged users are
    // skipped instead of re-uploaded on every sync. Hashes are recorded
    // only after each write is confirmed; failures stay dirty for retry.
    let pushedCount = 0;
    try {
      const dbInstance = db;
      if (dbInstance) {
        for (const authUser of recordsToSync) {
          const key = `users/${authUser.id}`;
          const { hash } = fingerprintPayload(authUser);
          if (isUnchanged(key, hash)) {
            clearDirty(key);
            continue;
          }
          const docRef = doc(dbInstance, 'users', authUser.id);
          await setDoc(docRef, sanitizeDocument(authUser, `users/${authUser.id}`), { merge: true });
          recordSyncedHash(key, hash);
          clearDirty(key);
          pushedCount++;
        }
      }
    } catch (fbErr) {
      console.warn('Firestore sync for users offline/unavailable:', fbErr);
    }

    localStorage.setItem('cloud_users', JSON.stringify(recordsToSync));
    return { success: true, count: pushedCount };
  } catch (err: any) {
    return { success: false, count: 0, error: err?.message || 'Users sync failed' };
  }
};

/**
 * Syncs school events and notices to Firestore cloud collection `events_notices`.
 */
export const syncEventsNoticesToCloud = async (): Promise<{ success: boolean; count: number; error?: string }> => {
  try {
    const rawEvents = localStorage.getItem('munyaka_events_v2') || localStorage.getItem('munyaka_events') || '[]';
    const rawNotices = localStorage.getItem('munyaka_notices_v2') || localStorage.getItem('munyaka_notices') || localStorage.getItem('munyaka_notices_board') || '[]';
    
    let eventsList: any[] = [];
    let noticesList: any[] = [];
    
    try { eventsList = JSON.parse(rawEvents); } catch { eventsList = []; }
    try { noticesList = JSON.parse(rawNotices); } catch { noticesList = []; }

    const combinedMap = new Map<string, any>();

    eventsList.forEach((e: any, idx: number) => {
      if (!e) return;
      const title = String(e?.title || e?.eventName || 'School Event').trim();
      const category = String(e?.category || e?.eventType || 'General').trim();
      const date = String(e?.date || e?.eventDate || new Date().toISOString().split('T')[0]).trim();
      const key = `${date}_${title}`.toLowerCase();
      if (!combinedMap.has(key)) {
        combinedMap.set(key, { ...e, id: e?.id || `evt_${idx + 1}`, title, category, date, type: 'event' });
      }
    });

    noticesList.forEach((n: any, idx: number) => {
      if (!n) return;
      const title = String(n?.title || n?.subject || 'Notice').trim();
      const category = String(n?.category || 'General').trim();
      const date = String(n?.date || n?.createdAt || new Date().toISOString().split('T')[0]).trim();
      const key = `${date}_${title}_notice`.toLowerCase();
      if (!combinedMap.has(key)) {
        combinedMap.set(key, { ...n, id: n?.id || `not_${idx + 1}`, title, category, date, type: 'notice' });
      }
    });

    const recordsToSync = Array.from(combinedMap.values());
    const dbInstance = db;

    // ── Incremental: fingerprint each record and push ONLY new/modified
    // ones (fingerprint excludes `syncedAt`). Hashes are recorded only
    // after the batch commit is confirmed.
    const toPush: Array<{ key: string; docId: string; payload: Record<string, any>; hash: string }> = [];
    recordsToSync.forEach((item, idx) => {
      const dateStr = String(item?.date || '2025-05-02').toLowerCase();
      const catStr = String(item?.category || 'general').toLowerCase();
      const cleanDate = dateStr.replace(/\s+/g, '_').replace(/[^a-z0-9_]/g, '');
      const cleanCat = catStr.replace(/\s+/g, '_').replace(/[^a-z0-9_]/g, '');
      const docId = `event_${cleanDate}_${cleanCat}_${idx}`;

      const payload = { ...item, syncedAt: new Date().toISOString() };
      const key = `events_notices/${docId}`;
      const { hash } = fingerprintPayload(payload);
      if (isUnchanged(key, hash)) {
        clearDirty(key);
        return;
      }
      toPush.push({ key, docId, payload, hash });
    });

    if (toPush.length > 0) {
      const batch = writeBatch(dbInstance);
      toPush.forEach(({ docId, payload }) => {
        const docRef = doc(dbInstance, 'events_notices', docId);
        batch.set(docRef, sanitizeDocument(payload, `events_notices/${docId}`), { merge: true });
      });
      await batch.commit();
      for (const rec of toPush) {
        recordSyncedHash(rec.key, rec.hash);
        clearDirty(rec.key);
      }
    }

    localStorage.setItem('cloud_events_notices', JSON.stringify(recordsToSync));
    return { success: true, count: toPush.length };
  } catch (err: any) {
    return { success: false, count: 0, error: err?.message || 'Events & Notices sync failed' };
  }
};

const timetableDocId = (gradeKey: string): string => {
  const slug = String(gradeKey || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  const withoutPrefix = slug.startsWith('grade_') ? slug.slice('grade_'.length) : slug;
  return `grade_${withoutPrefix || 'unknown'}`;
};

export const syncTimetablesToCloud = async (): Promise<{ success: boolean; count: number; error?: string }> => {
  try {
    const raw = localStorage.getItem('school-timetable-data') || localStorage.getItem('munyaka_timetable') || '{}';
    const local = JSON.parse(raw);
    if (!local || typeof local !== 'object') {
      return { success: false, count: 0, error: 'No local timetable data found' };
    }

    const records: { docId: string; payload: any }[] = [];
    Object.entries(local).forEach(([gradeId, record]: [string, any]) => {
      if (record && Array.isArray(record.timeSlots)) {
        records.push({
          docId: timetableDocId(gradeId),
          payload: { ...record, grade_id: gradeId, synced_at: new Date().toISOString() },
        });
      }
    });

    if (records.length === 0) {
      return { success: true, count: 0 };
    }

    // ── Incremental: fingerprint each timetable and push ONLY
    // new/modified ones (fingerprint excludes `synced_at`).
    const toPush: Array<{ key: string; docId: string; payload: any; hash: string }> = [];
    for (const { docId, payload } of records) {
      const key = `timetables/${docId}`;
      const { hash } = fingerprintPayload(payload);
      if (isUnchanged(key, hash)) {
        clearDirty(key);
        continue;
      }
      toPush.push({ key, docId, payload, hash });
    }

    if (toPush.length === 0) {
      return { success: true, count: 0 };
    }

    const dbInstance = db;
    const batch = writeBatch(dbInstance);
    toPush.forEach(({ docId, payload }) => {
      batch.set(doc(dbInstance, 'timetables', docId), sanitizeDocument(payload, `timetables/${docId}`), { merge: true });
    });

    await batch.commit();
    for (const rec of toPush) {
      recordSyncedHash(rec.key, rec.hash);
      clearDirty(rec.key);
    }
    return { success: true, count: toPush.length };
  } catch (err: any) {
    return { success: false, count: 0, error: err?.message || 'Timetable sync failed' };
  }
};

export const fetchTimetablesFromCloud = async (options?: { force?: boolean }): Promise<{ success: boolean; count: number; data?: any[]; error?: string }> => {
  try {
    // Governed centralized pull (strict 5-minute cooldown) — automatic
    // callers never re-read within the window; manual "Sync Now"
    // passes force. Quota errors fail silently to an empty result.
    const pulled = await pullCollectionGoverned('timetables', { force: options?.force });
    const docs = (pulled || []).map((d) => ({ id: d.id, ...d.data }));
    return { success: true, count: docs.length, data: docs };
  } catch (err: any) {
    return { success: false, count: 0, error: err?.message || 'Fetch timetables failed' };
  }
};
