import { useEffect, useState } from "react";
import { STORAGE_KEYS, clearLegacyLearnerStorage } from "@/constants/storageKeys";
import { ThemeProvider } from "next-themes";
import { Toaster } from "@/components/ui/toaster";
import { useSessionPresence } from "@/hooks/useSessionPresence";
import { Toaster as Sonner } from "@/components/ui/sonner";
import { CorruptedLearnerPurgeGuard } from "@/components/common/CorruptedLearnerPurgeGuard";
import { TooltipProvider } from "@/components/ui/tooltip";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { HashRouter, Routes, Route, Navigate } from "react-router-dom";
import { AuthProvider } from "./context/AuthContext";
import { NotificationProvider } from "@/components/ui/notification-provider";
import ProtectedRoute from "./components/ProtectedRoute";
import Layout from "./components/Layout";
import Dashboard from "./pages/Dashboard";
import { ForcePasswordResetModal } from "./components/ForcePasswordResetModal";
import PasswordResetCallback from "./components/PasswordResetCallback";
import Login from "./pages/Login";
import CoverPage from "./pages/CoverPage";
import ParentPortal from "./pages/ParentPortal";
import Index from "./pages/Index";
import Learners from "./pages/Learners";
import TransferredLearnersArchive from "./pages/TransferredLearnersArchive";
import LearnerProfile from "./pages/LearnerProfile";
import Registration from "./pages/Registration";
import Attendance from "./pages/Attendance";
import Assessments from "./pages/Assessments";
import ResultsAnalysis from "./pages/ResultsAnalysis";
import ReportCards from "./pages/ReportCards";
import Portfolio from "./pages/Portfolio";
import Fees from "./pages/Fees";
import Settings from "./pages/Settings";
import StaffRegistry from "./components/StaffRegistry";
import StaffStorageScanner from "./components/StaffStorageScanner";
import Timetable from "./pages/Timetable";
import NoticeAndEvents from "./pages/NoticeAndEvents";
import Posters from "./pages/Posters";
import AdminProfile from "./pages/AdminProfile";
import { ExportSuccessShareModal } from "@/components/teacher/ExportSuccessShareModal";

function GlobalExportListener() {
  useEffect(() => {
    // Keep user accounts and staff directory intact
  }, []);

  const [modalState, setModalState] = useState<{
    isOpen: boolean;
    filename: string;
    data: string;
    mimeType: string;
    nativeUri?: string;
    title: string;
  }>({
    isOpen: false,
    filename: '',
    data: '',
    mimeType: 'application/json',
    nativeUri: undefined,
    title: ''
  });

  useEffect(() => {
    const handleExportEvent = (e: any) => {
      const { filename, data, mimeType, nativeUri, title } = e.detail || {};
      if (filename) {
        setModalState({
          isOpen: true,
          filename,
          data: data || '',
          mimeType: mimeType || 'application/json',
          nativeUri,
          title: title || 'File Successfully Generated & Downloaded'
        });
      }
    };

    window.addEventListener('munyaka_file_exported', handleExportEvent);
    return () => {
      window.removeEventListener('munyaka_file_exported', handleExportEvent);
    };
  }, []);

  return (
    <ExportSuccessShareModal
      isOpen={Boolean(modalState.isOpen)}
      onClose={() => setModalState(prev => ({ ...prev, isOpen: false }))}
      filename={modalState.filename || 'export.json'}
      data={modalState.data}
      mimeType={modalState.mimeType}
      nativeUri={modalState.nativeUri}
      title={modalState.title}
      description="File generated & downloaded successfully! Instantly beam this file via Quick Share to the Admin Harmonization Hub or WhatsApp."
    />
  );
}
import GradesStreams from "./pages/GradesStreams";
import LearningAreas from "./pages/LearningAreas";
import ExamTypes from "./pages/ExamTypes";
import MediaPlayerPage from "./pages/MediaPlayer";
import { MediaPlayerProvider } from "./context/MediaPlayerContext";
import { MiniPlayer } from "./components/media/MiniPlayer";
import NotFound from "./pages/NotFound";
import Promote from "./pages/Promote";
import StaffAttendancePage from "./pages/StaffAttendance";
import StaffCheckIn from "./pages/StaffCheckIn";
import StaffCheckInSelector from "./pages/StaffCheckInSelector";
import AttendanceMonitor from "./pages/AttendanceMonitor";
import DigitalHub from "./pages/DigitalHub";
import DigitalLiteracyVideos from "./pages/DigitalLiteracyVideos";
import ICTPortalDashboard from "./pages/ICTPortalDashboard";
import ICTLabManagement from "./components/ICTLabManagement";
import LabTimetableSchedules from "./pages/LabTimetableSchedules";
import SystemAndAccountManagement from "./pages/SystemAndAccountManagement";
import DigitalSkillsAssessment from "./pages/DigitalSkillsAssessment";
import PracticalCompetencies from "./pages/PracticalCompetencies";
import { safeWrite } from "@/utils/storageUtils";
import ScienceLab from "./pages/ScienceLab";
import StudentDashboard from "./pages/StudentDashboard";
import PaymentManagement from "./pages/PaymentManagement";
import OwnersDashboard from "./pages/ownersDashboard";
import GamesHub from "./pages/GamesHub";
import StudyCorner from "./pages/StudyCorner";
import { AppUnlock } from "./components/AppUnlock";
import ProfileSettings from "./pages/ProfileSettings";
import AdminControlCenter from "./pages/AdminControlCenter";
import JamlyanAnalyticsPortal from "./pages/JamlyanAnalyticsPortal";
import MobileSettings from "./pages/MobileSettings";
import AdminHarmonizationHub from "./components/admin/AdminHarmonizationHub";
import TeacherExportView from "./pages/TeacherExportView";
import LibrarianPortalView from "./pages/LibrarianPortalView";
import LibrarianDashboardView from "./pages/LibrarianDashboardView";
import LibraryIssueReturn from "./pages/LibraryIssueReturn";
import BursarPortalView from "./pages/BursarPortalView";
import HeadteacherPortalView from "./pages/HeadteacherPortalView";
import SupportStaffPortalView from "./pages/SupportStaffPortalView";
import SecurityPortalView from "./pages/SecurityPortalView";
import AssessmentSettings from "./pages/AssessmentSettings";
import QuestionCreator from "./pages/QuestionCreator";
import LearnerAssessment from "./pages/LearnerAssessment";
import GradingReview from "./pages/GradingReview";
import AssessmentImport from "./pages/AssessmentImport";
import LearnerAssessmentPage from "./pages/LearnerAssessmentPage";
import TeacherGradingPage from "./pages/TeacherGradingPage";
import ExamCreatorPage from "./pages/ExamCreatorPage";
import ExamQuestionsGenerator from "./pages/ExamQuestionsGenerator";
import SetExamsListPage from "./pages/SetExamsListPage";
import MarkedScriptsPage from "./pages/MarkedScriptsPage";
import SchoolAnnouncements from "./pages/SchoolAnnouncements";
import TeacherCommunication from "./pages/TeacherCommunication";
import Inventory from "./pages/Inventory";
import Library from "./components/library/LibraryResourcesView";
import { SchoolProvider } from "./context/SchoolContext";
import { LearnerProvider } from './context/LearnerContext';
import { AppErrorBoundary } from "./components/AppErrorBoundary";
import AuthGate from "./components/AuthGate";
import { runOneTimeAdmissionNoBackfill } from "./utils/backfillAdmissionNumbers";
import { runOneTimeAssessmentCleanup, runOneTimeLegacyAdmNoMigration } from "./utils/assessmentNoMigration";
import { initializeCentralStorage } from "./utils/centralDbInit";
import { runBillingAutoLockCheck } from "./utils/billingAutoLock";
import { startUniversalSync } from "./services/universalFirestoreSync";

