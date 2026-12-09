/**
 * realtimeSyncEngine.ts — Automatic real-time two-way sync between
 * localStorage (offline-first workstation cache) and Firestore.
 *
 * How it works
 * ────────────
 * 1. PUSH (local → cloud): `Storage.prototype.setItem` is intercepted once at
 *    boot. Every write to a synced localStorage key schedules a debounced
 *    push for that module. Records are diffed by content hash against the
 *    last successfully pushed state, so only changed records are written
 *    (`setDoc` with `merge: true` + server-timestamp `updatedAt`, or
 *    `deleteDoc` for locally removed records). When offline (or on write
 *    failure) the mutation is persisted to an offline queue and flushed on
 *    `online` / `visibilitychange` / `focus`.
 *
 * 2. PULL (cloud → local): an `onSnapshot` listener is attached to every
 *    module collection under the same school/tenant path for every role
 *    (ADMIN, STAFF, STUDENT, JAMLYAN ANALYTICS, …). Incoming snapshots are
 *    merged by document id (newer `updatedAt` wins; cloud is authoritative
 *    for deletions of previously-synced records), written back to
 *    localStorage, and the usual data-changed events are dispatched so the
 *    UI re-renders immediately.
 *
 * 3. LOOP PREVENTION: pull writes run under an `isApplyingRemoteSnapshot`
 *    re-entrancy guard (plus a short cooldown and a `skipCloudPush` window
 *    flag honoured by persistentStore), local writes are hash-deduped,
 *    unchanged cloud snapshots are skipped by content hash, snapshots with
 *    `hasPendingWrites` (our own echoes) are ignored, and pushed hashes are
 *    persisted so reloads don't re-push. Startup is deferred until after
 *    first paint so the engine never blocks React mounting.
 *
 * 4. SAFETY: an empty cloud snapshot never wipes local data, and an empty
 *    local gather never deletes cloud data. Protected collections
 *    (schools / school_settings / system_settings / subscriptions /
 *    tenants) are never written by this engine.
 *
 * Errors are logged and surfaced via a throttled toast + the top-bar sync
 * badge — never silently swallowed.
 */

import { db } from '@/config/firebase';
import {
  collection,
  doc,
  setDoc,
  deleteDoc,
  onSnapshot,
  serverTimestamp,
  writeBatch,
  type Unsubscribe,
} from 'firebase/firestore';
import { sanitizeDocument, recordUpdatedAtMs, slugDocId } from '@/utils/firestoreSanitize';
import { getActiveSchoolId } from '@/services/granularFirestoreSync';
import { writeStorage } from '@/services/persistentStore';
import { normalizeLearnerRecord } from '@/utils/learnerStorageMerge';
import {
  getCanonicalStaffId,
  toFlatStaffSchema,
  deduplicateStaffRecords,
} from '@/utils/staffCanonicalUtils';
import { notifySettingsUpdated } from '@/utils/schoolSettings';
import { showError } from '@/utils/toast';

// ─── Constants ──────────────────────────────────────────────────────────────

export const REALTIME_QUEUE_EVENT = 'munyaka:realtime-queue-updated';
export const REALTIME_ERROR_EVENT = 'munyaka:realtime-sync-error';

const QUEUE_KEY = 'munyaka_realtime_sync_queue_v1';
const META_KEY = 'munyaka_realtime_sync_meta_v1';
const PUSH_DEBOUNCE_MS = 800;
const BATCH_CHUNK = 400;
/** How long cloud-push notifications stay suppressed after a remote
 *  snapshot is applied. Covers async notify paths (dynamic imports,
 *  debounced hooks) that resolve after the synchronous write finishes. */
const REMOTE_APPLY_COOLDOWN_MS = 1500;
/** Delay before listeners attach / sweeps run, so React mounts and paints
 *  first and the engine never blocks startup synchronously. */
const START_DELAY_MS = 500;

const SKIP_KEYS = new Set<string>([
  'munyaka_session', 'munyaka_current_user', 'munyaka_auth_user',
  'munyaka_current_auth_role', 'munyaka_device_id', 'munyaka_active_session_id',
  'munyaka_active_sessions', 'munyaka_sync_state_v1', 'munyaka_pending_sync',
  'munyaka_offline_pending_mutations', 'jamlyan_firestore_sync_queue_v1',
  'jamlyan_granular_firestore_sync_queue_v3', QUEUE_KEY, META_KEY,
  'munyaka_hydration_done', 'munyaka_schema_version', 'app_seed_version',
  'munyaka_learner_purge_v1', 'munyaka_fee_sanitizer_v1',
  'munyaka_legacy_migration_v2_done', 'munyaka_sync_queue_cleared',
  'munyaka_selected_learner_id', 'munyaka_active_learner',
  'munyaka_selected_target_exam', 'munyaka_admin_tab', 'munyaka_system_tab',
  'lastAdminTab', 'lastSystemTab', 'munyaka_teacher_apps_lock_persistent',
  'munyaka_global_app_lock', 'munyaka_teacher_app_locked', 'munyaka_lock_bypass',
  'munyaka_geofence_locked', 'munyaka_admin_activities', 'munyaka_master_state',
  'munyaka_sync_queue', 'munyaka_staff_class_overrides', 'munyaka_rbac_permissions',
  'saved_password', 'munyaka_saved_password', 'munyaka_remembered_user',
  'isAuthenticated', 'active_school_id', 'schoolId', 'lan_server_url',
  'munyaka_login_quote', 'munyaka_login_author', 'munyaka_login_quote_transform',
  'munyaka_login_quote_color', 'munyaka_login_quote_theme',
  'munyaka_login_quote_settings', 'munyaka_login_quote_config',
]);

const VOLATILE_FIELDS = new Set([
  'updatedAt', 'updated_at', 'syncedAt', 'synced_at', 'lastSyncedAt',
  'lastSynced_at', 'lastModified', 'modifiedAt', 'source', '__scalar',
]);

// ─── Small helpers ──────────────────────────────────────────────────────────

function hashString(s: string): string {
  let h = 5381;
  for (let i = 0; i < s.length; i++) {
    h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  }
  return (h >>> 0).toString(36);
}

