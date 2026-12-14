import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { syncUnifiedAuthRecord, hydrateUnifiedAuthFromFirestore } from '@/services/unifiedAuthSync';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu';
import {
  Users,
  Shield,
  ShieldCheck,
  Trash2,
  RefreshCw,
  ExternalLink,
  MoreVertical,
  Lock,
  RotateCcw,
  Mail,
  Bell,
  BellOff,
  UserX,
  Eye,
  EyeOff,
  Copy,
  GraduationCap,
  Layers,
  Award,
  CalendarDays,
  Clock,
  ClipboardCheck,
  Activity,
  FileText,
  Cloud,
  ArrowRight,
  AlertTriangle,
  CheckCircle2,
  Settings as SettingsIcon,
  BookOpen,
  TrendingUp
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { showSuccess, showError } from '@/utils/toast';
import { verifyActiveAdminPassword } from '@/services/adminCredentials';
import { getStaffMaster } from '@/services/staffMasterService';
import { normalizeStaffList, resolveStaffAccessCode } from '@/utils/staffCanonicalUtils';
import { stampStaffDirty } from '@/services/incrementalSyncEngine';
import { allocationRuleLabels, normalizeAllocationRules } from '@/utils/staffAllocationRules';
import { purgeStaffMember } from '@/services/staffPurgeService';
import { filterDeletedStaff } from '@/utils/staffTombstones';
import AdminHarmonizationHub from '@/components/admin/AdminHarmonizationHub';
import { readGradesAndStreams, getStreamsForGrade } from '@/services/gradesStreamsConfig';
import { getExamTypes } from '@/data/defaultExamTypes';
import { buildAttendanceMonitorSnapshot } from '@/services/attendanceMonitorService';
import { eatTodayKey, formatDisplayDate } from '@/utils/dateKeys';
import {
  readAttendanceRules,
  normalizeAttendanceRules,
  normalizeTermValue,
  unwrapSettingsValue,
  type AttendanceRules,
} from '@/utils/schoolSettings';
import { saveAllSettings, saveAttendanceRules } from '@/services/settingsSync';
import { writeStorage } from '@/services/persistentStore';
import { getActivityLog, getActivityTypeLabel, formatRelativeTime } from '@/services/activityLog';
import { getDeletionAuditLog } from '@/services/deletionAuditLog';
import { getSyncState, subscribeSyncState, type SyncStatus } from '@/services/firestoreSync';
import {
  getUniversalQueueLength,
  getUniversalPendingItems,
  isUniversalFlushInProgress,
} from '@/services/universalFirestoreSync';
import { getActiveLicenseSync, subscribeActiveLicense, type ActiveLicensePayload } from '@/services/activeLicenseService';
import { capitalizeWords } from '@/utils/capitalize';
import { normalizeKey } from '@/utils/caseNormalize';
import { cn } from '@/lib/utils';

/* ─────────────────────────────────────────────────────────────────────────────
   Admin Control Center — school governance, access control, oversight and
   teacher-export harmonization.

   JSON backup / restore lives SOLELY in Settings → Database & Backups.
   This page intentionally has no backup card; it links there instead.

   Sections:
     1. Staff & Access Control
     2. Academic & Term Governance
     3. Staff Attendance & Shift Oversight
     4. Admin Harmonization Hub
     5. System Audit & License Status

   All sync safeguards (anti-wipe guards, single-flight mutex, remote-echo
   hash guard, delta-only per-record sync, single-document settings sync,
   tombstones, cascading deletes) live in the sync services and are
   untouched by this page — it only reads through them and saves via the
   canonical settings-sync entry points.
───────────────────────────────────────────────────────────────────────────── */

const SETTINGS_BLOB_KEYS = [
  'munyaka_system_settings',
  'munyaka_system_settings_v3',
  'school_profile',
  'munyaka_school_profile',
  'system_settings',
] as const;

function readSettingsBlob(): Record<string, any> {
  for (const key of SETTINGS_BLOB_KEYS) {
    try {
      const raw = localStorage.getItem(key);
      if (!raw) continue;
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
    } catch {
      /* try next key */
    }
  }
  return {};
}

function readLockedTermsMap(): Record<string, boolean> {
  try {
    const raw = localStorage.getItem('munyaka_locked_terms_map');
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function readArchivedTerms(): string[] {
  try {
    const raw = localStorage.getItem('munyaka_archived_terms');
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.map((t) => String(t)) : [];
  } catch {
    return [];
  }
}

interface SecurityAuditEntry {
  id?: string;
  timestamp?: string;
  userRole?: string;
  userName?: string;
  action?: string;
  status?: string;
}

function readSecurityAuditLogs(): SecurityAuditEntry[] {
  try {
    const raw = localStorage.getItem('munyaka_security_audit_logs');
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/** Class / stream / subject allocation chips for one staff record. */
function allocationChipsFor(u: any): string[] {
  const chips: string[] = [];
  const seen = new Set<string>();
  const push = (value: unknown) => {
    const text = capitalizeWords(String(value ?? '').trim());
    if (!text) return;
    const key = normalizeKey(text);
    if (!key || seen.has(key)) return;
    seen.add(key);
    chips.push(text);
  };

  // Independent allocation rules first — exact per-grade/stream labels.
  const ruleLabels = allocationRuleLabels(normalizeAllocationRules(u?.allocationRules));
  if (ruleLabels.length > 0) {
    ruleLabels.forEach((label) => push(label));
    return chips;
  }
  const pushList = (value: unknown) => {
    if (!Array.isArray(value)) return;
    value.forEach((item) => {
      if (typeof item === 'string') {
        push(item);
      } else if (item && typeof item === 'object') {
        const rec = item as Record<string, any>;
        const subject = rec.subject || rec.name || rec.learningArea || '';
        const grade = rec.grade || rec.class || rec.assignedGrade || '';
        const stream = rec.stream || rec.assignedStream || '';
        const label = [subject, grade, stream].map((p) => String(p || '').trim()).filter(Boolean).join(' · ');
        push(label || subject);
      }
    });
  };

  push(u?.assignedGrade || u?.assignedClass || u?.grade);
  push(u?.assignedStream || u?.stream);
  push(u?.homeroomGrade);
  push(u?.homeroomStream);
  push(u?.homeroom);
  pushList(u?.assignedClasses);
  pushList(u?.assignedGrades);
  pushList(u?.assignedStreams);
  pushList(u?.classes);
  pushList(u?.streams);
  pushList(u?.assignedSubjects);
  pushList(u?.subjectAllocations);
  pushList(u?.teachingSubjects);
  pushList(u?.subjects);
  pushList(u?.allocations);
  pushList(u?.subjectAssignments);
  pushList(u?.detailedAssignments);
  return chips;
}

const SectionHeader: React.FC<{
  icon: React.ElementType;
  title: string;
  description: string;
  accentClass: string;
}> = ({ icon: Icon, title, description, accentClass }) => (
  <div className="flex items-start gap-3 min-w-0">
    <div className={cn('w-11 h-11 rounded-2xl flex items-center justify-center shrink-0', accentClass)}>
      <Icon size={22} />
    </div>
    <div className="min-w-0">
      <h2 className="text-xl font-black text-slate-900 dark:text-white tracking-tight">{title}</h2>
      <p className="text-sm text-slate-500 dark:text-slate-400 font-medium">{description}</p>
    </div>
  </div>
);

export const AdminControlCenter: React.FC = () => {
  const [staff, setStaff] = useState<any[]>([]);
  // Track revealed access codes by staff id / email
  const [revealedPasswords, setRevealedPasswords] = useState<Record<string, boolean>>({});
  const [staffToRemove, setStaffToRemove] = useState<any | null>(null);
  const [isAdminPasswordModalOpen, setIsAdminPasswordModalOpen] = useState(false);
  const [adminPasswordInput, setAdminPasswordInput] = useState('');
  const [adminPasswordError, setAdminPasswordError] = useState('');

  // ── Shared live-refresh version (storage / settings / sync events) ──────
  const [dataVersion, setDataVersion] = useState(0);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => setDataVersion((v) => v + 1), 500);
    };
    window.addEventListener('storage', schedule);
    window.addEventListener('munyaka:data-changed', schedule);
    window.addEventListener('munyaka:school-settings-updated', schedule);
    window.addEventListener('jamlyan:universal-queue-updated', schedule as EventListener);
    return () => {
      if (timer) clearTimeout(timer);
      window.removeEventListener('storage', schedule);
      window.removeEventListener('munyaka:data-changed', schedule);
      window.removeEventListener('munyaka:school-settings-updated', schedule);
      window.removeEventListener('jamlyan:universal-queue-updated', schedule as EventListener);
    };
  }, []);

  // ── Academic & term governance state ────────────────────────────────────
  const initialBlob = useMemo(() => readSettingsBlob(), []);
  const [currentTerm, setCurrentTerm] = useState<string>(
    () => normalizeTermValue(initialBlob.currentTerm) || normalizeTermValue(localStorage.getItem('munyaka_active_term')) || unwrapSettingsValue(initialBlob.currentTerm) || localStorage.getItem('munyaka_active_term') || 'Term 3',
  );
  const [academicYear, setAcademicYear] = useState<string>(
    () => unwrapSettingsValue(initialBlob.academicYear) || String(new Date().getFullYear()),
  );
  const [isTermLocked, setIsTermLocked] = useState<boolean>(() => {
    if (typeof initialBlob.isTermLocked === 'boolean') return initialBlob.isTermLocked;
    return localStorage.getItem('munyaka_term_locked') === 'true';
  });
  const [autoLockTerms, setAutoLockTerms] = useState<boolean>(() =>
    typeof initialBlob.autoLockTerms === 'boolean' ? initialBlob.autoLockTerms : true,
  );
  const [isSavingTerm, setIsSavingTerm] = useState(false);
  const [lockedTermsMap, setLockedTermsMap] = useState<Record<string, boolean>>(() => readLockedTermsMap());
  const [archivedTerms, setArchivedTerms] = useState<string[]>(() => readArchivedTerms());

  const gradesStreams = useMemo(() => readGradesAndStreams(), [dataVersion]);
  const examTypes = useMemo(() => getExamTypes(), [dataVersion]);

  const periodKey = `${currentTerm} ${academicYear}`;
  const isPeriodLocked =
    !!lockedTermsMap[periodKey] ||
    !!lockedTermsMap[`${currentTerm}-${academicYear}`] ||
    !!lockedTermsMap[currentTerm] ||
    archivedTerms.includes(periodKey);

  const lockedPeriods = useMemo(() => {
    const keys = new Set<string>([
      ...Object.keys(lockedTermsMap).filter((k) => lockedTermsMap[k]),
      ...archivedTerms,
    ]);
    return Array.from(keys).sort((a, b) => a.localeCompare(b));
  }, [lockedTermsMap, archivedTerms]);

  const handleSaveTermControls = async () => {
    if (isSavingTerm) return;
    setIsSavingTerm(true);
    try {
      // Merge into the existing single settings blob and save through the
      // canonical settings-sync entry point (single settings document —
      // never per-field queue keys). Attendance rules are preserved by
      // saveAllSettings' guard.
      const cleanTerm = normalizeTermValue(currentTerm) || currentTerm;
      const merged = {
        ...readSettingsBlob(),
        currentTerm: cleanTerm,
        academicYear,
        isTermLocked,
        autoLockTerms,
      };
      const result = await saveAllSettings({ settings: merged });
      // saveAllSettings already persists munyaka_active_term / activeTerm /
      // munyaka_term_locked locally; mirror them here as a belt-and-braces
      // so every legacy reader sees the change immediately.
      try {
        localStorage.setItem('munyaka_active_term', cleanTerm);
        localStorage.setItem('activeTerm', cleanTerm);
        localStorage.setItem('munyaka_term_locked', String(isTermLocked));
      } catch {
        /* best effort */
      }
      window.dispatchEvent(new Event('munyaka:data-changed'));
      setDataVersion((v) => v + 1);
      if (result.failedPaths.length > 0) {
        showSuccess('Term controls saved locally — cloud push will retry on next sync.');
      } else {
        showSuccess(`Term controls saved: ${cleanTerm} · ${academicYear} · ${isTermLocked ? 'Locked' : 'Unlocked'}.`);
      }
    } catch {
      showError('Failed to save term controls. Please try again.');
    } finally {
      setIsSavingTerm(false);
    }
  };

  const handleTogglePeriodLock = () => {
    const next: Record<string, boolean> = { ...lockedTermsMap };
    const keys = [periodKey, `${currentTerm}-${academicYear}`, currentTerm];
    if (isPeriodLocked) {
      keys.forEach((k) => delete next[k]);
      setArchivedTerms((prev) => prev.filter((t) => !keys.includes(t)));
      try {
        writeStorage('munyaka_archived_terms', archivedTerms.filter((t) => !keys.includes(t)));
      } catch {
        /* best effort */
      }
      showSuccess(`Period unlocked: ${periodKey}.`);
    } else {
      keys.forEach((k) => {
        next[k] = true;
      });
      showSuccess(`Period locked: ${periodKey}. Marks entry for this period is now protected.`);
    }
    setLockedTermsMap(next);
    try {
      writeStorage('munyaka_locked_terms_map', next);
    } catch {
      try {
        localStorage.setItem('munyaka_locked_terms_map', JSON.stringify(next));
      } catch {
        /* quota — best effort */
      }
    }
    window.dispatchEvent(new Event('munyaka:data-changed'));
    setDataVersion((v) => v + 1);
  };

  // ── Staff attendance & shift oversight state ────────────────────────────
  const [attendanceRules, setAttendanceRules] = useState<AttendanceRules>(() => readAttendanceRules());
  const [isSavingRules, setIsSavingRules] = useState(false);

  const attendanceSnapshot = useMemo(
    () => buildAttendanceMonitorSnapshot(eatTodayKey(), [], undefined, { includeAllStaff: true }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [dataVersion],
  );
  const earlyDepartureRows = useMemo(
    () => attendanceSnapshot.rows.filter((r) => r.status === 'Early Departure'),
    [attendanceSnapshot],
  );

  const handleSaveAttendanceRules = async () => {
    if (isSavingRules) return;
    setIsSavingRules(true);
    try {
      const clean = normalizeAttendanceRules(attendanceRules);
      setAttendanceRules(clean);
      // Single settings document (settings.attendanceRules) — never
      // per-field queue keys. See saveAttendanceRules.
      const ok = await saveAttendanceRules(clean);
      setDataVersion((v) => v + 1);
      if (ok) {
        showSuccess('Shift arrival / departure rules saved.');
      } else {
        showSuccess('Shift rules saved locally — cloud push will retry on next sync.');
      }
    } catch {
      showError('Failed to save shift rules. Please try again.');
    } finally {
      setIsSavingRules(false);
    }
  };

  // ── System audit, sync health & license state ───────────────────────────
  const [syncStatus, setSyncStatus] = useState<SyncStatus>(() => getSyncState());
  useEffect(() => {
    const unsubscribe = subscribeSyncState(setSyncStatus);
    return () => unsubscribe();
  }, []);

  const [license, setLicense] = useState<ActiveLicensePayload>(() => getActiveLicenseSync());
  useEffect(() => {
    try {
      const unsubscribe = subscribeActiveLicense((payload) => setLicense(payload));
      return () => {
        try {
          unsubscribe();
        } catch {
          /* no-op */
        }
      };
    } catch {
      return undefined;
    }
  }, []);

  const activityEntries = useMemo(() => getActivityLog().slice(0, 15), [dataVersion]);
  const deletionEntries = useMemo(
    () => [...getDeletionAuditLog()].slice(-15).reverse(),
    [dataVersion],
  );
  const securityEntries = useMemo(() => readSecurityAuditLogs().slice(0, 10), [dataVersion]);
  const pendingSyncItems = useMemo(() => getUniversalPendingItems().slice(0, 5), [dataVersion, syncStatus]);
  const universalQueueLength = useMemo(() => getUniversalQueueLength(), [dataVersion, syncStatus]);
  const flushInProgress = isUniversalFlushInProgress();

  const scrollToSection = useCallback((id: string) => {
    document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, []);

  const openSettingsTab = useCallback((tab: string) => {
    try {
      localStorage.setItem('munyaka_settings_active_tab', tab);
    } catch {
      /* best effort */
    }
  }, []);

  useEffect(() => {
    loadStaff();

    // Reactive synchronization via storage event and custom events for instant updates when registry changes
    const handleStorageChange = (e: StorageEvent) => {
      if (!e.key || e.key.includes('munyaka_staff')) {
        loadStaff();
      }
    };

    const handleCustomStaffSync = () => {
      loadStaff();
    };

    window.addEventListener('storage', handleStorageChange);
    window.addEventListener('munyaka_staff_updated', handleCustomStaffSync);
    window.addEventListener('focus', handleCustomStaffSync);

    return () => {
      window.removeEventListener('storage', handleStorageChange);
      window.removeEventListener('munyaka_staff_updated', handleCustomStaffSync);
      window.removeEventListener('focus', handleCustomStaffSync);
    };
  }, []);

  const loadStaff = () => {
    try {
      const registryList = localStorage.getItem('munyaka_staff_registry') || localStorage.getItem('munyaka_staff') || localStorage.getItem('munyaka_staff_directory');
      if (registryList) {
        try {
          const parsed = JSON.parse(registryList);
          if (Array.isArray(parsed)) {
            // Normalize on load: accessCode is the ONLY credential; any
            // legacy `password` is migrated into it once and stripped.
            setStaff(filterDeletedStaff(normalizeStaffList(parsed)));
            return;
          }
        } catch {}
      }
      const masterList = getStaffMaster();
      if (Array.isArray(masterList) && masterList.length > 0) {
        setStaff(filterDeletedStaff(normalizeStaffList(masterList)));
      } else {
        setStaff([]);
      }
    } catch {
      setStaff([]);
    }
  };

  const persistStaffList = (updatedList: any[]) => {
    // Normalize on save: never persist a stale separate `password` field.
    // Stamp updatedAt + mark each record dirty so the next Staff
    // Directory sync pushes ONLY the changed records (incremental
    // sync) — access-code resets, email edits and login toggles made
    // here previously never reached the delta sync at all.
    const normalized = normalizeStaffList(updatedList).map((s: any) => stampStaffDirty(s));
    setStaff(normalized);
    localStorage.setItem('munyaka_staff', JSON.stringify(normalized));
    localStorage.setItem('munyaka_staff_db', JSON.stringify(normalized));
    localStorage.setItem('munyaka_staff_directory', JSON.stringify(normalized));
    localStorage.setItem('munyaka_staff_registry', JSON.stringify(normalized));
    window.dispatchEvent(new Event('munyaka_staff_updated'));
  };

  const generateAccessCode = () => {
    const chars = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
    let code = '';
    for (let i = 0; i < 4; i++) {
      code += chars.charAt(Math.floor(Math.random() * chars.length));
    }
    return `MUN-${code}`;
  };

  const handleCopyAccessCode = (u: any) => {
    const code = resolveStaffAccessCode(u);
    if (!code) {
      showError(`No access code on file for ${u.name}. Use Reset Access Code to generate one.`);
      return;
    }
    navigator.clipboard.writeText(code);
    showSuccess(`Copied access code for ${u.name}`);
  };

  const handleResetAccessCode = (u: any) => {
    const newCode = generateAccessCode();
    const updated = staff.map(item => {
      if ((item.id && item.id === u.id) || item.email === u.email) {
        // Regenerate the single canonical credential — no password field.
        return { ...normalizeStaffList([item])[0], accessCode: newCode, loginEnabled: true };
      }
      return item;
    });
    persistStaffList(updated);
    showSuccess(`Access code reset for ${u.name}. New access code: ${newCode}`);
  };

  const handleUpdateEmail = (u: any, newEmailPrefix: string) => {
    if (!newEmailPrefix) return;
    const cleanPrefix = newEmailPrefix.split('@')[0].trim().toLowerCase();
    const finalEmail = `${cleanPrefix}@munyaka.sc.ke`;
    const updated = staff.map(item => {
      if ((item.id && item.id === u.id) || item.email === u.email) {
        return { ...item, email: finalEmail };
      }
      return item;
    });
    persistStaffList(updated);
    showSuccess(`Email updated to ${finalEmail}`);
  };

  const handleToggleLoginAccess = (u: any) => {
    const currentEnabled = u.loginEnabled !== false;
    const nextState = !currentEnabled;
    const updated = staff.map(item => {
      if ((item.id && item.id === u.id) || item.email === u.email) {
        return { ...item, loginEnabled: nextState };
      }
      return item;
    });
    persistStaffList(updated);
    showSuccess(`Login access for ${u.name} is now ${nextState ? 'Enabled' : 'Disabled'}`);
  };

  const handleDeleteStaff = async (enteredPassword: string, id: string) => {
    // Validate against the password CURRENTLY configured in
    // Security & Authentication (read fresh at verification time).
    if (!enteredPassword || enteredPassword.trim() === '') {
      setAdminPasswordError('Admin password is required');
      return false;
    }
    if (!verifyActiveAdminPassword(enteredPassword)) {
      setAdminPasswordError('Incorrect admin password');
      return false;
    }

    const target = staff.find(u => u.id === id);
    if (!target) return false;

    const result = await purgeStaffMember(target);
    if (!result) {
      setAdminPasswordError('Cannot delete your own account.');
      return false;
    }

    showSuccess(`Staff member "${result.target.name}" removed and access revoked everywhere.`);
    setIsAdminPasswordModalOpen(false);
    setStaffToRemove(null);
    setAdminPasswordInput('');
    setAdminPasswordError('');
    return true;
  };

  const toggleAccessCodeReveal = (key: string) => {
    setRevealedPasswords(prev => ({ ...prev, [key]: !prev[key] }));
  };

  const navSections = [
    { id: 'acc-staff-access', label: 'Staff & Access' },
    { id: 'acc-academic-governance', label: 'Academic & Terms' },
    { id: 'acc-attendance-oversight', label: 'Attendance Oversight' },
    { id: 'acc-harmonization', label: 'Harmonization Hub' },
    { id: 'acc-audit-license', label: 'Audit & License' },
  ];

  const yearOptions = useMemo(() => {
    const years = new Set<string>(['2024', '2025', '2026', '2027', '2028', academicYear]);
    return Array.from(years).sort();
  }, [academicYear]);

  return (
    <div className="p-4 sm:p-6 space-y-8 max-w-7xl mx-auto w-full min-w-0">
      {/* Header */}
      <div className="flex flex-col gap-4 min-w-0">
        <div className="min-w-0">
          <h1 className="text-3xl font-black text-slate-900 dark:text-white tracking-tight">Admin Control Center</h1>
          <p className="text-slate-500 dark:text-slate-400 font-medium">
            School governance, access control, oversight, and teacher export harmonization.
          </p>
        </div>
        <div className="flex flex-wrap gap-2 min-w-0">
          {navSections.map((s) => (
            <button
              key={s.id}
              type="button"
              onClick={() => scrollToSection(s.id)}
              className="px-3.5 py-2 rounded-xl text-xs font-bold bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:border-indigo-300 hover:text-indigo-700 dark:hover:text-indigo-300 shadow-sm transition-all cursor-pointer"
            >
              {s.label}
            </button>
          ))}
          <Link
            to="/settings"
            onClick={() => openSettingsTab('storage')}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold bg-indigo-50 dark:bg-indigo-950/40 border border-indigo-200 dark:border-indigo-800 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-100 transition-all"
          >
            <SettingsIcon size={13} /> Settings → Database &amp; Backups
          </Link>
        </div>
      </div>

      {/* ── 1. Staff & Access Control ─────────────────────────────────── */}
      <section id="acc-staff-access" className="space-y-4 scroll-mt-24 min-w-0">
        <SectionHeader
          icon={Users}
          title="Staff & Access Control"
          description="Staff directory, roles / RBAC, class & learning-area allocations, and credential / access management."
          accentClass="bg-indigo-50 dark:bg-indigo-950/40 text-indigo-600"
        />
        <div className="flex flex-wrap gap-2 min-w-0">
          <Button variant="outline" size="sm" asChild className="rounded-xl text-xs gap-1 text-indigo-600 hover:text-indigo-700 hover:bg-indigo-50 border-indigo-200 cursor-pointer">
            <Link to="/staff-registry">
              Staff Registry <ExternalLink size={12} />
            </Link>
          </Button>
          <Button variant="outline" size="sm" asChild className="rounded-xl text-xs gap-1 text-indigo-600 hover:text-indigo-700 hover:bg-indigo-50 border-indigo-200 cursor-pointer">
            <Link to="/settings" onClick={() => openSettingsTab('rbac')}>
              RBAC Roles Matrix <ExternalLink size={12} />
            </Link>
          </Button>
          <Button variant="outline" size="sm" asChild className="rounded-xl text-xs gap-1 text-indigo-600 hover:text-indigo-700 hover:bg-indigo-50 border-indigo-200 cursor-pointer">
            <Link to="/settings" onClick={() => openSettingsTab('security')}>
              Security &amp; Auth <ExternalLink size={12} />
            </Link>
          </Button>
        </div>

        <Card className="min-w-0">
          <CardHeader>
            <div className="flex items-center justify-between gap-3 flex-wrap">
              <div className="flex items-center gap-2 min-w-0">
                <Users className="w-5 h-5 text-indigo-600 shrink-0" />
                <CardTitle className="text-lg">Staff Records (Unified Auth)</CardTitle>
              </div>
              <Badge className="rounded-lg bg-indigo-50 text-indigo-700 font-bold text-[10px] border-none px-2.5 py-0.5">
                {staff.length} staff · {staff.filter((u) => u.loginEnabled !== false).length} login enabled
              </Badge>
            </div>
            <CardDescription>
              Unified authentication source. View emails, access codes, class/stream allocations, and manage security access directly from each card.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <div className="space-y-3 max-h-[560px] overflow-y-auto pr-1 min-w-0">
              {staff.map((u) => {
                const loginEnabled = u.loginEnabled !== false;
                // Single canonical credential — exactly what logs the teacher in
                const accessCodeValue = resolveStaffAccessCode(u);
                const cardKey = u.id || u.email;
                const isRevealed = !!revealedPasswords[cardKey];
                const chips = allocationChipsFor(u);

                return (
                  <div
                    key={cardKey}
                    className="flex flex-col sm:flex-row sm:items-center justify-between p-4 bg-slate-50 dark:bg-slate-800/50 rounded-2xl border border-slate-200 dark:border-slate-700 gap-3 hover:border-indigo-200 transition-all min-w-0"
                  >
                    <div className="flex items-center gap-3 min-w-0 flex-1">
                      <div className="w-10 h-10 shrink-0 rounded-xl bg-indigo-100 dark:bg-indigo-900/30 flex items-center justify-center text-indigo-600 font-bold text-sm">
                        {String(u?.name || 'U').split(' ').map((n: string) => n[0]).join('').substring(0, 2).toUpperCase()}
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2 flex-wrap">
                          <p className="font-bold text-slate-900 dark:text-white text-sm truncate">{u?.name || 'Unnamed Staff'}</p>
                          {/* Login Access Status Badge */}
                          <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold border ${loginEnabled ? 'bg-emerald-50 text-emerald-700 border-emerald-200' : 'bg-rose-50 text-rose-700 border-rose-200'}`}>
                            <span className={`w-1.5 h-1.5 rounded-full bg-current mr-1 ${loginEnabled ? 'animate-pulse' : ''}`}></span>
                            {loginEnabled ? 'Login Enabled' : 'Login Disabled'}
                          </span>
                        </div>
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500 mt-1 min-w-0">
                          <span className="truncate">{u?.email || 'No Email'}</span>
                          <span>•</span>
                          <span className="uppercase font-mono text-[10px] bg-slate-200/70 text-slate-700 dark:bg-slate-700 dark:text-slate-300 px-2 py-0.5 rounded-md font-bold">
                            {u?.designation || u?.assignedRole || u?.role || u?.systemRole || 'Subject Teacher'}
                          </span>
                          <span>•</span>
                          <span className="inline-flex items-center gap-1 bg-white dark:bg-slate-900 px-2 py-0.5 rounded border border-slate-200 dark:border-slate-800">
                            <span>Access Code:</span>
                            <span className="font-mono font-bold text-slate-800 dark:text-slate-200">
                              {isRevealed ? (accessCodeValue || '—') : '••••••••'}
                            </span>
                            <button
                              onClick={() => toggleAccessCodeReveal(cardKey)}
                              className="text-slate-400 hover:text-slate-600 p-0.5"
                              title={isRevealed ? "Hide access code" : "Show access code"}
                            >
                              {isRevealed ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                            </button>
                            <button
                              onClick={() => handleCopyAccessCode(u)}
                              className="text-indigo-500 hover:text-indigo-700 p-0.5"
                              title="Copy access code to clipboard"
                            >
                              <Copy className="w-3.5 h-3.5" />
                            </button>
                          </span>
                        </div>
                        {chips.length > 0 && (
                          <div className="flex flex-wrap items-center gap-1.5 mt-2 min-w-0">
                            <span className="text-[10px] font-black uppercase tracking-wider text-slate-400">Allocations</span>
                            {chips.map((chip, chipIdx) => (
                              <span
                                key={`${cardKey}-alloc-${chipIdx}`}
                                className="inline-flex items-center px-2 py-0.5 rounded-md text-[10px] font-bold bg-indigo-50 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300 border border-indigo-100 dark:border-indigo-900"
                              >
                                {chip}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>

                    {/* Unified Auth Card Actions Menu */}
                    <div className="flex items-center gap-2 self-end sm:self-center shrink-0">
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button variant="outline" size="sm" className="rounded-xl text-xs gap-1.5 border-slate-200 bg-white hover:bg-slate-100">
                            <MoreVertical className="w-4 h-4 text-slate-500" /> Actions
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end" className="w-56">
                          <DropdownMenuItem
                            className="flex items-center gap-2 cursor-pointer"
                            onClick={() => handleCopyAccessCode(u)}
                          >
                            <Lock className="w-4 h-4" />
                            Copy Access Code
                          </DropdownMenuItem>
                          <DropdownMenuSeparator />
                          <DropdownMenuItem
                            className="flex items-center gap-2 text-amber-600 cursor-pointer"
                            onClick={() => handleResetAccessCode(u)}
                          >
                            <RotateCcw className="w-4 h-4" />
                            Reset Access Code
                          </DropdownMenuItem>
                          <DropdownMenuItem
                            className="flex items-center gap-2 text-blue-600 cursor-pointer"
                            onClick={() => {
                              const newEmail = prompt('Enter new email (username only, @munyaka.sc.ke will be added):', u.email ? u.email.split('@')[0] : '');
                              if (newEmail && newEmail.trim()) {
                                handleUpdateEmail(u, newEmail.trim());
                              }
                            }}
                          >
                            <Mail className="w-4 h-4" />
                            Update Email
                          </DropdownMenuItem>
                          <DropdownMenuItem
                            className="flex items-center gap-2 cursor-pointer"
                            onClick={() => handleToggleLoginAccess(u)}
                          >
                            {loginEnabled ? (
                              <>
                                <BellOff className="w-4 h-4 text-rose-600" />
                                Disable Login Access
                              </>
                            ) : (
                              <>
                                <Bell className="w-4 h-4 text-emerald-600" />
                                Enable Login Access
                              </>
                            )}
                          </DropdownMenuItem>
                          <DropdownMenuSeparator />
                          <DropdownMenuItem
                            className="flex items-center gap-2 text-rose-600 cursor-pointer"
                            onClick={() => {
                              setStaffToRemove(u);
                              setAdminPasswordInput('');
                              setAdminPasswordError('');
                              setIsAdminPasswordModalOpen(true);
                            }}
                          >
                            <UserX className="w-4 h-4" />
                            Remove Staff & Revoke Access
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </div>
                  </div>
                );
              })}
              {staff.length === 0 && (
                <p className="text-center text-slate-400 py-6 text-sm font-medium">No staff records found. Use Staff & Teacher Registry to add staff.</p>
              )}
            </div>
          </CardContent>
        </Card>
      </section>

      {/* ── 2. Academic & Term Governance ─────────────────────────────── */}
      <section id="acc-academic-governance" className="space-y-4 scroll-mt-24 min-w-0">
        <SectionHeader
          icon={GraduationCap}
          title="Academic & Term Governance"
          description="Grades & streams setup, exam types, term / year controls, period locking, and class promotion."
          accentClass="bg-emerald-50 dark:bg-emerald-950/40 text-emerald-600"
        />

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 min-w-0">
          {/* Grades & Streams summary */}
          <Card className="min-w-0">
            <CardHeader>
              <div className="flex items-center justify-between gap-3 flex-wrap">
                <div className="flex items-center gap-2 min-w-0">
                  <Layers className="w-5 h-5 text-emerald-600 shrink-0" />
                  <CardTitle className="text-base">Grades &amp; Streams</CardTitle>
                </div>
                <Button variant="outline" size="sm" asChild className="rounded-xl text-xs gap-1 text-emerald-700 hover:bg-emerald-50 border-emerald-200 cursor-pointer">
                  <Link to="/grades">
                    Open Grades &amp; Streams <ExternalLink size={12} />
                  </Link>
                </Button>
              </div>
              <CardDescription>
                {gradesStreams.grades.length} grade(s) · {gradesStreams.streams.length} stream(s) configured.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-3 min-w-0">
              <div className="flex flex-wrap gap-1.5 min-w-0">
                {gradesStreams.grades.map((g, gIdx) => (
                  <span key={`${g}-${gIdx}`} className="px-2.5 py-1 rounded-lg text-[11px] font-bold bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300 border border-emerald-100 dark:border-emerald-900">
                    {capitalizeWords(g)}
                  </span>
                ))}
              </div>
              <div className="space-y-1.5 max-h-44 overflow-y-auto pr-1 min-w-0">
                {gradesStreams.grades.map((g, gIdx) => {
                  const streams = getStreamsForGrade(g, gradesStreams);
                  return (
                    <div key={`${g}-streams-${gIdx}`} className="flex items-center gap-2 text-xs min-w-0">
                      <span className="font-bold text-slate-700 dark:text-slate-200 shrink-0">{capitalizeWords(g)}</span>
                      <span className="text-slate-400 truncate">
                        {streams.length > 0 ? streams.map((s) => capitalizeWords(s)).join(', ') : 'No streams'}
                      </span>
                    </div>
                  );
                })}
              </div>
              <div className="flex flex-wrap gap-2 pt-1">
                <Button variant="outline" size="sm" asChild className="rounded-xl text-xs gap-1 cursor-pointer">
                  <Link to="/learning-areas">
                    <BookOpen size={12} /> Learning Areas
                  </Link>
                </Button>
                <Button variant="outline" size="sm" asChild className="rounded-xl text-xs gap-1 cursor-pointer">
                  <Link to="/promote">
                    <TrendingUp size={12} /> Class Promotion
                  </Link>
                </Button>
              </div>
            </CardContent>
          </Card>

          {/* Exam types summary */}
          <Card className="min-w-0">
            <CardHeader>
              <div className="flex items-center justify-between gap-3 flex-wrap">
                <div className="flex items-center gap-2 min-w-0">
                  <Award className="w-5 h-5 text-emerald-600 shrink-0" />
                  <CardTitle className="text-base">Exam Types</CardTitle>
                </div>
                <Button variant="outline" size="sm" asChild className="rounded-xl text-xs gap-1 text-emerald-700 hover:bg-emerald-50 border-emerald-200 cursor-pointer">
                  <Link to="/exam-types">
                    Open Exam Types <ExternalLink size={12} />
                  </Link>
                </Button>
              </div>
              <CardDescription>{examTypes.length} exam type(s) in the active catalogue.</CardDescription>
            </CardHeader>
            <CardContent className="min-w-0">
              <div className="space-y-2 max-h-56 overflow-y-auto pr-1 min-w-0">
                {examTypes.map((et, etIdx) => (
                  <div
                    key={`${et.id || et.code || 'exam'}-${etIdx}`}
                    className="flex items-center justify-between gap-3 p-3 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700 min-w-0"
                  >
                    <div className="min-w-0">
                      <p className="font-bold text-slate-900 dark:text-white text-sm truncate">{capitalizeWords(et.name)}</p>
                      <p className="text-[11px] text-slate-500 truncate">
                        {et.code} · {et.term} · {et.year}
                      </p>
                    </div>
                    <Badge className="rounded-lg bg-emerald-50 text-emerald-700 font-bold text-[10px] border-none px-2 py-0.5 shrink-0">
                      {et.weightPercentage}%
                    </Badge>
                  </div>
                ))}
                {examTypes.length === 0 && (
                  <p className="text-center text-slate-400 py-4 text-sm font-medium">No exam types configured yet.</p>
                )}
              </div>
            </CardContent>
          </Card>
        </div>

        {/* Term / year controls + period locking */}
        <Card className="min-w-0">
          <CardHeader>
            <div className="flex items-center gap-2 min-w-0">
              <CalendarDays className="w-5 h-5 text-emerald-600 shrink-0" />
              <CardTitle className="text-base">Term / Year Controls &amp; Period Locking</CardTitle>
            </div>
            <CardDescription>
              Active term and year drive marks entry, report cards, and fee periods. Saving here uses the same single settings document as Settings → Academic Setup.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4 min-w-0">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 min-w-0">
              <div className="space-y-1.5 min-w-0">
                <label htmlFor="acc-current-term" className="text-xs font-bold text-slate-600 dark:text-slate-300">Current Active Term</label>
                <select
                  id="acc-current-term"
                  value={normalizeTermValue(currentTerm) || currentTerm}
                  onChange={(e) => setCurrentTerm(normalizeTermValue(e.target.value) || e.target.value)}
                  className="w-full h-11 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm font-bold text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-emerald-500"
                >
                  <option value="Term 1">Term 1</option>
                  <option value="Term 2">Term 2</option>
                  <option value="Term 3">Term 3</option>
                </select>
              </div>
              <div className="space-y-1.5 min-w-0">
                <label htmlFor="acc-academic-year" className="text-xs font-bold text-slate-600 dark:text-slate-300">Academic Year</label>
                <select
                  id="acc-academic-year"
                  value={academicYear}
                  onChange={(e) => setAcademicYear(e.target.value)}
                  className="w-full h-11 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm font-bold text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-emerald-500"
                >
                  {yearOptions.map((y) => (
                    <option key={y} value={y}>{y} Academic Year</option>
                  ))}
                </select>
              </div>
              <div className="space-y-1.5 min-w-0">
                <span className="text-xs font-bold text-slate-600 dark:text-slate-300">Global Term Lock</span>
                <button
                  type="button"
                  onClick={() => setIsTermLocked((v) => !v)}
                  className={cn(
                    'w-full h-11 px-3 rounded-xl text-xs font-black border transition-all cursor-pointer',
                    isTermLocked
                      ? 'bg-rose-50 text-rose-700 border-rose-200 hover:bg-rose-100'
                      : 'bg-emerald-50 text-emerald-700 border-emerald-200 hover:bg-emerald-100',
                  )}
                >
                  {isTermLocked ? '🔒 Term Locked' : '🔓 Term Unlocked'}
                </button>
              </div>
              <div className="space-y-1.5 min-w-0">
                <span className="text-xs font-bold text-slate-600 dark:text-slate-300">Auto-Lock Past Terms</span>
                <button
                  type="button"
                  onClick={() => setAutoLockTerms((v) => !v)}
                  className={cn(
                    'w-full h-11 px-3 rounded-xl text-xs font-black border transition-all cursor-pointer',
                    autoLockTerms
                      ? 'bg-indigo-50 text-indigo-700 border-indigo-200 hover:bg-indigo-100'
                      : 'bg-slate-50 text-slate-500 border-slate-200 hover:bg-slate-100',
                  )}
                >
                  {autoLockTerms ? 'Auto-lock ON' : 'Auto-lock OFF'}
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 min-w-0">
              <Button
                onClick={() => void handleSaveTermControls()}
                disabled={isSavingTerm}
                className="rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs gap-2"
              >
                {isSavingTerm ? <RefreshCw size={14} className="animate-spin" /> : <ShieldCheck size={14} />}
                Save Term Controls
              </Button>
              <Button
                variant="outline"
                onClick={handleTogglePeriodLock}
                className={cn(
                  'rounded-xl text-xs gap-2 font-bold',
                  isPeriodLocked
                    ? 'border-emerald-200 text-emerald-700 hover:bg-emerald-50'
                    : 'border-rose-200 text-rose-700 hover:bg-rose-50',
                )}
              >
                <Lock size={14} />
                {isPeriodLocked ? `Unlock period (${periodKey})` : `Lock period (${periodKey})`}
              </Button>
              <span className={cn(
                'inline-flex items-center px-2.5 py-1 rounded-full text-[11px] font-bold border',
                isPeriodLocked
                  ? 'bg-rose-50 text-rose-700 border-rose-200'
                  : 'bg-emerald-50 text-emerald-700 border-emerald-200',
              )}>
                {periodKey}: {isPeriodLocked ? 'Locked' : 'Open'}
              </span>
            </div>

            {lockedPeriods.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                <span className="text-[10px] font-black uppercase tracking-wider text-slate-400">Locked periods</span>
                {lockedPeriods.map((p, pIdx) => (
                  <span key={`${p}-${pIdx}`} className="px-2 py-0.5 rounded-md text-[11px] font-bold bg-rose-50 text-rose-700 border border-rose-100">
                    {p}
                  </span>
                ))}
              </div>
            )}

            <p className="text-xs text-slate-500 font-medium">
              Period locking protects marks entry for closed terms (checked by the grading and marks-entry screens). Class promotion to the next grade/stream is handled in{' '}
              <Link to="/promote" className="font-bold text-emerald-700 hover:underline">Promote Learners</Link>.
            </p>
          </CardContent>
        </Card>
      </section>

      {/* ── 3. Staff Attendance & Shift Oversight ─────────────────────── */}
      <section id="acc-attendance-oversight" className="space-y-4 scroll-mt-24 min-w-0">
        <SectionHeader
          icon={ClipboardCheck}
          title="Staff Attendance & Shift Oversight"
          description="Linked Staff Attendance Register, early-departure log, and arrival / departure rule thresholds."
          accentClass="bg-amber-50 dark:bg-amber-950/40 text-amber-600"
        />

        <div className="grid grid-cols-2 lg:grid-cols-5 gap-3 min-w-0">
          {[
            { label: 'Present', value: attendanceSnapshot.presentCount, cls: 'text-emerald-700', box: 'bg-emerald-50 text-emerald-600' },
            { label: 'Departed', value: attendanceSnapshot.departedCount, cls: 'text-blue-700', box: 'bg-blue-50 text-blue-600' },
            { label: 'Early Departure', value: attendanceSnapshot.earlyDepartureCount, cls: 'text-amber-700', box: 'bg-amber-50 text-amber-600' },
            { label: 'Late', value: attendanceSnapshot.lateCount, cls: 'text-amber-700', box: 'bg-amber-50 text-amber-600' },
            { label: 'Not Checked In', value: attendanceSnapshot.notMarkedCount + attendanceSnapshot.absentCount, cls: 'text-rose-700', box: 'bg-rose-50 text-rose-600' },
          ].map((stat, statIdx) => (
            <div key={`${stat.label}-${statIdx}`} className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 shadow-sm min-w-0">
              <div className="flex items-center justify-between gap-2 min-w-0">
                <div className="min-w-0">
                  <p className="text-[10px] font-black uppercase tracking-widest text-slate-400 truncate">{stat.label}</p>
                  <p className={cn('text-2xl font-black leading-none mt-1', stat.cls)}>{stat.value}</p>
                </div>
                <div className={cn('p-2.5 rounded-xl shrink-0', stat.box)}>
                  <Clock size={18} />
                </div>
              </div>
            </div>
          ))}
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 min-w-0">
          {/* Early departure log */}
          <Card className="min-w-0">
            <CardHeader>
              <div className="flex items-center justify-between gap-3 flex-wrap">
                <div className="flex items-center gap-2 min-w-0">
                  <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0" />
                  <CardTitle className="text-base">Early Departure Log — Today</CardTitle>
                </div>
                <Badge className="rounded-lg bg-amber-50 text-amber-700 font-bold text-[10px] border-none px-2.5 py-0.5">
                  {formatDisplayDate(attendanceSnapshot.queryDate)}
                </Badge>
              </div>
              <CardDescription>
                Staff who checked out before the official departure time (shift end minus the early threshold), with recorded reasons.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-2 min-w-0">
              {earlyDepartureRows.length === 0 ? (
                <p className="text-center text-slate-400 py-6 text-sm font-medium">
                  No early departures recorded for {attendanceSnapshot.queryDate}.
                </p>
              ) : (
                earlyDepartureRows.map((row, rowIdx) => (
                  <div key={`${row.id}-${rowIdx}`} className="flex items-center justify-between gap-3 p-3 rounded-xl bg-amber-50/60 dark:bg-amber-950/20 border border-amber-100 dark:border-amber-900 min-w-0">
                    <div className="min-w-0">
                      <p className="font-bold text-slate-900 dark:text-white text-sm truncate">{row.teacherName}</p>
                      <p className="text-[11px] text-slate-500 truncate">
                        {row.department}
                        {row.earlyDepartureReason ? ` · ${row.earlyDepartureReason}` : ' · No reason recorded'}
                      </p>
                    </div>
                    <span className="font-mono text-xs font-bold text-amber-700 shrink-0">{row.departure}</span>
                  </div>
                ))
              )}
              <div className="flex flex-wrap gap-2 pt-2">
                <Button variant="outline" size="sm" asChild className="rounded-xl text-xs gap-1 cursor-pointer">
                  <Link to="/staff/attendance">
                    Staff Attendance Register <ArrowRight size={12} />
                  </Link>
                </Button>
                <Button variant="outline" size="sm" asChild className="rounded-xl text-xs gap-1 cursor-pointer">
                  <Link to="/staff/attendance-monitor">
                    Attendance Monitor <ArrowRight size={12} />
                  </Link>
                </Button>
              </div>
            </CardContent>
          </Card>

          {/* Shift rules */}
          <Card className="min-w-0">
            <CardHeader>
              <div className="flex items-center gap-2 min-w-0">
                <Clock className="w-5 h-5 text-amber-600 shrink-0" />
                <CardTitle className="text-base">Arrival &amp; Departure Rule Thresholds</CardTitle>
              </div>
              <CardDescription>
                Determinants used by the Attendance Monitor and Register. Any checkout before the official departure time counts as early departure.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-3 min-w-0">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 min-w-0">
                <div className="space-y-1.5 min-w-0">
                  <label htmlFor="acc-expected-arrival" className="text-xs font-bold text-slate-600 dark:text-slate-300">Expected Arrival</label>
                  <input
                    id="acc-expected-arrival"
                    type="time"
                    value={attendanceRules.expectedArrivalTime}
                    onChange={(e) => setAttendanceRules((prev) => ({ ...prev, expectedArrivalTime: e.target.value }))}
                    className="w-full h-11 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm font-mono font-bold text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-amber-500"
                  />
                </div>
                <div className="space-y-1.5 min-w-0">
                  <label htmlFor="acc-late-threshold" className="text-xs font-bold text-slate-600 dark:text-slate-300">Late Threshold (min)</label>
                  <input
                    id="acc-late-threshold"
                    type="number"
                    min={0}
                    max={720}
                    value={attendanceRules.lateThresholdMinutes}
                    onChange={(e) => setAttendanceRules((prev) => ({ ...prev, lateThresholdMinutes: Number(e.target.value) }))}
                    className="w-full h-11 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm font-mono font-bold text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-amber-500"
                  />
                </div>
                <div className="space-y-1.5 min-w-0">
                  <label htmlFor="acc-shift-end" className="text-xs font-bold text-slate-600 dark:text-slate-300">Official Departure / Shift End</label>
                  <input
                    id="acc-shift-end"
                    type="time"
                    value={attendanceRules.shiftEndTime}
                    onChange={(e) => setAttendanceRules((prev) => ({ ...prev, shiftEndTime: e.target.value }))}
                    className="w-full h-11 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm font-mono font-bold text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-amber-500"
                  />
                </div>
                <div className="space-y-1.5 min-w-0">
                  <label htmlFor="acc-early-threshold" className="text-xs font-bold text-slate-600 dark:text-slate-300">Early Threshold (min before shift end)</label>
                  <input
                    id="acc-early-threshold"
                    type="number"
                    min={0}
                    max={720}
                    value={attendanceRules.earlyDepartureThresholdMinutes}
                    onChange={(e) => setAttendanceRules((prev) => ({ ...prev, earlyDepartureThresholdMinutes: Number(e.target.value) }))}
                    className="w-full h-11 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm font-mono font-bold text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-amber-500"
                  />
                </div>
              </div>
              <p className="text-xs text-slate-500 font-medium leading-relaxed">
                Arrival after <strong className="text-slate-800 dark:text-slate-100">{attendanceRules.expectedArrivalTime}</strong> + {attendanceRules.lateThresholdMinutes} min is flagged Late.
                Checkout before <strong className="text-slate-800 dark:text-slate-100">{attendanceRules.shiftEndTime}</strong> − {attendanceRules.earlyDepartureThresholdMinutes} min counts as Early Departure;
                checkout at/after shift end counts as Departed.
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  onClick={() => void handleSaveAttendanceRules()}
                  disabled={isSavingRules}
                  className="rounded-xl bg-amber-600 hover:bg-amber-700 text-white font-bold text-xs gap-2"
                >
                  {isSavingRules ? <RefreshCw size={14} className="animate-spin" /> : <CheckCircle2 size={14} />}
                  Save Shift Rules
                </Button>
                <span className="text-[11px] text-slate-400 font-medium">
                  Saved in the single settings document — same rules as Settings → Security &amp; Auth.
                </span>
              </div>
            </CardContent>
          </Card>
        </div>
      </section>

      {/* ── 4. Admin Harmonization Hub ────────────────────────────────── */}
      <section id="acc-harmonization" className="space-y-4 scroll-mt-24 min-w-0">
        <SectionHeader
          icon={ShieldCheck}
          title="Admin Harmonization Hub"
          description="Audit and route offline teacher .json exports for attendance, check-ins, and marks into the master database."
          accentClass="bg-teal-50 dark:bg-teal-950/40 text-teal-600"
        />
        <div className="min-w-0 [&>div]:!p-0">
          <AdminHarmonizationHub />
        </div>
      </section>

      {/* ── 5. System Audit & License Status ──────────────────────────── */}
      <section id="acc-audit-license" className="space-y-4 scroll-mt-24 min-w-0">
        <SectionHeader
          icon={Activity}
          title="System Audit & License Status"
          description="Activity and deletion audit visibility, sync health, and active license status."
          accentClass="bg-purple-50 dark:bg-purple-950/40 text-purple-600"
        />

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 min-w-0">
          {/* Sync health + license */}
          <Card className="min-w-0">
            <CardHeader>
              <div className="flex items-center gap-2 min-w-0">
                <Cloud className="w-5 h-5 text-purple-600 shrink-0" />
                <CardTitle className="text-base">Sync Health</CardTitle>
              </div>
            </CardHeader>
            <CardContent className="space-y-3 min-w-0">
              <div className="flex items-center justify-between gap-3 min-w-0">
                <span className="text-xs font-bold text-slate-500">State</span>
                <Badge className={cn(
                  'rounded-lg font-bold text-[11px] border-none',
                  syncStatus.state === 'synced' && 'bg-emerald-50 text-emerald-700',
                  syncStatus.state === 'syncing' && 'bg-indigo-50 text-indigo-700',
                  syncStatus.state === 'offline' && 'bg-amber-50 text-amber-700',
                  syncStatus.state === 'error' && 'bg-rose-50 text-rose-700',
                )}>
                  {flushInProgress ? 'Syncing…' : syncStatus.state}
                </Badge>
              </div>
              <div className="flex items-center justify-between gap-3 min-w-0">
                <span className="text-xs font-bold text-slate-500">Pending (universal queue)</span>
                <span className="font-black text-slate-900 dark:text-white">{universalQueueLength}</span>
              </div>
              <div className="flex items-center justify-between gap-3 min-w-0">
                <span className="text-xs font-bold text-slate-500">Last sync</span>
                <span className="text-xs font-semibold text-slate-600 dark:text-slate-300 truncate">
                  {syncStatus.lastSync ? new Date(syncStatus.lastSync).toLocaleString() : '—'}
                </span>
              </div>
              {syncStatus.errorMessage && (
                <p className="text-xs font-semibold text-rose-600 break-words">{syncStatus.errorMessage}</p>
              )}
              {pendingSyncItems.length > 0 && (
                <div className="space-y-1.5 min-w-0">
                  <p className="text-[10px] font-black uppercase tracking-wider text-slate-400">Oldest pending</p>
                  {pendingSyncItems.map((item, itemIdx) => (
                    <div key={`${item.id}-${itemIdx}`} className="flex items-center justify-between gap-2 text-xs min-w-0">
                      <span className="font-mono text-slate-600 dark:text-slate-300 truncate">{item.moduleKey}/{item.docId}</span>
                      <span className="capitalize font-bold text-slate-500 shrink-0">{item.operation} · {item.status}</span>
                    </div>
                  ))}
                </div>
              )}
              <Button
                variant="outline"
                size="sm"
                onClick={() => setDataVersion((v) => v + 1)}
                className="rounded-xl text-xs gap-1.5 cursor-pointer"
              >
                <RefreshCw size={12} /> Refresh status
              </Button>
            </CardContent>
          </Card>

          <Card className="min-w-0">
            <CardHeader>
              <div className="flex items-center gap-2 min-w-0">
                <ShieldCheck className="w-5 h-5 text-purple-600 shrink-0" />
                <CardTitle className="text-base">Active License</CardTitle>
              </div>
            </CardHeader>
            <CardContent className="space-y-3 min-w-0">
              <div className="flex items-center justify-between gap-3 min-w-0">
                <span className="text-xs font-bold text-slate-500">Status</span>
                <Badge className={cn(
                  'rounded-lg font-bold text-[11px] border-none',
                  license.isLocked
                    ? 'bg-rose-50 text-rose-700'
                    : license.daysRemaining <= 7
                      ? 'bg-amber-50 text-amber-700'
                      : 'bg-emerald-50 text-emerald-700',
                )}>
                  {license.isLocked ? 'LOCKED' : String(license.status || 'ACTIVE').toUpperCase()}
                </Badge>
              </div>
              <div className="flex items-center justify-between gap-3 min-w-0">
                <span className="text-xs font-bold text-slate-500">Days remaining</span>
                <span className="font-black text-slate-900 dark:text-white">{license.daysRemaining}</span>
              </div>
              <div className="flex items-center justify-between gap-3 min-w-0">
                <span className="text-xs font-bold text-slate-500">Due / expiry</span>
                <span className="text-xs font-semibold text-slate-600 dark:text-slate-300 truncate">
                  {license.monthlyPaymentDueDate || license.expiresAt || '—'}
                </span>
              </div>
              <div className="flex items-center justify-between gap-3 min-w-0">
                <span className="text-xs font-bold text-slate-500">Active seats</span>
                <span className="text-xs font-semibold text-slate-600 dark:text-slate-300">{license.activeSeats}</span>
              </div>
              <div className="flex items-center justify-between gap-3 min-w-0">
                <span className="text-xs font-bold text-slate-500">Fee / seat</span>
                <span className="text-xs font-semibold text-slate-600 dark:text-slate-300">
                  KES {Number(license.monthlyLicenseFeePerSeat ?? license.feePerSeat ?? 0).toLocaleString()}
                </span>
              </div>
              <p className="text-[11px] text-slate-400 font-medium">
                License state is managed in Payment Management and synced to the active-license document.
              </p>
            </CardContent>
          </Card>

          {/* Deletion audit */}
          <Card className="min-w-0">
            <CardHeader>
              <div className="flex items-center gap-2 min-w-0">
                <Trash2 className="w-5 h-5 text-purple-600 shrink-0" />
                <CardTitle className="text-base">Deletion Audit</CardTitle>
              </div>
              <CardDescription>Append-only record of protected deletions.</CardDescription>
            </CardHeader>
            <CardContent className="min-w-0">
              <div className="space-y-2 max-h-64 overflow-y-auto pr-1 min-w-0">
                {deletionEntries.length === 0 ? (
                  <p className="text-center text-slate-400 py-6 text-sm font-medium">No deletions recorded.</p>
                ) : (
                  deletionEntries.map((entry, entryIdx) => (
                    <div key={`${entry.targetId || 'del'}-${entryIdx}`} className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700 min-w-0">
                      <p className="font-bold text-slate-900 dark:text-white text-xs truncate">
                        {entry.targetName || 'Record'} <span className="text-slate-400 font-mono">({entry.targetAdmNo || entry.targetId})</span>
                      </p>
                      <p className="text-[11px] text-slate-500 truncate">
                        {entry.action} · by {entry.adminEmail} · {new Date(entry.timestamp).toLocaleString()}
                      </p>
                    </div>
                  ))
                )}
              </div>
            </CardContent>
          </Card>
        </div>

        {/* Activity + security audit feeds */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 min-w-0">
          <Card className="min-w-0">
            <CardHeader>
              <div className="flex items-center gap-2 min-w-0">
                <Activity className="w-5 h-5 text-purple-600 shrink-0" />
                <CardTitle className="text-base">Recent Activity</CardTitle>
              </div>
              <CardDescription>Latest registrations, attendance, payments, and marks events.</CardDescription>
            </CardHeader>
            <CardContent className="min-w-0">
              <div className="space-y-2 max-h-72 overflow-y-auto pr-1 min-w-0">
                {activityEntries.length === 0 ? (
                  <p className="text-center text-slate-400 py-6 text-sm font-medium">No activity recorded yet.</p>
                ) : (
                  activityEntries.map((entry, entryIdx) => (
                    <div key={`${entry.id}-${entryIdx}`} className="flex items-center justify-between gap-3 p-3 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700 min-w-0">
                      <div className="min-w-0">
                        <p className="font-bold text-slate-900 dark:text-white text-xs truncate">{entry.title}</p>
                        <p className="text-[11px] text-slate-500">{getActivityTypeLabel(entry.type)}</p>
                      </div>
                      <span className="text-[11px] font-semibold text-slate-400 shrink-0">{formatRelativeTime(entry.timestamp)}</span>
                    </div>
                  ))
                )}
              </div>
            </CardContent>
          </Card>

          <Card className="min-w-0">
            <CardHeader>
              <div className="flex items-center gap-2 min-w-0">
                <FileText className="w-5 h-5 text-purple-600 shrink-0" />
                <CardTitle className="text-base">Security Audit Trail</CardTitle>
              </div>
              <CardDescription>High-privilege configuration and authentication events (Settings → Security &amp; Auth).</CardDescription>
            </CardHeader>
            <CardContent className="min-w-0">
              <div className="space-y-2 max-h-72 overflow-y-auto pr-1 min-w-0">
                {securityEntries.length === 0 ? (
                  <p className="text-center text-slate-400 py-6 text-sm font-medium">No security events recorded yet.</p>
                ) : (
                  securityEntries.map((entry, entryIdx) => (
                    <div key={`${entry.id || 'sec'}-${entryIdx}`} className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700 min-w-0">
                      <p className="font-bold text-slate-900 dark:text-white text-xs truncate">{entry.action || 'Security event'}</p>
                      <p className="text-[11px] text-slate-500 truncate">
                        {entry.userName || 'System'} · {entry.userRole || ''} · {entry.timestamp || ''}
                      </p>
                    </div>
                  ))
                )}
              </div>
              <p className="text-xs text-slate-500 font-medium pt-3">
                Full JSON backup &amp; restore are managed in{' '}
                <Link to="/settings" onClick={() => openSettingsTab('storage')} className="font-bold text-purple-700 hover:underline">
                  Settings → Database &amp; Backups
                </Link>
                .
              </p>
            </CardContent>
          </Card>
        </div>
      </section>

      {/* Admin Password Modal for Staff Removal */}
      {isAdminPasswordModalOpen && staffToRemove && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm p-4">
          <div className="bg-white dark:bg-slate-900 rounded-2xl shadow-2xl max-w-md w-full p-6 space-y-4 border border-slate-200 dark:border-slate-800">
            <div className="flex items-center gap-3">
              <div className="w-12 h-12 rounded-2xl bg-rose-100 dark:bg-rose-900/30 flex items-center justify-center">
                <Shield className="w-6 h-6 text-rose-600" />
              </div>
              <div>
                <h3 className="text-lg font-bold text-slate-900 dark:text-white">Admin Password Required</h3>
                <p className="text-sm text-slate-500 dark:text-slate-400">Enter admin password to revoke access for {staffToRemove.name || staffToRemove.email}</p>
              </div>
            </div>

            <div className="space-y-2">
              <label className="text-xs font-semibold uppercase tracking-wider text-slate-500">Admin Password</label>
              <input
                type="password"
                value={adminPasswordInput}
                onChange={(e) => {
                  setAdminPasswordInput(e.target.value);
                  setAdminPasswordError('');
                }}
                placeholder="Enter admin password..."
                className="w-full px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
                autoFocus
              />
              {adminPasswordError && (
                <p className="text-xs font-semibold text-rose-600 mt-1">{adminPasswordError}</p>
              )}
            </div>

            <div className="flex items-center justify-end gap-3 pt-2">
              <Button
                variant="outline"
                onClick={() => {
                  setIsAdminPasswordModalOpen(false);
                  setStaffToRemove(null);
                  setAdminPasswordInput('');
                  setAdminPasswordError('');
                }}
              >
                Cancel
              </Button>
              <Button
                variant="destructive"
                onClick={() => {
                  handleDeleteStaff(adminPasswordInput, staffToRemove.id);
                }}
              >
                Confirm Remove & Revoke
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default AdminControlCenter;
