import React, { useState, useEffect, useRef } from 'react';
import { useTheme } from 'next-themes';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { showSuccess, showError } from "@/utils/toast";
import { CentralDataService } from "@/services/centralDataService";
import SecurityAuthTab from '@/components/settings/SecurityAuthTab';
import FirestoreSyncTab from '@/components/settings/FirestoreSyncTab';
import Modal from '@/components/ui/Modal';
import {
  Building,
  Lock,
  Database,
  Save,
  RefreshCw,
  Server,
  Shield,
  Users,
  Check,
  X,
  Download,
  Upload,
  Cloud,
  Sun,
  Loader2,
  Copy,
  Trash2
} from 'lucide-react';
import {
  exportAllData,
  parseAndImportBackup,
  buildBackupManifest,
  collectBackupData,
  type BackupImportResult,
} from '@/utils/storage';
import { AdminQuoteSettings } from '@/components/admin/AdminQuoteSettings';
import {
  applyLiveSchoolSettings,
  DEFAULT_SCHOOL_CODE,
  dispatchSchoolSettingsUpdated,
  extractLiveSchoolSettings,
  normalizeSettings,
  normalizeTermValue,
  repairCorruptedSettingsStorage,
  safeLogoUrl,
  unwrapSettingsValue,
} from '@/utils/schoolSettings';
import { pushPublicBrandingToFirestore } from '@/services/publicBrandingSync';
import {
  flushUniversalQueue,
  isUniversalFlushInProgress,
  isUniversalSyncActivated,
  pullCloudUpdatesViaRest,
} from '@/services/universalFirestoreSync';
import {
  hydrateSettingsFromFirestore,
  saveAllSettings,
  saveSettingsSubmenu,
} from '@/services/settingsSync';
import {
  APP_THEME_STORAGE_KEY,
  RBAC_MATRIX_STORAGE_KEY,
  SECURITY_SETTINGS_STORAGE_KEY,
  normalizeRbacMatrix,
  normalizeSecuritySettings,
  normalizeSettingsPayload,
  readLiveQuoteSettings,
} from '@/utils/schoolSettings';
import { compressLogoImage } from '@/utils/logoCompression';

const SETTINGS_STORAGE_KEY = 'munyaka_system_settings';

interface SystemSettings {
  schoolName: string;
  schoolCode: string;
  address: string;
  postalAddress?: string;
  phone: string;
  email: string;
  emailDomain?: string;
  yearEstablished?: string;
  motto?: string;
  logoUrl?: string;
  currentTerm: string;
  academicYear: string;
  isTermLocked: boolean;
  enableCloudSync: boolean;
  maintenanceMode: boolean;
  autoLockTerms: boolean;
  gradingSystem: string;
  smsNotifications: boolean;
  emailAlerts: boolean;
  studentPortalAccess: boolean;
  teacherPortalAccess: boolean;
  maxUploadSize: string;
  authSessionTimeout: string;
  /** Idle auto-logout timeout in minutes. 0 = Disabled / Off. */
  idleAutoLogoutMinutes: number;
  encryptionEnabled: boolean;
}

const DEFAULT_SETTINGS: SystemSettings = {
  schoolName: "Munyaka Primary and Junior School",
  schoolCode: DEFAULT_SCHOOL_CODE,
  address: "P.O. Box 5239-30100, Eldoret",
  phone: "+254 712 345 678",
  email: "info@munyaka.ac.ke",
  yearEstablished: "1991",
  motto: "Knowledge is Power",
  logoUrl: "",
  currentTerm: "Term 3",
  academicYear: "2026",
  isTermLocked: true,
  enableCloudSync: true,
  maintenanceMode: false,
  autoLockTerms: true,
  gradingSystem: "CBC 4-Point (EE, ME, AE, BE)",
  smsNotifications: true,
  emailAlerts: true,
  studentPortalAccess: true,
  teacherPortalAccess: true,
  maxUploadSize: "50 MB",
  authSessionTimeout: "30 minutes",
  idleAutoLogoutMinutes: 15,
  encryptionEnabled: true,
};

const SYSTEM_ROLES = [
  { id: 'HOI', name: 'HOI (Head of Institution / Principal)', description: 'Full institutional access (Admissions, CBC Assessments, Fees, Staff Management, System Settings, RBAC).' },
  { id: 'DHOI', name: 'DHOI (Deputy Head of Institution)', description: 'Full institutional access (Admissions, CBC Assessments, Fees, Staff Management, System Settings, RBAC).' },
  { id: 'Class Teacher', name: 'Class Teacher', description: 'Student Profiles (View), Attendance / Roll Call, Exam Marks & CBC Assessments, Homework.' },
  { id: 'Subject Teacher', name: 'Subject Teacher', description: 'Exam Marks & CBC Assessments, Subject Timetable.' },
  { id: 'ICT Teacher', name: 'ICT Teacher', description: 'ICT Lab & Digital Learning, Hardware Inventory, Server / System Maintenance, Basic Learner Info.' },
  { id: 'Library Teacher', name: 'Library Teacher', description: 'Library Catalog, E-Resources, Book Issuance/Returns, Basic Learner Info.' },
  { id: 'Lab Teacher', name: 'Lab Teacher', description: 'Science & Computer Lab Inventory, Experiment Schedules, Safety Records.' },
  { id: 'Bursar', name: 'Bursar', description: 'Fees & Financial Ledgers, Payment Receipts, Fee Statements, Expenses.' },
  { id: 'Store Master', name: 'Store Master', description: 'School Stores, Procurement, Inventory & Stock Ledgers.' },
];

const MODULE_PERMISSIONS = [
  { id: 'dashboard', name: 'Dashboard & Overview' },
  { id: 'students', name: 'Student Profiles' },
  { id: 'academics', name: 'Timetable & CBC Assessments' },
  { id: 'fees', name: 'Fees & Financial Ledgers' },
  { id: 'library', name: 'Library & E-Resources' },
  { id: 'ict', name: 'ICT Lab & Hardware Inventory' },
  { id: 'settings', name: 'System Settings & RBAC' },
];

const DEFAULT_RBAC_MATRIX: Record<string, Record<string, boolean>> = {
  HOI: { dashboard: true, students: true, academics: true, attendance: true, homework: true, timetable: true, fees: true, library: true, ict: true, science_lab: true, stores: true, staff: true, settings: true },
  DHOI: { dashboard: true, students: true, academics: true, attendance: true, homework: true, timetable: true, fees: true, library: true, ict: true, science_lab: true, stores: true, staff: true, settings: true },
  'Class Teacher': { dashboard: true, students: true, academics: true, attendance: true, homework: true, timetable: true, fees: false, library: false, ict: false, science_lab: false, stores: false, staff: false, settings: false },
  'Subject Teacher': { dashboard: true, students: false, academics: true, attendance: false, homework: true, timetable: true, fees: false, library: false, ict: false, science_lab: false, stores: false, staff: false, settings: false },
  'ICT Teacher': { dashboard: true, students: true, academics: false, attendance: false, homework: false, timetable: false, fees: false, library: false, ict: true, science_lab: false, stores: false, staff: false, settings: false },
  'Library Teacher': { dashboard: true, students: true, academics: false, attendance: false, homework: false, timetable: false, fees: false, library: true, ict: false, science_lab: false, stores: false, staff: false, settings: false },
  'Lab Teacher': { dashboard: true, students: false, academics: false, attendance: false, homework: false, timetable: false, fees: false, library: false, ict: false, science_lab: true, stores: false, staff: false, settings: false },
  Bursar: { dashboard: true, students: false, academics: false, attendance: false, homework: false, timetable: false, fees: true, library: false, ict: false, science_lab: false, stores: false, staff: false, settings: false },
  'Store Master': { dashboard: true, students: false, academics: false, attendance: false, homework: false, timetable: false, fees: false, library: false, ict: false, science_lab: false, stores: true, staff: false, settings: false },
};

const RBAC_STORAGE_KEY = RBAC_MATRIX_STORAGE_KEY;

const EXACT_RBAC_ROLES = [
  "HOI",
  "DHOI",
  "Class Teacher",
  "Subject Teacher",
  "ICT Teacher",
  "Library Teacher",
  "Lab Teacher",
  "Bursar",
  "Store Master"
] as const;

function getRbacMatrix(): Record<string, Record<string, boolean>> {
  try {
    const raw = localStorage.getItem(RBAC_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        // Normalize so only boolean permissions survive (wrapper values
        // from a remote merge can never reach the toggles).
        return { ...DEFAULT_RBAC_MATRIX, ...normalizeRbacMatrix(parsed) };
      }
    }
  } catch {
    // fallback
  }
  return DEFAULT_RBAC_MATRIX;
}

