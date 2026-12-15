import { db, firebaseConfig } from '@/config/firebase';
import {
  collection,
  doc,
  setDoc,
  getDocs,
  onSnapshot,
  getDoc,
  Timestamp,
} from 'firebase/firestore';
import { firestoreErrorHint } from '@/services/firestoreTransport';
import {
  getActiveSchoolId,
  saveGranularAttendance,
  subscribeGranularAttendance,
  saveGranularMarks,
  subscribeGranularMarks,
  saveStaffCheckIn,
  subscribeStaffCheckIns,
  flushGranularOfflineQueue,
} from '@/services/granularFirestoreSync';
import { sanitizeDocument } from '@/utils/firestoreSanitize';
import {
  applyLiveQuoteSettings,
  extractLiveQuoteSettings,
  isValidLoginQuoteText,
} from '@/utils/schoolSettings';
import { mirrorQuoteToActiveSettingsDocs } from '@/services/publicBrandingSync';
import {
  filterTombstoned,
  isRecordTombstoned,
  isTombstoned,
} from '@/utils/deletedTombstones';

export { getActiveSchoolId };

/** REST write budget — a direct fetch either answers fast or the network is unreachable. */
const FIRESTORE_REST_WRITE_TIMEOUT_MS = 8000;

/**
 * Write a single sanitized document through `setDoc` with a short timeout;
 * if the SDK transport stalls (`deadline-exceeded` / `unavailable`) fall
 * back to a direct Firestore REST PATCH of the same document, bypassing
 * the SDK's WebChannel transport and offline queue entirely. Permanent
 * errors (`invalid-argument`, `permission-denied`, …) are re-thrown so
 * the caller can dead-letter them instead of retrying forever.
 */
async function setDocWithRestFallback(
  ref: any,
  data: Record<string, any>,
  collectionPath: string,
  docId: string,
): Promise<void> {
  const projectId = String(firebaseConfig?.projectId || '').trim();
  const apiKey = String(firebaseConfig?.apiKey || '').trim();
  if (!projectId || !apiKey) {
    throw new Error('Firebase config incomplete — cannot fall back to REST write.');
  }

  const timeoutMs = FIRESTORE_REST_WRITE_TIMEOUT_MS;
  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        const err: any = new Error(`Firestore setDoc timed out after ${Math.round(timeoutMs / 1000)}s`);
        err.code = 'deadline-exceeded';
        reject(err);
      }, timeoutMs);
      setDoc(ref, data, { merge: true }).then(
        () => { clearTimeout(timer); resolve(); },
        (err) => { clearTimeout(timer); reject(err); },
      );
    });
  } catch (sdkErr: any) {
    const raw = String(sdkErr?.code || sdkErr?.message || '');
    const bare = raw.includes('/') ? raw.split('/').pop() || raw : raw;
    const code = bare.toLowerCase();
    // Only fall back on transport stalls / timeouts — never on permanent
    // errors (those would just fail again via REST and waste time).
    if (code !== 'deadline-exceeded' && code !== 'unavailable' && code !== 'aborted') {
      throw sdkErr;
    }
    console.warn(
      `[firestoreSync] SDK setDoc stalled (${code}) — falling back to Firestore REST write for ${collectionPath}/${docId}`,
    );
    const url =
      `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}` +
      `/databases/(default)/documents/${encodeURIComponent(collectionPath)}/${encodeURIComponent(docId)}` +
      `?key=${encodeURIComponent(apiKey)}`;

    const fields: Record<string, any> = {};
    for (const k of Object.keys(data)) {
      const v = data[k];
      if (v === null || v === undefined) fields[k] = { nullValue: null };
      else if (typeof v === 'string') fields[k] = { stringValue: v };
      else if (typeof v === 'number') {
        fields[k] = Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
      } else if (typeof v === 'boolean') fields[k] = { booleanValue: v };
      else if (Array.isArray(v)) fields[k] = { arrayValue: { values: v.map((x: any) => ({ stringValue: String(x) })) } };
      else if (typeof v === 'object') {
        const subFields: Record<string, any> = {};
        for (const sk of Object.keys(v)) subFields[sk] = { stringValue: String(v[sk]) };
        fields[k] = { mapValue: { fields: subFields } };
      } else fields[k] = { nullValue: null };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fields }),
        signal: controller.signal,
      });
      clearTimeout(timer);
      if (!res.ok) {
        let detail = '';
        try {
          const body = await res.json();
          detail = String(body?.error?.message || res.statusText);
        } catch {}
        throw new Error(`REST write failed: HTTP ${res.status} ${detail}`);
      }
    } catch (err: any) {
      clearTimeout(timer);
      throw err;
    }
  }
}

const OFFLINE_QUEUE_KEY = 'jamlyan_firestore_sync_queue_v1';
const ROLL_CALL_KEY = 'roll_call';
const ASSESSMENT_SUBMISSIONS_KEY = 'assessment_submissions';
const LEARNER_PROFILES_KEY = 'munyaka_learners';
const MARKS_KEY = 'munyaka_marks';

export interface AttendanceRecordNormalized {
  learnerId: string;
  learnerName: string;
  morningStatus: string;
  afternoonStatus: string;
  remarks?: string;
  date: string;
  [key: string]: any;
}

export interface AttendanceSavePayload {
  date: string;
  records: any[];
  locks: { morning: boolean; afternoon: boolean };
}

export interface AssessmentSubmissionPayload {
  id?: string;
  learnerId?: string;
  studentId?: string;
  assessmentId?: string;
  title?: string;
  score?: number;
  total?: number;
  submittedAt?: string;
  [key: string]: any;
}

export interface LearnerProfilePayload {
  id?: string;
  admissionNumber?: string;
  name?: string;
  fullName?: string;
  classGrade?: string;
  stream?: string;
  gender?: string;
  dateOfBirth?: string;
  parentPhone?: string;
  parentName?: string;
  [key: string]: any;
}

export interface MarksPayload {
  id?: string;
  learnerId?: string;
  studentId?: string;
  examId?: string;
  subject?: string;
  marks?: number;
  totalMarks?: number;
  grade?: string;
  term?: string;
  year?: string;
  [key: string]: any;
}

export function normalizeStatus(val: any): string {
  if (!val) return 'Present';
  const s = String(val).trim().toLowerCase();
  if (s === 'present' || s === 'p' || s === 'yes' || s === 'true' || s === '1') return 'Present';
  if (s === 'absent' || s === 'a' || s === 'no' || s === 'false' || s === '0') return 'Absent';
  if (s === 'late' || s === 'l' || s === 't') return 'Late';
  if (s === 'excused' || s === 'e' || s === 'ex') return 'Excused';
  return String(val);
}

