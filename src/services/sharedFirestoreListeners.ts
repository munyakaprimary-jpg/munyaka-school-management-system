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
 * The single-document hub (`subscribeSharedDoc`) now delegates to the
 * module-level singleton guard (`singletonListener.ts`), which
 * enforces at most ONE underlying listener per path per tab with
 * guaranteed cleanup — the only sanctioned continuous listener.
 *
 * API compatibility: exported function signatures are unchanged, so
 * page code needs no modifications.
 */

import { db } from '@/config/firebase';
import { collection, doc, query, orderBy } from 'firebase/firestore';
import type { DocumentReference } from 'firebase/firestore';
import { pullCollection, pullDocument, canPull, isQuotaError } from '@/services/centralizedPull';
import { subscribeSingletonDoc } from '@/services/singletonListener';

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

async function pullExamTypes(): Promise<void> {
  if (examTypesPullInFlight) return;
  if (!canPull()) {
    // Cooldown active — replay cached snapshot if available.
    if (examTypesLastSnapshot) {
      for (const sub of Array.from(examTypesSubscribers)) {
        try { sub.onUpdate(examTypesLastSnapshot); } catch { /* ignore */ }
      }
    }
    return;
  }
  examTypesPullInFlight = true;
  try {
    const docs = await pullCollection('exam_types');
    if (!docs) return;
    const types: SharedExamTypeDoc[] = docs.map((d) => {
      const data = d.data;
      const title = data.title || data.name || data.code || d.id;
      return {
        ...data,
        id: d.id,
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
      try { sub.onUpdate(types); } catch { /* ignore */ }
    }
  } catch (err: any) {
    if (!isQuotaError(err)) {
      for (const sub of Array.from(examTypesSubscribers)) {
        try { sub.onError?.(err); } catch { /* ignore */ }
      }
    }
  } finally {
    examTypesPullInFlight = false;
  }
}

/**
 * Subscribe to exam types via the centralized pull (5-minute cooldown).
 * The callback fires immediately with the last snapshot when cached,
 * otherwise triggers a governed pull. Returns an unsubscribe function.
 */
export function subscribeSharedExamTypes(
  onUpdate: (types: SharedExamTypeDoc[]) => void,
  onError?: (err: any) => void,
): () => void {
  const subscriber: ExamTypesSubscriber = { onUpdate, onError };
  examTypesSubscribers.add(subscriber);
  if (examTypesLastSnapshot) {
    try { onUpdate(examTypesLastSnapshot); } catch { /* ignore */ }
  } else {
    void pullExamTypes();
  }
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

// ─── single-document hub (singleton-guarded) ────────────────────────────────
//
// Delegates to the module-level singleton guard (`singletonListener.ts`):
// at most ONE underlying `onSnapshot` listener per document path per tab,
// reference-counted with guaranteed `unsubscribe()` cleanup. This is the
// ONLY sanctioned continuous listener after the read-budget migration.

/**
 * Subscribe to a single Firestore document through the singleton guard.
 * `onUpdate` receives the document data (or `null` when the document
 * does not exist) and fires immediately with the cached snapshot when
 * one is already available. Returns an unsubscribe function.
 */
export function subscribeSharedDoc(
  ref: DocumentReference,
  onUpdate: (data: Record<string, any> | null) => void,
  onError?: (err: any) => void,
): () => void {
  return subscribeSingletonDoc(ref, onUpdate, onError);
}

/** Convenience wrapper: subscribe to a document by its Firestore path. */
export function subscribeSharedDocByPath(
  path: string,
  onUpdate: (data: Record<string, any> | null) => void,
  onError?: (err: any) => void,
): () => void {
  return subscribeSharedDoc(doc(db, path), onUpdate, onError);
}
