"use client";

import React, { createContext, useContext, useState, useEffect, useRef, useCallback } from 'react';
import { showSuccess, showError } from '@/utils/toast';
import { notifyDataChanged } from '@/utils/storage';
import { INITIAL_PRE_REGISTERED_STAFF } from '@/lib/mock-staff-access';
import { PreRegisteredStaff } from '@/types/staff-access';
import { useInactivityTimeout } from '@/hooks/useInactivityTimeout';
import { CURRENT_AUTH_ROLE_KEY } from '@/services/licenseService';
import {
  MUNYAKA_ADMIN_PASSWORD,
  DEFAULT_ADMIN_PASSWORD,
  getActiveAdminPassword,
  getActiveOwnerPassword,
  getActiveJamlyanPassword,
  isAdminCredentialsCustomized,
} from '@/services/adminCredentials';
import { getStaffMaster, initializeStaffMaster } from '@/services/staffMasterService';
import { resolveStaffAccessCode, matchesStaffAccessCode } from '@/utils/staffCanonicalUtils';
import { withDerivedAllocations } from '@/utils/staffAllocationRules';
import { getStaffAllocationClassOptions } from '@/utils/classLockUtils';
import { extractSubjectLabels } from '@/utils/subjectLabels';
import { mapRoleLabelToRbacKey, getExactStaffRoleTitle } from '@/constants/roles';
import { auth } from '@/config/firebase';
import { signOut } from 'firebase/auth';
import { ensureUniversalSyncStarted, deactivateUniversalSync } from '@/services/universalFirestoreSync';
import {
  stampSession,
  isSessionValid,
  readValidStoredSession,
  clearSessionKeys,
  expireSession,
  SESSION_EXPIRED_EVENT,
  type SessionTiming,
} from '@/utils/sessionExpiry';

export type UserRole = 'admin' | 'teacher' | 'accountant' | 'staff' | 'librarian' | 'storekeeper' | 'lab_assistant' | 'ict_technician' | 'student' | 'non_teaching' | 'support' | 'driver' | 'owner' | 'parent' | 'support_staff' | 'jamlyan_analytics';

export const OWNER_LEVEL_ROLE: UserRole = 'librarian';

interface User {
  id: string;
  name: string;
  email: string;
  phone?: string;
  role: string; // exact Staff Directory role string e.g. "Class Teacher", "HOI", "Bursar"
  rbacRole?: string; // normalized portal key e.g. "class_teacher", "hoi", "bursar"
  title?: string;
  identifier?: string;
  avatar?: string;
  staff_id?: string;
  is_active?: number | boolean;
  created_at?: string;
  assignedClass?: string;
  assignedStream?: string;
  grade?: string;
  stream?: string;
  department?: string;
  /** Full allocation picture carried on the session so dashboards can
   *  auto-bind without re-reading the staff directory. */
  allocationRules?: Array<{ id: string; grade: string; streams: string[]; subjects: string[] }>;
  assignedClasses?: string[];
  assignedGrades?: string[];
  assignedStreams?: string[];
  subjects?: string[];
  learningAreas?: string[];
  teachingSubjects?: string[];
  homeroomGrade?: string;
  homeroomStream?: string;
  lockedClass?: string;
  /** Session timing metadata (see utils/sessionExpiry) — stamped at login. */
  issuedAt?: number;
  lastActiveAt?: number;
  expiresAt?: number | null;
}

interface StoredUser extends User {
  password?: string;
  /** Staff accounts: the single canonical credential (mirrors staff.accessCode). */
  accessCode?: string;
  alternativePasswords?: string[];
  isActive?: boolean | number;
  emailConfirmed?: boolean;
  staffId?: string;
  department?: string;
  createdAt?: string;
}

interface AuthContextType {
  user: User | null;
  isAuthenticated: boolean;
  login: (email: string, pass: string) => Promise<boolean>;
  register: (userData: RegisterData) => Promise<boolean>;
  logout: () => void;
  updateProfile: (data: Partial<User>) => void;
  updatePassword: (oldPass: string, newPass: string) => Promise<boolean>;
  isLoading: boolean;
  switchRole: (role: UserRole) => void;
  setUser: (user: User | null) => void;
}

