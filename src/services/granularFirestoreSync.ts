import { db } from '@/config/firebase';
import {
  collection,
  doc,
  setDoc,
  getDocs,
  onSnapshot,
  getDoc,
  Timestamp,
} from 'firebase/firestore';
import {
  normalizeGrade,
  normalizeStream,
  normalizeSubject,
  normalizeExam,
  normalizeTerm,
  normalizeStaffSlug,
  attendanceKey,
  marksKey,
  checkInKey,
  parseAttendanceKey,
  parseMarksKey,
  parseCheckInKey,
} from '@/utils/firestoreKeys';
import { sanitizeDocument, findInvalidField } from '@/utils/firestoreSanitize';
import { isTombstoned, isRecordTombstoned } from '@/utils/deletedTombstones';
import {
  fingerprintCheckIn,
  isCheckInUnchanged,
  recordCheckInSynced,
  forgetCheckInSynced,
  runCheckInWrite,
  shouldApplyRemoteCheckIn,
} from '@/services/incrementalSyncEngine';

/**
 * Firestore codes that will never succeed on retry with the same payload.
 * Mirrors the universal sync engine: non-transient failures are logged
 * with the exact offending field and dropped from the retry queue
 * instead of looping forever.
 */
const GRANULAR_NON_TRANSIENT_CODES = new Set([
  'invalid-argument',
  'permission-denied',
  'not-found',
  'already-exists',
  'failed-precondition',
  'out-of-range',
  'unimplemented',
  'data-loss',
]);

function granularErrorCode(err: any): string {
  const raw = String(err?.code || err?.message || 'unknown');
  const bare = raw.includes('/') ? raw.split('/').pop() || raw : raw;
  return bare.toLowerCase();
}

function isGranularNonTransient(err: any): boolean {
  return GRANULAR_NON_TRANSIENT_CODES.has(granularErrorCode(err));
}

/** Max attempts for a queued granular operation before it is dropped. */
const GRANULAR_MAX_ATTEMPTS = 3;

/**
 * Coalesce queued operations for the SAME document: only the latest
 * payload per (type, docKey) is worth pushing — earlier snapshots of
 * the same check-in/attendance/marks doc are superseded. Keeps the
 * offline queue small and prevents a stale payload from overwriting a
 * newer one when the queue finally flushes.
 *
 * NOTE: coalescing is by (type, docKey) only — attempts/backoff state
 * on superseded entries is discarded with them, which is correct: the
 * surviving latest payload carries its own fresh attempt count.
 */
function coalesceGranularQueue(queue: any[]): any[] {
  const latestByKey = new Map<string, any>();
  for (const item of queue) {
    const key = `${item.type}/${item.docKey}`;
    const prev = latestByKey.get(key);
    if (!prev || (item.timestamp || 0) >= (prev.timestamp || 0)) {
      latestByKey.set(key, item);
    }
  }
  return Array.from(latestByKey.values());
}

// NOTE: offline persistence is intentionally NOT enabled here.
// `src/config/firebase.ts` initializes Firestore with `memoryLocalCache()`
// (RAM-only write queue + document cache) — IndexedDB persistence and
// memoryLocalCache are mutually exclusive, and the RAM-only cache is the
// correct choice for this app: no poisoned offline mutations survive a
// reload, and localStorage remains the durable offline source of truth.
/**
 * Get the active school ID from localStorage.
 * Always returns 'munyaka-primary-js' as the canonical school prefix.
 */
export function getActiveSchoolId(): string {
  try {
    const stored = localStorage.getItem('active_school_id') || localStorage.getItem('schoolId');
    if (stored && stored.trim() !== '') return stored.trim();
  } catch (e) {}
  try {
    localStorage.setItem('active_school_id', 'munyaka-primary-js');
    localStorage.setItem('schoolId', 'munyaka-primary-js');
  } catch (e) {}
  return 'munyaka-primary-js';
}

/**
 * Determine the scope for Firestore listeners based on user role.
 * Admin gets full school scope; teachers are scoped to their assigned homeroom.
 */