function stableStringify(value: any): string {
  if (value === null || value === undefined) return 'null';
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  if (typeof value === 'object') {
    const keys = Object.keys(value).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

function hashPayload(payload: Record<string, any>): string {
  const clean: Record<string, any> = {};
  for (const [k, v] of Object.entries(payload || {})) {
    if (VOLATILE_FIELDS.has(k)) continue;
    clean[k] = v;
  }
  return hashString(stableStringify(clean));
}

function safeParse(raw: string | null): any {
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

/** Convert Firestore Timestamp-like values to ISO strings for localStorage. */
function localizeRecord(data: any): Record<string, any> {
  if (!data || typeof data !== 'object') return {};
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(data)) {
    if (v && typeof v === 'object' && typeof (v as any).toMillis === 'function') {
      try {
        out[k] = new Date((v as any).toMillis()).toISOString();
        continue;
      } catch {
        /* fall through */
      }
    }
    out[k] = v;
  }
  return out;
}

function parseArrayValue(raw: string | null): any[] {
  const parsed = safeParse(raw);
  if (Array.isArray(parsed)) return parsed;
  if (parsed && typeof parsed === 'object') {
    const out: any[] = [];
    for (const [k, v] of Object.entries(parsed)) {
      if (Array.isArray(v)) {
        v.forEach((item) => {
          if (item && typeof item === 'object') out.push({ ...item, _parentKey: k });
        });
      } else if (v && typeof v === 'object') {
        out.push(v);
      }
    }
    return out;
  }
  return [];
}

function readArrayKey(key: string): any[] {
  try {
    return parseArrayValue(localStorage.getItem(key));
  } catch {
    return [];
  }
}

const firstString = (...vals: any[]): string => {
  for (const v of vals) {
    const s = String(v ?? '').trim();
    if (s) return s;
  }
  return '';
};

// ─── Module definitions ─────────────────────────────────────────────────────

type RecordsMap = Map<string, Record<string, any>>;

interface SyncModuleDef {
  key: string;
  label: string;
  collectionPath: (schoolId: string) => string[];
  localKeys: string[];
  writeKeys?: string[];
  docIdOf: (record: any, idx: number) => string;
  toPayload?: (record: any) => Record<string, any>;
  gather?: () => RecordsMap;
  writeLocal?: (records: RecordsMap) => void;
  events?: string[];
  pullMerge?: 'authoritative' | 'union';
  propagateDeletes?: boolean;
}

const LEARNER_KEYS = [
  'munyaka_learners_directory', 'munyaka_learners', 'munyaka_learners_v2',
  'school_learners_data', 'munyaka_students', 'munyaka_master_learners',
  'munyaka_app_learners_v1', 'munyaka_master_learner_list', 'learners',
  'students', 'school_students',
];

const STAFF_KEYS = [
  'munyaka_staff', 'munyaka_staff_directory', 'munyaka_staff_registry',
  'munyaka_staff_db', 'munyaka_staff_v2', 'munyaka_master_staff_list',
  'munyaka_staff_master', 'munyaka_staff_members', 'staff_registry',
  'staff_list', 'staff_registry_data', 'munyaka_staff_backup',
];

const learnerDocId = (r: any, idx: number): string => {
  const base = firstString(r?.admissionNumber, r?.admission_number, r?.admissionNo, r?.admNo, r?.id, r?.fullName, r?.name, `learner_${idx + 1}`);
  return `learner-${slugDocId(base.replace(/^learner-/i, '')) || `local_${idx + 1}`}`;
};

/** Manual-sync staff doc id: `staff_` + canonical id lowercased, non-alphanumerics → `_`. */
const staffDocId = (r: any): string =>
  `staff_${String(getCanonicalStaffId(r || {})).toLowerCase().replace(/[^a-z0-9]/g, '_')}`;

/** Manual-sync settings doc id: `settings_` + key lowercased, non-alphanumerics → `_`. */
const settingsDocId = (key: string): string =>
  `settings_${String(key).toLowerCase().replace(/[^a-z0-9]/g, '_')}`;

/** Manual-sync marks doc id: `{adm}_{subject}_{term}_{year}` lowercased, non-alphanumerics → `_`. */
const marksDocId = (r: any, idx: number): string => {
  const adm = firstString(r?.admissionNumber, r?.admission_number, r?.learner_id, r?.learnerId, `adm_${idx + 1}`);
  const subj = firstString(r?.learningArea, r?.learning_area, r?.subject, 'General');
  const term = firstString(r?.term, 'Term 3');
  const year = firstString(r?.academicYear, r?.academic_year, r?.year, '2026');
  return `${adm}_${subj}_${term}_${year}`.toLowerCase().replace(/[^a-z0-9_]/g, '_');
};

/** Manual-sync fees doc id: `fee_{admission}_{txId}` lowercased, spaces → `_`, others → `_`. */
const feesDocId = (r: any, idx: number): string => {
  const adm = firstString(r?.admission_number, r?.admissionNumber, r?.studentAdmission, r?.studentId, `adm_${idx + 1}`);
  const tx = firstString(r?.transaction_ref, r?.ref, r?.reference, r?.id, `tx_${idx + 1}`);
  return `fee_${adm}_${tx}`.toLowerCase().replace(/\s+/g, '_').replace(/[^a-z0-9_.-]/g, '_');
};

/** Manual-sync attendance doc id: record id, else `{adm}_{date}`. */
const attendanceDocId = (r: any, idx: number): string => {
  const existing = firstString(r?.id);
  if (existing) return slugDocId(existing) || `att_${idx}`;
  const adm = firstString(r?.admissionNumber, r?.admission_number, r?.learner_id, r?.learnerId, r?.admNo, `ADM${idx + 1}`);
  const date = firstString(r?.date, r?._parentKey, new Date().toISOString().split('T')[0]);
  return slugDocId(`${adm}_${date}`) || `att_${idx}`;
};

/** Manual-sync report card doc id: `report_{adm}_{term}_{year}` lowercased, non-alphanumerics → `_`. */
const reportCardDocId = (r: any, idx: number): string => {
  const adm = firstString(r?.studentAdmission, r?.admissionNumber, r?.admission_number, r?.admNo, `adm_${idx + 1}`);
  const term = firstString(r?.term, r?.termName, 'Term 1');
  const year = firstString(r?.year, r?.academicYear, '2025');
  const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '_');
  return `report_${slug(adm)}_${slug(term)}_${slug(year)}`;
};

/** Manual-sync exam doc id: `exam_{subject}_{gradeId}_{titleId}` lowercased, spaces → `_`. */
const examDocId = (r: any, idx: number): string => {
  const subject = firstString(r?.subject, r?.learningArea, r?.learning_area, 'general').toLowerCase().replace(/\s+/g, '_');
  const gradeId = firstString(r?.gradeId, r?.grade, 'grade_1').toLowerCase().replace(/\s+/g, '_');
  const titleId = firstString(r?.id, r?.examId, r?.title, r?.examTitle, `exam_${idx + 1}`).toLowerCase().replace(/\s+/g, '_');
  return `exam_${subject}_${gradeId}_${titleId}`;
};

const defaultDocId = (r: any, idx: number): string =>
  slugDocId(firstString(r?.id, r?.isbn, r?.sku, r?.serialNumber, r?.name, r?.title, r?.fullName, `record_${idx + 1}`)) || `record_${idx + 1}`;

function gatherArray(def: SyncModuleDef): RecordsMap {
  const map: RecordsMap = new Map();
  let idx = 0;
  for (const key of def.localKeys) {
    for (const item of readArrayKey(key)) {
      if (!item || typeof item !== 'object') continue;
      const docId = def.docIdOf(item, idx++);
      if (docId) map.set(docId, item);
    }
  }
  return map;
}

function defaultToPayload(record: any): Record<string, any> {
  const out: Record<string, any> = { ...(record || {}) };
  if (!out.date && out._parentKey) out.date = out._parentKey;
  delete out._parentKey;
  return out;
}

function writeArrayToKeys(keys: string[], records: RecordsMap): void {
  const arr = Array.from(records.values()).map(localizeRecord);
  for (const key of keys) writeLocalKey(key, arr);
}

function defaultWriteLocal(def: SyncModuleDef, records: RecordsMap): void {
  writeArrayToKeys(def.writeKeys || def.localKeys, records);
}

const MODULES: SyncModuleDef[] = [
  {
    key: 'learners',
    label: 'Learners',
    collectionPath: () => ['learners'],
    localKeys: LEARNER_KEYS,
    docIdOf: learnerDocId,
    gather: () => {
      const map: RecordsMap = new Map();
      let idx = 0;
      for (const key of LEARNER_KEYS) {
        const parsed = safeParse(localStorage.getItem(key));
        let list: any[] = [];
        if (Array.isArray(parsed)) list = parsed;
        else if (parsed && typeof parsed === 'object') {
          if (Array.isArray(parsed.learners)) list = parsed.learners;
          else if (Array.isArray(parsed.students)) list = parsed.students;
        }
        for (const item of list) {
          if (!item || typeof item !== 'object') continue;
          map.set(learnerDocId(item, idx++), item);
        }
      }
      return map;
    },
    writeLocal: (records) => {
      const arr = Array.from(records.values())
        .map((r) => normalizeLearnerRecord(localizeRecord(r)))
        .filter(Boolean)
        .filter((r: any) => {
          const st = String(r.status || r.enrollmentStatus || '').toLowerCase();
          return st !== 'transferred' && st !== 'transferred_out' && st !== 'archived' && !r.archived;
        });
      for (const key of LEARNER_KEYS) writeLocalKey(key, arr);
      try {
        const centralRaw = localStorage.getItem('munyaka_central_db');
        const centralDb = centralRaw ? JSON.parse(centralRaw) : {};
        centralDb.learners = arr;
        centralDb.students = arr;
        centralDb.lastUpdated = new Date().toISOString();
        writeLocalKey('munyaka_central_db', centralDb);
      } catch { /* ignore */ }
    },
    events: ['learners_updated', 'munyaka_learners_updated', 'students-updated', 'learners-updated'],
  },
  {
    key: 'staff',
    label: 'Staff Registry',
    collectionPath: () => ['staff'],
    localKeys: STAFF_KEYS,
    docIdOf: (r) => staffDocId(r),
    toPayload: (r) => toFlatStaffSchema(r || {}),
    gather: () => {
      const all: any[] = [];
      for (const key of STAFF_KEYS) all.push(...readArrayKey(key));
      const deduped = deduplicateStaffRecords(all);
      const map: RecordsMap = new Map();
      deduped.forEach((rec, idx) => {
        map.set(staffDocId(rec) || `staff_${idx}`, rec);
      });
      return map;
    },
    writeLocal: (records) => {
      const arr = deduplicateStaffRecords(Array.from(records.values()).map(localizeRecord));
      for (const key of STAFF_KEYS) writeLocalKey(key, arr);
      try {
        const centralRaw = localStorage.getItem('munyaka_central_db');
        if (centralRaw) {
          const centralDb = JSON.parse(centralRaw);
          centralDb.staff = arr;
          centralDb.lastUpdated = new Date().toISOString();
          writeLocalKey('munyaka_central_db', centralDb);
        }
      } catch { /* ignore */ }
    },
    events: ['staff-changed', 'munyaka:staff-directory-changed', 'munyaka_staff_updated'],
  },
  {
    key: 'marks',
    label: 'Assessment Marks',
    collectionPath: (sid) => ['schools', sid, 'marks'],
    localKeys: ['munyaka_assessment_scores', 'munyaka_marks_records', 'assessment_marks_data', 'assessment_marks', 'marks', 'munyaka_marks', 'marked_student_submissions'],
    docIdOf: (r, idx) => marksDocId(r, idx),
    gather: () => {
      const map: RecordsMap = new Map();
      let idx = 0;
      // Array-shaped sources first…
      for (const key of ['munyaka_marks_records', 'assessment_marks_data', 'assessment_marks', 'marks', 'munyaka_marks', 'marked_student_submissions']) {
        for (const item of readArrayKey(key)) {
          if (!item || typeof item !== 'object') continue;
          const docId = marksDocId(item, idx);
          map.set(docId, { ...item, id: docId });
          idx++;
        }
      }
      // …then the master scores matrix (one doc per matrix key).
      try {
        const parsed = safeParse(localStorage.getItem('munyaka_assessment_scores'));
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          for (const [matrixKey, matrix] of Object.entries(parsed)) {
            const docId = slugDocId(matrixKey);
            if (docId) map.set(docId, { id: docId, matrixKey, marksMatrix: matrix });
          }
        }
      } catch { /* ignore */ }
      return map;
    },
    writeLocal: (records) => {
      const scoresMap: Record<string, any> = {};
      const flat: any[] = [];
      records.forEach((data, docId) => {
        const rec = localizeRecord(data);
        if (rec.matrixKey) {
          scoresMap[String(rec.matrixKey)] = rec.marksMatrix ?? rec.data ?? {};
        } else if (rec.marksMatrix) {
          scoresMap[docId] = rec.marksMatrix;
        }
        flat.push({ id: docId, ...rec });
      });
      if (Object.keys(scoresMap).length > 0) writeLocalKey('munyaka_assessment_scores', scoresMap);
      writeLocalKey('munyaka_marks_records', flat);
      writeLocalKey('assessment_marks_data', flat);
    },
    events: ['munyaka_learners_updated'],
  },
  {
    key: 'attendance',
    label: 'Attendance',
    collectionPath: () => ['attendance_records'],
    localKeys: ['munyaka_attendance', 'attendance_records', 'student_attendance', 'attendance', 'daily_roll_call', 'munyaka_attendance_records'],
    docIdOf: (r, idx) => attendanceDocId(r, idx),
  },
  {
    key: 'fees',
    label: 'Fees & Finance',
    collectionPath: () => ['fees'],
    localKeys: ['munyaka_transactions', 'munyaka_fee_payments_db', 'munyaka_payments', 'munyaka_fee_transactions', 'fee_records', 'payments', 'munyaka_fees', 'munyaka_fees_records', 'munyaka_student_fees'],
    writeKeys: ['munyaka_transactions', 'munyaka_fee_payments_db', 'munyaka_payments', 'munyaka_fees', 'munyaka_fee_transactions', 'fee_records', 'payments'],
    docIdOf: (r, idx) => feesDocId(r, idx),
  },
  {
    key: 'timetable',
    label: 'Timetable',
    collectionPath: () => ['timetables'],
    localKeys: ['school-timetable-data', 'munyaka_timetable'],
    docIdOf: (_r, idx) => `grade_record_${idx}`,
    gather: () => {
      const map: RecordsMap = new Map();
      for (const key of ['school-timetable-data', 'munyaka_timetable']) {
        const parsed = safeParse(localStorage.getItem(key));
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue;
        for (const [gradeKey, record] of Object.entries(parsed)) {
          if (!record || typeof record !== 'object') continue;
          const slug = String(gradeKey).trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
          const withoutPrefix = slug.startsWith('grade_') ? slug.slice('grade_'.length) : slug;
          const docId = `grade_${withoutPrefix || 'unknown'}`;
          map.set(docId, { ...(record as any), grade_id: gradeKey });
        }
      }
      return map;
    },
    writeLocal: (records) => {
      const obj: Record<string, any> = {};
      records.forEach((data, docId) => {
        const rec = localizeRecord(data);
        const gradeKey = String(rec.grade_id || docId);
        obj[gradeKey] = rec;
      });
      writeLocalKey('school-timetable-data', obj);
      writeLocalKey('munyaka_timetable', obj);
    },
  },
  {
    key: 'examTypes',
    label: 'Exam Types',
    collectionPath: () => ['exam_types'],
    localKeys: ['munyaka_exam_types', 'exam_types', 'examTypes'],
    docIdOf: (r, idx) => slugDocId(firstString(r?.id, `${firstString(r?.code, r?.name, `exam_${idx}`)}_${firstString(r?.term, '')}_${firstString(r?.year, '')}`)) || `exam_type_${idx}`,
  },
  {
    key: 'grades',
    label: 'Grades',
    collectionPath: () => ['grades'],
    localKeys: ['munyaka_grades', 'grades'],
    docIdOf: (r, idx) => slugDocId(firstString(r?.id, r?.name, `grade_${idx}`)) || `grade_${idx}`,
    gather: () => {
      const map: RecordsMap = new Map();
      let idx = 0;
      for (const key of ['munyaka_grades', 'grades']) {
        const parsed = safeParse(localStorage.getItem(key));
        if (!Array.isArray(parsed)) continue;
        for (const item of parsed) {
          const rec = typeof item === 'string' ? { id: slugDocId(item), name: item } : item;
          if (!rec || typeof rec !== 'object') continue;
          const docId = slugDocId(firstString(rec.id, rec.name, `grade_${idx}`)) || `grade_${idx}`;
          map.set(docId, rec);
          idx++;
        }
      }
      return map;
    },
  },
  {
    key: 'streams',
    label: 'Streams',
    collectionPath: () => ['streams'],
    localKeys: ['configured_streams'],
    docIdOf: (r, idx) => `${firstString(r?.grade, r?.grade_id, 'grade').toLowerCase().replace(/\s+/g, '_')}_${firstString(r?.name, r?.stream_name, r?.stream, `stream_${idx}`).toLowerCase().replace(/\s+/g, '_')}`,
    gather: () => {
      const map: RecordsMap = new Map();
      let idx = 0;
      for (const item of readArrayKey('configured_streams')) {
        if (!item || typeof item !== 'object') continue;
        const grade = firstString(item.grade, item.name, 'Grade');
        const streams: any[] = Array.isArray(item.streams) ? item.streams : [item];
        for (const s of streams) {
          const streamName = typeof s === 'string' ? s : firstString(s?.name, s?.stream_name, s?.stream);
          if (!streamName) continue;
          const docId = `${grade.toLowerCase().replace(/\s+/g, '_')}_${streamName.toLowerCase().replace(/\s+/g, '_')}`;
          map.set(docId, { id: docId, grade, grade_id: grade.toLowerCase().replace(/\s+/g, '_'), name: streamName, stream_name: streamName, class_teacher: (s as any)?.class_teacher || item.class_teacher || 'Unassigned' });
          idx++;
        }
      }
      return map;
    },
    writeLocal: (records) => {
      const byGrade = new Map<string, string[]>();
      records.forEach((data) => {
        const rec = localizeRecord(data);
        const grade = firstString(rec.grade, rec.grade_id, 'Grade');
        const name = firstString(rec.name, rec.stream_name, rec.stream);
        if (!name) return;
        if (!byGrade.has(grade)) byGrade.set(grade, []);
        if (!byGrade.get(grade)!.includes(name)) byGrade.get(grade)!.push(name);
      });
      const arr = Array.from(byGrade.entries()).map(([name, streams]) => ({ name, streams }));
      writeLocalKey('configured_streams', arr);
    },
  },
  {
    key: 'library',
    label: 'Library & E-Resources',
    collectionPath: () => ['library_records'],
    localKeys: ['munyaka_library_inventory', 'munyaka_library_books', 'library_inventory', 'library_books'],
    docIdOf: defaultDocId,
  },
  {
    key: 'ictLab',
    label: 'ICT Lab',
    collectionPath: () => ['ict_lab_records'],
    localKeys: ['munyaka_ict_assets', 'munyaka_ict_lab', 'ict_hardware_inventory', 'munyaka_lab_accessories', 'ict_accessories', 'munyaka_ict_maintenance', 'ict_maintenance_logs', 'munyaka_station_allocations', 'ict_student_stations', 'munyaka_ict_logs'],
    writeKeys: ['munyaka_ict_assets', 'munyaka_ict_lab'],
    docIdOf: (r, idx) => slugDocId(firstString(r?.id, r?.serialNumber, r?.serial, r?.name, r?.deviceName, `ict_${idx}`)) || `ict_${idx}`,
  },
  {
    key: 'scienceLab',
    label: 'Science Lab',
    collectionPath: () => ['science_lab'],
    localKeys: ['munyaka_science_lab_inventory', 'munyaka_science_lab'],
    docIdOf: defaultDocId,
  },
  {
    key: 'store',
    label: 'Store & Inventory',
    collectionPath: () => ['store_records'],
    localKeys: ['munyaka_store', 'store_inventory', 'munyaka_stationery', 'stationery', 'munyaka_consumables', 'consumables', 'munyaka_equipment', 'equipment'],
    writeKeys: ['munyaka_store'],
    docIdOf: (r, idx) => slugDocId(firstString(r?.id, r?.sku, r?.code, r?.name, r?.itemName, `item_${idx}`)) || `item_${idx}`,
  },
  {
    key: 'promotions',
    label: 'Promote Learners',
    collectionPath: () => ['learner_promotions'],
    localKeys: ['munyaka_promotions', 'promotions', 'learner_promotions'],
    docIdOf: (r, idx) => slugDocId(firstString(r?.id, `promotion_${firstString(r?.learnerId, r?.studentId, r?.admissionNumber, r?.admissionNo, r?.learnerName, r?.name, idx + 1)}`)) || `promotion_${idx}`,
  },
  {
    key: 'transferred',
    label: 'Transferred Archive',
    collectionPath: () => ['transferred_learners'],
    localKeys: ['munyaka_transferred_archive'],
    docIdOf: (r, idx) => slugDocId(firstString(r?.id, r?.learnerId, r?.admNo, r?.admissionNumber, r?.fullName, r?.name, `archive_${idx}`)) || `archive_${idx}`,
    pullMerge: 'union',
    propagateDeletes: false,
    events: ['archive_updated'],
  },
  {
    key: 'settings',
    label: 'Settings',
    collectionPath: () => ['settings_records'],
    localKeys: ['munyaka_system_settings', 'munyaka_system_settings_v3', 'school_profile', 'munyaka_school_profile', 'munyaka_rbac_matrix', 'security_auth_settings', 'munyaka_app_theme', 'munyaka_active_term', 'activeTerm', 'munyaka_term_locked', 'munyaka_idle_auto_logout_minutes'],
    docIdOf: (_r, idx) => `settings_record_${idx}`,
    gather: () => {
      const map: RecordsMap = new Map();
      const secretRe = /password|pin|secret|token/i;
      for (const key of MODULES.find((m) => m.key === 'settings')!.localKeys) {
        let raw: string | null = null;
        try { raw = localStorage.getItem(key); } catch { continue; }
        if (raw === null || raw === undefined || raw === '') continue;
        const parsed = safeParse(raw);
        const docId = settingsDocId(key);
        if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
          const clean: Record<string, any> = {};
          for (const [k, v] of Object.entries(parsed)) {
            if (secretRe.test(k)) continue;
            clean[k] = v;
          }
          map.set(docId, { id: docId, settingsKey: key, ...clean });
        } else {
          map.set(docId, { id: docId, settingsKey: key, value: parsed, __scalar: true });
        }
      }
      return map;
    },
    writeLocal: (records) => {
      records.forEach((data) => {
        const rec = localizeRecord(data);
        const key = String(rec.settingsKey || '');
        if (!key) return;
        const rest: Record<string, any> = {};
        for (const [k, v] of Object.entries(rec)) {
          if (['id', 'settingsKey', 'updatedAt', 'updated_at', 'syncedAt', 'synced_at', 'lastSyncedAt', 'source', '__scalar'].includes(k)) continue;
          rest[k] = v;
        }
        if (rec.__scalar) {
          writeLocalKey(key, String(rec.value ?? ''));
        } else {
          writeLocalKey(key, rest);
        }
      });
    },
  },
  {
    key: 'reportCards',
    label: 'Report Cards',
    collectionPath: () => ['report_cards'],
    localKeys: ['munyaka_report_cards', 'report_cards', 'term_reports', 'student_reports', 'reportCards'],
    docIdOf: (r, idx) => reportCardDocId(r, idx),
  },
  {
    key: 'exams',
    label: 'Exam Creator',
    collectionPath: () => ['exam_creator_records'],
    localKeys: ['all_set_exams', 'assessments', 'question_bank', 'munyaka_exams', 'exams'],
    docIdOf: (r, idx) => examDocId(r, idx),
  },
  {
    key: 'communications',
    label: 'Communications',
    collectionPath: () => ['communications'],
    localKeys: ['munyaka_communications', 'communications', 'announcements', 'broadcasts'],
    docIdOf: (r, idx) => slugDocId(firstString(r?.id, `${firstString(r?.title, r?.subject, 'notice')}_${firstString(r?.dateSent, r?.date, '')}`)) || `comm_${idx}`,
  },
  {
    key: 'eventsNotices',
    label: 'Events & Notices',
    collectionPath: () => ['events_notices'],
    localKeys: ['munyaka_events_v2', 'munyaka_events', 'munyaka_notices'],
    docIdOf: (r, idx) => slugDocId(firstString(r?.id, `${firstString(r?.title, r?.eventName, 'event')}_${firstString(r?.date, r?.eventDate, '')}`)) || `event_${idx}`,
    writeLocal: (records) => {
      const events: any[] = [];
      const notices: any[] = [];
      records.forEach((data) => {
        const rec = localizeRecord(data);
        if (String(rec.type || '').toLowerCase() === 'notice') notices.push(rec);
        else events.push(rec);
      });
      writeLocalKey('munyaka_events_v2', events);
      writeLocalKey('munyaka_events', events);
      writeLocalKey('munyaka_notices', notices);
    },
  },
  {
    key: 'learningAreas',
    label: 'Learning Areas',
    collectionPath: () => ['learning_areas'],
    localKeys: ['munyaka_flat_learning_areas_v2', 'munyaka_learning_areas', 'learning_areas', 'cbc_learning_areas'],
    docIdOf: (r, idx) => slugDocId(firstString(r?.id, `${firstString(r?.subjectName, r?.name, r?.title, `area_${idx}`)}_${firstString(r?.targetGradeLevel, r?.gradeLevel, r?.grade, '')}`)) || `area_${idx}`,
  },
  {
    key: 'users',
    label: 'User Management & Auth',
    collectionPath: () => ['users'],
    localKeys: ['munyaka_users'],
    docIdOf: (r, idx) => slugDocId(firstString(r?.id, r?.userId, r?.email, `user_${idx}`)) || `user_${idx}`,
    gather: () => {
      const map: RecordsMap = new Map();
      const parsed = safeParse(localStorage.getItem('munyaka_users'));
      const list: any[] = Array.isArray(parsed)
        ? parsed
        : parsed && typeof parsed === 'object'
          ? Object.values(parsed)
          : [];
      const secretFields = new Set(['password', 'alternativePasswords', 'portalPassword', 'accessCode', 'generatedPassword', 'tempAccessCode']);
      list.forEach((u: any, idx: number) => {
        if (!u || typeof u !== 'object') return;
        const clean: Record<string, any> = {};
        for (const [k, v] of Object.entries(u)) {
          if (!secretFields.has(k)) clean[k] = v;
        }
        const docId = slugDocId(firstString(clean.id, clean.userId, clean.email, `user_${idx}`)) || `user_${idx}`;
        map.set(docId, clean);
      });
      return map;
    },
    writeLocal: (records) => {
      const byEmail: Record<string, any> = {};
      records.forEach((data) => {
        const rec = localizeRecord(data);
        const emailKey = String(rec.email || rec.id || '').trim().toLowerCase();
        if (emailKey) byEmail[emailKey] = rec;
      });
      writeLocalKey('munyaka_users', byEmail);
    },
  },
  {
    key: 'gamesHub',
    label: 'Games Hub',
    collectionPath: () => ['games_hub'],
    localKeys: ['munyaka_games_v1'],
    docIdOf: (r, idx) => slugDocId(firstString(r?.id, r?.gameId, r?.title, r?.name, `game_${idx + 1}`)) || `game_${idx}`,
  },
  {
    key: 'inventoryAssets',
    label: 'Inventory & Assets',
    collectionPath: () => ['inventory_assets'],
    localKeys: ['munyaka_inventory', 'munyaka_asset_logs'],
    docIdOf: (r, idx) => slugDocId(firstString(r?.id, r?.sku, r?.code, r?.serialNumber, r?.name, r?.itemName, `asset_${idx + 1}`)) || `asset_${idx}`,
  },
  {
    key: 'canteen',
    label: 'Canteen',
    collectionPath: () => ['canteen_records'],
    localKeys: ['munyaka_canteen', 'canteen_records', 'munyaka_cafeteria', 'cafeteria_records'],
    docIdOf: (r, idx) => slugDocId(firstString(r?.id, r?.sku, r?.code, r?.name, r?.itemName, `canteen_${idx + 1}`)) || `canteen_${idx}`,
  },
  {
    key: 'visitors',
    label: 'Visitors (Security Gate)',
    collectionPath: () => ['visitors'],
    localKeys: ['munyaka_visitors', 'visitor_logs', 'security_visitor_logs'],
    docIdOf: (r, idx) => slugDocId(firstString(r?.id, `${firstString(r?.visitorName, r?.name, `visitor_${idx + 1}`)}_${firstString(r?.date, r?.checkInTime, r?.timeIn, '')}`)) || `visitor_${idx}`,
  },
  {
    key: 'discipline',
    label: 'Discipline',
    collectionPath: () => ['discipline_records'],
    localKeys: ['munyaka_discipline', 'discipline_records', 'munyaka_behavior_records', 'behavior_records'],
    docIdOf: (r, idx) => slugDocId(firstString(r?.id, `${firstString(r?.learnerName, r?.studentName, r?.name, `record_${idx + 1}`)}_${firstString(r?.date, r?.incidentDate, '')}`)) || `discipline_${idx}`,
  },
];

