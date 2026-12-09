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

export function exportAllData(): string {
  const backup: Record<string, any> = {};
  for (const key of Object.values(STORAGE_KEYS)) {
    const val = localStorage.getItem(key);
    if (val) {
      try {
        backup[key] = JSON.parse(val);
      } catch {
        backup[key] = val;
      }
    }
  }
  return JSON.stringify(backup, null, 2);
}

export function parseAndImportBackup(jsonStr: string): { success: boolean; keysRestored: string[]; errors: string[] } {
  const keysRestored: string[] = [];
  const errors: string[] = [];
  try {
    const data = JSON.parse(jsonStr);
    if (typeof data !== 'object' || !data) {
      return { success: false, keysRestored: [], errors: ['Invalid backup format'] };
    }
    for (const [k, v] of Object.entries(data)) {
      try {
        localStorage.setItem(k, typeof v === 'string' ? v : JSON.stringify(v));
        keysRestored.push(k);
      } catch (err: any) {
        errors.push(`Failed to restore ${k}: ${err?.message || err}`);
      }
    }
    notifyDataChanged();
    return { success: true, keysRestored, errors };
  } catch (err: any) {
    return { success: false, keysRestored: [], errors: [err?.message || 'Failed to parse JSON backup'] };
  }
}

export function downloadDatabaseBackup(): void {
  const json = exportAllData();
  const blob = new Blob([json], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `munyaka_backup_${new Date().toISOString().slice(0, 10)}.json`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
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
