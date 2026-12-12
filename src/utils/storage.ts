// ─────────────────────────────────────────────────────────────────────────────
// Central LocalStorage Management Utility
// ─────────────────────────────────────────────────────────────────────────────

import { Learner } from '@/types/learners';

export const CURRENT_SCHEMA_VERSION = 'persistent-storage-v1';

export const STORAGE_KEYS = {
  LEARNERS: 'munyaka_app_learners_v1',
  STUDENTS: 'munyaka_app_learners_v1',
  STUDENTS_LEGACY: 'munyaka_learners_legacy',
  MASTER_LEARNERS: 'munyaka_master_learner_list',
  STAFF: 'munyaka_staff',
  STAFF_PREREG: 'munyaka_staff_prereg',
  CENTRAL_DB: 'munyaka_central_db',
  SETTINGS: 'munyaka_system_settings',
  USER_SETTINGS: 'munyaka_system_settings_v3',
  PAYMENT_RECORDS: 'munyaka_fees_records',
  TRANSACTIONS: 'munyaka_transactions',
  CBC_LEARNING_AREAS: 'munyaka_learning_areas',
  SUBSCRIPTIONS: 'munyaka_subscriptions',
  BILLING_SETTINGS: 'munyaka_billing_settings',
  ATTENDANCE: 'munyaka_attendance_records',
  GRADES: 'munyaka_grades',
  EXAM_TYPES: 'munyaka_exam_types',
  ASSESSMENT_SCORES: 'munyaka_assessment_scores',
  LIBRARY_BOOKS: 'munyaka_library_books',
  ICT_ASSETS: 'munyaka_ict_assets',
  HYDRATION_DONE: 'munyaka_hydration_done',
  SCHEMA_VERSION: 'munyaka_schema_version',
} as const;

export interface Student extends Learner {
  [key: string]: any;
}

export type LearnerRecord = Student;

export interface StaffRecord {
  id: string;
  name: string;
  accessCode: string;
  role?: string;
  [key: string]: any;
}

export interface PaymentRecord {
  id: string;
  studentId?: string;
  studentName?: string;
  amount?: number;
  paid?: number;
  total?: number;
  method?: string;
  ref?: string;
  category?: string;
  date?: string;
  status?: string;
  [key: string]: unknown;
}

export interface UserSettings {
  general?: {
    schoolName?: string;
    motto?: string;
    postalAddress?: string;
    phone?: string;
    email?: string;
    location?: string;
    maintenanceMode?: boolean;
  };
  academic?: {
    activeYear?: string;
    activeTerm?: string;
    termStartDate?: string;
    termEndDate?: string;
  };
  [key: string]: unknown;
}

export interface Subscription {
  id: string;
  plan?: string;
  status?: string;
  startDate?: string;
  endDate?: string;
  amount?: number;
  [key: string]: unknown;
}

export interface LearningAreaCluster {
  id: string;
  name: string;
  description?: string;
  learningAreas: Array<{
    id: string;
    name: string;
    type: 'Core' | 'Elective';
    periodsPerWeek?: number;
    description?: string;
  }>;
}

export interface HydrationReport {
  hydrated: boolean;
  schemaVersion: string;
  keys: string[];
  restoredFromSeed: string[];
}

export function generateId(prefix: string = 'id'): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export function notifyDataChanged(key?: string): void {
  if (typeof window === 'undefined') return;
  try {
    // Same-tab notification only. Do NOT dispatch a synthetic `storage`
    // event: the native `storage` event already fires in OTHER tabs when
    // localStorage changes, and a synthetic one here hits every listener
    // in this tab (full-store scans in SchoolContext, learner merges in
    // LearnerContext/AdminDashboard, …) — the main-thread storm behind
    // the post-login dashboard freeze. Listeners that need same-tab
    // updates subscribe to `munyaka:data-changed` (see persistentStore).
    window.dispatchEvent(new CustomEvent('munyaka:data-changed', { detail: { key } }));
    window.dispatchEvent(new CustomEvent('munyaka:learners-updated', { detail: { key } }));
  } catch {
    /* no-op */
  }
}

export function isHydrated(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEYS.HYDRATION_DONE) === 'true';
  } catch {
    return false;
  }
}

export function lsRead<T = any>(key: string, fallback: T): T {
  try {
    const item = localStorage.getItem(key);
    return item ? JSON.parse(item) : fallback;
  } catch {
    return fallback;
  }
}

export function lsSet<T = any>(key: string, val: T): void {
  try {
    localStorage.setItem(key, JSON.stringify(val));
    notifyDataChanged(key);
  } catch (err) {
    console.error(`[storage.ts] lsSet error for ${key}:`, err);
  }
}

export function readStorage<T = any>(key: string, fallback: T): T {
  return lsRead(key, fallback);
}

export function writeStorage<T = any>(key: string, val: T): void {
  lsSet(key, val);
}

export function getLocalStorage<T = any>(key: string, fallback: T): T {
  return lsRead(key, fallback);
}

export function hydrateAllStores(): HydrationReport {
  const report: HydrationReport = {
    hydrated: false,
    schemaVersion: CURRENT_SCHEMA_VERSION,
    keys: [],
    restoredFromSeed: [],
  };

  try {
    // Collect from all legacy keys if primary is empty
    let existingRaw = localStorage.getItem('munyaka_app_learners_v1');
    if (!existingRaw || existingRaw === '[]') {
      const fallbackRaw = localStorage.getItem('school_learners_data') || localStorage.getItem('munyaka_learners') || localStorage.getItem('munyaka_students');
      if (fallbackRaw && fallbackRaw !== '[]') {
        localStorage.setItem('munyaka_app_learners_v1', fallbackRaw);
      }
    }
    report.keys.push('munyaka_app_learners_v1');

    localStorage.setItem(STORAGE_KEYS.HYDRATION_DONE, 'true');
    localStorage.setItem(STORAGE_KEYS.SCHEMA_VERSION, CURRENT_SCHEMA_VERSION);
    report.hydrated = true;
  } catch (err) {
    console.error('[storage.ts] hydrateAllStores error:', err);
  }

  return report;
}