export function normalizeAttendanceRecord(raw: any, date: string): AttendanceRecordNormalized {
  const learnerId = String(raw.learnerId || raw.studentId || raw.admissionNo || raw.id || 'unknown');
  const learnerName = String(raw.learnerName || raw.name || raw.studentName || raw.fullName || 'Learner');

  const morningRaw = raw.morningStatus || raw.morning || raw.am || raw.statusMorning || 'Present';
  const afternoonRaw = raw.afternoonStatus || raw.afternoon || raw.pm || raw.statusAfternoon || 'Present';

  return {
    ...raw,
    learnerId,
    learnerName,
    morningStatus: normalizeStatus(morningRaw),
    afternoonStatus: normalizeStatus(afternoonRaw),
    remarks: String(raw.remarks || raw.comment || raw.note || ''),
    date: String(raw.date || date),
  };
}

// Queue handling for offline capability
function getOfflineQueue(): any[] {
  try {
    const data = localStorage.getItem(OFFLINE_QUEUE_KEY);
    return data ? JSON.parse(data) : [];
  } catch (e) {
    return [];
  }
}

function saveOfflineQueue(queue: any[]) {
  try {
    localStorage.setItem(OFFLINE_QUEUE_KEY, JSON.stringify(queue));
  } catch (e) {
    // ignore
  }
}

export async function flushOfflineQueue(): Promise<void> {
  if (!navigator.onLine) {
    setSyncState({ state: 'offline', errorMessage: null });
    return;
  }
  const queue = getOfflineQueue();
  if (queue.length === 0) {
    setSyncState({ state: 'synced', errorMessage: null, lastSync: new Date().toISOString() });
    return;
  }

  setSyncState({ state: 'syncing', errorMessage: null });
  const remaining: any[] = [];
  const schoolId = getActiveSchoolId();
  let lastError: string | null = null;
  let successCount = 0;

  for (const item of queue) {
    try {
      // Flush-time tombstone guard: an operation queued BEFORE its record
      // was deleted must never resurrect it when the queue finally flushes.
      // Drop tombstoned learners/marks silently (the explicit delete queued
      // by `deleteEntity` owns removal).
      if (item.type === 'learner_profile' && item.data) {
        const learnerId = String(item.data.id || item.data.admissionNumber || '');
        if (learnerId && (isTombstoned('learners', learnerId) || isRecordTombstoned('learners', item.data))) {
          successCount++;
          continue;
        }
      }
      if (item.type === 'marks' && item.data) {
        const learnerId = String(item.data.learnerId || item.data.studentId || item.data.id || '');
        if (learnerId && (isTombstoned('learners', learnerId) || isRecordTombstoned('learners', item.data))) {
          successCount++;
          continue;
        }
      }
      if (item.type === 'attendance' && item.data && Array.isArray(item.data.records)) {
        item.data.records = item.data.records.filter((r: any) => {
          const adm = String(r.learnerId || r.studentId || r.admissionNo || r.id || '');
          return !adm || !(isTombstoned('learners', adm) || isRecordTombstoned('learners', r));
        });
        if (item.data.records.length === 0) {
          successCount++;
          continue;
        }
      }
      if (item.type === 'assessment_submission' && item.data) {
        const learnerId = String(item.data.learnerId || item.data.studentId || item.data.id || '');
        if (learnerId && (isTombstoned('learners', learnerId) || isRecordTombstoned('learners', item.data))) {
          successCount++;
          continue;
        }
      }

      // Re-sanitize immediately before every write — queued payloads may
      // predate the deep sanitizer and must never poison the offline
      // write queue with undefined/NaN/nested-array values.
      if (item.type === 'attendance') {
        const ref = doc(db, 'schools', schoolId, 'attendance', item.date);
        await setDocWithRestFallback(
          ref,
          sanitizeDocument(item.data || {}, `schools/${schoolId}/attendance/${item.date}`),
          `schools/${schoolId}/attendance`,
          item.date,
        );
      } else if (item.type === 'assessment_submission') {
        const subId = item.data.id || `${item.data.learnerId || item.data.studentId || 'std'}_${Date.now()}`;
        const ref = doc(db, 'schools', schoolId, 'submissions', subId);
        await setDocWithRestFallback(
          ref,
          sanitizeDocument(item.data || {}, `schools/${schoolId}/submissions/${subId}`),
          `schools/${schoolId}/submissions`,
          subId,
        );
      } else if (item.type === 'learner_profile') {
        const learnerId = item.data.id || item.data.admissionNumber || `learner_${Date.now()}`;
        const ref = doc(db, 'schools', schoolId, 'learners', learnerId);
        await setDocWithRestFallback(
          ref,
          sanitizeDocument(item.data || {}, `schools/${schoolId}/learners/${learnerId}`),
          `schools/${schoolId}/learners`,
          learnerId,
        );
      } else if (item.type === 'marks') {
        const marksId = item.data.id || `${item.data.learnerId || item.data.studentId || 'std'}_${item.data.examId || 'exam'}_${Date.now()}`;
        const ref = doc(db, 'schools', schoolId, 'marks', marksId);
        await setDocWithRestFallback(
          ref,
          sanitizeDocument(item.data || {}, `schools/${schoolId}/marks/${marksId}`),
          `schools/${schoolId}/marks`,
          marksId,
        );
      } else if (item.type === 'quote_settings') {
        const ref = doc(db, 'schools', schoolId, 'settings', 'login_quote');
        await setDocWithRestFallback(
          ref,
          sanitizeDocument(item.data || {}, `schools/${schoolId}/settings/login_quote`),
          `schools/${schoolId}/settings`,
          'login_quote',
        );
      }
    } catch (e: any) {
      const code = String(e?.code || e?.message || 'unknown').includes('/')
        ? String(e?.code || e?.message || 'unknown').split('/').pop() || 'unknown'
        : String(e?.code || e?.message || 'unknown');
      console.error(
        `Failed to flush queue item (${code}): ${firestoreErrorHint(code.toLowerCase())}`,
        e,
      );
      lastError = e?.code || e?.message || 'Sync failed';
      remaining.push(item);
    }
  }

  saveOfflineQueue(remaining);

  const processed = successCount + (queue.length - remaining.length);
  if (remaining.length === 0) {
    setSyncState({ state: 'synced', errorMessage: null, lastSync: new Date().toISOString() });
  } else if (processed === queue.length) {
    // All items were either flushed or tombstone-skipped — treat as synced.
    setSyncState({ state: 'synced', errorMessage: null, lastSync: new Date().toISOString() });
  } else {
    setSyncState({ state: 'error', errorMessage: lastError || 'Some items failed to sync' });
  }
}

