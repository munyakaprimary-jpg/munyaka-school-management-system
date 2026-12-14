/**
 * Role Normalization Utility
 *
 * Normalizes all legacy roles (including "owner", "super_admin", "school_admin",
 * "administrator", "superadmin", etc.) into a clean canonical set:
 * "admin", "teacher", "bursar", "librarian", "student", "support", etc.
 */
import { isFullAdmin } from '@/utils/roleGuard';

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

  if (norm.includes('teacher') || norm === 'staff' || norm === 'educator') {
    return 'teacher';
  }

  if (norm === 'bursar' || norm === 'accountant' || norm === 'finance') {
    return 'bursar';
  }

  if (norm === 'librarian' || norm === 'library_teacher') {
    return 'librarian';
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
  // Unified full-admin check: OWNER and ADMIN (plus super_admin,
  // school_admin, administrator, platform_owner, developer, HOI/DHOI)
  // share full administrative privileges everywhere. Delegates to the
  // centralized guard so no gate can drift back to admin-only.
  return isFullAdmin(roleOrUser);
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
    const norm = normalizeSystemRole(arg);
    if (norm) return norm;
  }
  return 'staff';
}

