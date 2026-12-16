/**
 * cascadeDelete.ts — Unified cascading delete + tombstone binding.
 *
 * `deleteEntity(collection, rawId, options)` is the SINGLE delete path for
 * the whole app (Staff Directory, Learners, Exams/Marks, Fees,
 * Grades/Streams, Attendance, …). Every delete button should call it
 * (directly, or via the legacy purge services which now delegate here).
 *
 * What one call guarantees:
 *   1. The canonical id (`trim()` + consistent casing via `normalizeKey`)
 *      is recorded in the persisted tombstone registry
 *      (`deletedTombstones[collection][canonicalId] = deletedAtISO`, see
 *      `@/utils/deletedTombstones`) — together with EVERY alias identifier
 *      the record carries — so the record can never be resurrected by an
 *      incoming Firestore snapshot or a local re-hydration merge.
 *   2. The record is scrubbed from every localStorage mirror of its
 *      collection (and from backup snapshots), and dependent records are
 *      cascade-scrubbed:
 *        • Staff  → staff_attendance / check-in lists, master registers,
 *                   class-teacher allocations on streams, auth user maps.
 *        • Learner → roll_call registers, marks maps, fee ledgers,
 *                   report cards, grade/stream learner counts.
 *   3. A valid 4-segment Firestore deletion is queued
 *      (`schools/munyaka-primary-js/<collection>/<canonicalId>`) in the
 *      universal sync queue (offline-safe) and executed immediately when
 *      online; `lastSyncedHashes` entries for the key are cleaned up in
 *      BOTH hash stores (universal + incremental) and the record is
 *      marked dirty so manual module syncs converge too.
 *   4. Queued sync mutations that would re-create the record are dropped
 *      from every outbox, and the IndexedDB mirror is cleaned.
 *   5. Reactive events fire (`munyaka:tombstones-updated`,
 *      `munyaka:data-changed`, collection-specific events) so every open
 *      or navigated screen updates instantly — no manual reload.
 *
 * All existing safeguards are preserved: this module only ADDS tombstone
 * filtering on top of the anti-wipe guards, the single-flight sync mutex,
 * the remote-echo hash guard, even-segment path validation and the
 * `firestoreSanitize` pipeline (queued deletes carry no payload).
 *
 * Dependency note: this module deliberately does NOT import
 * `persistentStore` or `universalFirestoreSync` (both sit below/above it
 * in the import graph); it writes the same persisted queue/hash keys
 * those engines own, exactly like `staffPurgeService` already did.
 */

import { useEffect, useMemo, useState } from 'react';
import { db } from '@/config/firebase';
import { doc, deleteDoc } from 'firebase/firestore';
import { getActiveSchoolId } from '@/services/granularFirestoreSync';
import { idbStore } from '@/services/idbStore';
import { forgetSyncedHash, markDirty } from '@/services/incrementalSyncEngine';
import { normalizeKey } from '@/utils/caseNormalize';
import {
  canonicalIdOf,
  addTombstones,
  collectRecordIdentifiers,
  tombstonedIdsFor,
  isRecordTombstoned,
  filterTombstoned,
  readLegacyDeletedLearnerIds,
  LEGACY_DELETED_LEARNER_IDS_KEY,
  LIBRARY_TOMBSTONE_COLLECTIONS,
} from '@/utils/deletedTombstones';
import {
  STAFF_STORAGE_KEYS,
  addStaffTombstone,
  collectStaffIdentifiers,
  isCurrentSessionStaff,
} from '@/utils/staffTombstones';
import { getCanonicalStaffId } from '@/utils/staffCanonicalUtils';
import { PENDING_SYNC_KEY } from '@/utils/storage';

// ─── Collection configuration ───────────────────────────────────────────────

