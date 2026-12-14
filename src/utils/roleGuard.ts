/**
 * Centralized RBAC Role Guard
 *
 * Single source of truth for role-based access decisions in the Munyaka
 * Primary & JS app. All role checks should normalize through this module so
 * that STUDENT (and any other non-staff) users can never slip into the
 * Teacher Portal through fallback or unnormalized role values.
 *
 * FULL-ADMIN UNIFICATION: `owner`, `admin`, `super_admin`, `school_admin`,
 * `administrator`, `platform_owner`, `developer`, `hoi` and `dhoi` are ONE
 * privilege class — full administrative privileges everywhere (sidebar
 * menus, Admin & Control Center, header Sync/Pull, poster pinning &
 * moderation, staff allocation, settings, backup/restore). Every gate must
 * use `isFullAdmin` instead of ad-hoc `role === 'admin'` checks so the same
 * access code behaves identically on Dyad, Vercel and the Android APK.
 */

/** Paths a STUDENT (learner) is allowed to access. */
export const STUDENT_ALLOWED_PATHS = [
  '/student-assessment',
  '/assessments/student',
  '/assessments/list',
];

/**
 * Normalize any raw role string from any source into a canonical lowercase
 * RBAC key. Checks the common field names used across auth state, staff
 * directory records, and session payloads: `role`, `userType`, `accountType`,
 * `staffRole`, `systemRole`, `category`, `designation`.
 */
export function normalizeRoleFromUser(user: any): string {
  if (!user) return '';
  const candidates = [
    user.role,
    user.userType,
    user.accountType,
    user.staffRole,
    user.systemRole,
    user.category,
    user.designation,
  ];
  for (const c of candidates) {
    const v = String(c ?? '').trim().toLowerCase();
    if (v) return v;
  }
  return '';
}

/**
 * True when the normalized role represents a STUDENT / learner / pupil.
 * Catches raw values like "STUDENT", "student", "Learner", "LEARNER",
 * "Pupil", "pupil", "Class Student", etc.
 */
export function isStudentRole(userOrRole: any): boolean {
  const raw = typeof userOrRole === 'string' ? userOrRole : normalizeRoleFromUser(userOrRole);
  const norm = String(raw || '').trim().toLowerCase();
  if (!norm) return false;
  const upper = norm.toUpperCase();
  const isStudentish =
    upper === 'STUDENT' ||
    upper === 'LEARNER' ||
    upper === 'LEARNERS' ||
    upper === 'PUPIL' ||
    upper === 'PUPILS' ||
    upper === 'LEARNING' ||
    upper === 'LEARNERSHIP';
  const containsStudent = norm.includes('student') || norm.includes('learner') || norm.includes('pupil');
  return isStudentish || containsStudent;
}

/**
 * True when the user is a staff member allowed into the Teacher Portal
 * (teachers, head teachers, deputy head, admin, owner, etc.).
 * Students and all other non-staff roles are denied.
 */
export function isStaffPortalRole(userOrRole: any): boolean {
  const raw = typeof userOrRole === 'string' ? userOrRole : normalizeRoleFromUser(userOrRole);
  const norm = String(raw || '').trim().toLowerCase();
  if (!norm) return false;
  const upper = norm.toUpperCase();
  const isStaffish =
    upper === 'TEACHER' ||
    upper === 'CLASS_TEACHER' ||
    upper === 'SUBJECT_TEACHER' ||
    upper === 'HEAD_TEACHER' ||
    upper === 'SENIOR_TEACHER' ||
    upper === 'DEPUTY_HEAD_TEACHER' ||
    upper === 'HOI' ||
    upper === 'DHOI' ||
    upper === 'ADMIN' ||
    upper === 'OWNER' ||
    upper === 'SUPER_ADMIN' ||
    upper === 'SCHOOL_ADMIN' ||
    upper === 'DEVELOPER' ||
    upper === 'SUPERADMIN' ||
    upper === 'ACCOUNTANT' ||
    upper === 'BURSAR' ||
    upper === 'LIBRARY_TEACHER' ||
    upper === 'LIBRARIAN' ||
    upper === 'ICT_TEACHER' ||
    upper === 'ICT_TECHNICIAN' ||
    upper === 'LAB_TEACHER' ||
    upper === 'STORE_MASTER' ||
    upper === 'STOREKEEPER' ||
    upper === 'SUPPORT_STAFF' ||
    upper === 'SUPPORT' ||
    upper === 'STAFF' ||
    upper === 'NON_TEACHING';
  const containsStaffish = norm.includes('teacher') || norm.includes('staff') || norm.includes('admin') || norm.includes('owner') || norm.includes('librarian') || norm.includes('ict') || norm.includes('bursar') || norm.includes('accountant') || norm.includes('store') || norm.includes('support');
  return isStaffish || containsStaffish;
}

/**
 * True when the user is allowed to view the Teacher Portal.
 * Students and any non-staff/non-teacher role are denied.
 */
export function canAccessTeacherPortal(userOrRole: any): boolean {
  if (isStudentRole(userOrRole)) return false;
  return isStaffPortalRole(userOrRole);
}