export function getFirestoreScope(user: any): { schoolId: string; grade?: string; stream?: string } {
  if (!user) return { schoolId: getActiveSchoolId() };

  const isAdmin =
    user.role === 'admin' ||
    user.role === 'head_teacher' ||
    user.role === 'owner' ||
    user.email?.includes('admin') ||
    user.rbacRole === 'admin' ||
    user.rbacRole === 'head_teacher' ||
    user.rbacRole === 'owner';

  if (isAdmin) {
    return { schoolId: getActiveSchoolId() };
  }

  // Teacher: scope to their assigned homeroom
  const grade = user.assignedClass || user.assignedGrade || user.grade || '';
  const stream = user.assignedStream || user.stream || '';

  if (grade || stream) {
    return { schoolId: getActiveSchoolId(), grade, stream };
  }

  // Fallback: try to get from staff directory
  return { schoolId: getActiveSchoolId() };
}

/*──────────────────────────────────────────────────────────────────────────────────────────────────────────────
  1. GRANULAR ATTENDANCE
 ──────────────────────────────────────────────────────────────────────────────────────────────────────────────*/

/**
 * Save attendance records to a granular Firestore subcollection path:
 * schools/munyaka-primary-js/attendance/{date}_{gradeSlug}_{streamSlug}
 *
 * Records format: { [admissionNo]: { status, remarks, updatedAt, updatedBy } }
 */
export async function saveGranularAttendance({
  date,
  grade,
  stream,
  records,
  locks,
  teacherId,
  teacherName,
}: {
  date: string;
  grade: string;
  stream: string;
  records: any[];
  locks?: { morning: boolean; afternoon: boolean };
  teacherId?: string;
  teacherName?: string;
}): Promise<void> {
  const schoolId = getActiveSchoolId();
  const docKey = attendanceKey(date, grade, stream);

  // Convert records array to map keyed by admission number.
  // Tombstone guard: a deleted learner's attendance must never be pushed
  // back to Firestore (e.g. a stale roll-call list still carrying them).
  const recordsMap: Record<string, { status: string; remarks?: string; updatedAt: string; updatedBy?: string }> = {};
  (records || []).forEach((r: any) => {
    const adm = String(r.learnerId || r.admissionNumber || r.admissionNo || r.id || '').trim();
    if (adm && !isTombstoned('learners', adm) && !isRecordTombstoned('learners', r)) {
      recordsMap[adm] = {
        status: r.morningStatus || r.afternoonStatus || r.status || 'Present',
        remarks: r.remarks || '',
        updatedAt: new Date().toISOString(),
        updatedBy: teacherName || teacherId || 'system',
      };
    }
  });

  const payload = sanitizeDocument(
    {
      schoolId,
      date,
      grade,
      stream,
      records: recordsMap,
      locks: locks || { morning: false, afternoon: false },
      updatedAt: new Date().toISOString(),
      updatedBy: teacherName || teacherId || 'system',
    },
    `schools/${schoolId}/attendance/${docKey}`,
  );

  try {
    if (!navigator.onLine) throw new Error('Offline');
    const ref = doc(db, 'schools', schoolId, 'attendance', docKey);
    await setDoc(ref, payload, { merge: true });
  } catch (e) {
    // Queue for offline retry (sanitized payload — never poison the queue)
    queueOfflineOperation({ type: 'attendance', docKey, payload });
    throw e;
  }
}

/**
 * Subscribe to granular attendance updates scoped to a teacher's homeroom + date.
 * Merges incoming snapshots into localStorage and React state.
 */
export function subscribeGranularAttendance(
  date: string,
  grade: string,
  stream: string,
  onUpdate: (data: { records: Record<string, { status: string; remarks?: string }>; locks: { morning: boolean; afternoon: boolean } }) => void
): () => void {
  const schoolId = getActiveSchoolId();
  const docKey = attendanceKey(date, grade, stream);

  // Load from localStorage immediately
  try {
    const local = localStorage.getItem(`roll_call_${date}_${grade}_${stream}`);
    const locksLocal = localStorage.getItem(`submitted_${date}_${grade}_${stream}`);
    if (local) {
      onUpdate({
        records: JSON.parse(local),
        locks: locksLocal ? JSON.parse(locksLocal) : { morning: false, afternoon: false },
      });
    }
  } catch (e) {}

  try {
    const ref = doc(db, 'schools', schoolId, 'attendance', docKey);
    const unsubscribe = onSnapshot(ref, (snap) => {
      if (snap.exists()) {
        const data = snap.data();
        if (data && data.records) {
          // Tombstone guard: never merge a deleted learner's attendance
          // back into local state from a stale remote snapshot.
          const liveRecords: Record<string, any> = {};
          for (const [adm, rec] of Object.entries(data.records)) {
            if (!isTombstoned('learners', adm) && !isRecordTombstoned('learners', rec)) {
              liveRecords[adm] = rec;
            }
          }
          try {
            localStorage.setItem(`roll_call_${date}_${grade}_${stream}`, JSON.stringify(liveRecords));
            if (data.locks) {
              localStorage.setItem(`submitted_${date}_${grade}_${stream}`, JSON.stringify(data.locks));
            }
          } catch (e) {}

          onUpdate({
            records: liveRecords,
            locks: data.locks || { morning: false, afternoon: false },
          });
        }
      }
    }, (err) => {
      console.warn('Attendance snapshot warning:', err);
    });

    return () => unsubscribe();
  } catch (e) {
    return () => {};
  }
}

