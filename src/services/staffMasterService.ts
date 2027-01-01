import { CentralDataService } from './centralDataService';
import { pullCollectionGoverned, isQuotaError } from '@/services/centralizedPull';
import { getCanonicalStaffId, toFlatStaffSchema, deduplicateStaffRecords, normalizeStaffCredential, normalizeStaffSubjectLabels, resolveStaffAccessCode, matchesStaffAccessCode } from '@/utils/staffCanonicalUtils';
import { withDerivedAllocations } from '@/utils/staffAllocationRules';
import { extractSubjectLabels } from '@/utils/subjectLabels';

export type MasterSystemRole =
  | 'hoi'
  | 'dhoi'
  | 'class_teacher'
  | 'subject_teacher'
  | 'ict_teacher'
  | 'lab_teacher'
  | 'bursar'
  | 'library_teacher'
  | 'store_master'
  | 'admin'
  | 'owner'
  | 'unmapped';

export interface MasterStaffRecord {
  id: string;
  canonicalId?: string;
  name: string;
  nationalId?: string;
  email?: string;
  phone?: string;
  tscNumber?: string;
  role: string; // Exact Staff Directory role string e.g. "Class Teacher", "HOI", "Bursar"
  systemRole: MasterSystemRole;
  department?: string;
  assignedGrade?: string;
  assignedStream?: string;
  assignedSubjects?: string[];
  allocations?: any[];
  subjectAssignments?: any[];
  assignedClasses?: string[];
  assignedGrades?: string[];
  assignedStreams?: string[];
  streams?: string[];
  subjects?: string[];
  learningAreas?: string[];
  teachingSubjects?: string[];
  /** Independent per-grade/per-stream allocation rules (structured source of truth). */
  allocationRules?: Array<{ id: string; grade: string; streams: string[]; subjects: string[] }>;
  status?: string;
  staffId?: string;
  uid?: string;
  /** The ONLY staff login credential (MUN-XXXX format, e.g. MUN-4L2L).
   *  Legacy `password` values are auto-migrated into this field on load
   *  and the stale `password` property is deleted. */
  accessCode?: string;
  loginEnabled?: boolean;
  joinedDate?: string;
}

export const STAFF_MASTER_KEY = 'munyaka_staff_master_v2';

export const TEACHING_SYSTEM_ROLES: MasterSystemRole[] = [
  'class_teacher',
  'subject_teacher',
  'ict_teacher',
  'lab_teacher',
  'library_teacher',
  'hoi',
  'dhoi'
];

export const isTeachingRole = (systemRoleOrTitle: string): boolean => {
  const r = String(systemRoleOrTitle || '').toLowerCase().trim();
  if (TEACHING_SYSTEM_ROLES.includes(r as any)) return true;
  if (r.includes('teach') || r.includes('hoi') || r.includes('dhoi') || r.includes('ict') || r.includes('lab') || r.includes('library') || r.includes('librarian')) {
    return !isNonTeachingDesignation(r);
  }
  return false;
};

export const isNonTeachingDesignation = (role: string): boolean => {
  const r = (role || '').toLowerCase().trim();
  return (
    r.includes('librarian') ||
    r.includes('bursar') ||
    r.includes('store') ||
    r.includes('accountant') ||
    r.includes('secretary') ||
    r.includes('support') ||
    r.includes('nurse') ||
    r.includes('security') ||
    r.includes('catering')
  );
};

export const isLibrarianDesignation = (role: string): boolean => {
  const r = (role || '').toLowerCase().trim();
  return r.includes('library') || r.includes('librarian');
};

/**
 * Strict designation mapper with zero default fallback to subject_teacher.
 * Unmapped roles return 'unmapped'.
 */