// Attendance sync - delegates to granularFirestoreSync
export async function saveAttendanceRecordsAndLocks({ date, records, locks }: AttendanceSavePayload): Promise<void> {
  // Extract grade and stream from first record or use defaults
  const grade = records[0]?.grade || 'Grade 4';
  const stream = records[0]?.stream || 'Blue';

  // Normalize records
  const normalizedRecords = (records || [])
    .map((r) => normalizeAttendanceRecord(r, date))
    // Tombstone guard: a deleted learner's attendance must never be
    // written to Firestore or localStorage (stale roll-call list).
    .filter((r) => {
      const adm = String(r.learnerId || r.studentId || r.admissionNo || r.id || '');
      return !adm || !(isTombstoned('learners', adm) || isRecordTombstoned('learners', r));
    });

  // 1. Update localStorage
  try {
    const existingRollCallStr = localStorage.getItem(ROLL_CALL_KEY);
    let allRollCall: Record<string, any[]> = {};
    if (existingRollCallStr) {
      try {
        allRollCall = JSON.parse(existingRollCallStr);
      } catch (e) {}
    }
    allRollCall[date] = normalizedRecords;
    localStorage.setItem(ROLL_CALL_KEY, JSON.stringify(allRollCall));

    const submittedKey = `submitted_${date}`;
    localStorage.setItem(submittedKey, JSON.stringify(locks));
  } catch (e) {
    console.error('Error saving attendance to localStorage:', e);
  }

  // 2. Write to granular Firestore
  try {
    await saveGranularAttendance({
      date,
      grade,
      stream,
      records: normalizedRecords,
      locks,
    });
  } catch (e: any) {
    const code = String(e?.code || e?.message || 'unknown');
    console.error(
      `[firestoreSync] saveAttendanceRecordsAndLocks failed (${code}): ${firestoreErrorHint(code.toLowerCase().includes('/') ? code.toLowerCase().split('/').pop() || code.toLowerCase() : code.toLowerCase())}`,
      e,
    );
    const queue = getOfflineQueue();
    queue.push({ type: 'attendance', date, data: { date, records: normalizedRecords, locks }, timestamp: Date.now() });
    saveOfflineQueue(queue);
    setSyncState({
      state: !navigator.onLine ? 'offline' : 'error',
      errorMessage: !navigator.onLine ? null : (e?.code || e?.message || 'Sync failed'),
    });
  }
}

export function subscribeSchoolAttendance(
  date: string,
  onUpdate: (data: { records: any[]; locks: { morning: boolean; afternoon: boolean } }) => void
): () => void {
  const schoolId = getActiveSchoolId();

  // Load initial from localStorage immediately
  try {
    const allRollCallStr = localStorage.getItem(ROLL_CALL_KEY);
    if (allRollCallStr) {
      const allRollCall = JSON.parse(allRollCallStr);
      if (allRollCall[date]) {
        const locksStr = localStorage.getItem(`submitted_${date}`);
        const locks = locksStr ? JSON.parse(locksStr) : { morning: false, afternoon: false };
        onUpdate({ records: allRollCall[date], locks });
      }
    }
  } catch (e) {}

  // For backward compatibility, we subscribe to the first grade/stream found
  // In practice, the Attendance page will call subscribeGranularAttendance directly
  try {
    const ref = doc(db, 'schools', schoolId, 'attendance', date);
    const unsubscribe = onSnapshot(
      ref,
      (docSnap) => {
        if (docSnap.exists()) {
          const data = docSnap.data();
          if (data && data.records) {
            // Tombstone guard: never merge a deleted learner's attendance
            // back into local state from a stale remote snapshot.
            const liveRecords = (data.records || []).filter((r: any) => {
              const adm = String(r.learnerId || r.studentId || r.admissionNo || r.id || '');
              return !adm || !(isTombstoned('learners', adm) || isRecordTombstoned('learners', r));
            });
            const records = liveRecords;
            const locks = data.locks || { morning: false, afternoon: false };

            // NON-DESTRUCTIVE GUARD: an empty cloud attendance record must
            // never wipe non-empty local roll-call data for this date.
            if (records.length === 0) {
              const hasLocalData = (() => {
                try {
                  const allRollCallStr = localStorage.getItem(ROLL_CALL_KEY);
                  if (!allRollCallStr) return false;
                  const allRollCall = JSON.parse(allRollCallStr);
                  return Array.isArray(allRollCall[date]) && allRollCall[date].length > 0;
                } catch {
                  return false;
                }
              })();
              if (hasLocalData) {
                console.warn(
                  `[firestoreSync] BLOCKED empty remote attendance snapshot for ${date} — local roll-call data preserved.`,
                );
                const allRollCallStr = localStorage.getItem(ROLL_CALL_KEY);
                const allRollCall = allRollCallStr ? JSON.parse(allRollCallStr) : {};
                const locksStr = localStorage.getItem(`submitted_${date}`);
                const locks = locksStr ? JSON.parse(locksStr) : { morning: false, afternoon: false };
                onUpdate({ records: allRollCall[date] || [], locks });
                return;
              }
            }

            // Update localStorage cache
            try {
              const allRollCallStr = localStorage.getItem(ROLL_CALL_KEY);
              const allRollCall = allRollCallStr ? JSON.parse(allRollCallStr) : {};
              allRollCall[date] = records;
              localStorage.setItem(ROLL_CALL_KEY, JSON.stringify(allRollCall));
              localStorage.setItem(`submitted_${date}`, JSON.stringify(locks));
              window.dispatchEvent(new CustomEvent('jamlyan:firestore-updated', { detail: { type: 'attendance', date, records } }));
              window.dispatchEvent(new Event('munyaka_learners_updated'));
            } catch (e) {}

            onUpdate({ records, locks });
          }
        }
      },
      (err: any) => {
        const code = String(err?.code || err?.message || 'unknown');
        console.error(
          `Firestore attendance snapshot error (${code}): ${firestoreErrorHint(code.toLowerCase().includes('/') ? code.toLowerCase().split('/').pop() || code.toLowerCase() : code.toLowerCase())}`,
          err,
        );
        setSyncState({
          state: !navigator.onLine ? 'offline' : 'error',
          errorMessage: !navigator.onLine ? null : (err?.code || err?.message || 'Snapshot error'),
        });
      }
    );
    return () => unsubscribe();
  } catch (e) {
    return () => {};
  }
}

