/**
 * sharedFirestoreListeners.ts — single-flight hubs for the Firestore
 * listeners that several pages need at once.
 *
 * Why this exists (read budget): Firestore bills one read per document
 * per listener delivery. Five pages each attaching their own
 * `onSnapshot` to `exam_types` (Assessments, ExamTypes, ReportCards,
 * ResultAnalysis, ResultsAnalysis) meant every exam-type change was
 * delivered — and billed — five times, and every mount re-read the
 * whole collection. The universal sync engine already mirrors
 * `exam_types` into localStorage (`munyaka_exam_types`); these hubs
 * keep ONE underlying listener per collection and fan its snapshots
 * out to every subscriber, so N pages cost exactly one listener.
 *
 * The hubs are reference-counted: the underlying `onSnapshot` attaches
 * on the first subscriber and detaches when the last one leaves.
 * Callbacks receive the same plain shapes the pages already consume,
 * so page code only swaps its direct `onSnapshot` for a hub subscribe.
 */

import { db } from '@/config/firebase';
import { collection, doc, onSnapshot, query, orderBy } from 'firebase/firestore';
import type { DocumentReference } from 'firebase/firestore';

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
let examTypesUnsubscribe: (() => void) | null = null;
let examTypesLastSnapshot: SharedExamTypeDoc[] | null = null;

function attachExamTypesListener(): void {
  if (examTypesUnsubscribe) return;
  try {
    const q = query(collection(db, 'exam_types'), orderBy('createdAt', 'desc'));
    examTypesUnsubscribe = onSnapshot(
      q,
      (snapshot) => {
        const types: SharedExamTypeDoc[] = snapshot.docs.map((docSnap) => {
          const data = docSnap.data() as Record<string, any>;
          const title = data.title || data.name || data.code || docSnap.id;
          return {
            ...data,
            id: docSnap.id,
            title,
            name: data.name || title,
            code: data.code || title,
            term: data.term || 'Term 1',
            academicYear: data.academicYear || data.year || new Date().getFullYear(),
            status: data.status || 'Active',
            createdAt: data.createdAt,
            updatedAt: data.updatedAt,
          };
        });
        examTypesLastSnapshot = types;
        for (const sub of Array.from(examTypesSubscribers)) {
          try {
            sub.onUpdate(types);
          } catch {
            /* one bad subscriber must not starve the others */
          }
        }
      },
      (err) => {
        for (const sub of Array.from(examTypesSubscribers)) {
          try {
            sub.onError?.(err);
          } catch {
            /* ignore */
          }
        }
      },
    );
  } catch {
    examTypesUnsubscribe = null;
  }
}

/**
 * Subscribe to the shared `exam_types` listener. The callback fires
 * immediately with the last snapshot when one is already cached.
 * Returns an unsubscribe function; the underlying listener detaches
 * when the last subscriber leaves.
 */