/**
 * Build a clean SystemSettings object from any raw settings blob.
 * Every string field is unwrapped via `unwrapSettingsValue` /
 * `normalizeSettings` so nested per-field wrapper objects (the
 * universal-sync merge shape) can never reach React state as
 * `[object Object]`. Unwrappable fields fall back to clean defaults.
 */
function buildSettingsFromRaw(raw: any, base: SystemSettings): SystemSettings {
  const flat = normalizeSettings(raw);
  const resolvedIdle =
    typeof raw?.idleAutoLogoutMinutes === 'number' && !isNaN(raw.idleAutoLogoutMinutes)
      ? raw.idleAutoLogoutMinutes
      : base.idleAutoLogoutMinutes;
  return {
    ...base,
    schoolName: flat.schoolName || base.schoolName,
    schoolCode: flat.schoolCode || base.schoolCode,
    address: flat.address || base.address,
    postalAddress: flat.address || (base as any).postalAddress,
    phone: flat.phone || base.phone,
    email: flat.email || base.email,
    emailDomain: flat.emailDomain || (base as any).emailDomain,
    yearEstablished: flat.yearEstablished || (base as any).yearEstablished,
    motto: flat.motto || base.motto,
    logoUrl: flat.logoUrl || base.logoUrl || '',
    currentTerm: normalizeTermValue(raw?.currentTerm) || unwrapSettingsValue(raw?.currentTerm) || base.currentTerm,
    academicYear: unwrapSettingsValue(raw?.academicYear) || base.academicYear,
    gradingSystem: unwrapSettingsValue(raw?.gradingSystem) || base.gradingSystem,
    maxUploadSize: unwrapSettingsValue(raw?.maxUploadSize) || base.maxUploadSize,
    authSessionTimeout: unwrapSettingsValue(raw?.authSessionTimeout) || base.authSessionTimeout,
    isTermLocked: typeof raw?.isTermLocked === 'boolean' ? raw.isTermLocked : base.isTermLocked,
    enableCloudSync: typeof raw?.enableCloudSync === 'boolean' ? raw.enableCloudSync : base.enableCloudSync,
    maintenanceMode: typeof raw?.maintenanceMode === 'boolean' ? raw.maintenanceMode : base.maintenanceMode,
    autoLockTerms: typeof raw?.autoLockTerms === 'boolean' ? raw.autoLockTerms : base.autoLockTerms,
    smsNotifications: typeof raw?.smsNotifications === 'boolean' ? raw.smsNotifications : base.smsNotifications,
    emailAlerts: typeof raw?.emailAlerts === 'boolean' ? raw.emailAlerts : base.emailAlerts,
    studentPortalAccess: typeof raw?.studentPortalAccess === 'boolean' ? raw.studentPortalAccess : base.studentPortalAccess,
    teacherPortalAccess: typeof raw?.teacherPortalAccess === 'boolean' ? raw.teacherPortalAccess : base.teacherPortalAccess,
    encryptionEnabled: typeof raw?.encryptionEnabled === 'boolean' ? raw.encryptionEnabled : base.encryptionEnabled,
    idleAutoLogoutMinutes: resolvedIdle,
  };
}