// Assessment Submissions sync
export async function saveAssessmentSubmission(sub: AssessmentSubmissionPayload): Promise<void> {
  const schoolId = getActiveSchoolId();
  const subId = sub.id || `${sub.learnerId || sub.studentId || 'std'}_${sub.assessmentId || 'exam'}_${Date.now()}`;
  const enhancedSub = {
    ...sub,
    id: subId,
    submittedAt: sub.submittedAt || new Date().toISOString(),
  };

  // 1. Save to localStorage
  try {
    const existingStr = localStorage.getItem(ASSESSMENT_SUBMISSIONS_KEY);
    let subs: any[] = [];
    if (existingStr) {
      try {
        subs = JSON.parse(existingStr);
      } catch (e) {}
    }
    const idx = subs.findIndex((s: any) => s.id === subId || (s.learnerId === enhancedSub.learnerId && s.assessmentId === enhancedSub.assessmentId));
    if (idx >= 0) {
      subs[idx] = enhancedSub;
    } else {
      subs.push(enhancedSub);
    }
    localStorage.setItem(ASSESSMENT_SUBMISSIONS_KEY, JSON.stringify(subs));
  } catch (e) {
    console.error('Error saving assessment submission to localStorage:', e);
  }

  // Tombstone guard: a deleted learner's assessment submission must never
  // be written to Firestore or queued for sync.
  const subLearnerId = String(enhancedSub.learnerId || enhancedSub.studentId || enhancedSub.id || '');
  if (subLearnerId && (isTombstoned('learners', subLearnerId) || isRecordTombstoned('learners', enhancedSub))) {
    return;
  }

  // 2. Save to Firestore or queue
  try {
    if (!navigator.onLine) {
      throw new Error('Offline');
    }
    setSyncState({ state: 'syncing', errorMessage: null });
    const ref = doc(db, 'schools', schoolId, 'submissions', subId);
    await setDocWithRestFallback(
      ref,
      sanitizeDocument(enhancedSub, `schools/${schoolId}/submissions/${subId}`),
      `schools/${schoolId}/submissions`,
      subId,
    );
    setSyncState({ state: 'synced', errorMessage: null, lastSync: new Date().toISOString() });
  } catch (e: any) {
    const code = String(e?.code || e?.message || 'unknown');
    console.error(
      `[firestoreSync] saveAssessmentSubmission failed (${code}): ${firestoreErrorHint(code.toLowerCase().includes('/') ? code.toLowerCase().split('/').pop() || code.toLowerCase() : code.toLowerCase())}`,
      e,
    );
    const queue = getOfflineQueue();
    queue.push({ type: 'assessment_submission', data: enhancedSub, timestamp: Date.now() });
    saveOfflineQueue(queue);
    setSyncState({
      state: !navigator.onLine ? 'offline' : 'error',
      errorMessage: !navigator.onLine ? null : (e?.code || e?.message || 'Sync failed'),
    });
  }
}

export function subscribeAssessmentSubmissions(onUpdate: (subs: any[]) => void): () => void {
  const schoolId = getActiveSchoolId();

  // Load from localStorage first
  try {
    const existingStr = localStorage.getItem(ASSESSMENT_SUBMISSIONS_KEY);
    if (existingStr) {
      onUpdate(JSON.parse(existingStr));
    }
  } catch (e) {}

  try {
    const colRef = collection(db, 'schools', schoolId, 'submissions');
    const unsubscribe = onSnapshot(
      colRef,
      (snapshot) => {
        const subs: any[] = [];
        snapshot.forEach((doc) => {
          const data = doc.data();
          // Tombstone guard: never merge a deleted learner's submission
          // back into local state from a stale remote snapshot.
          const learnerId = String(data.learnerId || data.studentId || data.id || '');
          if (learnerId && (isTombstoned('learners', learnerId) || isRecordTombstoned('learners', data))) {
            return;
          }
          subs.push(data);
        });

        // NON-DESTRUCTIVE GUARD: an empty cloud collection must never wipe
        // non-empty local assessment submissions data.
        if (subs.length === 0) {
          const hasLocalData = (() => {
            try {
              const raw = localStorage.getItem(ASSESSMENT_SUBMISSIONS_KEY);
              if (!raw) return false;
              const parsed = JSON.parse(raw);
              return Array.isArray(parsed) && parsed.length > 0;
            } catch {
              return false;
            }
          })();
          if (hasLocalData) {
            console.warn(
              '[firestoreSync] BLOCKED empty remote assessment_submissions snapshot — local data preserved.',
            );
            onUpdate(JSON.parse(localStorage.getItem(ASSESSMENT_SUBMISSIONS_KEY) || '[]'));
            return;
          }
        }

        // Merge with any unsynced local queue items (offline entries)
        try {
          const queue = getOfflineQueue();
          const offlineSubs = queue
            .filter((item) => item.type === 'assessment_submission')
            .map((item) => item.data);

          // Merge: offline entries take precedence (they're newer)
          const merged = [...subs];
          for (const offline of offlineSubs) {
            const idx = merged.findIndex((s) => s.id === offline.id || (s.learnerId === offline.learnerId && s.assessmentId === offline.assessmentId));
            if (idx >= 0) {
              merged[idx] = offline;
            } else {
              merged.push(offline);
            }
          }

          // Update localStorage cache with merged data
          localStorage.setItem(ASSESSMENT_SUBMISSIONS_KEY, JSON.stringify(merged));
          onUpdate(merged);
          try {
            window.dispatchEvent(new CustomEvent('jamlyan:firestore-updated', { detail: { type: 'assessment_submissions', count: merged.length } }));
            window.dispatchEvent(new Event('munyaka_learners_updated'));
          } catch (e) {}
        } catch (e) {
          // Fallback to cloud-only
          localStorage.setItem(ASSESSMENT_SUBMISSIONS_KEY, JSON.stringify(subs));
          onUpdate(subs);
        }
      },
      (err: any) => {
        const code = String(err?.code || err?.message || 'unknown');
        console.error(
          `Firestore submissions snapshot error (${code}): ${firestoreErrorHint(code.toLowerCase().includes('/') ? code.toLowerCase().split('/').pop() || code.toLowerCase() : code.toLowerCase())}`,
          err,
        );
        setSyncState({
          state: !navigator.onLine ? 'offline' : 'error',
          errorMessage: !navigator.onLine ? null : (err?.code || err?.message || 'Snapshot error'),
        });
      }
    );
    return () => unsubscribe();
  } catch (e) {
    return () => {};
  }
}