export function normalizeStaffAccessCode(code: string | undefined | null, index: number = 0): string {
  if (!code || typeof code !== 'string') {
    const defaultNum = 1001 + index;
    return `MUN-${String(defaultNum).padStart(4, '0')}`;
  }

  const trimmed = code.trim().toUpperCase();
  const munMatch = trimmed.match(/^MUN[-_]?(\d+)$/);
  if (munMatch) {
    const digits = munMatch[1];
    return `MUN-${digits.padStart(4, '0')}`;
  }

  const digitsOnly = trimmed.replace(/\D/g, '');
  if (digitsOnly.length > 0) {
    return `MUN-${digitsOnly.slice(-4).padStart(4, '0')}`;
  }

  const fallbackNum = 1001 + index;
  return `MUN-${String(fallbackNum).padStart(4, '0')}`;
}

/**
 * Retrieve learners strictly from munyaka_app_learners_v1 with exact schema fields.
 * Filters out any blank or unnamed learner records. Returns [] if empty.
 */
export function getLearners(): Learner[] {
  try {
    const keys = ['munyaka_learners_directory', 'munyaka_app_learners_v1', 'school_learners_data', 'munyaka_learners', 'munyaka_students'];
    let allRaw: any[] = [];
    const seenIds = new Set<string>();
    const seenAdmins = new Set<string>();

    for (const key of keys) {
      try {
        const raw = localStorage.getItem(key);
        if (!raw) continue;
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          for (const l of parsed) {
            if (!l) continue;
            const name = String(l.fullName || l.name || l.studentName || '').trim();
            if (!name) continue;
            if (name.toLowerCase() === 'unregistered learner' || name.toLowerCase() === 'unregistered name' || name.toLowerCase() === 'unnamed learner') continue;
            const id = String(l.id || l._id || '');
            const adm = String(l.admissionNo || l.admNo || l.admissionNumber || '');
            
            // Deduplicate by ID or Admission Number
            if (id && seenIds.has(id)) continue;
            if (adm && seenAdmins.has(adm)) continue;
            
            if (id) seenIds.add(id);
            if (adm) seenAdmins.add(adm);
            
            allRaw.push(l);
          }
        }
      } catch (err) {
        console.error(`[storage.ts] Error reading key ${key}:`, err);
      }
    }

    const cleaned = allRaw.map((l: any) => ({
      ...l,
      id: l.id || l._id || l.admissionNo || l.admissionNumber || `learner_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      admissionNo: l.admissionNo || l.admNo || l.admissionNumber || '',
      admissionNumber: l.admissionNumber || l.admissionNo || l.admNo || '',
      fullName: l.fullName || l.name || l.studentName || `${l.firstName || ''} ${l.lastName || ''}`.trim() || '',
      name: l.name || l.fullName || l.studentName || '',
      grade: l.grade || l.gradeLevel || 'Grade 4',
      gradeLevel: l.gradeLevel || l.grade || 'Grade 4',
      stream: l.stream || 'Blue',
      guardian: l.guardian || l.parentName || l.parentGuardian || '—',
      parentName: l.parentName || l.parentGuardian || l.guardian || '—',
      phone: l.phone || l.phoneNumber || '+254',
      phoneNumber: l.phoneNumber || l.phone || '+254',
      location: l.location || 'Eldoret',
    })).filter((l: any) => {
      const fn = String(l.fullName || l.name || '').trim().toLowerCase();
      return fn && fn !== 'unregistered learner' && fn !== 'unregistered name' && fn !== 'unnamed learner';
    });

    return cleaned;
  } catch (e) {
    console.error('[storage.ts] getLearners error:', e);
    return [];
  }
}

/**
 * Save learners strictly into munyaka_app_learners_v1 without overwriting or reverting.
 */
export function saveLearners(learners: Learner[]): void {
  try {
    const clean = learners.filter((l: any) => {
      if (!l) return false;
      const fn = String(l.fullName || l.name || '').trim();
      if (!fn) return false;
      const lower = fn.toLowerCase();
      return lower !== 'unnamed learner' && lower !== 'unnamed student' && lower !== 'unnamed' && lower !== 'unknown learner';
    });
    localStorage.setItem('munyaka_app_learners_v1', JSON.stringify(clean));
    notifyDataChanged('munyaka_app_learners_v1');
  } catch (err) {
    console.error('[storage.ts] Error saving learners:', err);
  }
}

export function getStoredLearners(): Learner[] {
  return getLearners();
}

export function setStoredLearners(learners: Learner[]): void {
  saveLearners(learners);
}

export function getStudents(): Learner[] {
  return getLearners();
}

export function setStudents(students: Learner[]): boolean {
  try {
    saveLearners(students);
    return true;
  } catch {
    return false;
  }
}

export function createStudent(input: Omit<Learner, 'id'> & { id?: string }): Learner {
  const newStudent: Learner = {
    id: input.id ?? `learner_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    admissionNo: input.admissionNo || '',
    fullName: input.fullName || 'Unnamed Student',
    grade: input.grade || 'Grade 4',
    stream: input.stream || 'Blue',
    gender: input.gender || 'Not Specified',
    guardianName: input.guardianName || input.guardian || '—',
    guardianPhone: input.guardianPhone || input.phone || '+254',
  };
  const current = getLearners();
  saveLearners([newStudent, ...current]);
  return newStudent;
}

export function updateStudent(id: string, patch: Partial<Learner>): Learner | null {
  const list = getLearners();
  const idx = list.findIndex((s) => s.id === id);
  if (idx === -1) return null;
  const updated: Learner = { ...list[idx], ...patch, id };
  const next = [...list];
  next[idx] = updated;
  saveLearners(next);
  return updated;
}

export function deleteStudent(id: string): boolean {
  const list = getLearners();
  const next = list.filter(s => s.id !== id);
  saveLearners(next);
  return true;
}

export function getStoredStaff(): StaffRecord[] {
  return lsRead<StaffRecord[]>(STORAGE_KEYS.STAFF, []);
}

export function getLearningAreas(): LearningAreaCluster[] {
  return lsRead<LearningAreaCluster[]>(STORAGE_KEYS.CBC_LEARNING_AREAS, []);
}

export function setLearningAreas(clusters: LearningAreaCluster[]): void {
  lsSet(STORAGE_KEYS.CBC_LEARNING_AREAS, clusters);
}

export function createLearningArea(clusterId: string, area: { name: string; type: 'Core' | 'Elective'; periodsPerWeek?: number; description?: string }): any {
  const clusters = getLearningAreas();
  const cluster = clusters.find(c => c.id === clusterId);
  if (!cluster) return null;
  const newArea = { id: `area_${Date.now()}`, ...area };
  cluster.learningAreas = cluster.learningAreas || [];
  cluster.learningAreas.push(newArea);
  setLearningAreas(clusters);
  return newArea;
}

export function updateLearningArea(clusterId: string, areaId: string, patch: any): any {
  const clusters = getLearningAreas();
  const cluster = clusters.find(c => c.id === clusterId);
  if (!cluster || !cluster.learningAreas) return null;
  const idx = cluster.learningAreas.findIndex(a => a.id === areaId);
  if (idx === -1) return null;
  const updated = { ...cluster.learningAreas[idx], ...patch, id: areaId };
  cluster.learningAreas[idx] = updated;
  setLearningAreas(clusters);
  return updated;
}

export function deleteLearningArea(clusterId: string, areaId: string): boolean {
  const clusters = getLearningAreas();
  const cluster = clusters.find(c => c.id === clusterId);
  if (!cluster || !cluster.learningAreas) return false;
  cluster.learningAreas = cluster.learningAreas.filter(a => a.id !== areaId);
  setLearningAreas(clusters);
  return true;
}

export function getPaymentRecords(): PaymentRecord[] {
  return lsRead<PaymentRecord[]>(STORAGE_KEYS.PAYMENT_RECORDS, []);
}

export function setPaymentRecords(records: PaymentRecord[]): void {
  lsSet(STORAGE_KEYS.PAYMENT_RECORDS, records);
}

export function createPaymentRecord(record: PaymentRecord): PaymentRecord {
  const list = getPaymentRecords();
  const newRecord = { ...record, id: record.id || `pay_${Date.now()}` };
  setPaymentRecords([newRecord, ...list]);
  return newRecord;
}

export function updatePaymentRecord(id: string, patch: Partial<PaymentRecord>): PaymentRecord | null {
  const list = getPaymentRecords();
  const idx = list.findIndex(p => p.id === id);
  if (idx === -1) return null;
  const updated = { ...list[idx], ...patch, id };
  list[idx] = updated;
  setPaymentRecords(list);
  return updated;
}

export function deletePaymentRecord(id: string): boolean {
  try {
    const list = getPaymentRecords();
    const next = list.filter((p: any) => p.id !== id);
    setPaymentRecords(next);
    return true;
  } catch {
    return false;
  }
}

export function getTransactions(): any[] {
  return lsRead<any[]>(STORAGE_KEYS.TRANSACTIONS, []);
}

export function setTransactions(txs: any[]): void {
  lsSet(STORAGE_KEYS.TRANSACTIONS, txs);
}

export function getUserSettings(): UserSettings {
  return lsRead<UserSettings>(STORAGE_KEYS.USER_SETTINGS, {});
}

export function setUserSettings(settings: UserSettings): void {
  lsSet(STORAGE_KEYS.USER_SETTINGS, settings);
}

export function getSubscriptions(): Subscription[] {
  return lsRead<Subscription[]>(STORAGE_KEYS.SUBSCRIPTIONS, []);
}

export function setSubscriptions(subs: Subscription[]): void {
  lsSet(STORAGE_KEYS.SUBSCRIPTIONS, subs);
}

export function createSubscription(sub: Subscription): Subscription {
  const list = getSubscriptions();
  const newSub = { ...sub, id: sub.id || `sub_${Date.now()}` };
  setSubscriptions([newSub, ...list]);
  return newSub;
}

export function updateSubscription(id: string, patch: Partial<Subscription>): Subscription | null {
  const list = getSubscriptions();
  const idx = list.findIndex(s => s.id === id);
  if (idx === -1) return null;
  const updated = { ...list[idx], ...patch, id };
  list[idx] = updated;
  setSubscriptions(list);
  return updated;
}

export function deleteSubscription(id: string): boolean {
  try {
    const list = getSubscriptions();
    const next = list.filter((s: any) => s.id !== id);
    setSubscriptions(next);
    return true;
  } catch {
    return false;
  }
}

// ─── Full Database Backup (Database & Backups) ──────────────────────────────
//
// A full backup captures EVERY active app store — not just the primary
// STORAGE_KEYS above. The app keeps several standalone stores outside that
// list, and a backup that misses them silently loses data on restore:
//
//   • Standalone learners master collection — `munyaka_learners` (the
//     unified persistence store in learnersStore.ts) plus every learner
//     mirror key the app still reads (`munyaka_learners_directory`,
//     `munyaka_learners_v2`, `school_learners_data`, `munyaka_students`,
//     `munyaka_master_learner_list`, `munyaka_master_learners`,
//     `munyaka_learners_db`, `munyaka_app_learners_v1`, …).
//   • Staff check-ins / staff attendance — the unified arrays
//     (`munyaka_staff_attendance`, `munyaka_teacher_attendance`,
//     `munyaka_teacher_checkins`, `munyaka_staff_checkins`,
//     `munyaka_checkins`) AND the per-person / per-date keys the live
//     Staff Attendance Register + Attendance Monitor read:
//     `munyaka_staff_attendance_<userId>`, `munyaka_checkin_<YYYYMMDD>_<slug>`,
//     `munyaka_master_staff_register_<date>` (captured by prefix scan).
//   • `munyaka_central_db` — the central DB envelope (learners / staff /
//     settings / attendance / checkIns).
//   • Sync metadata — `deletedTombstones` (the unified tombstone registry
//     under `munyaka_deleted_tombstones_v1`, plus the legacy staff
//     tombstones + deleted learner ids it folds in), `lastSyncedHashes`
//     (`munyaka_last_synced_hashes_v1`), the dirty queue, purged-tombstone
//     markers and the pending-sync outbox. Without these, a restore would
//     resurrect deleted records and re-push every record to Firestore.
//
// The file is a versioned envelope:
//
//   {
//     backupType: 'munyaka_full_backup',
//     version: 2,
//     exportedAt, school,
//     manifest: { note, totalKeys, totalRecords, collections: {key: count} },
//     data: { <storageKey>: <parsed value>, ... }
//   }
//
// `data` holds the raw per-key payloads so the file stays a drop-in
// localStorage snapshot. Import also accepts the legacy flat format
// (bare `{ key: value }` maps, including the double-encoded files the old
// Settings handler produced) and the master-export envelopes
// (`{ data: {...} }` / `{ state: {...} }`).
//
// Deliberately EXCLUDED from backups (transient / device-local state that
// must never travel between devices):
//   • session & auth keys (`munyaka_session`, `munyaka_auth_state`, …) —
//     restoring another device's session would hijack the login;
//   • rolling pre-operation snapshots (`munyaka_backup_*`) — they are
//     themselves backups, and including them bloats the file;
//   • presence/heartbeat + UI-ephemeral keys (media presets, idle timers).
//
// Import safeguards (anti-wipe, mirroring persistentStore):
//   • an empty payload (`[]` / `{}` / `null`) never overwrites non-empty
//     local data for a protected key;
//   • tombstone registries are MERGED (union) with the local ones — a
//     restore can never un-delete a record deleted on this device;
//   • session keys in a backup file are skipped, never written.

/** Envelope marker written into every full backup file. */
export const BACKUP_TYPE = 'munyaka_full_backup';
export const BACKUP_VERSION = 2;

/** Unified tombstone registry key (see deletedTombstones.ts). */
export const DELETED_TOMBSTONES_KEY = 'munyaka_deleted_tombstones_v1';
/** Legacy staff tombstones (see staffTombstones.ts). */
export const DELETED_STAFF_TOMBSTONES_KEY = 'deletedStaffTombstones';
/** Legacy deleted-learner ids (folded into the unified registry on read). */
export const LEGACY_DELETED_LEARNER_IDS_KEY = 'deleted_learner_ids';
/** Per-record sync fingerprints (see incrementalSyncEngine.ts). */
export const LAST_SYNCED_HASHES_KEY = 'munyaka_last_synced_hashes_v1';
export const DIRTY_QUEUE_KEY = 'munyaka_dirty_queue_v1';
export const PURGED_TOMBSTONES_KEY = 'munyaka_purged_staff_tombstones_v1';

/**
 * Every standalone store a full backup must capture, beyond the primary
 * STORAGE_KEYS. Grouped by domain; keys that don't exist on this device
 * are simply skipped at export time.
 */
export const BACKUP_EXTRA_KEYS: readonly string[] = [
  // ── Standalone learners master collection + mirrors ──
  'munyaka_learners', // unified learners persistence store (learnersStore.ts)
  'munyaka_learners_directory',
  'munyaka_learners_v2',
  'munyaka_learners_db',
  'munyaka_learners_legacy',
  'munyaka_master_learners',
  'munyaka_master_learner_list',
  'school_learners_data',
  'munyaka_students',
  'munyaka_students_master',
  'school_learners_master',
  'cached_learners',
  'learners',
  'students',
  'school_students',
  // ── Staff mirrors / registry variants ──
  'munyaka_staff_directory',
  'munyaka_staff_registry',
  'munyaka_staff_v2',
  'munyaka_staff_db',
  'munyaka_staff_master',
  'munyaka_staff_master_v2',
  'munyaka_master_staff_list',
  'munyaka_staff_members',
  'munyaka_staff_backup',
  'munyaka_user_accounts',
  'munyaka_users',
  'munyaka_system_users',
  'cloud_users',
  'staff_registry',
  'staff_list',
  'staff',
  'teachers',
  // ── Staff check-ins / staff attendance (unified arrays) ──
  'munyaka_staff_attendance',
  'munyaka_teacher_attendance',
  'munyaka_teacher_checkins',
  'munyaka_staff_checkins',
  'munyaka_checkins',
  // ── Central DB envelope ──
  'munyaka_central_db',
  'munyaka_master_state',
  // ── Sync metadata: tombstones + fingerprints + queues ──
  DELETED_TOMBSTONES_KEY,
  DELETED_STAFF_TOMBSTONES_KEY,
  LEGACY_DELETED_LEARNER_IDS_KEY,
  LAST_SYNCED_HASHES_KEY,
  DIRTY_QUEUE_KEY,
  PURGED_TOMBSTONES_KEY,
  'munyaka_pending_sync',
  'munyaka_sync_queue',
  'munyaka_last_sync',
  // ── Fees / finance mirrors ──
  'munyaka_fee_structures',
  'munyaka_fee_structures_db',
  'munyaka_fees',
  'munyaka_payments',
  'munyaka_fee_transactions',
  'munyaka_fee_payments_db',
  'munyaka_student_fees',
  'munyaka_payment_records',
  'fee_records',
  'payments',
  // ── Assessments / exams / marks ──
  'munyaka_assessment_results',
  'munyaka_marks',
  'munyaka_marks_records',
  'all_set_exams',
  'assessments',
  'question_bank',
  'munyaka_exams',
  'exams',
  'marked_student_submissions',
  'assessment_submissions',
  'student_submissions',
  'munyaka_completed_assessments',
  'munyaka_report_cards',
  'report_cards',
  // ── Attendance mirrors (learner roll-call) ──
  'munyaka_attendance',
  'attendance_records',
  'student_attendance',
  'attendance',
  'daily_roll_call',
  'roll_call_records',
  'munyaka_roll_call',
  'school_attendance_v1',
  'roll_call',
  'school_attendance_logs',
  // ── Grades / streams / learning areas ──
  'grades',
  'configured_streams',
  'munyaka_streams',
  'streams',
  'munyaka_flat_learning_areas_v2',
  'learning_areas',
  'cbc_learning_areas',
  'munyaka_cbc_learning_area_clusters',
  // ── Timetable ──
  'school-timetable-data',
  'school-timetable-grades',
  'munyaka_timetable',
  // ── Library / ICT / science / store ──
  'munyaka_library_inventory',
  'munyaka_library_circulation',
  'munyaka_library_loans',
  'school_library_inventory_v1',
  'school_library_logs_v1',
  'munyaka_ict_logs',
  'munyaka_ict_lab',
  'munyaka_science_lab',
  'munyaka_science_lab_inventory',
  'munyaka_store',
  'munyaka_store_items',
  'store_inventory',
  'munyaka_inventory',
  // ── Communications / events / notices ──
  'munyaka_notices',
  'munyaka_notices_v2',
  'munyaka_notices_board',
  'munyaka_events',
  'munyaka_events_v2',
  'munyaka_communications',
  'communications',
  'announcements',
  // ── Promotions / transfers / archive ──
  'munyaka_promotions',
  'promotion_history',
  'learner_promotions',
  'munyaka_transferred_archive',
  'munyaka_transferred_learners',
  // ── Settings mirrors ──
  'munyaka_settings',
  'munyaka_school_profile',
  'school_profile',
  'munyaka_security_settings',
  'munyaka_rbac_matrix',
  'munyaka_app_theme',
  'munyaka_active_term',
  'munyaka_term_locked',
  'munyaka_term_locks',
  'munyaka_idle_auto_logout_minutes',
  'munyaka_login_quote',
  'munyaka_login_quote_config',
  'munyaka_login_quote_settings',
  // ── Games / canteen / visitors / discipline ──
  'munyaka_games_v1',
  'munyaka:games:meta',
  'munyaka_canteen',
  'canteen_records',
  'munyaka_visitors',
  'visitor_logs',
  'munyaka_discipline',
  'discipline_records',
  'munyaka_behavior_records',
  // ── Tasks / portfolio / misc active stores ──
  'munyaka_tasks',
  'munyaka_portfolio_artifacts',
  'munyaka_class_assignments',
  'munyaka_campuses',
  'munyaka_tenants',
  'munyaka_lab_reservations',
  'munyaka_network_devices',
  'munyaka_system_devices',
  'munyaka_device_id',
];

/**
 * Dynamic key prefixes captured by scan at export time — per-person and
 * per-date stores whose full key names are only known at runtime:
 *   • `munyaka_staff_attendance_<userId>`   — personal check-in history
 *   • `munyaka_checkin_<YYYYMMDD>_<slug>`   — granular check-in records
 *   • `munyaka_master_staff_register_<date>`— daily master staff register
 *   • `munyaka_attendance_v2_<grade>_<stream>_<date>` — class registers
 *   • `munyaka_attendance_records_<grade>_<stream>_<date>` — class registers
 */
export const BACKUP_DYNAMIC_PREFIXES: readonly string[] = [
  'munyaka_staff_attendance_',
  'munyaka_checkin_',
  'munyaka_master_staff_register_',
  'munyaka_attendance_v2_',
  'munyaka_attendance_records_',
];

/**
 * Keys that must NEVER be written to a backup file or restored from one:
 * live sessions, presence heartbeats and other device-local ephemera.
 */
const BACKUP_EXCLUDED_KEYS: ReadonlySet<string> = new Set([
  'munyaka_session',
  'munyaka_admin_session',
  'munyaka_owner_session',
  'munyaka_auth_state',
  'munyaka_current_auth_role',
  'munyaka_current_user',
  'munyaka_auth_user',
  'munyaka_current_staff',
  'munyaka_user',
  'munyaka_auth',
  'munyaka_presence',
  'munyaka_heartbeat',
  'munyaka_media_presets',
]);

/** Rolling pre-operation snapshots are backups themselves — never nested. */
function isBackupExcludedKey(key: string): boolean {
  if (BACKUP_EXCLUDED_KEYS.has(key)) return true;
  if (key.startsWith('munyaka_backup_') || key.startsWith('munyaka_backup_index_')) return true;
  return false;
}

/**
 * Keys whose empty payload must never overwrite non-empty local data on
 * import (mirrors PROTECTED_STORAGE_KEYS in dataBackup.ts, plus the
 * standalone learners master store and the central DB).
 */
const BACKUP_PROTECTED_KEYS: ReadonlySet<string> = new Set([
  'school_learners_data',
  'munyaka_learners',
  'munyaka_learners_directory',
  'munyaka_learners_v2',
  'munyaka_app_learners_v1',
  'munyaka_master_learner_list',
  'munyaka_master_learners',
  'munyaka_students',
  'munyaka_transferred_archive',
  'munyaka_transferred_learners',
  'munyaka_grades',
  'grades',
  'configured_streams',
  'munyaka_staff',
  'munyaka_staff_directory',
  'munyaka_staff_registry',
  'munyaka_system_settings',
  'munyaka_system_settings_v3',
  'school_profile',
  'munyaka_school_profile',
  'munyaka_central_db',
  'munyaka_fees_records',
  'munyaka_transactions',
  'munyaka_attendance_records',
  'munyaka_staff_attendance',
  'munyaka_teacher_attendance',
  'munyaka_learning_areas',
  'munyaka_exam_types',
  'munyaka_assessment_scores',
  'munyaka_assessment_results',
  'munyaka_library_books',
  'munyaka_ict_assets',
  'munyaka_subscriptions',
]);

export interface BackupManifest {
  /** Human-readable explanation of what the file contains. */
  note: string;
  /** Number of storage keys captured in `data`. */
  totalKeys: number;
  /** Total record count across all collections. */
  totalRecords: number;
  /** Record count per storage key/collection. */
  collections: Record<string, number>;
  /** Explicit key list + dynamic prefixes captured (for audit). */
  capturedKeys: string[];
  capturedPrefixes: string[];
  /** Keys present in the backup file but skipped on import (sessions). */
  excludedKeys: string[];
}

export interface FullBackupEnvelope {
  backupType: typeof BACKUP_TYPE;
  version: number;
  exportedAt: string;
  school: string;
  manifest: BackupManifest;
  data: Record<string, any>;
}

export interface BackupImportResult {
  success: boolean;
  keysRestored: string[];
  /** Keys skipped by the anti-wipe guard (empty payload vs non-empty local). */
  keysSkippedEmpty: string[];
  /** Session/ephemeral keys present in the file but never written. */
  keysSkippedExcluded: string[];
  errors: string[];
  /** Record counts per restored collection (from the file's manifest). */
  manifest?: BackupManifest;
}

/** Record count for one stored value (array length / object entries). */
function countBackupRecords(key: string, value: any): number {
  if (value === null || value === undefined) return 0;
  if (Array.isArray(value)) return value.length;
  if (typeof value === 'object') {
    // Tombstone registry: count every tombstoned id across collections.
    if (key === DELETED_TOMBSTONES_KEY || key === 'deletedTombstones') {
      let total = 0;
      for (const bucket of Object.values(value as Record<string, any>)) {
        if (bucket && typeof bucket === 'object' && !Array.isArray(bucket)) {
          total += Object.keys(bucket).length;
        }
      }
      return total;
    }
    // Central DB envelope: learners + staff + attendance + checkIns arrays.
    if (key === 'munyaka_central_db') {
      let total = 0;
      for (const field of ['learners', 'staff', 'attendance', 'checkIns']) {
        const v = (value as Record<string, any>)[field];
        if (Array.isArray(v)) total += v.length;
      }
      return total;
    }
    return Object.keys(value).length;
  }
  return 1;
}

/** True when a parsed payload carries no records ([] / {} / null / ''). */
function isEmptyBackupValue(value: any): boolean {
  if (value === null || value === undefined || value === '') return true;
  if (Array.isArray(value)) return value.length === 0;
  if (typeof value === 'object') return Object.keys(value).length === 0;
  return false;
}

/**
 * Collect every active app store from localStorage into a plain
 * `{ key: parsedValue }` map. Explicit keys first, then a prefix scan for
 * the per-person/per-date stores. Session/snapshot keys are excluded.
 */
export function collectBackupData(): Record<string, any> {
  const data: Record<string, any> = {};
  if (typeof localStorage === 'undefined') return data;

  const capture = (key: string) => {
    if (key in data || isBackupExcludedKey(key)) return;
    let raw: string | null = null;
    try {
      raw = localStorage.getItem(key);
    } catch {
      return;
    }
    if (raw === null) return;
    try {
      data[key] = JSON.parse(raw);
    } catch {
      data[key] = raw;
    }
  };

  for (const key of Object.values(STORAGE_KEYS)) capture(key);
  for (const key of BACKUP_EXTRA_KEYS) capture(key);

  // Dynamic per-person / per-date stores (staff check-ins, master
  // registers, per-class attendance registers).
  try {
    const allKeys: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k) allKeys.push(k);
    }
    for (const key of allKeys) {
      if (BACKUP_DYNAMIC_PREFIXES.some((p) => key.startsWith(p))) capture(key);
    }
  } catch {
    /* prefix scan is best-effort — explicit keys above still captured */
  }

  // Friendly alias so the tombstone registry is discoverable in the file
  // under the name the sync engines use (`deletedTombstones`), alongside
  // its canonical storage key.
  if (DELETED_TOMBSTONES_KEY in data && !('deletedTombstones' in data)) {
    data['deletedTombstones'] = data[DELETED_TOMBSTONES_KEY];
  }

  return data;
}

