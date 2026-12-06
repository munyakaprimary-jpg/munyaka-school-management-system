import { db } from "../config/firebase";
import {
  collection,
  doc,
  setDoc,
  getDocs,
  onSnapshot,
  getDoc,
  Timestamp,
  enableIndexedDbPersistence
} from "firebase/firestore";

// Enable offline persistence for Firestore if supported
try {
  enableIndexedDbPersistence(db).catch((err) => {
    if (err.code === 'failed-precondition') {
      console.warn("Firestore persistence failed: Multiple tabs open");
    } else if (err.code === 'unimplemented') {
      console.warn("Firestore persistence not available in this browser");
    }
  });
} catch (e) {}

const OFFLINE_QUEUE_KEY = "jamlyan_granular_firestore_sync_queue_v2";

export function getActiveSchoolId(): string {
  try {
    const stored = localStorage.getItem("active_school_id") || localStorage.getItem("schoolId");
    if (stored && stored.trim() !== "") return stored.trim();
  } catch (e) {}
  try {
    localStorage.setItem("active_school_id", "munyaka-primary-js");
    localStorage.setItem("schoolId", "munyaka-primary-js");
  } catch (e) {}
  return "munyaka-primary-js";
}

// Helper to sanitize slug keys for Firestore document IDs (e.g., "Grade 4" & "Blue" -> "grade_4_blue")
export function slugifyKey(str: string): string {
  return String(str || "general")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_]/g, "_")
    .replace(/_+/g, "_");
}

// ── 1. Granular Attendance Sync (schools/{schoolId}/attendance/{date}_{grade}_{stream}) ──
export async function saveGranularAttendance({
  date,
  grade,
  stream,
  records,
  locks
}: {
  date: string;
  grade: string;
  stream: string;
  records: any[];
  locks?: { morning: boolean; afternoon: boolean };
}): Promise<void> {
  const schoolId = getActiveSchoolId();
  const docKey = `${date}_${slugifyKey(grade)}_${slugifyKey(stream)}`;
  
  // Save to localStorage cache immediately
  try {
    const cacheKey = `roll_call_${date}_${grade}_${stream}`;
    localStorage.setItem(cacheKey, JSON.stringify(records));
    if (locks) {
      localStorage.setItem(`submitted_${date}_${grade}_${stream}`, JSON.stringify(locks));
    }
    // Also save to global legacy roll_call for backward compatibility
    const globalRollCall = JSON.parse(localStorage.getItem("roll_call") || "{}");
    globalRollCall[date] = records;
    localStorage.setItem("roll_call", JSON.stringify(globalRollCall));
  } catch (e) {}

  const payload = {
    schoolId,
    date,
    grade,
    stream,
    records,
    locks: locks || { morning: false, afternoon: false },
    updatedAt: new Date().toISOString()
  };

  try {
    if (!navigator.onLine) throw new Error("Offline");
    const ref = doc(db, "schools", schoolId, "attendance", docKey);
    await setDoc(ref, payload, { merge: true });
    setSyncState({ state: 'synced', lastSync: new Date().toISOString() });
  } catch (err) {
    queueOfflineOperation({ type: "attendance", docKey, payload });
    setSyncState({ state: 'offline', errorMessage: 'Offline - queued to Firestore' });
  }
}

export function subscribeGranularAttendance(
  date: string,
  grade: string,
  stream: string,
  onUpdate: (data: { records: any[]; locks: { morning: boolean; afternoon: boolean } }) => void
): () => void {
  const schoolId = getActiveSchoolId();
  const docKey = `${date}_${slugifyKey(grade)}_${slugifyKey(stream)}`;

  // Load from local storage immediately
  try {
    const local = localStorage.getItem(`roll_call_${date}_${grade}_${stream}`);
    const locksLocal = localStorage.getItem(`submitted_${date}_${grade}_${stream}`);
    if (local) {
      onUpdate({
        records: JSON.parse(local),
        locks: locksLocal ? JSON.parse(locksLocal) : { morning: false, afternoon: false }
      });
    }
  } catch (e) {}

  try {
    const ref = doc(db, "schools", schoolId, "attendance", docKey);
    const unsubscribe = onSnapshot(ref, (snap) => {
      if (snap.exists()) {
        const data = snap.data();
        if (data && data.records) {
          try {
            localStorage.setItem(`roll_call_${date}_${grade}_${stream}`, JSON.stringify(data.records));
            if (data.locks) {
              localStorage.setItem(`submitted_${date}_${grade}_${stream}`, JSON.stringify(data.locks));
            }
            window.dispatchEvent(new CustomEvent('munyaka:attendance-updated', { detail: { date, grade, stream } }));
          } catch (e) {}
          onUpdate({ records: data.records, locks: data.locks || { morning: false, afternoon: false } });
        }
      }
    }, (err) => {
      console.warn("Attendance snapshot warning:", err);
    });
    return () => unsubscribe();
  } catch (e) {
    return () => {};
  }
}