// Learner Profiles sync
export async function saveLearnerProfile(learner: LearnerProfilePayload): Promise<void> {
  const schoolId = getActiveSchoolId();
  const learnerId = learner.id || learner.admissionNumber || `learner_${Date.now()}`;
  const enhancedLearner = {
    ...learner,
    id: learnerId,
    updatedAt: new Date().toISOString(),
  };

  // 1. Save to localStorage
  try {
    const existingStr = localStorage.getItem(LEARNER_PROFILES_KEY);
    let learners: any[] = [];
    if (existingStr) {
      try {
        learners = JSON.parse(existingStr);
      } catch (e) {}
    }
    const idx = learners.findIndex((l: any) => l.id === learnerId || l.admissionNumber === enhancedLearner.admissionNumber);
    if (idx >= 0) {
      learners[idx] = enhancedLearner;
    } else {
      learners.push(enhancedLearner);
    }
    localStorage.setItem(LEARNER_PROFILES_KEY, JSON.stringify(learners));
  } catch (e) {
    console.error('Error saving learner profile to localStorage:', e);
  }

  // Tombstone guard: a purged learner's profile must never be written to
  // Firestore or queued for sync (prevents resurrection after delete).
  if (isTombstoned('learners', learnerId) || isRecordTombstoned('learners', enhancedLearner)) {
    return;
  }

  // 2. Save to Firestore or queue
  try {
    if (!navigator.onLine) {
      throw new Error('Offline');
    }
    setSyncState({ state: 'syncing', errorMessage: null });
    const ref = doc(db, 'schools', schoolId, 'learners', learnerId);
    await setDocWithRestFallback(
      ref,
      sanitizeDocument(enhancedLearner, `schools/${schoolId}/learners/${learnerId}`),
      `schools/${schoolId}/learners`,
      learnerId,
    );
    setSyncState({ state: 'synced', errorMessage: null, lastSync: new Date().toISOString() });
  } catch (e: any) {
    const code = String(e?.code || e?.message || 'unknown');
    console.error(
      `[firestoreSync] saveLearnerProfile failed (${code}): ${firestoreErrorHint(code.toLowerCase().includes('/') ? code.toLowerCase().split('/').pop() || code.toLowerCase() : code.toLowerCase())}`,
      e,
    );
    const queue = getOfflineQueue();
    queue.push({ type: 'learner_profile', data: enhancedLearner, timestamp: Date.now() });
    saveOfflineQueue(queue);
    setSyncState({
      state: !navigator.onLine ? 'offline' : 'error',
      errorMessage: !navigator.onLine ? null : (e?.code || e?.message || 'Sync failed'),
    });
  }
}

export function subscribeLearnerProfiles(onUpdate: (learners: any[]) => void): () => void {
  const schoolId = getActiveSchoolId();

  // Load from localStorage first
  try {
    const existingStr = localStorage.getItem(LEARNER_PROFILES_KEY);
    if (existingStr) {
      onUpdate(JSON.parse(existingStr));
    }
  } catch (e) {}

  try {
    const colRef = collection(db, 'schools', schoolId, 'learners');
    const unsubscribe = onSnapshot(
      colRef,
      (snapshot) => {
        const learners: any[] = [];
        snapshot.forEach((doc) => {
          const data = doc.data();
          // Tombstone guard: never merge a purged learner back into local
          // state from a stale remote snapshot.
          const learnerId = String(data.id || data.admissionNumber || '');
          if (learnerId && (isTombstoned('learners', learnerId) || isRecordTombstoned('learners', data))) {
            return;
          }
          learners.push(data);
        });

        // NON-DESTRUCTIVE GUARD: an empty cloud collection must never wipe
        // non-empty local learner data (e.g. a misconfigured schoolId or a
        // transient read error returning 0 docs). Local-only records are
        // preserved; the next successful pull reconciles them.
        if (learners.length === 0) {
          const hasLocalData = (() => {
            try {
              const raw = localStorage.getItem(LEARNER_PROFILES_KEY);
              if (!raw) return false;
              const parsed = JSON.parse(raw);
              return Array.isArray(parsed) && parsed.length > 0;
            } catch {
              return false;
            }
          })();
          if (hasLocalData) {
            console.warn(
              '[firestoreSync] BLOCKED empty remote learners snapshot — local learner data preserved.',
            );
            onUpdate(JSON.parse(localStorage.getItem(LEARNER_PROFILES_KEY) || '[]'));
            return;
          }
        }

        // Merge with any unsynced local queue items (offline entries)
        try {
          const queue = getOfflineQueue();
          const offlineLearners = queue
            .filter((item) => item.type === 'learner_profile')
            .map((item) => item.data);

          // Reconcile: authoritative Firestore learners list vs local localStorage cache
          // Remove local-only phantom/deleted learner entries that no longer exist in Firestore
          // (unless they are actively queued in jamlyan_firestore_sync_queue_v1 awaiting upload)
          const queuedIds = new Set(offlineLearners.map(l => l.id || l.admissionNumber));

          const merged = [...learners];
          for (const offline of offlineLearners) {
            const idx = merged.findIndex((l) => l.id === offline.id || l.admissionNumber === offline.admissionNumber);
            if (idx >= 0) {
              merged[idx] = offline;
            } else {
              merged.push(offline);
            }
          }

          // Update localStorage cache with authoritative merged data
          localStorage.setItem(LEARNER_PROFILES_KEY, JSON.stringify(merged));
          localStorage.setItem('munyaka_learners', JSON.stringify(merged));
          localStorage.setItem('munyaka_learners_directory', JSON.stringify(merged));
          try {
            window.dispatchEvent(new CustomEvent('jamlyan:firestore-updated', { detail: { type: 'learners', count: merged.length } }));
            window.dispatchEvent(new Event('munyaka_learners_updated'));
          } catch (e) {}
          onUpdate(merged);
        } catch (e) {
          // Fallback to cloud-only
          localStorage.setItem(LEARNER_PROFILES_KEY, JSON.stringify(learners));
          localStorage.setItem('munyaka_learners', JSON.stringify(learners));
          localStorage.setItem('munyaka_learners_directory', JSON.stringify(learners));
          onUpdate(learners);
        }
      },
      (err: any) => {
        const code = String(err?.code || err?.message || 'unknown');
        console.error(
          `Firestore learners snapshot error (${code}): ${firestoreErrorHint(code.toLowerCase().includes('/') ? code.toLowerCase().split('/').pop() || code.toLowerCase() : code.toLowerCase())}`,
          err,
        );
        setSyncState({
          state: !navigator.onLine ? 'offline' : 'error',
          errorMessage: !navigator.onLine ? null : (err?.code || err?.message || 'Snapshot error'),
        });
      }
    );
    return () => unsubscribe();
  } catch (e) {
    return () => {};
  }
}

