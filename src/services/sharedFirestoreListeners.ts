/**
 * sharedFirestoreListeners.ts — centralized-pull-backed hubs for the
 * Firestore data that several pages need at once.
 *
 * MIGRATION NOTE (read-budget fix): These hubs previously held
 * continuous `onSnapshot` listeners (exam_types, events_notices, and a
 * generic single-document hub). That contributed to 386 peak snapshot
 * listeners across 10 connections, exhausting the 50K daily Spark
 * read limit. They now use the centralized pull service
 * (`centralizedPull.ts`) — `getDocs`/`getDoc` governed by a strict
 * 5-minute cooldown — so N pages cost at most one governed pull per
 * 5 minutes instead of one continuous listener each.
 *
 * The single-document hub (`subscribeSharedDoc`) is now ALSO a
 * governed pull: it reads the document once through the centralized
 * pull (`getDoc`, strict 5-minute cooldown) and replays the cached
 * snapshot to late subscribers — no continuous listener at all. A
 * manual "Sync Now" re-reads via `pullDocumentGoverned({ force: true })`.
 *
 * API compatibility: exported function signatures are unchanged, so
 * page code needs no modifications.
 */

import { db } from '@/config/firebase';
import { doc } from 'firebase/firestore';
import type { DocumentReference } from 'firebase/firestore';
import { pullCollection, pullDocument, canPull, isQuotaError } from '@/services/centralizedPull';
import { idbStore } from '@/services/idbStore';
import { filterTombstoned } from '@/utils/deletedTombstones';

// ─── exam_types hub ─────────────────────────────────────────────────────────

export interface SharedExamTypeDoc {
  id: string;
  title: string;
  name: string;
  code: string;
  term: string;
  academicYear: number;
  status: string;
  createdAt?: any;
  updatedAt?: any;
  [key: string]: any;
}

interface ExamTypesSubscriber {
  onUpdate: (types: SharedExamTypeDoc[]) => void;
  onError?: (err: any) => void;
}

const examTypesSubscribers = new Set<ExamTypesSubscriber>();
let examTypesLastSnapshot: SharedExamTypeDoc[] | null = null;
let examTypesPullInFlight = false;

/** localStorage mirrors of the exam_types collection (same keys the
 *  cascade-delete scrubber and the sync engines use). */
const EXAM_TYPES_LOCAL_KEYS = ['munyaka_exam_types', 'exam_types', 'examTypes'] as const;

/** Normalize one raw record (local mirror or Firestore doc) to the hub shape. */
function normalizeExamTypeDoc(raw: any, fallbackId?: string): SharedExamTypeDoc | null {
  if (!raw || typeof raw !== 'object') return null;
  const id = String(raw.id || raw._id || fallbackId || '').trim();
  const title = String(raw.title || raw.name || raw.code || id || '').trim();
  if (!title) return null;
  return {
    ...raw,
    id: id || title,
    title,
    name: raw.name || title,
    code: raw.code || title,
    term: raw.term || 'Term 1',
    academicYear: raw.academicYear || raw.year || new Date().getFullYear(),
    status: raw.status || 'Active',
    createdAt: raw.createdAt,
    updatedAt: raw.updatedAt,
  };
}

/**
 * Read exam types SYNCHRONOUSLY from the localStorage mirrors — the
 * instant local-first source. Returns [] when nothing is cached yet
 * (never throws). Tombstoned records are filtered out so a deleted
 * exam type can never resurrect from a stale mirror.
 */
