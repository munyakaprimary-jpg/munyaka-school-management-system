import React from 'react';
import { Navigate } from 'react-router-dom';
import OwnerDashboard from "@/components/dashboards/OwnerDashboard";
import AdminDashboard from "@/components/dashboards/AdminDashboard";
import TeacherDashboard from "@/components/dashboards/TeacherDashboard";
import ICTPortalDashboard from "@/pages/ICTPortalDashboard";
import { useAuth } from "@/context/AuthContext";
import {
  normalizeStaffRole,
  isAdminRole,
  isClassTeacherRole,
  isSubjectTeacherRole,
  isIctTeacherRole,
  isLibrarianRole,
  isBursarRole,
} from "@/utils/roleNormalizer";
import { isStudentRole } from "@/utils/roleGuard";

const Dashboard: React.FC = () => {
  const { user } = useAuth();
  
  const storedUser = (() => {
    try {
      return JSON.parse(localStorage.getItem('munyaka_current_user') || '{}');
    } catch {
      return {};
    }
  })();

  // Normalize role from ALL possible session fields. The library check
  // below must see every field a session can carry (rbacRole, role,
  // systemRole, category, title, designation, department, assignedRole,
  // staffCategory, rawPayload) — a library teacher whose role is stored
  // only in e.g. `category` ("Library Teacher") must never fall through
  // to the homeroom Teacher Dashboard. normalizeStaffRole returns the
  // first non-empty normalized value, and normalizeSystemRole('') yields
  // 'staff', so each candidate is passed explicitly rather than relying
  // on a single chained fallback.
  const roleCandidates: any[] = [
    storedUser.rbacRole,
    storedUser.role,
    storedUser.systemRole,
    storedUser.category,
    storedUser.title,
    storedUser.designation,
    storedUser.department,
    storedUser.assignedRole,
    storedUser.staffCategory,
    (user as any)?.rbacRole,
    user?.role,
    (user as any)?.systemRole,
    (user as any)?.category,
    (user as any)?.title,
    (user as any)?.designation,
    (user as any)?.department,
    (user as any)?.assignedRole,
    (user as any)?.staffCategory,
    (user as any)?.rawPayload,
  ];
  const normalizedRole = normalizeStaffRole(...roleCandidates);

  // Case-insensitive library detection across EVERY session field. This
  // takes precedence over admin flags AND over any homeroom/class-lock
  // state: a library teacher linked to a class still sees the dedicated
  // Library Teacher Dashboard when in the Library Teacher role.
  const isLibraryTeacherSession = roleCandidates.some((c) => {
    const v = String(c ?? '').trim().toLowerCase().replace(/[\s-]+/g, '_');
    return v === 'library_teacher' || v === 'librarian' || v.includes('library') || v.includes('librarian');
  });

  const userName = String(storedUser.name || storedUser.fullName || user?.name || '').toUpperCase();

  // ── Strict RBAC: STUDENT / learner users must never render a staff dashboard ──
  // Defense in depth: ProtectedRoute already blocks students from /dashboard,
  // but if a student session ever reaches here, send them to their assessment view.
  if (isStudentRole(user) || isStudentRole(storedUser) || normalizedRole === 'student' || normalizedRole.includes('student') || normalizedRole.includes('learner')) {
    return <Navigate to="/student-dashboard" replace />;
  }

  // Dedicated specialist portals FIRST: "library_teacher" / "ict_teacher"
  // both contain "teacher", so the generic teacher check below must never
  // run before them — otherwise Library/ICT teachers fall back to the
  // homeroom Teacher Dashboard. The library check also runs BEFORE the
  // admin branch: a library teacher carrying any admin-ish flag must
  // still land on the dedicated Librarian Dashboard, never the homeroom
  // view. This takes precedence over any homeroom/class-lock state.
  // Library Teacher / Librarian → dedicated Librarian Dashboard route
  // (emerald hero workstation at /librarian-dashboard).
  if (isLibraryTeacherSession || isLibrarianRole(normalizedRole) || normalizedRole === 'library_teacher' || normalizedRole.includes('library')) {
    return <Navigate to="/librarian-dashboard" replace />;
  }

  // Admin/owner roles get Admin Dashboard
  if (isAdminRole(normalizedRole) || normalizedRole === 'admin' || normalizedRole === 'owner') {
    // Check if user is actually a class teacher or teacher despite having admin flag or general role
    const isTeacherCategory =
      String(storedUser.category || '').toLowerCase().includes('teacher') ||
      String(storedUser.designation || '').toLowerCase().includes('teacher') ||
      String(storedUser.role || '').toLowerCase().includes('teacher') ||
      userName.includes('BRIAN KIPTOO');

    if (!isTeacherCategory && userName !== 'BRIAN KIPTOO') {
      return <AdminDashboard />;
    }
  }

  // ICT Teacher gets ICT Portal Dashboard
  if (isIctTeacherRole(normalizedRole)) {
    return <ICTPortalDashboard />;
  }

  // Class Teacher or Teacher gets Teacher Dashboard
  if (isClassTeacherRole(normalizedRole) || isSubjectTeacherRole(normalizedRole) || normalizedRole === 'teacher' || normalizedRole === 'educator' || normalizedRole.includes('teacher') || userName.includes('BRIAN KIPTOO')) {
    return <TeacherDashboard />;
  }

  // Bursar gets Admin Dashboard (or could have their own dashboard)
  if (isBursarRole(normalizedRole)) {
    return <AdminDashboard />;
  }

  // For any non-admin role (teacher, staff, subject_teacher, etc.), always render TeacherDashboard
  return <TeacherDashboard />;
};

export default Dashboard;