/** Build the manifest/summary for a collected backup payload. */
export function buildBackupManifest(data: Record<string, any>): BackupManifest {
  const collections: Record<string, number> = {};
  let totalRecords = 0;
  for (const [key, value] of Object.entries(data)) {
    if (key === 'deletedTombstones') continue; // alias — counted under its canonical key
    const count = countBackupRecords(key, value);
    collections[key] = count;
    totalRecords += count;
  }
  return {
    note:
      'Full Munyaka school-data backup. Contains every active local store: ' +
      'learners (incl. the standalone munyaka_learners master collection), staff, ' +
      'staff check-ins / staff attendance, fees & transactions, attendance, grades, ' +
      'learning areas, exams, marks & assessment results, library, ICT assets, ' +
      'timetable, notices/events, subscriptions, settings, munyaka_central_db, ' +
      'deletedTombstones and sync metadata (lastSyncedHashes, dirty queue, pending sync). ' +
      'This file exports SCHOOL DATA only — it does not contain application source code.',
    totalKeys: Object.keys(collections).length,
    totalRecords,
    collections,
    capturedKeys: Object.keys(collections),
    capturedPrefixes: [...BACKUP_DYNAMIC_PREFIXES],
    excludedKeys: [...BACKUP_EXCLUDED_KEYS],
  };
}

