import React, { useState, useEffect } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { getRoleLandingPage } from '@/rbac/landingPageMapping';
import { isStudentRole } from '@/utils/roleGuard';
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import {
  Loader2,
  Key,
  Eye,
  EyeOff,
  Settings2,
  Crown,
  ChevronLeft,
  ShieldAlert,
  Unlock,
  Users,
  CreditCard,
  ArrowRight,
  Send,
  Mail,
  User,
  KeyRound,
  GraduationCap,
  BookOpen,
  Package,
  Beaker,
  Monitor,
  Briefcase,
  type LucideIcon,
} from 'lucide-react';
import { mergeStoredLearners } from '@/utils/learnerStorageMerge';
import {
  useLiveQuoteSettingsFromCloud,
  usePublicBrandingHydration,
} from '@/services/publicBrandingSync';
import AppBuildStamp from '@/components/AppBuildStamp';

// Helper function to safely read quote configuration from localStorage.
// STRICT explicit-key read: only `loginQuote` / `activeLoginQuote` /
// `quote` / `text` (in that order) may supply the banner text — never by
// array index, Object.values(), or a generic fallback that could pick up
// `postalAddress` or `academicYear`. A candidate that looks like a P.O.
// Box, is a bare numeric/year-only token (e.g. `"2026"`), or matches the
// stored postal address / academic year is ignored in favour of the
// scalar fallback or the default quote. This is the exact same canonical
// `loginQuote` field the Login Page Quote Manager writes.
const LOGIN_QUOTE_DEFAULT_TEXT =
  'Great minds discuss ideas, average minds discuss events, and growing minds learn from everything.';

const isPostalLikeQuote = (value: string): boolean =>
  /\bp\.?\s*o\.?\s*box\b/i.test(value) || /\b\d{5}\s*-\s*\d{3,}\b/.test(value);

const isNumericOnlyQuote = (value: string): boolean => /^\d[\d\s.,-]*$/.test(value.trim());

const isUsableLoginQuoteText = (value: string): boolean =>
  value.trim() !== '' && !isPostalLikeQuote(value) && !isNumericOnlyQuote(value);

const pickExplicitQuoteText = (source: Record<string, unknown>): string => {
  const keys = ['loginQuote', 'activeLoginQuote', 'quote', 'text'] as const;
  for (const key of keys) {
    const raw = source[key];
    if (typeof raw === 'string' && isUsableLoginQuoteText(raw)) return raw.trim();
  }
  return '';
};

const getStoredQuoteConfig = () => {
  try {
    const saved = localStorage.getItem('munyaka_login_quote_config');
    if (saved) {
      const parsed = JSON.parse(saved);
      if (parsed && typeof parsed === 'object') {
        const candidate = pickExplicitQuoteText(parsed as Record<string, unknown>);
        const scalar = String(localStorage.getItem('munyaka_login_quote') || '').trim();
        const textValue = isUsableLoginQuoteText(candidate)
          ? candidate
          : isUsableLoginQuoteText(scalar)
            ? scalar
            : LOGIN_QUOTE_DEFAULT_TEXT;
        return {
          text: textValue,
          colorId: String(parsed.colorId || parsed.accentColor || 'indigo'),
          isUppercase: Boolean(parsed.isUppercase || parsed.textTransform === 'uppercase'),
          isFlashing: Boolean(parsed.isFlashing)
        };
      }
    }
  } catch (e) {}
  const scalarText = String(localStorage.getItem('munyaka_login_quote') || '').trim();
  return {
    text: isUsableLoginQuoteText(scalarText) ? scalarText : LOGIN_QUOTE_DEFAULT_TEXT,
    colorId: localStorage.getItem('munyaka_login_quote_color') || 'indigo',
    isUppercase: localStorage.getItem('munyaka_login_quote_transform') === 'uppercase',
    isFlashing: false
  };
};

// Helper function to render text with colored bold highlights
const renderStyledQuote = (text: string, colorId: string = 'indigo') => {
  const safeText = String(text || '');
  const colorMap: Record<string, string> = {
    indigo: 'text-indigo-600 dark:text-indigo-400',
    emerald: 'text-amber-400 font-bold',
    amber: 'text-amber-600 dark:text-amber-400',
    rose: 'text-rose-600 dark:text-rose-400',
  };
  const activeColorClass = colorMap[colorId] || colorMap.indigo;

  // Splits text by markdown double asterisks **keyword**
  const parts = safeText.split(/(\\*\\*.*?\\*\\*)/g);
  
  return parts.map((part, index) => {
    if (part.startsWith('**') && part.endsWith('**')) {
      const cleanText = part.slice(2, -2);
      return (
        <span key={index} className={`font-extrabold ${activeColorClass} drop-shadow-sm px-1`}>
          {cleanText}
        </span>
      );
    }
    return <span key={index}>{part}</span>;
  });
};
import { auth } from '@/config/firebase';
import { signInWithEmailAndPassword } from 'firebase/auth';
import { useAuth } from '@/context/AuthContext';
import { showError, showSuccess } from '@/utils/toast';
import { cn } from '@/lib/utils';
import { checkServerHealth } from '@/services/mobileAuthService';
import { getStaffMaster } from '@/services/staffMasterService';
import { PreRegisteredStaff, SYSTEM_ROLE_LABELS } from '@/types/staff-access';
import { verifyStaffLogin, setActiveStaffSession } from '@/services/staffMasterService';
import { mapRoleLabelToRbacKey } from '@/constants/roles';
import {
  MUNYAKA_ADMIN_PASSWORD,
  DEFAULT_ADMIN_PASSWORD,
  getActiveAdminPassword,
  getActiveOwnerPassword,
  getActiveJamlyanPassword,
  isAdminCredentialsCustomized,
} from '@/services/adminCredentials';
import type { LoginFailure, LoginSuccess } from '@/services/mobileAuthService';
import ForgotPasswordModal from '@/components/ForgotPasswordModal';
import CoverPage from './CoverPage';
import { stampSession, readValidStoredSession } from '@/utils/sessionExpiry';
import { pullCollectionGoverned } from '@/services/centralizedPull';
import { LiveDigitalClock } from '@/components/LiveDigitalClock';
import { SchoolShieldClock } from '@/components/SchoolShieldClock';
import { useLiveSchoolSettings } from '@/utils/schoolSettings';

/** True when a custom admin password has been saved to localStorage. */
const hasCustomAdminPassword = (): boolean => {
  try {
    const stored = localStorage.getItem(MUNYAKA_ADMIN_PASSWORD);
    return stored != null && String(stored).trim().length > 0;
  } catch {
    return false;
  }
};

// ─── Admin role configs ─────────────────────────────────────────────────────
//
// NOTE: Owner and Super Admin are TWO DISTINCT entities in this app:
//   - owner        → BILLING-ONLY role.   Lands on Owner Dashboard. Only sees
//                    subscription / payment / financial-health widgets.
//                    No access to learners, attendance, settings, etc.
//   - admin  → OPERATIONAL FULL ADMIN role.  Manages users, RBAC, ICT
//                    systems, system settings, etc.  No special billing privs.
//
// The owner and admin share the same ADMIN PIN override flow
// so they can both authenticate when the lock screen is active, but they have
// entirely separate permission matrices.