/** localStorage array keys that mirror each Firestore collection. */
const COLLECTION_LOCAL_KEYS: Record<string, string[]> = {
  learners: [
    'munyaka_learners_directory', 'munyaka_learners', 'munyaka_learners_v2',
    'school_learners_data', 'munyaka_students', 'munyaka_app_learners_v1',
    'munyaka_master_learner_list', 'cached_learners', 'munyaka_learners_db',
    'munyaka_master_learners',
  ],
  staff: STAFF_STORAGE_KEYS.filter((k) => k !== 'munyaka_users'),
  users: ['munyaka_user_accounts'],
  marks: [
    'munyaka_marks_records', 'munyaka_assessment_scores',
    'marked_student_submissions', 'assessment_submissions',
    'student_submissions', 'munyaka_completed_assessments',
  ],
  report_cards: ['munyaka_report_cards', 'report_cards', 'term_reports', 'student_reports', 'reportCards'],
  exam_types: ['munyaka_exam_types', 'exam_types', 'examTypes'],
  exam_creator_records: ['all_set_exams', 'assessments', 'question_bank', 'munyaka_exams', 'exams'],
  attendance_records: [
    'munyaka_attendance_records', 'munyaka_attendance', 'attendance_records',
    'student_attendance', 'attendance', 'daily_roll_call', 'school_attendance_logs',
  ],
  fees: [
    'munyaka_fees_records', 'munyaka_transactions', 'munyaka_fee_payments_db',
    'munyaka_payments', 'munyaka_fee_transactions', 'fee_records', 'payments',
    'munyaka_fees', 'munyaka_student_fees', 'munyaka_payment_records',
  ],
  fee_structures: ['munyaka_fee_structures', 'fee_structures'],
  grades: ['munyaka_grades', 'grades'],
  streams: ['configured_streams'],
  learning_areas: [
    'munyaka_flat_learning_areas_v2', 'munyaka_learning_areas',
    'learning_areas', 'cbc_learning_areas', 'munyaka_cbc_learning_area_clusters',
  ],
  library_records: [
    'munyaka_library_inventory', 'munyaka_library_books',
    'munyaka_library_circulation', 'munyaka_library_loans',
    'school_library_inventory_v1', 'school_library_logs_v1',
    'textbook_inventory', 'library_inventory', 'library_books',
  ],
  ict_lab_records: [
    'munyaka_ict_assets', 'munyaka_ict_logs', 'munyaka_ict_lab',
    'ict_hardware_inventory', 'munyaka_lab_accessories', 'ict_accessories',
    'munyaka_ict_maintenance', 'ict_maintenance_logs',
  ],
  science_lab: ['munyaka_science_lab_inventory', 'munyaka_science_lab'],
  store_records: [
    'munyaka_store', 'store_inventory', 'munyaka_stationery', 'stationery',
    'munyaka_consumables', 'consumables', 'munyaka_equipment', 'equipment',
    'munyaka_inventory', 'munyaka_asset_logs', 'munyaka_store_items',
  ],
  learner_promotions: ['munyaka_promotions', 'promotion_history', 'promotion_logs', 'learner_promotions'],
  transferred_learners: ['munyaka_transferred_archive', 'munyaka_transferred_learners'],
  communications: ['munyaka_communications', 'communications', 'announcements', 'broadcasts'],
  events_notices: ['munyaka_events_v2', 'munyaka_events', 'munyaka_notices', 'munyaka_notices_v2', 'munyaka_notices_board'],
  posters: ['munyaka_posters'],
  games_hub: ['munyaka_games_v1', 'munyaka:games:meta'],
  canteen_records: ['munyaka_canteen', 'canteen_records', 'munyaka_cafeteria', 'cafeteria_records'],
  visitors: ['munyaka_visitors', 'visitor_logs', 'security_visitor_logs'],
  discipline_records: ['munyaka_discipline', 'discipline_records', 'munyaka_behavior_records', 'behavior_records'],
  subscriptions: ['munyaka_subscriptions', 'munyaka_billing_settings'],
  digital_hub_media: ['munyaka_digital_hub_media'],
};

/** Firestore collection → IndexedDB store name (best-effort mirror cleanup). */
const COLLECTION_IDB_STORE: Record<string, string> = {
  learners: 'learners',
  staff: 'staff',
  users: 'staff',
  grades: 'grades',
  streams: 'streams',
  exam_types: 'exam_types',
  learning_areas: 'learning_areas',
  marks: 'assessment_scores',
  exam_creator_records: 'exams',
  fees: 'fee_ledgers',
  fee_structures: 'fee_structures',
  attendance_records: 'attendance_v2',
  library_records: 'library_books',
  ict_lab_records: 'ict_assets',
  events_notices: 'notices',
  posters: 'notices',
  communications: 'messages',
  games_hub: 'portfolio_artifacts',
  learner_promotions: 'promotions',
  transferred_learners: 'transfers',
  subscriptions: 'subscriptions',
  digital_hub_media: 'digital_hub_media',
};

/** Firestore collection → universal-sync module key (queue labelling). */
const COLLECTION_MODULE_KEY: Record<string, string> = {
  exam_types: 'examTypes',
  exam_creator_records: 'exams',
  attendance_records: 'attendance',
  fee_structures: 'feeStructures',
  report_cards: 'reportCards',
  library_records: 'library',
  ict_lab_records: 'ictLab',
  science_lab: 'scienceLab',
  store_records: 'store',
  learner_promotions: 'promote',
  transferred_learners: 'transferredArchive',
  learning_areas: 'learningAreas',
  events_notices: 'eventsNotices',
  games_hub: 'gamesHub',
  canteen_records: 'canteen',
  discipline_records: 'discipline',
  digital_hub_media: 'digitalHubMedia',
};

/** Collection-specific reactive events fired after a deletion. */
const COLLECTION_EVENTS: Record<string, string[]> = {
  learners: [
    'learners_updated', 'munyaka_learners_updated', 'learners_data_updated',
    'students-updated', 'learners-updated', 'munyaka:learners-updated',
  ],
  staff: ['munyaka_staff_updated', 'staff-changed', 'munyaka:staff-directory-changed'],
  users: ['munyaka_staff_updated', 'staff-changed'],
  grades: ['munyaka_grades_updated'],
  streams: ['munyaka_grades_updated'],
  exam_creator_records: ['assessments_updated'],
  marks: ['submissions_updated', 'assessments_updated'],
  transferred_learners: ['archive_updated'],
  posters: ['munyaka:posters-updated'],
  digital_hub_media: ['munyaka:digital-hub-media-updated'],
};