const MODULE_BY_KEY = new Map(MODULES.map((m) => [m.key, m]));
const KEY_TO_MODULE = new Map<string, string>();
for (const mod of MODULES) {
  for (const key of mod.localKeys) {
    if (!KEY_TO_MODULE.has(key)) KEY_TO_MODULE.set(key, mod.key);
  }
}

// ─── Engine state ───────────────────────────────────────────────────────────

let started = false;
let startScheduled = false;
let isApplyingRemoteSnapshot = false;
let remoteApplyUntil = 0;
let flushing = false;
let pushingAll = false;

const lastLocalHash = new Map<string, string>();
const lastPushedHashes = new Map<string, Map<string, string>>();
const lastCloudSnapshotHash = new Map<string, string>();
const pushTimers = new Map<string, ReturnType<typeof setTimeout>>();
const listeners: Unsubscribe[] = [];
const errorThrottle = new Map<string, number>();
let metaSaveTimer: ReturnType<typeof setTimeout> | null = null;
let queueEventTimer: ReturnType<typeof setTimeout> | null = null;
let listenersReady = false;
const readyModules = new Set<string>();
const readyWaiters: Array<() => void> = [];

const nativeSetItem = Storage.prototype.setItem;
const nativeRemoveItem = Storage.prototype.removeItem;