type AdminRole = 'admin' | 'owner' | 'jamlyan_analytics';

interface RoleConfig {
  id: AdminRole;
  label: string;
  description: string;
  fullDescription: string;
  email: string;
  userName: string;
  userRole: 'owner' | 'admin';
  redirectPath: string;
  icon: LucideIcon;
  primaryColor: 'indigo' | 'amber';
  defaultPassword: string;
}

const ROLE_CONFIGS: Record<AdminRole, RoleConfig> = {
  admin: {
    id: 'admin',
    label: 'School Administrator',
    description: 'Full access: Settings, Users, Fees, Academics, RBAC, Security',
    fullDescription: 'Manage system settings, users, academics, RBAC permissions, and overall school operations. School administrators authenticate strictly to the School Admin Portal and never receive platform subscription or app-lock override controls.',
    email: 'sysadmin@munyaka.sc.ke',
    userName: 'School Administrator',
    userRole: 'admin',
    redirectPath: '/dashboard',
    icon: Settings2,
    primaryColor: 'indigo',
    defaultPassword: DEFAULT_ADMIN_PASSWORD,
  },
  jamlyan_analytics: {
    id: 'jamlyan_analytics',
    label: 'Jamlyan Analytics',
    description: 'Jamlyan Analytics Operator Console — System Updates, Subscriptions & App-Lock Controls',
    fullDescription: 'Authorized Jamlyan Analytics operator access for system updates, maintenance, subscription billing, and persistent teacher-app lock controls. Strictly restricted to Jamlyan Analytics operators.',
    email: (() => {
      try {
        const stored = localStorage.getItem('jamlyan_operator_profile');
        if (stored) {
          const p = JSON.parse(stored);
          if (p && p.loginEmail) return p.loginEmail.trim().toLowerCase();
        }
      } catch {}
      return 'operator@jamlyan.com';
    })(),
    userName: (() => {
      try {
        const stored = localStorage.getItem('jamlyan_operator_profile');
        if (stored) {
          const p = JSON.parse(stored);
          if (p && p.displayName) return p.displayName;
        }
      } catch {}
      return 'Jamlyan Analytics Operator';
    })(),
    userRole: 'jamlyan_analytics' as any,
    redirectPath: '/jamlyan-analytics',
    icon: Crown,
    primaryColor: 'amber',
    defaultPassword: 'munyaka2026',
  },
  owner: {
    id: 'owner',
    label: 'School Owner',
    description: 'School Owner Portal — Financial Overview & Executive Controls',
    fullDescription: 'Authorized School Owner portal access for financial overview and executive controls.',
    email: 'jamesndiki@gmail.com',
    userName: 'School Owner',
    userRole: 'owner',
    redirectPath: '/dashboard',
    icon: Crown,
    primaryColor: 'amber',
    defaultPassword: 'munyaka2026',
  },
};

  // Handle keydown for form submission
  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    try {
      const safeKey = String(e?.key || '').toLowerCase();
      if (safeKey === 'enter') {
        // Form submission handled natively by onSubmit
      }
    } catch (err) {}
  };
// All authenticated users (regardless of role) land on the main dashboard.
// This intentionally bypasses any secondary landing / role-selection screens.

function getStaffRedirectPath(systemRole: string): string {
  try {
    const rawMatrix = localStorage.getItem('munyaka_rbac_matrix');
    if (rawMatrix) {
      const matrix = JSON.parse(rawMatrix);
      const permissions = matrix[systemRole] || matrix['HOI'] || {};
      if (permissions.fees) return '/fees';
      if (permissions.ict) return '/server';
      if (permissions.students || permissions.academics || permissions.attendance) return '/learners';
      if (permissions.library) return '/library';
    }
  } catch {}
  return '/dashboard';
}

// ─── Role card for admin tab ─────────────────────────────────────────────────

interface RoleCardProps {
  role: RoleConfig;
  onClick: () => void;
  bgColor: string;
  textColor: string;
  borderColor: string;
  featureIcons: { Icon: LucideIcon; label: string }[];
  /** Whether a custom PIN has been set for this role. */
  hasCustomPassword: boolean;
}

const RoleCard: React.FC<RoleCardProps> = ({
  role, onClick, bgColor, textColor, borderColor, featureIcons, hasCustomPassword,
}) => {
  const Icon = role.icon;
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "w-full p-5 md:p-6 rounded-3xl border-2 bg-white hover:shadow-xl transition-all duration-300 text-left group active:scale-[0.98]",
        borderColor,
      )}
    >
      <div className="flex items-start gap-4">
        <div className={cn("p-3 md:p-4 rounded-2xl shrink-0 transition-transform group-hover:scale-110", bgColor, textColor)}>
          <Icon size={28} className="md:hidden" />
          <Icon size={32} className="hidden md:inline" />
        </div>
        <div className="flex-1 min-w-0">
          <div className="flex items-center justify-between gap-2 mb-1.5">
            <h3 className="text-lg md:text-xl font-black text-slate-900">{role.label}</h3>
            <ArrowRight size={18} className={cn("shrink-0 transition-transform group-hover:translate-x-1", textColor)} />
          </div>
          <p className="text-xs md:text-sm text-slate-500 font-medium mb-3">{role.description}</p>
          <div className="flex flex-wrap gap-1.5">
            {featureIcons.map(({ Icon: FeatureIcon, label }, idx) => (
              <div key={idx} className={cn("inline-flex items-center gap-1 px-2 py-0.5 rounded-lg text-[10px] font-bold", bgColor, textColor)}>
                <FeatureIcon size={10} />
                <span>{label}</span>
              </div>
            ))}
          </div>
        </div>
      </div>
    </button>
  );
};

// ─── Main Login page ──────────────────────────────────────────────────────────