/** Sync outboxes that must never re-create a deleted record. */
const SYNC_QUEUE_KEYS = [
  PENDING_SYNC_KEY,
  'jamlyan_universal_sync_queue_v1',
  'munyaka_offline_pending_mutations',
  'munyaka_sync_queue',
  'jamlyan_firestore_sync_queue_v1',
  'jamlyan_granular_firestore_sync_queue_v3',
] as const;

const UNIVERSAL_QUEUE_KEY = 'jamlyan_universal_sync_queue_v1';
const UNIVERSAL_HASH_KEY = 'jamlyan_universal_sync_hashes_v1';

// ─── Public types ───────────────────────────────────────────────────────────

export interface DeleteEntityOptions {
  /** The full record being deleted — every alias identifier is collected. */
  record?: any;
  /** Extra identifiers (aliases gathered across stores) to tombstone. */
  identifiers?: readonly unknown[];
  /** Extra Firestore doc ids this record may exist under. */
  docIds?: readonly unknown[];
  /** Additional collections to queue/execute deletes for (e.g. 'users'). */
  mirrorCollections?: readonly string[];
  /** Also delete the legacy top-level `<collection>/<docId>` document. */
  includeTopLevel?: boolean;
  /** Queue the Firestore delete only — skip the immediate deleteDoc. */
  queueOnly?: boolean;
  /** Skip localStorage scrubbing (caller handles local state itself). */
  skipLocalPurge?: boolean;
  /** Extra localStorage array keys to scrub. */
  extraLocalKeys?: readonly string[];
  /** Extra event names to dispatch after the deletion. */
  events?: readonly string[];
}

export interface DeleteEntityResult {
  collection: string;
  /** Canonical (normalized) id that was tombstoned. */
  canonicalId: string;
  /** Every identifier tombstoned for this record. */
  identifiers: string[];
  /** Firestore doc ids deleted/queued in the primary collection. */
  docIds: string[];
  /** localStorage keys that had at least one record removed. */
  cleanedKeys: string[];
  /** True when a Firestore delete was queued in the universal queue. */
  queued: boolean;
}

// ─── Small helpers ──────────────────────────────────────────────────────────

function parseArray(raw: string | null): any[] | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function parseObject(raw: string | null): Record<string, any> | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function writeKey(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* quota — best effort */
  }
}

/** True when the record carries any of the given canonical identifiers. */
function recordMatchesIds(collection: string, record: any, ids: ReadonlySet<string>): boolean {
  if (!record || typeof record !== 'object') return false;
  if (collection === 'staff' || collection === 'users') {
    const found = collectStaffIdentifiers(record);
    if (found.ids.some((v) => ids.has(normalizeKey(v)))) return true;
    if (found.emails.some((v) => ids.has(normalizeKey(v)))) return true;
  }
  return collectRecordIdentifiers(collection, record).some((cid) => ids.has(cid));
}

/** Scrub matching records from one localStorage array key. Returns true on change. */
function scrubArrayKey(key: string, matchCollection: string, ids: ReadonlySet<string>): boolean {
  const list = parseArray(localStorage.getItem(key));
  if (!list) return false;
  const kept = list.filter((rec) => !recordMatchesIds(matchCollection, rec, ids));
  if (kept.length === list.length) return false;
  writeKey(key, kept);
  return true;
}

/** Scrub matching entries from one localStorage object-map key. */
function scrubObjectMapKey(key: string, matchCollection: string, ids: ReadonlySet<string>): boolean {
  const map = parseObject(localStorage.getItem(key));
  if (!map) return false;
  let changed = false;
  for (const [mapKey, rec] of Object.entries(map)) {
    if (ids.has(canonicalIdOf(mapKey)) || recordMatchesIds(matchCollection, rec, ids)) {
      delete map[mapKey];
      changed = true;
    }
  }
  if (changed) writeKey(key, map);
  return changed;
}

/** Remove the record from `munyaka_central_db.<field>` envelopes. */
function scrubCentralDb(field: string, matchCollection: string, ids: ReadonlySet<string>): boolean {
  try {
    const central = parseObject(localStorage.getItem('munyaka_central_db'));
    if (!central || !Array.isArray(central[field])) return false;
    const kept = central[field].filter((rec: any) => !recordMatchesIds(matchCollection, rec, ids));
    if (kept.length === central[field].length) return false;
    central[field] = kept;
    if (field === 'learners') central.students = kept;
    writeKey('munyaka_central_db', central);
    return true;
  } catch {
    return false;
  }
}

/** Scrub backup snapshots so a restore cannot resurrect the record. */
function scrubBackupSnapshots(matchCollection: string, ids: ReadonlySet<string>): void {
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
      if (list) {
        const kept = list.filter((rec) => !recordMatchesIds(matchCollection, rec, ids));
        if (kept.length !== list.length) writeKey(key, kept);
        continue;
      }
      scrubObjectMapKey(key, matchCollection, ids);
    }
  } catch {
    /* ignore */
  }
}