/*──────────────────────────────────────────────────────────────────────────────────────────────────────────────
  2. GRANULAR EXAM MARKS
 ──────────────────────────────────────────────────────────────────────────────────────────────────────────────*/

/**
 * Save exam marks to a granular Firestore subcollection path:
 * schools/munyaka-primary-js/marks/{termSlug}_{examSlug}_{gradeSlug}_{streamSlug}_{subjectSlug}
 *
 * Scores format: { [admissionNo]: { score, level, updatedAt, updatedBy } }
 */
export async function saveGranularMarks({
  term,
  exam,
  grade,
  stream,
  subject,
  scores,
  teacherId,
  teacherName,
}: {
  term: string;
  exam: string;
  grade: string;
  stream: string;
  subject: string;
  scores: any[];
  teacherId?: string;
  teacherName?: string;
}): Promise<void> {
  const schoolId = getActiveSchoolId();
  const docKey = marksKey(term, exam, grade, stream, subject);

  // Convert scores array to map keyed by admission number.
  // Tombstone guard: a deleted learner's marks must never be pushed back
  // to Firestore (ExamMarksEntry re-saves the whole class map, so a stale
  // entry for a deleted learner would otherwise resurrect their scores).
  const scoresMap: Record<string, { score: number; level?: string; updatedAt: string; updatedBy?: string }> = {};
  (scores || []).forEach((s: any) => {
    const adm = String(s.admissionNumber || s.admissionNo || s.learnerId || s.id || '').trim();
    if (adm && !isTombstoned('learners', adm) && !isRecordTombstoned('learners', s)) {
      scoresMap[adm] = {
        score: s.marks || s.score || 0,
        level: s.level || '',
        updatedAt: new Date().toISOString(),
        updatedBy: teacherName || teacherId || 'system',
      };
    }
  });

  const payload = sanitizeDocument(
    {
      schoolId,
      term,
      exam,
      grade,
      stream,
      subject,
      scores: scoresMap,
      updatedAt: new Date().toISOString(),
      updatedBy: teacherName || teacherId || 'system',
    },
    `schools/${schoolId}/marks/${docKey}`,
  );

  try {
    if (!navigator.onLine) throw new Error('Offline');
    const ref = doc(db, 'schools', schoolId, 'marks', docKey);
    await setDoc(ref, payload, { merge: true });
  } catch (e) {
    queueOfflineOperation({ type: 'marks', docKey, payload });
    throw e;
  }
}

/**
 * Subscribe to granular marks updates scoped to a teacher's homeroom + term/exam/subject.
 * Merges incoming snapshots into localStorage and React state.
 */
export function subscribeGranularMarks(
  term: string,
  exam: string,
  grade: string,
  stream: string,
  subject: string,
  onUpdate: (marks: Record<string, { score: number; level?: string }>) => void
): () => void {
  const schoolId = getActiveSchoolId();
  const docKey = marksKey(term, exam, grade, stream, subject);

  // Load from localStorage immediately
  try {
    const local = localStorage.getItem(`munyaka_marks_${docKey}`);
    if (local) onUpdate(JSON.parse(local));
  } catch (e) {}

  try {
    const ref = doc(db, 'schools', schoolId, 'marks', docKey);
    const unsubscribe = onSnapshot(ref, (snap) => {
      if (snap.exists()) {
        const data = snap.data();
        if (data && data.scores) {
          // Tombstone guard: never merge a deleted learner's marks back
          // into local state from a stale remote snapshot.
          const liveScores: Record<string, any> = {};
          for (const [adm, score] of Object.entries(data.scores)) {
            if (!isTombstoned('learners', adm) && !isRecordTombstoned('learners', score)) {
              liveScores[adm] = score;
            }
          }
          try {
            localStorage.setItem(`munyaka_marks_${docKey}`, JSON.stringify(liveScores));
          } catch (e) {}
          onUpdate(liveScores);
        }
      }
    }, () => {});

    return () => unsubscribe();
  } catch (e) {
    return () => {};
  }
}

