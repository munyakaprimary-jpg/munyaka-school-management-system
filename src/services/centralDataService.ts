import { readStorage, writeStorage } from '@/services/persistentStore';
import { STORAGE_KEYS } from '@/constants/storageKeys';
import { generateLearnerId, formatLearnerDoc, deduplicateLearnersById as dedupeLearnersById } from '@/services/learnerService';
import { mergeStoredLearners } from '@/utils/learnerStorageMerge';
import { deleteEntity } from '@/services/cascadeDelete';
import { normalizeStaffCredential, normalizeStaffList, normalizeStaffSubjectLabels, resolveStaffAccessCode } from '@/utils/staffCanonicalUtils';
import { withDerivedAllocations } from '@/utils/staffAllocationRules';
import { stampStaffDirty } from '@/services/incrementalSyncEngine';

export { STORAGE_KEYS };

export const CentralDataService = {
  getLearners: (): any[] => {
    try {
      // Unified merge across all learner storage keys (deduped + normalized)
      return mergeStoredLearners();
    } catch {
      return [];
    }
  },

  saveLearners: (learners: any[]): boolean => {
    const UNIFIED_STORAGE_KEY = 'munyaka_learners_v2';
    const normalized = dedupeLearnersById(
      (learners || []).map((l) => ({
        ...l,
        id: l?.id ? String(l.id) : generateLearnerId(),
      }))
    );
    try {
      localStorage.setItem(UNIFIED_STORAGE_KEY, JSON.stringify(normalized));
      localStorage.setItem('school_learners_data', JSON.stringify(normalized));
      localStorage.setItem('munyaka_learners', JSON.stringify(normalized));
      localStorage.setItem('munyaka_students', JSON.stringify(normalized));
    } catch (err) {
      console.error('[CentralDataService] Failed to save learners:', err);
    }
    window.dispatchEvent(new Event('students-updated'));
    window.dispatchEvent(new Event('learners-updated'));
    window.dispatchEvent(new Event('learners_updated'));
    window.dispatchEvent(new Event('munyaka:data-changed'));
    return true;
  },

  getStudents: () => CentralDataService.getLearners(),
  saveStudents: (learners: any[]) => CentralDataService.saveLearners(learners),

  getStaff: (): any[] => {
    const res = readStorage<any[]>('munyaka_staff_db', []);
    // DISABLED: No automatic seeding from initialSeedData. Empty state stays as [].
    // Normalize on load: accessCode is the ONLY credential (legacy password migrated + stripped).
    // Allocation rules are the source of truth; flat fields are derived so
    // TeacherDashboard/Timetable/mark-entry always see consistent values.
    return normalizeStaffList(res || []).map((s: any) => withDerivedAllocations(s));
  },

  saveStaff: (staffList: any[]): boolean => {
    // Normalize on save: never persist a stale separate `password` field.
    // Rules win when present; legacy flat fields are synthesized into rules.
    const normalized = normalizeStaffList(staffList || []).map((s: any) => withDerivedAllocations(s));
    writeStorage(STORAGE_KEYS.STAFF, normalized);
    writeStorage('munyaka_staff_directory', normalized);
    writeStorage('munyaka_master_staff_list', normalized);
    window.dispatchEvent(new Event('staff-changed'));
    window.dispatchEvent(new Event('munyaka:staff-directory-changed'));
    window.dispatchEvent(new Event('munyaka:data-changed'));
    return true;
  },

  addStaff: (record: any): any => {
    const staff = CentralDataService.getStaff();
    const id = record.id || `staff_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
    const staffId = record.staffId || record.staff_id || `MUN-${Math.floor(1000 + Math.random() * 9000)}`;
    // Single canonical credential: accessCode only (legacy password migrated in)
    const accessCode = resolveStaffAccessCode(record) || 'MUN-2345';
    const joined = record.joined || record.joinedDate || new Date().toISOString().slice(0, 10);
    const name = record.name || record.full_name || 'New Staff';
    const role = record.role || 'Subject Teacher';
    const status = record.status || 'Pre-Registered';

    // Stamp updatedAt + mark dirty so the next Staff Directory sync
    // pushes ONLY this new record (incremental sync).
    const newRecord = stampStaffDirty(normalizeStaffSubjectLabels(normalizeStaffCredential({
      ...record,
      id,
      name,
      full_name: name,
      role,
      status,
      staffId,
      accessCode,
      joined,
    })));

    staff.push(newRecord);
    CentralDataService.saveStaff(staff);
    return newRecord;
  },

  updateStaff: (id: string, updates: any): void => {
    const staff = CentralDataService.getStaff();
    const index = staff.findIndex(s => s.id === id);
    if (index !== -1) {
      // Normalize the merged record: accessCode only, stale password stripped.
      // Preserve the existing credential if the update carries none.
      const merged = normalizeStaffSubjectLabels(normalizeStaffCredential({ ...staff[index], ...updates }));
      if (!resolveStaffAccessCode(merged)) {
        const existingCode = resolveStaffAccessCode(staff[index]);
        if (existingCode) merged.accessCode = existingCode;
      }
      // Stamp updatedAt + mark dirty so the next Staff Directory sync
      // pushes ONLY this changed record (incremental sync).
      staff[index] = stampStaffDirty(merged);
      CentralDataService.saveStaff(staff);
    }
  },

  deleteStaff: (id: string): void => {
    try {
      const staff = CentralDataService.getStaff();
      const target = staff.find((s: any) => s.id === id || s.nationalId === id || s.email === id || s.tscNumber === id || s.staffId === id);

      // Unified cascading delete: tombstones every alias, scrubs
      // attendance/check-in lists + allocations, queues the 4-segment
      // Firestore delete, cleans hashes, fires reactive events. The
      // detailed local cleanup below then removes the remaining
      // auth-store mirrors exactly as before.
      void deleteEntity('staff', id, { record: target, mirrorCollections: ['users'], includeTopLevel: true });
      
      // Filter out from main staff list
      const filtered = staff.filter((s: any) => s.id !== id && s.nationalId !== id && s.email !== id && s.tscNumber !== id && s.staffId !== id);
      CentralDataService.saveStaff(filtered);

      // Also clean up from all possible localStorage keys related to staff
      const staffStorageKeys = [
        'munyaka_staff',
        'munyaka_staff_members',
        'munyaka_staff_master',
        'munyaka_users',
        'munyaka_system_users',
        'staff_registry_data'
      ];

      staffStorageKeys.forEach(key => {
        try {
          const raw = localStorage.getItem(key);
          if (raw) {
            const parsed = JSON.parse(raw);
            if (Array.isArray(parsed)) {
              const cleaned = parsed.filter((s: any) =>
                s.id !== id &&
                s.nationalId !== id &&
                s.email !== id &&
                s.tscNumber !== id &&
                s.staffId !== id &&
                (!target || (s.id !== target.id && s.email !== target.email))
              );
              localStorage.setItem(key, JSON.stringify(cleaned));
            }
          }
        } catch (e) {
          console.error(`Error cleaning staff key ${key}:`, e);
        }
      });

      // Also check sessionStorage
      try {
        const sessKeys = Object.keys(sessionStorage);
        sessKeys.forEach(key => {
          if (key.includes('staff') || key.includes('user')) {
            const raw = sessionStorage.getItem(key);
            if (raw) {
              const parsed = JSON.parse(raw);
              if (Array.isArray(parsed)) {
                const cleaned = parsed.filter((s: any) =>
                  s.id !== id && s.nationalId !== id && s.email !== id && s.tscNumber !== id && s.staffId !== id
                );
                sessionStorage.setItem(key, JSON.stringify(cleaned));
              }
            }
          }
        });
      } catch (e) {
        console.error('Error cleaning session storage for staff:', e);
      }

      window.dispatchEvent(new Event('munyaka_staff_updated'));
      window.dispatchEvent(new Event('munyaka:data-changed'));
    } catch (err) {
      console.error('[CentralDataService] deleteStaff error:', err);
    }
  },

  clearStaff: (): void => {
    CentralDataService.saveStaff([]);
  },

  getAttendance: (): any[] => readStorage<any[]>('munyaka_attendance_records', []),
  saveAttendance: (records: any[]): boolean => {
    writeStorage('munyaka_attendance_records', records);
    return true;
  },

  getFees: (): any[] => readStorage<any[]>('munyaka_fees_records', []),
  saveFees: (records: any[]): boolean => {
    writeStorage('munyaka_fees_records', records);
    return true;
  },

  getTransactions: () => CentralDataService.getFees(),
  saveTransactions: (records: any[]) => CentralDataService.saveFees(records),

  getData: <T>(key: string, fallback: T): T => readStorage<T>(key, fallback),
  setData: <T>(key: string, value: T): void => { writeStorage<T>(key, value); },

  getFullStateDump: (): any => {
    const allKeys: Record<string, any> = {};
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (key && (key.startsWith('munyaka_') || key.startsWith('school_') || key.startsWith('exam_') || key.startsWith('fee'))) {
          try {
            allKeys[key] = JSON.parse(localStorage.getItem(key) || 'null');
          } catch {
            allKeys[key] = localStorage.getItem(key);
          }
        }
      }
    } catch {}
    return {
      ...allKeys,
      students: CentralDataService.getLearners(),
      staff: CentralDataService.getStaff(),
    };
  },

  importCentralData: async (snapshotData: any): Promise<boolean> => {
    try {
      const data = typeof snapshotData === 'string' ? JSON.parse(snapshotData) : snapshotData;
      if (!data || typeof data !== 'object') return false;
      if (data.students) CentralDataService.saveLearners(data.students);
      if (data.staff) CentralDataService.saveStaff(data.staff);
      window.dispatchEvent(new Event('munyaka:data-changed'));
      return true;
    } catch {
      return false;
    }
  },

  generateFullSnapshot: async () => {
    return JSON.stringify(CentralDataService.getFullStateDump(), null, 2);
  },

  exportCentralData: (): any => {
    return CentralDataService.getFullStateDump();
  },

  isTermLocked: (termKey: string): boolean => {
    const locked = readStorage<Record<string, boolean>>('munyaka_locked_terms_map', {});
    if (locked[termKey]) return true;
    const legacy = readStorage<string[]>('munyaka_archived_terms', []);
    return legacy.includes(termKey);
  },

  getMarks: (examId?: string): any => {
    const records = readStorage<any>(STORAGE_KEYS.MARKS, {});
    if (examId) return records[examId] || {};
    return records;
  },

  saveMarks: (records: any): void => {
    writeStorage(STORAGE_KEYS.MARKS, records);
  },

  restoreSnapshot: async (snapshot: string) => {
    return await CentralDataService.importCentralData(snapshot);
  },

  initializeAndHydrate: async (): Promise<void> => {},
  persistAndSyncMutation: async (): Promise<void> => {}
};

export const getLearners = CentralDataService.getLearners;
export const saveLearners = CentralDataService.saveLearners;
export const getStudents = CentralDataService.getStudents;
export const saveStudents = CentralDataService.saveStudents;
export const getStaff = CentralDataService.getStaff;
export const saveStaff = CentralDataService.saveStaff;

export default CentralDataService;