// ── 2. Granular Marks Sync (schools/{schoolId}/marks/{term}_{exam}_{grade}_{stream}_{subject}) ──
export async function saveGranularMarks({
  term,
  exam,
  grade,
  stream,
  subject,
  marksRecords
}: {
  term: string;
  exam: string;
  grade: string;
  stream: string;
  subject: string;
  marksRecords: any[];
}): Promise<void> {
  const schoolId = getActiveSchoolId();
  const docKey = `${slugifyKey(term)}_${slugifyKey(exam)}_${slugifyKey(grade)}_${slugifyKey(stream)}_${slugifyKey(subject)}`;

  try {
    const cacheKey = `munyaka_marks_${docKey}`;
    localStorage.setItem(cacheKey, JSON.stringify(marksRecords));
    // Also save to global munyaka_marks array
    const allMarks = JSON.parse(localStorage.getItem("munyaka_marks") || "[]");
    const filtered = allMarks.filter((m: any) => !(m.term === term && m.exam === exam && m.grade === grade && m.stream === stream && m.subject === subject));
    localStorage.setItem("munyaka_marks", JSON.stringify([...filtered, ...marksRecords]));
  } catch (e) {}

  const payload = {
    schoolId,
    term,
    exam,
    grade,
    stream,
    subject,
    marksRecords,
    updatedAt: new Date().toISOString()
  };

  try {
    if (!navigator.onLine) throw new Error("Offline");
    const ref = doc(db, "schools", schoolId, "marks", docKey);
    await setDoc(ref, payload, { merge: true });
    setSyncState({ state: 'synced', lastSync: new Date().toISOString() });
  } catch (e) {
    queueOfflineOperation({ type: "marks", docKey, payload });
    setSyncState({ state: 'offline', errorMessage: 'Offline - marks queued' });
  }
}

export function subscribeGranularMarks(
  term: string,
  exam: string,
  grade: string,
  stream: string,
  subject: string,
  onUpdate: (marks: any[]) => void
): () => void {
  const schoolId = getActiveSchoolId();
  const docKey = `${slugifyKey(term)}_${slugifyKey(exam)}_${slugifyKey(grade)}_${slugifyKey(stream)}_${slugifyKey(subject)}`;

  try {
    const local = localStorage.getItem(`munyaka_marks_${docKey}`);
    if (local) onUpdate(JSON.parse(local));
  } catch (e) {}

  try {
    const ref = doc(db, "schools", schoolId, "marks", docKey);
    const unsubscribe = onSnapshot(ref, (snap) => {
      if (snap.exists()) {
        const data = snap.data();
        if (data && data.marksRecords) {
          try {
            localStorage.setItem(`munyaka_marks_${docKey}`, JSON.stringify(data.marksRecords));
          } catch (e) {}
          onUpdate(data.marksRecords);
        }
      }
    }, () => {});
    return () => unsubscribe();
  } catch (e) {
    return () => {};
  }
}

// ── 3. Granular Staff Check-ins (schools/{schoolId}/checkins/{date}_{staffId}) ──
export async function saveStaffCheckIn({
  date,
  staffId,
  checkInData
}: {
  date: string;
  staffId: string;
  checkInData: any;
}): Promise<void> {
  const schoolId = getActiveSchoolId();
  const docKey = `${date}_${slugifyKey(staffId)}`;

  try {
    const key = `munyaka_checkin_${docKey}`;
    localStorage.setItem(key, JSON.stringify(checkInData));
  } catch (e) {}

  const payload = {
    schoolId,
    date,
    staffId,
    ...checkInData,
    updatedAt: new Date().toISOString()
  };

  try {
    if (!navigator.onLine) throw new Error("Offline");
    const ref = doc(db, "schools", schoolId, "checkins", docKey);
    await setDoc(ref, payload, { merge: true });
    setSyncState({ state: 'synced', lastSync: new Date().toISOString() });
  } catch (e) {
    queueOfflineOperation({ type: "checkin", docKey, payload });
    setSyncState({ state: 'offline', errorMessage: 'Check-in queued offline' });
  }
}