/*──────────────────────────────────────────────────────────────────────────────────────────────────────────────
  3. GRANULAR STAFF CHECK-INS
 ──────────────────────────────────────────────────────────────────────────────────────────────────────────────*/

/**
 * Save staff check-in to a granular Firestore subcollection path:
 * schools/munyaka-primary-js/checkins/{date}_{staffSlug}
 *
 * Guarantees (mirroring the universal/incremental engines):
 *  • local-first — callers write the local mirror BEFORE calling this;
 *    this function only pushes to Firestore (or queues offline).
 *  • deterministic doc id via `checkInKey(date, staffName)` + merge:true
 *    — re-writes converge on ONE document, never duplicates.
 *  • delta dedup — unchanged payloads (fingerprint match in
 *    `lastSyncedHashes`) skip the write entirely.
 *  • single-flight mutex — concurrent writes are serialized.
 *  • tombstone guard — purged staff check-ins are never pushed.
 *  • deep-sanitized payload; even-segment path (4 segments).
 */
export async function saveStaffCheckIn({
  date,
  staffId,
  staffName,
  checkInTime,
  checkOutTime,
  departureTime,
  isEarlyDeparture,
  departureStatus,
  earlyDepartureReason,
  earlyDepartureTime,
  status,
}: {
  date: string;
  staffId: string;
  staffName: string;
  checkInTime: string;
  checkOutTime?: string;
  /** Flat clock-out alias (mirrors the early-departure timestamp). */
  departureTime?: string;
  /** Standalone Early Departure flags (independent of afternoon checkout). */
  isEarlyDeparture?: boolean;
  departureStatus?: string;
  earlyDepartureReason?: string;
  earlyDepartureTime?: string;
  /**
   * Explicit session status for admin marks ('present' | 'departed' |
   * 'absent' | 'early_departure'). Persisted on the document so the
   * unified snapshot's flat-record evidence can classify admin marks
   * (especially 'absent', which carries no times) on every device —
   * previously admin marks only existed in the local master register.
   */
  status?: string;
}): Promise<void> {
  // Tombstone guard: a purged staff member's check-in must never be
  // pushed back to Firestore (a stale session could otherwise resurrect
  // them in the Staff Attendance Register / Attendance Monitor).
  // Also covers the canonical id form (staff_tsc_… / staff_email_…)
  // under which the staff record itself is tombstoned.
  if (
    isTombstoned('staff', staffId) ||
    isTombstoned('staff', staffName) ||
    isRecordTombstoned('staff', { id: staffId, staffId, staffName, name: staffName })
  ) {
    return;
  }
  const schoolId = getActiveSchoolId();
  const docKey = checkInKey(date, staffName || staffId);

  const payload = sanitizeDocument(
    {
      schoolId,
      date,
      staffId,
      staffName,
      checkInTime,
      checkOutTime: checkOutTime || '',
      // Explicit session status (admin marks). 'absent' is persisted
      // even with empty times so the snapshot can classify it remotely.
      ...(status ? { status } : {}),
      ...(departureTime ? { departureTime } : {}),
      ...(isEarlyDeparture
        ? {
            isEarlyDeparture: true,
            departureStatus: departureStatus || 'early_departure',
            earlyDepartureReason: earlyDepartureReason || '',
            earlyDepartureTime: earlyDepartureTime || checkOutTime || '',
            departureTime: departureTime || earlyDepartureTime || checkOutTime || '',
          }
        : {}),
      updatedAt: new Date().toISOString(),
    },
    `schools/${schoolId}/checkins/${docKey}`,
  );

  // Delta dedup: fingerprint the sanitized payload (volatile fields
  // excluded) and skip the write entirely when this exact check-in was
  // already confirmed synced — re-taps and morning+afternoon bursts no
  // longer re-push identical documents. The fingerprint is recorded
  // ONLY after the Firestore write confirms, so a failed write stays
  // retryable via the offline queue below.
  // NOTE: `updatedAt` is stamped fresh above but excluded from the
  // fingerprint, so an unchanged check-in re-saved later still dedups.
  const { hash } = fingerprintCheckIn(payload);
  if (isCheckInUnchanged(schoolId, docKey, hash)) {
    return;
  }

  // Single-flight mutex: serialize check-in writes so concurrent
  // clock-in/out calls (and the offline-queue flush) can never race
  // each other or interleave partial documents. The mutex chain lives
  // in incrementalSyncEngine (runCheckInWrite) and is shared with the
  // offline-queue flush below.
  await runCheckInWrite(async () => {
    // Re-check inside the mutex: a queued write ahead of us may have
    // just synced this exact payload.
    if (isCheckInUnchanged(schoolId, docKey, hash)) return;
    try {
      if (!navigator.onLine) throw new Error('Offline');
      const ref = doc(db, 'schools', schoolId, 'checkins', docKey);
      await setDoc(ref, payload, { merge: true });
      recordCheckInSynced(schoolId, docKey, hash);
    } catch (e) {
      queueOfflineOperation({ type: 'checkin', docKey, payload });
      throw e;
    }
  });
}

