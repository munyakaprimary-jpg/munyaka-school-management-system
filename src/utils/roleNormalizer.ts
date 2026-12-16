/**
 * Role Normalization Utility
 *
 * Normalizes all legacy roles (including "owner", "super_admin", "school_admin",
 * "administrator", "superadmin", etc.) into a clean canonical set:
 * "admin", "teacher", "bursar", "librarian", "student", "support", etc.
 */

export function normalizeSystemRole(rawRole: string | undefined | null): string {
  const norm = String(rawRole || '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (!norm) return 'staff';

  if (
    norm === 'jamlyan_analytics' ||
    norm === 'jamlyan' ||
    norm === 'analytics'
  ) {
    return 'jamlyan_analytics';
  }

  if (
    norm === 'platform_owner' ||
    norm === 'super_owner' ||
    norm === 'jamlyan_admin' ||
    norm === 'owner' ||
    norm === 'super_admin' ||
    norm === 'superadmin'
  ) {
    return 'platform_owner';
  }

  if (
    norm === 'school_admin' ||
    norm === 'administrator' ||
    norm === 'admin' ||
    norm === 'hoi'
  ) {
    return 'admin';
  }

  // Dedicated specialist teacher roles MUST be checked before the generic
  // "teacher" catch-all below — "library_teacher" and "ict_teacher" both
  // contain "teacher", so checking the catch-all first collapsed them into
  // the homeroom Teacher Dashboard / standard teacher menu.
  if (norm === 'librarian' || norm === 'library_teacher' || norm.includes('library')) {
    return 'librarian';
  }

  if (norm.includes('ict')) {
    return 'ict_teacher';
  }

  if (norm.includes('teacher') || norm === 'staff' || norm === 'educator') {
    return 'teacher';
  }

  if (norm === 'bursar' || norm === 'accountant' || norm === 'finance') {
    return 'bursar';
  }

  if (norm === 'student' || norm === 'learner' || norm === 'pupil') {
    return 'student';
  }

  return norm;
}

export function isJamlyanAnalyticsRole(roleOrUser: any): boolean {
  const raw = typeof roleOrUser === 'string' ? roleOrUser : (roleOrUser?.role || roleOrUser?.systemRole || roleOrUser?.userType || '');
  const norm = normalizeSystemRole(raw);
  return norm === 'jamlyan_analytics';
}

export function isAdminRole(roleOrUser: any): boolean {
  const raw = typeof roleOrUser === 'string' ? roleOrUser : (roleOrUser?.role || roleOrUser?.systemRole || roleOrUser?.userType || '');
  const norm = normalizeSystemRole(raw);
  return norm === 'admin' || norm === 'platform_owner';
}

export function isPlatformOwnerRole(roleOrUser: any): boolean {
  const raw = typeof roleOrUser === 'string' ? roleOrUser : (roleOrUser?.role || roleOrUser?.systemRole || roleOrUser?.userType || '');
  const norm = normalizeSystemRole(raw);
  return norm === 'platform_owner';
}

export function isBursarRole(roleOrUser: any): boolean {
  const raw = typeof roleOrUser === 'string' ? roleOrUser : (roleOrUser?.role || roleOrUser?.systemRole || roleOrUser?.userType || '');
  const norm = normalizeSystemRole(raw);
  return norm === 'bursar';
}

export function isLibrarianRole(roleOrUser: any): boolean {
  const raw = typeof roleOrUser === 'string' ? roleOrUser : (roleOrUser?.role || roleOrUser?.systemRole || roleOrUser?.userType || '');
  const norm = normalizeSystemRole(raw);
  return norm === 'librarian';
}

export function isClassTeacherRole(roleOrUser: any): boolean {
  const raw = typeof roleOrUser === 'string' ? roleOrUser : (roleOrUser?.role || roleOrUser?.systemRole || roleOrUser?.userType || '');
  const norm = normalizeSystemRole(raw);
  return norm === 'teacher';
}

export function isSubjectTeacherRole(roleOrUser: any): boolean {
  const raw = typeof roleOrUser === 'string' ? roleOrUser : (roleOrUser?.role || roleOrUser?.systemRole || roleOrUser?.userType || '');
  const norm = normalizeSystemRole(raw);
  return norm === 'teacher';
}

export function isIctTeacherRole(roleOrUser: any): boolean {
  const raw = typeof roleOrUser === 'string' ? roleOrUser : (roleOrUser?.role || roleOrUser?.systemRole || roleOrUser?.userType || '');
  const norm = String(raw || '').trim().toLowerCase();
  return norm.includes('ict');
}

export function normalizeStaffRole(...args: any[]): string {
  for (const arg of args) {
    // Skip empty candidates: normalizeSystemRole('') yields 'staff', so
    // returning on the first non-empty *result* would let an empty early
    // field mask a later field carrying the real role (e.g. a librarian
    // whose role lives only in `category`).
    if (arg === undefined || arg === null || String(arg).trim() === '') continue;
    const norm = normalizeSystemRole(arg);
    if (norm) return norm;
  }
  return 'staff';
}

