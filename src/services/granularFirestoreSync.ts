import { db } from '@/config/firebase';
import {
  collection,
  doc,
  setDoc,
  getDocs,
  onSnapshot,
  getDoc,
  Timestamp,
  enableIndexedDbPersistence,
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

// Enable offline persistence for Firestore if supported
try {
  enableIndexedDbPersistence(db).catch((err) => {
    if (err.code === 'failed-precondition') {
      console.warn('Firestore persistence failed: Multiple tabs open');
    } else if (err.code === 'unimplemented') {
      console.warn('Firestore persistence not available in this browser');
    }
  });
} catch (e) {}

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
}): Promise<void> {
  // Tombstone guard: a purged staff member's check-in must never be
  // pushed back to Firestore (a stale session could otherwise resurrect
  // them in the Staff Attendance Register / Attendance Monitor).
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

  try {
    if (!navigator.onLine) throw new Error('Offline');
    const ref = doc(db, 'schools', schoolId, 'checkins', docKey);
    await setDoc(ref, payload, { merge: true });
  } catch (e) {
    queueOfflineOperation({ type: 'checkin', docKey, payload });
    throw e;
  }
}

/**
 * Subscribe to all staff check-ins (optionally filtered by date).
 * Returns all check-in items from the granular subcollection.
 */
export function subscribeStaffCheckIns(
  onUpdate: (checkins: Array<{ date: string; staffId: string; staffName: string; checkInTime: string; checkOutTime?: string; departureTime?: string; updatedAt: string; isEarlyDeparture?: boolean; departureStatus?: string; earlyDepartureReason?: string; earlyDepartureTime?: string }>) => void,
  date?: string
): () => void {
  const schoolId = getActiveSchoolId();

  try {
    const colRef = collection(db, 'schools', schoolId, 'checkins');
    const unsubscribe = onSnapshot(colRef, (snap) => {
      const items: any[] = [];
      snap.forEach(d => {
        const data = d.data();
        // Tombstone guard: a purged staff member's check-in must never
        // reappear in the Register/Monitor from a stale snapshot.
        if (
          isTombstoned('staff', data.staffId) ||
          isTombstoned('staff', data.staffName) ||
          isRecordTombstoned('staff', data)
        ) {
          return;
        }
        if (!date || data.date === date) {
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
          });
        }
      });
      onUpdate(items);
    }, () => {});

    return () => unsubscribe();
  } catch (e) {
    return () => {};
  }
}

/*──────────────────────────────────────────────────────────────────────────────────────────────────────────────
  4. OFFLINE QUEUE HANDLER
 ──────────────────────────────────────────────────────────────────────────────────────────────────────────────*/

const OFFLINE_QUEUE_KEY = 'jamlyan_granular_firestore_sync_queue_v3';

function queueOfflineOperation(item: { type: string; docKey: string; payload: any }) {
  try {
    const queue = JSON.parse(localStorage.getItem(OFFLINE_QUEUE_KEY) || '[]');
    queue.push({ ...item, timestamp: Date.now() });
    localStorage.setItem(OFFLINE_QUEUE_KEY, JSON.stringify(queue));
  } catch (e) {}
}

export async function flushGranularOfflineQueue(): Promise<void> {
  if (!navigator.onLine) return;
  try {
    const queue = JSON.parse(localStorage.getItem(OFFLINE_QUEUE_KEY) || '[]');
    if (queue.length === 0) return;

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
        await setDoc(ref, cleanPayload, { merge: true });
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

    localStorage.setItem(OFFLINE_QUEUE_KEY, JSON.stringify(remaining));
  } catch (e) {}
}

/*──────────────────────────────────────────────────────────────────────────────────────────────────────────────
  5. PARSE HELPERS (for extracting grade/stream from document keys)
 ──────────────────────────────────────────────────────────────────────────────────────────────────────────────*/

export {
  parseAttendanceKey,
  parseMarksKey,
  parseCheckInKey,
};