/**
 * Subscribe to all staff check-ins (optionally filtered by date).
 * Returns all check-in items from the granular subcollection.
 *
 * Remote-echo guard: documents whose fingerprint matches the last
 * confirmed-synced hash (our own writes echoing back, including
 * `hasPendingWrites` snapshots) are NOT re-mirrored locally — the
 * local mirror already holds them. Genuine remote check-ins are
 * mirrored into `munyaka_checkin_<docId>` keys and their fingerprints
 * recorded so their own echoes are skipped next time.
 *
 * SINGLE-FLIGHT HUB: Attendance Monitor and Staff Attendance Register
 * both subscribe to the whole `checkins` collection. Each direct
 * `onSnapshot` re-read (and re-billed) every check-in document, so
 * this is now ONE reference-counted underlying listener fanning out
 * to every subscriber (date filtering stays per-subscriber). The
 * tombstone + remote-echo guards and the local mirror run once per
 * snapshot in the hub instead of once per page.
 */
type StaffCheckInItem = {
  date: string;
  staffId: string;
  staffName: string;
  checkInTime: string;
  checkOutTime?: string;
  departureTime?: string;
  updatedAt: string;
  isEarlyDeparture?: boolean;
  departureStatus?: string;
  earlyDepartureReason?: string;
  earlyDepartureTime?: string;
  status?: string;
};

interface CheckInsSubscriber {
  onUpdate: (checkins: StaffCheckInItem[]) => void;
  date?: string;
}

const checkInsSubscribers = new Set<CheckInsSubscriber>();
let checkInsUnsubscribe: (() => void) | null = null;
let checkInsLastItems: StaffCheckInItem[] | null = null;