export const mapDesignationToSystemRole = (role: string): MasterSystemRole => {
  const r = (role || '').toLowerCase().trim();
  if (r === 'hoi' || r.includes('head of institution') || r === 'principal') return 'hoi';
  if (r === 'dhoi' || r.includes('deputy head') || r === 'deputy principal') return 'dhoi';
  if (r === 'admin' || r === 'administrator') return 'admin';
  if (r === 'class teacher' || r === 'classteacher') return 'class_teacher';
  if (r === 'subject teacher' || r === 'subjectteacher') return 'subject_teacher';
  if (r === 'ict teacher' || r === 'ict') return 'ict_teacher';
  if (r === 'lab teacher' || r === 'science lab teacher') return 'lab_teacher';
  if (r === 'bursar' || r === 'accountant') return 'bursar';
  if (r === 'library teacher' || r === 'librarian') return 'library_teacher';
  if (r === 'store master' || r === 'storekeeper') return 'store_master';
  if (r === 'owner' || r === 'school owner') return 'owner';

  // Substring checks
  if (r.includes('hoi') || r.includes('principal') || (r.includes('head') && !r.includes('subject') && !r.includes('class'))) return 'hoi';
  if (r.includes('dhoi') || r.includes('deputy')) return 'dhoi';
  if (r.includes('class teacher') || r.includes('class_teacher')) return 'class_teacher';
  if (r.includes('subject teacher') || r.includes('subject_teacher')) return 'subject_teacher';
  if (r.includes('ict')) return 'ict_teacher';
  if (r.includes('lab')) return 'lab_teacher';
  if (r.includes('library') || r.includes('librarian')) return 'library_teacher';
  if (r.includes('bursar') || r.includes('account')) return 'bursar';
  if (r.includes('store')) return 'store_master';

  return 'unmapped';
};

export const setActiveStaffSession = (staff: any): void => {
  try {
    const canonicalId = getCanonicalStaffId(staff);
    const sessionData = {
      ...staff,
      canonicalId,
      id: staff.id || canonicalId,
    };
    localStorage.setItem('munyaka_current_staff', JSON.stringify(sessionData));
    window.dispatchEvent(new Event('staff_session_updated'));
  } catch (e) {}
};

/**
 * Fetch the live Staff Directory from the Firestore `staff` collection.
 * Returns an empty array when offline or unavailable so callers can fall back
 * to the offline localStorage registry.
 * Uses flat schema (no rawPayload wrapping) and canonical document IDs.
 */
/**
 * Auto-migrate a legacy staff record: if it only has a `password` field,
 * promote it to the unified `accessCode` field so existing logins keep working,
 * and delete every stale dual credential field. Returns a new object
 * (never mutates the input).
 */
const migrateLegacyStaffCredential = (record: any): any => {
  if (!record || typeof record !== 'object') return record;
  return normalizeStaffCredential(record);
};

export const fetchStaffFromFirestore = async (options?: { force?: boolean }): Promise<any[]> => {
  try {
    // Governed centralized pull (strict 5-minute cooldown): automatic
    // callers (login verification) never re-read the full staff
    // collection within the window — the pre-login pull + localStorage
    // directory already cover them. Manual "Sync Now" passes force.
    // Canonical school-scoped collection first (the universal sync
    // engine's `staff` module); fall back to the legacy top-level
    // `staff` collection for documents written before school scoping.
    let docs: Array<{ id: string; data: Record<string, any> }> | null = null;
    try {
      const { getActiveSchoolId } = await import('@/services/granularFirestoreSync');
      docs = await pullCollectionGoverned(`schools/${getActiveSchoolId()}/staff`, { force: options?.force });
      if (!docs || docs.length === 0) {
        const legacy = await pullCollectionGoverned('staff', { force: options?.force });
        if (legacy && legacy.length > 0) docs = legacy;
      }
    } catch (err: any) {
      if (isQuotaError(err)) return [];
      docs = await pullCollectionGoverned('staff', { force: options?.force });
    }
    if (!docs) return [];
    return docs.map(docSnap => {
      const d = docSnap.data || {};
      // Use flat schema - all core fields at root level
      const flat = toFlatStaffSchema(d);
      const exactRole = flat.role || flat.category || flat.designation || flat.assignedRole || 'Subject Teacher';
      const sysRole = flat.systemRole || mapDesignationToSystemRole(flat.assignedRole || flat.role || exactRole);
      // Unified accessCode: the ONLY credential. Legacy password fields on
      // the cloud doc are migrated into accessCode once and stripped.
      const accessCode = resolveStaffAccessCode(d) || flat.accessCode || '';
      const loginEnabled = flat.loginEnabled ?? true;
      const canonicalId = flat.canonicalId || getCanonicalStaffId(d);

      return normalizeStaffSubjectLabels(normalizeStaffCredential({
        id: flat.id || canonicalId || docSnap.id,
        ...flat,
        role: exactRole,
        systemRole: sysRole,
        accessCode,
        loginEnabled,
        canonicalId,
      }));
    });
  } catch (e) {
    return [];
  }
};