// ─── Cascade scrubbing (dependent modules) ──────────────────────────────────

/**
 * Staff cascade: attendance/check-in evidence, master registers, and
 * class-teacher allocations must lose the deleted person immediately.
 */
function scrubStaffDependents(ids: ReadonlySet<string>, record: any): string[] {
  const cleaned: string[] = [];
  const mark = (key: string, changed: boolean) => {
    if (changed) cleaned.push(key);
  };

  // Attendance / check-in arrays.
  for (const key of [
    'munyaka_staff_attendance',
    'munyaka_teacher_attendance',
    'munyaka_teacher_checkins',
    'munyaka_staff_checkins',
    'munyaka_checkins',
  ]) {
    mark(key, scrubArrayKey(key, 'staff', ids));
  }
  mark('munyaka_central_db', scrubCentralDb('attendance', 'staff', ids));
  mark('munyaka_central_db', scrubCentralDb('checkIns', 'staff', ids));

  // Per-person keys: munyaka_staff_attendance_<userId>, munyaka_checkin_<date>_<slug>.
  try {
    const keys: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k) keys.push(k);
    }
    for (const key of keys) {
      if (key.startsWith('munyaka_staff_attendance_')) {
        const owner = canonicalIdOf(key.slice('munyaka_staff_attendance_'.length));
        if (ids.has(owner)) {
          localStorage.removeItem(key);
          cleaned.push(key);
        }
      } else if (key.startsWith('munyaka_checkin_')) {
        const rec = parseObject(localStorage.getItem(key));
        if (rec && recordMatchesIds('staff', rec, ids)) {
          localStorage.removeItem(key);
          cleaned.push(key);
        }
      } else if (key.startsWith('munyaka_master_staff_register_')) {
        // Object map keyed by staff id → delete the person's entry.
        if (scrubObjectMapKey(key, 'staff', ids)) cleaned.push(key);
      }
    }
  } catch {
    /* ignore */
  }

  // Class-teacher allocations on grade/stream cards: a stream whose
  // teacher is the deleted person (matched by name or id) → Unassigned.
  const deletedNames = new Set<string>();
  for (const field of ['name', 'fullName', 'staffName', 'teacherName']) {
    const n = normalizeKey(record?.[field]);
    if (n) deletedNames.add(n);
  }
  if (deletedNames.size > 0) {
    for (const key of ['configured_streams', 'munyaka_grades']) {
      const list = parseArray(localStorage.getItem(key));
      if (!list) continue;
      let changed = false;
      const next = list.map((grade: any) => {
        if (!grade || !Array.isArray(grade.streams)) return grade;
        let gradeChanged = false;
        const streams = grade.streams.map((s: any) => {
          if (!s || typeof s !== 'object') return s;
          const teacherKey = normalizeKey(s.teacher || s.classTeacher || s.teacherName);
          const teacherIdKey = canonicalIdOf(s.teacherId || s.classTeacherId || s.staffId);
          if ((teacherKey && deletedNames.has(teacherKey)) || (teacherIdKey && ids.has(teacherIdKey))) {
            gradeChanged = true;
            return { ...s, teacher: 'Unassigned' };
          }
          return s;
        });
        if (!gradeChanged) return grade;
        changed = true;
        return { ...grade, streams };
      });
      if (changed) {
        writeKey(key, next);
        cleaned.push(key);
      }
    }
  }

  // Subject/class allocations inside remaining staff records.
  for (const key of STAFF_STORAGE_KEYS) {
    if (key === 'munyaka_users') continue;
    const list = parseArray(localStorage.getItem(key));
    if (!list) continue;
    let changed = false;
    const next = list.map((rec: any) => {
      if (!rec || typeof rec !== 'object') return rec;
      let nextRec = rec;
      if (Array.isArray(rec.allocations)) {
        const keptAlloc = rec.allocations.filter(
          (a: any) => !recordMatchesIds('staff', a, ids),
        );
        if (keptAlloc.length !== rec.allocations.length) {
          changed = true;
          nextRec = { ...nextRec, allocations: keptAlloc };
        }
      }
      // Independent allocation rules: drop rules (or subjects) referencing
      // deleted grades/streams/subjects so no dangling allocation survives.
      if (Array.isArray(rec.allocationRules) && rec.allocationRules.length > 0) {
        const keptRules = rec.allocationRules
          .filter((rule: any) => rule && typeof rule === 'object' && !recordMatchesIds('staff', rule, ids))
          .map((rule: any) => {
            if (!Array.isArray(rule.subjects)) return rule;
            const keptSubjects = rule.subjects.filter(
              (s: any) => !recordMatchesIds('staff', { subject: s, name: s }, ids),
            );
            return keptSubjects.length === rule.subjects.length ? rule : { ...rule, subjects: keptSubjects };
          });
        if (keptRules.length !== rec.allocationRules.length || keptRules.some((r: any, i: number) => r !== rec.allocationRules[i])) {
          changed = true;
          nextRec = { ...nextRec, allocationRules: keptRules };
        }
      }
      return nextRec;
    });
    if (changed) {
      writeKey(key, next);
      cleaned.push(key);
    }
  }

  return cleaned;
}