function attachCheckInsListener(schoolId: string): void {
  if (checkInsUnsubscribe) return;
  try {
    const colRef = collection(db, 'schools', schoolId, 'checkins');
    checkInsUnsubscribe = onSnapshot(colRef, (snap) => {
      const items: StaffCheckInItem[] = [];
      snap.forEach(d => {
        const data = d.data();
        // Tombstone guard: a purged staff member's check-in must never
        // reappear in the Register/Monitor from a stale snapshot.
        // Also covers the canonical id form (staff_tsc_… / staff_email_…)
        // under which the staff record itself is tombstoned.
        if (
          isTombstoned('staff', data.staffId) ||
          isTombstoned('staff', data.staffName) ||
          isRecordTombstoned('staff', data)
        ) {
          return;
        }
        // Remote-echo guard (isApplyingRemoteRef analogue): a document
        // whose fingerprint matches the last confirmed-synced hash for
        // its key is the echo of OUR OWN write coming back through
        // onSnapshot — skip re-applying it locally (the local mirror
        // already holds it). Genuine remote changes (other devices)
        // fingerprint differently and are applied + mirrored below.
        // `hasPendingWrites` marks snapshots that include our own
        // not-yet-server-confirmed writes — those are echoes by
        // definition, so the guard applies even before the hash lands.
        const isEcho =
          d.metadata?.hasPendingWrites === true ||
          !shouldApplyRemoteCheckIn(schoolId, d.id, data);
        items.push({
          date: data.date,
          staffId: data.staffId,
          staffName: data.staffName,
          checkInTime: data.checkInTime,
          checkOutTime: data.checkOutTime,
          departureTime: data.departureTime,
          updatedAt: data.updatedAt,
          isEarlyDeparture: data.isEarlyDeparture === true,
          departureStatus: data.departureStatus,
          earlyDepartureReason: data.earlyDepartureReason,
          earlyDepartureTime: data.earlyDepartureTime,
          status: data.status,
        });
        // Mirror genuine remote check-ins into the local granular store
        // (the same `munyaka_checkin_<date>_<slug>` keys the unified
        // snapshot scans) so the Register/Monitor see them even when
        // the live subscription is not mounted on this screen. Echoes
        // are skipped — the local mirror already holds our write.
        // Written with raw localStorage.setItem (NOT lsSet) so the
        // mirror never re-triggers the universal-sync interceptor or
        // a data-changed storm; the snapshot rebuild is driven by the
        // onUpdate callback above.
        // NOTE: the mirror key is `munyaka_checkin_<docId>` where docId
        // is `{YYYYMMDD}_{slug}` — exactly the key shape the snapshot
        // builder's prefix scan + extractDateKey expect.
        if (!isEcho) {
          try {
            const mirrorKey = `munyaka_checkin_${d.id}`;
            const serialized = JSON.stringify(data);
            if (localStorage.getItem(mirrorKey) !== serialized) {
              localStorage.setItem(mirrorKey, serialized);
            }
            // Remember this fingerprint so the NEXT echo of this same
            // remote document is recognized and skipped.
            const { hash } = fingerprintCheckIn(data);
            recordCheckInSynced(schoolId, d.id, hash);
          } catch {
            /* mirror is best-effort — onUpdate above still delivers it */
          }
        } else if (d.metadata?.hasPendingWrites !== true) {
          // Server-confirmed echo of our own write: the hash was
          // recorded at write time, but re-recording here also covers
          // writes confirmed through the offline-queue flush path.
          try {
            const { hash } = fingerprintCheckIn(data);
            recordCheckInSynced(schoolId, d.id, hash);
          } catch {
            /* hashes are an optimisation only */
          }
        }
      });
      checkInsLastItems = items;
      for (const sub of Array.from(checkInsSubscribers)) {
        try {
          sub.onUpdate(sub.date ? items.filter((i) => i.date === sub.date) : items);
        } catch {
          /* one bad subscriber must not starve the others */
        }
      }
    }, () => {});
  } catch (e) {
    checkInsUnsubscribe = null;
  }
}

export function subscribeStaffCheckIns(
  onUpdate: (checkins: StaffCheckInItem[]) => void,
  date?: string
): () => void {
  const schoolId = getActiveSchoolId();
  const subscriber: CheckInsSubscriber = { onUpdate, date };
  checkInsSubscribers.add(subscriber);
  attachCheckInsListener(schoolId);
  // Replay the cached snapshot so a late-mounted page renders instantly
  // without waiting for (or re-reading) the next server delivery.
  if (checkInsLastItems) {
    try {
      onUpdate(date ? checkInsLastItems.filter((i) => i.date === date) : checkInsLastItems);
    } catch {
      /* ignore */
    }
  }
  return () => {
    checkInsSubscribers.delete(subscriber);
    if (checkInsSubscribers.size === 0 && checkInsUnsubscribe) {
      try {
        checkInsUnsubscribe();
      } catch {
        /* ignore */
      }
      checkInsUnsubscribe = null;
      checkInsLastItems = null;
    }
  };
}

/*──────────────────────────────────────────────────────────────────────────────────────────────────────────────
  4. OFFLINE QUEUE HANDLER
 ──────────────────────────────────────────────────────────────────────────────────────────────────────────────*/

const OFFLINE_QUEUE_KEY = 'jamlyan_granular_firestore_sync_queue_v3';