interface QueueOp {
  id: string;
  moduleKey: string;
  docId: string;
  action: 'set' | 'delete';
  payload?: Record<string, any>;
  queuedAt: number;
}

function getQueue(): QueueOp[] {
  try {
    const raw = localStorage.getItem(QUEUE_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveQueue(queue: QueueOp[]): void {
  try {
    nativeSetItem.call(localStorage, QUEUE_KEY, JSON.stringify(queue));
  } catch { /* ignore */ }
  // Throttled: a burst of enqueues must not fire a DOM event (and a Layout
  // re-render) per operation.
  scheduleQueueEvent(queue.length);
}

/** Batch-enqueue many ops with a single queue read + write (previously one
 *  full localStorage rewrite per op — O(n²) on large offline bursts). */
function enqueueOps(ops: Array<Omit<QueueOp, 'id' | 'queuedAt'>>): void {
  if (ops.length === 0) return;
  try {
    const queue = getQueue();
    for (const op of ops) {
      const entry: QueueOp = {
        ...op,
        id: `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        queuedAt: Date.now(),
      };
      const existingIdx = queue.findIndex((q) => q.moduleKey === op.moduleKey && q.docId === op.docId);
      if (existingIdx >= 0) queue[existingIdx] = entry;
      else queue.push(entry);
    }
    saveQueue(queue);
  } catch { /* ignore */ }
}

function loadMeta(): void {
  try {
    const raw = localStorage.getItem(META_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    const hashes = parsed?.hashes || {};
    for (const [moduleKey, docs] of Object.entries(hashes)) {
      const m = new Map<string, string>();
      for (const [docId, h] of Object.entries(docs as Record<string, string>)) m.set(docId, String(h));
      lastPushedHashes.set(moduleKey, m);
    }
  } catch { /* ignore */ }
}

function persistMetaSoon(): void {
  if (metaSaveTimer) clearTimeout(metaSaveTimer);
  metaSaveTimer = setTimeout(() => {
    try {
      const hashes: Record<string, Record<string, string>> = {};
      lastPushedHashes.forEach((docs, moduleKey) => {
        hashes[moduleKey] = Object.fromEntries(docs);
      });
      nativeSetItem.call(localStorage, META_KEY, JSON.stringify({ hashes, savedAt: Date.now() }));
    } catch { /* ignore */ }
  }, 1000);
}

function moduleHashes(moduleKey: string): Map<string, string> {
  let m = lastPushedHashes.get(moduleKey);
  if (!m) {
    m = new Map();
    lastPushedHashes.set(moduleKey, m);
  }
  return m;
}

/** True while a remote snapshot is being applied locally, or during the
 *  short cooldown afterwards. Every cloud-push entry point (storage
 *  interception, persistentStore notify, cross-tab storage events) checks
 *  this so incoming Firestore data can NEVER write back to Firestore. */
export function isApplyingRemoteSnapshotNow(): boolean {
  return isApplyingRemoteSnapshot || Date.now() < remoteApplyUntil;
}

/** persistentStore sets this window flag (via `skipCloudPush` option) when
 *  it writes remote data; the engine honours it in notifyStorageWrite. */
export function isCloudPushSuppressed(): boolean {
  return isApplyingRemoteSnapshotNow();
}

function scheduleQueueEvent(count: number): void {
  if (queueEventTimer) return;
  queueEventTimer = setTimeout(() => {
    queueEventTimer = null;
    try {
      window.dispatchEvent(new CustomEvent(REALTIME_QUEUE_EVENT, { detail: { count } }));
    } catch { /* ignore */ }
  }, 250);
}

function surfaceSyncError(label: string, err: any): void {
  const message = err?.code || err?.message || 'Unknown sync error';
  console.error(`[realtimeSync] ${label} sync error:`, err);
  try {
    window.dispatchEvent(new CustomEvent(REALTIME_ERROR_EVENT, { detail: { module: label, message: String(message) } }));
  } catch { /* ignore */ }
  const now = Date.now();
  const last = errorThrottle.get(label) || 0;
  if (now - last > 60_000) {
    errorThrottle.set(label, now);
    try {
      showError(`Cloud sync issue (${label}): ${message}. Changes are saved on this device and will retry automatically.`, 6000);
    } catch { /* ignore */ }
  }
}

function writeLocalKey(key: string, value: any): void {
  const raw = typeof value === 'string' ? value : JSON.stringify(value);
  lastLocalHash.set(key, hashString(raw));
  if (typeof value === 'string') {
    try { nativeSetItem.call(localStorage, key, value); } catch { /* ignore */ }
  } else {
    // Remote-applied writes carry skipCloudPush so persistentStore never
    // notifies the engine to push this data straight back to Firestore.
    writeStorage(key, value, { skipCloudPush: isApplyingRemoteSnapshotNow() });
  }
}

function dispatchModuleEvents(def: SyncModuleDef): void {
  try {
    for (const ev of def.events || []) window.dispatchEvent(new Event(ev));
    window.dispatchEvent(new CustomEvent('munyaka:data-changed', { detail: { key: def.localKeys[0] } }));
    window.dispatchEvent(new Event('storage'));
    if (def.key === 'settings') notifySettingsUpdated();
  } catch { /* ignore */ }
}

// ─── Push (local → cloud) ───────────────────────────────────────────────────

function gatherModule(def: SyncModuleDef): RecordsMap {
  try {
    return def.gather ? def.gather() : gatherArray(def);
  } catch (err) {
    console.error(`[realtimeSync] Failed to gather ${def.label} local records:`, err);
    return new Map();
  }
}

function toCloudPayload(def: SyncModuleDef, record: Record<string, any>): Record<string, any> {
  const shaped = def.toPayload ? def.toPayload(record) : defaultToPayload(record);
  return sanitizeDocument(shaped);
}

async function commitOps(
  writes: { path: string[]; docId: string; payload: Record<string, any> }[],
  deletes: { path: string[]; docId: string }[],
): Promise<void> {
  const ops: { path: string[]; docId: string; payload?: Record<string, any> }[] = [
    ...writes.map((w) => ({ ...w })),
    ...deletes.map((d) => ({ path: d.path, docId: d.docId })),
  ];
  for (let i = 0; i < ops.length; i += BATCH_CHUNK) {
    const batch = writeBatch(db);
    for (const op of ops.slice(i, i + BATCH_CHUNK)) {
      const ref = doc(db, ...(op.path as [string, ...string[]]), op.docId);
      if (op.payload) {
        batch.set(ref, { ...op.payload, updatedAt: serverTimestamp(), lastSyncedAt: new Date().toISOString() }, { merge: true });
      } else {
        batch.delete(ref);
      }
    }
    await batch.commit();
  }
}

async function pushModule(moduleKey: string): Promise<void> {
  // Never push while a remote snapshot is being applied (or cooling down):
  // incoming cloud data must not echo straight back to Firestore.
  if (isApplyingRemoteSnapshotNow()) return;
  const def = MODULE_BY_KEY.get(moduleKey);
  if (!def) return;
  const schoolId = getActiveSchoolId();
  const path = def.collectionPath(schoolId);
  const local = gatherModule(def);
  const hashes = moduleHashes(moduleKey);

  const writes: { docId: string; payload: Record<string, any>; hash: string }[] = [];
  local.forEach((record, docId) => {
    const payload = toCloudPayload(def, record);
    const hash = hashPayload(payload);
    if (hashes.get(docId) !== hash) writes.push({ docId, payload, hash });
  });

  const deletes: string[] = [];
  if (def.propagateDeletes !== false && local.size > 0) {
    hashes.forEach((_h, docId) => {
      if (!local.has(docId)) deletes.push(docId);
    });
  }

  if (writes.length === 0 && deletes.length === 0) return;

  if (!navigator.onLine) {
    enqueueOps([
      ...writes.map((w) => ({ moduleKey, docId: w.docId, action: 'set' as const, payload: w.payload })),
      ...deletes.map((docId) => ({ moduleKey, docId, action: 'delete' as const })),
    ]);
    return;
  }

  try {
    await commitOps(
      writes.map((w) => ({ path, docId: w.docId, payload: w.payload })),
      deletes.map((docId) => ({ path, docId })),
    );
    writes.forEach((w) => hashes.set(w.docId, w.hash));
    deletes.forEach((docId) => hashes.delete(docId));
    persistMetaSoon();
  } catch (err) {
    surfaceSyncError(def.label, err);
    enqueueOps([
      ...writes.map((w) => ({ moduleKey, docId: w.docId, action: 'set' as const, payload: w.payload })),
      ...deletes.map((docId) => ({ moduleKey, docId, action: 'delete' as const })),
    ]);
  }
}

function schedulePush(moduleKey: string): void {
  const existing = pushTimers.get(moduleKey);
  if (existing) clearTimeout(existing);
  pushTimers.set(moduleKey, setTimeout(() => {
    pushTimers.delete(moduleKey);
    pushModule(moduleKey).catch((err) => {
      const def = MODULE_BY_KEY.get(moduleKey);
      surfaceSyncError(def?.label || moduleKey, err);
    });
  }, PUSH_DEBOUNCE_MS));
}

export function notifyStorageWrite(key: string, opts?: { skipCloudPush?: boolean }): void {
  if (opts?.skipCloudPush || isApplyingRemoteSnapshotNow() || typeof window === 'undefined') return;
  if (SKIP_KEYS.has(key)) return;
  const moduleKey = KEY_TO_MODULE.get(key);
  if (!moduleKey) return;
  let raw: string | null = null;
  try { raw = localStorage.getItem(key); } catch { return; }
  const hash = hashString(raw ?? '');
  if (lastLocalHash.get(key) === hash) return;
  lastLocalHash.set(key, hash);
  schedulePush(moduleKey);
}

// ─── Offline queue flush ────────────────────────────────────────────────────

export async function flushRealtimeQueue(): Promise<{ successCount: number; failedCount: number }> {
  if (flushing) return { successCount: 0, failedCount: 0 };
  if (!navigator.onLine) return { successCount: 0, failedCount: 0 };
  const queue = getQueue();
  if (queue.length === 0) return { successCount: 0, failedCount: 0 };

  flushing = true;
  const schoolId = getActiveSchoolId();
  const remaining: QueueOp[] = [];
  let successCount = 0;
  let failedCount = 0;
  let lastError: any = null;

  for (const op of queue) {
    const def = MODULE_BY_KEY.get(op.moduleKey);
    if (!def) continue;
    const path = def.collectionPath(schoolId);
    try {
      const ref = doc(db, ...(path as [string, ...string[]]), op.docId);
      if (op.action === 'delete') {
        await deleteDoc(ref);
        moduleHashes(op.moduleKey).delete(op.docId);
      } else if (op.payload) {
        await setDoc(ref, { ...op.payload, updatedAt: serverTimestamp(), lastSyncedAt: new Date().toISOString() }, { merge: true });
        moduleHashes(op.moduleKey).set(op.docId, hashPayload(op.payload));
      }
      successCount++;
    } catch (err) {
      failedCount++;
      lastError = err;
      remaining.push(op);
    }
  }

  saveQueue(remaining);
  persistMetaSoon();
  flushing = false;

  if (failedCount > 0) {
    const def = MODULE_BY_KEY.get(queue[0]?.moduleKey || '');
    surfaceSyncError(def?.label || 'Offline queue', lastError);
  }
  return { successCount, failedCount };
}

export async function pushAllModules(): Promise<void> {
  if (pushingAll || isApplyingRemoteSnapshotNow()) return;
  pushingAll = true;
  try {
    for (const def of MODULES) {
      try {
        await pushModule(def.key);
      } catch (err) {
        surfaceSyncError(def.label, err);
      }
    }
    await flushRealtimeQueue();
  } finally {
    pushingAll = false;
  }
}

// ─── Pull (cloud → local) ───────────────────────────────────────────────────

function mergeRecords(def: SyncModuleDef, local: RecordsMap, cloud: RecordsMap): RecordsMap {
  const result: RecordsMap = new Map();
  const hashes = moduleHashes(def.key);

  cloud.forEach((cloudRec, docId) => {
    const localRec = local.get(docId);
    if (localRec) {
      const localHash = hashPayload(toCloudPayload(def, localRec));
      const localIsNewer = recordUpdatedAtMs(localRec) > recordUpdatedAtMs(cloudRec);
      const localUnpushed = hashes.get(docId) !== localHash;
      if (localIsNewer && localUnpushed) {
        result.set(docId, localRec);
        return;
      }
    }
    result.set(docId, cloudRec);
  });

  local.forEach((localRec, docId) => {
    if (cloud.has(docId)) return;
    if (def.pullMerge === 'union') {
      result.set(docId, localRec);
      return;
    }
    // Keep local-only records that were never successfully pushed (new or
    // offline-queued work). Previously-synced records missing from the
    // cloud were deleted remotely — drop them (cloud-authoritative).
    if (!hashes.has(docId)) result.set(docId, localRec);
  });

  return result;
}

function attachModuleListener(def: SyncModuleDef): void {
  const schoolId = getActiveSchoolId();
  const path = def.collectionPath(schoolId);
  let colRef: ReturnType<typeof collection>;
  try {
    colRef = collection(db, ...(path as [string, ...string[]]));
  } catch (err) {
    surfaceSyncError(def.label, err);
    return;
  }

  const markReady = () => {
    readyModules.add(def.key);
    if (!listenersReady && readyModules.size >= MODULES.length) {
      listenersReady = true;
      readyWaiters.splice(0).forEach((fn) => {
        try { fn(); } catch { /* ignore */ }
      });
    }
  };

  const unsub = onSnapshot(
    colRef,
    (snap) => {
      // Whole callback is guarded: a Firestore/offline error here must
      // never crash the React tree.
      try {
        markReady();
        // Ignore echoes of our own writes.
        if (snap.metadata.hasPendingWrites) return;
        // Safety: an empty cloud snapshot must never wipe local data.
        if (snap.docs.length === 0) return;

        const cloud: RecordsMap = new Map();
        snap.docs.forEach((d) => cloud.set(d.id, d.data() as Record<string, any>));

        // Cheap content-hash gate: if this snapshot is byte-identical to
        // the last one we processed for this module, skip the merge,
        // the localStorage write, and all events completely. This is what
        // breaks the onSnapshot ↔ persistentStore echo loop.
        const cloudHash = hashString(
          stableStringify(
            Array.from(cloud.entries())
              .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
              .map(([id, r]) => [id, localizeRecord(r)]),
          ),
        );
        if (lastCloudSnapshotHash.get(def.key) === cloudHash) return;
        lastCloudSnapshotHash.set(def.key, cloudHash);

        const local = gatherModule(def);
        const merged = mergeRecords(def, local, cloud);

        // Skip the write when the merge result matches local state.
        const mergedHash = hashString(stableStringify(Array.from(merged.entries()).map(([id, r]) => [id, localizeRecord(r)])));
        const localHash = hashString(stableStringify(Array.from(local.entries()).map(([id, r]) => [id, localizeRecord(r)])));
        if (mergedHash === localHash) {
          // Still align pushed hashes with cloud state.
          const hashes = moduleHashes(def.key);
          cloud.forEach((_rec, docId) => {
            const localRec = local.get(docId);
            if (localRec) hashes.set(docId, hashPayload(toCloudPayload(def, localRec)));
          });
          persistMetaSoon();
          return;
        }

        // Re-entrancy guard: while applying remote data, every cloud-push
        // entry point (storage interception, persistentStore notify,
        // cross-tab storage events) is suppressed — and stays suppressed
        // for a short cooldown so async notify paths that resolve after
        // this synchronous block cannot re-trigger a push.
        isApplyingRemoteSnapshot = true;
        try {
          if (def.writeLocal) def.writeLocal(merged);
          else defaultWriteLocal(def, merged);
        } catch (err) {
          console.error(`[realtimeSync] Failed to write ${def.label} pull to localStorage:`, err);
        } finally {
          isApplyingRemoteSnapshot = false;
          remoteApplyUntil = Date.now() + REMOTE_APPLY_COOLDOWN_MS;
        }

        // Align pushed hashes with the representation now stored locally so
        // the next push sweep doesn't re-upload identical records.
        const after = gatherModule(def);
        const hashes = moduleHashes(def.key);
        cloud.forEach((_rec, docId) => {
          const localRec = after.get(docId);
          if (localRec) hashes.set(docId, hashPayload(toCloudPayload(def, localRec)));
        });
        persistMetaSoon();

        dispatchModuleEvents(def);
      } catch (err) {
        surfaceSyncError(def.label, err);
      }
    },
    (err) => {
      try {
        surfaceSyncError(def.label, err);
        markReady();
      } catch { /* ignore */ }
    },
  );
  listeners.push(unsub);
}

// ─── Pending count (for the top-bar badge) ──────────────────────────────────

function readQueueLength(key: string): number {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return 0;
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.length : 0;
  } catch {
    return 0;
  }
}

export function getRealtimePendingCount(): number {
  return (
    readQueueLength(QUEUE_KEY) +
    readQueueLength('munyaka_offline_pending_mutations') +
    readQueueLength('jamlyan_firestore_sync_queue_v1') +
    readQueueLength('jamlyan_granular_firestore_sync_queue_v3') +
    readQueueLength('munyaka_pending_sync')
  );
}

// ─── Boot / lifecycle ───────────────────────────────────────────────────────

function installStorageInterception(): void {
  Storage.prototype.setItem = function (key: string, value: string) {
    nativeSetItem.call(this, key, value);
    try {
      if (!isApplyingRemoteSnapshotNow() && this === localStorage) notifyStorageWrite(key);
    } catch { /* ignore */ }
  };
  Storage.prototype.removeItem = function (key: string) {
    nativeRemoveItem.call(this, key);
    try {
      if (!isApplyingRemoteSnapshotNow() && this === localStorage) notifyStorageWrite(key);
    } catch { /* ignore */ }
  };
}

export function initRealtimeSync(): void {
  if (started || startScheduled || typeof window === 'undefined') return;
  // Defer until after first paint: attaching 27 listeners and running the
  // initial sweep synchronously in main.tsx blocks React mounting and can
  // freeze the main thread (grey screen). The UI renders first; the engine
  // starts ~500ms later, after authentication has settled.
  startScheduled = true;
  setTimeout(() => {
    startScheduled = false;
    try {
      startRealtimeSyncNow();
    } catch (err) {
      console.error('[realtimeSync] Failed to start:', err);
    }
  }, START_DELAY_MS);
}

function startRealtimeSyncNow(): void {
  if (started || typeof window === 'undefined') return;
  started = true;

  try {
    loadMeta();
  } catch { /* ignore */ }

  try {
    installStorageInterception();
  } catch (err) {
    console.error('[realtimeSync] Failed to install storage interception:', err);
  }

  // Seed local hashes so unchanged keys don't trigger redundant pushes.
  try {
    for (const key of KEY_TO_MODULE.keys()) {
      const raw = localStorage.getItem(key);
      if (raw !== null) lastLocalHash.set(key, hashString(raw));
    }
  } catch { /* ignore */ }

  // Attach cloud listeners for every module (all roles share the same
  // school/tenant paths).
  for (const def of MODULES) {
    try {
      attachModuleListener(def);
    } catch (err) {
      surfaceSyncError(def.label, err);
    }
  }

  // Flush anything queued from a previous offline session.
  flushRealtimeQueue().catch(() => { /* surfaced via badge/toast */ });

  // Initial push sweep (hash-diffed, so only unsynced records upload).
  // Wait for the first cloud snapshot so a fresh device never pushes stale
  // local copies over newer cloud data before the pull has landed.
  const runInitialSweep = () => {
    pushAllModules().catch(() => { /* surfaced via badge/toast */ });
  };
  if (listenersReady) {
    setTimeout(runInitialSweep, 1500);
  } else {
    readyWaiters.push(runInitialSweep);
    setTimeout(runInitialSweep, 8000); // fallback if listeners never fire
  }

  // Reconnect / foreground flush triggers.
  const handleOnline = () => {
    flushRealtimeQueue().catch(() => { /* ignore */ });
    pushAllModules().catch(() => { /* ignore */ });
  };
  const handleVisible = () => {
    if (document.visibilityState === 'visible') {
      flushRealtimeQueue().catch(() => { /* ignore */ });
    }
  };
  const handleStorageEvent = (e: StorageEvent) => {
    if (e.key && !isApplyingRemoteSnapshotNow()) notifyStorageWrite(e.key);
  };
  window.addEventListener('online', handleOnline);
  window.addEventListener('focus', handleVisible);
  document.addEventListener('visibilitychange', handleVisible);
  window.addEventListener('storage', handleStorageEvent);
}

export function ensureRealtimeSync(): void {
  try {
    if (!started) {
      initRealtimeSync();
      return;
    }
    if (isApplyingRemoteSnapshotNow()) return;
    flushRealtimeQueue().catch(() => { /* ignore */ });
    pushAllModules().catch(() => { /* ignore */ });
  } catch { /* best-effort: sync must never break login */ }
}

export function stopRealtimeSync(): void {
  listeners.forEach((unsub) => {
    try { unsub(); } catch { /* ignore */ }
  });
  listeners.length = 0;
  pushTimers.forEach((t) => clearTimeout(t));
  pushTimers.clear();
  if (queueEventTimer) clearTimeout(queueEventTimer);
  queueEventTimer = null;
  listenersReady = false;
  readyModules.clear();
  readyWaiters.length = 0;
  lastCloudSnapshotHash.clear();
  isApplyingRemoteSnapshot = false;
  remoteApplyUntil = 0;
  pushingAll = false;
  started = false;
}