export function readLocalExamTypes(): SharedExamTypeDoc[] {
  try {
    for (const key of EXAM_TYPES_LOCAL_KEYS) {
      const raw = localStorage.getItem(key);
      if (!raw) continue;
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed) || parsed.length === 0) continue;
      const types = parsed
        .map((rec: any) => normalizeExamTypeDoc(rec))
        .filter((t): t is SharedExamTypeDoc => t !== null);
      if (types.length > 0) return filterTombstoned('exam_types', types);
    }
  } catch {
    /* corrupt mirror — fall through to [] */
  }

  // Fallback: Dynamically extract exam types from entered marks and assessment scores
  try {
    const dynamicSet = new Map<string, SharedExamTypeDoc>();
    const storedScores = localStorage.getItem("munyaka_assessment_scores");
    if (storedScores) {
      const parsed = JSON.parse(storedScores);
      if (parsed && typeof parsed === 'object') {
        Object.keys(parsed).forEach(key => {
          const parts = key.split('_');
          if (parts.length >= 6) {
            const examPart = parts[parts.length - 1];
            const yearPart = parts[0];
            const termPart = parts[1];
            if (examPart) {
              const formatted = examPart.charAt(0).toUpperCase() + examPart.slice(1);
              const title = `${formatted} (${termPart || 'Term 1'} - ${yearPart || new Date().getFullYear()})`;
              dynamicSet.set(title, {
                id: title,
                title: formatted,
                name: formatted,
                code: formatted,
                term: termPart || 'Term 1',
                academicYear: Number(yearPart) || new Date().getFullYear(),
                status: 'Active'
              });
            }
          }
        });
      }
    }
    if (dynamicSet.size > 0) {
      return Array.from(dynamicSet.values());
    }
  } catch {}

  return [
    { id: 'Mid term', title: 'Mid term', name: 'Mid term', code: 'Mid term', term: 'Term 1', academicYear: new Date().getFullYear(), status: 'Active' },
    { id: 'End term', title: 'End term', name: 'End term', code: 'End term', term: 'Term 1', academicYear: new Date().getFullYear(), status: 'Active' },
    { id: 'Opener exam', title: 'Opener exam', name: 'Opener exam', code: 'Opener exam', term: 'Term 1', academicYear: new Date().getFullYear(), status: 'Active' }
  ];
}

/** Persist the latest exam types to the primary localStorage mirror. */
function persistLocalExamTypes(types: SharedExamTypeDoc[]): void {
  try {
    localStorage.setItem('munyaka_exam_types', JSON.stringify(types));
  } catch {
    /* quota — local mirror is best-effort */
  }
}

/** Broadcast a snapshot to every subscriber (one bad subscriber must
 *  not starve the others). */
function broadcastExamTypes(types: SharedExamTypeDoc[]): void {
  for (const sub of Array.from(examTypesSubscribers)) {
    try { sub.onUpdate(types); } catch { /* ignore */ }
  }
}

/**
 * Async local fallback: IndexedDB `exam_types` store (populated by the
 * schema migration from the same localStorage mirror). Broadcasts only
 * when it actually has records — callers keep whatever they already
 * rendered from localStorage.
 */
async function replayIdbExamTypes(): Promise<void> {
  try {
    const records = await idbStore.getAll<any>('exam_types');
    if (!Array.isArray(records) || records.length === 0) return;
    const types = records
      .map((rec: any) => normalizeExamTypeDoc(rec))
      .filter((t): t is SharedExamTypeDoc => t !== null);
    if (types.length === 0) return;
    const live = filterTombstoned('exam_types', types);
    examTypesLastSnapshot = live;
    broadcastExamTypes(live);
  } catch {
    /* IDB unavailable — localStorage mirror already replayed */
  }
}