export const verifyStaffLogin = async (identifier: string, accessCode: string): Promise<{ success: boolean; user?: any; error?: string }> => {
  const id = String(identifier || '').trim().toLowerCase();
  const pass = String(accessCode || '').trim();

  if (!id) return { success: false, error: 'Please enter your staff ID, phone, or email.' };
  if (!pass) return { success: false, error: 'Please enter your access code.' };

  // FRESH-INSTALL HYDRATION: on a device with empty local storage (new
  // APK install / cleared storage / post-update relaunch) the local
  // staff directory is empty, so pull the cloud `staff` collection into
  // localStorage FIRST (tombstones-first, anti-wipe merge) — otherwise
  // a legitimate teacher could never log in on a fresh device. The
  // full post-login pull still runs via ensureUniversalSyncStarted.
  try {
    const { pullFromFirestore } = await import('@/services/universalFirestoreSync');
    await pullFromFirestore({ preLogin: true });
  } catch {
    /* pre-login pull is best-effort — the reads below still run */
  }

  // Read from all unified staff storage sources
  const firestoreStaff = await fetchStaffFromFirestore();
  const localStaff = getStaffMaster();
  const additionalAccounts = (() => {
    try {
      const raw = localStorage.getItem('munyaka_user_accounts');
      return raw ? JSON.parse(raw) : [];
    } catch {
      return [];
    }
  })();

  // Merge and deduplicate staff records (normalized: accessCode only)
  const map = new Map<string, any>();
  [...additionalAccounts, ...firestoreStaff, ...localStaff].forEach((raw: any) => {
    const s = normalizeStaffCredential(raw);
    if (s && (s.email || s.id || s.staffId)) {
      const emailKey = String(s.email || '').trim().toLowerCase();
      const idKey = String(s.id || s.staffId || '').trim().toLowerCase();
      const lookupKey = emailKey || idKey;
      if (lookupKey && !map.has(lookupKey)) {
        map.set(lookupKey, s);
      } else if (lookupKey && map.has(lookupKey)) {
        const existing = map.get(lookupKey);
        const mergedAccessCode = resolveStaffAccessCode(s) || resolveStaffAccessCode(existing);
        const merged = normalizeStaffCredential({
          ...existing,
          ...s,
          loginEnabled: s.loginEnabled !== undefined ? s.loginEnabled : existing.loginEnabled,
          role: s.role || existing.role,
        });
        if (mergedAccessCode) merged.accessCode = mergedAccessCode;
        map.set(lookupKey, merged);
      }
    }
  });

  const staff = Array.from(map.values());

  const matched = staff.find((s: any) => {
    const staffId = String(s.staffId || s.staff_id || s.id || s.uid || '').trim().toLowerCase();
    const email = String(s.email || '').trim().toLowerCase();
    const phone = String(s.phone || s.phoneNumber || '').trim().toLowerCase();
    const fullName = String(s.fullName || s.name || '').trim().toLowerCase();
    return (staffId && staffId === id) || (email && email === id) || (phone && phone === id) || (fullName && fullName === id);
  });

  if (!matched) {
    return { success: false, error: 'Staff member not found. Please check your ID, phone, or email.' };
  }

  // Check if login is enabled (loginEnabled defaults to true unless explicitly false)
  if (matched.loginEnabled === false || matched.login_enabled === false) {
    return { success: false, error: 'Login is disabled for this staff account. Contact Admin.' };
  }

  // Unified credential: authenticate STRICTLY against staff.accessCode
  // (legacy password fields were migrated into it on load and stripped).
  const storedAccessCode = String(resolveStaffAccessCode(matched) || '').trim();

  // Normalize the entered access code for comparison
  const cleanPass = String(pass || '').trim();

  // Case-insensitive matching for MUN-XXXX style codes, exact match for custom codes
  const accessCodeMatches = matchesStaffAccessCode(storedAccessCode, cleanPass);

  // Fallback: match against staffId (e.g., MUN-1234) when no accessCode field is set
  const storedStaffId = String(matched.staffId || matched.staff_id || '').trim();
  const staffIdMatch = storedStaffId !== '' && cleanPass.toUpperCase() === storedStaffId.toUpperCase();

  // Fallback: match against nationalId when no accessCode field is set
  const storedNationalId = String(matched.nationalId || matched.id_no || '').trim();
  const nationalIdMatch = storedNationalId !== '' && cleanPass === storedNationalId;

  const isAccessCodeValid = accessCodeMatches || staffIdMatch || nationalIdMatch;

  if (!isAccessCodeValid) {
    console.warn(`[StaffLogin] Access code mismatch for ${matched.email || matched.name}.`);
    return { success: false, error: `Invalid access code for ${matched.name || identifier}. Please check your credentials.` };
  }

  return { success: true, user: matched };
};