/**
 * Learner cascade: roll-call registers, marks, fee ledgers and report
 * cards lose the deleted learner; grade/stream learner counts decrement.
 */
function scrubLearnerDependents(ids: ReadonlySet<string>, record: any): string[] {
  const cleaned: string[] = [];
  const mark = (key: string, changed: boolean) => {
    if (changed && !cleaned.includes(key)) cleaned.push(key);
  };

  // Marks / submissions / report cards (array-shaped ledgers).
  for (const key of [
    'munyaka_marks_records', 'munyaka_assessment_scores',
    'marked_student_submissions', 'assessment_submissions',
    'student_submissions', 'munyaka_completed_assessments',
    'munyaka_report_cards', 'report_cards', 'term_reports', 'student_reports', 'reportCards',
  ]) {
    mark(key, scrubArrayKey(key, 'learners', ids));
  }

  // Fee ledgers / transactions.
  for (const key of [
    'munyaka_fees_records', 'munyaka_transactions', 'munyaka_fee_payments_db',
    'munyaka_payments', 'munyaka_fee_transactions', 'fee_records', 'payments',
    'munyaka_fees', 'munyaka_student_fees', 'munyaka_payment_records',
  ]) {
    mark(key, scrubArrayKey(key, 'learners', ids));
  }

  // Attendance arrays.
  for (const key of [
    'munyaka_attendance_records', 'munyaka_attendance', 'attendance_records',
    'student_attendance', 'attendance', 'daily_roll_call', 'school_attendance_logs',
  ]) {
    mark(key, scrubArrayKey(key, 'learners', ids));
  }

  // Object-map registers: roll_call maps + per-class marks/attendance keys.
  for (const key of ['roll_call_records', 'munyaka_roll_call', 'school_attendance_v1', 'roll_call']) {
    mark(key, scrubObjectMapKey(key, 'learners', ids));
  }
  try {
    const keys: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k) keys.push(k);
    }
    for (const key of keys) {
      if (
        key.startsWith('munyaka_marks_') ||
        key.startsWith('roll_call_') ||
        key.startsWith('munyaka_attendance_v2_') ||
        key.startsWith('munyaka_attendance_records_')
      ) {
        if (scrubObjectMapKey(key, 'learners', ids)) cleaned.push(key);
      }
    }
  } catch {
    /* ignore */
  }

  // Grade/stream learner counts: decrement the deleted learner's stream.
  const gradeName = normalizeKey(record?.grade || record?.gradeLevel);
  const streamName = normalizeKey(record?.stream || record?.classStream);
  if (gradeName || streamName) {
    for (const key of ['configured_streams', 'munyaka_grades']) {
      const list = parseArray(localStorage.getItem(key));
      if (!list) continue;
      let changed = false;
      const next = list.map((grade: any) => {
        if (!grade || typeof grade !== 'object') return grade;
        const gradeMatches = !gradeName || normalizeKey(grade.name) === gradeName;
        if (!gradeMatches) return grade;
        if (Array.isArray(grade.streams)) {
          let gradeChanged = false;
          const streams = grade.streams.map((s: any) => {
            if (!s || typeof s !== 'object') return s;
            if (streamName && normalizeKey(s.name) !== streamName) return s;
            const count = Number(s.studentsCount);
            if (!Number.isFinite(count) || count <= 0) return s;
            gradeChanged = true;
            return { ...s, studentsCount: count - 1 };
          });
          if (gradeChanged) {
            changed = true;
            const total = streams.reduce((acc: number, s: any) => {
              const n = Number(s?.studentsCount);
              return acc + (Number.isFinite(n) ? n : 0);
            }, 0);
            return { ...grade, streams, studentsCount: total };
          }
        }
        return grade;
      });
      if (changed) {
        writeKey(key, next);
        cleaned.push(key);
      }
    }
  }

  return cleaned;
}

// ─── Sync-queue scrubbing + delete queueing ─────────────────────────────────

