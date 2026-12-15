/**
 * Role → post-login landing page.
 *
 * Every return value MUST be a real route registered in App.tsx.
 * The previous mapping returned legacy paths (`/teacher-dashboard`,
 * `/library-dashboard`, `/finance-dashboard`, …) that no longer exist,
 * so staff/teacher logins landed on the catch-all "Page not found"
 * screen. All staff roles now land on the active dashboard (`/dashboard`
 * — the same destination as the NotFound "Go to Dashboard" button and
 * the `/` route), students on `/student-dashboard`, and parents on
 * `/portal`. Legacy dashboard paths are aliased to `/dashboard` in
 * App.tsx so old bookmarks/fallbacks can never hit NotFound either.
 */
export function getRoleLandingPage(role: string | undefined | null, _unused?: any, _user?: any): string {
  if (!role) return '/dashboard';
  const cleanRole = role.toLowerCase().trim();

  // Students / learners → their dedicated dashboard (real route).
  if (cleanRole.includes('student') || cleanRole.includes('pupil') || cleanRole.includes('learner')) {
    return '/student-dashboard';
  }

  // Parents / guardians → parent portal (real route: /portal).
  if (cleanRole.includes('parent') || cleanRole.includes('guardian')) {
    return '/portal';
  }

  // Everyone else — admin, owner, HOI/DHOI, head/senior teacher, all
  // teacher & teaching-staff roles, bursar/accountant, librarian,
  // ICT/lab/store/support staff — lands directly on the active
  // dashboard. Dashboard.tsx renders the role-appropriate view.
  return '/dashboard';
}