export function subscribeSharedExamTypes(
  onUpdate: (types: SharedExamTypeDoc[]) => void,
  onError?: (err: any) => void,
): () => void {
  const subscriber: ExamTypesSubscriber = { onUpdate, onError };
  examTypesSubscribers.add(subscriber);
  attachExamTypesListener();
  if (examTypesLastSnapshot) {
    try {
      onUpdate(examTypesLastSnapshot);
    } catch {
      /* ignore */
    }
  }
  return () => {
    examTypesSubscribers.delete(subscriber);
    if (examTypesSubscribers.size === 0 && examTypesUnsubscribe) {
      try {
        examTypesUnsubscribe();
      } catch {
        /* ignore */
      }
      examTypesUnsubscribe = null;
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
let eventsNoticesUnsubscribe: (() => void) | null = null;
let eventsNoticesLastSnapshot: SharedEventNoticeDoc[] | null = null;

function attachEventsNoticesListener(): void {
  if (eventsNoticesUnsubscribe) return;
  try {
    const q = query(collection(db, 'events_notices'));
    eventsNoticesUnsubscribe = onSnapshot(
      q,
      (snapshot) => {
        const docs: SharedEventNoticeDoc[] = snapshot.docs.map((docSnap) => ({
          id: docSnap.id,
          ...(docSnap.data() as Record<string, any>),
        }));
        eventsNoticesLastSnapshot = docs;
        for (const cb of Array.from(eventsNoticesSubscribers)) {
          try {
            cb(docs);
          } catch {
            /* one bad subscriber must not starve the others */
          }
        }
      },
      () => {
        /* listener errors are non-fatal — local state still drives the page */
      },
    );
  } catch {
    eventsNoticesUnsubscribe = null;
  }
}

/**
 * Subscribe to the shared `events_notices` listener (one underlying
 * listener for every mounted subscriber). Returns an unsubscribe
 * function; the listener detaches when the last subscriber leaves.
 */
export function subscribeSharedEventsNotices(
  onUpdate: (docs: SharedEventNoticeDoc[]) => void,
): () => void {
  eventsNoticesSubscribers.add(onUpdate);
  attachEventsNoticesListener();
  if (eventsNoticesLastSnapshot) {
    try {
      onUpdate(eventsNoticesLastSnapshot);
    } catch {
      /* ignore */
    }
  }
  return () => {
    eventsNoticesSubscribers.delete(onUpdate);
    if (eventsNoticesSubscribers.size === 0 && eventsNoticesUnsubscribe) {
      try {
        eventsNoticesUnsubscribe();
      } catch {
        /* ignore */
      }
      eventsNoticesUnsubscribe = null;
      eventsNoticesLastSnapshot = null;
    }
  };
}

// ─── single-document hub ──────────────────────────────────────────────────────
//
// Generic reference-counted hub for one-document `onSnapshot` listeners
// (active license, app access locks, public branding/quote docs). Each
// distinct document path gets exactly ONE underlying listener no matter
// how many components subscribe; snapshots are fanned out to every
// subscriber and the last snapshot per path is replayed to late
// subscribers so a freshly mounted page renders instantly without a
// fresh server read. The listener detaches when the last subscriber
// for a path leaves.

interface DocHubEntry {
  unsubscribe: (() => void) | null;
  subscribers: Set<(data: Record<string, any> | null) => void>;
  errorSubscribers: Set<(err: any) => void>;
  lastData: Record<string, any> | null;
  hasSnapshot: boolean;
}

const docHub = new Map<string, DocHubEntry>();

function getDocHubEntry(path: string): DocHubEntry {
  let entry = docHub.get(path);
  if (!entry) {
    entry = {
      unsubscribe: null,
      subscribers: new Set(),
      errorSubscribers: new Set(),
      lastData: null,
      hasSnapshot: false,
    };
    docHub.set(path, entry);
  }
  return entry;
}

/**
 * Subscribe to a single Firestore document through the shared hub.
 * `onUpdate` receives the document data (or `null` when the document
 * does not exist) and fires immediately with the cached snapshot when
 * one is already available for this path. Returns an unsubscribe
 * function; the underlying listener detaches when the last subscriber
 * for the path leaves.
 */
export function subscribeSharedDoc(
  ref: DocumentReference,
  onUpdate: (data: Record<string, any> | null) => void,
  onError?: (err: any) => void,
): () => void {
  const path = ref.path;
  const entry = getDocHubEntry(path);
  entry.subscribers.add(onUpdate);
  if (onError) entry.errorSubscribers.add(onError);

  if (!entry.unsubscribe) {
    try {
      entry.unsubscribe = onSnapshot(
        ref,
        (snap) => {
          const data = snap.exists() ? (snap.data() as Record<string, any>) : null;
          entry.lastData = data;
          entry.hasSnapshot = true;
          for (const cb of Array.from(entry.subscribers)) {
            try {
              cb(data);
            } catch {
              /* one bad subscriber must not starve the others */
            }
          }
        },
        (err) => {
          for (const cb of Array.from(entry.errorSubscribers)) {
            try {
              cb(err);
            } catch {
              /* ignore */
            }
          }
        },
      );
    } catch {
      entry.unsubscribe = null;
    }
  }

  if (entry.hasSnapshot) {
    try {
      onUpdate(entry.lastData);
    } catch {
      /* ignore */
    }
  }

  return () => {
    entry.subscribers.delete(onUpdate);
    if (onError) entry.errorSubscribers.delete(onError);
    if (entry.subscribers.size === 0 && entry.unsubscribe) {
      try {
        entry.unsubscribe();
      } catch {
        /* ignore */
      }
      entry.unsubscribe = null;
      entry.lastData = null;
      entry.hasSnapshot = false;
      docHub.delete(path);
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