/** Drop queued mutations that would re-create the record; queue deletes. */
function scrubSyncQueues(
  collection: string,
  ids: ReadonlySet<string>,
  docIds: string[],
  schoolId: string,
  mirrorCollections: readonly string[],
): boolean {
  let queued = false;
  const moduleKey = COLLECTION_MODULE_KEY[collection] || collection;
  const mirrorModuleKeys = mirrorCollections.map((c) => COLLECTION_MODULE_KEY[c] || c);

  for (const queueKey of SYNC_QUEUE_KEYS) {
    try {
      const raw = localStorage.getItem(queueKey);
      if (!raw) continue;
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) continue;

      const kept = parsed.filter((item: any) => {
        if (!item || typeof item !== 'object') return true;
        const payload = item.payload;
        if (payload && recordMatchesIds(collection, payload, ids)) return false;
        if (item.data && recordMatchesIds(collection, item.data, ids)) return false;
        const collectionPath = String(item.collectionPath || '');
        const docId = String(item.docId || '');
        const isOwnCollection =
          collectionPath.endsWith(`/${collection}`) ||
          collectionPath === collection ||
          mirrorCollections.some(
            (c) => collectionPath.endsWith(`/${c}`) || collectionPath === c,
          );
        if (isOwnCollection) {
          if (docIds.includes(docId)) return false;
          if (ids.has(canonicalIdOf(docId))) return false;
        }
        // Granular queue shape: { type, docKey, payload }
        if (item.payload && recordMatchesIds(collection, item.payload, ids)) return false;
        return true;
      });

      // Append explicit 4-segment deletes to the universal queue so the
      // cloud copies are removed on the next flush (works offline too).
      if (queueKey === UNIVERSAL_QUEUE_KEY) {
        const now = Date.now();
        const allCollections = [collection, ...mirrorCollections];
        for (const docId of docIds) {
          for (const c of allCollections) {
            kept.push({
              id: `${now}_${Math.random().toString(36).slice(2, 8)}`,
              moduleKey: COLLECTION_MODULE_KEY[c] || c,
              collectionPath: `schools/${schoolId}/${c}`,
              docId,
              action: 'delete',
              queuedAt: now,
              attempts: 0,
            });
            queued = true;
          }
        }
        void moduleKey;
        void mirrorModuleKeys;
      }

      if (kept.length !== parsed.length) {
        localStorage.setItem(queueKey, JSON.stringify(kept));
      }
    } catch {
      /* ignore malformed queues */
    }
  }
  return queued;
}

/** Clean `lastSyncedHashes` (both stores) for the deleted keys + mark dirty. */
function cleanupHashesAndMarkDirty(
  collection: string,
  docIds: string[],
  schoolId: string,
  mirrorCollections: readonly string[],
): void {
  const allCollections = [collection, ...mirrorCollections];
  // Incremental engine hashes: `<collection>/<canonicalId>`.
  for (const c of allCollections) {
    for (const docId of docIds) {
      try {
        forgetSyncedHash(`${c}/${docId}`);
      } catch {
        /* ignore */
      }
      try {
        markDirty(`${c}/${docId}`);
      } catch {
        /* ignore */
      }
    }
  }
  // Universal engine hashes: `schools/<school>/<collection>/<docId>`.
  try {
    const raw = localStorage.getItem(UNIVERSAL_HASH_KEY);
    if (raw) {
      const hashes = JSON.parse(raw);
      if (hashes && typeof hashes === 'object' && !Array.isArray(hashes)) {
        let changed = false;
        for (const c of allCollections) {
          for (const docId of docIds) {
            const key = `schools/${schoolId}/${c}/${docId}`;
            if (key in hashes) {
              delete hashes[key];
              changed = true;
            }
          }
        }
        if (changed) localStorage.setItem(UNIVERSAL_HASH_KEY, JSON.stringify(hashes));
      }
    }
  } catch {
    /* hashes are an optimisation only */
  }
}