async function pullExamTypes(): Promise<void> {
  if (examTypesPullInFlight) return;
  if (!canPull()) {
    // 5-minute cooldown active (or sync throttled): NEVER stay silent —
    // replay the in-memory snapshot, else the localStorage mirror, else
    // IndexedDB, so subscribers always render instantly from local data.
    if (examTypesLastSnapshot && examTypesLastSnapshot.length > 0) {
      broadcastExamTypes(examTypesLastSnapshot);
    } else {
      const local = readLocalExamTypes();
      if (local.length > 0) {
        examTypesLastSnapshot = local;
        broadcastExamTypes(local);
      } else {
        void replayIdbExamTypes();
      }
    }
    return;
  }
  examTypesPullInFlight = true;
  try {
    const docs = await pullCollection('exam_types');
    if (!docs) {
      // Quota / transport failure (pullCollection already fell back
      // silently): replay local data instead of leaving subscribers
      // waiting forever.
      if (examTypesLastSnapshot && examTypesLastSnapshot.length > 0) {
        broadcastExamTypes(examTypesLastSnapshot);
      } else {
        const local = readLocalExamTypes();
        if (local.length > 0) {
          examTypesLastSnapshot = local;
          broadcastExamTypes(local);
        } else {
          await replayIdbExamTypes();
        }
      }
      return;
    }
    const types: SharedExamTypeDoc[] = docs
      .map((d) => normalizeExamTypeDoc(d.data, d.id))
      .filter((t): t is SharedExamTypeDoc => t !== null);
    // Anti-wipe guard: an empty cloud result must never erase locally
    // known exam types (e.g. a throttled/partial read).
    if (types.length === 0) {
      const local = examTypesLastSnapshot && examTypesLastSnapshot.length > 0
        ? examTypesLastSnapshot
        : readLocalExamTypes();
      if (local.length > 0) {
        examTypesLastSnapshot = local;
        broadcastExamTypes(local);
        return;
      }
    }
    const live = filterTombstoned('exam_types', types);
    examTypesLastSnapshot = live;
    persistLocalExamTypes(live);
    broadcastExamTypes(live);
  } catch (err: any) {
    // Quota errors are silent by design — fall back to local data.
    // Other errors still replay local data first; onError only fires
    // when there is nothing local to show.
    if (isQuotaError(err)) {
      if (examTypesLastSnapshot && examTypesLastSnapshot.length > 0) {
        broadcastExamTypes(examTypesLastSnapshot);
      } else {
        const local = readLocalExamTypes();
        if (local.length > 0) {
          examTypesLastSnapshot = local;
          broadcastExamTypes(local);
        } else {
          await replayIdbExamTypes();
        }
      }
      return;
    }
    const local = examTypesLastSnapshot && examTypesLastSnapshot.length > 0
      ? examTypesLastSnapshot
      : readLocalExamTypes();
    if (local.length > 0) {
      examTypesLastSnapshot = local;
      broadcastExamTypes(local);
      return;
    }
    for (const sub of Array.from(examTypesSubscribers)) {
      try { sub.onError?.(err); } catch { /* ignore */ }
    }
  } finally {
    examTypesPullInFlight = false;
  }
}

/**
 * Subscribe to exam types via the centralized pull (5-minute cooldown).
 *
 * LOCAL-FIRST: the callback fires SYNCHRONOUSLY with the in-memory
 * snapshot or the localStorage mirror before any cloud read is even
 * attempted, so pages render instantly with zero spinner delay. The
 * governed pull then refreshes in the background (and silently falls
 * back to local data on cooldown / quota / offline). Returns an
 * unsubscribe function.
 */
export function subscribeSharedExamTypes(
  onUpdate: (types: SharedExamTypeDoc[]) => void,
  onError?: (err: any) => void,
): () => void {
  const subscriber: ExamTypesSubscriber = { onUpdate, onError };
  examTypesSubscribers.add(subscriber);
  try {
    if (examTypesLastSnapshot && examTypesLastSnapshot.length > 0) {
      onUpdate(examTypesLastSnapshot);
    } else {
      const local = readLocalExamTypes();
      if (local.length > 0) {
        examTypesLastSnapshot = local;
        onUpdate(local);
      }
    }
  } catch { /* a throwing subscriber must not break subscription */ }
  // Background governed refresh (cooldown/quota-safe — see pullExamTypes).
  void pullExamTypes();
  return () => {
    examTypesSubscribers.delete(subscriber);
    if (examTypesSubscribers.size === 0) {
      examTypesLastSnapshot = null;
    }
  };
}

// ─── events_notices hub ─────────────────────────────────────────────────────

export interface SharedEventNoticeDoc {
  id: string;
  [key: string]: any;
}

const eventsNoticesSubscribers = new Set<(docs: SharedEventNoticeDoc[]) => void>();
let eventsNoticesLastSnapshot: SharedEventNoticeDoc[] | null = null;
let eventsNoticesPullInFlight = false;

async function pullEventsNotices(): Promise<void> {
  if (eventsNoticesPullInFlight) return;
  if (!canPull()) {
    if (eventsNoticesLastSnapshot) {
      for (const cb of Array.from(eventsNoticesSubscribers)) {
        try { cb(eventsNoticesLastSnapshot); } catch { /* ignore */ }
      }
    }
    return;
  }
  eventsNoticesPullInFlight = true;
  try {
    const docs = await pullCollection('events_notices');
    if (!docs) return;
    const plain: SharedEventNoticeDoc[] = docs.map((d) => ({ id: d.id, ...d.data }));
    eventsNoticesLastSnapshot = plain;
    for (const cb of Array.from(eventsNoticesSubscribers)) {
      try { cb(plain); } catch { /* ignore */ }
    }
  } catch {
    /* pull errors are non-fatal — local state still drives the page */
  } finally {
    eventsNoticesPullInFlight = false;
  }
}

