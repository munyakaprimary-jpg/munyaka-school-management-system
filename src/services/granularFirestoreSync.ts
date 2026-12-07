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

  // Convert records array to map keyed by admission number
  const recordsMap: Record<string, { status: string; remarks?: string; updatedAt: string; updatedBy?: string }> = {};
  (records || []).forEach((r: any) => {
    const adm = String(r.learnerId || r.admissionNumber || r.admissionNo || r.id || '').trim();
    if (adm) {
      recordsMap[adm] = {
        status: r.morningStatus || r.afternoonStatus || r.status || 'Present',
        remarks: r.remarks || '',
        updatedAt: new Date().toISOString(),
        updatedBy: teacherName || teacherId || 'system',
      };
    }
  });

  const payload = {
    schoolId,
    date,
    grade,
    stream,
    records: recordsMap,
    locks: locks || { morning: false, afternoon: false },
    updatedAt: new Date().toISOString(),
    updatedBy: teacherName || teacherId || 'system',
  };

  try {
    if (!navigator.onLine) throw new Error('Offline');
    const ref = doc(db, 'schools', schoolId, 'attendance', docKey);
    await setDoc(ref, payload, { merge: true });
  } catch (e) {
    // Queue for offline retry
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
          try {
            localStorage.setItem(`roll_call_${date}_${grade}_${stream}`, JSON.stringify(data.records));
            if (data.locks) {
              localStorage.setItem(`submitted_${date}_${grade}_${stream}`, JSON.stringify(data.locks));
            }
          } catch (e) {}

          onUpdate({
            records: data.records,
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

  // Convert scores array to map keyed by admission number
  const scoresMap: Record<string, { score: number; level?: string; updatedAt: string; updatedBy?: string }> = {};
  (scores || []).forEach((s: any) => {
    const adm = String(s.admissionNumber || s.admissionNo || s.learnerId || s.id || '').trim();
    if (adm) {
      scoresMap[adm] = {
        score: s.marks || s.score || 0,
        level: s.level || '',
        updatedAt: new Date().toISOString(),
        updatedBy: teacherName || teacherId || 'system',
      };
    }
  });

  const payload = {
    schoolId,
    term,
    exam,
    grade,
    stream,
    subject,
    scores: scoresMap,
    updatedAt: new Date().toISOString(),
    updatedBy: teacherName || teacherId || 'system',
  };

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
          try {
            localStorage.setItem(`munyaka_marks_${docKey}`, JSON.stringify(data.scores));
          } catch (e) {}
          onUpdate(data.scores);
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
}: {
  date: string;
  staffId: string;
  staffName: string;
  checkInTime: string;
  checkOutTime?: string;
}): Promise<void> {
  const schoolId = getActiveSchoolId();
  const docKey = checkInKey(date, staffName || staffId);

  const payload = {
    schoolId,
    date,
    staffId,
    staffName,
    checkInTime,
    checkOutTime: checkOutTime || '',
    updatedAt: new Date().toISOString(),
  };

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
  onUpdate: (checkins: Array<{ date: string; staffId: string; staffName: string; checkInTime: string; checkOutTime?: string; updatedAt: string }>) => void,
  date?: string
): () => void {
  const schoolId = getActiveSchoolId();

  try {
    const colRef = collection(db, 'schools', schoolId, 'checkins');
    const unsubscribe = onSnapshot(colRef, (snap) => {
      const items: any[] = [];
      snap.forEach(d => {
        const data = d.data();
        if (!date || data.date === date) {
          items.push({
            date: data.date,
            staffId: data.staffId,
            staffName: data.staffName,
            checkInTime: data.checkInTime,
            checkOutTime: data.checkOutTime,
            updatedAt: data.updatedAt,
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
      try {
        const ref = doc(db, 'schools', schoolId, item.type, item.docKey);
        await setDoc(ref, item.payload, { merge: true });
      } catch (e) {
        remaining.push(item);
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