/** Delete matching records from the IndexedDB mirror (best-effort). */
async function scrubIdbMirror(
  collection: string,
  ids: ReadonlySet<string>,
  docIds: string[],
): Promise<void> {
  const storeName = COLLECTION_IDB_STORE[collection];
  if (!storeName) return;
  try {
    const all = await idbStore.getAll<any>(storeName);
    for (const rec of all || []) {
      const recId = String((rec as any)?.id ?? '');
      if (
        (recId && docIds.includes(recId)) ||
        recordMatchesIds(collection, rec, ids)
      ) {
        const key = (rec as any)?.id;
        if (key != null) {
          try {
            await idbStore.delete(storeName, key as IDBValidKey);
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

/** Immediate Firestore deletes (school-scoped 4-segment + optional top-level). */
async function deleteFirestoreDocs(
  collection: string,
  docIds: string[],
  schoolId: string,
  mirrorCollections: readonly string[],
  includeTopLevel: boolean,
): Promise<void> {
  if (!docIds.length || !db) return;
  const paths: string[] = [];
  for (const docId of docIds) {
    paths.push(`schools/${schoolId}/${collection}/${docId}`);
    for (const mirror of mirrorCollections) {
      paths.push(`schools/${schoolId}/${mirror}/${docId}`);
    }
    if (includeTopLevel) {
      paths.push(`${collection}/${docId}`);
      for (const mirror of mirrorCollections) paths.push(`${mirror}/${docId}`);
    }
  }
  await Promise.allSettled(
    paths.map((path) => deleteDoc(doc(db, path))),
  );
}

// ─── The unified delete ─────────────────────────────────────────────────────

/**
 * Delete one entity from `collection` — everywhere, permanently.
 *
 * Tombstones the canonical id (+ every alias), scrubs all local mirrors
 * and dependent modules, queues the 4-segment Firestore deletion
 * `schools/munyaka-primary-js/<collection>/<canonicalId>`, cleans
 * `lastSyncedHashes`, and fires reactive events so every screen updates
 * instantly. Returns null when no usable id exists.
 */
export async function deleteEntity(
  collection: string,
  rawId: unknown,
  options: DeleteEntityOptions = {},
): Promise<DeleteEntityResult | null> {
  const record = options.record;
  const canonicalId =
    canonicalIdOf(rawId) ||
    canonicalIdOf(record?.id) ||
    (collection === 'staff' && record ? canonicalIdOf(getCanonicalStaffId(record)) : '');
  if (!collection || !canonicalId) return null;

  // Staff self-delete guard (parity with the legacy purge service).
  if (collection === 'staff' && record && isCurrentSessionStaff(record)) {
    return null;
  }

  const schoolId = getActiveSchoolId();
  const mirrorCollections = options.mirrorCollections || [];

  // 1. Collect every identifier this record may be known by.
  const identifierSet = new Set<string>();
  const absorb = (v: unknown) => {
    const cid = canonicalIdOf(v);
    if (cid) identifierSet.add(cid);
  };
  absorb(canonicalId);
  if (record) {
    collectRecordIdentifiers(collection, record).forEach(absorb);
    if (collection === 'staff') {
      const found = collectStaffIdentifiers(record);
      found.ids.forEach(absorb);
      found.emails.forEach(absorb);
      absorb(getCanonicalStaffId(record));
    }
  }
  (options.identifiers || []).forEach(absorb);
  (options.docIds || []).forEach(absorb);

  // Firestore doc ids: explicit variants + canonical id (+ staff canonical).
  const docIdSet = new Set<string>();
  const addDocId = (v: unknown) => {
    const s = String(v ?? '').trim();
    if (s) docIdSet.add(s);
  };
  (options.docIds || []).forEach(addDocId);
  addDocId(canonicalId);
  if (record?.id) addDocId(record.id);
  if (collection === 'staff' && record) addDocId(getCanonicalStaffId(record));
  const docIds = Array.from(docIdSet);

  // 2. Tombstone FIRST — every later merge/pull filters on this.
  addTombstones(collection, Array.from(identifierSet));
  // Library dual-collection mirror: books live in BOTH `library_records`
  // (universal-sync module `library`) and `library` (module
  // `libraryCanonical`, the ACTIVE pull + Settings manual-sync target).
  // A tombstone recorded only under `library_records` never filtered the
  // `library` pull, so deleted books resurrected on every sync/reload.
  // Mirror the tombstone into every sibling bucket so the deletion
  // blocks the record in every collection that can re-hydrate it.
  if ((LIBRARY_TOMBSTONE_COLLECTIONS as readonly string[]).includes(collection)) {
    for (const sibling of LIBRARY_TOMBSTONE_COLLECTIONS) {
      if (sibling !== collection) addTombstones(sibling, Array.from(identifierSet));
    }
  }
  if (collection === 'staff' && record) {
    try {
      addStaffTombstone(record);
    } catch {
      /* legacy mirror is best-effort */
    }
  }
  if (collection === 'learners') {
    // Legacy learner deleted-ids mirror (bare + prefixed + admission forms).
    try {
      const legacy = readLegacyDeletedLearnerIds();
      const before = legacy.size;
      identifierSet.forEach((v) => legacy.add(v));
      if (legacy.size !== before) {
        localStorage.setItem(LEGACY_DELETED_LEARNER_IDS_KEY, JSON.stringify(Array.from(legacy)));
      }
    } catch {
      /* ignore */
    }
  }

  const tombstoneIds = tombstonedIdsFor(collection);
  identifierSet.forEach((v) => tombstoneIds.add(v));
  // Library family: scrub with the UNION of sibling tombstones so a
  // record deleted under `library` is also removed from every
  // `library_records` mirror (and vice versa).
  if ((LIBRARY_TOMBSTONE_COLLECTIONS as readonly string[]).includes(collection)) {
    for (const sibling of LIBRARY_TOMBSTONE_COLLECTIONS) {
      for (const cid of tombstonedIdsFor(sibling)) tombstoneIds.add(cid);
    }
  }

  // 3. Local purge: primary mirrors + dependents + backups.
  const cleanedKeys: string[] = [];
  const markCleaned = (key: string) => {
    if (!cleanedKeys.includes(key)) cleanedKeys.push(key);
  };
  if (!options.skipLocalPurge) {
    const primaryKeys = [
      ...(COLLECTION_LOCAL_KEYS[collection] || []),
      ...(options.extraLocalKeys || []),
    ];
    for (const key of primaryKeys) {
      if (scrubArrayKey(key, collection, tombstoneIds)) markCleaned(key);
    }
    // Object-map shaped primary keys (e.g. marks/attendance maps).
    for (const key of primaryKeys) {
      if (scrubObjectMapKey(key, collection, tombstoneIds)) markCleaned(key);
    }
    if (collection === 'staff') {
      if (scrubObjectMapKey('munyaka_users', 'staff', tombstoneIds)) markCleaned('munyaka_users');
      if (scrubCentralDb('staff', 'staff', tombstoneIds)) markCleaned('munyaka_central_db');
      scrubStaffDependents(tombstoneIds, record).forEach(markCleaned);
    }
    if (collection === 'learners') {
      if (scrubCentralDb('learners', 'learners', tombstoneIds)) markCleaned('munyaka_central_db');
      scrubLearnerDependents(tombstoneIds, record).forEach(markCleaned);
    }
    scrubBackupSnapshots(collection, tombstoneIds);
  }

  // 4. Sync queues: drop re-creating mutations, queue 4-segment deletes.
  const queued = scrubSyncQueues(collection, tombstoneIds, docIds, schoolId, mirrorCollections);

  // 5. Hash cleanup + dirty marking (both sync engines converge).
  cleanupHashesAndMarkDirty(collection, docIds, schoolId, mirrorCollections);

  // 6. IndexedDB mirror + immediate Firestore deletes (best-effort).
  await scrubIdbMirror(collection, tombstoneIds, docIds);
  const online = typeof navigator === 'undefined' || navigator.onLine;
  if (!options.queueOnly && online) {
    await deleteFirestoreDocs(
      collection,
      docIds,
      schoolId,
      mirrorCollections,
      options.includeTopLevel === true,
    );
  }

  // 7. Reactive fan-out — every open/navigated screen updates instantly.
  try {
    const events = new Set<string>([
      'munyaka:tombstones-updated',
      'munyaka:data-changed',
      'storage',
      ...(COLLECTION_EVENTS[collection] || []),
      ...(options.events || []),
    ]);
    for (const name of events) {
      if (name === 'munyaka:data-changed') {
        const primaryKey = (COLLECTION_LOCAL_KEYS[collection] || [])[0];
        window.dispatchEvent(new CustomEvent(name, { detail: { key: primaryKey } }));
      } else if (name === 'storage') {
        window.dispatchEvent(new Event('storage'));
      } else {
        window.dispatchEvent(new Event(name));
      }
    }
    window.dispatchEvent(
      new CustomEvent('jamlyan:universal-queue-updated', { detail: {} }),
    );
  } catch {
    /* ignore */
  }

  return {
    collection,
    canonicalId,
    identifiers: Array.from(identifierSet),
    docIds,
    cleanedKeys,
    queued,
  };
}

/** Delete several entities of one collection (bulk actions). */
export async function deleteEntities(
  collection: string,
  rawIds: readonly unknown[],
  options: DeleteEntityOptions = {},
): Promise<DeleteEntityResult[]> {
  const results: DeleteEntityResult[] = [];
  for (const rawId of rawIds) {
    const result = await deleteEntity(collection, rawId, options);
    if (result) results.push(result);
  }
  return results;
}

// ─── Reactive selectors ─────────────────────────────────────────────────────

/** One-shot tombstone-filtered view of a record list. */
export function getLiveRecords<T>(collection: string, list: readonly T[] | null | undefined): T[] {
  if (!list || list.length === 0) return [];
  // Library family: filter against the union of sibling tombstones so a
  // book deleted under `library_records` also disappears from views
  // reading the `library` collection (and vice versa).
  if ((LIBRARY_TOMBSTONE_COLLECTIONS as readonly string[]).includes(collection)) {
    const ids = new Set<string>();
    for (const sibling of LIBRARY_TOMBSTONE_COLLECTIONS) {
      for (const cid of tombstonedIdsFor(sibling)) ids.add(cid);
    }
    return filterTombstoned(collection, list as T[], ids);
  }
  return filterTombstoned(collection, list as T[]);
}

/** Version counter that bumps whenever tombstones change (selector dep). */
export function useTombstoneVersion(): number {
  const [version, setVersion] = useState(0);
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const bump = () => setVersion((v) => v + 1);
    window.addEventListener('munyaka:tombstones-updated', bump);
    window.addEventListener('storage', bump);
    return () => {
      window.removeEventListener('munyaka:tombstones-updated', bump);
      window.removeEventListener('storage', bump);
    };
  }, []);
  return version;
}

/**
 * Reactive tombstone-filtered list: re-filters whenever the source list
 * OR the tombstone registry changes, so dashboards, registers and tables
 * drop deleted records instantly without a reload.
 */
export function useLiveRecords<T>(
  collection: string,
  list: readonly T[] | null | undefined,
): T[] {
  const version = useTombstoneVersion();
  return useMemo(() => {
    void version;
    if (!list || list.length === 0) return [];
    // Library family: union-filter across sibling collections (see
    // getLiveRecords) so deletions under either collection apply here.
    if ((LIBRARY_TOMBSTONE_COLLECTIONS as readonly string[]).includes(collection)) {
      const ids = new Set<string>();
      for (const sibling of LIBRARY_TOMBSTONE_COLLECTIONS) {
        for (const cid of tombstonedIdsFor(sibling)) ids.add(cid);
      }
      return filterTombstoned(collection, list as T[], ids);
    }
    return filterTombstoned(collection, list as T[]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [collection, list, version]);
}

/** True when a record is tombstoned in `collection` (selector helper). */
export function isLiveRecord(collection: string, record: any): boolean {
  if ((LIBRARY_TOMBSTONE_COLLECTIONS as readonly string[]).includes(collection)) {
    const ids = new Set<string>();
    for (const sibling of LIBRARY_TOMBSTONE_COLLECTIONS) {
      for (const cid of tombstonedIdsFor(sibling)) ids.add(cid);
    }
    return !isRecordTombstoned(collection, record, ids);
  }
  return !isRecordTombstoned(collection, record);
}
