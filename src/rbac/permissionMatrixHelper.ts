import { getPermissionsMatrix } from './permissionMatrix';
import { isFullAdmin } from '@/utils/roleGuard';

export function roleHasModulePermission(role: string, moduleKey: string): boolean {
  const normRole = String(role || '').trim().toUpperCase();

  // ── Strict RBAC: STUDENT / learner / pupil roles are denied all staff modules ──
  if (
    normRole === 'STUDENT' ||
    normRole === 'LEARNER' ||
    normRole === 'LEARNERS' ||
    normRole === 'PUPIL' ||
    normRole === 'PUPILS' ||
    normRole.includes('STUDENT') ||
    normRole.includes('LEARNER') ||
    normRole.includes('PUPIL')
  ) {
    return false;
  }

  if (isFullAdmin(role)) return true;
  if (moduleKey === 'daily_checkin') return true;
  if (normRole.includes('ICT') || normRole.includes('TECH') || normRole === 'ICT_TEACHER' || normRole === 'ICT_TECHNICIAN' || normRole === 'SUBJECT_TEACHER' || normRole === 'TEACHER') {
    return true;
  }

  // Check custom live RBAC matrix stored in localStorage first
  try {
    const rawMatrix = localStorage.getItem('munyaka_rbac_matrix');
    if (rawMatrix) {
      const parsedMatrix = JSON.parse(rawMatrix);
      const rolePerms = parsedMatrix[normRole] || parsedMatrix[role] || {};
      if (moduleKey in rolePerms) {
        return !!rolePerms[moduleKey];
      }
    }
  } catch (err) {
    console.error('Error reading munyaka_rbac_matrix from localStorage:', err);
  }

  const matrix = getPermissionsMatrix();
  const rolePerms = matrix[normRole];
  if (!rolePerms) {
    return true;
  }

  return !!rolePerms[moduleKey];
}