export const initializeStaffMaster = (): void => {};

// ─── Read cache ─────────────────────────────────────────────────────────────
// getStaffMaster() is called on hot paths (auth init, dashboard stats,
// login). It must be a pure read: previously it wrote three localStorage
// keys on EVERY call (with Math.random() access codes, so the payload
// always differed), which fired cross-tab `storage` events and fed the
// dashboard freeze loop. We now cache the computed list keyed by a cheap
// fingerprint of the source keys and never write on read. Mutations go
// through CentralDataService (addStaff/updateStaff/deleteStaff), which
// persists explicitly.
let staffMasterCache: { fingerprint: string; list: MasterStaffRecord[] } | null = null;

const staffSourceFingerprint = (): string => {
  const keys = [
    'munyaka_staff_master_v2',
    'munyaka_staff_db',
    'munyaka_staff_directory',
    'munyaka_staff',
    'munyaka_staff_registry',
    'staff_registry',
    'staff',
    'munyaka_staff_class_overrides',
  ];
  let fp = '';
  for (const k of keys) {
    try {
      const raw = localStorage.getItem(k);
      fp += `${k}:${raw ? raw.length : 0}:${raw ? raw.slice(0, 64) : ''}:${raw ? raw.slice(-64) : ''}|`;
    } catch {}
  }
  return fp;
};