export default function Settings() {
  const [settings, setSettings] = useState<SystemSettings>(() => {
    // Auto-repair corrupted localStorage blobs before reading so nested
    // wrapper objects never reach state as `[object Object]`.
    repairCorruptedSettingsStorage();

    // 1. Check dedicated standalone key first
    try {
      const directIdle = localStorage.getItem('munyaka_idle_auto_logout_minutes');
      if (directIdle !== null && directIdle !== undefined && directIdle !== '') {
        const parsedNum = parseInt(directIdle, 10);
        if (!isNaN(parsedNum)) {
          DEFAULT_SETTINGS.idleAutoLogoutMinutes = parsedNum;
        }
      }
    } catch {}

    const cached = localStorage.getItem('school_profile') || localStorage.getItem(SETTINGS_STORAGE_KEY) || localStorage.getItem('munyaka_system_settings');
    if (cached) {
      try {
        const parsed = JSON.parse(cached);
        return buildSettingsFromRaw(parsed, DEFAULT_SETTINGS);
      } catch {}
    }
    try {
      const central = CentralDataService.getData<SystemSettings>(SETTINGS_STORAGE_KEY, DEFAULT_SETTINGS);
      if (central && typeof central === 'object') return buildSettingsFromRaw(central, DEFAULT_SETTINGS);
    } catch {}
    return DEFAULT_SETTINGS;
  });

  useEffect(() => {
    async function loadProfile() {
      try {
        const localProf = localStorage.getItem('school_profile');
        if (localProf) {
          const data = JSON.parse(localProf);
          const flat = normalizeSettings(data);
          const mapped: Partial<SystemSettings> = {};
          if (flat.schoolName) mapped.schoolName = flat.schoolName;
          if (flat.schoolCode) mapped.schoolCode = flat.schoolCode;
          if (flat.address) {
            mapped.address = flat.address;
            mapped.postalAddress = flat.address;
          }
          if (flat.phone) mapped.phone = flat.phone;
          if (flat.email) mapped.email = flat.email;
          if (flat.emailDomain) mapped.emailDomain = flat.emailDomain;
          if (flat.yearEstablished) mapped.yearEstablished = flat.yearEstablished;
          if (flat.motto) mapped.motto = flat.motto;
          if (flat.logoUrl) mapped.logoUrl = flat.logoUrl;
          if (Object.keys(mapped).length > 0) {
            setSettings(prev => ({ ...prev, ...mapped }));
          }
        }
      } catch (err) {
        console.error('Failed to load profile from local storage', err);
      }
    }
    loadProfile();
  }, []);

  const [rbacMatrix, setRbacMatrix] = useState<Record<string, Record<string, boolean>>>(() => {
    return getRbacMatrix();
  });

  const [isSaving, setIsSaving] = useState(false);
  const { theme, setTheme } = useTheme();
  const [currentTheme, setCurrentTheme] = useState<string>(() => {
    return localStorage.getItem(APP_THEME_STORAGE_KEY) || theme || 'light';
  });

  const handleThemeChange = (newTheme: string) => {
    setCurrentTheme(newTheme);
    localStorage.setItem(APP_THEME_STORAGE_KEY, newTheme);
    setTheme(newTheme === 'emerald' || newTheme === 'purple' || newTheme === 'amber' ? 'dark' : newTheme);
    // Push the sanitized theme scalar to Firestore immediately (the
    // realtime engine also queues it via the storage interceptor).
    void saveSettingsSubmenu('theme', { theme: newTheme });
    showSuccess(`Theme changed to ${newTheme} mode!`);
  };
  const [isResetAuthOpen, setIsResetAuthOpen] = useState(false);
  const [resetAdminPassword, setResetAdminPassword] = useState('');
  const [resetAuthError, setResetAuthError] = useState('');
  const [isVerifyingReset, setIsVerifyingReset] = useState(false);

  // ─── Database & Backups state ──────────────────────────────────────────
  // Controlled tab (persisted) so a post-restore reload lands back on the
  // Database & Backups tab instead of School Profile.
  const SETTINGS_TAB_KEY = 'munyaka_settings_active_tab';
  const [activeTab, setActiveTab] = useState<string>(() => {
    try {
      return localStorage.getItem(SETTINGS_TAB_KEY) || 'profile';
    } catch {
      return 'profile';
    }
  });
  const handleTabChange = (value: string) => {
    setActiveTab(value);
    try {
      localStorage.setItem(SETTINGS_TAB_KEY, value);
    } catch {
      /* best effort */
    }
  };
  // Live manifest of what a full backup would capture right now.
  const [backupManifest, setBackupManifest] = useState(() => buildBackupManifest(collectBackupData()));
  const [lastRestore, setLastRestore] = useState<BackupImportResult | null>(null);
  const [isRefreshingManifest, setIsRefreshingManifest] = useState(false);
  const [manifestRefreshedAt, setManifestRefreshedAt] = useState<string | null>(null);
  const manifestRefreshInFlightRef = useRef(false);
  /**
   * Truly re-compute the Full Backup Contents from the LIVE store:
   *   1. If online and sync is activated, run a safe delta sync check
   *      first — flush the queued per-record deltas (single-flight:
   *      skipped while a flush is already running, and the flush itself
   *      coalesces onto any in-flight round), then pull newer cloud
   *      records. The remote-echo guard (`applyingRemote` +
   *      `lastSyncedHashes`) inside the sync engine prevents our own
   *      writes from bouncing back as "remote" changes.
   *   2. Re-read localStorage from scratch and rebuild the canonical
   *      manifest (mirror keys deduplicated, tombstoned records
   *      excluded, sync metadata reported separately).
   */
  const refreshBackupManifest = async () => {
    if (manifestRefreshInFlightRef.current) return;
    manifestRefreshInFlightRef.current = true;
    setIsRefreshingManifest(true);
    try {
      const online = typeof navigator === 'undefined' || navigator.onLine;
      if (online && isUniversalSyncActivated() && !isUniversalFlushInProgress()) {
        try {
          await flushUniversalQueue();
          await pullCloudUpdatesViaRest({ force: true, manual: true });
        } catch {
          /* sync check is best-effort — counts still refresh from local */
        }
      }
      setBackupManifest(buildBackupManifest(collectBackupData()));
      setManifestRefreshedAt(
        new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
      );
    } catch {
      /* manifest is best-effort diagnostics */
    } finally {
      manifestRefreshInFlightRef.current = false;
      setIsRefreshingManifest(false);
    }
  };

  /**
   * Copy the live store JSON to the clipboard (moved here from the
   * removed Central Data & APK Master Export view). Uses the canonical
   * full-backup payload so the clipboard content is restorable anywhere.
   */
  const handleCopyLiveStoreJson = async () => {
    try {
      await navigator.clipboard.writeText(exportAllData());
      showSuccess('Live store JSON copied to clipboard!');
    } catch {
      showError('Failed to copy to clipboard. Please try again.');
    }
  };

  /**
   * Safe log/cache cleanup (moved here from the removed Central Data &
   * APK Master Export view). Removes ONLY temporary log/cache/debug/
   * temp/audit keys — every core school-data store, sync metadata
   * (tombstones, lastSyncedHashes, dirty queue) and the active session
   * are protected and never touched. Old roll-call entries beyond the
   * most recent 20 are trimmed when there are more than 30.
   */
  const handleClearOldLogs = () => {
    const confirmed = window.confirm(
      'Clear old logs & cache? This safely removes temporary log/cache keys to free up storage space. Core student, staff, fees, attendance and sync data will remain safe. Proceed?',
    );
    if (!confirmed) return;

    try {
      const protectedKeys = new Set([
        'currentUser',
        'munyaka_session',
        'munyaka_learners_db',
        'school_learners_data',
        'munyaka_students',
        'munyaka_master_learner_list',
        'munyaka_staff',
        'munyaka_staff_directory',
        'munyaka_master_staff_list',
        'munyaka_central_db',
        'school_fees_v1',
        'school_settings_v1',
        'munyaka_admin_email',
        'munyaka_admin_password',
        'users',
        // Sync safeguards — never purge (would break delta sync / resurrect deletes)
        'munyaka_deleted_tombstones_v1',
        'deletedTombstones',
        'deletedStaffTombstones',
        'munyaka_last_synced_hashes_v1',
        'munyaka_dirty_queue_v1',
        'munyaka_purged_tombstones_v1',
        'munyaka_pending_sync',
        'munyaka_sync_queue',
      ]);

      let removedCount = 0;
      for (const key of Object.keys(localStorage)) {
        if (protectedKeys.has(key)) continue;
        const lowerKey = key.toLowerCase();
        const matchesLogOrCache =
          lowerKey.includes('log') ||
          lowerKey.includes('cache') ||
          lowerKey.includes('debug') ||
          lowerKey.includes('temp') ||
          lowerKey.includes('audit') ||
          lowerKey.includes('history_old');
        if (matchesLogOrCache) {
          try {
            localStorage.removeItem(key);
            removedCount++;
          } catch {
            /* best-effort cleanup */
          }
        }
      }

      // Trim old date-based roll-call records (keep the most recent 20).
      try {
        const rawRoll = localStorage.getItem('roll_call_records');
        if (rawRoll) {
          const parsed = JSON.parse(rawRoll);
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            const entries = Object.entries(parsed);
            if (entries.length > 30) {
              const sliced = entries.slice(entries.length - 20);
              localStorage.setItem('roll_call_records', JSON.stringify(Object.fromEntries(sliced)));
            }
          }
        }
      } catch {
        /* best-effort cleanup */
      }

      showSuccess(
        `Cleanup complete! Removed ${removedCount} temporary log/cache key${removedCount === 1 ? '' : 's'}. Reloading safely...`,
      );
      void refreshBackupManifest();
      setTimeout(() => window.location.reload(), 1000);
    } catch {
      showError('Failed to clear old logs. Please try again.');
    }
  };

  useEffect(() => {
    try {
      // Persist only flat primitive fields — normalize first so a nested
      // wrapper object can never be written back to localStorage.
      const cleanSettings = buildSettingsFromRaw(settings, DEFAULT_SETTINGS);
      CentralDataService.setData(SETTINGS_STORAGE_KEY, cleanSettings);
      localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(cleanSettings));
      if (typeof cleanSettings.idleAutoLogoutMinutes === 'number') {
        localStorage.setItem('munyaka_idle_auto_logout_minutes', String(cleanSettings.idleAutoLogoutMinutes));
      }
    } catch {}
  }, [settings]);

  useEffect(() => {
    try {
      const cleanMatrix = normalizeRbacMatrix(rbacMatrix);
      CentralDataService.setData(RBAC_STORAGE_KEY, cleanMatrix);
      localStorage.setItem(RBAC_STORAGE_KEY, JSON.stringify(cleanMatrix));
    } catch {}
  }, [rbacMatrix]);

  // ─── Remote hydration (bidirectional sync) ─────────────────────────────
  // Track fields the user is actively editing so an incoming Firestore
  // snapshot never overwrites mid-typing values. `dirtyFieldsRef` holds
  // the settings keys touched since the last save; `lastSavedRef` holds
  // the serialized snapshot from the last save/hydration so remote
  // echoes of our own writes are ignored (no write loops).
  const dirtyFieldsRef = useRef<Set<string>>(new Set());
  const lastSavedRef = useRef<string>('');
  const isSavingRef = useRef(false);

  const markDirty = (field: string) => {
    dirtyFieldsRef.current.add(field);
  };

  // Wrap setSettings so every edit marks its fields dirty. All existing
  // call sites use object spreads (`{...settings, field: value}`), so we
  // diff the next object against the previous one to find touched keys.
  const updateSettings = (next: SystemSettings | ((prev: SystemSettings) => SystemSettings)) => {
    setSettings(prev => {
      const resolved = typeof next === 'function' ? (next as any)(prev) : next;
      const keys = new Set([...Object.keys(prev), ...Object.keys(resolved)]);
      for (const k of keys) {
        if ((prev as any)[k] !== (resolved as any)[k]) dirtyFieldsRef.current.add(k);
      }
      return resolved;
    });
  };

  // Hydrate from Firestore on mount + whenever the realtime engine pulls
  // a remote settings update, without clobbering dirty (mid-typing) fields.
  useEffect(() => {
    let cancelled = false;

    const applyRemote = (remote: Record<string, any>) => {
      if (cancelled || isSavingRef.current) return;
      if (!remote || Object.keys(remote).length === 0) return;
      setSettings(prev => {
        const merged = buildSettingsFromRaw({ ...prev, ...remote }, DEFAULT_SETTINGS);
        // Preserve any field the user is currently editing.
        for (const field of dirtyFieldsRef.current) {
          if (field in prev) (merged as any)[field] = (prev as any)[field];
        }
        return merged;
      });
    };

    const hydrate = async () => {
      const hydrated = await hydrateSettingsFromFirestore();
      if (!hydrated || cancelled) return;
      applyRemote(hydrated.settings);
      if (hydrated.theme) setCurrentTheme(hydrated.theme);
      if (Object.keys(hydrated.rbacMatrix).length > 0 && dirtyFieldsRef.current.size === 0) {
        setRbacMatrix(prev => ({ ...prev, ...normalizeRbacMatrix(hydrated.rbacMatrix) }));
      }
    };

    void hydrate();

    const handleRemoteUpdate = () => {
      if (isSavingRef.current) return;
      try {
        const raw =
          localStorage.getItem(SETTINGS_STORAGE_KEY) ||
          localStorage.getItem('school_profile');
        if (!raw) return;
        const parsed = JSON.parse(raw);
        // Ignore echoes of our own last save (loop guard).
        const serialized = JSON.stringify(normalizeSettingsPayload(parsed));
        if (serialized === lastSavedRef.current) return;
        applyRemote(parsed);
      } catch {}
    };

    window.addEventListener('munyaka:school-settings-updated', handleRemoteUpdate);
    window.addEventListener('munyaka:data-changed', handleRemoteUpdate);
    return () => {
      cancelled = true;
      window.removeEventListener('munyaka:school-settings-updated', handleRemoteUpdate);
      window.removeEventListener('munyaka:data-changed', handleRemoteUpdate);
    };
  }, []);

  const handlePermissionToggle = (roleId: string, moduleId: string) => {
    setRbacMatrix(prev => ({
      ...prev,
      [roleId]: {
        ...(prev[roleId] || {}),
        [moduleId]: !prev[roleId]?.[moduleId]
      }
    }));
  };

  const handleSave = async () => {
    setIsSaving(true);
    isSavingRef.current = true;
    try {
      // Normalize to flat primitive strings first — a nested wrapper
      // object must never reach localStorage or Firestore.
      const cleanSettings = buildSettingsFromRaw(settings, DEFAULT_SETTINGS);
      const cleanMatrix = normalizeRbacMatrix(rbacMatrix);
      setSettings(cleanSettings);
      setRbacMatrix(cleanMatrix);

      // Persist locally through persistentStore (CentralDataService) so
      // the realtime sync engine's storage interceptor queues every
      // submenu key for Firestore, then push the sanitized payloads to
      // their canonical Firestore documents immediately.
      CentralDataService.setData(SETTINGS_STORAGE_KEY, cleanSettings);
      CentralDataService.setData(RBAC_STORAGE_KEY, cleanMatrix);
      localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(cleanSettings));
      localStorage.setItem(RBAC_STORAGE_KEY, JSON.stringify(cleanMatrix));
      localStorage.setItem('munyaka_system_settings', JSON.stringify(cleanSettings));
      localStorage.setItem('munyaka_idle_auto_logout_minutes', String(cleanSettings.idleAutoLogoutMinutes));

      const profilePayload = {
        schoolName: cleanSettings.schoolName,
        school_name: cleanSettings.schoolName,
        schoolCode: cleanSettings.schoolCode,
        school_code: cleanSettings.schoolCode,
        postal_address: cleanSettings.address,
        postalAddress: cleanSettings.address,
        address: cleanSettings.address,
        phone: cleanSettings.phone,
        email: cleanSettings.email,
        officialEmail: cleanSettings.email,
        official_email: cleanSettings.email,
        email_domain: cleanSettings.emailDomain,
        emailDomain: cleanSettings.emailDomain,
        year_established: cleanSettings.yearEstablished,
        yearEstablished: cleanSettings.yearEstablished,
        motto: cleanSettings.motto,
        school_motto: cleanSettings.motto,
        schoolMotto: cleanSettings.motto,
        logo_url: cleanSettings.logoUrl,
        logoUrl: cleanSettings.logoUrl,
        updated_at: new Date().toISOString()
      };

      localStorage.setItem('school_profile', JSON.stringify(profilePayload));

      // Push the institutional profile into every shared settings key and
      // broadcast immediately so the Cover Page (and any other listener)
      // reflects the save without a manual reload.
      const liveBranding = {
        schoolName: cleanSettings.schoolName,
        schoolCode: cleanSettings.schoolCode,
        yearEstablished: cleanSettings.yearEstablished,
        motto: cleanSettings.motto,
        logoUrl: cleanSettings.logoUrl,
        address: cleanSettings.address,
        phone: cleanSettings.phone,
        email: cleanSettings.email,
        emailDomain: cleanSettings.emailDomain,
      };
      applyLiveSchoolSettings(liveBranding);

      if (cleanSettings.currentTerm) {
        const cleanTerm = normalizeTermValue(cleanSettings.currentTerm) || cleanSettings.currentTerm;
        localStorage.setItem('munyaka_active_term', cleanTerm);
        localStorage.setItem('activeTerm', cleanTerm);
      }
      localStorage.setItem('munyaka_term_locked', String(cleanSettings.isTermLocked));
      // Persist the idle auto-logout timeout under its own key and inside system settings
      localStorage.setItem('munyaka_idle_auto_logout_minutes', String(cleanSettings.idleAutoLogoutMinutes));
      localStorage.setItem('munyaka_system_settings', JSON.stringify(cleanSettings));

      // ── Centralized Save All Changes ─────────────────────────────────
      // Normalizes every submenu (School Profile, Academic Setup, RBAC,
      // Theme, Security geofence, idle logout, Login Quote), persists
      // via persistentStore, and immediately pushes the sanitized
      // payloads to Firestore. Awaited so failures log via
      // [SettingsSync]; the local save above already succeeded.
      let securityPayload: Record<string, any> | undefined;
      try {
        const rawSecurity = localStorage.getItem(SECURITY_SETTINGS_STORAGE_KEY);
        if (rawSecurity) securityPayload = JSON.parse(rawSecurity);
      } catch {}
      const quotePayload = readLiveQuoteSettings();
      const result = await saveAllSettings({
        settings: cleanSettings as unknown as Record<string, any>,
        rbacMatrix: cleanMatrix,
        theme: currentTheme,
        securitySettings: securityPayload,
        quoteSettings: quotePayload as unknown as Record<string, any>,
      });
      if (result.failedPaths.length > 0) {
        console.warn(
          '[SettingsSync] Some settings docs will sync on next login/online:',
          result.failedPaths,
        );
      }

      // Record the saved snapshot so remote echoes of our own writes are
      // ignored by the hydration listener (no infinite write loops), and
      // clear the dirty-field set now that everything is persisted.
      lastSavedRef.current = JSON.stringify(normalizeSettingsPayload(cleanSettings));
      dirtyFieldsRef.current.clear();

      dispatchSchoolSettingsUpdated(
        extractLiveSchoolSettings({
          schoolName: cleanSettings.schoolName,
          schoolCode: cleanSettings.schoolCode,
          yearEstablished: cleanSettings.yearEstablished,
          motto: cleanSettings.motto,
          logoUrl: cleanSettings.logoUrl,
          address: cleanSettings.address,
          phone: cleanSettings.phone,
          email: cleanSettings.email,
          emailDomain: cleanSettings.emailDomain,
        }),
      );
      showSuccess("All system settings and RBAC permissions saved securely!");
    } catch (e) {
      showError("Failed to save settings.");
    }
    setIsSaving(false);
    isSavingRef.current = false;
  };

  return (
    <div className="w-full max-w-full overflow-x-hidden px-4 py-6 max-w-7xl mx-auto space-y-8 animate-in fade-in pb-24">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 bg-gradient-to-r from-slate-900 via-indigo-950 to-blue-950 p-6 sm:p-8 rounded-3xl text-white shadow-xl">
        <div>
          <div className="flex items-center gap-2 mb-1">
            <span className="bg-indigo-500/30 text-indigo-200 border border-indigo-400/30 text-xs px-3 py-1 rounded-full uppercase tracking-wider font-semibold">
              Configuration Center
            </span>
          </div>
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight">System Settings & Preferences</h1>
          <p className="text-indigo-200 text-sm mt-1">Manage institutional profile, academic setup, RBAC roles, security & auth, and database backups.</p>
        </div>
        <Button onClick={handleSave} disabled={isSaving} className="bg-indigo-600 hover:bg-indigo-500 text-white shadow-lg gap-2 shrink-0">
          {isSaving ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
          Save All Changes
        </Button>
      </div>

      <Tabs value={activeTab} onValueChange={handleTabChange} className="w-full">
        {/* Scrollable sub-navigation container */}
        <div className="w-full overflow-x-auto pb-2 mb-6">
          <TabsList className="bg-white p-1.5 rounded-2xl shadow-sm border h-16 inline-flex min-w-max gap-1">
            <TabsTrigger value="profile" className="rounded-xl px-5 font-bold text-xs flex items-center gap-2">
              <Building size={14} /> School Profile
            </TabsTrigger>
            <TabsTrigger value="appearance" className="rounded-xl px-5 font-bold text-xs flex items-center gap-2">
              <Sun size={14} /> Theme & Appearance
            </TabsTrigger>
            <TabsTrigger value="academic" className="rounded-xl px-5 font-bold text-xs flex items-center gap-2">
              <Lock size={14} /> Academic Setup
            </TabsTrigger>
            <TabsTrigger value="rbac" className="rounded-xl px-5 font-bold text-xs flex items-center gap-2">
              <Users size={14} /> RBAC Roles
            </TabsTrigger>
            <TabsTrigger value="security" className="rounded-xl px-5 font-bold text-xs flex items-center gap-2">
              <Shield size={14} /> Security & Auth
            </TabsTrigger>
            <TabsTrigger value="supabase" className="rounded-xl px-5 font-bold text-xs flex items-center gap-2">
              <Cloud size={14} /> Cloud DB (Firestore)
            </TabsTrigger>
            <TabsTrigger value="quote" className="rounded-xl px-5 font-bold text-xs flex items-center gap-2">
              <Shield size={14} /> Login Quote
            </TabsTrigger>
            <TabsTrigger value="storage" className="rounded-xl px-5 font-bold text-xs flex items-center gap-2">
              <Database size={14} /> Database & Backups
            </TabsTrigger>
          </TabsList>
        </div>

        {/* 1. School Profile */}
        <TabsContent value="profile" className="space-y-6">
          <Card className="border-none shadow-sm rounded-3xl bg-white p-6 sm:p-8">
            <CardHeader className="px-0 pt-0 pb-6 border-b">
              <CardTitle className="text-xl font-bold text-slate-900 flex items-center gap-2">
                <Building className="text-indigo-600" size={22} /> School Profile & Branding
              </CardTitle>
              <CardDescription>Configure institutional identity, logo, contacts, and location details.</CardDescription>
            </CardHeader>
            <CardContent className="px-0 pt-6 space-y-6">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                <div className="space-y-2">
                  <Label htmlFor="school-name">School Name</Label>
                  <Input
                    id="school-name"
                    value={settings.schoolName}
                    onChange={(e) => updateSettings({ ...settings, schoolName: e.target.value })}
                    placeholder="e.g. Munyaka Secondary School"
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="school-motto">School Motto / Tagline</Label>
                  <Input
                    id="school-motto"
                    value={settings.motto}
                    onChange={(e) => updateSettings({ ...settings, motto: e.target.value })}
                    placeholder="e.g. Education is the Light"
                  />
                </div>
                <div className="space-y-2 md:col-span-2">
                  <Label htmlFor="logo-url">Logo Image URL</Label>
                  <div className="flex items-center gap-4">
                    {settings.logoUrl && (
                      <img src={settings.logoUrl} alt="Logo preview" className="w-12 h-12 rounded-xl object-cover border bg-slate-50" />
                    )}
                    <Input
                      id="logo-url"
                      value={settings.logoUrl}
                      onChange={(e) => updateSettings({ ...settings, logoUrl: e.target.value })}
                      placeholder="https://... (Image URL or data URI)"
                    />
                  </div>
                </div>
                <div className="space-y-2">
                  <Label htmlFor="school-address">Physical Address</Label>
                  <Input
                    id="school-address"
                    value={settings.address}
                    onChange={(e) => updateSettings({ ...settings, address: e.target.value })}
                    placeholder="e.g. P.O. Box 123, Nairobi"
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="school-phone">Phone Number</Label>
                  <Input
                    id="school-phone"
                    value={settings.phone}
                    onChange={(e) => updateSettings({ ...settings, phone: e.target.value })}
                    placeholder="e.g. +254 700 000000"
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="school-email">Official Email</Label>
                  <Input
                    id="school-email"
                    value={settings.email}
                    onChange={(e) => updateSettings({ ...settings, email: e.target.value })}
                    placeholder="e.g. info@munyakasec.ac.ke"
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="email-domain">Allowed Email Domain (for staff accounts)</Label>
                  <Input
                    id="email-domain"
                    value={settings.emailDomain}
                    onChange={(e) => updateSettings({ ...settings, emailDomain: e.target.value })}
                    placeholder="e.g. munyakasec.ac.ke"
                  />
                </div>
              </div>
            </CardContent>
          </Card>
        </TabsContent>

        {/* Theme & Appearance Tab */}
        <TabsContent value="appearance" className="space-y-6">
          <div className="bg-white dark:bg-slate-900 p-6 sm:p-8 rounded-3xl border border-slate-200 dark:border-slate-800 shadow-sm space-y-6">
            <div>
              <h3 className="text-xl font-bold text-slate-900 dark:text-white">Theme & Appearance</h3>
              <p className="text-sm text-slate-500 mt-1">Choose the primary visual theme for the Munyaka School Management Portal.</p>
            </div>

            {/* Theme Options Grid */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-2">
              
              {/* Light Mode Option */}
              <button
                type="button"
                onClick={() => handleThemeChange('light')}
                className={`p-5 rounded-2xl border text-left transition-all ${
                  currentTheme === 'light'
                    ? 'border-indigo-600 bg-indigo-50/50 dark:bg-indigo-950/30 ring-2 ring-indigo-500 shadow-sm'
                    : 'border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700 bg-white dark:bg-slate-900'
                }`}
              >
                <div className="font-semibold text-slate-900 dark:text-white text-base">☀️ Light Mode</div>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">High contrast white background with dark readable text.</p>
              </button>

              {/* Navy Mode Option */}
              <button
                type="button"
                onClick={() => handleThemeChange('navy')}
                className={`p-5 rounded-2xl border text-left transition-all ${
                  currentTheme === 'navy'
                    ? 'border-indigo-600 bg-slate-800 ring-2 ring-indigo-500 shadow-sm text-white'
                    : 'border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700 bg-white dark:bg-slate-900'
                }`}
              >
                <div className="font-semibold text-slate-100 text-base">🌊 Navy Blue</div>
                <p className="text-xs text-slate-400 mt-1">Balanced deep blue background with soft indigo accents.</p>
              </button>

              {/* Dark Mode Option */}
              <button
                type="button"
                onClick={() => handleThemeChange('dark')}
                className={`p-5 rounded-2xl border text-left transition-all ${
                  currentTheme === 'dark'
                    ? 'border-indigo-600 bg-slate-950 ring-2 ring-indigo-500 shadow-sm text-white'
                    : 'border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700 bg-white dark:bg-slate-900'
                }`}
              >
                <div className="font-semibold text-slate-200 text-base">🌙 Dark Mode</div>
                <p className="text-xs text-slate-400 mt-1">Ultra-dark slate backdrop for low-light environments.</p>
              </button>

              {/* 🌲 Emerald Forest Theme */}
              <button
                type="button"
                onClick={() => handleThemeChange('emerald')}
                className={`p-4 rounded-lg border text-left transition-all ${
                  currentTheme === 'emerald'
                    ? 'border-emerald-600 bg-emerald-950/40 ring-2 ring-emerald-500'
                    : 'border-slate-200 dark:border-slate-800 hover:border-emerald-500/50 bg-white dark:bg-slate-900'
                }`}
              >
                <div className="font-semibold text-emerald-600 dark:text-emerald-400">🌲 Emerald Forest</div>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">Deep green professional tones with crisp contrast.</p>
              </button>

              {/* 🍇 Royal Purple Theme */}
              <button
                type="button"
                onClick={() => handleThemeChange('purple')}
                className={`p-4 rounded-lg border text-left transition-all ${
                  currentTheme === 'purple'
                    ? 'border-purple-600 bg-purple-950/40 ring-2 ring-purple-500'
                    : 'border-slate-200 dark:border-slate-800 hover:border-purple-500/50 bg-white dark:bg-slate-900'
                }`}
              >
                <div className="font-semibold text-purple-600 dark:text-purple-400">🍇 Royal Purple</div>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">Sophisticated violet accents over a rich dark layout.</p>
              </button>

              {/* ☀️ Warm Amber Theme */}
              <button
                type="button"
                onClick={() => handleThemeChange('amber')}
                className={`p-4 rounded-lg border text-left transition-all ${
                  currentTheme === 'amber'
                    ? 'border-amber-600 bg-amber-50/50 dark:bg-amber-950/40 ring-2 ring-amber-500'
                    : 'border-slate-200 dark:border-slate-800 hover:border-amber-500/50 bg-white dark:bg-slate-900'
                }`}
              >
                <div className="font-semibold text-amber-900 dark:text-amber-400">🍂 Warm Amber</div>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">Inviting earth tones with gentle cream and warm gold highlights.</p>
              </button>
            </div>
          </div>
        </TabsContent>

        {/* 1. School Profile */}
        <TabsContent value="profile" className="space-y-6">
          <Card className="border-none shadow-sm rounded-3xl bg-white p-6 sm:p-8">
            <CardHeader className="px-0 pt-0 pb-6 border-b">
              <CardTitle className="text-xl font-bold text-slate-900 flex items-center gap-2">
                <Building className="text-indigo-600" size={22} /> School Institution Profile
              </CardTitle>
              <CardDescription>Official institution details displayed on report cards and official transcripts.</CardDescription>
            </CardHeader>
            <CardContent className="px-0 pt-6 space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-2">
                  <Label>School Name</Label>
                  <Input value={unwrapSettingsValue(settings.schoolName)} onChange={e => updateSettings({...settings, schoolName: e.target.value})} />
                </div>
                <div className="space-y-2">
                  <Label>School Code / Identifier</Label>
                  <Input value={unwrapSettingsValue(settings.schoolCode) || DEFAULT_SCHOOL_CODE} onChange={e => updateSettings({...settings, schoolCode: e.target.value})} />
                </div>
                <div className="space-y-2">
                  <Label>Postal Address</Label>
                  <Input value={unwrapSettingsValue(settings.address)} onChange={e => updateSettings({...settings, address: e.target.value, postalAddress: e.target.value})} />
                </div>
                <div className="space-y-2">
                  <Label>Phone Contact</Label>
                  <Input value={unwrapSettingsValue(settings.phone)} onChange={e => updateSettings({...settings, phone: e.target.value})} />
                </div>
                <div className="space-y-2">
                  <Label>Email Domain</Label>
                  <Input value={unwrapSettingsValue(settings.emailDomain) || '@munyaka.sc.ke'} onChange={e => updateSettings({...settings, emailDomain: e.target.value})} />
                </div>
                <div className="space-y-2">
                  <Label>Year Established</Label>
                  <Input value={unwrapSettingsValue(settings.yearEstablished) || '1991'} onChange={e => updateSettings({...settings, yearEstablished: e.target.value})} />
                </div>
                <div className="space-y-2 sm:col-span-2">
                  <Label>Official Email Address</Label>
                  <Input value={unwrapSettingsValue(settings.email)} onChange={e => updateSettings({...settings, email: e.target.value})} />
                </div>
                <div className="space-y-2">
                  <Label>School Motto</Label>
                  <Input value={unwrapSettingsValue(settings.motto) || 'Knowledge is Power'} onChange={e => updateSettings({...settings, motto: e.target.value})} placeholder="Knowledge is Power" />
                </div>
                <div className="space-y-2">
                  <Label>School Logo / Crest URL</Label>
                  <Input value={unwrapSettingsValue(settings.logoUrl) || ''} onChange={e => updateSettings({...settings, logoUrl: e.target.value})} placeholder="Leave empty to use the default crest" />
                  <p className="text-xs text-muted-foreground">Paste an image URL, or upload below. Empty keeps the default crest on the Cover Page.</p>
                </div>
                <div className="space-y-2 sm:col-span-2">
                  <Label>Upload School Logo / Crest</Label>
                  <Input
                    type="file"
                    accept="image/*"
                    onChange={async (e) => {
                      const file = e.target.files?.[0];
                      if (!file) return;
                      // Compress the crest to a small data-URL (max
                      // 300×300, under 150 KB) BEFORE saving it to
                      // `settings.logoUrl` — a raw multi-MB upload made
                      // the settings cloud push time out and left a
                      // stuck `settings/logoUrl` item in the Sync Queue.
                      try {
                        const dataUrl = await compressLogoImage(file);
                        updateSettings(prev => ({ ...prev, logoUrl: dataUrl }));
                      } catch {
                        showError('Could not process that logo image. Please try a smaller PNG/JPG/WebP file.');
                      }
                    }}
                  />
                  {safeLogoUrl(unwrapSettingsValue(settings.logoUrl)) ? (
                    <div className="flex items-center gap-3 pt-1">
                      <img
                        src={safeLogoUrl(unwrapSettingsValue(settings.logoUrl))}
                        alt="School logo preview"
                        className="h-16 w-16 rounded-2xl object-contain bg-slate-50 border p-1"
                        onError={(e) => {
                          // Broken/unloadable crest URL — hide the preview
                          // and clear the value so the built-in crest with
                          // the live analogue clock is used on the Cover Page.
                          e.currentTarget.style.display = 'none';
                          updateSettings(prev => ({ ...prev, logoUrl: '' }));
                        }}
                      />
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => updateSettings(prev => ({ ...prev, logoUrl: '' }))}
                      >
                        Remove custom logo
                      </Button>
                    </div>
                  ) : (
                    <p className="text-xs text-muted-foreground">No custom logo uploaded — the default crest is shown on the Cover Page.</p>
                  )}
                </div>
              </div>
            </CardContent>
          </Card>
        </TabsContent>

        {/* 2. Academic Setup */}
        <TabsContent value="academic" className="space-y-6">
          <Card className="border-none shadow-sm rounded-3xl bg-white p-6 sm:p-8">
            <CardHeader className="px-0 pt-0 pb-6 border-b">
              <CardTitle className="text-xl font-bold text-slate-900 flex items-center gap-2">
                <Lock className="text-indigo-600" size={22} /> Academic Setup & Term Locks
              </CardTitle>
              <CardDescription>Configure active term and auto-lock rules for archived grades.</CardDescription>
            </CardHeader>
            <CardContent className="px-0 pt-6 space-y-6">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <Label>Current Active Term</Label>
                    <button
                      type="button"
                      onClick={() => {
                        const nextLock = !settings.isTermLocked;
                        updateSettings({...settings, isTermLocked: nextLock});
                        localStorage.setItem('munyaka_term_locked', String(nextLock));
                      }}
                      className={`text-xs font-bold px-3 py-1 rounded-full transition-all shadow-sm ${
                        settings.isTermLocked
                          ? 'bg-rose-100 text-rose-700 border border-rose-300 hover:bg-rose-200'
                          : 'bg-emerald-100 text-emerald-700 border border-emerald-300 hover:bg-emerald-200'
                      }`}
                    >
                      {settings.isTermLocked ? '🔒 Term Locked' : '🔓 Term Unlocked'}
                    </button>
                  </div>
                  <Select value={normalizeTermValue(settings.currentTerm) || settings.currentTerm} onValueChange={(val) => updateSettings({...settings, currentTerm: normalizeTermValue(val) || val})}>
                    <SelectTrigger className="h-11">
                      <SelectValue placeholder="Select active term..." />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="Term 1">Term 1</SelectItem>
                      <SelectItem value="Term 2">Term 2</SelectItem>
                      <SelectItem value="Term 3">Term 3</SelectItem>
                    </SelectContent>
                  </Select>
                </div>

                <div className="space-y-2">
                  <Label>Academic Year</Label>
                  <Select value={settings.academicYear} onValueChange={(val) => updateSettings({...settings, academicYear: val})}>
                    <SelectTrigger className="h-11">
                      <SelectValue placeholder="Select academic year..." />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="2024">2024 Academic Year</SelectItem>
                      <SelectItem value="2025">2025 Academic Year</SelectItem>
                      <SelectItem value="2026">2026 Academic Year</SelectItem>
                      <SelectItem value="2027">2027 Academic Year</SelectItem>
                    </SelectContent>
                  </Select>
                </div>

                <div className="space-y-2 sm:col-span-2">
                  <Label>Grading System Framework</Label>
                  <Select value={settings.gradingSystem} onValueChange={(val) => updateSettings({...settings, gradingSystem: val})}>
                    <SelectTrigger className="h-11">
                      <SelectValue placeholder="Select grading framework..." />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="CBC 4-Point (EE, ME, AE, BE)">CBC 4-Point (EE, ME, AE, BE)</SelectItem>
                      <SelectItem value="Percentage (0-100%)">Percentage (0-100%)</SelectItem>
                      <SelectItem value="Letter Grade (A, B, C, D, E)">Letter Grade (A, B, C, D, E)</SelectItem>
                      <SelectItem value="Competency Rubric (Exceeds, Meets, Approaches, Below)">Competency Rubric (Exceeds, Meets, Approaches, Below)</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>

              <div className="flex items-center justify-between p-4 bg-slate-50 rounded-2xl border">
                <div>
                  <h4 className="font-bold text-slate-900">Auto-Lock Past Terms</h4>
                  <p className="text-xs text-muted-foreground mt-0.5">Prevent unauthorized edits to past closed terms.</p>
                </div>
                <Switch checked={settings.autoLockTerms} onCheckedChange={(val) => updateSettings({...settings, autoLockTerms: val})} />
              </div>
            </CardContent>
          </Card>
        </TabsContent>

        {/* 3. RBAC Roles & Permissions Matrix */}
        <TabsContent value="rbac" className="space-y-6">
          <Card className="border-none shadow-sm rounded-3xl bg-white p-6 sm:p-8">
            <CardHeader className="px-0 pt-0 pb-6 border-b">
              <CardTitle className="text-xl font-bold text-slate-900 flex items-center gap-2">
                <Users className="text-indigo-600" size={22} /> RBAC Roles & Granular Permissions Matrix
              </CardTitle>
              <CardDescription>Configure module access permissions across all institutional system roles.</CardDescription>
            </CardHeader>
            <CardContent className="px-0 pt-6 space-y-6">
              <div className="space-y-6">
                {EXACT_RBAC_ROLES.map((roleId, roleIdx) => {
                  const role = SYSTEM_ROLES.find(r => r.id === roleId);
                  if (!role) return null;
                  return (
                    <div key={`${role.id}-${roleIdx}`} className="p-5 bg-slate-50/80 rounded-2xl border space-y-4">
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                        <div>
                          <div className="flex items-center gap-2">
                            <h4 className="font-bold text-slate-900 text-base">{role.name}</h4>
                            <Badge variant="outline" className="font-mono text-xs uppercase">{role.id}</Badge>
                          </div>
                          <p className="text-xs text-muted-foreground mt-0.5">{role.description}</p>
                        </div>
                      </div>
                
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-2">
                        {MODULE_PERMISSIONS.map((mod, modIdx) => {
                          const isAllowed = Boolean(rbacMatrix[role.id]?.[mod.id]);
                          return (
                            <div
                              key={`${role.id}-${mod.id}-${modIdx}`}
                              onClick={() => handlePermissionToggle(role.id, mod.id)}
                              className={`flex items-center justify-between p-3 rounded-xl border cursor-pointer transition-all ${
                                isAllowed
                                  ? 'bg-indigo-50 border-indigo-200 text-indigo-900 shadow-sm'
                                  : 'bg-white border-slate-200 text-slate-400 opacity-60 hover:opacity-100'
                              }`}
                            >
                              <span className="text-xs font-bold truncate">{mod.name}</span>
                              <div className={`w-5 h-5 rounded-md flex items-center justify-center shrink-0 ${isAllowed ? 'bg-indigo-600 text-white' : 'bg-slate-200 text-slate-500'}`}>
                                {isAllowed ? <Check size={12} /> : <X size={12} />}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </div>
            </CardContent>
          </Card>
        </TabsContent>

        {/* 4. Security & Auth */}
        <TabsContent value="security" className="space-y-6">
          {/* Idle Auto-Logout */}
          <Card className="border-none shadow-sm rounded-3xl bg-white p-6 sm:p-8">
            <CardHeader className="px-0 pt-0 pb-6 border-b">
              <CardTitle className="text-xl font-bold text-slate-900 flex items-center gap-2">
                <Shield className="text-indigo-600" size={22} /> Idle Auto-Logout
              </CardTitle>
              <CardDescription>
                Automatically sign the user out and return to the Cover page after a period of inactivity.
              </CardDescription>
            </CardHeader>
            <CardContent className="px-0 pt-6 space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-2">
                  <Label htmlFor="idle-auto-logout">Idle Auto-Logout Timeout</Label>
                  <Select
                    value={[0, 5, 15, 30, 60].includes(settings.idleAutoLogoutMinutes) ? String(settings.idleAutoLogoutMinutes) : 'custom'}
                    onValueChange={(val) => {
                      if (val === 'custom') {
                        const customVal = settings.idleAutoLogoutMinutes === 0 || [0, 5, 15, 30, 60].includes(settings.idleAutoLogoutMinutes) ? 10 : settings.idleAutoLogoutMinutes;
                        const nextSettings = { ...settings, idleAutoLogoutMinutes: customVal };
                        updateSettings(nextSettings);
                        try {
                          localStorage.setItem('munyaka_idle_auto_logout_minutes', String(customVal));
                          localStorage.setItem('munyaka_system_settings', JSON.stringify(nextSettings));
                        } catch {}
                      } else {
                        const num = parseInt(val, 10);
                        const updatedMinutes = isNaN(num) ? 15 : num;
                        const nextSettings = { ...settings, idleAutoLogoutMinutes: updatedMinutes };
                        updateSettings(nextSettings);
                        try {
                          localStorage.setItem('munyaka_idle_auto_logout_minutes', String(updatedMinutes));
                          localStorage.setItem('munyaka_system_settings', JSON.stringify(nextSettings));
                        } catch {}
                      }
                    }}
                  >
                    <SelectTrigger id="idle-auto-logout" className="h-11">
                      <SelectValue placeholder="Select idle timeout..." />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="0">Disabled / Off</SelectItem>
                      <SelectItem value="5">5 minutes</SelectItem>
                      <SelectItem value="15">15 minutes</SelectItem>
                      <SelectItem value="30">30 minutes</SelectItem>
                      <SelectItem value="60">60 minutes</SelectItem>
                      <SelectItem value="custom">Custom minutes…</SelectItem>
                    </SelectContent>
                  </Select>
                </div>

                {!([0, 5, 15, 30, 60].includes(settings.idleAutoLogoutMinutes)) && (
                  <div className="space-y-2">
                    <Label htmlFor="idle-auto-logout-custom">Custom Timeout (minutes)</Label>
                    <Input
                      id="idle-auto-logout-custom"
                      type="number"
                      min={1}
                      max={1440}
                      value={settings.idleAutoLogoutMinutes}
                      onChange={(e) => {
                        const parsed = parseInt(e.target.value, 10);
                        const val = isNaN(parsed) ? 1 : Math.max(1, Math.min(1440, parsed));
                        const nextSettings = { ...settings, idleAutoLogoutMinutes: val };
                        updateSettings(nextSettings);
                        try {
                          localStorage.setItem('munyaka_idle_auto_logout_minutes', String(val));
                          localStorage.setItem('munyaka_system_settings', JSON.stringify(nextSettings));
                        } catch {}
                      }}
                    />
                  </div>
                )}
              </div>

              <p className="text-xs text-muted-foreground">
                {settings.idleAutoLogoutMinutes > 0
                  ? `Signed-in users will be logged out after ${settings.idleAutoLogoutMinutes} minute${settings.idleAutoLogoutMinutes === 1 ? '' : 's'} of inactivity and returned to the Cover page.`
                  : 'Idle auto-logout is disabled — sessions stay signed in until manually logged out.'}
              </p>
            </CardContent>
          </Card>

          <SecurityAuthTab />
        </TabsContent>

        {/* Cloud DB (Firestore) */}
        <TabsContent value="supabase" className="space-y-6">
          <FirestoreSyncTab />
        </TabsContent>

        {/* Login Quote Manager */}
        <TabsContent value="quote" className="space-y-6">
          <AdminQuoteSettings />
        </TabsContent>

        {/* 5. Database & Backups */}
        <TabsContent value="storage" className="space-y-6">
          <Card className="border-none shadow-sm rounded-3xl bg-white p-6 sm:p-8">
            <CardHeader className="px-0 pt-0 pb-6 border-b">
              <CardTitle className="text-xl font-bold text-slate-900 flex items-center gap-2">
                <Database className="text-indigo-600" size={22} /> Database & Backups
              </CardTitle>
              <CardDescription>Permanent storage persistence status, backup creation, and database recovery.</CardDescription>
            </CardHeader>
            <CardContent className="px-0 pt-6 space-y-6">
              <div className="flex items-center justify-between p-4 bg-slate-50 rounded-2xl border">
                <div>
                  <h4 className="font-bold text-slate-900">Cloud Backup & Central Sync</h4>
                  <p className="text-xs text-muted-foreground mt-0.5">Automatically mirror local permanent storage to secure cloud nodes.</p>
                </div>
                <Switch checked={settings.enableCloudSync} onCheckedChange={(val) => updateSettings({...settings, enableCloudSync: val})} />
              </div>

              <div className="flex items-center justify-between p-4 bg-slate-50 rounded-2xl border">
                <div>
                  <h4 className="font-bold text-slate-900">Maintenance Mode</h4>
                  <p className="text-xs text-muted-foreground mt-0.5">Lock system for scheduled database maintenance.</p>
                </div>
                <Switch checked={settings.maintenanceMode} onCheckedChange={(val) => updateSettings({...settings, maintenanceMode: val})} />
              </div>

              <div className="p-4 bg-indigo-50 border border-indigo-200 rounded-2xl flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <Server className="text-indigo-600" size={24} />
                  <div>
                    <h4 className="font-bold text-indigo-900 text-sm">Central Storage Engine Status</h4>
                    <p className="text-xs text-indigo-700">Active storage driver: <span className="font-mono font-bold">IndexedDB + Central Persistent Store</span></p>
                  </div>
                </div>
                <span className="bg-emerald-600 text-white font-bold text-xs px-3 py-1 rounded-full">Healthy</span>
              </div>

              {/* Backup manifest — what a full backup captures right now */}
              <div className="p-4 bg-slate-50 rounded-2xl border space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h4 className="font-bold text-slate-900 text-sm">Full Backup Contents</h4>
                  <div className="flex items-center gap-2">
                    <Badge className="rounded-lg bg-indigo-50 text-indigo-700 font-bold text-[10px] border-none px-2.5 py-0.5">
                      {backupManifest.totalKeys} collections
                    </Badge>
                    <Badge className="rounded-lg bg-emerald-50 text-emerald-700 font-bold text-[10px] border-none px-2.5 py-0.5">
                      {backupManifest.totalRecords.toLocaleString()} records
                    </Badge>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => void refreshBackupManifest()}
                      disabled={isRefreshingManifest}
                      className="h-7 px-2 rounded-lg text-indigo-600 hover:bg-indigo-50 font-bold text-xs gap-1"
                    >
                      {isRefreshingManifest ? (
                        <Loader2 size={12} className="animate-spin" />
                      ) : (
                        <RefreshCw size={12} />
                      )}
                      {isRefreshingManifest ? 'Refreshing...' : 'Refresh'}
                    </Button>
                  </div>
                </div>
                <p className="text-xs text-muted-foreground leading-relaxed">
                  A full backup captures every active store —{' '}
                  <code className="font-mono">learners</code>,{' '}
                  <code className="font-mono">staff</code>,{' '}
                  <code className="font-mono">staff_attendance</code>,{' '}
                  <code className="font-mono">attendance_records</code>,{' '}
                  <code className="font-mono">fees</code>,{' '}
                  <code className="font-mono">transactions</code>,{' '}
                  <code className="font-mono">grades</code>,{' '}
                  <code className="font-mono">learning_areas</code>,{' '}
                  <code className="font-mono">exam_types</code>,{' '}
                  <code className="font-mono">assessment_scores</code>,{' '}
                  <code className="font-mono">assessment_results</code>,{' '}
                  <code className="font-mono">library</code>,{' '}
                  <code className="font-mono">ict_assets</code>,{' '}
                  <code className="font-mono">subscriptions</code>,{' '}
                  <code className="font-mono">settings</code>,{' '}
                  <code className="font-mono">deletedTombstones</code> and{' '}
                  <code className="font-mono">lastSyncedHashes</code> — plus the standalone
                  learners master collection, staff check-ins, timetable, notices/events,{' '}
                  <code className="font-mono">munyaka_central_db</code> and sync metadata
                  (dirty queue, pending sync). It exports{' '}
                  <strong>school data only</strong> — not application source code. Live
                  sessions are never included.
                </p>
                <div className="flex flex-wrap gap-1.5 max-h-36 overflow-y-auto pr-1">
                  {Object.entries(backupManifest.collections)
                    .sort((a, b) => b[1] - a[1])
                    .map(([key, count]) => (
                      <Badge
                        key={key}
                        className="rounded-lg bg-white text-slate-600 font-bold text-[10px] border border-slate-200 px-2 py-0.5"
                      >
                        {key}: {count.toLocaleString()}
                      </Badge>
                    ))}
                </div>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-500">
                  <span>
                    Counts are canonical — mirror keys deduplicated
                    {backupManifest.duplicatesRemoved > 0 && (
                      <> ({backupManifest.duplicatesRemoved.toLocaleString()} duplicate copies removed)</>
                    )}
                    {backupManifest.tombstonedExcluded > 0 && (
                      <>, {backupManifest.tombstonedExcluded.toLocaleString()} tombstoned excluded</>
                    )}
                    .
                  </span>
                  {Object.keys(backupManifest.metadata).length > 0 && (
                    <span>
                      Sync metadata (not records):{' '}
                      {Object.entries(backupManifest.metadata)
                        .map(([key, count]) => `${key}: ${count.toLocaleString()}`)
                        .join(' · ')}
                    </span>
                  )}
                  {manifestRefreshedAt && (
                    <span className="font-semibold text-slate-600">
                      Last refreshed: {manifestRefreshedAt}
                    </span>
                  )}
                </div>
              </div>

              {/* Data Operations */}
              <div className="pt-4 border-t space-y-4">
                <h3 className="text-sm font-bold uppercase tracking-wider text-slate-500">Manual Data Management</h3>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                  {/* Backup Export */}
                  <div className="p-5 border rounded-2xl bg-white shadow-sm flex flex-col justify-between space-y-3">
                    <div>
                      <div className="flex items-center gap-2 text-indigo-600 font-bold mb-1">
                        <Download size={18} /> Export Backup
                      </div>
                      <p className="text-xs text-muted-foreground">Download a complete JSON snapshot of every active store — learners, staff, staff_attendance, attendance_records, fees, transactions, grades, learning_areas, exam_types, assessment_scores, assessment_results, library, ict_assets, subscriptions, settings, deletedTombstones &amp; lastSyncedHashes.</p>
                    </div>
                    <Button
                      variant="outline"
                      className="w-full rounded-xl border-indigo-200 text-indigo-700 hover:bg-indigo-50 font-bold"
                      onClick={() => {
                        try {
                          // exportAllData() already returns the serialized
                          // JSON string — write it verbatim (never
                          // JSON.stringify it again, which double-encodes
                          // the file and makes it unrestorable).
                          const jsonStr = exportAllData();
                          const blob = new Blob([jsonStr], { type: 'application/json' });
                          const url = URL.createObjectURL(blob);
                          const a = document.createElement('a');
                          a.href = url;
                          a.download = `munyaka_system_backup_${new Date().toISOString().slice(0, 10)}.json`;
                          document.body.appendChild(a);
                          a.click();
                          document.body.removeChild(a);
                          URL.revokeObjectURL(url);
                          refreshBackupManifest();
                          showSuccess('Backup exported successfully!');
                        } catch {
                          showError('Failed to generate database backup.');
                        }
                      }}
                    >
                      Backup Now
                    </Button>
                  </div>

                  {/* Restore / Import */}
                  <div className="p-5 border rounded-2xl bg-white shadow-sm flex flex-col justify-between space-y-3">
                    <div>
                      <div className="flex items-center gap-2 text-emerald-600 font-bold mb-1">
                        <Upload size={18} /> Restore Backup
                      </div>
                      <p className="text-xs text-muted-foreground">Restore database state from an existing JSON backup archive — every active store, with anti-wipe guards and tombstone merging.</p>
                    </div>
                    <label className="w-full">
                      <input
                        type="file"
                        accept=".json"
                        className="hidden"
                        onChange={(e) => {
                          const file = e.target.files?.[0];
                          if (!file) return;
                          const reader = new FileReader();
                          reader.onload = (event) => {
                            try {
                              const content = event.target?.result as string;
                              const res = parseAndImportBackup(content);
                              setLastRestore(res);
                              if (res.success) {
                                showSuccess(
                                  `Restored ${res.keysRestored.length} collections successfully! Reloading...`
                                );
                                setTimeout(() => window.location.reload(), 1000);
                              } else if (res.keysRestored.length > 0) {
                                showError(
                                  `Restored ${res.keysRestored.length} collections with errors: ${res.errors.join('; ')}`
                                );
                              } else {
                                showError(res.errors.join('; ') || 'Invalid backup file format.');
                              }
                            } catch {
                              showError('Error reading backup file.');
                            }
                          };
                          reader.readAsText(file);
                          e.target.value = '';
                        }}
                      />
                      <Button asChild variant="outline" className="w-full rounded-xl border-emerald-200 text-emerald-700 hover:bg-emerald-50 font-bold cursor-pointer">
                        <span>Upload & Restore</span>
                      </Button>
                    </label>
                  </div>

                  {/* Copy Live Store JSON */}
                  <div className="p-5 border rounded-2xl bg-white shadow-sm flex flex-col justify-between space-y-3">
                    <div>
                      <div className="flex items-center gap-2 text-slate-600 font-bold mb-1">
                        <Copy size={18} /> Copy Live Store JSON
                      </div>
                      <p className="text-xs text-muted-foreground">Copy the full live backup JSON to the clipboard for quick transfer or inspection.</p>
                    </div>
                    <Button
                      variant="outline"
                      className="w-full rounded-xl border-slate-200 text-slate-700 hover:bg-slate-50 font-bold"
                      onClick={() => void handleCopyLiveStoreJson()}
                    >
                      Copy JSON
                    </Button>
                  </div>

                  {/* Clear Old Logs & Cache */}
                  <div className="p-5 border rounded-2xl bg-white shadow-sm flex flex-col justify-between space-y-3">
                    <div>
                      <div className="flex items-center gap-2 text-amber-600 font-bold mb-1">
                        <Trash2 size={18} /> Clear Old Logs &amp; Cache
                      </div>
                      <p className="text-xs text-muted-foreground">Safely remove temporary log/cache keys to free storage. Core records and sync data are never touched.</p>
                    </div>
                    <Button
                      variant="outline"
                      className="w-full rounded-xl border-amber-200 text-amber-700 hover:bg-amber-50 font-bold"
                      onClick={handleClearOldLogs}
                    >
                      Clear Logs &amp; Cache
                    </Button>
                  </div>
                </div>

                {/* Last restore summary */}
                {lastRestore && (
                  <div
                    className={`p-4 rounded-2xl border space-y-2 ${
                      lastRestore.success
                        ? 'bg-emerald-50 border-emerald-200'
                        : 'bg-rose-50 border-rose-200'
                    }`}
                  >
                    <p className="font-bold text-sm text-slate-900">
                      {lastRestore.success
                        ? `Restore completed — ${lastRestore.keysRestored.length} collections restored`
                        : `Restore finished with errors — ${lastRestore.keysRestored.length} collections restored`}
                    </p>
                    {lastRestore.keysSkippedEmpty.length > 0 && (
                      <p className="text-xs text-amber-700 font-medium">
                        Kept existing local data (empty in backup):{' '}
                        {lastRestore.keysSkippedEmpty.join(', ')}
                      </p>
                    )}
                    {lastRestore.keysSkippedExcluded.length > 0 && (
                      <p className="text-xs text-slate-500 font-medium">
                        Session keys in the file were not restored:{' '}
                        {lastRestore.keysSkippedExcluded.join(', ')}
                      </p>
                    )}
                    {lastRestore.errors.length > 0 && (
                      <p className="text-xs text-rose-600 font-medium">
                        {lastRestore.errors.join('; ')}
                      </p>
                    )}
                  </div>
                )}
              </div>
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>
    </div>
  );
}