// Install the universal Firestore sync interceptor BEFORE any boot-time
// storage writes so every create/update/delete is queued for Firestore.
// Background sync itself activates only after authentication (AuthContext).
startUniversalSync();

// Execute unified central storage initialization on application load
initializeCentralStorage();
clearLegacyLearnerStorage();
clearLegacyLearnerStorage();

// Clear legacy learner storage keys on boot
if (typeof window !== 'undefined') {
  clearLegacyLearnerStorage();
}

// Clear legacy learner storage keys on boot
if (typeof window !== 'undefined') {
  clearLegacyLearnerStorage();
}

// Execute billing auto-lock check on application boot
if (typeof window !== 'undefined') {
  try {
    runBillingAutoLockCheck();
    // Set up daily interval for background auto-lock check
    setInterval(() => {
      runBillingAutoLockCheck();
    }, 24 * 60 * 60 * 1000); // 24 hours
  } catch (err) {
    console.error('Failed to run billing auto-lock check on boot:', err);
  }

  // Legacy LAN server settings are retired: clear any leftover LAN
  // keys so no stale local-server URL can resurrect LAN polling.
  // Firestore sync + Teacher QR/.json packages are the official
  // zero-internet offline backup path.
  try {
    localStorage.removeItem('lan_server_url');
    localStorage.removeItem('munyaka_lan_server_url');
    localStorage.removeItem('munyaka_munyaka_lan_server_url');
    localStorage.removeItem('server_ip');
    localStorage.removeItem('admin_server_url');
  } catch { /* private mode — nothing to clean */ }
}

// ── Critical Central Database Initialization ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
// Initialize and hydrate state from remote central DB on boot

// ── Legacy Key Auto-Migration (One-time safe migration) ──────────────────
const MIGRATION_DONE_FLAG = 'munyaka_legacy_migration_v2_done';

const migrateStorageKey = (oldKey: string, newKey: string) => {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    const oldData = localStorage.getItem(oldKey);
    const newData = localStorage.getItem(newKey);
    
    // If new key is empty but old key has valid data, preserve and copy over
    if ((!newData || newData === '[]') && oldData && oldData !== '[]') {
      localStorage.setItem(newKey, oldData);
      // Remove old redundant key to reclaim localStorage quota
      localStorage.removeItem(oldKey);
    }
  } catch (err) {
    console.warn(`[migrateStorageKey] Skipped migrating ${oldKey} to ${newKey} to protect quota:`, err);
  }
};

// Run migrations for all modules on boot exactly once
export function runLegacyKeyMigrations() {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    if (localStorage.getItem(MIGRATION_DONE_FLAG)) return;
    
    migrateStorageKey('learners', 'munyaka_learners');
    migrateStorageKey('students', 'munyaka_learners');
    migrateStorageKey('staff', 'munyaka_staff');
// Normalize and sync storage keys on boot
    migrateStorageKey('assessments', 'munyaka_assessments');
    migrateStorageKey('marks', 'munyaka_assessments');
    migrateStorageKey('munyaka_marks', 'munyaka_marks_records');

    localStorage.setItem(MIGRATION_DONE_FLAG, 'true');
  } catch (err) {
    console.warn('[runLegacyKeyMigrations] Protected from storage quota error:', err);
  }
}

// ── Consolidated Staff Migration Script ────────────────────────────────
// DISABLED: Removing legacy keys wipes registered staff data on rebuilds.
// Staff data is now read directly from primary keys without migration.

// Purge old mock/unknown records from local storage on load
try {
  const raw = localStorage.getItem('munyaka_learners');
  if (raw) {
    const parsed = JSON.parse(raw);
    const filtered = parsed.filter((s: any) =>
      s && s.name && s.name !== 'Unknown Learner' && s.name !== 'Unnamed Learner' && !s.name.includes('Unknown') && !s.name.includes('Unnamed') && s.name.trim() !== ''
    );
    if (filtered.length !== parsed.length) {
      localStorage.setItem('munyaka_learners', JSON.stringify(filtered));
    }
  }
} catch (e) {
  localStorage.removeItem('munyaka_learners');
}

// ── LocalStorage keys that hold active learner rows ────────────────────────
const LEARNER_STORAGE_KEYS = [
  'munyaka_students',
  'munyaka_master_learner_list'
];
const FEE_LEDGER_KEYS = [
  'munyaka_fees_records',
  'munyaka_student_fees',
  'munyaka_payment_records',
  'munyaka_transactions',
];