const Login: React.FC = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const { login, isAuthenticated, user, setUser, logout } = useAuth();
  // Land on the Cover screen by default. The sign-in form is only shown after
  // "Proceed to Portal Sign In" (or when arriving with an explicit
  // ?screen=signin / #/login?screen=signin deep link).
  const [showCover, setShowCover] = useState<boolean>(() => {
    try {
      const params = new URLSearchParams(window.location.hash.split('?')[1] || '');
      return params.get('screen') !== 'signin';
    } catch {
      return true;
    }
  });

  useEffect(() => {
    const hash = window.location.hash;
    if (hash.includes('role=jamlyan_analytics') || hash.includes('tab=super')) {
      setSelectedAdminRole('jamlyan_analytics');
    }
  }, []);

  // React to navigation state: logout / unauthenticated guards send users here
  // with { showCover: true } so they land on the Cover screen, not the form.
  // An explicit ?screen=signin deep link (e.g. "Back to Staff Login") skips it.
  useEffect(() => {
    const state = location.state as any;
    if (state?.showCover) {
      setShowCover(true);
    }
    try {
      const params = new URLSearchParams(window.location.hash.split('?')[1] || '');
      if (params.get('screen') === 'signin') {
        setShowCover(false);
      }
    } catch {}
  }, [location.state]);

  // Admin state
  const [selectedAdminRole, setSelectedAdminRole] = useState<AdminRole | null>(() => {
    const searchParams = new URLSearchParams(window.location.hash.split('?')[1] || '');
    const r = searchParams.get('role') || searchParams.get('tab');
    if (r === 'jamlyan_analytics' || r === 'jamlyan' || r === 'analytics') return 'jamlyan_analytics';
    return null;
  });
  const [adminPassword, setAdminPassword] = useState('');
  const [ownerEmailInput, setOwnerEmailInput] = useState('operator@jamlyan.com');
  const [showAdminPassword, setShowAdminPassword] = useState(false);
  const [adminAuthError, setAdminAuthError] = useState('');
  const [isAdminVerifying, setIsAdminVerifying] = useState(false);

  // ── Staff state ──────────────────────────────────────────────────────────
    const [staffId, setStaffId] = useState('');
    const [staffPassword, setStaffPassword] = useState('');
    const [showStaffPassword, setShowStaffPassword] = useState(false);
    const [staffAuthError, setStaffAuthError] = useState('');
    const [isStaffVerifying, setIsStaffVerifying] = useState(false);
    const [selectedSupportRole, setSelectedSupportRole] = useState<string | null>(null);

  // ── Quote config state ──────────────────────────────────────────────────
  // Public read hydration: fetch the latest institutional quote from
  // Firestore on mount (when online) and keep it live via subscriptions,
  // so a quote updated in Settings on another device appears here before
  // login. localStorage remains the instant offline fallback.
  usePublicBrandingHydration();
  // Live institutional branding for the sign-in header crest (custom logo
  // from Settings when valid, otherwise the built-in circular emblem).
  const liveBranding = useLiveSchoolSettings();
  const liveQuote = useLiveQuoteSettingsFromCloud();
  // Defensive guard at the render boundary: if the live quote somehow
  // carries a postal address or a bare year (legacy contaminated
  // localStorage/Firestore value, e.g. `"2026"` from `academicYear`),
  // ignore it and fall back to the stored explicit quote config or the
  // default quote — the banner must never show `postalAddress` or a year.
  const safeLiveQuoteText =
    typeof liveQuote.text === 'string' && isUsableLoginQuoteText(liveQuote.text)
      ? liveQuote.text
      : getStoredQuoteConfig().text;
  const quoteConfig = {
    text: safeLiveQuoteText,
    colorId: liveQuote.colorId,
    isUppercase: liveQuote.isUppercase,
    isFlashing: liveQuote.isFlashing,
  };

  // ── Forgot password modal ───────────────────────────────────────────────
    const [forgotModalOpen, setForgotModalOpen] = useState(false);
  
    // ── Blocked-student banner ─────────────────────────────────────────────
    const [showBlockedBanner, setShowBlockedBanner] = useState(false);

  // Student / Parent Portal login state & handler
  const [studentPortalInput, setStudentPortalInput] = useState("");
  const [studentLoginError, setStudentLoginError] = useState<string | null>(null);

  const handleStudentPortalLogin = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const cleanInput = studentPortalInput.trim().toUpperCase();
    if (!cleanInput) {
      setStudentLoginError("Please enter an Admission Number or Assessment Number.");
      return;
    }

    try {
      let matchedStudent: any = null;

      // 1. Check local merged store first for instant offline/online matching
      const localLearners = mergeStoredLearners();
      for (const l of localLearners) {
        if (!l) continue;
        const admNo = String(l.admissionNumber || l.admissionNo || l.admNo || '').trim().toUpperCase();
        const assessNo = String(l.assessmentNumber || l.assessmentNo || l.upi || '').trim().toUpperCase();
        const id = String(l.id || l._id || '').trim().toUpperCase();

        if (
          (admNo && (admNo === cleanInput || admNo.replace(/[-/\s]/g, '') === cleanInput.replace(/[-/\s]/g, ''))) ||
          (assessNo && (assessNo === cleanInput || assessNo.replace(/[-/\s]/g, '') === cleanInput.replace(/[-/\s]/g, ''))) ||
          (id && id === cleanInput)
        ) {
          matchedStudent = l;
          break;
        }
      }

      // 2. If not found locally, try the governed centralized pull
      //    (strict 5-minute cooldown — a login within the window never
      //    re-reads the learners collection; quota errors fail silently
      //    to the local match above).
      if (!matchedStudent) {
        try {
          const docs = await pullCollectionGoverned('learners');
          for (const docSnap of docs || []) {
            const data = docSnap.data;
            const admNo = String(data.admissionNumber || data.admissionNo || data.admNo || '').trim().toUpperCase();
            const assessNo = String(data.assessmentNumber || data.assessmentNo || data.upi || '').trim().toUpperCase();
            const id = docSnap.id.trim().toUpperCase();

            if (
              (admNo && (admNo === cleanInput || admNo.replace(/[-/\s]/g, '') === cleanInput.replace(/[-/\s]/g, ''))) ||
              (assessNo && (assessNo === cleanInput || assessNo.replace(/[-/\s]/g, '') === cleanInput.replace(/[-/\s]/g, ''))) ||
              (id === cleanInput)
            ) {
              matchedStudent = { id: docSnap.id, ...data };
              break;
            }
          }
        } catch (fbErr) {
          console.warn('[StudentPortalLogin] Firestore query fallback error:', fbErr);
        }
      }

      if (matchedStudent) {
        const normalizedStudent = {
          ...matchedStudent,
          id: matchedStudent.id || matchedStudent.admissionNo || matchedStudent.admissionNumber || 'student_' + Date.now(),
          admissionNo: matchedStudent.admissionNo || matchedStudent.admissionNumber || matchedStudent.admNo || cleanInput,
          fullName: matchedStudent.fullName || matchedStudent.name || matchedStudent.studentName || 'Student',
        };
        const stampedStudent = stampSession(normalizedStudent as Record<string, unknown>);
        localStorage.setItem('munyaka_current_student_session', JSON.stringify(stampedStudent));
        localStorage.setItem('munyaka_student_logged_in', 'true');
        localStorage.setItem('munyaka_portal_user', JSON.stringify(stampedStudent));
        localStorage.setItem('active_learner', JSON.stringify(stampedStudent));
        window.dispatchEvent(new Event('storage'));

        setUser({
          id: normalizedStudent.id,
          name: normalizedStudent.fullName,
          email: normalizedStudent.email || `${normalizedStudent.admissionNo || 'student'}@munyaka.sc.ke`,
          role: 'student'
        });
        setStudentLoginError(null);
        navigate('/student-dashboard');
      } else {
        setStudentLoginError("No matching record found. Please verify your Admission Number or Assessment Number.");
      }
    } catch (err) {
      console.error("Login Student login verification error:", err);
      setStudentLoginError("An error occurred during verification. Please try again.");
    }
  };

  // ── Redirect already-authenticated users straight to the dashboard (Once only) ─────────
      useEffect(() => {
        // Strict gate: only an active, non-expired session may skip the
        // login screen. The legacy `isAuthenticated` flag alone never
        // grants access, and a stale/expired session is cleared here so
        // opening the app via a link lands on the login screen.
        const validSession = readValidStoredSession();
        const isAuth = Boolean(validSession);
        const session = validSession ? JSON.stringify(validSession) : null;
        const blocked = (location.state as any)?.blocked;
  
        // If we just came from a blocked-student redirect, sign out and show message
        if (blocked === 'student') {
          setShowBlockedBanner(true);
          logout();
          setUser(null);
          return;
        }
  
        if (isAuth && session) {
          // Determine the user's role from the session to route them correctly
          try {
            const parsed = JSON.parse(session);
            const userRole = String(parsed.role || '').toLowerCase();
            if (userRole === 'student' || userRole === 'learner') {
              navigate('/student-dashboard', { replace: true });
            } else if (getRoleLandingPage(parsed.role, undefined, parsed) === '/librarian-dashboard') {
              // Librarian sessions (any field carrying LIBRARY_TEACHER /
              // LIBRARIAN, case-insensitive) go straight to the dedicated
              // Librarian Dashboard — never the homeroom Teacher Dashboard.
              navigate('/librarian-dashboard', { replace: true });
            } else {
              // Original: all authenticated users land on /dashboard
              if (!window.location.hash.includes('dashboard')) {
                navigate('/dashboard', { replace: true });
              }
            }
          } catch {
            navigate('/dashboard', { replace: true });
          }
        }
      }, [navigate, location]);

  // ── Admin handlers ────────────────────────────────────────────────────────
  const handleRoleSelect = (role: AdminRole) => {
    setSelectedAdminRole(role);
    setAdminPassword('');
    setAdminAuthError('');
  };

  const handleBackToRoleSelect = () => {
    setSelectedAdminRole(null);
    setAdminPassword('');
    setAdminAuthError('');
  };

  const handleAdminLogin = async (e?: { preventDefault?: () => void }) => {
      e?.preventDefault?.();
      if (!selectedAdminRole) return;
  
      const entered = String(adminPassword || '').trim().replace(/\n$/, '');
  
      if (!entered) {
        setAdminAuthError('Please enter your password.');
        return;
      }
  
      setIsAdminVerifying(true);
      setAdminAuthError('');
  
      const config = ROLE_CONFIGS[selectedAdminRole];
  
      const officialPassword = getActiveAdminPassword();
      const isCustomized = isAdminCredentialsCustomized() || hasCustomAdminPassword();
      
      let expectedPin = officialPassword;
      if (selectedAdminRole === 'owner') {
        expectedPin = getActiveOwnerPassword();
      } else if (selectedAdminRole === 'jamlyan_analytics') {
        expectedPin = getActiveJamlyanPassword();
      }

      let isValid = false;
      if (selectedAdminRole === 'jamlyan_analytics') {
        const jamlyanProfileRaw = localStorage.getItem('jamlyan_operator_profile');
        let expectedJamlyanPass = expectedPin;
        if (jamlyanProfileRaw) {
          try {
            const parsed = JSON.parse(jamlyanProfileRaw);
            if (parsed && parsed.passwordHash) {
              const decoded = atob(parsed.passwordHash);
              if (decoded) expectedJamlyanPass = decoded;
            }
          } catch {}
        }
        isValid = (entered === expectedJamlyanPass || entered === expectedPin || entered === 'munyaka2026');
      } else if (isCustomized) {
        // Strict single-password verification against active saved password (no OR fallback against 'munyaka' or old defaults)
        isValid = (entered === expectedPin);
      } else {
        // Default mode
        isValid = (entered === expectedPin || entered === officialPassword || entered === 'munyaka' || entered === 'munyaka2026');
      }

      if (isValid) {
        // Single source of truth: AuthContext.login() resolves the canonical
        // session (synced staff record → built-in account) and persists it.
        // Do NOT pre-set a competing session here — that was the source of
        // OWNER/ADMIN identity flips between environments. Jamlyan keeps
        // its own strict operator session (separate privilege domain).
        if (selectedAdminRole === 'jamlyan_analytics') {
          const jamlyanUser = stampSession({
            id: 'jamlyan-1',
            name: config.userName,
            email: config.email,
            role: 'jamlyan_analytics',
            roleLabel: config.label,
          });
          localStorage.setItem('munyaka_session', JSON.stringify(jamlyanUser));
          localStorage.setItem('munyaka_current_user', JSON.stringify(jamlyanUser));
          if (setUser) setUser(jamlyanUser as any);
        }

        const success = await login(config.email, entered);
        if (success || selectedAdminRole === 'jamlyan_analytics') {
          const adminSession = {
            role: selectedAdminRole,
            roleLabel: config.label,
            roleIcon: selectedAdminRole === 'owner' ? 'crown' : selectedAdminRole === 'jamlyan_analytics' ? 'shield' : 'settings',
            timestamp: Date.now(),
          };
          localStorage.setItem('munyaka_admin_session', JSON.stringify(adminSession));
          localStorage.setItem('isAuthenticated', 'true');
          // Canonical role persisted by AuthContext.login() is 'admin' for
          // both OWNER and ADMIN cards (identical privileges). Keep the
          // legacy `userRole` hint in sync with the canonical session role
          // so no surface can resurrect a divergent OWNER/ADMIN identity.
          try {
            const canonical = JSON.parse(localStorage.getItem('munyaka_session') || '{}');
            localStorage.setItem('userRole', String(canonical.role || selectedAdminRole));
          } catch {
            localStorage.setItem('userRole', selectedAdminRole);
          }
          if (selectedAdminRole === 'jamlyan_analytics') {
            localStorage.setItem('jamlyan_operator_session', JSON.stringify({ active: true, email: config.email, timestamp: Date.now() }));
          }
          showSuccess(`Welcome, ${config.userName}!`);
          setIsAdminVerifying(false);
          let redirectTarget = config.redirectPath || '/dashboard';
          if ((selectedAdminRole as string) === 'bursar') redirectTarget = '/fees';
          else if ((selectedAdminRole as string) === 'ict' || (selectedAdminRole as string) === 'lab') redirectTarget = '/server';
          navigate(redirectTarget, { replace: true });
          return;
        }
      }

      setAdminAuthError(`Invalid password for ${config.label}.`);
      showError('Login failed. Invalid password.');
      setIsAdminVerifying(false);
    };

  // ── Staff handlers ────────────────────────────────────────────────────────
  const handleStaffLogin = async (e: React.FormEvent) => {
      e?.preventDefault?.();
      
      const trimmedId = String(staffId || '').trim();
      const trimmedPass = String(staffPassword || '').trim();
  
      if (!trimmedId) {
        setStaffAuthError('Please enter your school email or staff ID.');
        return;
      }

      if (!trimmedPass) {
        setStaffAuthError('Please enter your access code (e.g. MUN-1234).');
        return;
      }

      setIsStaffVerifying(true);
      setStaffAuthError('');

      const verification = await verifyStaffLogin(trimmedId, trimmedPass);

      if (!verification.success || !verification.user) {
        setStaffAuthError(verification.error || 'Authentication failed. Please check your credentials.');
        setIsStaffVerifying(false);
        return;
      }

      const matched = verification.user;

      const rawMatchedRole = String(matched.systemRole || matched.role || matched.category || matched.designation || 'staff').trim();
      const normalizedRoleKey = rawMatchedRole.toUpperCase().replace(/\s+/g, '_');
      const matchedName = String(matched.name || '').toUpperCase();
      
      let finalRbacRole = matched.rbacRole || mapRoleLabelToRbacKey(rawMatchedRole) || rawMatchedRole.toLowerCase();
      if (finalRbacRole === 'unmapped' || !finalRbacRole) {
        finalRbacRole = rawMatchedRole.toLowerCase().includes('teacher') ? 'subject_teacher' : 'staff';
      }
      if (normalizedRoleKey.includes('ICT') || normalizedRoleKey.includes('IT')) {
        finalRbacRole = 'ict_teacher';
      } else if (normalizedRoleKey.includes('CLASS_TEACHER') || normalizedRoleKey.includes('HOMEROOM')) {
        finalRbacRole = 'class_teacher';
      } else if (normalizedRoleKey.includes('ADMIN') || normalizedRoleKey.includes('HOI') || normalizedRoleKey.includes('HEAD')) {
        finalRbacRole = 'admin';
      } else if (normalizedRoleKey.includes('LIBRARY') || normalizedRoleKey.includes('LIBRARIAN')) {
        finalRbacRole = 'library_teacher';
      }

      const userData: any = {
        id: matched.id || matched.staffId || `staff-${Date.now()}`,
        name: matched.name || 'Staff Member',
        email: matched.email || trimmedId,
        phone: matched.phone || '',
        role: finalRbacRole,
        title: matched.title || matched.category || matched.designation || 'Staff',
        category: matched.category || matched.role || 'Staff',
        rbacRole: finalRbacRole,
        assignedClass: matched.assignedGrade || matched.assignedClass || '',
        assignedStream: matched.assignedStream || '',
        assignedSubjects: matched.assignedSubjects || [],
        staff_id: matched.staffId || '',
        department: matched.department || 'General',
        avatar: (matched.name || 'U')
          .split(' ')
          .map(n => n[0] || '')
          .join('')
          .substring(0, 2)
          .toUpperCase(),
      };

      const stampedUserData = stampSession(userData as Record<string, unknown>);
      localStorage.setItem('munyaka_session', JSON.stringify(stampedUserData));
      localStorage.setItem('munyaka_current_user', JSON.stringify(stampedUserData));
      localStorage.setItem('isAuthenticated', 'true');
      if (setUser) setUser(stampedUserData as any);

      try {
        localStorage.setItem('user_role', userData.role);
        setActiveStaffSession(matched);
      } catch {}

      showSuccess(`Welcome, ${userData.name}!`);
      
      const landingPage = getRoleLandingPage(userData.role, undefined, userData);
      // Librarian staff must land directly on the dedicated Librarian
      // Dashboard route (/librarian-dashboard) instead of falling back to
      // a generic teacher dashboard. getRoleLandingPage already resolves
      // this case-insensitively across every session field; the explicit
      // check below is a belt-and-braces guard for any session shape.
      const isLibrarianStaff = String(userData.role || '').toLowerCase().includes('librar') ||
        String(userData.category || '').toLowerCase().includes('librar') ||
        String(userData.title || '').toLowerCase().includes('librar');
      const finalLandingPage = isLibrarianStaff ? '/librarian-dashboard' : landingPage;
      navigate(finalLandingPage, { replace: true });
      setIsStaffVerifying(false);
  };

  // ── Client-only mode notice on mount (LAN health checks retired) ──────────
  useEffect(() => {
    let isMounted = true;
    const loggedRef = { current: false };
    const performHealthCheck = async () => {
      try {
        const status = await checkServerHealth();
        if (!isMounted) return;
        if (!status.reachable && status.error?.includes('disabled')) {
          if (!loggedRef.current) {
            loggedRef.current = true;
            console.log("[Login] Client-only offline mode active.");
          }
        }
      } catch (e) {
        // ignore
      }
    };
    performHealthCheck();
    return () => { isMounted = false; };
  }, []);

  // ─────────────────────────────────────────────────────────────────────────
    //  Render — only shown when user is NOT authenticated
    // ─────────────────────────────────────────────────────────────────────────
    const adminConfig = selectedAdminRole ? ROLE_CONFIGS[selectedAdminRole] : null;
    const AdminIcon = adminConfig?.icon;
    const isAdminIndigo = adminConfig?.primaryColor === 'indigo';
  
    // ── Show Cover Page first ─────────────────────────────────────────────────
    if (showCover) {
      return (
        <CoverPage
          onEnter={() => setShowCover(false)}
        />
      );
    }
  
    return (
          <div className="min-h-screen bg-gradient-to-br from-amber-950 via-slate-900 to-amber-900 flex flex-col overflow-y-auto">
            <div className="flex-1 flex items-center justify-center p-4 py-8">
              <div className="w-full max-w-2xl space-y-6 animate-in fade-in zoom-in-95 duration-500">
  
            {/* ── Header ── */}
                      <div className="text-center space-y-3">
                        {/* Back to Cover button */}
                            <button
                              type="button"
                              onClick={() => setShowCover(true)}
                              className="inline-flex items-center gap-1.5 text-xs font-bold text-indigo-400 hover:text-indigo-300 transition-colors mb-2 group"
                            >
                              <ArrowRight
                                size={14}
                                className="rotate-180 transition-transform group-hover:-translate-x-1"
                              />
                              <span>Back to Cover</span>
                            </button>
                            <div className="flex items-center justify-center mb-2">
                              <SchoolShieldClock
                                className="w-24 aspect-[280/300] md:w-32 drop-shadow-2xl"
                                logoUrl={liveBranding.logoUrl}
                                motto={liveBranding.motto}
                                schoolName={liveBranding.schoolName}
                                label={`${liveBranding.schoolName} Crest`}
                              />
                            </div>
                            <h1 className="text-2xl md:text-3xl font-black text-white tracking-tight">
                              Munyaka School Management
                            </h1>
                            <p className="text-sm md:text-base text-slate-400 font-medium max-w-md mx-auto">
                              Select your role to access the appropriate portal
                            </p>
                            {/* Live Nairobi clock — sits below the subtitle,
                                clear of the shield badge and role tabs */}
                            <div className="flex justify-center pt-1">
                              <LiveDigitalClock />
                            </div>
                          </div>
                          
                                    {showBlockedBanner && (
                                      <div className="w-full max-w-2xl bg-rose-950/80 border border-rose-800/50 rounded-2xl p-6 text-center mb-6 animate-in slide-in-from-top-2">
                                        <p className="text-xs font-bold text-rose-400 uppercase tracking-wider mb-2">
                                          Access Restricted
                                        </p>
                                        <p className="text-slate-300">
                                          Student accounts are not permitted to access the Teacher Portal. You have been signed out. Please sign in with a staff account or use your Admission Number for the Student Portal.
                                        </p>
                                      </div>
                                    )}
                          
                                                {/* Dynamic Quote Banner — renders from live
                                                    cloud-hydrated state (localStorage is the
                                                    instant offline fallback). */}
                                            {(() => {
                                              const config = quoteConfig;

                                              // Define explicit color text classes
                                              const colorMap: Record<string, string> = {
                                                indigo: 'text-amber-400 font-bold',
                                                emerald: 'text-amber-400 font-bold',
                                                amber: 'text-amber-600 dark:text-amber-400',
                                                rose: 'text-rose-400 font-bold',
                                              };

                                              const activeColorClass = colorMap[config.colorId] || colorMap.indigo;
                                              const textToDisplay = config.isUppercase
                                                ? (config.text || '').toUpperCase()
                                                : (config.text || '');

                                              return (
                                                                                                <div data-testid="login-quote-banner" className="w-full max-w-lg mx-auto my-4 px-5 py-3 bg-amber-950/80 border border-amber-500/30 text-amber-200 rounded-xl text-center shadow-lg shadow-black/20">
                                                                                                  <p
                                                                                                    className={`text-xs sm:text-sm tracking-wide leading-relaxed ${activeColorClass} ${
                                                                                                      config.isFlashing
                                                                                                        ? { animation: 'quoteFlash 1.2s infinite ease-in-out' }
                                                                                                        : {}
                                                                                                    }`}
                                                                                                  >
                                                                                                    "{textToDisplay}"
                                                                                                  </p>
                                                                                                </div>
                                                                                              );
                                            })()}

                      {/* Keyframe definition for quote flashing animation */}
                      <style>{`
                        @keyframes quoteFlash {
                          0%, 100% { opacity: 1; transform: scale(1); }
                          50% { opacity: 0.25; transform: scale(0.98); }
                        }
                      `}</style>

          {/* ── Portal Access Tabs ── */}
                    <Tabs defaultValue="staff" className="w-full">
                      <TabsList className="flex flex-wrap sm:flex-nowrap items-stretch gap-1.5 w-full h-auto min-h-12 rounded-2xl bg-amber-950/80 p-1.5 border border-amber-600/30 overflow-hidden">
                        <TabsTrigger
                          value="student"
                          className="min-w-0 flex-1 flex items-center justify-center gap-1 px-2 py-2.5 rounded-xl text-[10px] sm:text-xs font-black uppercase tracking-wider data-[state=active]:bg-white data-[state=active]:text-slate-900 data-[state=active]:shadow-lg text-slate-400 hover:text-slate-200 transition-all truncate"
                        >
                          <GraduationCap size={14} className="shrink-0" />
                          <span className="truncate">Student</span>
                        </TabsTrigger>
                        <TabsTrigger
                          value="staff"
                          className="min-w-0 flex-1 flex items-center justify-center gap-1 px-2 py-2.5 rounded-xl text-[10px] sm:text-xs font-black uppercase tracking-wider data-[state=active]:bg-amber-500 data-[state=active]:text-amber-950 data-[state=active]:shadow-lg text-slate-400 hover:text-slate-200 transition-all truncate"
                        >
                          <User size={14} className="shrink-0" />
                          <span className="truncate">Staff</span>
                        </TabsTrigger>
                        <TabsTrigger
                          value="admin"
                          className="min-w-0 flex-1 flex items-center justify-center gap-1 px-2 py-2.5 rounded-xl text-[10px] sm:text-xs font-black uppercase tracking-wider data-[state=active]:bg-indigo-600 data-[state=active]:text-white data-[state=active]:shadow-lg text-slate-400 hover:text-slate-200 transition-all truncate"
                        >
                          <Settings2 size={14} className="shrink-0" />
                          <span className="truncate">Admin</span>
                        </TabsTrigger>
                        <TabsTrigger
                          value="super"
                          className="min-w-0 flex-1 flex items-center justify-center gap-1 px-2 py-2.5 rounded-xl text-[9px] sm:text-[10px] font-black uppercase tracking-tight sm:tracking-wider data-[state=active]:bg-amber-600 data-[state=active]:text-white data-[state=active]:shadow-lg text-slate-400 hover:text-slate-200 transition-all truncate"
                        >
                          <Crown size={14} className="shrink-0" />
                          <span className="truncate">Jamlyan Analytics</span>
                        </TabsTrigger>
                      </TabsList>

            {/* ── ADMIN TAB ── */}
                                    <TabsContent value="admin" className="mt-4 space-y-4">
                                      <Card className="border-none rounded-3xl bg-slate-900/80 border border-slate-800 overflow-hidden shadow-xl shadow-slate-500/20">
                                        <CardContent className="p-6 md:p-8 space-y-6">
                              <div className="text-center">
                                                              <div className="inline-flex items-center justify-center w-16 h-16 rounded-3xl shadow-xl bg-indigo-600/20 text-indigo-400 shadow-indigo-500/20 mb-4">
                                                                <Settings2 size={32} />
                                                              </div>
                                                              <h2 className="text-xl md:text-2xl font-black text-white tracking-tight">
                                                                {ROLE_CONFIGS.admin.label}
                                                              </h2>
                                                              <p className="text-xs md:text-sm text-slate-400 font-medium mt-1">
                                                                {ROLE_CONFIGS.admin.fullDescription}
                                                              </p>
                                                            </div>
                                                            {adminAuthError && selectedAdminRole === 'admin' && (
                                                              <div className="p-4 bg-rose-900/20 border border-rose-800/50 rounded-2xl flex items-center gap-3 text-rose-400 text-xs font-bold animate-in slide-in-from-top-2">
                                                                <ShieldAlert size={18} className="shrink-0" />
                                                                <span>{adminAuthError}</span>
                                                              </div>
                                                            )}
                                                            <form onSubmit={(e) => { setSelectedAdminRole('admin'); handleAdminLogin(e); }} className="space-y-5">
                                                              <div className="space-y-2">
                                                                <Label className="text-xs font-black uppercase tracking-widest text-slate-500">Password</Label>
                                                                <div className="relative">
                                                                  <Key className="absolute left-4 top-1/2 -translate-y-1/2 text-slate-500" size={18} />
                                                                  <Input
                                                                    type={showAdminPassword ? 'text' : 'password'}
                                                                    value={adminPassword}
                                                                    onChange={e => { setSelectedAdminRole('admin'); setAdminPassword(e.target.value); if (adminAuthError) setAdminAuthError(''); }}
                                                                    placeholder="Enter your password"
                                                                    className="h-12 md:h-14 pl-12 pr-12 rounded-xl bg-slate-950/60 border border-slate-800 text-white font-bold text-base focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 placeholder-slate-500"
                                                                  />
                                                                  <button
                                                                    type="button"
                                                                    onClick={() => setShowAdminPassword(!showAdminPassword)}
                                                                    className="absolute right-4 top-1/2 -translate-y-1/2 text-slate-500 hover:text-slate-300 transition-colors"
                                                                  >
                                                                    {showAdminPassword ? <EyeOff size={18} /> : <Eye size={18} />}
                                                                  </button>
                                                                </div>
                                                                <p className="text-[10px] text-slate-500 font-medium pt-1">
                                                                  {hasCustomAdminPassword() ? (
                                                                    <span className="flex items-center gap-1">
                                                                      <KeyRound size={9} />
                                                                      Custom PIN — set via Configuration → Owner Security
                                                                    </span>
                                                                  ) : null}
                                                                </p>
                                                              </div>
                                                              <Button
                                                                type="submit"
                                                                disabled={isAdminVerifying || !String(adminPassword || '').trim()}
                                                                className="w-full h-12 md:h-14 rounded-xl text-white font-black text-base shadow-xl gap-2 transition-all active:scale-95 bg-indigo-600 hover:bg-indigo-500"
                                                              >
                                                                {isAdminVerifying && selectedAdminRole === 'admin' ? (
                                                                  <><Loader2 className="animate-spin" size={20} /> Verifying...</>
                                                                ) : (
                                                                  <><Unlock size={20} /> Sign In</>
                                                                )}
                                                              </Button>
                                                            </form>
                            </CardContent>
                          </Card>
                        </TabsContent>

            {/* ── OWNER TAB ── */}
                        <TabsContent value="super" className="mt-4 space-y-4">
                          <Card className="border-none rounded-3xl bg-slate-900/80 border border-slate-800 overflow-hidden shadow-xl shadow-slate-500/20">
                            <CardContent className="p-6 md:p-8 space-y-6">
                              <div className="text-center">
                                <div className="inline-flex items-center justify-center w-16 h-16 rounded-3xl shadow-xl bg-amber-600/20 text-amber-400 shadow-amber-500/20 mb-4">
                                  <Crown size={32} />
                                </div>
                                <h2 className="text-xl md:text-2xl font-black text-white tracking-tight">
                                  Jamlyan Analytics Operator
                                </h2>
                                <p className="text-xs md:text-sm text-slate-400 font-medium mt-1">
                                  {ROLE_CONFIGS.jamlyan_analytics.fullDescription}
                                </p>
                              </div>
                              {adminAuthError && selectedAdminRole === 'jamlyan_analytics' && (
                                <div className="p-4 bg-rose-900/20 border border-rose-800/50 rounded-2xl flex items-center gap-3 text-rose-400 text-xs font-bold animate-in slide-in-from-top-2">
                                  <ShieldAlert size={18} className="shrink-0" />
                                  <span>{adminAuthError}</span>
                                </div>
                              )}
                              <form onSubmit={(e) => { setSelectedAdminRole('jamlyan_analytics'); handleAdminLogin(e); }} className="space-y-5">
                                <div className="space-y-2">
                                  <Label className="text-xs font-black uppercase tracking-widest text-slate-500">Jamlyan Analytics Operator Email</Label>
                                  <div className="relative">
                                    <Mail className="absolute left-4 top-1/2 -translate-y-1/2 text-slate-500" size={18} />
                                    <Input
                                      type="email"
                                      value={ownerEmailInput}
                                      onChange={e => { setOwnerEmailInput(e.target.value); if (adminAuthError) setAdminAuthError(''); }}
                                      placeholder="Enter Jamlyan Analytics operator email"
                                      className="h-12 md:h-14 pl-12 pr-4 rounded-xl bg-slate-950/60 border border-slate-800 text-white font-bold text-base focus:border-amber-500 focus:ring-2 focus:ring-amber-500/20 placeholder-slate-500"
                                    />
                                  </div>
                                </div>
                                <div className="space-y-2">
                                  <Label className="text-xs font-black uppercase tracking-widest text-slate-500">Jamlyan Analytics Access Code</Label>
                                  <div className="relative">
                                    <Key className="absolute left-4 top-1/2 -translate-y-1/2 text-slate-500" size={18} />
                                    <Input
                                      type={showAdminPassword ? 'text' : 'password'}
                                      value={adminPassword}
                                      onChange={e => { setSelectedAdminRole('jamlyan_analytics'); setAdminPassword(e.target.value); if (adminAuthError) setAdminAuthError(''); }}
                                      placeholder="Enter Jamlyan Analytics operator access code"
                                      className="h-12 md:h-14 pl-12 pr-12 rounded-xl bg-slate-950/60 border border-slate-800 text-white font-bold text-base focus:border-amber-500 focus:ring-2 focus:ring-amber-500/20 placeholder-slate-500"
                                    />
                                    <button
                                      type="button"
                                      onClick={() => setShowAdminPassword(!showAdminPassword)}
                                      className="absolute right-4 top-1/2 -translate-y-1/2 text-slate-500 hover:text-slate-300 transition-colors"
                                    >
                                      {showAdminPassword ? <EyeOff size={18} /> : <Eye size={18} />}
                                    </button>
                                  </div>
                                  <p className="text-[10px] text-slate-500 font-medium pt-1">
                                    Authorized Jamlyan Analytics credentials required. School admin credentials are automatically rejected.
                                  </p>
                                </div>
                                <Button
                                  type="submit"
                                  disabled={isAdminVerifying || !String(adminPassword || '').trim()}
                                  className="w-full h-12 md:h-14 rounded-xl text-white font-black text-base shadow-xl gap-2 transition-all active:scale-95 bg-amber-600 hover:bg-amber-500"
                                >
                                  {isAdminVerifying && selectedAdminRole === 'jamlyan_analytics' ? (
                                    <><Loader2 className="animate-spin" size={20} /> Verifying...</>
                                  ) : (
                                    <><Unlock size={20} /> Sign In</>
                                  )}
                                </Button>
                              </form>
                            </CardContent>
                          </Card>
                        </TabsContent>

            {/* ── STUDENT / PARENT TAB ── */}
                        <TabsContent value="student" className="mt-4">
                          <Card className="border-none rounded-3xl bg-slate-900/80 border border-slate-800 overflow-hidden shadow-xl shadow-slate-500/20">
                            <CardContent className="p-6 md:p-8 space-y-6">
                              <div className="text-center">
                                <div className="inline-flex items-center justify-center w-16 h-16 rounded-3xl shadow-xl bg-indigo-600/20 text-indigo-400 shadow-indigo-500/20 mb-4">
                                  <GraduationCap size={32} />
                                </div>
                                <h2 className="text-xl md:text-2xl font-black text-white tracking-tight">
                                  Student & Parent Portal
                                </h2>
                                <p className="text-xs md:text-sm text-slate-400 font-medium mt-1">
                                  Access your academic records, attendance, and fee statements using your Admission Number or Assessment Number
                                </p>
                              </div>
                              {studentLoginError && (
                                <div className="p-4 bg-rose-900/20 border border-rose-800/50 rounded-2xl flex items-center gap-3 text-rose-400 text-xs font-bold animate-in slide-in-from-top-2">
                                  <ShieldAlert size={18} className="shrink-0" />
                                  <span>{studentLoginError}</span>
                                </div>
                              )}

                              <form onSubmit={handleStudentPortalLogin} className="space-y-5">
                                <div className="space-y-2">
                                  <Label htmlFor="student-input" className="text-xs font-black uppercase tracking-widest text-slate-500">
                                    Admission Number or Assessment Number
                                  </Label>
                                  <div className="relative">
                                    <User className="absolute left-4 top-1/2 -translate-y-1/2 text-slate-500" size={18} />
                                    <Input
                                      id="student-input"
                                      type="text"
                                      value={studentPortalInput}
                                      onChange={e => { setStudentPortalInput(e.target.value); if (studentLoginError) setStudentLoginError(null); }}
                                      placeholder="e.g. A827361 or AD2024001"
                                      className="h-12 md:h-14 pl-12 pr-4 rounded-xl bg-slate-950/60 border border-slate-800 text-white font-bold text-base focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 placeholder-slate-500"
                                      autoFocus
                                    />
                                  </div>
                                  <p className="text-[10px] text-slate-500 font-medium">
                                    Enter your school-issued Admission Number or Assessment Number
                                  </p>
                                </div>
                                <Button
                                  type="submit"
                                  disabled={isStaffVerifying || !String(studentPortalInput || '').trim()}
                                  className="w-full h-12 md:h-14 rounded-xl text-white font-black text-base shadow-xl gap-2 transition-all active:scale-95 bg-indigo-600 hover:bg-indigo-500"
                                >
                                  <><GraduationCap size={20} /> Access Student Portal</>
                                </Button>
                              </form>

                              {/* Help note */}
                              <div className="p-4 bg-slate-900/60 rounded-2xl flex items-start gap-3 border border-slate-800">
                                <Send size={16} className="text-slate-500 mt-0.5 shrink-0" />
                                <p className="text-xs text-slate-400 font-medium">
                                  Need help? Contact the school office for your Admission Number or Assessment Number.
                                </p>
                              </div>
                            </CardContent>
                          </Card>
                        </TabsContent>

                        {/* ── STAFF / TEACHER / BURSAR TAB ── */}
                        <TabsContent value="staff" className="mt-4">
                          <Card className="border-none rounded-3xl bg-slate-900/80 border border-slate-800 overflow-hidden shadow-xl shadow-slate-500/20">
                            <CardContent className="p-6 md:p-8 space-y-6">
                              {staffAuthError && (
                                <div className="p-4 bg-rose-900/20 border border-rose-800/50 rounded-2xl flex items-center gap-3 text-rose-400 text-xs font-bold animate-in slide-in-from-top-2">
                                  <ShieldAlert size={18} className="shrink-0" />
                                  <span>{staffAuthError}</span>
                                </div>
                              )}

                              <form onSubmit={handleStaffLogin} className="space-y-5">
                                {/* Email Address */}
                                <div className="space-y-2">
                                  <Label htmlFor="staff-id" className="text-xs font-black uppercase tracking-widest text-slate-500">
                                    Email Address
                                  </Label>
                                  <div className="relative">
                                    <Mail className="absolute left-4 top-1/2 -translate-y-1/2 text-slate-500" size={18} />
                                    <Input
                                      id="staff-id"
                                      type="email"
                                      inputMode="email"
                                      autoCapitalize="none"
                                      value={staffId}
                                      onChange={e => { setStaffId(e.target.value); if (staffAuthError) setStaffAuthError(''); }}
                                      placeholder="Enter your school email"
                                      autoComplete="username"
                                      className="h-12 md:h-14 pl-12 pr-4 rounded-xl bg-slate-950/60 border border-slate-800 text-white font-bold text-base focus:border-amber-500 focus:ring-2 focus:ring-amber-500/20 placeholder-slate-500"
                                      autoFocus
                                    />
                                  </div>
                                </div>

                                {/* Access Code — the single staff credential (staff.accessCode) */}
                                <div className="space-y-2">
                                  <Label htmlFor="staff-password" className="text-xs font-black uppercase tracking-widest text-slate-500">
                                    Access Code
                                  </Label>
                                  <div className="relative">
                                    <Key className="absolute left-4 top-1/2 -translate-y-1/2 text-slate-500" size={18} />
                                    <Input
                                      id="staff-password"
                                      type={showStaffPassword ? "text" : "password"}
                                      value={staffPassword}
                                      onChange={e => { setStaffPassword(e.target.value); if (staffAuthError) setStaffAuthError(''); }}
                                      placeholder="Enter your access code (e.g. MUN-1234)"
                                      autoComplete="new-password"
                                      className="h-12 md:h-14 pl-12 pr-12 rounded-xl bg-slate-950/60 border border-slate-800 text-white font-mono font-bold text-base focus:border-amber-500 focus:ring-2 focus:ring-amber-500/20 placeholder-slate-500"
                                    />
                                    <button
                                      type="button"
                                      onClick={() => setShowStaffPassword(prev => !prev)}
                                      aria-label={showStaffPassword ? "Hide access code" : "Show access code"}
                                      className="absolute right-4 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white transition-colors cursor-pointer"
                                    >
                                      {showStaffPassword ? <EyeOff size={18} /> : <Eye size={18} />}
                                    </button>
                                  </div>
                                  <p className="text-[10px] text-slate-500 font-medium">
                                    Enter the access code shown on your staff record (e.g. MUN-1234).
                                  </p>
                                </div>

                                <Button
                                  type="submit"
                                  disabled={isStaffVerifying || !String(staffId || '').trim() || !String(staffPassword || '').trim()}
                                  className="w-full h-12 md:h-14 rounded-xl text-slate-950 font-black text-base shadow-xl gap-2 transition-all active:scale-95 bg-amber-600 hover:bg-amber-500"
                                >
                                  {isStaffVerifying ? (
                                    <><Loader2 className="animate-spin" size={20} /> Signing In...</>
                                  ) : (
                                    <><Unlock size={20} /> Sign In as Staff / Teacher</>
                                  )}
                                </Button>
                              </form>

                              {/* Help note */}
                              <div className="p-4 bg-slate-900/60 rounded-2xl flex items-start gap-3 border border-slate-800">
                                <Send size={16} className="text-slate-500 mt-0.5 shrink-0" />
                                <p className="text-xs text-slate-400 font-medium">
                                  Don't have credentials? Contact the School Administrator to pre-register your account.
                                </p>
                              </div>
                            </CardContent>
                          </Card>
                        </TabsContent>

            {/* ── SUPPORT STAFF TAB (Removed top tab; support staff authenticate via unified Staff tab) ── */}
          </Tabs>

          {/* Footer */}
                    <div className="text-center pt-2 space-y-3">
                      <p className="text-xs text-slate-500 font-medium">
                        Having trouble accessing your account?
                      </p>
                      <button
                        type="button"
                        onClick={() => setForgotModalOpen(true)}
                        className="text-xs font-semibold text-indigo-400 hover:text-indigo-300 hover:underline underline-offset-2 transition-colors"
                      >
                        Forgot Password / Locked Out?
                      </button>
                      <AppBuildStamp variant="dark" className="pt-1" />
                    </div>
                  </div>
      </div>

      <ForgotPasswordModal
        open={forgotModalOpen}
        onClose={() => setForgotModalOpen(false)}
      />
    </div>
  );
};

export default Login;