// Marks sync - delegates to granularFirestoreSync
export async function saveMarks(marks: MarksPayload): Promise<void> {
  const schoolId = getActiveSchoolId();
  const marksId = marks.id || `${marks.learnerId || marks.studentId || 'std'}_${marks.examId || 'exam'}_${Date.now()}`;
  const enhancedMarks = {
    ...marks,
    id: marksId,
    updatedAt: new Date().toISOString(),
  };

  // 1. Save to localStorage
  try {
    const existingStr = localStorage.getItem(MARKS_KEY);
    let marksList: any[] = [];
    if (existingStr) {
      try {
        marksList = JSON.parse(existingStr);
      } catch (e) {}
    }
    const idx = marksList.findIndex((m: any) => m.id === marksId || (m.learnerId === enhancedMarks.learnerId && m.examId === enhancedMarks.examId && m.subject === enhancedMarks.subject));
    if (idx >= 0) {
      marksList[idx] = enhancedMarks;
    } else {
      marksList.push(enhancedMarks);
    }
    localStorage.setItem(MARKS_KEY, JSON.stringify(marksList));
  } catch (e) {
    console.error('Error saving marks to localStorage:', e);
  }

  // Tombstone guard: a deleted learner's marks must never be written to
  // Firestore or queued for sync (prevents resurrection after delete).
  const marksLearnerId = String(enhancedMarks.learnerId || enhancedMarks.studentId || enhancedMarks.id || '');
  if (marksLearnerId && (isTombstoned('learners', marksLearnerId) || isRecordTombstoned('learners', enhancedMarks))) {
    return;
  }

  // 2. Save to Firestore or queue
  try {
    if (!navigator.onLine) {
      throw new Error('Offline');
    }
    setSyncState({ state: 'syncing', errorMessage: null });
    const ref = doc(db, 'schools', schoolId, 'marks', marksId);
    await setDocWithRestFallback(
      ref,
      sanitizeDocument(enhancedMarks, `schools/${schoolId}/marks/${marksId}`),
      `schools/${schoolId}/marks`,
      marksId,
    );
    setSyncState({ state: 'synced', errorMessage: null, lastSync: new Date().toISOString() });
  } catch (e: any) {
    const code = String(e?.code || e?.message || 'unknown');
    console.error(
      `[firestoreSync] saveMarks failed (${code}): ${firestoreErrorHint(code.toLowerCase().includes('/') ? code.toLowerCase().split('/').pop() || code.toLowerCase() : code.toLowerCase())}`,
      e,
    );
    const queue = getOfflineQueue();
    queue.push({ type: 'marks', data: enhancedMarks, timestamp: Date.now() });
    saveOfflineQueue(queue);
    setSyncState({
      state: !navigator.onLine ? 'offline' : 'error',
      errorMessage: !navigator.onLine ? null : (e?.code || e?.message || 'Sync failed'),
    });
  }
}

export function subscribeMarks(onUpdate: (marks: any[]) => void): () => void {
  const schoolId = getActiveSchoolId();

  // Load from localStorage first
  try {
    const existingStr = localStorage.getItem(MARKS_KEY);
    if (existingStr) {
      onUpdate(JSON.parse(existingStr));
    }
  } catch (e) {}

  try {
    const colRef = collection(db, 'schools', schoolId, 'marks');
    const unsubscribe = onSnapshot(
      colRef,
      (snapshot) => {
        const marks: any[] = [];
        snapshot.forEach((doc) => {
          const data = doc.data();
          // Tombstone guard: never merge a deleted learner's marks back
          // into local state from a stale remote snapshot.
          const learnerId = String(data.learnerId || data.studentId || data.id || '');
          if (learnerId && (isTombstoned('learners', learnerId) || isRecordTombstoned('learners', data))) {
            return;
          }
          marks.push(data);
        });

        // NON-DESTRUCTIVE GUARD: an empty cloud collection must never wipe
        // non-empty local marks data.
        if (marks.length === 0) {
          const hasLocalData = (() => {
            try {
              const raw = localStorage.getItem(MARKS_KEY);
              if (!raw) return false;
              const parsed = JSON.parse(raw);
              return Array.isArray(parsed) && parsed.length > 0;
            } catch {
              return false;
            }
          })();
          if (hasLocalData) {
            console.warn(
              '[firestoreSync] BLOCKED empty remote marks snapshot — local marks data preserved.',
            );
            onUpdate(JSON.parse(localStorage.getItem(MARKS_KEY) || '[]'));
            return;
          }
        }

        // Merge with any unsynced local queue items (offline entries)
        try {
          const queue = getOfflineQueue();
          const offlineMarks = queue
            .filter((item) => item.type === 'marks')
            .map((item) => item.data);

          // Merge: offline entries take precedence (they're newer)
          const merged = [...marks];
          for (const offline of offlineMarks) {
            const idx = merged.findIndex((m) => m.id === offline.id || (m.learnerId === offline.learnerId && m.examId === offline.examId && m.subject === offline.subject));
            if (idx >= 0) {
              merged[idx] = offline;
            } else {
              merged.push(offline);
            }
          }

          // Update localStorage cache with merged data
          localStorage.setItem(MARKS_KEY, JSON.stringify(merged));
          try {
            window.dispatchEvent(new CustomEvent('jamlyan:firestore-updated', { detail: { type: 'marks', count: merged.length } }));
            window.dispatchEvent(new Event('munyaka_learners_updated'));
          } catch (e) {}
          onUpdate(merged);
        } catch (e) {
          // Fallback to cloud-only
          localStorage.setItem(MARKS_KEY, JSON.stringify(marks));
          onUpdate(marks);
        }
      },
      (err: any) => {
        const code = String(err?.code || err?.message || 'unknown');
        console.error(
          `Firestore marks snapshot error (${code}): ${firestoreErrorHint(code.toLowerCase().includes('/') ? code.toLowerCase().split('/').pop() || code.toLowerCase() : code.toLowerCase())}`,
          err,
        );
        setSyncState({
          state: !navigator.onLine ? 'offline' : 'error',
          errorMessage: !navigator.onLine ? null : (err?.code || err?.message || 'Snapshot error'),
        });
      }
    );
    return () => unsubscribe();
  } catch (e) {
    return () => {};
  }
}