/** Build the full backup envelope (manifest + data) without serializing. */
export function buildFullBackup(): FullBackupEnvelope {
  const data = collectBackupData();
  return {
    backupType: BACKUP_TYPE,
    version: BACKUP_VERSION,
    exportedAt: new Date().toISOString(),
    school: 'Munyaka Primary and Junior School',
    manifest: buildBackupManifest(data),
    data,
  };
}

/**
 * Serialize a full backup to a JSON string. This is the single canonical
 * export used by every Database & Backups surface — callers must NOT
 * JSON.stringify the result again (that double-encodes the file).
 */
export function exportAllData(): string {
  return JSON.stringify(buildFullBackup(), null, 2);
}

/** Download a full backup JSON file (`munyaka_system_backup_<date>.json`). */
export function downloadDatabaseBackup(): void {
  const json = exportAllData();
  const blob = new Blob([json], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `munyaka_system_backup_${new Date().toISOString().slice(0, 10)}.json`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

// ─── Import helpers ─────────────────────────────────────────────────────────

/** Parse a stored localStorage value (returns null when absent/corrupt). */
function readStoredValue(key: string): any {
  try {
    const raw = localStorage.getItem(key);
    if (raw === null) return null;
    try {
      return JSON.parse(raw);
    } catch {
      return raw;
    }
  } catch {
    return null;
  }
}

/**
 * Merge two tombstone registries by union (case-insensitive canonical ids,
 * latest deletion timestamp wins). A restore must never un-delete a record
 * that was deleted on this device after the backup was taken.
 */
function mergeTombstoneRegistries(
  local: Record<string, Record<string, string>>,
  incoming: Record<string, Record<string, string>>,
): Record<string, Record<string, string>> {
  const merged: Record<string, Record<string, string>> = {};
  const canon = (v: unknown) => String(v ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
  const absorb = (registry: Record<string, Record<string, string>>) => {
    for (const [collection, bucket] of Object.entries(registry || {})) {
      if (!bucket || typeof bucket !== 'object' || Array.isArray(bucket)) continue;
      const target = (merged[collection] ||= {});
      for (const [id, at] of Object.entries(bucket)) {
        const cid = canon(id);
        if (!cid) continue;
        const stamp = typeof at === 'string' && at ? at : new Date().toISOString();
        if (!target[cid] || stamp > target[cid]) target[cid] = stamp;
      }
    }
  };
  absorb(local);
  absorb(incoming);
  return merged;
}

/** Union-merge two legacy staff-tombstone lists (identifier sets). */
function mergeStaffTombstoneLists(local: any[], incoming: any[]): any[] {
  const norm = (v: unknown) => String(v ?? '').trim().toLowerCase();
  const out: any[] = (Array.isArray(local) ? local : []).map((t) => ({ ...t }));
  for (const t of Array.isArray(incoming) ? incoming : []) {
    if (!t || typeof t !== 'object') continue;
    const tIds = new Set([...(t.ids || []), ...(t.emails || [])].map(norm).filter(Boolean));
    const idx = out.findIndex((e) =>
      [...(e.ids || []), ...(e.emails || [])].some((v: string) => tIds.has(norm(v))),
    );
    if (idx >= 0) {
      out[idx] = {
        ids: Array.from(new Set([...(out[idx].ids || []), ...(t.ids || [])])),
        emails: Array.from(new Set([...(out[idx].emails || []), ...(t.emails || [])])),
        deletedAt: t.deletedAt || out[idx].deletedAt,
      };
    } else {
      out.push(t);
    }
  }
  return out;
}

/**
 * Unwrap a parsed backup payload to its `{ key: value }` data map.
 * Accepts: the v2 envelope (`{ data, manifest }`), legacy master exports
 * (`{ state }` / `{ data }`), the old flat format, and double-encoded
 * files (a JSON string containing JSON) produced by the previous
 * Settings handler. Returns null when nothing usable is found.
 */
function unwrapBackupPayload(parsed: any): { data: Record<string, any>; manifest?: BackupManifest } | null {
  let current: any = parsed;
  // Double-encoded file: the whole payload is a JSON string.
  for (let depth = 0; depth < 3 && typeof current === 'string'; depth++) {
    try {
      current = JSON.parse(current);
    } catch {
      return null;
    }
  }
  if (!current || typeof current !== 'object' || Array.isArray(current)) return null;

  if (current.backupType === BACKUP_TYPE && current.data && typeof current.data === 'object') {
    return { data: current.data, manifest: current.manifest };
  }
  if (current.data && typeof current.data === 'object' && !Array.isArray(current.data)) {
    return { data: current.data, manifest: current.manifest };
  }
  if (current.state && typeof current.state === 'object' && !Array.isArray(current.state)) {
    return { data: current.state, manifest: current.manifest };
  }
  // Legacy flat format: the payload itself is the key→value map. Guard
  // against treating a single record as a backup.
  const keys = Object.keys(current);
  if (keys.length === 0) return null;
  return { data: current };
}

/**
 * Restore a backup JSON string into localStorage.
 *
 * Accepts the v2 envelope, legacy flat backups (incl. double-encoded
 * files) and master-export envelopes. Safeguards:
 *   • session/ephemeral keys are skipped, never written;
 *   • an empty payload never overwrites non-empty local data for a
 *     protected key (anti-wipe);
 *   • tombstone registries are union-merged with the local ones;
 *   • the `deletedTombstones` alias is folded into its canonical key.
 */
export function parseAndImportBackup(jsonStr: string): BackupImportResult {
  const keysRestored: string[] = [];
  const keysSkippedEmpty: string[] = [];
  const keysSkippedExcluded: string[] = [];
  const errors: string[] = [];

  let parsed: any;
  try {
    parsed = JSON.parse(jsonStr);
  } catch (err: any) {
    return {
      success: false,
      keysRestored,
      keysSkippedEmpty,
      keysSkippedExcluded,
      errors: [err?.message || 'Failed to parse JSON backup'],
    };
  }

  const unwrapped = unwrapBackupPayload(parsed);
  if (!unwrapped) {
    return {
      success: false,
      keysRestored,
      keysSkippedEmpty,
      keysSkippedExcluded,
      errors: ['Invalid backup format: no school data collections found in this file.'],
    };
  }

  const { data, manifest } = unwrapped;

  // Legacy friendly field names (old partial snapshots + the former
  // named-field DatabaseBackup shape) mapped onto their canonical
  // storage keys, so those files restore into the stores the app
  // actually reads instead of orphan keys.
  const LEGACY_FIELD_ALIASES: Record<string, string> = {
    learners: 'munyaka_learners',
    students: 'munyaka_students',
    staffPrereg: 'munyaka_staff_prereg',
    fees: 'munyaka_fees_records',
    feeStructures: 'munyaka_fee_structures',
    transactions: 'munyaka_transactions',
    attendance: 'munyaka_attendance_records',
    grades: 'munyaka_grades',
    examTypes: 'munyaka_exam_types',
    learningAreas: 'munyaka_learning_areas',
    assessmentScores: 'munyaka_assessment_scores',
    libraryBooks: 'munyaka_library_books',
    ictAssets: 'munyaka_ict_assets',
    notices: 'munyaka_notices',
    userSettings: 'munyaka_system_settings_v3',
    subscriptions: 'munyaka_subscriptions',
    billingSettings: 'munyaka_billing_settings',
    marks: 'munyaka_marks_records',
    timetable: 'school-timetable-data',
    termLocks: 'munyaka_term_locks',
    syncQueue: 'munyaka_sync_queue',
    settings: 'munyaka_system_settings_v3',
    exams: 'all_set_exams',
    library: 'munyaka_library_books',
  };

  // Fold the friendly alias into the canonical tombstone key (union),
  // and expand legacy field names onto their canonical keys (only when
  // the canonical key isn't already present in the file).
  const entries: Array<[string, any]> = [];
  for (const [k, v] of Object.entries(data)) {
    if (k === 'deletedTombstones') {
      entries.push([DELETED_TOMBSTONES_KEY, v]);
    } else {
      entries.push([k, v]);
    }
    const canonical = LEGACY_FIELD_ALIASES[k];
    if (canonical && !(canonical in data)) {
      entries.push([canonical, v]);
    }
  }

  for (const [key, value] of entries) {
    // Never restore live sessions or rolling snapshots from a file.
    if (isBackupExcludedKey(key)) {
      keysSkippedExcluded.push(key);
      continue;
    }
    try {
      // Tombstone registries: union-merge so a restore can never
      // un-delete a record deleted on this device. Reading the CURRENT
      // stored value each time means the canonical key and its
      // `deletedTombstones` alias accumulate instead of overwriting.
      if (key === DELETED_TOMBSTONES_KEY && value && typeof value === 'object' && !Array.isArray(value)) {
        const local = readStoredValue(DELETED_TOMBSTONES_KEY);
        const merged = mergeTombstoneRegistries(
          local && typeof local === 'object' && !Array.isArray(local) ? local : {},
          value,
        );
        localStorage.setItem(key, JSON.stringify(merged));
        if (!keysRestored.includes(key)) keysRestored.push(key);
        continue;
      }
      if (key === DELETED_STAFF_TOMBSTONES_KEY && Array.isArray(value)) {
        const local = readStoredValue(DELETED_STAFF_TOMBSTONES_KEY);
        const merged = mergeStaffTombstoneLists(Array.isArray(local) ? local : [], value);
        localStorage.setItem(key, JSON.stringify(merged));
        if (!keysRestored.includes(key)) keysRestored.push(key);
        continue;
      }

      // Anti-wipe guard: an empty payload never overwrites non-empty
      // local data for a protected key.
      if (BACKUP_PROTECTED_KEYS.has(key) && isEmptyBackupValue(value)) {
        const local = readStoredValue(key);
        if (!isEmptyBackupValue(local)) {
          keysSkippedEmpty.push(key);
          continue;
        }
      }

      localStorage.setItem(key, typeof value === 'string' ? value : JSON.stringify(value));
      keysRestored.push(key);
    } catch (err: any) {
      errors.push(`Failed to restore ${key}: ${err?.message || err}`);
    }
  }

  notifyDataChanged();
  return {
    success: errors.length === 0,
    keysRestored,
    keysSkippedEmpty,
    keysSkippedExcluded,
    errors,
    manifest,
  };
}

// ── Pending Sync Queue ──────────────────────────────────────────────────────
// Tracks offline/outbox items waiting to be flushed by the Sync button.
// The SyncButton badge reads from this same key.

export const PENDING_SYNC_KEY = 'munyaka_pending_sync';

export interface PendingSyncItem {
  id: string;
  type: 'learner' | 'staff' | 'attendance' | 'payment' | 'message' | 'assessment' | 'fees' | 'library';
  action: 'create' | 'update' | 'delete';
  title?: string;
  subtitle?: string;
  payload: Record<string, any>;
  createdAt: string;
}

export function getPendingSyncItems(): PendingSyncItem[] {
  return lsRead<PendingSyncItem[]>(PENDING_SYNC_KEY, []);
}

export function addPendingSyncItem(item: Omit<PendingSyncItem, 'createdAt'>): PendingSyncItem {
  const queue = getPendingSyncItems();
  const next: PendingSyncItem = { ...item, createdAt: new Date().toISOString() };
  
  // Deduplicate by id AND type/payload identifiers to prevent duplicates
  const existingIdx = queue.findIndex((q) => {
    if (q.id === next.id && q.type === next.type) return true;
    if (q.type === 'staff' && next.type === 'staff') {
      const qTsc = String(q.payload?.tscNumber || q.payload?.nationalId || '').trim();
      const nTsc = String(next.payload?.tscNumber || next.payload?.nationalId || '').trim();
      const qEmail = String(q.payload?.email || '').trim().toLowerCase();
      const nEmail = String(next.payload?.email || '').trim().toLowerCase();
      if (qTsc && nTsc && qTsc === nTsc) return true;
      if (qEmail && nEmail && qEmail === nEmail) return true;
    }
    if (q.type === 'learner' && next.type === 'learner') {
      const qAdm = String(q.payload?.admissionNumber || q.payload?.admNo || '').trim();
      const nAdm = String(next.payload?.admissionNumber || next.payload?.admNo || '').trim();
      if (qAdm && nAdm && qAdm === nAdm) return true;
    }
    return false;
  });

  if (existingIdx !== -1) {
    queue[existingIdx] = next;
  } else {
    queue.push(next);
  }
  lsSet(PENDING_SYNC_KEY, queue);
  return next;
}

export function removePendingSyncItem(id: string): void {
  const queue = getPendingSyncItems();
  const next = queue.filter((q) => q.id !== id);
  lsSet(PENDING_SYNC_KEY, next);
}

export function clearPendingSyncQueue(): void {
  lsSet(PENDING_SYNC_KEY, []);
}