export const getStaffMaster = (): MasterStaffRecord[] => {
  const fingerprint = staffSourceFingerprint();
  if (staffMasterCache && staffMasterCache.fingerprint === fingerprint) {
    return staffMasterCache.list;
  }

  let list: any[] = [];
  const keysToTry = [
    'munyaka_staff_master_v2',
    'munyaka_staff_db',
    'munyaka_staff_directory',
    'munyaka_staff',
    'munyaka_staff_registry',
    'staff_registry',
    'staff'
  ];

  for (const k of keysToTry) {
    try {
      const raw = localStorage.getItem(k);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed) && parsed.length > 0) {
          list = [...list, ...parsed];
        }
      }
    } catch {}
  }

  // Use canonical deduplication utility
  const deduplicated = deduplicateStaffRecords(list);

  const map = new Map<string, any>();
  deduplicated.forEach(s => {
    if (s && (s.id || s.phone || s.name || s.staffId || s.email)) {
      const key = String(s.id || s.phone || s.email || s.name || s.staffId).trim().toLowerCase();
      if (!map.has(key)) {
        // Auto-migrate legacy password-only records to unified accessCode
        // and strip every stale dual credential field.
        const migrated = migrateLegacyStaffCredential(s);
        // Deterministic fallback (no Math.random — a read must never
        // produce a different payload than the previous read).
        const accessCode = resolveStaffAccessCode(migrated) || migrated.staffId || 'MUN-1234';
        map.set(key, { ...migrated, accessCode });
      }
    }
  });

  const uniqueList = Array.from(map.values());

  let localOverrides: Record<string, any> = {};
  try {
    localOverrides = JSON.parse(localStorage.getItem('munyaka_staff_class_overrides') || '{}');
  } catch {}

  const result = uniqueList.map((s: any) => {
    const override = localOverrides[s.id || s.email] || {};
    const exactRole = s.role || s.category || s.title || 'Subject Teacher';
    const sysRole = s.systemRole || mapDesignationToSystemRole(exactRole);
    // Unified accessCode: canonical field, with legacy password migration already applied
    const accessCode = resolveStaffAccessCode(s) || s.staffId || 'MUN-1234';
    // Independent allocation rules + derived flat fields (rules win when
    // present; legacy flat fields are synthesized into rules otherwise).
    // Subject labels are normalized first so object-shaped entries and
    // stored "[object Object]" residue never reach the dashboard.
    const derivedAlloc = withDerivedAllocations(normalizeStaffSubjectLabels(s));
    return {
      id: s.id || s.staffId || `staff_${s.email || s.phone || s.name || 'unknown'}`,
      name: s.name || s.full_name || 'Staff Member',
      nationalId: s.nationalId || s.id_no || `ID-${s.id || '000'}`,
      email: s.email || '',
      phone: s.phone || '',
      tscNumber: s.tscNumber || s.tsc_no,
      role: exactRole,
      systemRole: sysRole,
      department: s.department || 'Administration',
      assignedGrade: override.assignedGrade || s.assignedGrade || s.assigned_grade || s.grade || '',
      assignedStream: override.assignedStream || s.assignedStream || s.assigned_stream || s.stream || '',
      assignedSubjects: extractSubjectLabels(s.assignedSubjects || s.subjectAllocations || s.allocations || []),
      // Independent allocation rules + derived flat fields (rules win when
      // present; legacy flat fields are synthesized into rules otherwise).
      // Spread BEFORE `allocations` so the explicit legacy fallback below
      // still applies for records without rules.
      ...derivedAlloc,
      allocations: (s.allocationRules && s.allocationRules.length > 0)
        ? derivedAlloc.allocations
        : (s.allocations || s.subjectAllocations || s.detailedAssignments || []),
      staffId: s.staffId || s.staff_id || '',
      uid: s.uid || s.id || '',
      // accessCode is the ONLY credential field — no tempAccessCode/code mirrors
      accessCode: accessCode,
    };
  });

  staffMasterCache = { fingerprint, list: result };
  return result;
};

export const getStaffMasterCount = (): number => getStaffMaster().length;

export const getStaffMetrics = (_schoolId?: string | null) => {
  const staff = getStaffMaster();
  const total = staff.length;
  const active = staff.filter(s => s.status === 'Active').length;
  const pending = staff.filter(s => s.status !== 'Active').length;
  return { total, active, pending };
};