/* ── Full-admin unification ──────────────────────────────────────────────── */

/** Canonical full-admin role tokens (lowercase, whitespace/underscore normalized). */
export const FULL_ADMIN_ROLE_TOKENS = [
  'owner',
  'admin',
  'super_admin',
  'superadmin',
  'school_admin',
  'administrator',
  'platform_owner',
  'developer',
  'hoi',
  'dhoi',
  'head_teacher',
  'headteacher',
  'principal',
  'deputy_head',
  'deputy_principal',
] as const;

/** Role tokens that must NEVER be treated as full admin, even if a stale
 *  admin flag rides along on the session (mirrors Layout/ProtectedRoute). */
const NON_ADMIN_ROLE_TOKENS = [
  'teacher',
  'class_teacher',
  'subject_teacher',
  'senior_teacher',
  'ict_teacher',
  'lab_teacher',
  'library_teacher',
  'librarian',
  'bursar',
  'accountant',
  'store_master',
  'storekeeper',
  'staff',
  'support',
  'support_staff',
  'non_teaching',
  'driver',
  'student',
  'learner',
  'pupil',
  'parent',
  'guardian',
  'jamlyan_analytics',
  'jamlyan',
  'analytics',
] as const;

const normalizeRoleToken = (raw: any): string =>
  String(raw ?? '').trim().toLowerCase().replace(/[\s-]+/g, '_');

/**
 * Collect every role-ish token carried by a user/session/staff record
 * (role, rbacRole, systemRole, category, designation, title, userType,
 * accountType, staffRole). Used so a full-admin record stored under ANY
 * field name is recognized.
 */
export function roleTokensOf(userOrRole: any): string[] {
  if (!userOrRole) return [];
  if (typeof userOrRole === 'string') {
    const t = normalizeRoleToken(userOrRole);
    return t ? [t] : [];
  }
  const fields = [
    userOrRole.role,
    userOrRole.rbacRole,
    userOrRole.systemRole,
    userOrRole.category,
    userOrRole.designation,
    userOrRole.title,
    userOrRole.userType,
    userOrRole.accountType,
    userOrRole.staffRole,
  ];
  return fields.map(normalizeRoleToken).filter(Boolean);
}

/**
 * THE full-admin check. OWNER and ADMIN (and every alias above) share full
 * administrative privileges app-wide. A teacher/bursar/librarian/student
 * designation always wins over a stale admin flag on the same record.
 */
export function isFullAdmin(userOrRole: any): boolean {
  const tokens = roleTokensOf(userOrRole);
  if (tokens.length === 0) return false;
  if (tokens.some((t) => NON_ADMIN_ROLE_TOKENS.includes(t as any) || t.includes('teacher'))) {
    return false;
  }
  return tokens.some(
    (t) =>
      (FULL_ADMIN_ROLE_TOKENS as readonly string[]).includes(t) ||
      t.includes('admin') ||
      t === 'owner' ||
      t.includes('owner'),
  );
}

/** Back-compat alias — same unified check. */
export const isAdminUser = isFullAdmin;

/**
 * Resolve the canonical display identity (name + role) for a session user
 * from the synced staff store. The staff record matched by email / id /
 * staffId / accessCode / name is the single source of truth, so the same
 * access code shows the same name and role on Dyad, Vercel and the APK.
 * Returns null when no staff record matches (caller keeps its session).
 */
export function resolveSessionIdentityFromStaff(
  sessionUser: any,
  staffList: any[],
): { name: string; role: string; staff: any } | null {
  if (!sessionUser || !Array.isArray(staffList) || staffList.length === 0) return null;
  const emailKey = String(sessionUser.email || '').trim().toLowerCase();
  const idKey = String(sessionUser.id || '').trim().toLowerCase();
  const staffIdKey = String(sessionUser.staff_id || sessionUser.staffId || '').trim().toLowerCase();
  const accessKey = String(sessionUser.accessCode || '').trim().toLowerCase();
  const nameKey = String(sessionUser.name || '').trim().toUpperCase();

  const matched = staffList.find((s: any) => {
    if (!s) return false;
    const sEmail = String(s.email || '').trim().toLowerCase();
    const sId = String(s.id || '').trim().toLowerCase();
    const sStaffId = String(s.staffId || s.staff_id || '').trim().toLowerCase();
    const sAccess = String(s.accessCode || '').trim().toLowerCase();
    const sName = String(s.name || s.fullName || '').trim().toUpperCase();
    return (
      (emailKey && sEmail === emailKey) ||
      (idKey && (sId === idKey || sStaffId === idKey)) ||
      (staffIdKey && sStaffId === staffIdKey) ||
      (accessKey && sAccess === accessKey) ||
      (nameKey && sName === nameKey)
    );
  });
  if (!matched) return null;

  const name = String(matched.name || matched.fullName || '').trim();
  const role = String(
    matched.role || matched.category || matched.title || matched.designation || matched.systemRole || '',
  ).trim();
  return { name, role, staff: matched };
}