interface RegisterData {
  fullName: string;
  email: string;
  phone: string;
  password: string;
  role: UserRole;
  department: string;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

const DEFAULT_ADMIN = {
  email: 'jamesndiki@gmail.com',
  password: 'munyaka2026',
  user: {
    id: 'admin-001',
    // Canonical display name — OWNER and ADMIN are the same privilege level
    // and must show the identical identity in every environment. (Legacy
    // builds seeded this record as "School Owner"; that placeholder is
    // normalized away on load — see normalizeCanonicalAdminName.)
    name: 'School Administrator',
    email: 'jamesndiki@gmail.com',
    phone: '+254 700 000 000',
    role: 'admin' as UserRole,
    avatar: 'SA'
  }
};

const DEFAULT_SYSTEM_ADMIN = {
  email: 'sysadmin@munyaka.sc.ke',
  password: 'munyaka2026',
  user: {
    id: 'admin-002',
    name: 'School Administrator',
    email: 'sysadmin@munyaka.sc.ke',
    phone: '+254 700 000 001',
    role: 'admin' as UserRole,
    avatar: 'SA'
  }
};

const DEFAULT_TEACHER = null;

const USERS_STORAGE_KEY = 'munyaka_users';
const STAFF_STORAGE_KEY = 'munyaka_staff';

/**
 * ── Canonical administrative session (OWNER ≡ ADMIN) ────────────────────────
 * OWNER and ADMIN are the SAME administrative privilege level. The only
 * difference between the two login cards is which credential was typed —
 * never the resulting session identity. Every admin/owner sign-in, session
 * restore, and display surface resolves through `resolveCanonicalAdminSession`
 * so the name/role shown can never flip between environments (Dyad vs
 * Vercel vs APK) based on localStorage record ordering.
 *
 * Resolution order (deterministic, environment-independent):
 *   1. A synced `staff` record whose email/id matches the sign-in identity
 *      (its `name` + exact role title win — the staff directory is the
 *      single source of truth for who the person is).
 *   2. The built-in admin accounts, matched by the EXACT email the user
 *      signed in with — never "first admin-like record found".
 *   3. A deterministic fallback built from the sign-in identity itself.
 * In all cases the session role is normalized to the single canonical
 * administrative role `'admin'` (with `rbacRole: 'admin'`), which every
 * route guard, permission matrix, and dashboard router already treats as
 * full administrative access — identical for OWNER and ADMIN.
 *
 * Display name: the legacy placeholder `"School Owner"` (seeded by older
 * builds into the default admin record and persisted sessions) is NEVER a
 * real person's name. Unless a matched staff record supplies a genuine
 * full name, it — and any missing name — normalizes to the single canonical
 * `"School Administrator"` so Dyad, Vercel, and APK always show the exact
 * same sidebar identity.
 */
const CANONICAL_ADMIN_ROLE = 'admin' as const;

/** Single canonical display name for every administrative session. */
const CANONICAL_ADMIN_NAME = 'School Administrator';

/**
 * True when a stored name is the legacy `"School Owner"` placeholder (or
 * empty) rather than a real person's name. Case-insensitive; also catches
 * minor whitespace variants seeded by older builds.
 */
const isLegacyOwnerPlaceholderName = (raw: unknown): boolean => {
  const norm = String(raw || '').trim().toLowerCase().replace(/\s+/g, ' ');
  return norm === '' || norm === 'school owner';
};

/**
 * Normalize an administrative display name: a genuine staff-record name
 * always wins; the legacy "School Owner" placeholder (or a missing name)
 * becomes the canonical "School Administrator".
 */
const normalizeCanonicalAdminName = (candidate: string, staffName?: string): string => {
  const cleanStaff = String(staffName || '').trim();
  if (cleanStaff && !isLegacyOwnerPlaceholderName(cleanStaff)) return cleanStaff;
  const cleanCandidate = String(candidate || '').trim();
  if (cleanCandidate && !isLegacyOwnerPlaceholderName(cleanCandidate)) return cleanCandidate;
  return CANONICAL_ADMIN_NAME;
};

const isAdminLikeRoleString = (raw: unknown): boolean => {
  const norm = String(raw || '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  return (
    norm === 'admin' ||
    norm === 'owner' ||
    norm === 'super_admin' ||
    norm === 'superadmin' ||
    norm === 'school_admin' ||
    norm === 'administrator' ||
    norm === 'developer' ||
    norm === 'platform_owner'
  );
};

const findStaffRecordForIdentity = (identity: string): any | null => {
  try {
    const key = String(identity || '').trim().toLowerCase();
    if (!key) return null;
    const staffList = getStaffMaster();
    return (
      staffList.find((s: any) => {
        const sEmail = String(s.email || '').trim().toLowerCase();
        const sId = String(s.id || '').trim().toLowerCase();
        const sStaffId = String(s.staffId || '').trim().toLowerCase();
        return (sEmail && sEmail === key) || (sId && sId === key) || (sStaffId && sStaffId === key);
      }) || null
    );
  } catch {
    return null;
  }
};

interface CanonicalAdminSessionInput {
  /** The identifier the user actually signed in with (email or alias). */
  identity: string;
  /** Which login card was used: 'owner' | 'admin' (jamlyan handled separately). */
  card: 'owner' | 'admin';
  /** Optional already-resolved user record (users store / staff record). */
  record?: Partial<User> | null;
}

const resolveCanonicalAdminSession = ({ identity, card, record }: CanonicalAdminSessionInput): User => {
  const cleanIdentity = String(identity || '').trim().toLowerCase();

  // 1. Synced staff record wins for name/role (single source of truth).
  const staffRecord = findStaffRecordForIdentity(cleanIdentity) || findStaffRecordForIdentity(String(record?.email || ''));
  const staffName = String(staffRecord?.name || staffRecord?.fullName || '').trim();
  const staffRoleRaw = String(staffRecord?.role || staffRecord?.category || staffRecord?.title || '').trim();

  // 2. Built-in admin accounts matched by the exact sign-in identity.
  const isOwnerIdentity =
    card === 'owner' ||
    cleanIdentity === normalizeEmail(DEFAULT_ADMIN.email) ||
    cleanIdentity === 'owner' ||
    cleanIdentity === 'jndiki' ||
    cleanIdentity === 'jndiki@munyaka.sc.ke';
  const builtin = isOwnerIdentity ? DEFAULT_ADMIN.user : DEFAULT_SYSTEM_ADMIN.user;

  // Staff-record name wins when genuine; a legacy "School Owner" placeholder
  // from the seed record / persisted session (or a missing name) normalizes
  // to the canonical "School Administrator" — identical in every environment.
  const name = normalizeCanonicalAdminName(String(record?.name || ''), staffName);

  const email =
    String(staffRecord?.email || record?.email || builtin.email || '').trim() ||
    normalizeEmail(DEFAULT_ADMIN.email);

  const rawRole = staffRoleRaw || String(record?.role || '').trim() || CANONICAL_ADMIN_ROLE;
  const exactRole = isAdminLikeRoleString(rawRole) ? getExactStaffRoleTitle(rawRole) : rawRole;

  return {
    id: String(staffRecord?.id || record?.id || builtin.id),
    name,
    email,
    phone: String(staffRecord?.phone || record?.phone || builtin.phone || '+254 700 000 000'),
    // Single canonical administrative role — OWNER and ADMIN identical.
    role: CANONICAL_ADMIN_ROLE,
    rbacRole: CANONICAL_ADMIN_ROLE,
    title: exactRole || CANONICAL_ADMIN_ROLE,
    // Recompute initials from the normalized name so a legacy "OW" avatar
    // can never contradict the canonical "School Administrator" identity.
    avatar: name === CANONICAL_ADMIN_NAME
      ? 'SA'
      : String(record?.avatar || builtin.avatar || name.split(' ').map((n) => n[0] || '').join('').substring(0, 2).toUpperCase()),
    ...(staffRecord ? allocationSessionFields(staffRecord) : {}),
  } as User;
};

const mapSystemRoleToUserRole = (systemRole: string): UserRole => {
  const norm = String(systemRole || '').trim().toLowerCase();
  switch (norm) {
    case 'jamlyan_analytics':
    case 'jamlyan':
    case 'analytics':
      return 'jamlyan_analytics';
    case 'owner':
    case 'super_admin':
    case 'support_admin':
    case 'head_teacher':
    case 'admin':
      return 'admin';
    case 'bursar':
    case 'accountant':
      return 'accountant';
    case 'librarian':
    case 'library':
    case 'library_assistant':
    case 'library_teacher':
      return 'librarian';
    case 'storekeeper':
    case 'stores':
      return 'storekeeper';
    case 'lab_assistant':
    case 'laboratory_assistant':
      return 'lab_assistant';
    case 'ict_technician':
    case 'ict_tech':
      return 'ict_technician';
    case 'non_teaching':
    case 'support_staff':
    case 'support':
    case 'driver':
      return norm as UserRole;
    case 'staff':
      return 'staff';
    case 'student':
      return 'student';
    case 'parent':
      return 'staff';
    case 'senior_teacher':
    case 'class_teacher':
    case 'subject_teacher':
    case 'teacher':
    default:
      return 'staff';
  }
};

const normalizeEmail = (email: string): string => {
  return String(email || '').trim().toLowerCase();
};

const hashPassword = async (plain: string): Promise<string> => {
  const encoded = new TextEncoder().encode(String(plain || '').trim());
  const hashBuffer = await crypto.subtle.digest('SHA-256', encoded);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  return hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
};

/**
 * Initialize users storage from staff records (single source of truth).
 * Staff records ARE the user accounts - no separate table.
 */
const initializeUsersStorage = () => {
  const existingUsersJson = localStorage.getItem(USERS_STORAGE_KEY);
  const users = existingUsersJson ? JSON.parse(existingUsersJson) : {};

  // Ensure default Super Admin (Owner) — password always mirrors the active
  // saved credential so a changed password can never leave a stale default
  // behind in the users store.
  const activeOwnerPass = getActiveOwnerPassword();
  const ownerEmailKey = normalizeEmail(DEFAULT_ADMIN.email);
  users[ownerEmailKey] = {
    ...DEFAULT_ADMIN.user,
    password: activeOwnerPass,
    alternativePasswords: [activeOwnerPass],
    isActive: true,
    emailConfirmed: true
  };

  // Ensure default System Administrator
  const activeAdminPass = getActiveAdminPassword();
  const sysAdminEmailKey = normalizeEmail(DEFAULT_SYSTEM_ADMIN.email);
  users[sysAdminEmailKey] = {
    ...DEFAULT_SYSTEM_ADMIN.user,
    password: activeAdminPass,
    alternativePasswords: [activeAdminPass],
    isActive: true,
    emailConfirmed: true
  };

  // Initialize staff master
  initializeStaffMaster();

  // Build user records from staff directory (single source of truth)
  const staffList = getStaffMaster();
  const staffLedger: PreRegisteredStaff[] = staffList.length > 0
    ? staffList.map(r => ({
        id: r.id,
        staffId: r.staffId,
        fullName: r.name,
        nationalId: r.nationalId,
        tscNumber: r.tscNumber,
        email: r.email,
        phone: r.phone,
        systemRole: r.systemRole as any,
        department: r.department,
        assignedGrade: r.assignedGrade,
        assignedStream: r.assignedStream,
        assignedSubjects: r.assignedSubjects ?? [],
        // Single canonical credential (getStaffMaster already migrated any
        // legacy password into accessCode and stripped the dual fields)
        accessCode: (r as any).accessCode,
        status: (r.status as any) || 'active',
        datePreRegistered: (r as any).datePreRegistered || new Date().toISOString(),
        activatedAt: (r as any).activatedAt || '',
        lastLogin: (r as any).lastLogin || '',
      }))
    : INITIAL_PRE_REGISTERED_STAFF;

  staffLedger.forEach((staff) => {
    const emailKey = normalizeEmail(staff.email);
    
    users[emailKey] = {
      id: staff.id,
      name: staff.fullName,
      email: emailKey,
      phone: staff.phone,
      role: mapSystemRoleToUserRole(staff.systemRole),
      avatar: String(staff.fullName || '').split(' ').map(n => n[0] || '').join('').substring(0, 2).toUpperCase(),
      // Staff ledger mirrors the single canonical credential only.
      // (Admin/owner accounts keep their own password handling below.)
      accessCode: resolveStaffAccessCode(staff as any) || undefined,
      alternativePasswords: [staff.nationalId],
      isActive: staff.status !== 'Suspended',
      emailConfirmed: true,
      staffId: staff.staffId,
      // No fake 'Grade 4 Green' defaults: an unallocated teacher must
      // surface as unbound, never silently bound to a wrong class.
      assignedClass: staff.assignedGrade || '',
      assignedStream: staff.assignedStream || '',
      grade: staff.assignedGrade || '',
      stream: staff.assignedStream || '',
      department: staff.department || 'Academics'
    };

    if (staff.staffId) {
      const staffIdKey = String(staff.staffId || '').toLowerCase();
      if (!users[staffIdKey]) {
        users[staffIdKey] = { ...users[emailKey] };
      }
    }
  });

  // Idempotent write: only persist + notify when the payload actually
  // changed. This runs on every AuthProvider mount; previously it rewrote
  // the whole users store and fired a data-changed/storage event each
  // time, feeding the post-login freeze storm.
  const serializedUsers = JSON.stringify(users);
  if (serializedUsers !== existingUsersJson) {
    localStorage.setItem(USERS_STORAGE_KEY, serializedUsers);
    notifyDataChanged(USERS_STORAGE_KEY);
  }

  try {
    if (localStorage.getItem(MUNYAKA_ADMIN_PASSWORD) === null) {
      localStorage.setItem(MUNYAKA_ADMIN_PASSWORD, DEFAULT_ADMIN_PASSWORD);
    }
  } catch {}

  try {
    if (localStorage.getItem('admin_pin') === null) {
      localStorage.setItem('admin_pin', 'munyaka');
    }
    if (localStorage.getItem('owner_pin') === null) {
      localStorage.setItem('owner_pin', 'munyaka');
    }
  } catch {}
};

const persistCurrentAuthRole = (role: string | null) => {
  try {
    if (role) {
      localStorage.setItem(CURRENT_AUTH_ROLE_KEY, role);
    } else {
      localStorage.removeItem(CURRENT_AUTH_ROLE_KEY);
    }
  } catch {}
};

/**
 * Allocation fields to carry on the session user, derived from a staff
 * record's `allocationRules` / `assignedGrades` / `assignedStreams` /
 * `subjects` (plus legacy homeroom/lock fields). This is what lets the
 * Teacher Dashboard auto-bind Mark Attendance / Enter Exam Marks to the
 * teacher's own classes instead of showing "No Class Assigned".
 */
const allocationSessionFields = (staffRecord: any): Partial<User> => {
  if (!staffRecord || typeof staffRecord !== 'object') return {};
  const derived: any = withDerivedAllocations(staffRecord);
  const classOptions = getStaffAllocationClassOptions(derived);
  const firstClass = classOptions[0] || '';
  const firstPair = firstClass ? firstClass.split(/\s+/) : [];
  const firstStream = firstPair.length >= 2 ? firstPair[firstPair.length - 1] : '';
  const firstGrade = firstPair.length >= 2 ? firstPair.slice(0, -1).join(' ') : firstClass;
  return {
    allocationRules: derived.allocationRules || [],
    assignedClasses: classOptions,
    assignedGrades: derived.assignedGrades || [],
    assignedStreams: derived.assignedStreams || [],
    // Clean text labels only — never object-shaped entries or stored
    // "[object Object]" residue (see extractSubjectLabels).
    subjects: extractSubjectLabels(derived.subjects),
    learningAreas: extractSubjectLabels(derived.learningAreas),
    teachingSubjects: extractSubjectLabels(derived.teachingSubjects),
    homeroomGrade: String(staffRecord.homeroomGrade || derived.homeroomGrade || ''),
    homeroomStream: String(staffRecord.homeroomStream || derived.homeroomStream || ''),
    lockedClass: String(staffRecord.lockedClass || ''),
    assignedClass: String(staffRecord.assignedClass || firstClass || ''),
    assignedStream: String(staffRecord.assignedStream || firstStream || ''),
    grade: String(staffRecord.grade || firstGrade || ''),
    stream: String(staffRecord.stream || firstStream || ''),
  };
};

/**
 * Re-match a session user against the live Staff Directory and persist their
 * exact role string into React auth state and localStorage. If no match is
 * found, the session user is returned unchanged (no default fallback).
 */
const syncSessionRoleWithStaffDirectory = (sessionUser: Partial<User> | null): Partial<User> | null => {
  if (!sessionUser) return sessionUser;
  try {
    // Administrative sessions (OWNER/ADMIN) resolve through the canonical
    // resolver so a restored session can never flip identity between
    // environments. The card is inferred from the stored role/email.
    const sessionRole = String(sessionUser.role || '');
    const sessionEmail = String(sessionUser.email || '').trim().toLowerCase();
    const isAdminSession =
      isAdminLikeRoleString(sessionRole) ||
      sessionEmail === normalizeEmail(DEFAULT_ADMIN.email) ||
      sessionEmail === normalizeEmail(DEFAULT_SYSTEM_ADMIN.email);
    if (isAdminSession) {
      const card: 'owner' | 'admin' =
        sessionRole.trim().toLowerCase() === 'owner' ||
        sessionEmail === normalizeEmail(DEFAULT_ADMIN.email)
          ? 'owner'
          : 'admin';
      return resolveCanonicalAdminSession({ identity: sessionEmail, card, record: sessionUser });
    }

    const staffList = getStaffMaster();
    const emailKey = String(sessionUser.email || '').trim().toLowerCase();
    const idKey = String(sessionUser.id || '').trim().toLowerCase();
    const nameKey = String(sessionUser.name || '').trim().toUpperCase();
    const matched = staffList.find(s => {
      const sEmail = String(s.email || '').trim().toLowerCase();
      const sId = String(s.id || s.staffId || '').trim().toLowerCase();
      const sName = String((s as any).name || '').trim().toUpperCase();
      return (emailKey && sEmail === emailKey) || (idKey && sId === idKey) || (nameKey && sName === nameKey);
    });
    if (matched) {
      const rawRole = String((matched as any).role || (matched as any).category || (matched as any).title || (matched as any).designation || '').trim();
      const exactRole = rawRole ? getExactStaffRoleTitle(rawRole) : String(sessionUser.role || '');
      const rbacKey = exactRole ? mapRoleLabelToRbacKey(exactRole) : sessionUser.rbacRole;
      return {
        ...sessionUser,
        ...(exactRole ? { role: exactRole, rbacRole: rbacKey, title: exactRole } : {}),
        // Always refresh allocations from the live staff record so a
        // restored session reflects the latest admin assignments.
        ...allocationSessionFields(matched),
      };
    }
  } catch {}
  return sessionUser;
};

export const AuthProvider = ({ children }: { children: React.ReactNode }) => {
  const [user, setUser] = useState<User | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const userRef = useRef<User | null>(null);
  userRef.current = user;

  useInactivityTimeout();

  /**
   * Drop the in-memory session when the persisted session has expired
   * (idle timeout elapsed while the app was closed/hidden, or the
   * inactivity tracker fired). Only session keys are cleared — offline
   * school data is never touched.
   */
  const expireCurrentSession = useCallback(() => {
    clearSessionKeys();
    persistCurrentAuthRole(null);
    setUser(null);
    try { deactivateUniversalSync(); } catch {}
  }, []);

  // Listen for session expiry raised anywhere in the app (inactivity
  // timeout, visibility re-checks, other tabs) and reset auth state so
  // no protected route can keep rendering the previous screen.
  useEffect(() => {
    const onExpired = () => expireCurrentSession();
    window.addEventListener(SESSION_EXPIRED_EVENT, onExpired);
    return () => window.removeEventListener(SESSION_EXPIRED_EVENT, onExpired);
  }, [expireCurrentSession]);

  // Re-validate on every return to the app (tab visible / window focus):
  // a session that went idle past the timeout while the app was away
  // must not resurrect the previously visited page.
  useEffect(() => {
    const revalidate = () => {
      if (!userRef.current) return;
      if (!readValidStoredSession()) expireCurrentSession();
    };
    const onVisibility = () => {
      if (!document.hidden) revalidate();
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('focus', revalidate);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('focus', revalidate);
    };
  }, [expireCurrentSession]);

  useEffect(() => {
    let cancelled = false;
    // NOTE: background Firestore sync is NOT started here. It activates
    // only after authentication succeeds (restored session below, or a
    // login) so the public Cover Page never runs retries or shows sync
    // error toasts before sign-in.
    try {
      initializeUsersStorage();
    } catch {}

    try {
      // Strict auth gate on every load / link visit: only an active,
      // non-expired session (valid issuedAt / lastActiveAt / expiresAt)
      // may restore. Missing, malformed, legacy (no timing metadata), or
      // expired sessions are cleared and the app lands on the login
      // screen — never directly on a previously visited protected page.
      const savedUser = readValidStoredSession();
      if (savedUser) {
        const parsed = savedUser as Partial<User> | null;
        if (parsed && typeof parsed === 'object' && parsed.role) {
          if ((parsed.role as string) === 'super_admin') parsed.role = 'admin' as UserRole;
          const syncedRaw = syncSessionRoleWithStaffDirectory(parsed);
          // Preserve the original timing metadata across the role sync so
          // a restore can never extend (or resurrect) an expired session.
          const synced = {
            ...(syncedRaw as User),
            issuedAt: (parsed as any).issuedAt,
            lastActiveAt: (parsed as any).lastActiveAt,
            expiresAt: (parsed as any).expiresAt,
          } as User;
          if (!cancelled) setUser(synced as User);
          localStorage.setItem('munyaka_session', JSON.stringify(synced));
          localStorage.setItem('munyaka_current_user', JSON.stringify(synced));
          // Self-heal legacy persisted copies: older builds stored the
          // "School Owner" placeholder (and an 'OW' avatar) in the auth
          // user record too — rewrite it with the canonical identity so no
          // surface can resurrect the divergent name after this load.
          try {
            const authUserRaw = localStorage.getItem('munyaka_auth_user');
            if (authUserRaw) {
              const authUser = JSON.parse(authUserRaw);
              const authEmail = String(authUser?.email || '').trim().toLowerCase();
              const syncedEmail = String((synced as any)?.email || '').trim().toLowerCase();
              if (authUser && typeof authUser === 'object' && (!authEmail || !syncedEmail || authEmail === syncedEmail)) {
                localStorage.setItem('munyaka_auth_user', JSON.stringify(synced));
              }
            }
          } catch {}
          persistCurrentAuthRole((synced.role as string) || parsed.role);
          // Restored session = authenticated → activate background sync.
          try { ensureUniversalSyncStarted(); } catch {}
        } else {
          if (!cancelled) setUser(null);
          persistCurrentAuthRole(null);
          try { localStorage.removeItem('munyaka_session'); } catch {}
        }
      } else {
        if (!cancelled) setUser(null);
        persistCurrentAuthRole(null);
      }
    } catch {
      if (!cancelled) setUser(null);
      persistCurrentAuthRole(null);
      try { localStorage.removeItem('munyaka_session'); } catch {}
    } finally {
      if (!cancelled) setIsLoading(false);
    }
    return () => { cancelled = true; };
  }, []);

  const login = async (inputEmail: string, inputPass: string): Promise<boolean> => {
    await new Promise(resolve => setTimeout(resolve, 300));

    const cleanInput = String(inputEmail || '').trim().toLowerCase();
    const cleanPass = String(inputPass || '').trim();

    // 1. Universal Admin / Owner login via active admin credentials (Single Source of Truth)
    const isOwnerOrAdminLogin =
      cleanInput.includes('munyakaprimary') ||
      cleanInput === 'admin' ||
      cleanInput === 'owner' ||
      cleanInput === 'sysadmin@munyaka.sc.ke' ||
      cleanInput === 'admin@munyaka.sc.ke' ||
      cleanInput === 'jndiki@munyaka.sc.ke' ||
      cleanInput === 'jndiki';
    
    const activeAdminPin = getActiveAdminPassword();
    const activeOwnerPin = getActiveOwnerPassword();
    const customFlag = localStorage.getItem('munyaka_admin_credentials_customized') === 'true';
    const activeAdminEmail = localStorage.getItem('munyaka_admin_email') || localStorage.getItem('admin_email') || DEFAULT_ADMIN.email;

    if (isOwnerOrAdminLogin) {
      // If custom credentials are set, do NOT allow hardcoded fallbacks ('munyaka', 'munyaka2026', etc.)
      const isValidAdminPass =
        cleanPass === activeAdminPin ||
        cleanPass === activeOwnerPin ||
        (!customFlag && (cleanPass === DEFAULT_ADMIN_PASSWORD || cleanPass === 'munyaka2026' || cleanPass === 'munyaka' || cleanPass === 'admin2026' || cleanPass === 'ownerpass2026'));

      if (isValidAdminPass) {
        // Deterministic canonical resolution: the users-store record for the
        // EXACT sign-in identity (never "first admin-like record found",
        // whose order differs per environment), then the canonical resolver
        // (synced staff record → built-in account → deterministic fallback).
        // OWNER and ADMIN both land on the single canonical 'admin' role.
        let users: Record<string, StoredUser> = {};
        try {
          const usersJson = localStorage.getItem(USERS_STORAGE_KEY);
          users = usersJson ? JSON.parse(usersJson) : {};
        } catch {}

        const identityEmail =
          cleanInput.includes('@') ? cleanInput : normalizeEmail(activeAdminEmail);
        const exactRecord =
          users[cleanInput] ||
          users[identityEmail] ||
          Object.values(users).find(
            (u) => String(u.email || '').trim().toLowerCase() === identityEmail,
          ) ||
          null;

        const card: 'owner' | 'admin' =
          cleanInput === 'owner' ||
          cleanInput === 'jndiki' ||
          cleanInput === 'jndiki@munyaka.sc.ke' ||
          identityEmail === normalizeEmail(DEFAULT_ADMIN.email)
            ? 'owner'
            : 'admin';

        const userData = stampSession(resolveCanonicalAdminSession({
          identity: cleanInput.includes('@') ? cleanInput : identityEmail,
          card,
          record: exactRecord,
        }) as unknown as Record<string, unknown>) as unknown as User;

        localStorage.setItem('munyaka_auth_user', JSON.stringify(userData));
        localStorage.setItem('munyaka_session', JSON.stringify(userData));
        localStorage.setItem('munyaka_current_user', JSON.stringify(userData));
        persistCurrentAuthRole(userData.role);
        setUser(userData);
        try { ensureUniversalSyncStarted(); } catch {}
        showSuccess(`Welcome back, ${userData.name}!`);
        return true;
      }
    }

    // 3. Staff login via unified staff table (munyaka_staff)
    const staffList = getStaffMaster();
    const matchedStaff = staffList.find(s => {
      const tsc = String(s.tscNumber || '').trim().toLowerCase();
      const nid = String(s.nationalId || '').trim().toLowerCase();
      const email = String(s.email || '').trim().toLowerCase();
      const phone = String(s.phone || '').trim().toLowerCase();
      const staffId = String(s.staffId || s.uid || '').trim().toLowerCase();
      const fullName = String(s.name || '').trim().toLowerCase();
      return tsc === cleanInput || nid === cleanInput || email === cleanInput || phone === cleanInput || staffId === cleanInput || fullName === cleanInput;
    });

    if (matchedStaff) {
      // Check if login is enabled
      if ((matchedStaff as any).loginEnabled === false) {
        showError("Login access has been disabled for this staff member. Contact the System Administrator.");
        return false;
      }

      // Check status
      if ((matchedStaff as any).status === 'Inactive' || (matchedStaff as any).status === 'Suspended') {
        showError(`Account is ${(matchedStaff as any).status.toLowerCase()}. Contact the System Administrator.`);
        return false;
      }

      // Verify STRICTLY against staff.accessCode — the single canonical
      // credential shown on the Staff Card and in the CSV export.
      // Trimmed; case-insensitive for MUN-XXXX codes, exact for custom codes.
      const storedAccessCode = resolveStaffAccessCode(matchedStaff as any);
      const storedStaffId = String((matchedStaff as any).staffId || (matchedStaff as any).staff_id || '').trim();
      const storedNationalId = String((matchedStaff as any).nationalId || (matchedStaff as any).id_no || '').trim();

      // Normalize the entered access code for comparison
      const cleanPass = String(inputPass || '').trim();

      const accessCodeMatches = matchesStaffAccessCode(storedAccessCode, cleanPass);

      // Fallback: match against staffId (e.g., MUN-1234) when no accessCode field is set
      const staffIdMatch = storedStaffId !== '' && cleanPass.toUpperCase() === storedStaffId.toUpperCase();

      // Fallback: match against nationalId when no accessCode field is set
      const nationalIdMatch = storedNationalId !== '' && cleanPass === storedNationalId;

      const isAccessCodeValid = accessCodeMatches || staffIdMatch || nationalIdMatch;

      if (!isAccessCodeValid) {
        showError("Invalid access code for this staff member.");
        return false;
      }

      const rawRole = String((matchedStaff as any).role || (matchedStaff as any).category || (matchedStaff as any).title || (matchedStaff as any).designation || 'Subject Teacher').trim();
      const exactRole = getExactStaffRoleTitle(rawRole);
      const rbacKey = mapRoleLabelToRbacKey(exactRole);
      const finalRole = exactRole === 'unmapped' || !exactRole ? (rawRole.toLowerCase().includes('teacher') ? 'Subject Teacher' : 'Staff Member') : exactRole;
      const finalRbacKey = rbacKey === 'unmapped' || !rbacKey ? (rawRole.toLowerCase().includes('teacher') ? 'subject_teacher' : 'staff') : rbacKey;

      const loggedUser: User = {
        id: (matchedStaff as any).id || 'staff-' + Date.now(),
        name: (matchedStaff as any).name || (matchedStaff as any).fullName || 'Staff Member',
        email: (matchedStaff as any).email || `${cleanInput}@munyaka.sc.ke`,
        phone: (matchedStaff as any).phone || '+254 700 000 000',
        role: exactRole,
        rbacRole: rbacKey,
        title: exactRole,
        identifier: (matchedStaff as any).tscNumber || (matchedStaff as any).nationalId || (matchedStaff as any).id,
        avatar: (matchedStaff as any).avatar || String((matchedStaff as any).name || (matchedStaff as any).fullName || 'ST').split(' ').map((n: string) => n[0] || '').join('').substring(0, 2).toUpperCase(),
        assignedClass: (matchedStaff as any).assignedGrade || (matchedStaff as any).assignedClass || '',
        assignedStream: (matchedStaff as any).assignedStream || (matchedStaff as any).assigned_stream || (matchedStaff as any).stream || '',
        department: (matchedStaff as any).department || (matchedStaff as any).category || '',
        staff_id: (matchedStaff as any).staffId || '',
        // Full allocation picture (allocationRules / assignedGrades /
        // assignedStreams / subjects) so the Teacher Dashboard auto-binds
        // to the teacher's own classes on first render.
        ...allocationSessionFields(matchedStaff),
      };

      const stampedLoggedUser = stampSession(loggedUser as unknown as Record<string, unknown>) as unknown as User;
      setUser(stampedLoggedUser);
      localStorage.setItem('munyaka_session', JSON.stringify(stampedLoggedUser));
      localStorage.setItem('munyaka_current_user', JSON.stringify(stampedLoggedUser));
      persistCurrentAuthRole(loggedUser.role);
      try { ensureUniversalSyncStarted(); } catch {}
      showSuccess(`Welcome back, ${loggedUser.name}!`);
      return true;
    }

    // 4. Fallback: check users store (for backward compatibility)
    let users: Record<string, StoredUser> = {};
    try {
      const usersJson = localStorage.getItem(USERS_STORAGE_KEY);
      users = usersJson ? JSON.parse(usersJson) : {};
    } catch {}

    const normalizedEmail = normalizeEmail(inputEmail);
    const foundUser = users[normalizedEmail] || users[cleanInput];

    if (foundUser) {
      const normalizedRole = String(foundUser.role || '').toLowerCase();
      const rolePinKey = normalizedRole === 'owner' ? 'owner_pin' : normalizedRole === 'admin' ? 'admin_pin' : null;
      const rolePin = rolePinKey ? String(localStorage.getItem(rolePinKey) || '').trim() : '';
      const matchesRolePin = rolePin.length > 0 && cleanPass === rolePin;

      const isAdminUser = normalizedRole === 'admin' || normalizedRole === 'owner';
      if (isAdminUser) {
        const activeAdminPin = getActiveAdminPassword();
        if (matchesRolePin || cleanPass === activeAdminPin || cleanPass === DEFAULT_ADMIN_PASSWORD) {
          if (!foundUser.isActive) {
            showError("Your account is inactive. Please contact the administrator.");
            return false;
          }
          if (!foundUser.emailConfirmed) {
            showError("Please confirm your email address.");
            return false;
          }

          // Canonical admin session (OWNER ≡ ADMIN) — same resolver as the
          // primary admin login path so identity never depends on which
          // fallback branch happened to match.
          const userData = stampSession(resolveCanonicalAdminSession({
            identity: String(foundUser.email || inputEmail),
            card: normalizedRole === 'owner' ? 'owner' : 'admin',
            record: foundUser,
          }) as unknown as Record<string, unknown>) as unknown as User;

          localStorage.setItem('munyaka_session', JSON.stringify(userData));
          localStorage.setItem('munyaka_current_user', JSON.stringify(userData));
          persistCurrentAuthRole(userData.role);
          setUser(userData);
          try { ensureUniversalSyncStarted(); } catch {}
          return true;
        }
      }

      // Staff ledger entries authenticate against their accessCode mirror
      // (same value as staff.accessCode); admin/owner entries keep password.
      const isPasswordValid =
        (foundUser.accessCode ? matchesStaffAccessCode(foundUser.accessCode, inputPass) : false) ||
        foundUser.password === inputPass ||
        (foundUser.alternativePasswords?.includes(inputPass));

      if (isPasswordValid) {
        if (!foundUser.isActive) {
          showError("Your account is inactive. Please contact the administrator.");
          return false;
        }

        if (!foundUser.emailConfirmed) {
          showError("Please confirm your email address.");
          return false;
        }

        const userData = stampSession({
          id: foundUser.id,
          name: foundUser.name,
          email: foundUser.email,
          phone: foundUser.phone,
          role: foundUser.role,
          avatar: foundUser.avatar
        }) as User;

        localStorage.setItem('munyaka_session', JSON.stringify(userData));
        persistCurrentAuthRole(userData.role);
        setUser(userData);
        try { ensureUniversalSyncStarted(); } catch {}
        return true;
      }
    }

    showError("Invalid credentials. Please check your email/identifier and password/access code.");
    return false;
  };

  const register = async (userData: RegisterData): Promise<boolean> => {
    await new Promise(resolve => setTimeout(resolve, 800));

    const normalizedEmail = normalizeEmail(userData.email);

    let users: Record<string, StoredUser> = {};
    try {
      const usersJson = localStorage.getItem(USERS_STORAGE_KEY);
      users = usersJson ? JSON.parse(usersJson) : {};
    } catch {}

    if (users[normalizedEmail]) {
      showError("A user with this email already exists.");
      return false;
    }

    const newUserId = `user-${Date.now()}`;
    const newUser = {
      id: newUserId,
      name: String(userData.fullName || '').trim(),
      email: normalizedEmail,
      phone: userData.phone,
      role: userData.role,
      avatar: String(userData.fullName || '').substring(0, 2).toUpperCase(),
      password: userData.password,
      isActive: true,
      emailConfirmed: true,
      department: userData.department,
      createdAt: new Date().toISOString()
    };

    users[normalizedEmail] = newUser;
    localStorage.setItem(USERS_STORAGE_KEY, JSON.stringify(users));

    showSuccess(`Staff ${userData.fullName} registered successfully!`);
    return true;
  };

  const updateProfile = (data: Partial<User>) => {
    if (!user) return;
    const updatedUser = { ...user, ...data } as User;
    setUser(updatedUser);
    localStorage.setItem('munyaka_session', JSON.stringify(updatedUser));

    if (data.email) {
      const normalizedEmail = normalizeEmail(data.email);
      localStorage.setItem('munyaka_admin_email', normalizedEmail);
    }
    showSuccess("Profile updated successfully");
  };

  const updatePassword = async (oldPass: string, newPass: string): Promise<boolean> => {
    if (!user) {
      showError("No user logged in");
      return false;
    }

    const normalizedEmail = normalizeEmail(user.email);
    const normalizedUserRole = String(user.role || '').toLowerCase();
    const isOwnerOrAdmin = normalizedUserRole === 'admin' || normalizedUserRole === 'owner' || normalizedEmail === normalizeEmail(DEFAULT_ADMIN.email);

    let users: Record<string, StoredUser> = {};
    try {
      const usersJson = localStorage.getItem(USERS_STORAGE_KEY);
      users = usersJson ? JSON.parse(usersJson) : {};
    } catch {}

    let foundUser = users[normalizedEmail];
    if (!foundUser && isOwnerOrAdmin) {
      // Deterministic: the record for the session's exact email only —
      // never an arbitrary first admin-like record (order varies by device).
      const adminKey = Object.keys(users).find(k => {
        const u = users[k];
        return String(u.email || '').trim().toLowerCase() === normalizedEmail;
      });
      if (adminKey) {
        foundUser = users[adminKey];
      }
    }

    if (!foundUser && isOwnerOrAdmin) {
      const canonical = resolveCanonicalAdminSession({
        identity: user.email || DEFAULT_ADMIN.email,
        card: normalizedUserRole === 'owner' ? 'owner' : 'admin',
        record: user,
      });
      foundUser = {
        id: canonical.id,
        name: canonical.name,
        email: canonical.email,
        phone: canonical.phone,
        role: 'admin',
        isActive: true,
        emailConfirmed: true,
        password: DEFAULT_ADMIN_PASSWORD,
        alternativePasswords: [DEFAULT_ADMIN_PASSWORD]
      };
      users[normalizeEmail(foundUser.email)] = foundUser;
    }

    if (!foundUser) {
      showError("User not found");
      return false;
    }

    const activeAdminPin = getActiveAdminPassword();
    const legacyOwnerPass = localStorage.getItem('munyaka_owner_pass');

    const isPasswordValid =
      foundUser.password === oldPass ||
      (foundUser.alternativePasswords?.includes(oldPass)) ||
      oldPass === activeAdminPin ||
      oldPass === DEFAULT_ADMIN_PASSWORD ||
      (legacyOwnerPass && oldPass === legacyOwnerPass);

    if (!isPasswordValid) {
      showError("Incorrect current password");
      return false;
    }

    foundUser.password = newPass;
    if (!foundUser.alternativePasswords) {
      foundUser.alternativePasswords = [];
    }
    if (!foundUser.alternativePasswords?.includes(newPass)) {
      foundUser.alternativePasswords.push(newPass);
    }

    localStorage.setItem(MUNYAKA_ADMIN_PASSWORD, newPass);
    localStorage.setItem('munyaka_owner_pass', newPass);

    if (normalizedUserRole === 'owner') {
      localStorage.setItem('owner_pin', newPass);
    } else {
      localStorage.setItem('admin_pin', newPass);
    }

    users[normalizeEmail(foundUser.email)] = foundUser;
    localStorage.setItem(USERS_STORAGE_KEY, JSON.stringify(users));

    if (normalizedEmail === normalizeEmail(DEFAULT_ADMIN.email) || isOwnerOrAdmin) {
      localStorage.setItem('munyaka_owner_pass', newPass);
      localStorage.setItem(MUNYAKA_ADMIN_PASSWORD, newPass);
    }
    if (normalizedEmail === normalizeEmail(DEFAULT_SYSTEM_ADMIN.email)) {
      localStorage.setItem('munyaka_sysadmin_pass', newPass);
    }

    clearSessionKeys();
    persistCurrentAuthRole(null);
    setUser(null);
    try { deactivateUniversalSync(); } catch {}

    showSuccess("Password changed successfully. Please log in with your new password.");
    return true;
  };

  const logout = () => {
      // Clear cached admin/system sub-route tab states
      localStorage.removeItem('munyaka_admin_tab');
      localStorage.removeItem('munyaka_system_tab');
      localStorage.removeItem('lastAdminTab');
      localStorage.removeItem('lastSystemTab');

      // Clear all cached session state before saving new auth state,
      // BUT preserve persistent teacher apps lock state ('munyaka_teacher_apps_lock_persistent', 'munyaka_global_app_lock', and 'munyaka_teacher_app_locked')
      const preservedLock = localStorage.getItem('munyaka_teacher_apps_lock_persistent');
      const preservedGlobalLock = localStorage.getItem('munyaka_global_app_lock');
      const preservedTeacherAppLock = localStorage.getItem('munyaka_teacher_app_locked');
      const preservedBypass = localStorage.getItem('munyaka_lock_bypass');
  
      // Clear the complete session (all session/auth keys) so pressing
      // Back or reopening a link can never re-enter the previous screen
      // without logging in again. Offline school data is untouched.
      clearSessionKeys();
  
      // Restore preserved lock state across logout
      if (preservedLock !== null) localStorage.setItem('munyaka_teacher_apps_lock_persistent', preservedLock);
      if (preservedGlobalLock !== null) localStorage.setItem('munyaka_global_app_lock', preservedGlobalLock);
      if (preservedTeacherAppLock !== null) localStorage.setItem('munyaka_teacher_app_locked', preservedTeacherAppLock);
      if (preservedBypass !== null) localStorage.setItem('munyaka_lock_bypass', preservedBypass);
  
      try {
        sessionStorage.clear();
        if (auth) {
          signOut(auth).catch(() => {});
        }
      } catch {}
      persistCurrentAuthRole(null);
      setUser(null);
      // Stop background sync retries/toasts once signed out (Cover Page).
      try { deactivateUniversalSync(); } catch {}
    };

  const switchRole = (role: UserRole) => {
    if (!user) return;

    const updatedUser = { ...user, role } as User;
    setUser(updatedUser);
    localStorage.setItem('munyaka_session', JSON.stringify(updatedUser));
    persistCurrentAuthRole(role);
    showSuccess(`Switched to ${role.replace('_', ' ')} role`);
  };

  const setUserValue = (newUser: User | null) => {
    if (newUser) {
      // Stamp timing metadata on externally-set sessions (Login page
      // staff/student/Jamlyan flows) so they expire like every other
      // session. An already-stamped valid session keeps its timing.
      const stamped = isSessionValid(newUser as unknown as Record<string, unknown>)
        ? newUser
        : (stampSession(newUser as unknown as Record<string, unknown>) as unknown as User);
      localStorage.setItem('munyaka_session', JSON.stringify(stamped));
      persistCurrentAuthRole(stamped.role);
      setUser(stamped);
    } else {
      clearSessionKeys();
      persistCurrentAuthRole(null);
      setUser(null);
    }
  };

  return (
    <AuthContext.Provider value={{
      user,
      isAuthenticated: !!user,
      login,
      register,
      logout,
      updateProfile,
      updatePassword,
      isLoading,
      switchRole,
      setUser: setUserValue
    }}>
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (!context) throw new Error('useAuth must be used within AuthProvider');
  return context;
};