// ── One-time fee sanitizer ────────────────────────────────────────────────
// Gated by a localStorage flag so it runs at most once per browser.
// Resets all hardcoded fee fields on every stored learner to 0 and
// clears any pre-seeded fee ledger so the app starts from a clean slate.
const FEE_SANITIZER_FLAG = 'munyaka_fee_sanitizer_v1';

// ── One-time learner purge ────────────────────────────────────────────────
// Forces the active learners array to an empty `[]` state on first
// launch. Also writes the empty list to every legacy learner storage
// key so any subsequent hydrate cannot fall back to a seed file. This
// is the last migration in the chain; after it runs the table renders
// its proper "no learners" empty state.
const LEARNER_PURGE_FLAG = 'munyaka_learner_purge_v1';
function runOneTimeLearnerPurge(): void {
  // Disabled permanently
}

function runOneTimeFeeSanitizer(): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  if (window.localStorage.getItem(FEE_SANITIZER_FLAG) === 'done') return;

  try {
    // 1. Reset all hardcoded fee fields on every stored learner row.
    for (const key of LEARNER_STORAGE_KEYS) {
      const raw = window.localStorage.getItem(key);
      if (!raw) continue;
      let parsed: unknown;
      try { parsed = JSON.parse(raw); } catch { continue; }
      if (!Array.isArray(parsed) || parsed.length === 0) continue;

      let mutated = false;
      const cleaned = parsed.map((row) => {
        if (!row || typeof row !== 'object') return row;
        const r = row as Record<string, unknown>;
        const next = { ...r };
        let changed = false;
        // The fields the brief asked us to normalize. They collapse to 0
        // when the row has no custom ledger entries.
        const feeFields: Array<keyof typeof r> = [
          'totalBilled', 'totalPaid', 'balance', 'feeBalance',
          'total', 'paid', 'amountOwed', 'outstandingBalance', 'arrears',
        ];
        for (const f of feeFields) {
          if (f in next) {
            const v = next[f];
            if (typeof v === 'number' && v !== 0) {
              next[f] = 0;
              changed = true;
            } else if (v !== 0 && v !== undefined) {
              next[f] = 0;
              changed = true;
            }
          }
        }
        // Always start with an empty fee history.
        if ('feeHistory' in next) {
          if (!Array.isArray(next.feeHistory) || (next.feeHistory as unknown[]).length > 0) {
            next.feeHistory = [];
            changed = true;
          }
        }
        if (changed) mutated = true;
        return next;
      });

      if (mutated) {
        try {
          window.localStorage.setItem(key, JSON.stringify(cleaned));
        } catch (err) {
          console.error(`[fee-sanitizer] Failed to persist "${key}":`, err);
        }
      }
    }

    // 2. Clear pre-seeded fee ledgers so the app boots with empty ledgers.
    // Real fee records are only ever written through the Fees page.
    for (const key of FEE_LEDGER_KEYS) {
      try {
        const raw = window.localStorage.getItem(key);
        if (!raw) continue;
        let parsed: unknown;
        try { parsed = JSON.parse(raw); } catch { continue; }
        if (Array.isArray(parsed) && parsed.length > 0) {
          // Keep payment records / transactions intact if they exist as
          // user-entered data — only clear the legacy `fees_records` shape
          // that pre-seeded per-student ledgers into the store.
          if (key === 'munyaka_fees_records' || key === 'munyaka_student_fees') {
            window.localStorage.setItem(key, JSON.stringify({}));
          }
        } else if (key === 'munyaka_fees_records' || key === 'munyaka_student_fees') {
          // Force-write {} so the next hydrate cannot fall back to seed.
          window.localStorage.setItem(key, JSON.stringify({}));
        }
      } catch {
        /* no-op */
      }
    }

    // 3. Hard purge — remove any pre-seeded mock transaction entries that
    //    reference the legacy hardcoded amounts (45000, 52000, 38000, 68000,
    //    72000, 55000, 89000, 95000, 61000). These were used to fake the
    //    school-wide fee trend chart and must be wiped so the chart shows
    //    real data only.
    const LEGACY_MOCK_AMOUNTS = new Set([
      45000, 52000, 38000, 68000, 72000, 55000, 89000, 95000, 61000,
      12000, 8000, 4000, 15000, 18000, 20000,
    ]);
    for (const key of FEE_LEDGER_KEYS) {
      try {
        const raw = window.localStorage.getItem(key);
        if (!raw) continue;
        let parsed: unknown;
        try { parsed = JSON.parse(raw); } catch { continue; }
        if (!Array.isArray(parsed) || parsed.length === 0) continue;
        // Keep only entries that are NOT pre-seeded mock values.
        const cleaned = parsed.filter((row: any) => {
          if (!row || typeof row !== 'object') return true;
          const amt = typeof row.amount === 'number' ? row.amount : null;
          if (amt === null) return true;
          // Drop rows whose only evidence of being a mock is the exact
          // legacy amount AND a REF-style reference.
          const isLegacyRef = typeof row.ref === 'string' && /^REF00\d$/.test(row.ref);
          if (LEGACY_MOCK_AMOUNTS.has(amt) && isLegacyRef) return false;
          return true;
        });
        if (cleaned.length !== parsed.length) {
          window.localStorage.setItem(key, JSON.stringify(cleaned));
        }
      } catch {
        /* no-op */
      }
    }

    window.localStorage.setItem(FEE_SANITIZER_FLAG, 'done');
    console.info('[fee-sanitizer] Reset hardcoded fee fields on stored learners.');
  } catch (err) {
    console.error('[fee-sanitizer] Unexpected failure:', err);
  }
}

const queryClient = new QueryClient();