export async function pullOnceAttendanceAndSubmissions(date?: string): Promise<void> {
  await flushOfflineQueue();
  const schoolId = getActiveSchoolId();
  const targetDate = date || new Date().toISOString().split('T')[0];

  try {
    // Pull attendance for targetDate
    const attRef = doc(db, 'schools', schoolId, 'attendance', targetDate);
    const attSnap = await getDoc(attRef);
    if (attSnap.exists()) {
      const data = attSnap.data();
      if (data && data.records) {
        // Tombstone guard: never pull a deleted learner's attendance into
        // localStorage.
        const liveRecords = (data.records || []).filter((r: any) => {
          const adm = String(r.learnerId || r.studentId || r.admissionNo || r.id || '');
          return !adm || !(isTombstoned('learners', adm) || isRecordTombstoned('learners', r));
        });
        const allRollCallStr = localStorage.getItem(ROLL_CALL_KEY);
        const allRollCall = allRollCallStr ? JSON.parse(allRollCallStr) : {};
        allRollCall[targetDate] = liveRecords;
        localStorage.setItem(ROLL_CALL_KEY, JSON.stringify(allRollCall));
        if (data.locks) {
          localStorage.setItem(`submitted_${targetDate}`, JSON.stringify(data.locks));
        }
      }
    }

    // Pull all submissions
    const subColRef = collection(db, 'schools', schoolId, 'submissions');
    const subSnap = await getDocs(subColRef);
    const subs: any[] = [];
    subSnap.forEach((d) => {
      const data = d.data();
      // Tombstone guard: never pull a deleted learner's submission.
      const learnerId = String(data.learnerId || data.studentId || data.id || '');
      if (learnerId && (isTombstoned('learners', learnerId) || isRecordTombstoned('learners', data))) {
        return;
      }
      subs.push(data);
    });
    if (subs.length > 0) {
      localStorage.setItem(ASSESSMENT_SUBMISSIONS_KEY, JSON.stringify(subs));
    }

    // Pull all learners
    const learnerColRef = collection(db, 'schools', schoolId, 'learners');
    const learnerSnap = await getDocs(learnerColRef);
    const learners: any[] = [];
    learnerSnap.forEach((d) => {
      const data = d.data();
      // Tombstone guard: never pull a purged learner into localStorage.
      const learnerId = String(data.id || data.admissionNumber || '');
      if (learnerId && (isTombstoned('learners', learnerId) || isRecordTombstoned('learners', data))) {
        return;
      }
      learners.push(data);
    });
    if (learners.length > 0) {
      localStorage.setItem(LEARNER_PROFILES_KEY, JSON.stringify(learners));
      localStorage.setItem('munyaka_learners', JSON.stringify(learners));
      localStorage.setItem('munyaka_learners_directory', JSON.stringify(learners));
      try {
        window.dispatchEvent(new CustomEvent('jamlyan:firestore-updated', { detail: { type: 'learners', count: learners.length } }));
        window.dispatchEvent(new Event('munyaka_learners_updated'));
      } catch (e) {}
    }

    // Pull all marks
    const marksColRef = collection(db, 'schools', schoolId, 'marks');
    const marksSnap = await getDocs(marksColRef);
    const marks: any[] = [];
    marksSnap.forEach((d) => {
      const data = d.data();
      // Tombstone guard: never pull a deleted learner's marks.
      const learnerId = String(data.learnerId || data.studentId || data.id || '');
      if (learnerId && (isTombstoned('learners', learnerId) || isRecordTombstoned('learners', data))) {
        return;
      }
      marks.push(data);
    });
    if (marks.length > 0) {
      localStorage.setItem(MARKS_KEY, JSON.stringify(marks));
    }

    // Pull quote / styling settings — routed through the shared live-quote
    // helpers so EVERY quote key (config object + scalar fallbacks) stays
    // consistent and the Login banner updates immediately.
    const quoteRef = doc(db, 'schools', schoolId, 'settings', 'login_quote');
    const quoteSnap = await getDoc(quoteRef);
    if (quoteSnap.exists()) {
      const qData = quoteSnap.data();
      if (qData) {
        const extracted = extractLiveQuoteSettings(qData);
        if (Object.keys(extracted).length > 0) {
          applyLiveQuoteSettings(extracted);
        }
      }
    }
  } catch (e: any) {
    const code = String(e?.code || e?.message || 'unknown');
    console.error(
      `Error pulling attendance, submissions, learners, marks & quote from Firestore (${code}): ${firestoreErrorHint(code.toLowerCase().includes('/') ? code.toLowerCase().split('/').pop() || code.toLowerCase() : code.toLowerCase())}`,
      e,
    );
  }
}

// Quote & Styling sync
export interface QuoteSettingsPayload {
  quote?: string;
  author?: string;
  textTransform?: string;
  accentColor?: string;
  theme?: string;
  [key: string]: any;
}

export async function saveQuoteSettings(payload: QuoteSettingsPayload): Promise<void> {
  const schoolId = getActiveSchoolId();

  // Normalize + persist locally through the shared live-quote helpers so
  // the config object and every scalar fallback key stay consistent.
  // `extractLiveQuoteSettings` reads ONLY the canonical `loginQuote`
  // field (and its explicit aliases) and rejects postal addresses and
  // bare year-only values like "2026".
  const extracted = extractLiveQuoteSettings(payload);
  if (Object.keys(extracted).length > 0) {
    applyLiveQuoteSettings(extracted);
  }

  // Canonical quote text: the exact string the Quote Manager saved.
  // Never fall back to a raw payload field that failed validation —
  // that is how "2026" (academicYear) reached the Firestore doc.
  const canonicalQuote = isValidLoginQuoteText(extracted.text, payload)
    ? extracted.text
    : '';

  // Build the sanitized Firestore document (both alias shapes included so
  // every reader — Login banner, public hydration, universal sync — agrees).
  const cleanPayload = sanitizeDocument(
    {
      ...payload,
      loginQuote: canonicalQuote,
      activeLoginQuote: canonicalQuote,
      quote: canonicalQuote,
      text: canonicalQuote,
      accentColor: extracted.colorId ?? payload.accentColor ?? payload.colorId,
      colorId: extracted.colorId ?? payload.colorId ?? payload.accentColor,
      textTransform: extracted.textTransform ?? payload.textTransform,
      isUppercase: extracted.isUppercase ?? payload.isUppercase,
      isFlashing: extracted.isFlashing ?? payload.isFlashing,
      updatedAt: new Date().toISOString(),
    },
    `schools/${schoolId}/settings/login_quote`,
  );

  // Save to Firestore or queue
  try {
    if (!navigator.onLine) {
      throw new Error('Offline');
    }
    setSyncState({ state: 'syncing', errorMessage: null });
    const ref = doc(db, 'schools', schoolId, 'settings', 'login_quote');
    await setDocWithRestFallback(
      ref,
      cleanPayload,
      `schools/${schoolId}/settings`,
      'login_quote',
    );
    console.log(
      '[SettingsSync] Saved public branding to Firestore:',
      `schools/${schoolId}/settings/login_quote`,
      cleanPayload,
    );
    setSyncState({ state: 'synced', errorMessage: null, lastSync: new Date().toISOString() });
  } catch (e: any) {
    const code = String(e?.code || e?.message || 'unknown');
    console.error(
      `[SettingsSync] Save failed (${code}): ${firestoreErrorHint(code.toLowerCase().includes('/') ? code.toLowerCase().split('/').pop() || code.toLowerCase() : code.toLowerCase())}`,
      e,
    );
    const queue = getOfflineQueue();
    queue.push({ type: 'quote_settings', data: cleanPayload, timestamp: Date.now() });
    saveOfflineQueue(queue);
    setSyncState({
      state: !navigator.onLine ? 'offline' : 'error',
      errorMessage: !navigator.onLine ? null : (e?.code || e?.message || 'Sync failed'),
    });
  }

  // Mirror the quote fields into the actively-used settings documents
  // (munyaka_system_settings / system_settings / munyaka_settings /
  // school_profile) with merge:true so the quote is captured in
  // Firestore through proven write paths even if the standalone
  // `login_quote` doc write above was rejected. Quote fields only —
  // no other field in those documents is touched. Best-effort: the
  // local save already succeeded and failures only log.
  if (canonicalQuote !== '') {
    try {
      await mirrorQuoteToActiveSettingsDocs(
        {
          loginQuote: canonicalQuote,
          activeLoginQuote: canonicalQuote,
          quote: canonicalQuote,
          text: canonicalQuote,
          accentColor: cleanPayload.accentColor,
          colorId: cleanPayload.colorId,
          textTransform: cleanPayload.textTransform,
          isUppercase: cleanPayload.isUppercase,
          isFlashing: cleanPayload.isFlashing,
          updatedAt: cleanPayload.updatedAt,
          updated_at: cleanPayload.updatedAt,
        },
        schoolId,
      );
    } catch (mirrorErr: any) {
      console.warn(
        '[SettingsSync] Quote mirror to active settings docs failed:',
        mirrorErr?.code,
        mirrorErr?.message,
      );
    }
  }
}