function queueOfflineOperation(item: { type: string; docKey: string; payload: any }) {
  try {
    const queue = JSON.parse(localStorage.getItem(OFFLINE_QUEUE_KEY) || '[]');
    queue.push({ ...item, timestamp: Date.now() });
    // Coalesce: latest payload per document wins (see helper above).
    localStorage.setItem(OFFLINE_QUEUE_KEY, JSON.stringify(coalesceGranularQueue(queue)));
    // Same-tab localStorage writes don't fire `storage` — notify the
    // header Sync button explicitly so its pending count rises now.
    try {
      window.dispatchEvent(new Event('sync-queue-updated'));
    } catch {
      /* ignore */
    }
  } catch (e) {}
}

/** Number of coalesced operations waiting in the granular offline queue
 *  (check-ins / marks / attendance queued while offline). Used by the
 *  header Sync button so its pending count includes granular writes. */
export function getGranularQueueLength(): number {
  try {
    const raw = JSON.parse(localStorage.getItem(OFFLINE_QUEUE_KEY) || '[]');
    return coalesceGranularQueue(Array.isArray(raw) ? raw : []).length;
  } catch {
    return 0;
  }
}

/** In-flight flush promise — overlapping callers coalesce onto one round. */
let granularFlushInFlight: Promise<{ flushedCount: number; remainingCount: number }> | null = null;

export async function flushGranularOfflineQueue(): Promise<{ flushedCount: number; remainingCount: number }> {
  // Single-flight: focus/online/visibility bursts (and a live check-in
  // write racing the flush) must never run two competing flush rounds
  // over the same persisted queue.
  if (granularFlushInFlight) return granularFlushInFlight;
  const run = flushGranularOfflineQueueOnce();
  granularFlushInFlight = run;
  try {
    return await run;
  } finally {
    if (granularFlushInFlight === run) granularFlushInFlight = null;
  }
}