const App = () => {

  useEffect(() => {
      try {
        localStorage.removeItem('munyaka_students');
        const existingDb = localStorage.getItem('munyaka_central_db');
        const learnersRaw = localStorage.getItem('munyaka_learners') || localStorage.getItem('munyaka_learners_v2') || '[]';
        const activeLearners = JSON.parse(learnersRaw);

        if (!existingDb) {
                const initialDb = {
                  learners: activeLearners,
                  staff: [],
                };
                const ok = safeWrite('munyaka_central_db', initialDb, { operation: 'seed' });
                if (!ok) {
                  console.error('Storage quota exceeded during initial seed. Please clear old records.');
                } else {
                  window.dispatchEvent(new Event('central_db_updated'));
                }
              } else {
                const parsed = JSON.parse(existingDb);
                if (parsed.students) {
                  delete parsed.students;
                }
                if (!parsed.learners) {
                  parsed.learners = activeLearners;
                } else if (activeLearners.length > 0) {
                  // Merge active learners
                  parsed.learners = activeLearners;
                }
                const ok = safeWrite('munyaka_central_db', parsed, { operation: 're-seed' });
                if (!ok) {
                  console.error('Storage quota exceeded while re-seeding munyaka_central_db. Please clear old records.');
                } else {
                  window.dispatchEvent(new Event('central_db_updated'));
                }
              }
      } catch (err) {
        console.error("Failed to seed munyaka_central_db:", err);
      }
  
      // Initialize admin_pin and owner_pin in localStorage to 'munyaka' if they do not exist yet
      if (typeof window !== 'undefined' && window.localStorage) {
        try {
          if (!localStorage.getItem('admin_pin')) {
            localStorage.setItem('admin_pin', 'munyaka');
          }
          if (!localStorage.getItem('owner_pin')) {
            localStorage.setItem('owner_pin', 'munyaka');
          }
        } catch {
          /* localStorage unavailable — non-fatal */
        }
      }
    }, []);

  // ── One-time learner-data migrations ───────────────────────────────────
    // Sequential, independently-gated migrations run on first launch:
    //
    //   1. Assessment-number cleanup — removes fake MUN-XXX values that
    //      may have leaked into the `assessment` (KNEC/NEMIS) field.
    //
    //   2. Legacy admNo → admissionNo — copies the old-school admission
    //      number from `admNo` into `admissionNo` for pre-column records.
    //
    //   3. Admission-number backfill (v6) — generates `MUN-{family}-{seq}/{year}`
    //      for any learner still missing `admissionNo`. Supports PP1/PP2.
    //
    //   4. Fee sanitizer (v1) — resets all hardcoded fee fields on stored
    //      learners to 0 and clears pre-seeded fee ledgers.
    //
    // Each is idempotent and gated by its own localStorage flag.
    useEffect(() => {
      // Auto-seeding disabled to respect user purge & reset state.
      // If local storage is empty, it remains empty ([]).
      runOneTimeAssessmentCleanup();
      runOneTimeLegacyAdmNoMigration();
      runOneTimeAdmissionNoBackfill();
      runOneTimeFeeSanitizer();
      runOneTimeLearnerPurge();
    }, []);

  // Storage wipe disabled to preserve user records permanently.
  useEffect(() => {
    const bgColors: Record<string, string> = {
      amber: '#1a0f0a',
      purple: '#120822',
      emerald: '#061810',
      light: '#f8fafc',
      navy: '#0f172a',
      dark: '#030712'
    };

    let lastTheme = '';
    const applyTheme = () => {
      const currentTheme = localStorage.getItem('munyaka_app_theme') || 'light';
      // Change-only: previously this ran on every `storage` event AND
      // every 500ms, rewriting classes/styles even when nothing changed.
      if (currentTheme === lastTheme) return;
      lastTheme = currentTheme;
      const root = document.documentElement;
      root.classList.remove('theme-light', 'theme-dark', 'theme-navy', 'theme-amber', 'theme-emerald', 'theme-purple');
      root.classList.add(`theme-${currentTheme}`);

      const bgColor = bgColors[currentTheme] || (currentTheme === 'light' ? '#f8fafc' : '#030712');
      document.body.style.backgroundColor = bgColor;
      document.documentElement.style.backgroundColor = bgColor;
    };

    applyTheme();
    window.addEventListener('storage', applyTheme);
    window.addEventListener('munyaka_theme_changed', applyTheme as EventListener);

    // Slow poll as a safety net for same-tab theme writes that don't
    // fire an event; applyTheme is a no-op when the theme is unchanged.
    const interval = setInterval(() => {
      applyTheme();
    }, 5000);

    return () => {
      window.removeEventListener('storage', applyTheme);
      window.removeEventListener('munyaka_theme_changed', applyTheme as EventListener);
      clearInterval(interval);
    };
  }, []);

  return (
    <AppErrorBoundary>
      <div className="w-full max-w-full overflow-x-hidden min-h-screen bg-[var(--app-bg)] text-[var(--app-text)] transition-colors duration-300">
      <HashRouter>
          <AuthProvider>
            <AuthGate>
              <NotificationProvider>
                {(() => {
                  const initialTheme = typeof window !== 'undefined' ? localStorage.getItem('munyaka_app_theme') || 'light' : 'light';
                  return (
                    <ThemeProvider attribute="class" defaultTheme={initialTheme} enableSystem>
                      <TooltipProvider>
                    <Toaster />
                    <Sonner />
                    <GlobalExportListener />
                    <SchoolProvider>
                      <LearnerProvider>
                        <CorruptedLearnerPurgeGuard />
                        <MediaPlayerProvider>
                          <Routes>
                            {/* Public Routes */}
                      <Route path="/login" element={<Login />} />
                      <Route path="/portal" element={<ParentPortal />} />
                      <Route path="/reset-password" element={<PasswordResetCallback />} />

                      {/* Protected Routes */}
                      <Route path="/jamlyan-analytics" element={<ProtectedRoute allowedRoles={['jamlyan_analytics', 'platform_owner', 'owner', 'super_admin']}><JamlyanAnalyticsPortal /></ProtectedRoute>} />
                      <Route path="/jamlyan-analytics/subscriptions" element={<ProtectedRoute allowedRoles={['jamlyan_analytics', 'platform_owner', 'owner', 'super_admin']}><JamlyanAnalyticsPortal /></ProtectedRoute>} />
                      <Route path="/payment-management" element={<ProtectedRoute allowedRoles={['jamlyan_analytics', 'platform_owner', 'owner', 'super_admin']}><PaymentManagement /></ProtectedRoute>} />
                      <Route path="/" element={<ProtectedRoute><AppUnlock><Layout><Dashboard /></Layout></AppUnlock></ProtectedRoute>} />
                      <Route path="/dashboard" element={<ProtectedRoute><AppUnlock><Layout><Dashboard /></Layout></AppUnlock></ProtectedRoute>} />
                      <Route path="/student-dashboard" element={<ProtectedRoute><AppUnlock><Layout><StudentDashboard /></Layout></AppUnlock></ProtectedRoute>} />
                      <Route path="/admin-dashboard" element={<ProtectedRoute allowedRoles={['admin', 'owner', 'developer', 'super_admin', 'school_admin']}><AppUnlock><Layout><Dashboard /></Layout></AppUnlock></ProtectedRoute>} />
                      <Route path="/index" element={<ProtectedRoute><AppUnlock><Layout><Index /></Layout></AppUnlock></ProtectedRoute>} />
                      <Route path="/learners" element={<ProtectedRoute><AppUnlock><Layout><Learners /></Layout></AppUnlock></ProtectedRoute>} />
                      <Route path="/learners/archive" element={<ProtectedRoute allowedRoles={['admin', 'owner', 'developer', 'super_admin']}><AppUnlock><Layout><TransferredLearnersArchive /></Layout></AppUnlock></ProtectedRoute>} />
                      <Route path="/learners/:id" element={<ProtectedRoute><AppUnlock><Layout><LearnerProfile /></Layout></AppUnlock></ProtectedRoute>} />
                      <Route path="/students/:id" element={<ProtectedRoute><AppUnlock><Layout><LearnerProfile /></Layout></AppUnlock></ProtectedRoute>} />
                      <Route path="/grades" element={<ProtectedRoute allowedRoles={['admin', 'owner', 'developer', 'teacher', 'class_teacher', 'subject_teacher', 'head_teacher', 'senior_teacher']}><AppUnlock><Layout><GradesStreams /></Layout></AppUnlock></ProtectedRoute>} />
                      <Route path="/learning-areas" element={<ProtectedRoute allowedRoles={['admin', 'owner', 'developer', 'teacher', 'class_teacher', 'subject_teacher', 'head_teacher', 'senior_teacher']}><AppUnlock><Layout><LearningAreas /></Layout></AppUnlock></ProtectedRoute>} />
                      <Route path="/exam-types" element={<ProtectedRoute allowedRoles={['admin', 'owner', 'developer', 'teacher', 'class_teacher', 'subject_teacher', 'head_teacher', 'senior_teacher']}><AppUnlock><Layout><ExamTypes /></Layout></AppUnlock></ProtectedRoute>} />
                      <Route path="/teacher/exam-types" element={<ProtectedRoute allowedRoles={['admin', 'owner', 'developer', 'teacher', 'class_teacher', 'subject_teacher', 'head_teacher', 'senior_teacher']}><AppUnlock><Layout><ExamTypes /></Layout></AppUnlock></ProtectedRoute>} />
                      <Route path="/staff" element={<Navigate to="/staff-registry" replace />} />
                      <Route path="/staff/attendance" element={<ProtectedRoute allowedRoles={['admin', 'owner', 'developer', 'teacher', 'class_teacher', 'subject_teacher', 'head_teacher', 'senior_teacher']}><AppUnlock><Layout><StaffAttendancePage /></Layout></AppUnlock></ProtectedRoute>} />
                      <Route path="/staff/check-in" element={<ProtectedRoute allowedRoles={['admin', 'owner', 'developer', 'dhoi', 'class_teacher', 'subject_teacher', 'ict_teacher', 'lab_teacher', 'library_teacher', 'tools_inventory_teacher', 'support_staff', 'staff', 'teacher', 'head_teacher', 'bursar', 'secretary', 'store_manager', 'ict']}><AppUnlock><Layout><StaffCheckInSelector /></Layout></AppUnlock></ProtectedRoute>} />
                      <Route path="/staff-checkin" element={<ProtectedRoute allowedRoles={['admin', 'owner', 'developer', 'dhoi', 'class_teacher', 'subject_teacher', 'ict_teacher', 'lab_teacher', 'library_teacher', 'tools_inventory_teacher', 'support_staff', 'staff', 'teacher', 'head_teacher', 'bursar', 'secretary', 'store_manager', 'ict']}><AppUnlock><Layout><StaffCheckIn /></Layout></AppUnlock></ProtectedRoute>} />
                      <Route path="/staff/attendance-monitor" element={<ProtectedRoute allowedRoles={['admin', 'owner', 'developer', 'head_teacher', 'senior_teacher']}><AppUnlock><Layout><AttendanceMonitor /></Layout></AppUnlock></ProtectedRoute>} />
                      <Route path="/staff/:id" element={<Navigate to="/staff-registry" replace />} />
                      <Route path="/communication" element={<ProtectedRoute><AppUnlock><Layout><SchoolAnnouncements /></Layout></AppUnlock></ProtectedRoute>} />
                      <Route path="/teacher-communication" element={<ProtectedRoute allowedRoles={['teacher', 'class_teacher', 'subject_teacher', 'head_teacher', 'senior_teacher', 'admin', 'owner', 'developer']}><AppUnlock><Layout><TeacherCommunication /></Layout></AppUnlock></ProtectedRoute>} />
                      <Route path="/notices" element={<ProtectedRoute><AppUnlock><Layout><NoticeAndEvents defaultTab="announcements" /></Layout></AppUnlock></ProtectedRoute>} />
                      <Route path="/posters" element={<ProtectedRoute allowedRoles={['admin', 'owner', 'developer', 'teacher', 'class_teacher', 'subject_teacher', 'head_teacher', 'senior_teacher', 'staff', 'bursar', 'librarian', 'ict_teacher', 'support_staff']}><AppUnlock><Layout><Posters /></Layout></AppUnlock></ProtectedRoute>} />
                      <Route path="/noticeboard" element={<ProtectedRoute allowedRoles={['admin', 'owner', 'developer', 'teacher', 'class_teacher', 'subject_teacher', 'head_teacher', 'senior_teacher', 'staff', 'bursar', 'librarian', 'ict_teacher', 'support_staff']}><AppUnlock><Layout><Posters /></Layout></AppUnlock></ProtectedRoute>} />
                      <Route path="/timetable" element={<ProtectedRoute allowedRoles={['admin', 'owner', 'developer', 'teacher', 'class_teacher', 'subject_teacher', 'head_teacher', 'senior_teacher']}><AppUnlock><Layout><Timetable /></Layout></AppUnlock></ProtectedRoute>} />
                      <Route path="/registration" element={<ProtectedRoute allowedRoles={['admin', 'owner', 'developer']}><AppUnlock><Layout><Registration /></Layout></AppUnlock></ProtectedRoute>} />
                      <Route path="/attendance" element={<ProtectedRoute allowedRoles={['admin', 'owner', 'developer', 'teacher', 'class_teacher', 'subject_teacher', 'head_teacher', 'senior_teacher']}><AppUnlock><Layout><Attendance /></Layout></AppUnlock></ProtectedRoute>} />
                      <Route path="/assessments" element={<ProtectedRoute allowedRoles={['admin', 'owner', 'developer', 'teacher', 'class_teacher', 'subject_teacher', 'head_teacher', 'senior_teacher']}><AppUnlock><Layout><Assessments /></Layout></AppUnlock></ProtectedRoute>} />
                      <Route path="/assessment-settings" element={<ProtectedRoute allowedRoles={['admin', 'owner', 'developer', 'teacher', 'class_teacher', 'subject_teacher', 'head_teacher', 'senior_teacher']}><AppUnlock><Layout><AssessmentSettings /></Layout></AppUnlock></ProtectedRoute>} />
                                            <Route path="/admin/harmonization" element={<ProtectedRoute allowedRoles={['admin', 'hoi', 'dhoi', 'owner', 'developer']}><AppUnlock><Layout><AdminHarmonizationHub /></Layout></AppUnlock></ProtectedRoute>} />
                                            <Route path="/admin-harmonization-hub" element={<ProtectedRoute allowedRoles={['admin', 'hoi', 'dhoi', 'owner', 'developer']}><AppUnlock><Layout><AdminHarmonizationHub /></Layout></AppUnlock></ProtectedRoute>} />
                                            <Route path="/teacher/export" element={<ProtectedRoute allowedRoles={['teacher', 'class_teacher', 'subject_teacher', 'head_teacher', 'senior_teacher', 'admin', 'owner', 'developer']}><AppUnlock><Layout><TeacherExportView /></Layout></AppUnlock></ProtectedRoute>} />
                                            <Route path="/teacher-export" element={<ProtectedRoute allowedRoles={['teacher', 'class_teacher', 'subject_teacher', 'head_teacher', 'senior_teacher', 'admin', 'owner', 'developer']}><AppUnlock><Layout><TeacherExportView /></Layout></AppUnlock></ProtectedRoute>} />
                                            <Route path="/librarian/portal" element={<ProtectedRoute allowedRoles={['librarian', 'library_teacher', 'admin', 'owner', 'developer']}><AppUnlock><Layout><LibrarianPortalView /></Layout></AppUnlock></ProtectedRoute>} />
                                            <Route path="/librarian-dashboard" element={<ProtectedRoute allowedRoles={['librarian', 'library_teacher', 'admin', 'owner', 'developer']}><AppUnlock><Layout><LibrarianDashboardView /></Layout></AppUnlock></ProtectedRoute>} />
                                            <Route path="/ict" element={<ProtectedRoute allowedRoles={['ict_teacher', 'ict_technician', 'admin', 'owner', 'developer']}><AppUnlock><Layout><ICTPortalDashboard /></Layout></AppUnlock></ProtectedRoute>} />
                                            <Route path="/ict/portal" element={<ProtectedRoute allowedRoles={['ict_teacher', 'ict_technician', 'admin', 'owner', 'developer']}><AppUnlock><Layout><ICTLabManagement /></Layout></AppUnlock></ProtectedRoute>} />
                                            <Route path="/bursar/portal" element={<ProtectedRoute allowedRoles={['bursar', 'admin', 'owner', 'developer']}><AppUnlock><Layout><BursarPortalView /></Layout></AppUnlock></ProtectedRoute>} />
                                            <Route path="/headteacher/portal" element={<ProtectedRoute allowedRoles={['head_teacher', 'senior_teacher', 'admin', 'owner', 'developer']}><AppUnlock><Layout><HeadteacherPortalView /></Layout></AppUnlock></ProtectedRoute>} />
                                            <Route path="/support/portal" element={<ProtectedRoute allowedRoles={['support', 'maintenance', 'admin', 'owner', 'developer']}><AppUnlock><Layout><SupportStaffPortalView /></Layout></AppUnlock></ProtectedRoute>} />
                                            <Route path="/security/portal" element={<ProtectedRoute allowedRoles={['security', 'guard', 'admin', 'owner', 'developer']}><AppUnlock><Layout><SecurityPortalView /></Layout></AppUnlock></ProtectedRoute>} />
                                            <Route path="/question-creator" element={<ProtectedRoute allowedRoles={['admin', 'owner', 'developer', 'teacher', 'class_teacher', 'subject_teacher', 'head_teacher', 'senior_teacher']}><AppUnlock><Layout><QuestionCreator /></Layout></AppUnlock></ProtectedRoute>} />
                      <Route path="/student-assessment" element={<ProtectedRoute><AppUnlock><Layout><LearnerAssessment /></Layout></AppUnlock></ProtectedRoute>} />
                      <Route path="/grading" element={<ProtectedRoute allowedRoles={['admin', 'owner', 'developer', 'teacher', 'class_teacher', 'subject_teacher', 'head_teacher', 'senior_teacher']}><AppUnlock><Layout><GradingReview /></Layout></AppUnlock></ProtectedRoute>} />
                      <Route path="/assessments/import" element={<ProtectedRoute allowedRoles={['admin', 'owner', 'developer', 'teacher', 'class_teacher', 'subject_teacher', 'head_teacher', 'senior_teacher']}><AppUnlock><Layout><AssessmentImport /></Layout></AppUnlock></ProtectedRoute>} />
                      <Route path="/assessments/student" element={<LearnerAssessmentPage />} />
                      <Route path="/assessments/grading" element={<ProtectedRoute allowedRoles={['admin', 'owner', 'developer', 'teacher', 'class_teacher', 'subject_teacher', 'head_teacher', 'senior_teacher']}><AppUnlock><Layout><TeacherGradingPage /></Layout></AppUnlock></ProtectedRoute>} />
                      <Route path="/assessments/create" element={<ProtectedRoute allowedRoles={['admin', 'owner', 'developer', 'teacher', 'class_teacher', 'subject_teacher', 'head_teacher', 'senior_teacher']}><AppUnlock><Layout><ExamCreatorPage /></Layout></AppUnlock></ProtectedRoute>} />
                      <Route path="/exam-questions-generator" element={<ProtectedRoute allowedRoles={['admin', 'owner', 'developer', 'teacher', 'class_teacher', 'subject_teacher', 'head_teacher', 'senior_teacher']}><AppUnlock><Layout><ExamQuestionsGenerator /></Layout></AppUnlock></ProtectedRoute>} />
                      <Route path="/assessments/list" element={<ProtectedRoute allowedRoles={['admin', 'owner', 'developer', 'teacher', 'class_teacher', 'subject_teacher', 'head_teacher', 'senior_teacher', 'student']}><AppUnlock><Layout><SetExamsListPage /></Layout></AppUnlock></ProtectedRoute>} />
                      <Route path="/assessments/marked-scripts" element={<ProtectedRoute allowedRoles={['admin', 'owner', 'developer', 'teacher', 'class_teacher', 'subject_teacher', 'head_teacher', 'senior_teacher']}><AppUnlock><Layout><MarkedScriptsPage /></Layout></AppUnlock></ProtectedRoute>} />
                      <Route path="/analysis" element={<ProtectedRoute allowedRoles={['admin', 'owner', 'developer', 'teacher', 'class_teacher', 'subject_teacher', 'head_teacher', 'senior_teacher']}><AppUnlock><Layout><ResultsAnalysis /></Layout></AppUnlock></ProtectedRoute>} />
                      <Route path="/portfolio" element={<ProtectedRoute><AppUnlock><Layout><Portfolio /></Layout></AppUnlock></ProtectedRoute>} />
                      <Route path="/staff-registry" element={<ProtectedRoute allowedRoles={['admin', 'owner', 'developer']}><AppUnlock><Layout><StaffRegistry /></Layout></AppUnlock></ProtectedRoute>} />
                      <Route path="/staff-storage-scanner" element={<ProtectedRoute allowedRoles={['admin', 'owner', 'developer']}><AppUnlock><Layout><StaffStorageScanner /></Layout></AppUnlock></ProtectedRoute>} />
                      <Route path="/science-lab" element={<ProtectedRoute><AppUnlock><Layout><ScienceLab /></Layout></AppUnlock></ProtectedRoute>} />
                      <Route path="/library" element={<ProtectedRoute allowedRoles={['admin', 'owner', 'developer', 'librarian', 'library_teacher']}><AppUnlock><Layout><Library /></Layout></AppUnlock></ProtectedRoute>} />
                      {/* Teacher Library Issue & Return (Teachers Portal sidebar item): Issued to Me (Library -> Teacher) + Issued to Learners (Teacher -> Learners). Role-based teacher access; librarian routes above stay untouched. */}
                      <Route path="/library-issue-return" element={<ProtectedRoute allowedRoles={['admin', 'owner', 'developer', 'teacher', 'class_teacher', 'subject_teacher', 'head_teacher', 'senior_teacher', 'ict_teacher', 'ict_technician', 'librarian', 'library_teacher', 'staff', 'dhoi']}><AppUnlock><Layout><LibraryIssueReturn /></Layout></AppUnlock></ProtectedRoute>} />
                      {/* Tools & Resources (/inventory) is removed from the ICT teacher portal — ProtectedRoute redirects ICT staff to /ict-lab; other roles keep access. */}
                      <Route path="/inventory" element={<ProtectedRoute><AppUnlock><Layout><Inventory /></Layout></AppUnlock></ProtectedRoute>} />
                      <Route path="/fees" element={<ProtectedRoute allowedRoles={['admin', 'owner', 'developer', 'bursar', 'accountant', 'head_teacher', 'senior_teacher']}><AppUnlock><Layout><Fees /></Layout></AppUnlock></ProtectedRoute>} />
                      {/* Legacy: the standalone Central Data & APK Master Export view was removed — backup/restore/cleanup now live in Settings → Database & Backups. Redirect old links/bookmarks there. */}
                      <Route path="/central-data" element={<Navigate to="/settings" replace />} />
                      <Route path="/reports" element={<ProtectedRoute allowedRoles={['admin', 'owner', 'developer', 'teacher', 'class_teacher', 'subject_teacher', 'head_teacher', 'senior_teacher']}><AppUnlock><Layout><ReportCards /></Layout></AppUnlock></ProtectedRoute>} />
                      <Route path="/settings" element={<ProtectedRoute allowedRoles={['admin', 'owner', 'developer']}><AppUnlock><Layout><Settings /></Layout></AppUnlock></ProtectedRoute>} />
                      <Route path="/profile" element={<ProtectedRoute allowedRoles={['admin', 'owner', 'developer']}><AppUnlock><Layout><AdminProfile /></Layout></AppUnlock></ProtectedRoute>} />
                      <Route path="/promote" element={<ProtectedRoute allowedRoles={['admin', 'owner', 'developer']}><AppUnlock><Layout><Promote /></Layout></AppUnlock></ProtectedRoute>} />
                      <Route path="/digital-hub" element={<ProtectedRoute><AppUnlock><Layout><DigitalHub /></Layout></AppUnlock></ProtectedRoute>} />
                      <Route path="/digital-literacy-videos" element={<ProtectedRoute><AppUnlock><Layout><DigitalLiteracyVideos /></Layout></AppUnlock></ProtectedRoute>} />
                      <Route path="/ict-lab" element={<ProtectedRoute allowedRoles={['admin', 'owner', 'developer', 'head_teacher', 'ict_teacher', 'ict_technician']}><AppUnlock><Layout><ICTLabManagement /></Layout></AppUnlock></ProtectedRoute>} />
                      {/* Dedicated Lab Timetable & Schedules view (ICT sidebar menu item). Local-first: hydrates from localStorage with zero extra cloud reads. Kept separate from the general Class Timetable (/timetable). */}
                      <Route path="/lab-timetable" element={<ProtectedRoute allowedRoles={['admin', 'owner', 'developer', 'head_teacher', 'ict_teacher', 'ict_technician']}><AppUnlock><Layout><LabTimetableSchedules /></Layout></AppUnlock></ProtectedRoute>} />
                      <Route path="/ict-lab/timetable" element={<ProtectedRoute allowedRoles={['admin', 'owner', 'developer', 'head_teacher', 'ict_teacher', 'ict_technician']}><AppUnlock><Layout><LabTimetableSchedules /></Layout></AppUnlock></ProtectedRoute>} />
                      <Route path="/system-management" element={<ProtectedRoute allowedRoles={['admin', 'owner', 'developer', 'head_teacher']}><AppUnlock><Layout><SystemAndAccountManagement /></Layout></AppUnlock></ProtectedRoute>} />
                      <Route path="/owner/subscriptions" element={<ProtectedRoute allowedRoles={['owner', 'admin', 'developer']}><AppUnlock><Layout><PaymentManagement /></Layout></AppUnlock></ProtectedRoute>} />
                      <Route path="/dev/subscriptions" element={<ProtectedRoute allowedRoles={['owner', 'admin', 'developer']}><AppUnlock><Layout><PaymentManagement /></Layout></AppUnlock></ProtectedRoute>} />
                      <Route path="/dev/tenants" element={<ProtectedRoute allowedRoles={['owner', 'admin', 'developer']}><AppUnlock><Layout><OwnersDashboard /></Layout></AppUnlock></ProtectedRoute>} />
                      <Route path="/digital-skills" element={<ProtectedRoute><AppUnlock><Layout><DigitalSkillsAssessment /></Layout></AppUnlock></ProtectedRoute>} />
                      <Route path="/practical-competencies" element={<ProtectedRoute><AppUnlock><Layout><PracticalCompetencies /></Layout></AppUnlock></ProtectedRoute>} />
                      <Route path="/study-corner" element={<ProtectedRoute><AppUnlock><Layout><StudyCorner /></Layout></AppUnlock></ProtectedRoute>} />
                      <Route path="/games" element={<ProtectedRoute><AppUnlock><Layout><GamesHub /></Layout></AppUnlock></ProtectedRoute>} />
                      <Route path="/settings/profile" element={<ProtectedRoute allowedRoles={['owner', 'admin', 'developer']}><AppUnlock><Layout><ProfileSettings /></Layout></AppUnlock></ProtectedRoute>} />
                      <Route path="/admin/control-center" element={<ProtectedRoute allowedRoles={['admin', 'owner', 'developer']} blockedRoles={['bursar', 'parent', 'student', 'teacher', 'subject_teacher', 'class_teacher']}><AppUnlock><Layout><AdminControlCenter /></Layout></AppUnlock></ProtectedRoute>} />
                      <Route path="/mobile/settings" element={<ProtectedRoute><AppUnlock><Layout><MobileSettings /></Layout></AppUnlock></ProtectedRoute>} />
                      {/* Legacy LAN server config routes retired — redirect to the
                          Firestore sync settings (Settings → Cloud DB) instead. */}
                      <Route path="/lan-config" element={<Navigate to="/settings" replace />} />
                      <Route path="/lan-server-config" element={<Navigate to="/settings" replace />} />
                      <Route path="/teacher-lan-config" element={<Navigate to="/teacher/export" replace />} />
                      <Route path="/server" element={<Navigate to="/settings" replace />} />
                      <Route path="/media-player" element={<ProtectedRoute><AppUnlock><Layout><MediaPlayerPage /></Layout></AppUnlock></ProtectedRoute>} />
                      {/* Legacy dashboard aliases — old role-landing paths,
                          bookmarks, and fallback redirects must never hit
                          the catch-all NotFound screen. All staff roles
                          land on the active dashboard (/dashboard). */}
                      <Route path="/teacher-dashboard" element={<Navigate to="/dashboard" replace />} />
                      <Route path="/staff-dashboard" element={<Navigate to="/dashboard" replace />} />
                      <Route path="/teaching-staff-dashboard" element={<Navigate to="/dashboard" replace />} />
                      <Route path="/library-dashboard" element={<Navigate to="/librarian-dashboard" replace />} />
                      <Route path="/finance-dashboard" element={<Navigate to="/dashboard" replace />} />
                      <Route path="/clinic-dashboard" element={<Navigate to="/dashboard" replace />} />
                      <Route path="/hostel-dashboard" element={<Navigate to="/dashboard" replace />} />
                      <Route path="/transport-dashboard" element={<Navigate to="/dashboard" replace />} />
                      <Route path="/inventory-dashboard" element={<Navigate to="/dashboard" replace />} />
                      <Route path="/cafeteria-dashboard" element={<Navigate to="/dashboard" replace />} />
                      <Route path="/security-dashboard" element={<Navigate to="/dashboard" replace />} />
                      <Route path="/hr-dashboard" element={<Navigate to="/dashboard" replace />} />
                      <Route path="/exam-dashboard" element={<Navigate to="/dashboard" replace />} />
                      <Route path="/counselor-dashboard" element={<Navigate to="/dashboard" replace />} />
                      <Route path="/extracurricular-dashboard" element={<Navigate to="/dashboard" replace />} />
                      <Route path="/alumni-dashboard" element={<Navigate to="/dashboard" replace />} />
                      <Route path="/reception-dashboard" element={<Navigate to="/dashboard" replace />} />
                      <Route path="/student-portal" element={<Navigate to="/student-dashboard" replace />} />
                      <Route path="/parent-portal" element={<Navigate to="/portal" replace />} />
                      <Route path="*" element={<NotFound />} />
                    </Routes>
                    <MiniPlayer />
                  </MediaPlayerProvider>
                    </LearnerProvider>
                  </SchoolProvider>
                  </TooltipProvider>
                </ThemeProvider>
                  );
                })()}
              </NotificationProvider>
            </AuthGate>
          </AuthProvider>
        </HashRouter>
      </div>
    </AppErrorBoundary>
  );
};

export default App;