export function subscribeQuoteSettings(onUpdate: (payload: QuoteSettingsPayload) => void): () => void {
  const schoolId = getActiveSchoolId();

  // Load from localStorage first
  try {
    const cached = {
      quote: localStorage.getItem('munyaka_login_quote'),
      author: localStorage.getItem('munyaka_login_author'),
      textTransform: localStorage.getItem('munyaka_login_quote_transform'),
      accentColor: localStorage.getItem('munyaka_login_quote_color'),
      theme: localStorage.getItem('munyaka_login_quote_theme'),
    };
    if (cached.quote || cached.author) {
      onUpdate(cached);
    }
  } catch (e) {}

  try {
    const ref = doc(db, 'schools', schoolId, 'settings', 'login_quote');
    const unsubscribe = onSnapshot(
      ref,
      (docSnap) => {
        if (docSnap.exists()) {
          const data = docSnap.data();
          if (data) {
            // Route through the shared helpers so the config object key
            // (read by the Login banner) is updated too — previously only
            // the scalar keys were written, leaving other devices showing
            // their stale cached quote indefinitely.
            const extracted = extractLiveQuoteSettings(data);
            if (Object.keys(extracted).length > 0) {
              applyLiveQuoteSettings(extracted);
            }
            onUpdate(data);
          }
        }
      },
      (err: any) => {
        const code = String(err?.code || err?.message || 'unknown');
        console.error(
          `Firestore quote settings snapshot error (${code}): ${firestoreErrorHint(code.toLowerCase().includes('/') ? code.toLowerCase().split('/').pop() || code.toLowerCase() : code.toLowerCase())}`,
          err,
        );
        setSyncState({
          state: !navigator.onLine ? 'offline' : 'error',
          errorMessage: !navigator.onLine ? null : (err?.code || err?.message || 'Snapshot error'),
        });
      }
    );
    return () => unsubscribe();
  } catch (e) {
    return () => {};
  }
}

// Sync status helpers
export function getSyncQueueLength(): number {
  return getOfflineQueue().length;
}

export function isOnline(): boolean {
  return navigator.onLine;
}

// ── Sync State Manager ────────────────────────────────────────────────────────
// Exposes a reactive sync state (synced | syncing | offline | error) with
// error message and queued item count so any UI can surface sync status.

export type SyncState = 'synced' | 'syncing' | 'offline' | 'error';

export interface SyncStatus {
  state: SyncState;
  queuedCount: number;
  errorMessage: string | null;
  lastSync: string | null;
}

const SYNC_STATE_KEY = 'munyaka_sync_state_v1';

let currentSyncState: SyncStatus = {
  state: 'synced',
  queuedCount: 0,
  errorMessage: null,
  lastSync: null,
};

const listeners: Array<(status: SyncStatus) => void> = [];

function persistState(status: SyncStatus) {
  try {
    localStorage.setItem(SYNC_STATE_KEY, JSON.stringify(status));
  } catch (e) {
    // ignore
  }
}

function notifyListeners() {
  const snapshot = { ...currentSyncState };
  for (const listener of listeners) {
    try {
      listener(snapshot);
    } catch (e) {
      // ignore listener errors
    }
  }
}

export function setSyncState(partial: Partial<SyncStatus>) {
  currentSyncState = { ...currentSyncState, ...partial };
  currentSyncState.queuedCount = getOfflineQueue().length;
  persistState(currentSyncState);
  notifyListeners();
}

export function getSyncState(): SyncStatus {
  return { ...currentSyncState };
}

export function subscribeSyncState(listener: (status: SyncStatus) => void): () => void {
  listeners.push(listener);
  // Emit current state immediately
  try {
    listener({ ...currentSyncState });
  } catch (e) {
    // ignore
  }
  return () => {
    const idx = listeners.indexOf(listener);
    if (idx >= 0) listeners.splice(idx, 1);
  };
}

export function initializeSyncState() {
  try {
    const stored = localStorage.getItem(SYNC_STATE_KEY);
    if (stored) {
      currentSyncState = JSON.parse(stored);
    }
  } catch (e) {
    // ignore
  }
  currentSyncState.queuedCount = getOfflineQueue().length;
  notifyListeners();

  // Listen for online/offline changes
  const handleOnline = () => {
    setSyncState({ state: 'synced', errorMessage: null });
  };
  const handleOffline = () => {
    setSyncState({ state: 'offline', errorMessage: null });
  };
  const handleQueueUpdated = () => {
    setSyncState({ queuedCount: getOfflineQueue().length });
  };
  window.addEventListener('online', handleOnline);
  window.addEventListener('offline', handleOffline);
  window.addEventListener('sync-queue-updated', handleQueueUpdated);

  return () => {
    window.removeEventListener('online', handleOnline);
    window.removeEventListener('offline', handleOffline);
    window.removeEventListener('sync-queue-updated', handleQueueUpdated);
  };
}