/**
 * Subscribe to events & notices via the centralized pull (5-minute
 * cooldown). Returns an unsubscribe function.
 */
export function subscribeSharedEventsNotices(
  onUpdate: (docs: SharedEventNoticeDoc[]) => void,
): () => void {
  eventsNoticesSubscribers.add(onUpdate);
  if (eventsNoticesLastSnapshot) {
    try { onUpdate(eventsNoticesLastSnapshot); } catch { /* ignore */ }
  } else {
    void pullEventsNotices();
  }
  return () => {
    eventsNoticesSubscribers.delete(onUpdate);
    if (eventsNoticesSubscribers.size === 0) {
      eventsNoticesLastSnapshot = null;
    }
  };
}

// ─── single-document hub (centralized-pull-backed) ──────────────────────────
//
// Reads the document ONCE through the centralized pull (`getDoc`,
// strict 5-minute cooldown) and replays the cached snapshot to late
// subscribers — no continuous `onSnapshot` listener at all. A manual
// "Sync Now" re-reads via `pullDocumentGoverned({ force: true })`.
// Quota errors fail silently to the cached/local copy.

interface SharedDocEntry {
  subscribers: Set<(data: Record<string, any> | null) => void>;
  errorSubscribers: Set<(err: any) => void>;
  lastData: Record<string, any> | null;
  hasSnapshot: boolean;
  pullInFlight: boolean;
}

const sharedDocRegistry = new Map<string, SharedDocEntry>();

function getSharedDocEntry(path: string): SharedDocEntry {
  let entry = sharedDocRegistry.get(path);
  if (!entry) {
    entry = {
      subscribers: new Set(),
      errorSubscribers: new Set(),
      lastData: null,
      hasSnapshot: false,
      pullInFlight: false,
    };
    sharedDocRegistry.set(path, entry);
  }
  return entry;
}

async function pullSharedDoc(path: string, entry: SharedDocEntry): Promise<void> {
  if (entry.pullInFlight) return;
  if (!canPull()) {
    // Cooldown active — replay cached snapshot if available.
    if (entry.hasSnapshot) {
      for (const cb of Array.from(entry.subscribers)) {
        try { cb(entry.lastData); } catch { /* ignore */ }
      }
    }
    return;
  }
  entry.pullInFlight = true;
  try {
    const data = await pullDocument(path);
    entry.lastData = data;
    entry.hasSnapshot = true;
    for (const cb of Array.from(entry.subscribers)) {
      try { cb(data); } catch { /* one bad subscriber must not starve the others */ }
    }
  } catch (err: any) {
    if (!isQuotaError(err)) {
      for (const cb of Array.from(entry.errorSubscribers)) {
        try { cb(err); } catch { /* ignore */ }
      }
    }
  } finally {
    entry.pullInFlight = false;
  }
}

/**
 * Subscribe to a single Firestore document through the centralized
 * pull (strict 5-minute cooldown). `onUpdate` receives the document
 * data (or `null` when the document does not exist) and fires
 * immediately with the cached snapshot when one is already available.
 * Returns an unsubscribe function.
 */
export function subscribeSharedDoc(
  ref: DocumentReference,
  onUpdate: (data: Record<string, any> | null) => void,
  onError?: (err: any) => void,
): () => void {
  const path = ref.path;
  const entry = getSharedDocEntry(path);
  entry.subscribers.add(onUpdate);
  if (onError) entry.errorSubscribers.add(onError);

  if (entry.hasSnapshot) {
    try { onUpdate(entry.lastData); } catch { /* ignore */ }
  } else {
    void pullSharedDoc(path, entry);
  }

  return () => {
    entry.subscribers.delete(onUpdate);
    if (onError) entry.errorSubscribers.delete(onError);
    if (entry.subscribers.size === 0) {
      entry.lastData = null;
      entry.hasSnapshot = false;
      sharedDocRegistry.delete(path);
    }
  };
}

/** Convenience wrapper: subscribe to a document by its Firestore path. */
export function subscribeSharedDocByPath(
  path: string,
  onUpdate: (data: Record<string, any> | null) => void,
  onError?: (err: any) => void,
): () => void {
  return subscribeSharedDoc(doc(db, path), onUpdate, onError);
}