async function flushGranularOfflineQueueOnce(): Promise<{ flushedCount: number; remainingCount: number }> {
  if (!navigator.onLine) return { flushedCount: 0, remainingCount: getGranularQueueLength() };
  try {
    const rawQueue = JSON.parse(localStorage.getItem(OFFLINE_QUEUE_KEY) || '[]');
    // Coalesce legacy backlogs (multiple snapshots per document queued
    // before coalescing existed) so only the latest payload flushes.
    const queue = coalesceGranularQueue(Array.isArray(rawQueue) ? rawQueue : []);
    if (queue.length === 0) return { flushedCount: 0, remainingCount: 0 };

    const schoolId = getActiveSchoolId();
    const remaining: any[] = [];

    for (const item of queue) {
      // Flush-time tombstone guard: an operation queued BEFORE its record
      // was deleted must never resurrect it when the queue finally
      // flushes. Marks/attendance payloads are admission-keyed maps —
      // drop tombstoned entries; a check-in for purged staff is dropped
      // whole. (The explicit delete queued by `deleteEntity` owns removal.)
      try {
        const payloadObj = item.payload || {};
        if (item.type === 'checkin') {
          if (
            isTombstoned('staff', payloadObj.staffId) ||
            isTombstoned('staff', payloadObj.staffName) ||
            isRecordTombstoned('staff', payloadObj)
          ) {
            // Drop the fingerprint too — a purged staff member's
            // check-in must never be re-pushed by a later write.
            forgetCheckInSynced(schoolId, item.docKey);
            continue;
          }
        } else if (item.type === 'marks' && payloadObj.scores && typeof payloadObj.scores === 'object') {
          for (const adm of Object.keys(payloadObj.scores)) {
            if (isTombstoned('learners', adm) || isRecordTombstoned('learners', payloadObj.scores[adm])) {
              delete payloadObj.scores[adm];
            }
          }
          if (Object.keys(payloadObj.scores).length === 0) continue;
        } else if (item.type === 'attendance' && payloadObj.records && typeof payloadObj.records === 'object') {
          for (const adm of Object.keys(payloadObj.records)) {
            if (isTombstoned('learners', adm) || isRecordTombstoned('learners', payloadObj.records[adm])) {
              delete payloadObj.records[adm];
            }
          }
          if (Object.keys(payloadObj.records).length === 0) continue;
        }
      } catch (e) {
        /* tombstone check is best-effort — fall through to the write */
      }
      try {
        const ref = doc(db, 'schools', schoolId, item.type, item.docKey);
        // Re-sanitize before pushing — cleans payloads queued before the
        // deep sanitizer existed.
        const cleanPayload = sanitizeDocument(
          item.payload || {},
          `schools/${schoolId}/${item.type}/${item.docKey}`,
        );
        // Delta dedup for check-ins: a queued payload identical to the
        // last confirmed-synced fingerprint (e.g. the live write landed
        // after queueing) is dropped instead of re-pushed.
        if (item.type === 'checkin') {
          const { hash } = fingerprintCheckIn(cleanPayload);
          if (isCheckInUnchanged(schoolId, item.docKey, hash)) {
            continue;
          }
          await runCheckInWrite(async () => {
            // Re-check inside the mutex: a live write ahead of us in
            // the chain may have just synced this exact payload.
            if (isCheckInUnchanged(schoolId, item.docKey, hash)) return;
            await setDoc(ref, cleanPayload, { merge: true });
            recordCheckInSynced(schoolId, item.docKey, hash);
          });
        } else {
          await setDoc(ref, cleanPayload, { merge: true });
        }
      } catch (e: any) {
        const attempts = (item.attempts || 0) + 1;
        if (isGranularNonTransient(e) || attempts >= GRANULAR_MAX_ATTEMPTS) {
          // Permanent failure (or retries exhausted): log the exact
          // offending field/document and drop it — never loop forever.
          const offendingField = item.payload ? findInvalidField(item.payload) : null;
          console.error(
            `[GranularSync] Dropping ${item.type}/${item.docKey} after ${attempts} attempt(s) (${granularErrorCode(e)})` +
              (offendingField ? ` — offending field: ${offendingField}` : ''),
            e,
          );
        } else {
          remaining.push({ ...item, attempts });
        }
      }
    }

    // Merge instead of overwrite: operations queued WHILE this round
    // was in flight (fresh offline check-ins) must survive — overwriting
    // with the round's `remaining` snapshot would silently drop them.
    // Fresh queue entries (ids not in the round's snapshot) win.
    let remainingCount = remaining.length;
    try {
      const freshQueue = JSON.parse(localStorage.getItem(OFFLINE_QUEUE_KEY) || '[]');
      const roundIds = new Set(queue.map((q: any) => q.timestamp));
      const fresh = (Array.isArray(freshQueue) ? freshQueue : []).filter(
        (q: any) => !roundIds.has(q.timestamp),
      );
      const merged = coalesceGranularQueue([...remaining, ...fresh]);
      remainingCount = merged.length;
      localStorage.setItem(OFFLINE_QUEUE_KEY, JSON.stringify(merged));
    } catch {
      localStorage.setItem(OFFLINE_QUEUE_KEY, JSON.stringify(remaining));
    }
    // Notify the header Sync button (same-tab writes don't fire `storage`).
    try {
      window.dispatchEvent(new Event('sync-queue-updated'));
    } catch {
      /* ignore */
    }
    return { flushedCount: Math.max(0, queue.length - remainingCount), remainingCount };
  } catch (e) {
    return { flushedCount: 0, remainingCount: getGranularQueueLength() };
  }
}

/**
 * Wire the granular offline queue to connectivity changes. Previously
 * `flushGranularOfflineQueue` had NO caller anywhere — offline
 * check-ins queued forever and only the local mirror kept them visible
 * on the originating device. Flushes now run on `online`, window
 * `focus`, and tab-visible (coalesced by the single-flight guard in
 * `flushGranularOfflineQueue`), plus once immediately for any backlog
 * persisted from a previous session. Idempotent.
 *
 * Installed once from `src/main.tsx` at boot (same lifecycle as the
 * universal sync interceptor).
 */
let granularReconnectInstalled = false;

export function installGranularReconnectFlush(): void {
  if (granularReconnectInstalled || typeof window === 'undefined') return;
  granularReconnectInstalled = true;
  const flush = () => {
    void flushGranularOfflineQueue();
  };
  window.addEventListener('online', flush);
  window.addEventListener('focus', flush);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') flush();
  });
  // Backlog from a previous session (queued while offline, app closed).
  flush();
}

/*──────────────────────────────────────────────────────────────────────────────────────────────────────────────
  5. PARSE HELPERS (for extracting grade/stream from document keys)
 ──────────────────────────────────────────────────────────────────────────────────────────────────────────────*/

export {
  parseAttendanceKey,
  parseMarksKey,
  parseCheckInKey,
};

/** Re-exported so callers can drop a check-in fingerprint after a delete. */
export { forgetCheckInSynced };