export function subscribeStaffCheckIns(
  date: string,
  onUpdate: (checkins: any[]) => void
): () => void {
  const schoolId = getActiveSchoolId();

  try {
    const colRef = collection(db, "schools", schoolId, "checkins");
    const unsubscribe = onSnapshot(colRef, (snap) => {
      const items: any[] = [];
      snap.forEach(d => {
        const data = d.data();
        if (!date || data.date === date) items.push(data);
      });
      onUpdate(items);
    }, () => {});
    return () => unsubscribe();
  } catch (e) {
    return () => {};
  }
}

// ── 4. Granular Notices & Events (schools/{schoolId}/notices/{noticeId}) ──
export async function saveGranularNotice(notice: { id?: string; title: string; content: string; [key: string]: any }): Promise<void> {
  const schoolId = getActiveSchoolId();
  const noticeId = notice.id || `notice_${Date.now()}`;
  const payload = {
    ...notice,
    id: noticeId,
    updatedAt: new Date().toISOString()
  };

  try {
    const existing = JSON.parse(localStorage.getItem("munyaka_notices") || "[]");
    const filtered = existing.filter((n: any) => n.id !== noticeId);
    localStorage.setItem("munyaka_notices", JSON.stringify([payload, ...filtered]));
  } catch (e) {}

  try {
    if (!navigator.onLine) throw new Error("Offline");
    const ref = doc(db, "schools", schoolId, "notices", noticeId);
    await setDoc(ref, payload, { merge: true });
    setSyncState({ state: 'synced', lastSync: new Date().toISOString() });
  } catch (e) {
    queueOfflineOperation({ type: "notice", docKey: noticeId, payload });
  }
}

export function subscribeGranularNotices(onUpdate: (notices: any[]) => void): () => void {
  const schoolId = getActiveSchoolId();

  try {
    const colRef = collection(db, "schools", schoolId, "notices");
    const unsubscribe = onSnapshot(colRef, (snap) => {
      const list: any[] = [];
      snap.forEach(d => list.push(d.data()));
      if (list.length > 0) {
        try {
          localStorage.setItem("munyaka_notices", JSON.stringify(list));
        } catch (e) {}
        onUpdate(list);
      }
    }, () => {});
    return () => unsubscribe();
  } catch (e) {
    return () => {};
  }
}

// Offline Queue Handler
function queueOfflineOperation(item: { type: string; docKey: string; payload: any }) {
  try {
    const queue = JSON.parse(localStorage.getItem(OFFLINE_QUEUE_KEY) || "[]");
    queue.push({ ...item, timestamp: Date.now() });
    localStorage.setItem(OFFLINE_QUEUE_KEY, JSON.stringify(queue));
  } catch (e) {}
}

export async function flushGranularOfflineQueue(): Promise<void> {
  if (!navigator.onLine) return;
  try {
    const queue = JSON.parse(localStorage.getItem(OFFLINE_QUEUE_KEY) || "[]");
    if (queue.length === 0) return;

    const schoolId = getActiveSchoolId();
    const remaining: any[] = [];

    for (const item of queue) {
      try {
        let path = item.type;
        if (item.type === 'attendance') path = 'attendance';
        else if (item.type === 'marks') path = 'marks';
        else if (item.type === 'checkin') path = 'checkins';
        else if (item.type === 'notice') path = 'notices';

        const ref = doc(db, "schools", schoolId, path, item.docKey);
        await setDoc(ref, item.payload, { merge: true });
      } catch (e) {
        remaining.push(item);
      }
    }

    localStorage.setItem(OFFLINE_QUEUE_KEY, JSON.stringify(remaining));
  } catch (e) {}
}

// ── Sync State Management ──
export interface SyncStatus {
  state: 'synced' | 'syncing' | 'offline' | 'error';
  errorMessage?: string | null;
  lastSync?: string | null;
}

let currentSyncState: SyncStatus = { state: 'synced', errorMessage: null, lastSync: null };
const syncListeners: Array<(st: SyncStatus) => void> = [];

export function setSyncState(st: Partial<SyncStatus>) {
  currentSyncState = { ...currentSyncState, ...st };
  syncListeners.forEach(fn => fn(currentSyncState));
}

export function subscribeSyncState(fn: (st: SyncStatus) => void): () => void {
  syncListeners.push(fn);
  fn(currentSyncState);
  return () => {
    const idx = syncListeners.indexOf(fn);
    if (idx >= 0) syncListeners.splice(idx, 1);
  };
}
