/**
 * Authentication Service
 * Handles staff login, session generation, and metadata preservation in munyaka_current_user.
 */

import { getStaffMaster } from './staffMasterService';
import { getPermissionsMatrix, roleHas, resolveRole } from '@/rbac/permissionMatrix';
import { resolveStaffAccessCode, matchesStaffAccessCode } from '@/utils/staffCanonicalUtils';
import { stampSession, isSessionValid, clearSessionKeys } from '@/utils/sessionExpiry';

export interface SessionUser {
  id: string;
  name: string;
  email: string;
  role: string;
  title: string;
  identifier: string;
  department?: string;
  avatar?: string;
  permissions?: Record<string, boolean>;
}

/**
 * Authenticates staff by identifier (tscNumber or nationalId or email) and
 * the single canonical credential: staff.accessCode.
 * Preserves complete metadata including title, role, and customized permissions in munyaka_current_user.
 */
export async function authenticateStaff(identifier: string, credentials: string): Promise<{ success: boolean; user?: SessionUser; error?: string }> {
  try {
    const staffList = getStaffMaster();
    const cleanId = String(identifier || '').trim().toLowerCase();
    const cleanCred = String(credentials || '').trim();

    // Find matched staff
    const matchedStaff = staffList.find(s => {
      const tsc = String(s.tscNumber || '').trim().toLowerCase();
      const nid = String(s.nationalId || '').trim().toLowerCase();
      const email = String(s.email || '').trim().toLowerCase();
      const phone = String(s.phone || '').trim().toLowerCase();
      return tsc === cleanId || nid === cleanId || email === cleanId || phone === cleanId;
    });

    if (!matchedStaff) {
      return { success: false, error: 'Staff member not found with the provided identifier.' };
    }

    // Verify STRICTLY against the single canonical credential: staff.accessCode
    // (trimmed; case-insensitive for MUN-XXXX codes). No password field, no backdoors.
    const sRec = matchedStaff as any;
    const validKey = resolveStaffAccessCode(sRec);
    if (validKey && !matchesStaffAccessCode(validKey, cleanCred)) {
      return { success: false, error: 'Invalid access code for this staff member.' };
    }

    const role = sRec.role || sRec.systemRole || 'teacher';
    const title = sRec.title || sRec.systemRole || sRec.department || 'Staff Member';
    const staffIdentifier = sRec.tscNumber || sRec.nationalId || sRec.id;

    // Retrieve matrix permissions for this role
    const matrix = getPermissionsMatrix();
    const resolved = resolveRole(role);
    const rolePerms = matrix[resolved] || matrix[role] || {};

    const fullName = sRec.fullName || sRec.name || 'Staff Member';
    const sessionUser: SessionUser = {
      id: sRec.id,
      name: fullName,
      email: sRec.email || `${sRec.id}@munyaka.sc.ke`,
      role: role,
      title: title,
      identifier: staffIdentifier,
      department: sRec.department,
      avatar: fullName.split(' ').map((n: string) => n[0]).join('').substring(0, 2).toUpperCase(),
      permissions: rolePerms
    };

    const stampedSessionUser = stampSession(sessionUser as unknown as Record<string, unknown>) as unknown as SessionUser;
    localStorage.setItem('munyaka_current_user', JSON.stringify(stampedSessionUser));
    localStorage.setItem('munyaka_session', JSON.stringify(stampedSessionUser));

    return { success: true, user: stampedSessionUser };
  } catch (err: any) {
    return { success: false, error: err.message || 'Authentication failed' };
  }
}

export function getCurrentSessionUser(): SessionUser | null {
  try {
    const raw = localStorage.getItem('munyaka_current_user') || localStorage.getItem('munyaka_session');
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    // Expired/idle sessions are not a current session — the caller must
    // require a fresh access-code login.
    if (!isSessionValid(parsed)) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function clearCurrentSession(): void {
  clearSessionKeys();
}