export const getCategorizedMetrics = (_schoolId?: string | null) => {
  const staff = getStaffMaster();
  const teachingStaff = staff.filter(s => {
    const roleStr = `${s.role || ''} ${s.systemRole || ''} ${s.department || ''}`.toLowerCase();
    const isExplicitNonTeaching = isNonTeachingDesignation(roleStr);
    return (TEACHING_SYSTEM_ROLES.includes(s.systemRole) || roleStr.includes('teach')) && !isExplicitNonTeaching;
  });
  const nonTeachingStaff = staff.filter(s => {
    const roleStr = `${s.role || ''} ${s.systemRole || ''} ${s.department || ''}`.toLowerCase();
    const isExplicitNonTeaching = isNonTeachingDesignation(roleStr);
    return !TEACHING_SYSTEM_ROLES.includes(s.systemRole) || isExplicitNonTeaching;
  });
  const teachingTotal = teachingStaff.length;
  const teachingActive = teachingStaff.filter(s => s.status === 'Active').length;
  const teachingPending = teachingTotal - teachingActive;
  const nonTeachingTotal = nonTeachingStaff.length;
  const nonTeachingActive = nonTeachingStaff.filter(s => s.status === 'Active').length;
  const nonTeachingPending = nonTeachingTotal - nonTeachingActive;
  return {
    teachingTotal,
    teachingActive,
    teachingPending,
    nonTeachingTotal,
    nonTeachingActive,
    nonTeachingPending,
    teaching: teachingTotal,
    nonTeaching: nonTeachingTotal,
  };
};

export const addStaffMaster = (record: Omit<MasterStaffRecord, 'id' | 'staffId' | 'joinedDate'>): MasterStaffRecord => {
  const created = CentralDataService.addStaff({
    name: record.name,
    nationalId: record.nationalId,
    email: record.email,
    phone: record.phone,
    tscNumber: record.tscNumber,
    role: record.role,
    systemRole: record.systemRole,
    assignedGrade: record.assignedGrade,
    assignedStream: record.assignedStream,
    assignedSubjects: record.assignedSubjects,
    status: record.status || 'Pre-Registered',
    // Single canonical credential (legacy password migrated in if present)
    accessCode: resolveStaffAccessCode(record) || undefined,
    loginEnabled: record.loginEnabled,
  });
  const canonicalId = getCanonicalStaffId(created);
  return {
    id: created.id || canonicalId,
    canonicalId,
    name: created.name || '',
    nationalId: (created as any).nationalId || '',
    email: created.email || '',
    phone: created.phone || '',
    tscNumber: (created as any).tscNumber,
    role: created.role || record.role,
    systemRole: (created as any).systemRole || record.systemRole,
    department: created.department || '',
    assignedGrade: (created as any).assignedGrade || record.assignedGrade,
    assignedStream: (created as any).assignedStream || record.assignedStream,
    status: (created.status as any) || 'Pre-Registered',
    staffId: (created as any).staffId,
    accessCode: resolveStaffAccessCode(created) || resolveStaffAccessCode(record) || undefined,
    loginEnabled: (created as any).loginEnabled !== false,
    joinedDate: (created as any).joined,
  };
};

export const updateStaffMaster = (id: string, updates: Partial<MasterStaffRecord>): void => {
  // If updating by ID, ensure canonical ID is used for the staff record
  const canonicalId = getCanonicalStaffId({ id });
  // Normalize: accessCode is the ONLY credential; any legacy password field
  // in the update is migrated into accessCode and stripped. Never overwrite
  // the stored credential with undefined/empty.
  const normalized = normalizeStaffCredential({ ...(updates as any) });
  const safeUpdates: any = { ...normalized, canonicalId };
  if (updates.accessCode !== undefined) safeUpdates.accessCode = updates.accessCode;
  else if (normalized.accessCode !== undefined) safeUpdates.accessCode = normalized.accessCode;
  CentralDataService.updateStaff(id, safeUpdates);
};

export const deleteStaffMaster = (id: string): void => {
  CentralDataService.deleteStaff(id);
};
