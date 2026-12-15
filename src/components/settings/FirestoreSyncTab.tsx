import React, { useState, useEffect } from 'react';
import { cn } from "@/lib/utils";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Progress } from "@/components/ui/progress";
import { showSuccess, showError, setToastsSuppressed } from "@/utils/toast";
import { Database, Cloud, RefreshCw, CheckCircle2, ShieldCheck, Server, Table as TableIcon, Wallet } from 'lucide-react';
import { db } from '@/config/firebase';
import { getAuth, signInAnonymously } from 'firebase/auth';
import { doc, setDoc, writeBatch, deleteDoc } from 'firebase/firestore';
import { sanitizeDocument as sanitizeDocumentShared, sanitizeForFirestore as sanitizeForFirestoreShared } from '@/utils/firestoreSanitize';
import {
  probeFirestoreConnection,
  firestoreErrorHint,
  resetLocalFirestoreCache,
  countPendingSyncQueueItems,
} from '@/services/firestoreTransport';
import { readGradesAndStreams } from '@/services/gradesStreamsConfig';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ScrollArea } from "@/components/ui/scroll-area";
import { migrateLegacyLearnerIds } from '@/utils/migrateLegacyLearnerIds';
import { HarmonizedLearnerService } from '@/services/harmonizedLearnerService';
import { getCanonicalStaffId, toFlatStaffSchema, deduplicateStaffRecords } from '@/utils/staffCanonicalUtils';
import {
  fingerprintPayload,
  isUnchanged,
  hasSyncedHash,
  recordSyncedHash,
  forgetSyncedHash,
  clearDirty,
  staffSyncKey,
  pendingStaffTombstones,
  markTombstonePurged,
  formatSyncSummary,
  type ModuleSyncSummary,
} from '@/services/incrementalSyncEngine';
import { readStaffTombstones, isTombstonedStaff } from '@/utils/staffTombstones';
import {
  applyLiveSchoolSettings,
  extractLiveSchoolSettings,
  normalizeSettings,
  normalizeSettingsPayload,
  normalizeTermValue,
} from '@/utils/schoolSettings';
import { getActiveSchoolId } from '@/services/granularFirestoreSync';
import {
  TRANSFERRED_ARCHIVE_COLLECTIONS,
  pullAndHydrateTransferredArchive,
} from '@/utils/transferredArchiveCloud';
import { pullCollections, pullCollectionGoverned, getLastPullTimestamp, clearCooldown } from '@/services/centralizedPull';

/**
 * Governed cloud-collection read (centralized pull, strict 5-minute
 * cooldown). Automatic callers (mount effects) pass `force: false` and
 * never re-read within the window; manual buttons (Sync / Refresh /
 * Clear / Pull) pass `force: true`. Returns a QuerySnapshot-shaped
 * shim ({ size, empty, docs[{id,data(),ref}], forEach }) so existing
 * call sites keep working. Quota errors fail silently to an empty
 * result (offline fallback) inside the pull service.
 */
async function readCloudCollection(path: string, force = false) {
  const docs = await pullCollectionGoverned(path, { force });
  const list = docs ?? [];
  const segments = path.split('/').filter(Boolean);
  const shimDocs = list.map((d) => ({
    id: d.id,
    data: () => d.data,
    ref: doc(db, ...([...segments, d.id] as [string, ...string[]])),
  }));
  return {
    size: shimDocs.length,
    empty: shimDocs.length === 0,
    docs: shimDocs,
    forEach: (cb: (d: (typeof shimDocs)[number]) => void) => {
      shimDocs.forEach(cb);
    },
  };
}

/**
 * Returns true when the learners directory is empty across all known localStorage keys.
 * Used to prevent sync modules from creating fallback/default records when there are zero learners.
 */
const hasZeroLearners = (): boolean => {
  const keys = ['munyaka_learners', 'munyaka_learners_v2', 'learners', 'school_learners_data', 'munyaka_app_learners_v1', 'munyaka_learners_directory', 'munyaka_students', 'munyaka_learners_db', 'munyaka_central_db', 'munyaka_master_state'];
  for (const key of keys) {
    const raw = localStorage.getItem(key);
    if (raw) {
      try {
        const parsed = JSON.parse(raw);
        // Unwrap wrapper objects (munyaka_central_db / munyaka_master_state
        // store the roster under .learners/.students/.data).
        const list: any[] = Array.isArray(parsed)
          ? parsed
          : parsed && typeof parsed === 'object'
            ? (Array.isArray(parsed.learners) ? parsed.learners
              : Array.isArray(parsed.students) ? parsed.students
              : Array.isArray(parsed.data) ? parsed.data
              : Array.isArray(parsed.records) ? parsed.records
              : [])
            : [];
        if (list.length > 0) return false;
      } catch {}
    }
  }
  return true;
};

export default function FirestoreSyncTab() {
  const [isSyncing, setIsSyncing] = useState(false);
  const [lastSynced, setLastSynced] = useState<Date | null>(null);
  const [testStatus, setTestStatus] = useState<'idle' | 'testing' | 'success' | 'error'>('idle');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  // Pending unsynced changes count state
  const [pendingCount, setPendingCount] = useState<number>(0);
  const [isFlushingQueue, setIsFlushingQueue] = useState<boolean>(false);

  useEffect(() => {
    const updatePending = () => {
      try {
        const { getPendingMutations } = require('@/services/SyncEngine');
        const mutations = getPendingMutations();
        setPendingCount(mutations.length);
      } catch {
        setPendingCount(0);
      }
    };
    updatePending();
    window.addEventListener('munyaka:pending-mutations-updated', updatePending as any);
    window.addEventListener('munyaka:sync-status-updated', updatePending as any);
    return () => {
      window.removeEventListener('munyaka:pending-mutations-updated', updatePending as any);
      window.removeEventListener('munyaka:sync-status-updated', updatePending as any);
    };
  }, []);

  const handleManualFlushQueue = async () => {
    setIsFlushingQueue(true);
    try {
      const { flushOfflineQueue } = await import('@/services/SyncEngine');
      const res = await flushOfflineQueue();
      showSuccess(`Successfully flushed ${res.successCount} pending offline changes to Firestore!`);
      const { getPendingMutations } = await import('@/services/SyncEngine');
      setPendingCount(getPendingMutations().length);
    } catch (e: any) {
      showError(`Flush failed: ${e?.message || 'Unknown error'}`);
    } finally {
      setIsFlushingQueue(false);
    }
  };

  // ── Safe recovery: reset local Firestore cache / clear pending queue ──
  // For a stalled transport or a poisoned offline mutation blocking all
  // writes. Clears the app-level retry queues + the Firestore IndexedDB
  // cache, then reloads so Firestore re-initializes cleanly. NEVER
  // deletes localStorage school data or any cloud documents — the next
  // Universal Sync re-pushes the local copy.
  const [isResettingCache, setIsResettingCache] = useState<boolean>(false);
  const [pendingQueueCount, setPendingQueueCount] = useState<number>(0);

  useEffect(() => {
    const refresh = () => {
      try {
        setPendingQueueCount(countPendingSyncQueueItems());
      } catch {
        setPendingQueueCount(0);
      }
    };
    refresh();
    window.addEventListener('munyaka:pending-mutations-updated', refresh as any);
    window.addEventListener('storage', refresh as any);
    return () => {
      window.removeEventListener('munyaka:pending-mutations-updated', refresh as any);
      window.removeEventListener('storage', refresh as any);
    };
  }, []);

  const handleResetLocalFirestoreCache = async () => {
    const queued = countPendingSyncQueueItems();
    const confirmed = confirm(
      `Reset the local Firestore cache and clear the pending sync queue?\n\n` +
        `• Clears ${queued} queued offline mutation(s) that may be blocking writes\n` +
        `• Clears the local Firestore cache (IndexedDB) and reloads the app\n` +
        `• Does NOT delete any localStorage school data or cloud records — ` +
        `your workstation data stays intact and the next Universal Sync re-pushes it\n\n` +
        `Use this when every module times out (stalled transport / poisoned queue).`,
    );
    if (!confirmed) return;
    setIsResettingCache(true);
    try {
      const result = await resetLocalFirestoreCache();
      setPendingQueueCount(0);
      setPendingCount(0);
      if (!result.reloaded) {
        showSuccess(
          `Local Firestore cache reset — cleared ${result.clearedQueueItems} queued mutation(s) across ${result.deletedDatabases} cache database(s). Reload the page to reconnect.`,
        );
      }
      // When reloaded, the page refreshes itself — nothing else to do.
    } catch (e: any) {
      console.error('Reset local Firestore cache failed:', e);
      showError(`Cache reset failed: ${e?.message || 'Unknown error'}`);
    } finally {
      setIsResettingCache(false);
    }
  };

  // Set after a universal clear so status refreshes don't resurrect local-only
  // fallback records (e.g. Users) as phantom cloud counts.
  const cloudClearedRef = React.useRef(false);

  // CloudDBSyncCard state - Independent Loading States
  const [isSyncingAllModules, setIsSyncingAllModules] = useState(false);
  const [isClearingAllCloudModules, setIsClearingAllCloudModules] = useState(false);
  const [allModulesStatusMessage, setAllModulesStatusMessage] = useState<string | null>(null);
  const [lastSyncInfo, setLastSyncInfo] = useState<{ count: number; time: string } | null>(null);
  // Centralized pull "Sync Now" state (5-minute cooldown bypass)
  const [isSyncingNow, setIsSyncingNow] = useState(false);
  const [lastPullTime, setLastPullTime] = useState<number>(() => getLastPullTimestamp());

  // ── System Messages log (Universal Sync diagnostics) ────────────────────
  // Every module outcome is recorded here with the module name, the exact
  // Firebase error code + message (or the precise reason it synced 0), and
  // how many local records were found — so a failed module never fails
  // silently again. Persisted to localStorage so the log survives reloads.
  interface SystemMessage {
    id: string;
    at: string;
    module: string;
    level: 'info' | 'success' | 'warning' | 'error';
    localRecords: number;
    syncedRecords: number;
    code?: string;
    message: string;
  }
  const SYSTEM_MESSAGES_KEY = 'munyaka_system_messages';
  const [systemMessages, setSystemMessages] = useState<SystemMessage[]>(() => {
    try {
      const raw = localStorage.getItem(SYSTEM_MESSAGES_KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed.slice(0, 200) : [];
    } catch {
      return [];
    }
  });

  const addSystemMessage = (entry: Omit<SystemMessage, 'id' | 'at'>) => {
    const full: SystemMessage = {
      ...entry,
      id: `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      at: new Date().toISOString(),
    };
    setSystemMessages((prev) => {
      const next = [full, ...prev].slice(0, 200);
      try {
        localStorage.setItem(SYSTEM_MESSAGES_KEY, JSON.stringify(next));
      } catch {
        /* quota — in-memory log still shows */
      }
      return next;
    });
    // Mirror to the shared activity log (Dashboard "Recent Alerts" feed).
    try {
      const raw = localStorage.getItem('munyaka_activity_log');
      const log: any[] = raw ? JSON.parse(raw) : [];
      if (Array.isArray(log)) {
        log.unshift({
          id: full.id,
          type: 'system',
          title: `[Universal Sync] ${full.module}: ${full.message}`,
          timestamp: full.at,
          schoolId: null,
          metadata: {
            module: full.module,
            level: full.level,
            localRecords: full.localRecords,
            syncedRecords: full.syncedRecords,
            code: full.code || null,
          },
        });
        localStorage.setItem('munyaka_activity_log', JSON.stringify(log.slice(0, 500)));
      }
    } catch {
      /* best-effort */
    }
    return full;
  };

  /**
   * ─────────────────────────────────────────────────────────────────────────────
   * SHARED MODULE REGISTRY — single source of truth for cloud sync.
   *
   * Both "Sync All Modules to Firestore" and "Clear All Cloud Modules" iterate
   * over THIS exact list, so the two universal actions always cover the exact
   * same modules consistently. Each entry declares:
   *   - key:            stable module identifier (also used for per-module loading)
   *   - label:          human-readable module name shown in progress + confirmations
   *   - collections:    every Firestore collection path this module writes to
   *                     (top-level and/or school-scoped subcollections)
   *   - localKeys:      localStorage keys holding this module's workstation data
   *   - sync:           the module's dedicated sync function (normalized payloads)
   *                     — when omitted, a generic normalized push from localKeys
   *                     into `collections` is used instead.
   *
   * Protected system/school/license/tenant config collections are NEVER part of
   * this registry and are excluded from any universal wipe (see
   * PROTECTED_COLLECTIONS below).
   * ─────────────────────────────────────────────────────────────────────────────
   */
  interface SyncModuleEntry {
    key: string;
    label: string;
    collections: string[];
    localKeys: string[];
    sync?: () => Promise<number>;
  }

  const PROTECTED_COLLECTIONS = [
    'schools',
    'school_settings',
    'system_config',
    'system_settings',
    'subscriptions',
    'lan_server_config',
    'tenants_campuses',
  ];

  const isProtectedCollection = (path: string): boolean => {
    const root = path.split('/')[0];
    return PROTECTED_COLLECTIONS.includes(root);
  };

  /**
   * Core tenant/school identity documents inside the 'settings' collection.
   * Universal clear (and the Settings card's own clear) must preserve these so
   * the school identity/tenant config survives a cloud wipe.
   */
  const PROTECTED_SETTINGS_DOC_IDS = [
    'school_profile',
    'munyaka_school_profile',
    'munyaka_system_settings',
    'munyaka_system_settings_v3',
    'system_settings',
    'security_auth_settings',
    'school_settings',
    'tenant_config',
    'school_identity',
    'munyaka_rbac_matrix',
    'munyaka_security_settings',
    'munyaka_app_theme',
    'munyaka_idle_auto_logout_minutes',
    'munyaka_active_term',
    'munyaka_term_locked',
    'login_quote',
    // Single-document settings blob (universal sync engine) — the
    // canonical settings document; must survive cloud clears.
    'general',
  ];

  const isProtectedSettingsDoc = (docId: string): boolean =>
    PROTECTED_SETTINGS_DOC_IDS.includes(docId.toLowerCase());

  const MODULE_REGISTRY: SyncModuleEntry[] = [
    {
      key: 'learners',
      label: 'Learners',
      collections: ['learners'],
      localKeys: ['munyaka_learners', 'munyaka_learners_v2', 'munyaka_learners_directory', 'learners', 'school_students', 'munyaka_students', 'students', 'school_learners_data', 'munyaka_app_learners_v1', 'munyaka_learners_db', 'munyaka_master_learners', 'munyaka_central_db', 'munyaka_master_state', 'cached_learners'],
      sync: async () => (await handleSyncToCloud()) || 0,
    },
    {
      key: 'assessmentMarks',
      label: 'Assessment Marks',
      collections: ['schools/munyaka-primary-js/marks', 'marks', 'assessment_marks'],
      localKeys: ['munyaka_assessment_scores', 'munyaka_marks_records', 'assessment_marks_data', 'assessment_marks', 'marks', 'munyaka_marks', 'marked_student_submissions', 'student_submissions', 'munyaka_assessments', 'munyaka_completed_assessments'],
      sync: async () => { const a = await handleSyncAssessmentMarks(); const b = await handleSyncMarksToCloud(); return (a || 0) + (b || 0); },
    },
    {
      key: 'library',
      label: 'Library & E-Resources',
      collections: ['library_records', 'library'],
      localKeys: ['munyaka_library_inventory', 'munyaka_library_books', 'library_inventory', 'library_books', 'munyaka_library_circulation', 'munyaka_library_loans', 'munyaka_library_allocations', 'munyaka_book_allocations', 'munyaka_library_eresources', 'munyaka_study_materials', 'school_library_inventory_v1', 'school_library_logs_v1', 'textbook_inventory', 'munyaka_library_borrowings'],
      sync: async () => (await handleSyncLibraryToCloud()) || 0,
    },
    {
      key: 'scienceLab',
      label: 'Science Lab',
      collections: ['science_lab'],
      localKeys: ['munyaka_science_lab_inventory', 'munyaka_science_lab'],
      // No dedicated sync fn — generic normalized push from localKeys.
    },
    {
      key: 'fees',
      label: 'Fees',
      collections: ['fees', 'finance'],
      localKeys: ['munyaka_fees_records', 'munyaka_fees', 'munyaka_payments', 'munyaka_fee_transactions', 'fee_records', 'payments', 'munyaka_fees_finance', 'munyaka_transactions', 'munyaka_fee_payments_db', 'munyaka_student_fees', 'munyaka_payment_records', 'munyaka_fee_structures', 'munyaka_fee_structures_db'],
      sync: async () => (await syncFeesToCloud()) || 0,
    },
    {
      key: 'staff',
      label: 'Staff Registry',
      collections: ['staff'],
      localKeys: ['munyaka_staff', 'staff_registry', 'staff', 'teachers', 'employees', 'munyaka_staff_directory', 'munyaka_staff_db', 'munyaka_staff_v2', 'munyaka_staff_registry', 'munyaka_staff_master_v2', 'munyaka_master_staff_list', 'munyaka_staff_backup', 'staff_list', 'munyaka_staff_prereg'],
      sync: async () => (await syncStaffToCloud()) || 0,
    },
    {
      key: 'users',
      label: 'User Management & Auth',
      collections: ['users'],
      localKeys: ['munyaka_staff', 'munyaka_staff_registry', 'staff_registry', 'staff_list', 'munyaka_user_accounts', 'munyaka_users', 'munyaka_staff_directory', 'munyaka_staff_db', 'munyaka_staff_master_v2', 'munyaka_master_staff_list'],
      sync: async () => (await handleSyncUsers()) || 0,
    },
    {
      key: 'gamesHub',
      label: 'Games Hub',
      collections: ['games_hub', 'games'],
      localKeys: ['munyaka_games_v1', 'munyaka:games:meta'],
      sync: async () => (await handleSyncGamesHub()) || 0,
    },
    {
      key: 'examCreator',
      label: 'Exam Creator',
      collections: ['exam_creator_records'],
      localKeys: ['all_set_exams', 'assessments', 'question_bank', 'munyaka_exams', 'exams'],
      sync: async () => (await syncExamsToCloud()) || 0,
    },
    {
      key: 'ictLab',
      label: 'ICT Lab',
      collections: ['ict_lab_records', 'ict_lab'],
      localKeys: ['munyaka_ict_lab', 'ict_hardware_inventory', 'munyaka_lab_accessories', 'ict_accessories', 'munyaka_ict_maintenance', 'ict_maintenance_logs', 'munyaka_station_allocations', 'ict_student_stations', 'munyaka_ict_assets', 'munyaka_ict_logs', 'munyaka_lab_reservations', 'munyaka_system_devices', 'munyaka_system_users'],
      sync: async () => (await syncIctLabToCloud()) || 0,
    },
    {
      key: 'grades',
      label: 'Grades',
      collections: ['grades'],
      localKeys: ['munyaka_grades', 'grades'],
      sync: async () => (await handleSyncGrades()) || 0,
    },
    {
      key: 'streams',
      label: 'Streams',
      collections: ['streams'],
      localKeys: ['configured_streams'],
      sync: async () => (await handleSyncStreams()) || 0,
    },
    {
      key: 'attendance',
      label: 'Attendance',
      collections: ['attendance_records'],
      localKeys: ['munyaka_attendance', 'attendance_records', 'student_attendance', 'attendance', 'daily_roll_call', 'munyaka_attendance_records', 'roll_call_records', 'munyaka_roll_call', 'school_attendance_v1', 'roll_call', 'munyaka_teacher_checkins', 'munyaka_staff_checkins', 'school_attendance_logs'],
      sync: async () => (await handleSyncAttendance()) || 0,
    },
    {
      key: 'reportCards',
      label: 'Report Cards',
      collections: ['report_cards'],
      localKeys: ['munyaka_report_cards', 'report_cards', 'term_reports', 'student_reports', 'reportCards'],
      sync: async () => (await syncReportCardsToCloud()) || 0,
    },
    {
      key: 'eventsNotices',
      label: 'Events & Notices',
      collections: ['events_notices'],
      localKeys: ['munyaka_events_v2', 'munyaka_events', 'munyaka_notices', 'munyaka_notices_v2', 'munyaka_notices_board'],
      sync: async () => (await handleSyncEventsNotices()) || 0,
    },
    {
      key: 'posters',
      label: 'Noticeboard & Advertisement Corner',
      collections: ['schools/munyaka-primary-js/posters'],
      localKeys: ['munyaka_posters'],
      // No dedicated sync fn — generic normalized push from localKeys
      // (delta-only via lastSyncedHashes, firestoreSanitize, even-segment
      // school-scoped path schools/{schoolId}/posters/{posterId}).
    },
    {
      key: 'timetable',
      label: 'Timetable',
      collections: ['timetables'],
      localKeys: ['school-timetable-data', 'munyaka_timetable', 'munyaka_timetable_allocations'],
      sync: async () => (await handleSyncTimetables()) || 0,
    },
    {
      key: 'examTypes',
      label: 'Exam Types',
      collections: ['exam_types'],
      localKeys: ['munyaka_exam_types', 'exam_types', 'examTypes'],
      sync: async () => (await syncExamTypesToCloud()) || 0,
    },
    {
      key: 'communications',
      label: 'Communications',
      collections: ['communications'],
      localKeys: ['munyaka_communications', 'communications', 'announcements', 'broadcasts'],
      sync: async () => (await syncCommunicationToCloud()) || 0,
    },
    {
      key: 'learningAreas',
      label: 'Learning Areas',
      collections: ['learning_areas'],
      localKeys: ['munyaka_flat_learning_areas_v2', 'munyaka_learning_areas', 'learning_areas', 'cbc_learning_areas', 'munyaka_cbc_learning_area_clusters'],
      sync: async () => (await syncLearningAreasToCloud()) || 0,
    },
    {
      key: 'store',
      label: 'Store & Inventory',
      collections: ['store_records', 'store'],
      localKeys: ['munyaka_store', 'store_inventory', 'munyaka_stationery', 'stationery', 'munyaka_consumables', 'consumables', 'munyaka_equipment', 'equipment', 'munyaka_store_items', 'munyaka_inventory', 'munyaka_asset_logs'],
      sync: async () => (await syncStoreToCloud()) || 0,
    },
    {
      key: 'inventoryAssets',
      label: 'Inventory & Assets',
      collections: ['inventory_assets', 'assets'],
      localKeys: ['munyaka_inventory', 'munyaka_asset_logs'],
      // No dedicated sync fn — generic normalized push from localKeys.
    },
    {
      key: 'canteen',
      label: 'Canteen',
      collections: ['canteen_records', 'canteen'],
      localKeys: ['munyaka_canteen', 'canteen_records', 'munyaka_cafeteria', 'cafeteria_records'],
      // No dedicated sync fn — generic normalized push from localKeys.
    },
    {
      key: 'visitors',
      label: 'Visitors (Security Gate)',
      collections: ['visitors', 'visitor_logs'],
      localKeys: ['munyaka_visitors', 'visitor_logs', 'security_visitor_logs'],
      // No dedicated sync fn — generic normalized push from localKeys.
    },
    {
      key: 'discipline',
      label: 'Discipline',
      collections: ['discipline_records', 'discipline'],
      localKeys: ['munyaka_discipline', 'discipline_records', 'munyaka_behavior_records', 'behavior_records'],
      // No dedicated sync fn — generic normalized push from localKeys.
    },
    {
      key: 'promote',
      label: 'Promote Learners',
      collections: ['learner_promotions'],
      localKeys: ['munyaka_promotions', 'promotion_history', 'promotion_logs', 'learner_promotions'],
      sync: async () => (await handleSyncPromoteLearners()) || 0,
    },
    {
      key: 'settings',
      label: 'Settings',
      collections: ['settings'],
      localKeys: ['munyaka_system_settings', 'munyaka_system_settings_v3', 'munyaka_settings', 'school_profile', 'munyaka_school_profile', 'security_auth_settings', 'system_settings', 'munyaka_rbac_matrix', 'munyaka_security_settings', 'munyaka_app_theme', 'munyaka_idle_auto_logout_minutes', 'munyaka_active_term', 'munyaka_term_locked'],
      sync: async () => (await handleSyncSettings()) || 0,
    },
    {
      key: 'transferredArchive',
      label: 'Transferred Archive',
      collections: ['transferred_learners', 'transfer_archive'],
      localKeys: ['munyaka_transferred_archive', 'munyaka_transferred_learners'],
      sync: async () => (await handleSyncTransferredArchiveToCloud()) || 0,
    },
  ];

  /** Firestore hard limit is 500 writes/batch; stay safely under it. */
  const CLEAR_BATCH_SIZE = 450;

  /**
   * ── Universal Sync performance constants ────────────────────────────────
   * SYNC_BATCH_SIZE: ops per WriteBatch commit during a push. 250 keeps
   *   each commit small enough to complete quickly on unstable
   *   connections (a stalled 400-op commit blocks the whole module) and
   *   leaves headroom under Firestore's 500-op limit for modules that
   *   mirror each record to two collections (e.g. Transferred Archive,
   *   Assessment Marks) — those callers pass a halved size so the TOTAL
   *   ops per commit still stay ≤ 250.
   * SYNC_MODULE_CONCURRENCY: how many of the 27 modules push at once.
   *   4 balances speed against Firestore quota / browser connection
   *   limits; a failing module never blocks the others.
   * SYNC_MODULE_TIMEOUT_MS: per-module watchdog. A module that hangs
   *   (e.g. a stalled network read) is abandoned after this long so the
   *   run always reaches Module 27 instead of freezing at Module 0.
   * SYNC_COMMIT_TIMEOUT_MS: per-batch commit watchdog. A single stalled
   *   batch.commit() fails fast (and is retried once) instead of eating
   *   the whole 120s module budget.
   */
  const SYNC_BATCH_SIZE = 250;
  const SYNC_MODULE_CONCURRENCY = 4;
  const SYNC_MODULE_TIMEOUT_MS = 120_000;
  const SYNC_COMMIT_TIMEOUT_MS = 30_000;

  /**
   * Commit records to Firestore in chunked WriteBatches of at most
   * `batchSize` operations. `writeOp` receives the batch and the record
   * index; it may add MORE than one op per record (mirrored collections),
   * so callers that mirror must pass a proportionally smaller batchSize.
   * Empty input is a no-op — an empty module never touches Firestore and
   * can therefore never wipe existing cloud data.
   */
  const commitInBatches = async (
    total: number,
    batchSize: number,
    writeOp: (batch: ReturnType<typeof writeBatch>, index: number) => void,
    onProgress?: (committed: number) => void,
  ): Promise<void> => {
    if (total <= 0) return;
    const size = Math.max(1, Math.min(batchSize, SYNC_BATCH_SIZE));
    for (let start = 0; start < total; start += size) {
      const end = Math.min(start + size, total);
      // Build the chunk once so a retry replays the exact same ops.
      const buildBatch = () => {
        const batch = writeBatch(db);
        for (let i = start; i < end; i++) writeOp(batch, i);
        return batch;
      };
      try {
        await withModuleTimeout(buildBatch().commit(), `batch ${start + 1}-${end}`, SYNC_COMMIT_TIMEOUT_MS);
      } catch (firstErr) {
        // One retry with a fresh batch — a transient transport hiccup
        // (or a single stalled commit) must not fail the whole module.
        // If the retry also fails, the error propagates with its exact
        // Firebase code so the module summary shows the real reason.
        console.warn(`[UniversalSync] Batch ${start + 1}-${end} failed (${(firstErr as any)?.code || firstErr}) — retrying once.`);
        await withModuleTimeout(buildBatch().commit(), `batch ${start + 1}-${end} (retry)`, SYNC_COMMIT_TIMEOUT_MS);
      }
      onProgress?.(end);
      // Yield to the event loop between commits so the progress bar
      // repaints and the tab stays responsive on large learner pushes.
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  };

  /**
   * Run `task` but abandon it after `timeoutMs` so one hung module can
   * never stall the whole 27-module run. The underlying promise is left
   * to settle on its own (Firestore writes are idempotent merges).
   */
  const withModuleTimeout = async <T,>(task: Promise<T>, label: string, timeoutMs = SYNC_MODULE_TIMEOUT_MS): Promise<T> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        const err: any = new Error(`${label} timed out after ${Math.round(timeoutMs / 1000)}s — continuing with remaining modules.`);
        err.code = 'deadline-exceeded';
        reject(err);
      }, timeoutMs);
    });
    try {
      return await Promise.race([task, timeout]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  };

  /**
   * Run module sync tasks with controlled concurrency (SYNC_MODULE_
   * CONCURRENCY at a time). Each task's failure is captured in its own
   * result slot — one failing module never stalls or aborts the run.
   * `onModuleDone` fires the moment a module settles so the progress
   * bar ("Module X of 27") advances smoothly instead of jumping.
   */
  const runModulesConcurrently = async <T,>(
    tasks: Array<() => Promise<T>>,
    onModuleDone?: (completed: number, result: PromiseSettledResult<T>) => void,
  ): Promise<Array<PromiseSettledResult<T>>> => {
    const results: Array<PromiseSettledResult<T>> = new Array(tasks.length);
    let nextIndex = 0;
    let completed = 0;
    const worker = async () => {
      while (nextIndex < tasks.length) {
        const i = nextIndex++;
        try {
          const value = await tasks[i]();
          results[i] = { status: 'fulfilled', value };
          onModuleDone?.(++completed, results[i]);
        } catch (reason) {
          results[i] = { status: 'rejected', reason };
          onModuleDone?.(++completed, results[i]);
        }
      }
    };
    const workers = Array.from({ length: Math.min(SYNC_MODULE_CONCURRENCY, tasks.length) }, () => worker());
    await Promise.all(workers);
    return results;
  };

  /**
   * Deep-sanitizes any payload before it is written to Firestore.
   *
   * Delegates to the shared `@/utils/firestoreSanitize` implementation so
   * EVERY write path in the app applies identical rules: `undefined` /
   * functions / symbols stripped, non-finite numbers → `null`, arrays
   * nested directly inside arrays wrapped as `{ items: [...] }` (never
   * JSON-stringified away), invalid field keys sanitized, oversized
   * strings/documents truncated to Firestore's 1 MiB limit. A single
   * invalid mutation must never poison Firestore's offline write queue.
   */
  const sanitizeForFirestore = (value: any): any => sanitizeForFirestoreShared(value);

  /** Sanitizes a whole document payload and guarantees a plain object result. */
  const sanitizeDocument = (payload: Record<string, any>): Record<string, any> =>
    sanitizeDocumentShared(payload, 'document');

  /**
   * Generic normalized push used for registry modules without a dedicated sync
   * function: reads every localKeys array, normalizes each record (stable doc
   * id + syncedAt/source stamps), and writes it to the module's primary
   * collection in chunks of <= 450 ops. Returns the number of records pushed.
   */
  const syncGenericModuleToCloud = async (mod: SyncModuleEntry): Promise<number> => {
    const primaryCollection = mod.collections[0];
    if (!primaryCollection || isProtectedCollection(primaryCollection)) return 0;

    const records: { docId: string; item: any }[] = [];
    const seen = new Set<string>();
    for (const key of mod.localKeys) {
      try {
        const raw = localStorage.getItem(key);
        if (!raw) continue;
        const parsed = JSON.parse(raw);
        // Unwrap wrapper objects ({learners:[...]}, {data:[...]}, …) and
        // object maps ({id: record, …}) so records stored in either shape
        // are pushed instead of being silently skipped.
        const list: any[] = Array.isArray(parsed)
          ? parsed
          : parsed && typeof parsed === 'object'
            ? (Array.isArray(parsed.learners) ? parsed.learners
              : Array.isArray(parsed.students) ? parsed.students
              : Array.isArray(parsed.data) ? parsed.data
              : Array.isArray(parsed.records) ? parsed.records
              : Object.entries(parsed)
                  .filter(([, v]) => v && typeof v === 'object' && !Array.isArray(v))
                  .map(([k, v]: [string, any]) => ({ id: k, ...v })))
            : [];
        list.forEach((item: any, idx: number) => {
          if (!item || typeof item !== 'object') return;
          const docId = String(item.id || item.admNo || item.admissionNumber || item.admission_number || item.staffId || item.email || `${mod.key}_${idx}`).trim();
          if (!docId || seen.has(docId)) return;
          seen.add(docId);
          records.push({ docId, item });
        });
      } catch {}
    }

    // 0 local records → skip entirely (never touch the cloud collection,
    // so an empty workstation can never wipe existing cloud data).
    if (records.length === 0) return 0;

    // ── Incremental: fingerprint each record and push ONLY new/modified
    // ones. Unchanged records (fingerprint matches `lastSyncedHashes`)
    // are skipped — never re-uploaded, never duplicated. Hashes are
    // recorded only after the batch commits are confirmed.
    const summary: ModuleSyncSummary = { added: 0, updated: 0, unchangedSkipped: 0, deleted: 0 };
    const toPush: Array<{ key: string; docId: string; payload: Record<string, any>; hash: string; isNew: boolean }> = [];
    for (const { docId, item } of records) {
      const payload = {
        ...item,
        syncedAt: new Date().toISOString(),
        source: 'Cloud DB Sync',
      };
      const key = `${primaryCollection}/${docId}`;
      const { hash } = fingerprintPayload(payload);
      if (isUnchanged(key, hash)) {
        summary.unchangedSkipped++;
        clearDirty(key);
        continue;
      }
      toPush.push({ key, docId, payload, hash, isNew: !hasSyncedHash(key) });
    }

    await commitInBatches(toPush.length, SYNC_BATCH_SIZE, (batch, i) => {
      const { docId, payload } = toPush[i];
      batch.set(doc(db, primaryCollection, docId), sanitizeDocument(payload), { merge: true });
    });
    for (const rec of toPush) {
      recordSyncedHash(rec.key, rec.hash);
      clearDirty(rec.key);
      if (rec.isNew) summary.added++;
      else summary.updated++;
    }

    // Surface the incremental outcome in System Messages (the runner's
    // per-module toast is suppressed during Sync All; this log line is
    // the durable record of what was pushed vs skipped).
    addSystemMessage({
      module: mod.label,
      level: 'success',
      localRecords: records.length,
      syncedRecords: summary.added + summary.updated,
      message: formatSyncSummary(mod.label, summary),
    });

    return summary.added + summary.updated;
  };

  /**
   * Safely deletes every document in one collection path using chunked
   * writeBatch deletes (<= 450 ops per batch). Supports top-level collections
   * and school-scoped subcollections. Returns the number of docs deleted.
   */
  const deleteAllInCollectionPath = async (path: string, preserveDocIds?: string[]): Promise<number> => {
    // Manual clear action — governed pull with force (fresh read).
    const snap = await readCloudCollection(path, true);
    const preserve = new Set((preserveDocIds || []).map((id) => id.toLowerCase()));
    const docs = snap.docs.filter((d) => !preserve.has(d.id.toLowerCase()));
    for (let i = 0; i < docs.length; i += CLEAR_BATCH_SIZE) {
      const batch = writeBatch(db);
      docs.slice(i, i + CLEAR_BATCH_SIZE).forEach((d) => batch.delete(d.ref));
      await batch.commit();
    }
    return docs.length;
  };

  const handleClearAllCloudModules = async () => {
    const totalModules = MODULE_REGISTRY.length;
    const moduleList = MODULE_REGISTRY.map((m) => m.label).join(', ');
    if (!confirm(`⚠️ Are you sure you want to delete ALL cloud records across ALL ${totalModules} synced modules from Firestore?\n\nThis clears every module in the shared sync registry (${moduleList}).\n\nProtected system/school/license collections are excluded, and core tenant/school identity records in Settings are preserved. Local workstation data will NOT be deleted.`)) return;
    setIsClearingAllCloudModules(true);
    setAllModulesStatusMessage('Clearing all cloud collections from Firestore...');
    setSyncProgressState('clear', 0, 'Initializing...', 'Preparing to clear all cloud collections', 0, totalModules);
    try {
      let totalDeleted = 0;
      for (let i = 0; i < MODULE_REGISTRY.length; i++) {
        const mod = MODULE_REGISTRY[i];
        setAllModulesStatusMessage(`Clearing ${mod.label} from Firestore...`);
        setSyncProgressState('clear', Math.round((i / totalModules) * 100), mod.label, `Clearing ${mod.label} (${mod.collections.join(', ')})...`, i, totalModules);

        let moduleDeleted = 0;
        for (const colPath of mod.collections) {
          if (isProtectedCollection(colPath)) continue;
          try {
            const preserveIds = colPath === 'settings' ? PROTECTED_SETTINGS_DOC_IDS : undefined;
            moduleDeleted += await deleteAllInCollectionPath(colPath, preserveIds);
          } catch (e) {
            console.warn(`Clear All: failed to clear '${colPath}' for ${mod.label}:`, e);
          }
        }
        totalDeleted += moduleDeleted;

        setSyncProgressState('clear', Math.round(((i + 1) / totalModules) * 100), mod.label, `${mod.label} cleared (${moduleDeleted} removed, ${totalDeleted} total)`, i + 1, totalModules);
      }

      setSyncProgressState('clear', 100, 'Complete', `Cleared ${totalDeleted} total cloud records`, totalModules, totalModules);
      showSuccess(`Successfully cleared ${totalDeleted} total cloud records across all ${totalModules} modules!`);
      setAllModulesStatusMessage(`Successfully cleared ${totalDeleted} cloud records from Firestore.`);
      setLastSyncInfo(null);
      cloudClearedRef.current = true;
      // Instant badge/preview reset for every module card, then a full refetch
      // so the Firestore Cloud Collections Status counts match the cloud.
      resetAllCloudBadges();
      await refreshAllCloudCounters(true);
    } catch (e: any) {
      console.error('Error clearing all cloud modules:', e);
      showError('Failed to clear all cloud modules: ' + e.message);
      setAllModulesStatusMessage('Clear all modules failed: ' + (e.message || 'Unknown error'));
    } finally {
      setIsClearingAllCloudModules(false);
      setSyncProgressState('clear', 0, '', '', 0, 0);
    }
  };

  /**
   * Count local records for a registry module WITHOUT writing anything.
   * Used by the pre-flight empty-module skip: a module with 0 local
   * records is skipped entirely so it can never wipe its cloud
   * collection (and never burns a 120s watchdog slot). Grades/Streams
   * read the shared `readGradesAndStreams()` config (canonical
   * `configured_streams` / `munyaka_grades` keys) so their counts match
   * what their dedicated sync functions actually push.
   */
  const countLocalModuleRecords = (mod: SyncModuleEntry): number => {
    try {
      if (mod.key === 'grades') return readGradesAndStreams().grades.length;
      if (mod.key === 'streams') return readGradesAndStreams().streams.length;
      // Games Hub stats live under `munyaka:games:*` keys (gameStats.ts).
      if (mod.key === 'gamesHub') {
        let n = 0;
        try {
          for (let i = 0; i < localStorage.length; i++) {
            const k = localStorage.key(i);
            if (k && k.startsWith('munyaka:games:')) n++;
          }
        } catch {}
        if (n > 0) return n;
      }
      // Learners: use the canonical merged roster (covers wrapper objects
      // like munyaka_central_db / munyaka_master_state that a plain
      // array-only scan would miss).
      if (mod.key === 'learners') return gatherAllLocalLearners().length;
      let total = 0;
      const seen = new Set<string>();
      for (const key of mod.localKeys) {
        try {
          const raw = localStorage.getItem(key);
          if (!raw) continue;
          const parsed = JSON.parse(raw);
          // Unwrap wrapper objects ({learners:[...]}, {data:[...]}, …) so
          // records stored inside munyaka_central_db-style envelopes are
          // counted instead of being treated as a single opaque object.
          const list: any[] | null = Array.isArray(parsed)
            ? parsed
            : parsed && typeof parsed === 'object'
              ? (Array.isArray(parsed.learners) ? parsed.learners
                : Array.isArray(parsed.students) ? parsed.students
                : Array.isArray(parsed.data) ? parsed.data
                : Array.isArray(parsed.records) ? parsed.records
                : null)
              : null;
          if (list) {
            list.forEach((item: any, idx: number) => {
              if (!item || typeof item !== 'object') return;
              const docId = String(item.id || item.admNo || item.admissionNumber || item.admission_number || item.staffId || item.email || `${mod.key}_${idx}`).trim();
              if (!docId || seen.has(docId)) return;
              seen.add(docId);
              total++;
            });
          } else if (parsed && typeof parsed === 'object') {
            // Object-shaped local data (e.g. timetable per-grade map,
            // assessment-scores matrix): count non-empty entries so the
            // module is not wrongly skipped.
            total += Object.values(parsed).filter((v) => v != null && !(Array.isArray(v) && v.length === 0)).length;
          }
        } catch {}
      }
      return total;
    } catch {
      return 0;
    }
  };

  /**
   * Pre-flight Firestore diagnostic (two stages, fail-fast):
   *  1. Direct REST fetch (8s, SDK bypassed) — reports the exact HTTP
   *     status/reason (403 rules, 404 bad project/database, network
   *     unreachable) instead of a generic "transport is stalled".
   *  2. Only if REST succeeds (200): the SDK write probe (15s) writes +
   *     reads back a tiny `_sync_ping` doc.
   * Returns true only when both stages pass; on failure it sets the
   * status message (exact code/status + hint) and returns false so the
   * caller aborts fast instead of letting 27 modules hang for 120s each.
   */
  const runSyncPreflight = async (): Promise<boolean> => {
    setAllModulesStatusMessage('Checking Firestore connection (direct REST diagnostic, 8s)…');
    setSyncProgressState('sync', 0, 'Checking connection…', 'Running direct REST diagnostic against firestore.googleapis.com…', 0, MODULE_REGISTRY.length);
    const probe = await probeFirestoreConnection();
    if (probe.ok) {
      console.log(`[UniversalSync] Pre-flight diagnostic OK in ${probe.latencyMs}ms (REST HTTP ${probe.httpStatus ?? 200}, SDK write+read OK).`);
      return true;
    }
    const hint = firestoreErrorHint(probe.code);
    const stageLabel = probe.stage === 'rest' ? 'REST diagnostic' : 'SDK write probe';
    const message = `Firestore connection check failed at ${stageLabel} (${probe.code}): ${probe.message} ${hint}`;
    console.error('[UniversalSync] Pre-flight diagnostic failed:', probe.stage, probe.code, probe.httpStatus, probe.message);
    addSystemMessage({
      module: `Firestore Connection (${stageLabel})`,
      level: 'error',
      localRecords: 0,
      syncedRecords: 0,
      code: probe.code,
      message: `${probe.message} ${hint}`,
    });
    setAllModulesStatusMessage(message);
    setSyncProgressState('sync', 0, 'Connection check failed', message, 0, MODULE_REGISTRY.length);
    // Unsuppress first — the runners suppress per-module toasts for the
    // whole run, and this pre-flight failure must still reach the user.
    setToastsSuppressed(false);
    showError(`Firestore connection check failed (${probe.code}). ${hint}`);
    return false;
  };

  /**
   * Manual "Sync Now" — bypasses the 5-minute cooldown and pulls fresh
   * cloud data via the centralized pull service (getDocs/getDoc).
   * This is the staff-facing way to get fresh cloud data on demand
   * without continuous onSnapshot listeners burning the read budget.
   */
  const handleSyncNow = async () => {
    if (isSyncingNow) return;
    setIsSyncingNow(true);
    try {
      clearCooldown();
      const schoolId = getActiveSchoolId();
      const collections = [
        `schools/${schoolId}/learners`,
        `schools/${schoolId}/staff`,
        `schools/${schoolId}/marks`,
        `schools/${schoolId}/attendance`,
        `schools/${schoolId}/fees`,
        `schools/${schoolId}/settings`,
        `schools/${schoolId}/exam_types`,
        `schools/${schoolId}/library`,
        `schools/${schoolId}/timetables`,
        `schools/${schoolId}/posters`,
      ];
      let totalDocs = 0;
      await pullCollections(collections, {
        force: true,
        onCollection: (_path, docs) => {
          if (docs) totalDocs += docs.length;
        },
      });
      setLastPullTime(getLastPullTimestamp());
      showSuccess(`Sync Now complete — pulled ${totalDocs} document(s) from Firestore.`);
    } catch (err: any) {
      showError(`Sync Now failed: ${err?.message || 'Unknown error'}`);
    } finally {
      setIsSyncingNow(false);
    }
  };

  const handleSyncAllModulesToFirestore = async () => {
    setIsSyncingAllModules(true);
    setAllModulesStatusMessage('Reading offline local storage modules...');
    const totalModules = MODULE_REGISTRY.length;
    setSyncProgressState('sync', 0, 'Initializing...', 'Reading offline local storage modules...', 0, totalModules);

    let totalRecordsSynced = 0;
    const failedModules: string[] = [];
    // Suppress per-module toasts/alerts for the whole run — the runner
    // shows ONE summary at the end. (Blocking alert() calls inside
    // individual module syncs were a key reason the run appeared frozen
    // at "Module 0 of 27" while pushing Learners.)
    setToastsSuppressed(true);

    try {
      // ── Pre-flight: 5s Firestore health/write probe ──────────────────
      // If the transport is stalled or rules reject writes, fail fast
      // with the exact Firebase error code instead of letting all 27
      // modules hang for 120s each.
      if (!(await runSyncPreflight())) {
        return;
      }

      // ── Fast-path: skip modules with 0 local records ─────────────────
      // An empty module never touches Firestore (cannot wipe cloud data)
      // and never consumes a watchdog slot. Every skip is logged to
      // System Messages with the exact keys that were checked, so a
      // "0 records" outcome is always explainable.
      const localCounts = new Map<string, number>();
      MODULE_REGISTRY.forEach((mod) => localCounts.set(mod.key, countLocalModuleRecords(mod)));
      const activeModules = MODULE_REGISTRY.filter((mod) => (localCounts.get(mod.key) || 0) > 0);
      const skippedCount = totalModules - activeModules.length;
      MODULE_REGISTRY.filter((m) => !activeModules.includes(m)).forEach((m) => {
        addSystemMessage({
          module: m.label,
          level: 'warning',
          localRecords: 0,
          syncedRecords: 0,
          message: `Skipped — 0 local records found in keys [${m.localKeys.join(', ')}]. Cloud collection untouched.`,
        });
      });
      if (activeModules.length === 0) {
        setAllModulesStatusMessage('No local records found in any module — nothing to sync (cloud data untouched). See System Messages below for the keys checked per module.');
        setSyncProgressState('sync', 100, 'Complete', 'No local records to sync', totalModules, totalModules);
        setToastsSuppressed(false);
        showSuccess('No local records to sync — cloud data untouched.');
        return;
      }
      setAllModulesStatusMessage(`Pushing ${activeModules.length} non-empty module(s) to Firestore (${skippedCount} empty skipped)…`);
      // Run up to SYNC_MODULE_CONCURRENCY modules at a time. Progress
      // advances the instant ANY module settles, so the bar moves
      // smoothly and a single slow/failing module never stalls the run.
      const tasks = activeModules.map((mod) => async (): Promise<number> => {
        const run = mod.sync ? mod.sync() : syncGenericModuleToCloud(mod);
        return (await withModuleTimeout(run, mod.label)) || 0;
      });

      const results = await runModulesConcurrently<number>(tasks, (completed, result) => {
        // NOTE: with concurrency, `completed` is a COUNT of settled
        // modules, not the index of the module that just finished — so
        // derive the label from the settled result itself, never from
        // MODULE_REGISTRY[completed - 1].
        const label =
          result.status === 'fulfilled'
            ? `${result.value || 0} records`
            : String((result.reason as any)?.message || result.reason || 'failed');
        if (result.status === 'fulfilled') {
          totalRecordsSynced += result.value || 0;
        } else {
          console.error('Sync All: module sync error:', result.reason);
        }
        // NOTE: per-module System Messages entries are written once,
        // authoritatively, from the settled results below (the callback
        // only drives the live progress bar).
        const pct = Math.round((completed / Math.max(1, activeModules.length)) * 100);
        setSyncProgressState(
          'sync',
          pct,
          result.status === 'fulfilled' ? 'Syncing…' : 'Module failed',
          result.status === 'fulfilled'
            ? `${label} synced (${totalRecordsSynced} records total)`
            : `${label} — continuing with remaining modules`,
          completed,
          totalModules,
        );
        setAllModulesStatusMessage(
          result.status === 'fulfilled'
            ? `Pushing records to Firestore... (${completed} of ${totalModules} modules done)`
            : `A module failed (${label}) — continuing with remaining modules (${completed} of ${totalModules} done)`,
        );
      });

      // Authoritative recount from settled results (callbacks only drive
      // the live progress bar; this guarantees exact totals + failures).
      // Every module outcome is logged to System Messages with its exact
      // error code/message and local record count — nothing fails silently.
      totalRecordsSynced = results.reduce(
        (sum, r) => sum + (r.status === 'fulfilled' ? r.value || 0 : 0),
        0,
      );
      results.forEach((r, i) => {
        const mod = activeModules[i];
        const localCount = localCounts.get(mod.key) || 0;
        if (r.status === 'rejected') {
          failedModules.push(mod.label);
          const err: any = r.reason;
          const code = String(err?.code || 'unknown').replace(/^firestore\//, '');
          const message = String(err?.message || err || 'Unknown error');
          addSystemMessage({
            module: mod.label,
            level: 'error',
            localRecords: localCount,
            syncedRecords: 0,
            code,
            message: `FAILED (${code}): ${message} — ${localCount} local record(s) found in [${mod.localKeys.join(', ')}]. ${firestoreErrorHint(code)}`,
          });
        } else {
          const synced = r.value || 0;
          if (synced === 0 && localCount > 0) {
            // Incremental sync: 0 pushed usually means every record was
            // already in sync (fingerprints matched) — a success, not a
            // warning. The module's own System Message (written by the
            // generic handler) carries the exact added/updated/skipped
            // breakdown; this line only fires when a dedicated handler
            // returned 0 without logging one.
            addSystemMessage({
              module: mod.label,
              level: 'success',
              localRecords: localCount,
              syncedRecords: 0,
              message: `Up to date — ${localCount} local record(s) already synced (0 new/changed pushed). Cloud collection untouched.`,
            });
          } else {
            addSystemMessage({
              module: mod.label,
              level: 'success',
              localRecords: localCount,
              syncedRecords: synced,
              message: `Synced ${synced} record(s) to Firestore (${mod.collections.join(', ')}).`,
            });
          }
        }
      });

      setSyncProgressState('sync', 100, 'Complete', `Synced ${totalRecordsSynced} records across all modules`, totalModules, totalModules);
      setLastSyncInfo({
        count: totalRecordsSynced,
        time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      });
      setAllModulesStatusMessage(
        failedModules.length > 0
          ? `Sync complete with warnings — ${failedModules.length} module(s) failed: ${failedModules.join(', ')}. Exact reasons are listed in System Messages below.`
          : `Sync complete! All ${totalModules} modules pushed to Firestore.`
      );
      setToastsSuppressed(false);
      if (failedModules.length > 0) {
        showError(`Sync finished with warnings — ${failedModules.length} module(s) failed: ${failedModules.join(', ')}.`);
      } else {
        showSuccess(`Successfully synchronized all ${totalModules} modules to Firestore!`);
      }
      cloudClearedRef.current = false;
      await refreshAllCloudCounters(true);
    } catch (err: any) {
      console.error('Firestore sync error:', err);
      addSystemMessage({
        module: 'Universal Sync (runner)',
        level: 'error',
        localRecords: 0,
        syncedRecords: totalRecordsSynced,
        code: String(err?.code || 'unknown').replace(/^firestore\//, ''),
        message: `Runner failed: ${String(err?.message || err || 'Unknown error')}`,
      });
      setAllModulesStatusMessage('Sync failed. Please check internet connectivity or Firestore rules. Exact reason is in System Messages below.');
      setToastsSuppressed(false);
      showError('Firestore universal batch sync failed');
    } finally {
      setToastsSuppressed(false);
      setIsSyncingAllModules(false);
      setSyncProgressState('sync', 0, '', '', 0, 0);
    }
  };

  // Cloud counts state
  const [cloudLearnersCount, setCloudLearnersCount] = useState(0);
  const [cloudAssessmentCount, setCloudAssessmentCount] = useState(0);
  const [cloudGradesCount, setCloudGradesCount] = useState(0);
  const [cloudStreamsCount, setCloudStreamsCount] = useState(0);
  const [cloudAttendanceCount, setCloudAttendanceCount] = useState(0);
  const [cloudFeesCount, setCloudFeesCount] = useState(0);

  const [cloudLearnersList, setCloudLearnersList] = useState<any[]>([]);
  const [cloudGradesList, setCloudGradesList] = useState<any[]>([]);
  const [cloudStreamsList, setCloudStreamsList] = useState<any[]>([]);
  const [cloudAttendanceList, setCloudAttendanceList] = useState<any[]>([]);
  const [cloudFeesList, setCloudFeesList] = useState<any[]>([]);
  const [cloudLibraryList, setCloudLibraryList] = useState<any[]>([]);
  const [cloudLibraryCount, setCloudLibraryCount] = useState(0);

  // Filter out circulation logs or non-book items from the library book/e-resource preview
  const validCloudLibraryList = cloudLibraryList.filter(item => {
    const isLog = item.collection_source === 'borrowing_log' || item.type === 'borrowing_log' || item.borrowerName || item.bookTitle || (item.status && (item.status === 'borrowed' || item.status === 'returned'));
    const isMalformedLogDoc = item.id && (item.id.startsWith('loan-') || item.id.includes('9780143127741') || item.isbn === '9780143127741');
    return !isLog && !isMalformedLogDoc;
  });

  const handleClearCloudLibrary = async () => {
    if (!confirm(`Are you sure you want to delete all ${validCloudLibraryList.length} cloud library records from Firestore?`)) return;
    try {
      const { deleteEntity } = await import('@/services/cascadeDelete');
      const snap = await readCloudCollection('library_records', true);
      let deleted = 0;
      for (const d of snap.docs) {
        // Unified cascading delete: tombstone + local scrub + queued
        // 4-segment Firestore delete + hash cleanup per record.
        await deleteEntity('library_records', d.id, { record: d.data(), includeTopLevel: true });
        deleted++;
      }
      showSuccess(`Successfully cleared ${deleted} library record(s) from Firestore.`);
      setCloudLibraryList([]);
      setCloudLibraryCount(0);
      handleTestCloudTables(true);
    } catch (e: any) {
      console.error("Error clearing cloud library records:", e);
      showError("Failed to clear cloud library records: " + e.message);
    }
  };

  // Per-module clearing state: only the module currently being cleared shows a busy indicator.
  const [clearingModule, setClearingModule] = useState<string | null>(null);

  /**
   * Safely clears a single module's Firestore collection using chunked writeBatch
   * deletes (400 docs per batch, safely under Firestore's 500-write limit).
   * Supports top-level collections and school-scoped subcollections
   * (e.g. "schools/munyaka-primary-js/marks"). Local workstation data is never touched.
   */
  const handleClearCloudCollection = async (
    collectionName: string,
    displayName: string,
    count: number,
    resetListFn?: () => void,
    resetCountFn?: (n: number) => void,
    moduleKey?: string,
    extraCollectionName?: string
  ) => {
    const key = moduleKey || collectionName;
    if (clearingModule) return;
    if (!confirm(`⚠️ Are you sure you want to delete all ${count} cloud ${displayName} document(s) from the '${collectionName}' Firestore collection?\n\nThis only clears the cloud copy for ${displayName}. Local workstation data will NOT be deleted.`)) return;
    setClearingModule(key);
    try {
      const { writeBatch } = await import('firebase/firestore');
      const deleteAllInCollection = async (path: string): Promise<number> => {
        const snap = await readCloudCollection(path, true);
        const docs = snap.docs;
        const BATCH_SIZE = 400;
        for (let i = 0; i < docs.length; i += BATCH_SIZE) {
          const batch = writeBatch(db);
          docs.slice(i, i + BATCH_SIZE).forEach((d) => batch.delete(d.ref));
          await batch.commit();
        }
        return docs.length;
      };
      let deleted = await deleteAllInCollection(collectionName);
      if (extraCollectionName) {
        try {
          deleted += await deleteAllInCollection(extraCollectionName);
        } catch {}
      }
      showSuccess(`Successfully cleared ${deleted} ${displayName} record(s) from Firestore.`);
      // Instant badge/preview reset — no need to wait for a full re-fetch.
      if (resetListFn) resetListFn();
      if (resetCountFn) resetCountFn(0);
      handleTestCloudTables(true);
    } catch (e: any) {
      console.error(`Error clearing cloud ${displayName}:`, e);
      showError(`Failed to clear cloud ${displayName}: ` + e.message);
    } finally {
      setClearingModule(null);
    }
  };

  /**
   * Standard "Clear Cloud [Module]" button shown beside each module's sync button.
   * Disabled automatically when the module's cloud record count is 0, and shows a
   * busy spinner only while that specific module is being cleared.
   */
  const ClearCloudButton = ({
    moduleKey,
    label,
    collectionName,
    displayName,
    count,
    onResetList,
    onResetCount,
    className,
    extraCollectionName,
  }: {
    moduleKey: string;
    label: string;
    collectionName: string;
    displayName: string;
    count: number;
    onResetList?: () => void;
    onResetCount?: (n: number) => void;
    className?: string;
    extraCollectionName?: string;
  }) => {
    const isClearing = clearingModule === moduleKey;
    return (
      <Button
        type="button"
        variant="destructive"
        onClick={() => handleClearCloudCollection(collectionName, displayName, count, onResetList, onResetCount, moduleKey, extraCollectionName)}
        disabled={count === 0 || isClearing || clearingModule !== null}
        className={cn(
          "py-3 px-6 bg-red-600 hover:bg-red-700 text-white rounded-lg font-medium disabled:opacity-50 flex items-center justify-center gap-2",
          className
        )}
      >
        {isClearing ? <RefreshCw className="w-5 h-5 animate-spin" /> : <span aria-hidden="true">🗑️</span>}
        {isClearing ? `Clearing ${displayName}...` : label}
      </Button>
    );
  };

  const [isSyncingGrades, setIsSyncingGrades] = useState(false);
  const [isSyncingStreams, setIsSyncingStreams] = useState(false);
  const [isSyncingAttendance, setIsSyncingAttendance] = useState(false);
  const [isCheckingCollections, setIsCheckingCollections] = useState(false);

  // Removed duplicate useEffect for localCount

  const [isSyncingAssessments, setIsSyncingAssessments] = useState(false);
  const [cloudAssessmentMarks, setCloudAssessmentMarks] = useState<any[]>([]);

  // State for marks & assessments sync
  const [marksCount, setMarksCount] = useState<number>(0);
  const [isSyncingMarks, setIsSyncingMarks] = useState<boolean>(false);
  const [cloudMarksList, setCloudMarksList] = useState<any[]>([]);
  const [cloudMarksCount, setCloudMarksCount] = useState(0);

  const [isSyncingFees, setIsSyncingFees] = useState(false);

  const [isSyncingLibrary, setIsSyncingLibrary] = useState(false);

  const [isSyncingExams, setIsSyncingExams] = useState(false);
  const [cloudExamsCount, setCloudExamsCount] = useState(0);
  const [cloudExamsList, setCloudExamsList] = useState<any[]>([]);

  const [isSyncingIctLab, setIsSyncingIctLab] = useState(false);
  const [cloudIctLabCount, setCloudIctLabCount] = useState(0);
  const [cloudIctLabList, setCloudIctLabList] = useState<any[]>([]);

  const [isSyncingStore, setIsSyncingStore] = useState(false);
  const [cloudStoreCount, setCloudStoreCount] = useState(0);
  const [cloudStoreList, setCloudStoreList] = useState<any[]>([]);

  const [isSyncingStaff, setIsSyncingStaff] = useState(false);
  const [cloudStaffCount, setCloudStaffCount] = useState(0);
  const [cloudStaffList, setCloudStaffList] = useState<any[]>([]);

  const [isSyncingReportCards, setIsSyncingReportCards] = useState(false);
  const [cloudReportCardsCount, setCloudReportCardsCount] = useState(0);
  const [cloudReportCardsList, setCloudReportCardsList] = useState<any[]>([]);

  // Learning Areas Cloud Sync state
  const [isSyncingLearningAreas, setIsSyncingLearningAreas] = useState(false);
  const [cloudLearningAreasCount, setCloudLearningAreasCount] = useState(0);
  const [cloudLearningAreasList, setCloudLearningAreasList] = useState<any[]>([]);

  // Exam Types Cloud Sync state
  const [isSyncingExamTypes, setIsSyncingExamTypes] = useState(false);
  const [cloudExamTypesCount, setCloudExamTypesCount] = useState(0);
  const [cloudExamTypesList, setCloudExamTypesList] = useState<any[]>([]);

  // Communication Cloud Sync state
  const [isSyncingCommunication, setIsSyncingCommunication] = useState(false);
  const [cloudCommunicationCount, setCloudCommunicationCount] = useState(0);
  const [cloudCommunicationList, setCloudCommunicationList] = useState<any[]>([]);

  // Events & Notices Cloud Sync state
  const [isSyncingEventsNotices, setIsSyncingEventsNotices] = useState(false);
  const [cloudEventsNoticesCount, setCloudEventsNoticesCount] = useState(0);
  const [cloudEventsNoticesList, setCloudEventsNoticesList] = useState<any[]>([]);

  // Timetable Cloud Sync state
  const [isSyncingTimetables, setIsSyncingTimetables] = useState(false);
  const [cloudTimetablesCount, setCloudTimetablesCount] = useState(0);
  const [cloudTimetablesList, setCloudTimetablesList] = useState<any[]>([]);

  // Promote Learners Cloud Sync state
  const [isSyncingPromote, setIsSyncingPromote] = useState(false);
  const [isClearingPromote, setIsClearingPromote] = useState(false);
  const [cloudPromoteCount, setCloudPromoteCount] = useState(0);
  const [cloudPromoteList, setCloudPromoteList] = useState<any[]>([]);

  // Settings Cloud Sync state
  const [isSyncingSettings, setIsSyncingSettings] = useState(false);
  const [isClearingSettings, setIsClearingSettings] = useState(false);
  const [cloudSettingsCount, setCloudSettingsCount] = useState(0);
  const [cloudSettingsList, setCloudSettingsList] = useState<any[]>([]);

  // Transferred Archive Cloud Sync state
  const [isSyncingArchive, setIsSyncingArchive] = useState(false);
  const [isClearingArchive, setIsClearingArchive] = useState(false);
  const [cloudArchiveCount, setCloudArchiveCount] = useState(0);
  const [cloudArchiveList, setCloudArchiveList] = useState<any[]>([]);

  // Function to fetch marks records from cloud (governed pull;
  // manual refreshes pass force, mount-time loads respect cooldown)
  const fetchCloudMarks = async (force = false) => {
    try {
      // 1. Fetch from schools/munyaka-primary-js/marks
      const snap1 = await readCloudCollection("schools/munyaka-primary-js/marks", force);
      const list: any[] = [];
      snap1.forEach(docSnap => {
        list.push({ id: docSnap.id, ...(docSnap.data() as any) });
      });

      // 2. Also check top-level marks collection if exists
      try {
        const snap2 = await readCloudCollection("marks", force);
        snap2.forEach(docSnap => {
          if (!list.some(item => item.id === docSnap.id)) {
            list.push({ id: docSnap.id, ...(docSnap.data() as any) });
          }
        });
      } catch {}

      setCloudMarksCount(list.length);
      setMarksCount(list.length);
      setCloudMarksList(list);
    } catch (e) {
      console.error("Error fetching cloud marks:", e);
    }
  };

  useEffect(() => {
    fetchCloudMarks();
  }, []);

  const handleSyncMarksToCloud = async (): Promise<number> => {
    setIsSyncingMarks(true);
    try {
      // Collect every marks document first, then commit in chunked
      // WriteBatches (<= SYNC_BATCH_SIZE ops). The previous single
      // unbounded batch exceeded Firestore's 500-op limit on large
      // schools and stalled the Universal Sync run.
      const pending: Array<{ docId: string; payload: Record<string, any> }> = [];

      // 1. Gather all assessment score matrices from localStorage keys
      const storedScores = localStorage.getItem("munyaka_assessment_scores");
      if (storedScores) {
        const parsedMaster = JSON.parse(storedScores);
        if (parsedMaster && typeof parsedMaster === "object") {
          for (const [key, matrix] of Object.entries(parsedMaster)) {
            pending.push({
              docId: key,
              payload: sanitizeDocument({
                id: key,
                marksMatrix: matrix,
                updatedAt: new Date().toISOString()
              }),
            });
          }
        }
      }

      // 2. Also scan for any assessment keys in localStorage (e.g., year_term_grade_subject_examType or munyaka_assessment_)
      for (let i = 0; i < localStorage.length; i++) {
        const keyName = localStorage.key(i);
        if (keyName && (keyName.includes("Term ") || keyName.includes("Assessment") || keyName.includes("Exam") || keyName.includes("munyaka_assessment") || keyName.includes("munyaka_teacher_input"))) {
          const rawVal = localStorage.getItem(keyName);
          if (rawVal) {
            try {
              const parsed = JSON.parse(rawVal);
              if (parsed && typeof parsed === "object" && Object.keys(parsed).length > 0) {
                pending.push({
                  docId: keyName,
                  payload: sanitizeDocument({
                    id: keyName,
                    marksMatrix: parsed,
                    updatedAt: new Date().toISOString()
                  }),
                });
              }
            } catch {}
          }
        }
      }

      // 3. Also scan assessment_marks collection keys or submission keys
      const assessmentMarksSources = [
        'marked_student_submissions',
        'munyaka_marks_records',
        'assessment_marks_data',
        'assessment_marks',
        'marks',
        'munyaka_assessment_scores',
        'munyaka_marks',
        'student_submissions',
        'munyaka_assessments',
        'munyaka_completed_assessments'
      ];
      for (const src of assessmentMarksSources) {
        const raw = localStorage.getItem(src);
        if (raw) {
          try {
            const parsed = JSON.parse(raw);
            if (Array.isArray(parsed) && parsed.length > 0) {
              parsed.forEach((m: any, idx: number) => {
                const adm = String(m.admissionNumber || m.admission_number || m.learnerId || `adm_${idx}`).trim();
                const subj = String(m.learningArea || m.learning_area || m.subject || 'General').trim();
                const docId = `${adm}_${subj}`.toLowerCase().replace(/[^a-z0-9_]/g, '_');
                pending.push({
                  docId,
                  payload: sanitizeDocument({
                    ...m,
                    id: docId,
                    updatedAt: new Date().toISOString()
                  }),
                });
              });
            }
          } catch {}
        }
      }

      // ── Incremental: fingerprint each pending mark payload and push
      // ONLY new/modified ones (fingerprint excludes `updatedAt`).
      const marksSummary: ModuleSyncSummary = { added: 0, updated: 0, unchangedSkipped: 0, deleted: 0 };
      const marksToPush: Array<{ key: string; docId: string; payload: Record<string, any>; hash: string; isNew: boolean }> = [];
      for (const { docId, payload } of pending) {
        const key = `schools/munyaka-primary-js/marks/${docId}`;
        const { hash } = fingerprintPayload(payload);
        if (isUnchanged(key, hash)) {
          marksSummary.unchangedSkipped++;
          clearDirty(key);
          continue;
        }
        marksToPush.push({ key, docId, payload, hash, isNew: !hasSyncedHash(key) });
      }

      await commitInBatches(marksToPush.length, SYNC_BATCH_SIZE, (batch, i) => {
        const { docId, payload } = marksToPush[i];
        batch.set(doc(db, "schools", "munyaka-primary-js", "marks", docId), payload, { merge: true });
      });
      for (const rec of marksToPush) {
        recordSyncedHash(rec.key, rec.hash);
        clearDirty(rec.key);
        if (rec.isNew) marksSummary.added++;
        else marksSummary.updated++;
      }
      const count = marksSummary.added + marksSummary.updated;

      await fetchCloudMarks(true);
      setIsSyncingMarks(false);
      showSuccess(formatSyncSummary('Assessment Marks', marksSummary));
      return count;
    } catch (e: any) {
      setIsSyncingMarks(false);
      const errMsg = e?.message || String(e);
      console.error("Firestore sync marks error:", e);
      showError(`Failed to sync marks to cloud: ${errMsg}`);
    }
  };

  // Local timetable schedules count (per grade)
  const localTimetablesCount = (() => {
    try {
      const raw = localStorage.getItem('school-timetable-data') || localStorage.getItem('munyaka_timetable') || '{}';
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        return Object.keys(parsed).filter((k) => parsed[k] && Array.isArray(parsed[k].timeSlots)).length;
      }
    } catch { /* ignore */ }
    return 0;
  })();

  const handleSyncEventsNotices = async (): Promise<number> => {
    if (isSyncingEventsNotices) return;
    setIsSyncingEventsNotices(true);
    try {
      const { syncEventsNoticesToCloud } = await import('@/services/SyncEngine');
      const res = await syncEventsNoticesToCloud();
      if (!res.success) {
        throw new Error(res.error || 'Events & Notices sync failed');
      }
      setCloudEventsNoticesCount(res.count);
      setLastSynced(new Date());
      const snap = await readCloudCollection('events_notices', true);
      setCloudEventsNoticesList(snap.docs.map(d => ({ id: d.id, ...d.data() })));
      showSuccess(`Successfully synchronized ${res.count} Events & Notices records to 'events_notices' Firestore collection!`);
      return res.count;
    } catch (err: any) {
      console.error('Events & Notices Firestore sync error:', err);
      showError(`Events & Notices Sync Error: ${err?.message || 'Unknown error'}`);
    } finally {
      setIsSyncingEventsNotices(false);
    }
  };

  const handleSyncTimetables = async (): Promise<number> => {
    if (isSyncingTimetables) return;
    setIsSyncingTimetables(true);
    try {
      const { syncTimetablesToCloud } = await import('@/services/SyncEngine');
      const res = await syncTimetablesToCloud();
      if (!res.success) {
        throw new Error(res.error || 'Timetable sync failed');
      }
      setCloudTimetablesCount(res.count);
      setLastSynced(new Date());
      const snap = await readCloudCollection('timetables', true);
      setCloudTimetablesList(snap.docs.map(d => ({ id: d.id, ...d.data() })));
      showSuccess(`Successfully synchronized ${res.count} Timetable schedules to 'timetables' Firestore collection!`);
      return res.count;
    } catch (err: any) {
      console.error('Timetable Firestore sync error:', err);
      showError(`Timetable Sync Error: ${err?.message || 'Unknown error'}`);
    } finally {
      setIsSyncingTimetables(false);
    }
  };

  // Promote Learners Cloud Sync — pushes promotion logs (munyaka_promotions) and
  // promoted/graduated learner records to the 'learner_promotions' Firestore collection.
  async function handleSyncPromoteLearners(): Promise<number> {
    if (isSyncingPromote) return;
    setIsSyncingPromote(true);
    try {
      const recordsToSync: any[] = [];
      const seen = new Set<string>();

      // 1. Promotion logs / class transition history from local storage
      const promotionSources = ['munyaka_promotions', 'promotion_history', 'promotion_logs', 'learner_promotions'];
      for (const key of promotionSources) {
        try {
          const raw = localStorage.getItem(key);
          if (!raw) continue;
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed)) {
            parsed.forEach((rec: any, idx: number) => {
              if (!rec || typeof rec !== 'object') return;
              const docId = String(rec.id || rec.promotionId || `promotion_${idx + 1}`).trim();
              if (!docId || seen.has(docId)) return;
              seen.add(docId);
              recordsToSync.push({
                ...rec,
                id: docId,
                recordType: 'promotion_log',
                syncedAt: new Date().toISOString(),
              });
            });
          }
        } catch {}
      }

      // 2. Promoted / graduated learner records (class transition history)
      gatherAllLocalLearners().forEach((l: any, idx: number) => {
        if (!l) return;
        const status = String(l.status || '').trim();
        const isGraduated = status.toLowerCase() === 'graduated';
        const hasPromotionStamp = Boolean(l.promotedAt || l.promotionDate || l.promotedToGrade || l.academicYear);
        if (!isGraduated && !hasPromotionStamp) return;
        const adm = String(l.admissionNumber || l.admission_number || l.admNo || l.id || `learner_${idx + 1}`).trim();
        const docId = `promoted_${adm}`.toLowerCase().replace(/\s+/g, '_').replace(/[^a-z0-9_.-]/g, '_');
        if (seen.has(docId)) return;
        seen.add(docId);
        recordsToSync.push({
          id: docId,
          recordType: 'promoted_learner',
          admission_number: adm,
          learner_name: String(l.name || l.fullName || l.studentName || l.learnerName || [l.firstName, l.lastName].filter(Boolean).join(' ') || '').trim(),
          from_grade: String(l.previousGrade || l.fromGrade || '').trim(),
          to_grade: String(l.grade || l.gradeLevel || l.currentGrade || '').trim(),
          stream: String(l.stream || l.classStream || '').trim(),
          status: isGraduated ? 'Graduated' : (status || 'Promoted'),
          academic_year: String(l.academicYear || l.year || l.enrollmentYear || '').trim(),
          promoted_at: String(l.promotedAt || l.promotionDate || l.updatedAt || '').trim(),
          syncedAt: new Date().toISOString(),
        });
      });

      if (recordsToSync.length === 0) {
        showError('No promotion logs or promoted/graduated learner records found to sync.');
        return;
      }

      // ── Incremental: push only new/modified promotion records.
      const promoteSummary: ModuleSyncSummary = { added: 0, updated: 0, unchangedSkipped: 0, deleted: 0 };
      const promoteToPush: Array<{ key: string; id: string; payload: Record<string, any>; hash: string; isNew: boolean }> = [];
      for (const record of recordsToSync) {
        const key = `learner_promotions/${record.id}`;
        const { hash } = fingerprintPayload(record);
        if (isUnchanged(key, hash)) {
          promoteSummary.unchangedSkipped++;
          clearDirty(key);
          continue;
        }
        promoteToPush.push({ key, id: record.id, payload: record, hash, isNew: !hasSyncedHash(key) });
      }

      await commitInBatches(promoteToPush.length, SYNC_BATCH_SIZE, (batch, i) => {
        const { id, payload } = promoteToPush[i];
        batch.set(doc(db, 'learner_promotions', id), sanitizeDocument(payload), { merge: true });
      });
      for (const rec of promoteToPush) {
        recordSyncedHash(rec.key, rec.hash);
        clearDirty(rec.key);
        if (rec.isNew) promoteSummary.added++;
        else promoteSummary.updated++;
      }

      setLastSynced(new Date());
      showSuccess(formatSyncSummary('Promote Learners', promoteSummary));
      return promoteSummary.added + promoteSummary.updated;
      await handleTestCloudTables();
    } catch (err: any) {
      console.error('Promote Learners Firestore sync error:', err);
      showError(`Promote Learners Sync Error: ${err?.message || 'Unknown error'}`);
    } finally {
      setIsSyncingPromote(false);
    }
  }

  const handleClearPromoteLearners = async () => {
    if (isClearingPromote) return;
    if (!confirm(`⚠️ Are you sure you want to delete all ${cloudPromoteCount} cloud promotion record(s) from the 'learner_promotions' Firestore collection?\n\nThis only clears the cloud copy of promotion logs and promoted/graduated records. Local workstation data will NOT be deleted.`)) return;
    setIsClearingPromote(true);
    try {
      const deleted = await deleteAllInCollectionPath('learner_promotions');
      showSuccess(`Successfully cleared ${deleted} cloud promotion record(s) from Firestore.`);
      setCloudPromoteList([]);
      setCloudPromoteCount(0);
      await refreshAllCloudCounters(true);
    } catch (err: any) {
      console.error('Error clearing cloud promotion records:', err);
      showError(`Failed to clear cloud promotion records: ${err?.message || 'Unknown error'}`);
    } finally {
      setIsClearingPromote(false);
    }
  };

  // Settings Cloud Sync — pushes school system settings/preferences from local
  // storage to the single school-scoped document
  // `schools/{schoolId}/settings/general` (the same document the realtime
  // universal sync engine writes). Settings previously synced as one
  // document per local key / per field, which queued stuck items such as
  // `settings/updated_at` and `settings/logoUrl` in the Sync Queue modal;
  // the whole normalized blob now syncs as ONE document, and the
  // incremental fingerprint excludes volatile fields (`updated_at`,
  // `updatedAt`, `syncedAt`, …) so timestamp-only refreshes are skipped.
  async function handleSyncSettings(): Promise<number> {
    if (isSyncingSettings) return;
    setIsSyncingSettings(true);
    try {
      const schoolId = getActiveSchoolId();
      const settingsSources = ['munyaka_system_settings', 'munyaka_system_settings_v3', 'munyaka_settings', 'school_profile', 'munyaka_school_profile', 'security_auth_settings', 'system_settings'];
      const merged: Record<string, any> = {};
      for (const key of settingsSources) {
        try {
          const raw = localStorage.getItem(key);
          if (!raw) continue;
          const parsed = JSON.parse(raw);
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && Object.keys(parsed).length > 0) {
            // Flatten nested per-field wrapper objects to primitive
            // strings before pushing — never persist `[object Object]`
            // shapes to Firestore.
            const flat = normalizeSettings(parsed);
            const cleaned: Record<string, any> = { ...parsed };
            for (const fieldKey of Object.keys(cleaned)) {
              if (cleaned[fieldKey] !== null && typeof cleaned[fieldKey] === 'object') {
                delete cleaned[fieldKey];
              }
            }
            Object.assign(merged, cleaned, flat);
          }
        } catch {}
      }

      if (Object.keys(merged).length === 0) {
        showError('No school settings/preferences found to sync.');
        return;
      }

      // ── Incremental: push only when the blob actually changed.
      // `fingerprintPayload` excludes volatile fields (`updated_at`,
      // `updatedAt`, `syncedAt`, …) from the hash, so a timestamp-only
      // refresh is reported as unchanged and never re-pushes.
      const settingsSummary: ModuleSyncSummary = { added: 0, updated: 0, unchangedSkipped: 0, deleted: 0 };
      const payload: Record<string, any> = {
        ...normalizeSettingsPayload(merged),
        id: 'general',
        recordType: 'settings',
        syncedAt: new Date().toISOString(),
      };
      const key = `settings/general`;
      const { hash } = fingerprintPayload(payload);
      if (isUnchanged(key, hash)) {
        settingsSummary.unchangedSkipped++;
        clearDirty(key);
        setLastSynced(new Date());
        showSuccess(formatSyncSummary('Settings', settingsSummary));
        return 0;
      }
      const isNew = !hasSyncedHash(key);
      await commitInBatches(1, SYNC_BATCH_SIZE, (batch) => {
        batch.set(
          doc(db, 'schools', schoolId, 'settings', 'general'),
          sanitizeDocument(payload),
          { merge: true },
        );
      });
      recordSyncedHash(key, hash);
      clearDirty(key);
      if (isNew) settingsSummary.added++;
      else settingsSummary.updated++;

      setLastSynced(new Date());
      showSuccess(formatSyncSummary('Settings', settingsSummary));
      return settingsSummary.added + settingsSummary.updated;
    } catch (err: any) {
      console.error('Settings Firestore sync error:', err);
      showError(`Settings Sync Error: ${err?.message || 'Unknown error'}`);
    } finally {
      setIsSyncingSettings(false);
    }
  }

  const handleClearSettings = async () => {
    if (isClearingSettings) return;
    if (!confirm(`⚠️ Are you sure you want to delete all ${cloudSettingsCount} cloud settings record(s) from the 'settings' Firestore collection?\n\nThis only clears the cloud copy of school settings/preferences. Core tenant/school identity records are preserved. Local workstation data will NOT be deleted.`)) return;
    setIsClearingSettings(true);
    try {
      const deleted = await deleteAllInCollectionPath('settings', PROTECTED_SETTINGS_DOC_IDS);
      showSuccess(`Successfully cleared ${deleted} cloud settings record(s) from Firestore.`);
      const preserved = cloudSettingsList.filter((s: any) => isProtectedSettingsDoc(String(s.id || '')));
      setCloudSettingsList(preserved);
      setCloudSettingsCount(preserved.length);
      await refreshAllCloudCounters(true);
    } catch (err: any) {
      console.error('Error clearing cloud settings records:', err);
      showError(`Failed to clear cloud settings records: ${err?.message || 'Unknown error'}`);
    } finally {
      setIsClearingSettings(false);
    }
  };

  // Transferred Archive Cloud Sync — pushes transferred learner & clearance
  // records (munyaka_transferred_archive) to the 'transferred_learners'
  // Firestore collection (mirrored to 'transfer_archive'), mirroring the
  // Promote Learners sync pattern. Pulling hydrates the local archive so
  // environments with an empty local store (e.g. Vercel) show synced records.
  async function handleSyncTransferredArchiveToCloud(): Promise<number> {
    if (isSyncingArchive) return;
    setIsSyncingArchive(true);
    try {
      const recordsToSync: any[] = [];
      const seen = new Set<string>();

      const archiveSources = ['munyaka_transferred_archive', 'munyaka_transferred_learners'];
      for (const key of archiveSources) {
        try {
          const raw = localStorage.getItem(key);
          if (!raw) continue;
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed)) {
            parsed.forEach((rec: any, idx: number) => {
              if (!rec || typeof rec !== 'object') return;
              const docId = String(rec.id || rec.certificateNumber || `transferred_${idx + 1}`).trim();
              if (!docId || seen.has(docId)) return;
              seen.add(docId);
              recordsToSync.push({
                ...rec,
                id: docId,
                recordType: 'transferred_learner',
                syncedAt: new Date().toISOString(),
              });
            });
          }
        } catch {}
      }

      if (recordsToSync.length === 0) {
        showError('No transferred learner archive records found to sync.');
        return;
      }

      // ── Incremental: push only new/modified archive records (mirrored
      // to every TRANSFERRED_ARCHIVE_COLLECTIONS collection).
      const archiveSummary: ModuleSyncSummary = { added: 0, updated: 0, unchangedSkipped: 0, deleted: 0 };
      const archiveToPush: Array<{ key: string; id: string; payload: Record<string, any>; hash: string; isNew: boolean }> = [];
      for (const record of recordsToSync) {
        const key = `transferred_learners/${record.id}`;
        const { hash } = fingerprintPayload(record);
        if (isUnchanged(key, hash)) {
          archiveSummary.unchangedSkipped++;
          clearDirty(key);
          continue;
        }
        archiveToPush.push({ key, id: record.id, payload: record, hash, isNew: !hasSyncedHash(key) });
      }

      // Each record mirrors to TRANSFERRED_ARCHIVE_COLLECTIONS (2 ops), so
      // halve the chunk size to keep total ops/commit <= SYNC_BATCH_SIZE.
      await commitInBatches(
        archiveToPush.length,
        Math.floor(SYNC_BATCH_SIZE / Math.max(1, TRANSFERRED_ARCHIVE_COLLECTIONS.length)),
        (batch, i) => {
          const { id, payload } = archiveToPush[i];
          const clean = sanitizeDocument(payload);
          TRANSFERRED_ARCHIVE_COLLECTIONS.forEach((collectionName) => {
            batch.set(doc(db, collectionName, id), clean, { merge: true });
          });
        },
      );
      for (const rec of archiveToPush) {
        recordSyncedHash(rec.key, rec.hash);
        clearDirty(rec.key);
        if (rec.isNew) archiveSummary.added++;
        else archiveSummary.updated++;
      }

      setLastSynced(new Date());
      showSuccess(formatSyncSummary('Transferred Archive', archiveSummary));
      return archiveSummary.added + archiveSummary.updated;
      await handleTestCloudTables();
    } catch (err: any) {
      console.error('Transferred Archive Firestore sync error:', err);
      showError(`Transferred Archive Sync Error: ${err?.message || 'Unknown error'}`);
    } finally {
      setIsSyncingArchive(false);
    }
  }

  const handleClearTransferredArchive = async () => {
    if (isClearingArchive) return;
    if (!confirm(`⚠️ Are you sure you want to delete all ${cloudArchiveCount} cloud transferred archive record(s) from the 'transferred_learners' Firestore collection?\n\nThis only clears the cloud copy of transferred learner & clearance records. Local workstation data will NOT be deleted.`)) return;
    setIsClearingArchive(true);
    try {
      let deleted = 0;
      for (const collectionName of TRANSFERRED_ARCHIVE_COLLECTIONS) {
        deleted += await deleteAllInCollectionPath(collectionName);
      }
      showSuccess(`Successfully cleared ${deleted} cloud transferred archive record(s) from Firestore.`);
      setCloudArchiveList([]);
      setCloudArchiveCount(0);
      await refreshAllCloudCounters(true);
    } catch (err: any) {
      console.error('Error clearing cloud transferred archive records:', err);
      showError(`Failed to clear cloud transferred archive records: ${err?.message || 'Unknown error'}`);
    } finally {
      setIsClearingArchive(false);
    }
  };

  // Games Hub Cloud Sync state
  const [gamesCount, setGamesCount] = useState<number>(0);
  const [isSyncingGames, setIsSyncingGames] = useState<boolean>(false);
  const [cloudGamesCount, setCloudGamesCount] = useState<number>(0);
  const [cloudGamesList, setCloudGamesList] = useState<any[]>([]);

  // Load local count on mount
  useEffect(() => {
    try {
      const raw = localStorage.getItem('munyaka_games_v1');
      const items = raw ? JSON.parse(raw) : [];
      let statCount = 0;
      try {
        for (let i = 0; i < localStorage.length; i++) {
          const k = localStorage.key(i);
          if (k && k.startsWith('munyaka:games:')) statCount++;
        }
      } catch {}
      setGamesCount((Array.isArray(items) ? items.length : 0) + statCount);
    } catch (e) {
      setGamesCount(0);
    }
  }, []);

  const handleSyncGamesHub = async (): Promise<number> => {
    setIsSyncingGames(true);
    try {
      const raw = localStorage.getItem('munyaka_games_v1');
      const items = raw ? JSON.parse(raw) : [];

      // Games Hub stats actually live under `munyaka:games:*` keys
      // (see src/lib/gameStats.ts) — fold them in so the module syncs
      // real local data instead of reporting 0.
      const gamesArray: any[] = Array.isArray(items) ? [...items] : [];
      try {
        const metaRaw = localStorage.getItem('munyaka:games:meta');
        const meta = metaRaw ? JSON.parse(metaRaw) : null;
        if (meta && typeof meta === 'object') {
          gamesArray.push({ id: 'games_meta', recordType: 'games_meta', ...meta, lastSyncedAt: new Date().toISOString() });
        }
        for (let i = 0; i < localStorage.length; i++) {
          const k = localStorage.key(i);
          if (k && k.startsWith('munyaka:games:') && k !== 'munyaka:games:meta') {
            const v = localStorage.getItem(k);
            const num = v != null ? Number(v) : NaN;
            gamesArray.push({
              id: k.replace(/[^a-z0-9_.-]/gi, '_'),
              recordType: 'game_stat',
              statKey: k,
              value: Number.isFinite(num) ? num : v,
              lastSyncedAt: new Date().toISOString(),
            });
          }
        }
      } catch {}
      // ── Incremental: push only new/modified games-hub records. The
      // fingerprint excludes `lastSyncedAt`, so unchanged stats skip.
      const gamesSummary: ModuleSyncSummary = { added: 0, updated: 0, unchangedSkipped: 0, deleted: 0 };
      const gamesToPush: Array<{ key: string; docId: string; payload: Record<string, any>; hash: string; isNew: boolean }> = [];
      for (const game of gamesArray) {
        const docId = String(game.id || game.gameId || `game_${Date.now()}`);
        const payload = { ...game, lastSyncedAt: new Date().toISOString() };
        const key = `games_hub/${docId}`;
        const { hash } = fingerprintPayload(payload);
        if (isUnchanged(key, hash)) {
          gamesSummary.unchangedSkipped++;
          clearDirty(key);
          continue;
        }
        gamesToPush.push({ key, docId, payload, hash, isNew: !hasSyncedHash(key) });
      }

      await commitInBatches(gamesToPush.length, SYNC_BATCH_SIZE, (batch, i) => {
        const { docId, payload } = gamesToPush[i];
        batch.set(doc(db, "games_hub", docId), sanitizeDocument(payload), { merge: true });
      });
      for (const rec of gamesToPush) {
        recordSyncedHash(rec.key, rec.hash);
        clearDirty(rec.key);
        if (rec.isNew) gamesSummary.added++;
        else gamesSummary.updated++;
      }

      const snapshot = await readCloudCollection("games_hub", true).catch(() => ({ size: 0, docs: [] }));
      setCloudGamesCount(snapshot?.size || gamesArray.length);
      setCloudGamesList((snapshot?.docs || []).map((d: any) => ({ id: d.id, ...(d.data() || {}) })));

      showSuccess(formatSyncSummary('Games Hub', gamesSummary));
      return gamesSummary.added + gamesSummary.updated;
    } catch (err: any) {
      console.error("Games Hub sync error:", err);
      showError(err.message || 'Unknown error');
    } finally {
      setIsSyncingGames(false);
    }
  };
  const [isSyncingUsers, setIsSyncingUsers] = useState(false);
  const [cloudUsersCount, setCloudUsersCount] = useState(0);
  const [cloudUsersList, setCloudUsersList] = useState<any[]>(() => {
    try {
      const raw = localStorage.getItem('munyaka_staff') || localStorage.getItem('munyaka_staff_directory') || localStorage.getItem('staff_registry') || localStorage.getItem('staff') || '[]';
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) {
        return parsed
          .filter((s: any) => {
            const sid = String(s?.id || s?.staffId || s?.staff_id || '');
            return sid.startsWith('MUN-');
          })
          .map((s, idx) => ({
            id: s.id || s.staffId || `MUN-${1000 + idx}`,
          fullName: s.fullName || s.name || s.staffName || 'Staff Member',
          email: s.domainEmail || s.email || 'staff@munyaka.sc.ke',
          role: s.role || s.designation || s.category || 'Staff',
          syncStatus: 'Local Staff'
        }));
      }
    } catch {}
    return [];
  });

  const UNIFIED_STORAGE_KEY = 'munyaka_learners';

  const gatherAllLocalLearners = (): any[] => {
    const learnerStorageKeys = [
      UNIFIED_STORAGE_KEY,
      'munyaka_learners_v2',
      'munyaka_learners_directory',
      'learners',
      'school_students',
      'munyaka_students',
      'students',
      'school_learners_data',
      'munyaka_app_learners_v1',
      'munyaka_learners_db',
      'munyaka_master_learners',
      'munyaka_central_db',
      'munyaka_master_state',
      'cached_learners',
    ];
    const seen = new Set<string>();
    const allLearners: any[] = [];
  
    for (const key of learnerStorageKeys) {
      try {
        const raw = localStorage.getItem(key);
        if (!raw) continue;
        const parsed = JSON.parse(raw);
        // Unwrap wrapper objects (munyaka_central_db / munyaka_master_state
        // store the roster under .learners/.students/.data) so learners
        // living only inside those envelopes are found too.
        const list: any[] = Array.isArray(parsed)
          ? parsed
          : parsed && typeof parsed === 'object'
            ? (Array.isArray(parsed.learners) ? parsed.learners
              : Array.isArray(parsed.students) ? parsed.students
              : Array.isArray(parsed.data) ? parsed.data
              : Array.isArray(parsed.records) ? parsed.records
              : [])
            : [];
        if (list.length > 0) {
          for (const item of list) {
            if (!item) continue;
            const adm = String(item.admissionNumber || item.admissionNo || item.admNo || item.admission_no || '').trim();
            const id = String(item.id || '').trim();
            // Dedupe strictly by admission number / id — never by name, so
            // two distinct learners sharing a name are both kept. Records
            // with no identifier get a unique key and are always kept.
            const dedupeKey = adm ? `adm_${adm.toLowerCase()}` : (id && id.length > 3 ? `id_${id.toLowerCase()}` : `noid_${seen.size}`);
            if (!seen.has(dedupeKey)) {
              seen.add(dedupeKey);
              allLearners.push(item);
            }
          }
        }
      } catch {}
    }
    return allLearners;
  };
  
  const getUnifiedLocalCount = (): number => {
    try {
      const learners = gatherAllLocalLearners();
      return learners.length;
    } catch {
      return 0;
    }
  };

  const [localCount, setLocalCount] = useState<number>(getUnifiedLocalCount);
  const [cloudCount, setCloudCount] = useState<number>(0);

  useEffect(() => {
    const handleStorage = (e: StorageEvent) => {
      if (e.key === UNIFIED_STORAGE_KEY || e.key === null) {
        setLocalCount(getUnifiedLocalCount());
      }
    };
    window.addEventListener('storage', handleStorage);
    
    // Also poll/listen periodically or via custom event for same-tab updates
    const interval = setInterval(() => {
      const current = getUnifiedLocalCount();
      setLocalCount(prev => prev !== current ? current : prev);
    }, 1500);

    return () => {
      window.removeEventListener('storage', handleStorage);
      clearInterval(interval);
    };
  }, []);

  const localLearners = gatherAllLocalLearners();

  const localExamsList = (() => {
    try {
      const sources = ['all_set_exams', 'assessments', 'question_bank', 'munyaka_exams', 'exams'];
      let combined: any[] = [];
      for (const src of sources) {
        const raw = localStorage.getItem(src);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed) && parsed.length > 0) {
            combined = [...combined, ...parsed];
          }
        }
      }
      const seen = new Set<string>();
      return combined.filter(e => {
        if (!e) return false;
        const key = String(e.id || e.title || e.examTitle || '').trim().toLowerCase();
        if (!key || seen.has(key)) return false;
        seen.add(key);
        return true;
      });
    } catch {
      return [];
    }
  })();

  const handleTestCloudTables = async (force = false) => {
    setIsCheckingCollections(true);
    setErrorMessage(null);
    try {
      const authInstance = getAuth();
      if (!authInstance.currentUser) {
        await signInAnonymously(authInstance).catch(() => {});
      }

      // Learners Collection (governed pull — mount respects the
      // 5-minute cooldown; manual Refresh passes force)
      const learnersSnap = await readCloudCollection('learners', force).catch((err) => {
        console.warn('Learners collection fetch error:', err);
        return { size: 0, docs: [] };
      });
      console.log('Fetched learners docs count from Firestore:', learnersSnap?.size || 0);
      setCloudLearnersCount(learnersSnap?.size || 0);
      const learnersDocs = (learnersSnap?.docs || []).map((doc: any) => ({ id: doc.id, ...(doc.data() || {}) }));
      setCloudLearnersList(learnersDocs);
      setCloudCount(learnersSnap?.size || 0);

      // Fees Collection (dedicated 'fees' Firestore collection)
      const feesSnap = await readCloudCollection('fees', force).catch(() => ({ size: 0, docs: [] }));
      setCloudFeesCount(feesSnap?.size || 0);
      const feesDocs = (feesSnap?.docs || []).map((doc: any) => ({ id: doc.id, ...(doc.data() || {}) }));
      setCloudFeesList(feesDocs);

      // Library Records Collection (dedicated 'library_records' Firestore collection)
      const librarySnap = await readCloudCollection('library_records', force).catch(() => ({ size: 0, docs: [] }));
      setCloudLibraryCount(librarySnap?.size || 0);
      const libraryDocs = (librarySnap?.docs || []).map((doc: any) => ({ id: doc.id, ...(doc.data() || {}) }));
      setCloudLibraryList(libraryDocs);

      // Assessment Marks Collection
      const assessmentSnap = await readCloudCollection('assessment_marks', force).catch(() => ({ size: 0, docs: [] }));

      // Also fetch learners to ensure accurate name lookup — merge Firestore + localStorage (deduplicated)
      const cloudLearners: any[] = [];
      try {
        const learnersSnap = await readCloudCollection('learners', force).catch(() => ({ docs: [] }));
        cloudLearners.push(...learnersSnap.docs.map(d => ({ id: d.id, ...d.data() })));
      } catch {}
      const localLearnersArr = gatherAllLocalLearners();
      const seenLearnerKeys = new Set<string>();
      let allLearners: any[] = [];
      for (const l of [...cloudLearners, ...localLearnersArr]) {
        if (!l) continue;
        const adm = String(l.admissionNumber || l.admissionNo || l.admNo || l.admission_number || l.id || '').trim();
        const key = adm ? `adm_${adm.toLowerCase()}` : `id_${String(l.id || '').toLowerCase()}`;
        if (!seenLearnerKeys.has(key)) {
          seenLearnerKeys.add(key);
          allLearners.push(l);
        }
      }

      const learnerNameMap = new Map<string, string>();
      allLearners.forEach((l: any) => {
        const name = String(
          l.name ||
          l.fullName ||
          l.studentName ||
          l.learnerName ||
          l.otherNames ||
          [l.firstName, l.lastName].filter(Boolean).join(' ') ||
          ''
        ).trim();
        const adms = [
          l.admissionNumber, l.admissionNo, l.admNo, l.admission_number, l.id, l.learnerId
        ].filter(Boolean);
        adms.forEach(a => {
          const cleanA = String(a).trim().toLowerCase().replace(/^learner-/i, '');
          if (name && cleanA) {
            learnerNameMap.set(cleanA, name);
            learnerNameMap.set(`learner-${cleanA}`, name);
          }
        });
      });

      const assessmentDocs = (assessmentSnap?.docs || []).map((doc: any) => {
        const d = doc.data() || {};
        const docId = doc.id;
        let rawAdm = String(d.admission_number || d.admissionNumber || d.learner_id || '').trim();
        let subject = String(d.learning_area || d.learningArea || d.subject || '').trim();

        let knownSubjects = [
          'english', 'kiswahili', 'mathematic', 'mathematics', 'science', 'science & technology',
          'social studies', 'agriculture', 'agriculture & nutrition', 'creative arts', 'creative',
          'religious education', 'cre', 'ire', 'hre', 'arabic', 'french', 'german', 'mandarin',
          'music', 'art & craft', 'physical education', 'pe', 'business', 'computer science'
        ];
        const isSubj = (val: string) => {
          if (!val) return false;
          const lower = val.toLowerCase().trim();
          if (lower.startsWith('learner') || lower.includes('mun-')) return false;
          return knownSubjects.some(s => lower.includes(s));
        };

        const isIdOrAdm = (val: string) => {
          if (!val) return false;
          const lower = val.toLowerCase().trim();
          return lower.startsWith('learner') || lower.includes('mun-');
        };

        // Handle Group A: where subject is in rawAdm / learner and ID is in subject
        if (isSubj(rawAdm) && (isIdOrAdm(subject) || !isSubj(subject))) {
          const temp = rawAdm;
          rawAdm = subject;
          subject = temp;
        }

        // Also check if docId has ID and subject swapped
        if (!isIdOrAdm(rawAdm) && isIdOrAdm(subject)) {
          const temp = rawAdm;
          rawAdm = subject;
          subject = temp;
        }

        if (!rawAdm || rawAdm.includes('&') || rawAdm.length > 30 || rawAdm.includes(' ') || isSubj(rawAdm)) {
          const parts = docId.split('_');
          for (const p of parts) {
            if (isIdOrAdm(p)) {
              rawAdm = p;
              break;
            }
            if (isSubj(p)) {
              subject = p;
            }
          }
          if ((!rawAdm || isSubj(rawAdm)) && parts.length >= 1) {
            rawAdm = parts[0];
          }
          if ((!subject || !isSubj(subject)) && parts.length >= 2) {
            subject = parts[1];
          }
        }

        if (!rawAdm) rawAdm = docId.split('_')[0] || '';
        if (!subject || isSubj(rawAdm)) subject = 'General';

        const cleanAdm = rawAdm.replace(/^learner-/i, '').trim();
        const termRaw = d.term || 'Term 3';
        const term = termRaw.toLowerCase().startsWith('term') ? termRaw : `Term ${termRaw}`;

        // Look up real name
        let resolvedName = learnerNameMap.get(cleanAdm.toLowerCase()) || learnerNameMap.get(rawAdm.toLowerCase()) || d.learner_name || d.learnerName || d.name || '';
        if (!resolvedName || resolvedName.toLowerCase().startsWith('learner') || resolvedName === cleanAdm || isSubj(resolvedName)) {
          // Try finding in allLearners directly
          const found = allLearners.find(l => {
            const lAdm = String(l.admissionNumber || l.admNo || l.admission_number || l.id || '').replace(/^learner-/i, '').trim();
            return lAdm.toLowerCase() === cleanAdm.toLowerCase();
          });
          if (found) {
            resolvedName = String(found.name || found.fullName || found.studentName || found.learnerName || [found.firstName, found.lastName].filter(Boolean).join(' ') || '').trim();
          }
        }
        if (!resolvedName || resolvedName.toLowerCase().startsWith('learner') || resolvedName === cleanAdm || isSubj(resolvedName)) {
          resolvedName = '';
        }

        return {
          id: docId,
          admission_number: cleanAdm || rawAdm,
          learner_name: resolvedName,
          learning_area: subject,
          score: Number(d.score ?? d.marks ?? 0),
          max_score: Number(d.max_score || d.maxScore || 100),
          term,
          academic_year: d.academic_year || d.academicYear || '2026',
          ...d
        };
      }).filter((m: any) => m.admission_number && !m.admission_number.includes('2026_Term') && m.admission_number !== 'adm_unknown');
      
      setCloudAssessmentCount(assessmentDocs.length);
      setCloudAssessmentMarks(assessmentDocs);

      // Grades Collection (11 main grade levels: PP1 through Grade 9)
      const gradesSnap = await readCloudCollection('grades', force).catch(() => ({ size: 0, docs: [] }));
      setCloudGradesCount(gradesSnap?.size || 0);
      const gradesDocs = (gradesSnap?.docs || []).map((doc: any) => ({ id: doc.id, ...(doc.data() || {}) }));
      setCloudGradesList(gradesDocs);

      // Streams Collection (37 active classroom streams)
      const streamsSnap = await readCloudCollection('streams', force).catch(() => ({ size: 0, docs: [] }));
      setCloudStreamsCount(streamsSnap?.size || 0);
      const streamsDocs = (streamsSnap?.docs || []).map((doc: any) => ({ id: doc.id, ...(doc.data() || {}) }));
      setCloudStreamsList(streamsDocs);

      // Attendance Collection
      const attendanceSnap = await readCloudCollection('attendance_records', force).catch(() => ({ size: 0, docs: [] }));
      setCloudAttendanceCount(attendanceSnap?.size || 0);
      const attendanceDocs = (attendanceSnap?.docs || []).map((doc: any) => ({ id: doc.id, ...(doc.data() || {}) }));
      setCloudAttendanceList(attendanceDocs);

  // Exam Creator Records Collection
      const examsSnap = await readCloudCollection('exam_creator_records', force).catch(() => ({ size: 0, docs: [] }));
      setCloudExamsCount(examsSnap?.size || 0);
      const examsDocs = (examsSnap?.docs || []).map((doc: any) => ({ id: doc.id, ...(doc.data() || {}) }));
      setCloudExamsList(examsDocs);
      setCloudExamsList(examsDocs);

      // Games Hub Collection
      const gamesSnap = await readCloudCollection('games_hub', force).catch(() => ({ size: 0, docs: [] }));
      setCloudGamesCount(gamesSnap?.size || 0);
      const gamesDocs = (gamesSnap?.docs || []).map((doc: any) => ({ id: doc.id, ...(doc.data() || {}) }));
      setCloudGamesList(gamesDocs);

      // ICT Lab Records Collection
      const ictSnap = await readCloudCollection('ict_lab_records', force).catch(() => ({ size: 0, docs: [] }));
      setCloudIctLabCount(ictSnap?.size || 0);
      const ictDocs = (ictSnap?.docs || []).map((doc: any) => ({ id: doc.id, ...(doc.data() || {}) }));
      setCloudIctLabList(ictDocs);

      // Store & Inventory Collection
      const storeSnap = await readCloudCollection('store_records', force).catch(() => ({ size: 0, docs: [] }));
      setCloudStoreCount(storeSnap?.size || 0);
      const storeDocs = (storeSnap?.docs || []).map((doc: any) => ({ id: doc.id, ...(doc.data() || {}) }));
      setCloudStoreList(storeDocs);

      // Staff Registry Collection
      const staffSnap = await readCloudCollection('staff', force).catch(() => ({ size: 0, docs: [] }));
      setCloudStaffCount(staffSnap?.size || 0);
      const staffDocs = (staffSnap?.docs || []).map((doc: any) => ({ id: doc.id, ...(doc.data() || {}) }));
      setCloudStaffList(staffDocs);

      // Report Cards Collection
      const reportCardsSnap = await readCloudCollection('report_cards', force).catch(() => ({ size: 0, docs: [] }));
      setCloudReportCardsCount(reportCardsSnap?.size || 0);
      const reportCardsDocs = (reportCardsSnap?.docs || []).map((doc: any) => ({ id: doc.id, ...(doc.data() || {}) }));
      setCloudReportCardsList(reportCardsDocs);

      // Learning Areas Collection
      const learningAreasSnap = await readCloudCollection('learning_areas', force).catch(() => ({ size: 0, docs: [] }));
      setCloudLearningAreasCount(learningAreasSnap?.size || 0);
      const learningAreasDocs = (learningAreasSnap?.docs || []).map((doc: any) => ({ id: doc.id, ...(doc.data() || {}) }));
      setCloudLearningAreasList(learningAreasDocs);

      // Exam Types Collection
      const examTypesSnap = await readCloudCollection('exam_types', force).catch(() => ({ size: 0, docs: [] }));
      setCloudExamTypesCount(examTypesSnap?.size || 0);
      const examTypesDocs = (examTypesSnap?.docs || []).map((doc: any) => ({ id: doc.id, ...(doc.data() || {}) }));
      setCloudExamTypesList(examTypesDocs);

      // Communication Collection
      const commSnap = await readCloudCollection('communications', force).catch(() => ({ size: 0, docs: [] }));
      setCloudCommunicationCount(commSnap?.size || 0);
      const commDocs = (commSnap?.docs || []).map((doc: any) => ({ id: doc.id, ...(doc.data() || {}) }));
      setCloudCommunicationList(commDocs);

      // Events & Notices Collection
      const eventsNoticesSnap = await readCloudCollection('events_notices', force).catch(() => ({ size: 0, docs: [] }));
      setCloudEventsNoticesCount(eventsNoticesSnap?.size || 0);
      const eventsNoticesDocs = (eventsNoticesSnap?.docs || []).map((doc: any) => ({ id: doc.id, ...(doc.data() || {}) }));
      setCloudEventsNoticesList(eventsNoticesDocs);

      // Timetable Collection (per-grade timetable schedules)
      const timetablesSnap = await readCloudCollection('timetables', force).catch(() => ({ size: 0, docs: [] }));
      setCloudTimetablesCount(timetablesSnap?.size || 0);
      const timetablesDocs = (timetablesSnap?.docs || []).map((doc: any) => ({ id: doc.id, ...(doc.data() || {}) }));
      setCloudTimetablesList(timetablesDocs);

      // Promote Learners Collection (promotion logs + promoted/graduated records)
      const promoteSnap = await readCloudCollection('learner_promotions', force).catch(() => ({ size: 0, docs: [] }));
      setCloudPromoteCount(promoteSnap?.size || 0);
      const promoteDocs = (promoteSnap?.docs || []).map((doc: any) => ({ id: doc.id, ...(doc.data() || {}) }));
      setCloudPromoteList(promoteDocs);

      // Settings Collection (school settings/preferences)
      const settingsSnap = await readCloudCollection('settings', force).catch(() => ({ size: 0, docs: [] }));
      setCloudSettingsCount(settingsSnap?.size || 0);
      const settingsDocs = (settingsSnap?.docs || []).map((doc: any) => ({ id: doc.id, ...(doc.data() || {}) }));
      setCloudSettingsList(settingsDocs);

      // Transferred Archive Collection (transferred learner & clearance records)
      const archiveSnap = await readCloudCollection('transferred_learners', force).catch(() => ({ size: 0, docs: [] }));
      setCloudArchiveCount(archiveSnap?.size || 0);
      const archiveDocs = (archiveSnap?.docs || []).map((doc: any) => ({ id: doc.id, ...(doc.data() || {}) }));
      setCloudArchiveList(archiveDocs);

      // Users Collection (User Management / Auth)
      const usersSnap = await readCloudCollection('users', force).catch(() => ({ size: 0, docs: [] }));
      const usersDocs = (usersSnap?.docs || []).map((doc: any) => ({ id: doc.id, ...(doc.data() || {}) }));
      
      // Also combine local registered staff as user accounts directly if cloud collection is empty or to ensure direct mapping
      const rawData = localStorage.getItem('munyaka_staff_registry') || localStorage.getItem('munyaka_staff') || '[]';
      let parsed = [];
      try {
        parsed = JSON.parse(rawData);
      } catch (e) {
        parsed = [];
      }
      
      // Guarantee array type regardless of stored payload format
      const localUsersArr = Array.isArray(parsed)
        ? parsed
        : (parsed && typeof parsed === 'object' ? Object.values(parsed) : []);

      const localStaffRaw = localStorage.getItem('munyaka_staff') || localStorage.getItem('munyaka_staff_directory') || '[]';
      let localStaffArr = [];
      try { localStaffArr = JSON.parse(localStaffRaw); } catch {}
      if (!Array.isArray(localStaffArr)) {
        localStaffArr = localStaffArr && typeof localStaffArr === 'object' ? Object.values(localStaffArr) : [];
      }
      
      const userMap = new Map();
      usersDocs.forEach(u => {
        const emailKey = (u.email || '').toLowerCase().trim();
        if (emailKey) userMap.set(emailKey, u);
      });

      Array.isArray(localUsersArr) && localUsersArr.forEach((u: any) => {
        const emailKey = (u.email || '').toLowerCase().trim();
        if (emailKey && !userMap.has(emailKey)) {
          userMap.set(emailKey, u);
        }
      });

      Array.isArray(localStaffArr) && localStaffArr.forEach((s: any, idx: number) => {
        const fullName = s?.fullName || s?.name || s?.staffName || 'Staff Member';
        const rawEmail = s?.domainEmail || s?.email || `${String(fullName).toLowerCase().replace(/[^a-z]/g, '.')}@munyaka.sc.ke`;
        const email = String(rawEmail).includes('@') ? rawEmail : `${rawEmail}@munyaka.sc.ke`;
        const emailKey = email.toLowerCase().trim();
        
        if (!userMap.has(emailKey)) {
          userMap.set(emailKey, {
            id: s?.id || `user_stf_${idx+1}`,
            fullName,
            name: fullName,
            email,
            role: s?.role || s?.designation || 'Staff',
            staffId: s?.staffId || s?.id || `STF-${idx+1}`,
            tscNumber: s?.tscNo || s?.tscNumber || null,
            nationalId: s?.nationalId || null,
            status: 'Active',
            syncStatus: 'Active'
          });
        }
      });

      const finalUsersList = Array.from(userMap.values());
      // After a universal clear the cloud 'users' collection is empty; don't
      // resurrect local staff as phantom cloud users in the badge/counts.
      if (cloudClearedRef.current && usersDocs.length === 0) {
        setCloudUsersCount(0);
        setCloudUsersList([]);
      } else {
        setCloudUsersCount(finalUsersList.length);
        setCloudUsersList(finalUsersList);
      }

      setTestStatus('success');
      setErrorMessage(null);
      showSuccess('Connected to Firebase Firestore successfully!');
    } catch (error: any) {
      console.error('Error fetching cloud collection status:', error);
      const msg = error.message || 'Unknown Firestore error';
      setErrorMessage(msg);
      setTestStatus('error');
      showError(`Firestore Error: ${msg}`);
    } finally {
      setIsCheckingCollections(false);
    }
  };

  useEffect(() => {
    handleTestCloudTables().catch(console.error);
  }, []);

  const [isMigratingIds, setIsMigratingIds] = useState(false);

  const handleRunLearnerIdMigration = async () => {
    if (isMigratingIds) return;
    setIsMigratingIds(true);
    try {
      const res = await migrateLegacyLearnerIds();
      if (res.success) {
        showSuccess(`Learner ID migration complete! Standardized ${res.purgedCount || 0} document IDs.`);
        await handleTestCloudTables(true);
      } else {
        throw new Error('Migration failed');
      }
    } catch (err: any) {
      showError(err?.message || 'Failed to migrate learner IDs');
    } finally {
      setIsMigratingIds(false);
    }
  };

  const [isSyncingAll, setIsSyncingAll] = useState(false);
  const [syncProgressText, setSyncProgressText] = useState('');

  // Live progress state for the Universal Sync card (Sync All / Clear All)
  const [syncProgress, setSyncProgress] = useState<{
    mode: 'sync' | 'clear' | null;
    percent: number;
    currentModule: string;
    detailText: string;
    completedModules: number;
    totalModules: number;
  }>({ mode: null, percent: 0, currentModule: '', detailText: '', completedModules: 0, totalModules: 0 });

  const setSyncProgressState = (mode: 'sync' | 'clear', percent: number, currentModule: string, detailText: string, completedModules = 0, totalModules = 0) => {
    setSyncProgress({
      mode,
      percent: Math.min(100, Math.max(0, percent)),
      currentModule,
      detailText,
      completedModules,
      totalModules,
    });
  };

  const refreshAllCloudCounters = async (force = false) => {
    try {
      await handleTestCloudTables(force);
      await fetchCloudMarks(force);
    } catch (e) {
      console.error('Error refreshing cloud counters:', e);
    }
  };

  /**
   * Instantly zeroes every module's Cloud Records badge + preview list after a
   * universal clear (Settings keeps only its preserved identity docs), so the
   * cards update immediately while the full refetch runs.
   */
  const resetAllCloudBadges = () => {
    setCloudLearnersCount(0); setCloudLearnersList([]); setCloudCount(0);
    setCloudAssessmentCount(0); setCloudAssessmentMarks([]);
    setCloudMarksCount(0); setCloudMarksList([]); setMarksCount(0);
    setCloudGradesCount(0); setCloudGradesList([]);
    setCloudStreamsCount(0); setCloudStreamsList([]);
    setCloudAttendanceCount(0); setCloudAttendanceList([]);
    setCloudFeesCount(0); setCloudFeesList([]);
    setCloudLibraryCount(0); setCloudLibraryList([]);
    setCloudExamsCount(0); setCloudExamsList([]);
    setCloudGamesCount(0); setCloudGamesList([]);
    setCloudIctLabCount(0); setCloudIctLabList([]);
    setCloudStoreCount(0); setCloudStoreList([]);
    setCloudStaffCount(0); setCloudStaffList([]);
    setCloudReportCardsCount(0); setCloudReportCardsList([]);
    setCloudLearningAreasCount(0); setCloudLearningAreasList([]);
    setCloudExamTypesCount(0); setCloudExamTypesList([]);
    setCloudCommunicationCount(0); setCloudCommunicationList([]);
    setCloudEventsNoticesCount(0); setCloudEventsNoticesList([]);
    setCloudTimetablesCount(0); setCloudTimetablesList([]);
    setCloudPromoteCount(0); setCloudPromoteList([]);
    setCloudArchiveCount(0); setCloudArchiveList([]);
    setCloudUsersCount(0); setCloudUsersList([]);
    const preservedSettings = cloudSettingsList.filter((s: any) => isProtectedSettingsDoc(String(s.id || '')));
    setCloudSettingsList(preservedSettings);
    setCloudSettingsCount(preservedSettings.length);
  };

  /**
   * Master sync sequence — registry-driven so it always covers the exact same
   * modules as "Sync All Modules to Firestore" and "Clear All Cloud Modules".
   * Each module's failure is logged and collected without aborting the run.
   */
  const syncAllCollectionsToCloud = async () => {
    setIsSyncingAll(true);
    const totalModules = MODULE_REGISTRY.length;
    const failedModules: string[] = [];
    setToastsSuppressed(true);
    try {
      // Same fast-path as the main runner: 5s pre-flight probe, then
      // skip modules with 0 local records entirely.
      if (!(await runSyncPreflight())) {
        return;
      }
      const localCounts = new Map<string, number>();
      MODULE_REGISTRY.forEach((mod) => localCounts.set(mod.key, countLocalModuleRecords(mod)));
      const activeModules = MODULE_REGISTRY.filter((mod) => (localCounts.get(mod.key) || 0) > 0);
      if (activeModules.length === 0) {
        setToastsSuppressed(false);
        showSuccess('No local records to sync — cloud data untouched.');
        return;
      }
      const tasks = activeModules.map((mod) => async (): Promise<number> => {
        const run = mod.sync ? mod.sync() : syncGenericModuleToCloud(mod);
        return (await withModuleTimeout(run, mod.label)) || 0;
      });
      const results = await runModulesConcurrently<number>(tasks, (completed) => {
        setSyncProgressText(`Syncing... ${completed} of ${totalModules} modules done`);
      });
      results.forEach((r, i) => {
        const mod = activeModules[i];
        const localCount = localCounts.get(mod.key) || 0;
        if (r.status === 'rejected') {
          console.error(`${mod.label} sync error in master sequence:`, r.reason);
          failedModules.push(mod.label);
          const err: any = r.reason;
          const code = String(err?.code || 'unknown').replace(/^firestore\//, '');
          const message = String(err?.message || err || 'Unknown error');
          addSystemMessage({
            module: mod.label,
            level: 'error',
            localRecords: localCount,
            syncedRecords: 0,
            code,
            message: `FAILED (${code}): ${message} — ${localCount} local record(s) found in [${mod.localKeys.join(', ')}]. ${firestoreErrorHint(code)}`,
          });
        } else {
          const synced = r.value || 0;
          addSystemMessage({
            module: mod.label,
            level: synced === 0 && localCount > 0 ? 'warning' : 'success',
            localRecords: localCount,
            syncedRecords: synced,
            message: synced === 0 && localCount > 0
              ? `Found ${localCount} local record(s) in [${mod.localKeys.join(', ')}] but synced 0 — the module's sync function returned 0. Cloud collection untouched.`
              : `Synced ${synced} record(s) to Firestore (${mod.collections.join(', ')}).`,
          });
        }
      });

      // Auto-refresh all counters
      await refreshAllCloudCounters(true);

      setToastsSuppressed(false);
      if (failedModules.length > 0) {
        showError(`Sync finished with warnings — ${failedModules.length} module(s) failed: ${failedModules.join(', ')}.`);
      } else {
        showSuccess(`All ${totalModules} modules synchronized successfully to Firestore!`);
      }
    } catch (error) {
      console.error("Master sync error:", error);
      setToastsSuppressed(false);
      showError("Sync failed for one or more modules. Check browser console.");
    } finally {
      setToastsSuppressed(false);
      setIsSyncingAll(false);
      setSyncProgressText("");
    }
  };

  async function syncLearnersToCloud() {
    try {
      if (typeof handleSyncToCloud === 'function') {
        await handleSyncToCloud();
      }
    } catch (e) {
      console.error('syncLearnersToCloud error:', e);
    }
  }

  // Sync function for Communication module
  async function syncCommunicationToCloud(): Promise<number> {
    if (isSyncingCommunication) return;
    setIsSyncingCommunication(true);

    try {
      const sources = ['munyaka_communications', 'communications', 'announcements', 'broadcasts'];
      let rawData: any[] = [];
      for (const key of sources) {
        const item = localStorage.getItem(key);
        if (item) {
          try {
            const parsed = JSON.parse(item);
            if (Array.isArray(parsed) && parsed.length > 0) {
              rawData = [...rawData, ...parsed];
            }
          } catch {}
        }
      }

      if (rawData.length === 0 && !hasZeroLearners()) {
        try {
          const { defaultCommunications } = await import('@/data/defaultCommunications');
          if (Array.isArray(defaultCommunications)) {
            rawData = defaultCommunications;
          }
        } catch {}
      }

      const communicationRecords: any[] = [];
      const seen = new Set<string>();

      rawData.forEach((comm: any, index: number) => {
        if (!comm) return;
        const title = String(comm?.title || comm?.subject || comm?.name || 'General Notice').trim();
        const category = String(comm?.category || comm?.type || 'Circular').trim();
        const channel = String(comm?.channel || comm?.medium || 'Noticeboard').trim();
        const recipientAudience = String(comm?.recipientAudience || comm?.audience || comm?.recipients || 'All Parents').trim();
        const messageContent = String(comm?.messageContent || comm?.content || comm?.message || '').trim();
        const dateSent = String(comm?.dateSent || comm?.date || comm?.createdAt || new Date().toISOString().split('T')[0]).trim();
        const status = String(comm?.status || 'Sent').trim();
        const senderName = String(comm?.senderName || comm?.sender || comm?.author || 'Administration').trim();
        const timestamp = String(comm?.timestamp || Date.now() + index);

        const dedupeKey = `${title}_${dateSent}`.toLowerCase();
        if (seen.has(dedupeKey)) return;
        seen.add(dedupeKey);

        communicationRecords.push({
          ...comm,
          title,
          category,
          channel,
          recipientAudience,
          messageContent,
          dateSent,
          status,
          senderName,
          timestamp,
          lastSyncedAt: new Date().toISOString()
        });
      });

      if (communicationRecords.length === 0) {
        communicationRecords.push({
          id: 'comm_default_1',
          title: 'Opening Day Circular',
          category: 'Circular',
          channel: 'Noticeboard',
          recipientAudience: 'All Parents',
          messageContent: 'School reopens for Term 2.',
          dateSent: '2025-05-02',
          status: 'Sent',
          senderName: 'Principal Office',
          timestamp: String(Date.now()),
          lastSyncedAt: new Date().toISOString()
        });
      }

      // ── Incremental: build payloads first, fingerprint, push only
      // new/modified communications (fingerprint excludes `lastSyncedAt`).
      const commSummary: ModuleSyncSummary = { added: 0, updated: 0, unchangedSkipped: 0, deleted: 0 };
      const commToPush: Array<{ key: string; docId: string; payload: Record<string, any>; hash: string; isNew: boolean }> = [];
      for (const comm of communicationRecords) {
        const timeStr = String(comm?.timestamp || Date.now());
        const chanStr = String(comm?.channel || comm?.category || 'noticeboard').toLowerCase();

        // Format document IDs using a clean composite pattern: comm_{timestamp}_{channel_or_category} (converted to lowercase with spaces replaced by underscores)
        const cleanTime = timeStr.replace(/\s+/g, '_').replace(/[^a-z0-9_]/g, '');
        const cleanChan = chanStr.replace(/\s+/g, '_').replace(/[^a-z0-9_]/g, '');
        const docId = `comm_${cleanTime}_${cleanChan}`;

        const payload = {
          id: comm?.id || docId,
          title: comm?.title || '',
          category: comm?.category || '',
          channel: comm?.channel || 'Noticeboard',
          recipientAudience: comm?.recipientAudience || '',
          messageContent: comm?.messageContent || '',
          dateSent: comm?.dateSent || '',
          status: comm?.status || 'Sent',
          senderName: comm?.senderName || '',
          timestamp: comm?.timestamp || cleanTime,
          lastSyncedAt: new Date().toISOString()
        };

        const key = `communications/${docId}`;
        const { hash } = fingerprintPayload(payload);
        if (isUnchanged(key, hash)) {
          commSummary.unchangedSkipped++;
          clearDirty(key);
          continue;
        }
        commToPush.push({ key, docId, payload, hash, isNew: !hasSyncedHash(key) });
      }

      await commitInBatches(commToPush.length, SYNC_BATCH_SIZE, (batch, i) => {
        const { docId, payload } = commToPush[i];
        batch.set(doc(db, 'communications', docId), sanitizeDocument(payload), { merge: true });
      });
      for (const rec of commToPush) {
        recordSyncedHash(rec.key, rec.hash);
        clearDirty(rec.key);
        if (rec.isNew) commSummary.added++;
        else commSummary.updated++;
      }
      const countSynced = commSummary.added + commSummary.updated;
      setCloudCommunicationCount(countSynced);
      setLastSynced(new Date());

      const snap = await readCloudCollection('communications', true);
      setCloudCommunicationList(snap.docs.map(d => ({ id: d.id, ...d.data() })));

      showSuccess(formatSyncSummary('Communications', commSummary));
      return countSynced;
    } catch (err: any) {
      console.error('Communication Firestore sync error:', err);
      showError(`Communication Sync Error: ${err?.message || 'Unknown error'}`);
    } finally {
      setIsSyncingCommunication(false);
    }
  }

  // Sync function for User Management / Auth module
  async function handleSyncUsers(): Promise<number> {
    if (isSyncingUsers) return;
    setIsSyncingUsers(true);
    try {
      const { syncUsersToCloud } = await import('@/services/SyncEngine');
      const res = await syncUsersToCloud();
      if (!res.success) {
        throw new Error(res.error || 'User Management / Auth sync failed');
      }

      setCloudUsersCount(res.count);
      setLastSynced(new Date());

      const snap = await readCloudCollection('users', true);
      setCloudUsersList(snap.docs.map(d => ({ id: d.id, ...d.data() })));

      showSuccess(`Successfully synchronized ${res.count} User Management & Auth records to 'users' Firestore collection!`);
      return res.count;
    } catch (err: any) {
      console.error('User Management / Auth Firestore sync error:', err);
      showError(`User Management / Auth Sync Error: ${err?.message || 'Unknown error'}`);
    } finally {
      setIsSyncingUsers(false);
    }
  }

  // Sync function for Exam Types module
  async function syncExamTypesToCloud(): Promise<number> {
    if (isSyncingExamTypes) return;
    setIsSyncingExamTypes(true);

    try {
      const sources = ['munyaka_exam_types', 'exam_types', 'examTypes'];
      let rawData: any[] = [];
      for (const key of sources) {
        const item = localStorage.getItem(key);
        if (item) {
          try {
            const parsed = JSON.parse(item);
            if (Array.isArray(parsed) && parsed.length > 0) {
              rawData = [...rawData, ...parsed];
            }
          } catch {}
        }
      }

      if (rawData.length === 0 && !hasZeroLearners()) {
        try {
          const { defaultExamTypes } = await import('@/data/defaultExamTypes');
          if (Array.isArray(defaultExamTypes)) {
            rawData = defaultExamTypes;
          }
        } catch {}
      }

      const examTypeRecords: any[] = [];
      const seen = new Set<string>();

      rawData.forEach((et: any) => {
        if (!et) return;
        const name = String(et?.name || et?.title || '').trim();
        if (!name) return;
        const code = String(et?.code || name.substring(0, 6)).trim();
        const term = String(et?.term || 'Term 1').trim();
        const year = Number(et?.year || 2025);

        const dedupeKey = `${code}_${term}_${year}`.toLowerCase();
        if (seen.has(dedupeKey)) return;
        seen.add(dedupeKey);

        examTypeRecords.push({
          ...et,
          name,
          code,
          weightPercentage: Number(et?.weightPercentage ?? et?.weight ?? 25),
          term,
          year,
          description: String(et?.description || 'School assessment type').trim(),
          passingScore: Number(et?.passingScore || 50),
          totalMarksBaseline: Number(et?.totalMarksBaseline || 100),
          lastSyncedAt: new Date().toISOString()
        });
      });

      if (examTypeRecords.length === 0) {
        examTypeRecords.push({
          id: 'et_opener_2025',
          name: 'Opener Exam',
          code: 'OPENER',
          weightPercentage: 20,
          term: 'Term 1',
          year: 2025,
          description: 'Standard opener exam baseline',
          passingScore: 50,
          totalMarksBaseline: 100,
          lastSyncedAt: new Date().toISOString()
        });
      }

      // ── Incremental: build payloads first, fingerprint, push only
      // new/modified exam types (fingerprint excludes `lastSyncedAt`).
      const examTypeSummary: ModuleSyncSummary = { added: 0, updated: 0, unchangedSkipped: 0, deleted: 0 };
      const examTypeToPush: Array<{ key: string; docId: string; payload: Record<string, any>; hash: string; isNew: boolean }> = [];
      for (const et of examTypeRecords) {
        const codeStr = String(et?.code || et?.name || 'exam').toLowerCase();
        const termStr = String(et?.term || 'term1').toLowerCase();
        const yearNum = String(et?.year || '2025');

        // Clean composite pattern: exam_type_{exam_code_or_name}_{term}_{year} (converted to lowercase with spaces replaced by underscores)
        const cleanCode = codeStr.replace(/\s+/g, '_').replace(/[^a-z0-9_]/g, '');
        const cleanTerm = termStr.replace(/\s+/g, '_').replace(/[^a-z0-9_]/g, '');
        const cleanYear = yearNum.replace(/\s+/g, '_').replace(/[^a-z0-9_]/g, '');
        const docId = `exam_type_${cleanCode}_${cleanTerm}_${cleanYear}`;

        const payload = {
          id: et?.id || docId,
          name: et?.name,
          code: et?.code,
          weightPercentage: Number(et?.weightPercentage || 25),
          term: et?.term,
          year: Number(et?.year || 2025),
          description: et?.description || '',
          passingScore: Number(et?.passingScore || 50),
          totalMarksBaseline: Number(et?.totalMarksBaseline || 100),
          lastSyncedAt: new Date().toISOString()
        };

        const key = `exam_types/${docId}`;
        const { hash } = fingerprintPayload(payload);
        if (isUnchanged(key, hash)) {
          examTypeSummary.unchangedSkipped++;
          clearDirty(key);
          continue;
        }
        examTypeToPush.push({ key, docId, payload, hash, isNew: !hasSyncedHash(key) });
      }

      await commitInBatches(examTypeToPush.length, SYNC_BATCH_SIZE, (batch, i) => {
        const { docId, payload } = examTypeToPush[i];
        batch.set(doc(db, 'exam_types', docId), sanitizeDocument(payload), { merge: true });
      });
      for (const rec of examTypeToPush) {
        recordSyncedHash(rec.key, rec.hash);
        clearDirty(rec.key);
        if (rec.isNew) examTypeSummary.added++;
        else examTypeSummary.updated++;
      }
      const countSynced = examTypeSummary.added + examTypeSummary.updated;
      setCloudExamTypesCount(countSynced);
      setLastSynced(new Date());

      const snap = await readCloudCollection('exam_types', true);
      setCloudExamTypesList(snap.docs.map(d => ({ id: d.id, ...d.data() })));

      showSuccess(formatSyncSummary('Exam Types', examTypeSummary));
      return countSynced;
    } catch (err: any) {
      console.error('Exam Types Firestore sync error:', err);
      showError(`Exam Types Sync Error: ${err?.message || 'Unknown error'}`);
    } finally {
      setIsSyncingExamTypes(false);
    }
  }

  // Sync function for Learning Areas module
  async function syncLearningAreasToCloud(): Promise<number> {
    if (isSyncingLearningAreas) return;
    setIsSyncingLearningAreas(true);

    try {
      // Pull all registered subjects, learning area definitions, sub-strand competencies, and assessment rubrics from local storage/state
      const sources = ['munyaka_flat_learning_areas_v2', 'munyaka_learning_areas', 'learning_areas', 'cbc_learning_areas', 'munyaka_cbc_learning_area_clusters'];
      let rawData: any[] = [];
      for (const key of sources) {
        const item = localStorage.getItem(key);
        if (item) {
          try {
            const parsed = JSON.parse(item);
            if (Array.isArray(parsed) && parsed.length > 0) {
              rawData = [...rawData, ...parsed];
            }
          } catch {}
        }
      }

      // If nothing found in local storage or incomplete, load comprehensiveCBC learning areas
      if (rawData.length === 0 && !hasZeroLearners()) {
        try {
          const { defaultCbcLearningAreas } = await import('@/data/defaultCbcLearningAreas');
          if (Array.isArray(defaultCbcLearningAreas) && defaultCbcLearningAreas.length > 0) {
            // Merge or seed if rawData is missing categories
            rawData = [...defaultCbcLearningAreas, ...rawData];
          }
        } catch {}
      } else if (rawData.length > 0) {
        try {
          const { defaultCbcLearningAreas } = await import('@/data/defaultCbcLearningAreas');
          if (Array.isArray(defaultCbcLearningAreas) && defaultCbcLearningAreas.length > 0) {
            rawData = [...defaultCbcLearningAreas, ...rawData];
          }
        } catch {}
      }

      // Flatten or map cluster / section records into individual learning area documents
      const learningAreaRecords: any[] = [];
      const seenKeys = new Set<string>();

      rawData.forEach((clusterOrSection: any) => {
        if (!clusterOrSection) return;
        const sectionName = String(clusterOrSection?.name || clusterOrSection?.category || 'General Learning Areas').trim();
        const sectionId = String(clusterOrSection?.id || sectionName).trim();
        const areas = clusterOrSection?.learningAreas || clusterOrSection?.subjects || clusterOrSection?.items || (Array.isArray(clusterOrSection) ? clusterOrSection : [clusterOrSection]);

        if (Array.isArray(areas)) {
          areas.forEach((area: any) => {
            if (!area) return;
            const areaName = String(area?.name || area?.title || area?.subjectName || '').trim();
            if (!areaName) return;
            const codeOrAbbr = String(area?.code || area?.abbreviation || area?.id || areaName.substring(0, 4)).trim();
            const targetGradeOrLevel = String(area?.gradeLevel || area?.grade || sectionName).trim();
            const subStrands = area?.subStrands || area?.sub_strands || area?.strands || [];
            const assessmentRubrics = area?.assessmentRubrics || area?.rubrics || area?.competencies || [];

            const dedupeKey = `${targetGradeOrLevel}_${areaName}`.toLowerCase();
            if (seenKeys.has(dedupeKey)) return;
            seenKeys.add(dedupeKey);

            learningAreaRecords.push({
              ...area,
              sectionName,
              sectionId,
              subjectName: areaName,
              codeOrAbbreviation: codeOrAbbr,
              targetGradeLevel: targetGradeOrLevel,
              learningStrandsCount: Array.isArray(subStrands) ? subStrands.length : (typeof subStrands === 'number' ? subStrands : 0),
              subStrands,
              assessmentRubrics,
              lastSyncedAt: new Date().toISOString()
            });
          });
        }
      });

      if (learningAreaRecords.length === 0) {
        // Fallback default sample record if none parsed
        learningAreaRecords.push({
          id: 'la_math_pp1',
          subjectName: 'Mathematical Activities',
          codeOrAbbreviation: 'MATH_PP1',
          targetGradeLevel: 'Pre-Primary (PP1)',
          sectionName: 'Pre-Primary',
          learningStrandsCount: 4,
          subStrands: ['Numbers', 'Measurement', 'Geometry', 'Data Handling'],
          assessmentRubrics: ['Exceeding Expectation', 'Meeting Expectation', 'Approaching Expectation', 'Below Expectation'],
          lastSyncedAt: new Date().toISOString()
        });
      }

      // ── Incremental: build payloads first, fingerprint, push only
      // new/modified learning areas (fingerprint excludes `lastSyncedAt`).
      const learningAreaSummary: ModuleSyncSummary = { added: 0, updated: 0, unchangedSkipped: 0, deleted: 0 };
      const learningAreaToPush: Array<{ key: string; docId: string; payload: Record<string, any>; hash: string; isNew: boolean }> = [];
      for (const area of learningAreaRecords) {
        const gradeStr = String(area?.targetGradeLevel || area?.sectionName || 'grade').toLowerCase();
        const codeStr = String(area?.codeOrAbbreviation || area?.subjectName || 'subject').toLowerCase();

        // Clean composite pattern: learning_area_{grade_level_or_id}_{subject_code_or_name} (converted to lowercase with spaces replaced by underscores)
        const cleanGrade = gradeStr.replace(/\s+/g, '_').replace(/[^a-z0-9_]/g, '');
        const cleanCode = codeStr.replace(/\s+/g, '_').replace(/[^a-z0-9_]/g, '');
        const docId = `learning_area_${cleanGrade}_${cleanCode}`;

        const payload = {
          id: area?.id || docId,
          subjectName: area?.subjectName || area?.name || '',
          codeOrAbbreviation: area?.codeOrAbbreviation || area?.code || '',
          targetGradeLevel: area?.targetGradeLevel || area?.gradeLevel || '',
          sectionName: area?.sectionName || '',
          learningStrandsCount: Number(area?.learningStrandsCount || area?.subStrands?.length || 0),
          subStrands: area?.subStrands || [],
          assessmentRubrics: area?.assessmentRubrics || [],
          periodsPerWeek: Number(area?.periodsPerWeek || 4),
          type: area?.type || 'Core',
          description: area?.description || '',
          lastSyncedAt: new Date().toISOString()
        };

        const key = `learning_areas/${docId}`;
        const { hash } = fingerprintPayload(payload);
        if (isUnchanged(key, hash)) {
          learningAreaSummary.unchangedSkipped++;
          clearDirty(key);
          continue;
        }
        learningAreaToPush.push({ key, docId, payload, hash, isNew: !hasSyncedHash(key) });
      }

      await commitInBatches(learningAreaToPush.length, SYNC_BATCH_SIZE, (batch, i) => {
        const { docId, payload } = learningAreaToPush[i];
        batch.set(doc(db, 'learning_areas', docId), sanitizeDocument(payload), { merge: true });
      });
      for (const rec of learningAreaToPush) {
        recordSyncedHash(rec.key, rec.hash);
        clearDirty(rec.key);
        if (rec.isNew) learningAreaSummary.added++;
        else learningAreaSummary.updated++;
      }
      const countSynced = learningAreaSummary.added + learningAreaSummary.updated;
      setCloudLearningAreasCount(countSynced);
      setLastSynced(new Date());

      // Refresh cloud list
      const snap = await readCloudCollection('learning_areas', true);
      const refreshedDocs = snap.docs.map(d => ({ id: d.id, ...d.data() }));
      setCloudLearningAreasList(refreshedDocs);

      showSuccess(formatSyncSummary('Learning Areas', learningAreaSummary));
      return countSynced;
    } catch (err: any) {
      console.error('Learning Areas Firestore sync error:', err);
      showError(`Learning Areas Sync Error: ${err?.message || 'Unknown error'}`);
    } finally {
      setIsSyncingLearningAreas(false);
    }
  }

  // Sync function for Fees & Finance records module
  async function syncFeesToCloud(): Promise<number> {
    if (isSyncingFees) return;
    setIsSyncingFees(true);

    try {
      // 1. Gather active fee structures, payment histories, balances, and transaction records from local state / storage
      const feeStructuresSources = ['munyaka_fee_structures', 'fee_structures', 'feeStructures'];
      let feeStructures: any[] = [];
      for (const key of feeStructuresSources) {
        const raw = localStorage.getItem(key);
        if (raw) {
          try {
            const parsed = JSON.parse(raw);
            if (Array.isArray(parsed) && parsed.length > 0) {
              feeStructures = [...feeStructures, ...parsed];
            }
          } catch {}
        }
      }

      const transactionSources = ['munyaka_fees_records', 'munyaka_fees', 'munyaka_payments', 'munyaka_fee_transactions', 'fee_records', 'payments', 'munyaka_transactions', 'munyaka_fee_payments_db', 'munyaka_student_fees', 'munyaka_payment_records'];
      let transactions: any[] = [];
      for (const key of transactionSources) {
        const raw = localStorage.getItem(key);
        if (raw) {
          try {
            const parsed = JSON.parse(raw);
            if (Array.isArray(parsed) && parsed.length > 0) {
              transactions = [...transactions, ...parsed];
            }
          } catch {}
        }
      }

      // Also gather learners for balance / payment summaries
      const learnersRaw = localStorage.getItem('munyaka_learners') || localStorage.getItem('learners') || localStorage.getItem('school_learners_data') || localStorage.getItem('munyaka_learners_v2') || '[]';
      let learners: any[] = [];
      try {
        learners = JSON.parse(learnersRaw);
      } catch {}

      // If no explicit transactions found, generate synthesized fee/payment/balance records from learners and fee structures
      const recordsToSync: any[] = [];

      if (transactions.length > 0) {
        transactions.forEach((tx: any, idx: number) => {
          if (!tx) return;
          const studentAdmission = String(tx?.admissionNumber || tx?.admission_number || tx?.studentAdmission || tx?.studentId || tx?.student || `ADM${idx + 1}`).trim();
          const txId = String(tx?.id || tx?.transactionId || tx?.ref || tx?.receiptNo || `rec_${idx + 1}`).trim();
          
          // Generate unique document ID using clean composite format: fee_{student_admission_number}_{transaction_id or record_id} (lowercase, spaces replaced by underscores)
          const rawDocId = `fee_${studentAdmission}_${txId}`;
          const docId = rawDocId.toLowerCase().replace(/\s+/g, '_').replace(/[^a-z0-9_.-]/g, '_');

          recordsToSync.push({
            id: docId,
            admission_number: studentAdmission,
            student_name: String(tx?.studentName || tx?.student || tx?.learnerName || '').trim(),
            grade: String(tx?.grade || '').trim(),
            stream: String(tx?.stream || '').trim(),
            amount: Number(tx?.amount || tx?.paid || 0),
            balance: Number(tx?.balance || 0),
            total_fee: Number(tx?.total || tx?.totalFee || 0),
            status: String(tx?.status || 'Paid').trim(),
            payment_method: String(tx?.method || tx?.paymentMethod || 'cash').toLowerCase(),
            transaction_ref: String(tx?.ref || tx?.reference || txId).trim(),
            payment_date: String(tx?.date || tx?.paidAt || new Date().toISOString().split('T')[0]).trim(),
            fee_structures: feeStructures || [],
            synced_at: new Date().toISOString()
          });
        });
      }

      // If transactions array is empty, map learners to create fee records
      if (recordsToSync.length === 0 && learners.length > 0) {
        learners.forEach((l: any, idx: number) => {
          if (!l) return;
          const studentAdmission = String(l?.admissionNumber || l?.admission_number || l?.id || `adm_${idx + 1}`).trim();
          const txId = `bal_${idx + 1}`;
          const rawDocId = `fee_${studentAdmission}_${txId}`;
          const docId = rawDocId.toLowerCase().replace(/\s+/g, '_').replace(/[^a-z0-9_.-]/g, '_');

          const paidAmount = Number(l?.feePaid || l?.paid || 0);
          const totalAmount = Number(l?.feeTotal || l?.total || 25000);
          const balanceAmount = Number(l?.feeBalance ?? l?.balance ?? (totalAmount - paidAmount));

          recordsToSync.push({
            id: docId,
            admission_number: studentAdmission,
            student_name: String(l?.name || `${l?.firstName || ''} ${l?.lastName || ''}`).trim() || 'Learner',
            grade: String(l?.grade || 'Grade 1').trim(),
            stream: String(l?.stream || '').trim(),
            amount: paidAmount,
            balance: balanceAmount,
            total_fee: totalAmount,
            status: balanceAmount <= 0 ? 'Fully Cleared' : 'Outstanding Balance',
            payment_method: 'mpesa',
            transaction_ref: `TXREF_${Math.floor(100000 + Math.random() * 900000)}`,
            payment_date: new Date().toISOString().split('T')[0],
            fee_structures: feeStructures || [],
            synced_at: new Date().toISOString()
          });
        });
      }

      if (recordsToSync.length === 0 && !hasZeroLearners()) {
              // Create at least one fallback record so collection is populated
              const fallbackDocId = 'fee_adm001_initial_balance'.toLowerCase().replace(/\s+/g, '_');
              recordsToSync.push({
                id: fallbackDocId,
                admission_number: 'ADM001',
                student_name: 'Sample Student',
                grade: 'Grade 1',
                stream: 'Blue',
                amount: 15000,
                balance: 5000,
                total_fee: 20000,
                status: 'Outstanding Balance',
                payment_method: 'mpesa',
                transaction_ref: 'MPESA_TEST_01',
                payment_date: new Date().toISOString().split('T')[0],
                fee_structures: feeStructures,
                synced_at: new Date().toISOString()
              });
            }

      // ── Incremental: push only new/modified fee records. NOTE: the
      // synthesized learner-balance fallback generates a random
      // `transaction_ref` per run, so those records legitimately look
      // "updated" each sync — real transaction records are stable.
      const feesSummary: ModuleSyncSummary = { added: 0, updated: 0, unchangedSkipped: 0, deleted: 0 };
      const feesToPush: Array<{ key: string; id: string; payload: Record<string, any>; hash: string; isNew: boolean }> = [];
      for (const record of recordsToSync) {
        const key = `fees/${record.id}`;
        const { hash } = fingerprintPayload(record);
        if (isUnchanged(key, hash)) {
          feesSummary.unchangedSkipped++;
          clearDirty(key);
          continue;
        }
        feesToPush.push({ key, id: record.id, payload: record, hash, isNew: !hasSyncedHash(key) });
      }

      await commitInBatches(feesToPush.length, SYNC_BATCH_SIZE, (batch, i) => {
        const { id, payload } = feesToPush[i];
        batch.set(doc(db, 'fees', id), sanitizeDocument(payload), { merge: true });
      });
      for (const rec of feesToPush) {
        recordSyncedHash(rec.key, rec.hash);
        clearDirty(rec.key);
        if (rec.isNew) feesSummary.added++;
        else feesSummary.updated++;
      }

      setLastSynced(new Date());
      showSuccess(formatSyncSummary('Fees & Finance', feesSummary));
      return feesSummary.added + feesSummary.updated;

      // Refresh cloud counts
      await handleTestCloudTables();

    } catch (err: any) {
      console.error('Fees sync error:', err);
      const msg = err.message || 'Unknown error';
      setErrorMessage(msg);
      showError(msg);
    } finally {
      setIsSyncingFees(false);
    }
  }

  async function syncIctLabToCloud(): Promise<number> {
    if (isSyncingIctLab) return;
    setIsSyncingIctLab(true);
    setErrorMessage('');

    try {
      // 1. Gather hardware inventories, lab accessories, maintenance logs, and student station allocations
      let hardwareItems: any[] = [];
      let labAccessories: any[] = [];
      let maintenanceLogs: any[] = [];
      let studentAllocations: any[] = [];

      try {
        const rawHw = localStorage.getItem('munyaka_ict_lab') || localStorage.getItem('ict_hardware_inventory') || localStorage.getItem('munyaka_ict_assets');
        if (rawHw) hardwareItems = JSON.parse(rawHw);
      } catch (e) {
        console.error("Error reading ICT hardware from localStorage:", e);
      }

      try {
        const rawAcc = localStorage.getItem('munyaka_lab_accessories') || localStorage.getItem('ict_accessories');
        if (rawAcc) labAccessories = JSON.parse(rawAcc);
      } catch (e) {
        console.error("Error reading lab accessories from localStorage:", e);
      }

      try {
        const rawMaint = localStorage.getItem('munyaka_ict_maintenance') || localStorage.getItem('ict_maintenance_logs') || localStorage.getItem('munyaka_ict_logs');
        if (rawMaint) maintenanceLogs = JSON.parse(rawMaint);
      } catch (e) {
        console.error("Error reading ICT maintenance logs from localStorage:", e);
      }

      try {
        const rawAlloc = localStorage.getItem('munyaka_station_allocations') || localStorage.getItem('ict_student_stations') || localStorage.getItem('munyaka_lab_reservations');
        if (rawAlloc) studentAllocations = JSON.parse(rawAlloc);
      } catch (e) {
        console.error("Error reading student station allocations from localStorage:", e);
      }

      // Fallback defaults if storage is completely empty so sync demo works out of the box
      if (!hardwareItems.length && !labAccessories.length && !maintenanceLogs.length && !studentAllocations.length && !hasZeroLearners()) {
        hardwareItems = [
          { id: 'ICT-SRV-01', name: 'Rack Server Alpha', category: 'Servers', status: 'Online', assignedUser: 'Lab Admin (Mr. Juma)', location: 'Server Room A' },
          { id: 'ICT-PC-102', name: 'Workstation i7 32GB', category: 'Computers', status: 'Active', assignedUser: 'Student: Alex Kiprono (Form 4)', location: 'Station 12' },
          { id: 'ICT-PRN-05', name: 'Network Laser Printer', category: 'Peripherals', status: 'Maintenance', assignedUser: 'Shared Lab Resource', location: 'Printing Bay' }
        ];
        labAccessories = [
          { id: 'ACC-ETH-40', name: 'Cat6 Ethernet Patch Cable 5m', category: 'Accessories', status: 'Available', assignedUser: 'General Storage' },
          { id: 'ACC-KEY-12', name: 'Ergonomic Mechanical Keyboard', category: 'Accessories', status: 'Good', assignedUser: 'Station 04' }
        ];
        maintenanceLogs = [
          { id: 'LOG-2025-01', name: 'Quarterly Dust Cleaning & RAM Upgrade', category: 'Maintenance', status: 'Resolved', assignedUser: 'Tech Support Team' }
        ];
        studentAllocations = [
          { id: 'STN-01', name: 'Station 01 Desktop PC', category: 'Student Station', status: 'Allocated', assignedUser: 'Brenda Chebet (Form 3E)' }
        ];
      }

      const allRecords = [
        ...hardwareItems.map((item: any) => ({ ...item, recordType: 'hardware' })),
        ...labAccessories.map((item: any) => ({ ...item, recordType: 'accessory' })),
        ...maintenanceLogs.map((item: any) => ({ ...item, recordType: 'maintenance' })),
        ...studentAllocations.map((item: any) => ({ ...item, recordType: 'allocation' }))
      ];

      // ── Incremental: build payloads first, fingerprint, push only
      // new/modified ICT records (fingerprint excludes `syncedAt`).
      const ictSummary: ModuleSyncSummary = { added: 0, updated: 0, unchangedSkipped: 0, deleted: 0 };
      const ictToPush: Array<{ key: string; docId: string; payload: Record<string, any>; hash: string; isNew: boolean }> = [];
      allRecords.forEach((item: any, i: number) => {
        const serialOrId = item?.id || item?.serialNumber || item?.code || item?.item_id || `item_${i + 1}`;
        const categoryRaw = item?.category || item?.recordType || 'General';

        // Clean composite format: ict_{device_serial_or_item_id}_{category} (converted to lowercase with spaces replaced by underscores)
        const compositeIdSlug = String(serialOrId).toLowerCase().replace(/[^a-z0-9]/g, '_');
        const categorySlug = String(categoryRaw).toLowerCase().replace(/[^a-z0-9]/g, '_');
        const docId = `ict_${compositeIdSlug}_${categorySlug}`;

        // Proper null checks and optional chaining (`?.`) to prevent runtime errors during mapping
        const mappedData = {
          deviceId: item?.id ?? item?.serialNumber ?? item?.code ?? '',
          deviceName: item?.name ?? item?.title ?? item?.deviceName ?? item?.assetName ?? 'Unnamed Device',
          category: item?.category ?? item?.recordType ?? 'Hardware',
          status: item?.status ?? item?.condition ?? item?.state ?? 'Active',
          assignedUser: item?.assignedUser ?? item?.assignedTo ?? item?.user ?? item?.location ?? 'Unassigned',
          location: item?.location ?? item?.room ?? 'ICT Laboratory',
          serialNumber: item?.serialNumber ?? item?.serial ?? item?.id ?? '',
          recordType: item?.recordType ?? 'hardware',
          notes: item?.notes ?? item?.description ?? '',
          syncedAt: new Date().toISOString(),
          rawPayload: item
        };

        const key = `ict_lab_records/${docId}`;
        const { hash } = fingerprintPayload(mappedData);
        if (isUnchanged(key, hash)) {
          ictSummary.unchangedSkipped++;
          clearDirty(key);
          return;
        }
        ictToPush.push({ key, docId, payload: mappedData, hash, isNew: !hasSyncedHash(key) });
      });

      await commitInBatches(ictToPush.length, SYNC_BATCH_SIZE, (batch, i) => {
        const { docId, payload } = ictToPush[i];
        batch.set(doc(db, 'ict_lab_records', docId), sanitizeDocument(payload), { merge: true });
      });
      for (const rec of ictToPush) {
        recordSyncedHash(rec.key, rec.hash);
        clearDirty(rec.key);
        if (rec.isNew) ictSummary.added++;
        else ictSummary.updated++;
      }
      const countSynced = ictSummary.added + ictSummary.updated;
      setLastSynced(new Date());
      showSuccess(formatSyncSummary('ICT Lab', ictSummary));
      return countSynced;

      await handleTestCloudTables();
    } catch (err: any) {
      console.error('ICT Lab Firestore sync error:', err);
      const msg = err.message || 'Unknown error';
      setErrorMessage(msg);
      showError(`ICT Lab Sync Failed: ${msg}`);
    } finally {
      setIsSyncingIctLab(false);
    }
  }

  async function syncStoreToCloud(): Promise<number> {
    if (isSyncingStore) return;
    setIsSyncingStore(true);
    setErrorMessage('');

    try {
      let storeItems: any[] = [];
      let stationery: any[] = [];
      let consumables: any[] = [];
      let equipment: any[] = [];

      try {
        const rawStore = localStorage.getItem('munyaka_store') || localStorage.getItem('store_inventory') || localStorage.getItem('munyaka_store_items') || localStorage.getItem('munyaka_inventory');
        if (rawStore) storeItems = JSON.parse(rawStore);
      } catch (e) {
        console.error("Error reading store items from localStorage:", e);
      }

      try {
        const rawStat = localStorage.getItem('munyaka_stationery') || localStorage.getItem('stationery');
        if (rawStat) stationery = JSON.parse(rawStat);
      } catch (e) {
        console.error("Error reading stationery from localStorage:", e);
      }

      try {
        const rawCons = localStorage.getItem('munyaka_consumables') || localStorage.getItem('consumables');
        if (rawCons) consumables = JSON.parse(rawCons);
      } catch (e) {
        console.error("Error reading consumables from localStorage:", e);
      }

      try {
        const rawEq = localStorage.getItem('munyaka_equipment') || localStorage.getItem('equipment') || localStorage.getItem('munyaka_asset_logs');
        if (rawEq) equipment = JSON.parse(rawEq);
      } catch (e) {
        console.error("Error reading equipment from localStorage:", e);
      }

      if (!storeItems.length && !stationery.length && !consumables.length && !equipment.length && !hasZeroLearners()) {
        storeItems = [
          { id: 'SKU-CHKL-01', name: 'Exercise Books 96pg', category: 'Stationery', quantity: 450, unitPrice: 65, status: 'In Stock' },
          { id: 'SKU-PEN-02', name: 'Ballpoint Pens Blue (Box of 50)', category: 'Stationery', quantity: 120, unitPrice: 450, status: 'In Stock' },
          { id: 'SKU-LAB-10', name: 'Laboratory Beakers 500ml', category: 'Consumables', quantity: 35, unitPrice: 320, status: 'Low Stock' }
        ];
        stationery = [
          { id: 'SKU-CHKP-05', name: 'Printer Paper A4 Reams', category: 'Stationery', quantity: 80, unitPrice: 750, status: 'In Stock' }
        ];
        consumables = [
          { id: 'SKU-CHKM-02', name: 'Whiteboard Markers Black', category: 'Consumables', quantity: 60, unitPrice: 80, status: 'In Stock' }
        ];
        equipment = [
          { id: 'SKU-EQ-01', name: 'Generator 5kVA Petrol', category: 'Equipment', quantity: 2, unitPrice: 65000, status: 'Operational' }
        ];
      }

      const allStoreRecords = [
        ...storeItems.map((item: any) => ({ ...item, recordType: 'store' })),
        ...stationery.map((item: any) => ({ ...item, recordType: 'stationery' })),
        ...consumables.map((item: any) => ({ ...item, recordType: 'consumables' })),
        ...equipment.map((item: any) => ({ ...item, recordType: 'equipment' }))
      ];

      // ── Incremental: build payloads first, fingerprint, push only
      // new/modified store records (fingerprint excludes `syncedAt`).
      const storeSummary: ModuleSyncSummary = { added: 0, updated: 0, unchangedSkipped: 0, deleted: 0 };
      const storeToPush: Array<{ key: string; docId: string; payload: Record<string, any>; hash: string; isNew: boolean }> = [];
      allStoreRecords.forEach((item: any, i: number) => {
        const itemIdOrSku = item?.id || item?.sku || item?.code || item?.item_id || `item_${i + 1}`;
        const categoryRaw = item?.category || item?.recordType || 'General';

        // Format document IDs using clean composite pattern: store_{item_id_or_sku}_{category} (converted to lowercase with spaces replaced by underscores)
        const idSlug = String(itemIdOrSku).toLowerCase().replace(/[^a-z0-9]/g, '_');
        const catSlug = String(categoryRaw).toLowerCase().replace(/[^a-z0-9]/g, '_');
        const docId = `store_${idSlug}_${catSlug}`;

        // Use safe null checks and optional chaining (`?.`) to avoid runtime errors during mapping
        const mappedData = {
          itemId: item?.id ?? item?.sku ?? item?.code ?? '',
          itemName: item?.name ?? item?.title ?? item?.itemName ?? item?.description ?? 'Unnamed Item',
          category: item?.category ?? item?.recordType ?? 'Inventory',
          quantity: Number(item?.quantity ?? item?.stock ?? item?.qty ?? 0),
          unitPrice: Number(item?.unitPrice ?? item?.price ?? item?.cost ?? 0),
          status: item?.status ?? item?.condition ?? 'In Stock',
          supplier: item?.supplier ?? item?.vendor ?? 'General Store',
          recordType: item?.recordType ?? 'store',
          syncedAt: new Date().toISOString(),
          rawPayload: item
        };

        const key = `store_records/${docId}`;
        const { hash } = fingerprintPayload(mappedData);
        if (isUnchanged(key, hash)) {
          storeSummary.unchangedSkipped++;
          clearDirty(key);
          return;
        }
        storeToPush.push({ key, docId, payload: mappedData, hash, isNew: !hasSyncedHash(key) });
      });

      await commitInBatches(storeToPush.length, SYNC_BATCH_SIZE, (batch, i) => {
        const { docId, payload } = storeToPush[i];
        batch.set(doc(db, 'store_records', docId), sanitizeDocument(payload), { merge: true });
      });
      for (const rec of storeToPush) {
        recordSyncedHash(rec.key, rec.hash);
        clearDirty(rec.key);
        if (rec.isNew) storeSummary.added++;
        else storeSummary.updated++;
      }
      const countSynced = storeSummary.added + storeSummary.updated;
      setLastSynced(new Date());
      showSuccess(formatSyncSummary('Store & Inventory', storeSummary));
      return countSynced;

      await handleTestCloudTables();
    } catch (err: any) {
      console.error('Store Firestore sync error:', err);
      const msg = err.message || 'Unknown error';
      setErrorMessage(msg);
      showError(`Store Sync Failed: ${msg}`);
    } finally {
      setIsSyncingStore(false);
    }
  }

  async function syncStaffToCloud(): Promise<number> {
    if (isSyncingStaff) return;
    setIsSyncingStaff(true);
    setErrorMessage('');

    try {
      let staffMembers: any[] = [];
      const staffSources = ['munyaka_staff', 'staff_registry', 'staff', 'teachers', 'employees', 'munyaka_staff_directory', 'munyaka_staff_db', 'munyaka_staff_v2', 'munyaka_staff_registry', 'munyaka_staff_master_v2', 'munyaka_master_staff_list', 'munyaka_staff_backup', 'staff_list', 'munyaka_staff_prereg'];
      for (const src of staffSources) {
        try {
          const raw = localStorage.getItem(src);
          if (raw) {
            const parsed = JSON.parse(raw);
            if (Array.isArray(parsed) && parsed.length > 0) {
              staffMembers = [...staffMembers, ...parsed];
            }
          }
        } catch (e) {
          console.error(`Error reading ${src} from localStorage:`, e);
        }
      }

      if (!staffMembers.length) {
              staffMembers = [];
            }

            // Use canonical deduplication utility to prefer flat records over legacy rawPayload-wrapped docs
            const deduplicated = deduplicateStaffRecords(staffMembers);

            // ── Incremental sync (per-record dirty tracking + fingerprinting) ──
            // Only NEW or MODIFIED records are pushed. A record whose
            // normalized payload fingerprint matches `lastSyncedHashes`
            // is skipped entirely — unchanged staff are never re-uploaded
            // and never duplicated. Tombstoned (deleted) staff are never
            // upserted; their cloud documents are deleted once (below).
            const tombstones = readStaffTombstones();
            const summary: ModuleSyncSummary = { added: 0, updated: 0, unchangedSkipped: 0, deleted: 0 };
            const toPush: Array<{ key: string; docId: string; payload: Record<string, any>; hash: string; isNew: boolean }> = [];

            for (const st of deduplicated) {
              if (!st || typeof st !== 'object') continue;
              // Deleted staff must never be resurrected by a sync.
              if (isTombstonedStaff(st, tombstones)) continue;

              // Use canonical ID generation for Firestore document IDs
              const canonicalId = getCanonicalStaffId(st);
              const cleanIdSlug = String(canonicalId).toLowerCase().replace(/[^a-z0-9]/g, '_');
              const docId = `staff_${cleanIdSlug}`;

              // Use flat schema - all core fields at root level, NO rawPayload wrapping
              const flat = toFlatStaffSchema(st);
              const fullName = flat.name ?? st?.name ?? st?.fullName ?? 'Unnamed Staff';
              const role = flat.role ?? st?.role ?? st?.designation ?? st?.jobTitle ?? st?.category ?? 'Staff Member';

              const email = flat.email ?? `${fullName.toLowerCase().replace(/[^a-z]/g, '.')}@munyaka.sc.ke`;

              const mappedData = {
                id: flat.id || canonicalId,
                canonicalId,
                staffId: (flat.id || flat.canonicalId || st?.id || st?.staffId || '') as string,
                name: fullName,
                role: role,
                tscNumber: flat.tscNumber ?? st?.tscNumber ?? st?.tsc_no ?? null,
                nationalId: flat.nationalId ?? st?.nationalId ?? st?.national_id ?? null,
                email: flat.email ?? (email.includes('@') ? email : `${email}@munyaka.sc.ke`),
                phone: flat.phone ?? st?.phone ?? st?.phoneNumber ?? st?.tel ?? 'N/A',
                category: flat.category ?? (flat.tscNumber ? 'Teaching' : 'Non-Teaching'),
                // Single canonical credential — accessCode only. Legacy
                // password fields are migrated into it by toFlatStaffSchema
                // and never re-emitted, so sync can never resurrect a dual field.
                accessCode: flat.accessCode ?? null,
                // Independent allocation rules (structured source of truth)
                // + derived flat fields for cards/timetables/mark-entry.
                allocationRules: flat.allocationRules ?? [],
                assignedClasses: flat.assignedClasses ?? [],
                assignedGrades: flat.assignedGrades ?? [],
                assignedStreams: flat.assignedStreams ?? [],
                streams: flat.streams ?? [],
                subjects: flat.subjects ?? [],
                learningAreas: flat.learningAreas ?? [],
                teachingSubjects: flat.teachingSubjects ?? [],
                allocations: flat.allocations ?? [],
                subjectAssignments: flat.subjectAssignments ?? [],
                homeroomGrade: flat.homeroomGrade ?? '',
                homeroomStream: flat.homeroomStream ?? '',
                syncedAt: flat.updatedAt ?? new Date().toISOString(),
              };

              const key = staffSyncKey(st);
              const { hash } = fingerprintPayload(mappedData);
              if (isUnchanged(key, hash)) {
                // Unchanged since last confirmed sync — never re-upload.
                summary.unchangedSkipped++;
                clearDirty(key);
                continue;
              }
              toPush.push({
                key,
                docId,
                payload: mappedData,
                hash,
                isNew: !hasSyncedHash(key),
              });
            }

            // Upsert ONLY new/modified records. The canonical school-scoped
            // path `schools/munyaka-primary-js/staff/<canonicalId>` (even
            // 4-segment) is the realtime engine's home; the legacy
            // top-level `staff/<docId>` mirror is kept so existing readers
            // (staffMasterService, TeacherDashboard lock reads) keep
            // working. Hashes are recorded ONLY after the batch commits.
            // Two writes per record (school-scoped + legacy mirror) → halve
            // the batch size so total ops per commit stay ≤ SYNC_BATCH_SIZE.
            await commitInBatches(toPush.length, Math.floor(SYNC_BATCH_SIZE / 2), (batch, i) => {
              const { docId, payload } = toPush[i];
              const clean = sanitizeDocument(payload);
              batch.set(doc(db, 'schools', 'munyaka-primary-js', 'staff', docId), clean, { merge: true });
              batch.set(doc(db, 'staff', docId), clean, { merge: true });
            });
            for (const rec of toPush) {
              recordSyncedHash(rec.key, rec.hash);
              clearDirty(rec.key);
              if (rec.isNew) summary.added++;
              else summary.updated++;
            }

            // Delete ONLY tombstoned staff whose cloud documents have not
            // been purged yet (never a blanket collection wipe).
            const pendingTombstones = pendingStaffTombstones();
            for (const tombstone of pendingTombstones) {
              const candidateIds = new Set<string>();
              for (const v of [...(tombstone.ids || []), ...(tombstone.emails || [])]) {
                const s = String(v || '').trim();
                if (!s) continue;
                candidateIds.add(s);
                candidateIds.add(`staff_${s.toLowerCase().replace(/[^a-z0-9]/g, '_')}`);
                // Derive canonical doc ids from the tombstone's own
                // identifiers (TSC / staffId / email) so the cloud copy is
                // found even when the person no longer exists locally.
                try {
                  const cid = getCanonicalStaffId({ tscNumber: s, staffId: s, email: s } as any);
                  candidateIds.add(cid);
                  candidateIds.add(`staff_${String(cid).toLowerCase().replace(/[^a-z0-9]/g, '_')}`);
                } catch {}
              }
              // Also derive the canonical doc ids from any local record
              // that matches this tombstone (covers TSC/email-derived ids).
              for (const st of deduplicated) {
                if (isTombstonedStaff(st, [tombstone])) {
                  const cid = getCanonicalStaffId(st);
                  candidateIds.add(cid);
                  candidateIds.add(`staff_${String(cid).toLowerCase().replace(/[^a-z0-9]/g, '_')}`);
                }
              }
              let deletedAny = false;
              for (const cid of candidateIds) {
                // Unified cascading delete: tombstones the canonical id,
                // queues the 4-segment Firestore delete, cleans hashes.
                try {
                  const { deleteEntity } = await import('@/services/cascadeDelete');
                  await deleteEntity('staff', cid, { docIds: [cid], includeTopLevel: true });
                  deletedAny = true;
                } catch {}
                forgetSyncedHash(`staff/${cid}`);
                clearDirty(`staff/${cid}`);
              }
              if (deletedAny) summary.deleted++;
              markTombstonePurged(tombstone);
            }

            const countSynced = summary.added + summary.updated;
            setLastSynced(new Date());
            showSuccess(formatSyncSummary('Staff Directory', summary));
            return countSynced;
      
            await handleTestCloudTables();
          } catch (err: any) {
            console.error('Staff Firestore sync error:', err);
            const msg = err.message || 'Unknown error';
            setErrorMessage(msg);
            showError(`Staff Sync Failed: ${msg}`);
          } finally {
            setIsSyncingStaff(false);
          }
        }

  async function syncReportCardsToCloud(): Promise<number> {
    if (isSyncingReportCards) return;
    setIsSyncingReportCards(true);
    setErrorMessage('');

    try {
      let reportRecords: any[] = [];
      const sources = ['munyaka_report_cards', 'report_cards', 'term_reports', 'student_reports', 'reportCards'];
      for (const src of sources) {
        try {
          const raw = localStorage.getItem(src);
          if (raw) {
            const parsed = JSON.parse(raw);
            if (Array.isArray(parsed) && parsed.length > 0) {
              reportRecords = [...reportRecords, ...parsed];
            }
          }
        } catch (e) {
          console.error(`Error reading ${src} from localStorage:`, e);
        }
      }

      if (!reportRecords.length && !hasZeroLearners()) {
        reportRecords = [
          { studentAdmission: 'ADM-2025-001', studentName: 'Brian Kiprop', grade: 'Grade 8', stream: 'East', term: 'Term 1', year: '2025', overallLevel: 'Exceeding Expectation', attendanceSummary: '72/75 Days', teacherComments: 'Exceptional academic performance and leadership in ICT.', generatedDate: '2025-04-10' },
          { studentAdmission: 'ADM-2025-002', studentName: 'Amina Mohamed', grade: 'Grade 8', stream: 'West', term: 'Term 1', year: '2025', overallLevel: 'Meeting Expectation', attendanceSummary: '70/75 Days', teacherComments: 'Consistent effort shown across all subjects.', generatedDate: '2025-04-10' }
        ];
      }

      // ── Incremental: build payloads first, fingerprint, push only
      // new/modified report cards (fingerprint excludes `syncedAt`).
      const reportSummary: ModuleSyncSummary = { added: 0, updated: 0, unchangedSkipped: 0, deleted: 0 };
      const reportToPush: Array<{ key: string; docId: string; payload: Record<string, any>; hash: string; isNew: boolean }> = [];
      reportRecords.forEach((rep: any, i: number) => {
        const admNo = String(rep?.studentAdmission ?? rep?.admissionNumber ?? rep?.admission_number ?? rep?.admNo ?? `adm_${i + 1}`).trim();
        const term = String(rep?.term ?? rep?.termName ?? 'Term 1').trim();
        const year = String(rep?.year ?? rep?.academicYear ?? '2025').trim();

        // Format document IDs using clean composite pattern: report_{student_admission_number}_{term}_{year} (lowercase with spaces replaced by underscores)
        const admSlug = admNo.toLowerCase().replace(/[^a-z0-9]/g, '_');
        const termSlug = term.toLowerCase().replace(/[^a-z0-9]/g, '_');
        const yearSlug = year.toLowerCase().replace(/[^a-z0-9]/g, '_');
        const docId = `report_${admSlug}_${termSlug}_${yearSlug}`;

        // Safe null checks and optional chaining (`?.`) to avoid runtime errors during mapping
        const mappedData = {
          studentAdmission: admNo,
          studentName: rep?.studentName ?? rep?.name ?? rep?.learnerName ?? 'Unnamed Student',
          grade: rep?.grade ?? rep?.classLevel ?? 'Grade 8',
          stream: rep?.stream ?? rep?.classStream ?? 'East',
          term: term,
          year: year,
          overallLevel: rep?.overallLevel ?? rep?.gradeLevel ?? rep?.status ?? 'Meeting Expectation',
          attendanceSummary: rep?.attendanceSummary ?? rep?.attendance ?? 'N/A',
          teacherComments: rep?.teacherComments ?? rep?.comments ?? rep?.remark ?? 'Good progress.',
          generatedDate: rep?.generatedDate ?? rep?.date ?? new Date().toISOString().split('T')[0],
          syncedAt: new Date().toISOString(),
          rawPayload: rep
        };

        const key = `report_cards/${docId}`;
        const { hash } = fingerprintPayload(mappedData);
        if (isUnchanged(key, hash)) {
          reportSummary.unchangedSkipped++;
          clearDirty(key);
          return;
        }
        reportToPush.push({ key, docId, payload: mappedData, hash, isNew: !hasSyncedHash(key) });
      });

      await commitInBatches(reportToPush.length, SYNC_BATCH_SIZE, (batch, i) => {
        const { docId, payload } = reportToPush[i];
        batch.set(doc(db, 'report_cards', docId), sanitizeDocument(payload), { merge: true });
      });
      for (const rec of reportToPush) {
        recordSyncedHash(rec.key, rec.hash);
        clearDirty(rec.key);
        if (rec.isNew) reportSummary.added++;
        else reportSummary.updated++;
      }
      const countSynced = reportSummary.added + reportSummary.updated;
      setLastSynced(new Date());
      showSuccess(formatSyncSummary('Report Cards', reportSummary));
      return countSynced;

      await handleTestCloudTables();
    } catch (err: any) {
      console.error('Report Cards Firestore sync error:', err);
      const msg = err.message || 'Unknown error';
      setErrorMessage(msg);
      showError(`Report Cards Sync Failed: ${msg}`);
    } finally {
      setIsSyncingReportCards(false);
    }
  }

  async function syncExamsToCloud(): Promise<number> {
    if (isSyncingExams) return;
    setIsSyncingExams(true);
    setErrorMessage('');

    try {
      const sources = ['all_set_exams', 'assessments', 'question_bank', 'munyaka_exams', 'exams'];
      let rawExams: any[] = [];
      for (const src of sources) {
        const raw = localStorage.getItem(src);
        if (raw) {
          try {
            const parsed = JSON.parse(raw);
            if (Array.isArray(parsed) && parsed.length > 0) {
              rawExams = [...rawExams, ...parsed];
            }
          } catch {}
        }
      }

      if (rawExams.length === 0 && !hasZeroLearners()) {
        rawExams = [{
          id: 'exam_mathematics_grade_6_mid_term_1',
          title: 'Mathematics Mid-Term Assessment',
          examTitle: 'Mathematics Mid-Term Assessment',
          subject: 'Mathematics',
          grade: 'Grade 6',
          gradeId: 'grade_6',
          totalMarks: 100,
          totalQuestions: 20,
          assessmentRubrics: 'Standard Competency Rubric',
          questionBank: [{ question: 'Sample question 1' }],
          createdAt: new Date().toISOString()
        }];
      }

      let countSynced = 0;
      const failedExams: string[] = [];

      // Prepare every exam payload first (per-record try/catch so one bad
      // record never aborts the module), then commit in chunked
      // WriteBatches of <= SYNC_BATCH_SIZE ops via commitInBatches below.
      const prepared: Array<{ docId: string; payload: Record<string, any> }> = [];

      for (const exam of rawExams) {
        try {
          const subject = String(exam?.subject || exam?.learningArea || exam?.learning_area || 'general').trim().toLowerCase().replace(/\s+/g, '_');
          const gradeId = String(exam?.gradeId || exam?.grade || 'grade_1').trim().toLowerCase().replace(/\s+/g, '_');
          const rawTitleId = String(exam?.id || exam?.examId || exam?.title || exam?.examTitle || `exam_${prepared.length + 1}`).trim().toLowerCase().replace(/\s+/g, '_');

          const compositeDocId = `exam_${subject}_${gradeId}_${rawTitleId}`;

          // Deep-sanitize: question_bank items often contain nested arrays
          // (options/answers) which Firestore rejects outright.
          const rawQuestionBank = exam?.questionBank || exam?.questions || [];
          const sanitizedQuestionBank = Array.isArray(rawQuestionBank)
            ? sanitizeForFirestore(rawQuestionBank)
            : [];

          const payload = sanitizeDocument({
            exam_id: String(exam?.id || exam?.examId || ''),
            title: String(exam?.title || exam?.examTitle || 'Untitled Assessment'),
            exam_title: String(exam?.examTitle || exam?.title || 'Untitled Assessment'),
            subject: String(exam?.subject || exam?.learningArea || exam?.learning_area || 'General'),
            grade_level: String(exam?.grade || exam?.gradeLevel || exam?.gradeId || 'Grade 1'),
            grade_id: gradeId,
            total_marks: Number(exam?.totalMarks || exam?.total_marks || 100),
            total_questions: Number(exam?.totalQuestions || exam?.total_questions || exam?.questionBank?.length || exam?.questions?.length || 0),
            question_bank: sanitizedQuestionBank,
            assessment_rubrics: exam?.assessmentRubrics || exam?.assessment_rubrics || exam?.rubric || '',
            creation_date: String(exam?.createdAt || exam?.date || new Date().toISOString()),
            synced_at: new Date().toISOString()
          });

          prepared.push({ docId: compositeDocId, payload });
        } catch (recordErr: any) {
          // One bad record must never abort the whole Exam Creator sync.
          const label = String(exam?.title || exam?.examTitle || exam?.id || 'unknown exam');
          console.error(`Exam Creator: skipped invalid record "${label}":`, recordErr);
          failedExams.push(label);
        }
      }

      // ── Incremental: fingerprint each prepared exam payload and push
      // ONLY new/modified exams (fingerprint excludes `synced_at`).
      const examSummary: ModuleSyncSummary = { added: 0, updated: 0, unchangedSkipped: 0, deleted: 0 };
      const examsToPush: Array<{ key: string; docId: string; payload: Record<string, any>; hash: string; isNew: boolean }> = [];
      for (const { docId, payload } of prepared) {
        const key = `exam_creator_records/${docId}`;
        const { hash } = fingerprintPayload(payload);
        if (isUnchanged(key, hash)) {
          examSummary.unchangedSkipped++;
          clearDirty(key);
          continue;
        }
        examsToPush.push({ key, docId, payload, hash, isNew: !hasSyncedHash(key) });
      }

      await commitInBatches(examsToPush.length, SYNC_BATCH_SIZE, (batch, i) => {
        const { docId, payload } = examsToPush[i];
        batch.set(doc(db, 'exam_creator_records', docId), payload, { merge: true });
      });
      for (const rec of examsToPush) {
        recordSyncedHash(rec.key, rec.hash);
        clearDirty(rec.key);
        if (rec.isNew) examSummary.added++;
        else examSummary.updated++;
      }
      countSynced = examSummary.added + examSummary.updated;
      setLastSynced(new Date());
      if (failedExams.length > 0) {
        showError(`Exam Creator: synced ${countSynced} record(s); ${failedExams.length} skipped (${failedExams.join(', ')}).`);
      } else {
        showSuccess(formatSyncSummary('Exam Creator', examSummary));
      }
      return countSynced;

      await handleTestCloudTables();
    } catch (err: any) {
      console.error('Exam Creator sync error:', err);
      const msg = err.message || 'Unknown Firestore error';
      setErrorMessage(msg);
      showError(msg);
    } finally {
      setIsSyncingExams(false);
    }
  }

  async function handleSyncAssessmentMarks(): Promise<number> {
    if (isSyncingAssessments) return;
    setIsSyncingAssessments(true);

    try {
      // 1. Gather all learners from storage to map IDs/admission numbers to real names
      let allLearners: any[] = [];
      try {
        const learnersRaw = localStorage.getItem('munyaka_learners_v2') || localStorage.getItem('munyaka_learners') || localStorage.getItem('students') || localStorage.getItem('school_learners_data') || localStorage.getItem('munyaka_app_learners_v1');
        if (learnersRaw) {
          const parsed = JSON.parse(learnersRaw);
          if (Array.isArray(parsed)) allLearners = parsed;
        }
      } catch {}

      const learnerMap = new Map<string, any>();
      allLearners.forEach((l: any) => {
        const rawAdm = String(l.admissionNumber || l.admissionNo || l.admNo || l.admission_number || l.id || '').trim();
        const cleanAdm = rawAdm.replace(/^learner-/i, '');
        const name = String(l.name || l.fullName || l.studentName || l.learnerName || [l.firstName, l.lastName].filter(Boolean).join(' ') || '').trim();
        const grade = String(l.grade || l.gradeLevel || l.class || '').trim();
        const stream = String(l.stream || l.classStream || '').trim();
        
        const learnerObj = { name, grade, stream, admissionNumber: cleanAdm };
        if (rawAdm) learnerMap.set(rawAdm.toLowerCase(), learnerObj);
        if (cleanAdm) learnerMap.set(cleanAdm.toLowerCase(), learnerObj);
        if (l.id) learnerMap.set(String(l.id).toLowerCase(), learnerObj);
      });

      const knownSubjects = new Set([
        'english', 'kiswahili', 'mathematic', 'mathematics', 'science', 'science & technology',
        'social studies', 'agriculture', 'agriculture & nutrition', 'creative arts', 'creative',
        'religious education', 'cre', 'ire', 'hre', 'arabic', 'french', 'german', 'mandarin',
        'music', 'art & craft', 'physical education', 'pe', 'business', 'computer science'
      ]);

      const isLikelySubject = (val: string) => {
        if (!val) return false;
        const lower = val.toLowerCase().trim();
        if (lower.startsWith('learner') || lower.includes('mun-')) return false;
        for (const subj of knownSubjects) {
          if (lower.includes(subj)) return true;
        }
        return false;
      };

      const resolveRealLearnerName = (rawAdm: string, rawName: string) => {
        const cleanAdm = rawAdm.replace(/^learner-/i, '').trim();
        const info = learnerMap.get(rawAdm.toLowerCase()) || learnerMap.get(cleanAdm.toLowerCase());
        if (info && info.name && !info.name.toLowerCase().startsWith('learner') && info.name !== cleanAdm && !isLikelySubject(info.name)) {
          return info.name;
        }
        const found = allLearners.find(l => {
          const lAdm = String(l.admissionNumber || l.admNo || l.admission_number || l.id || '').replace(/^learner-/i, '').trim();
          return lAdm.toLowerCase() === cleanAdm.toLowerCase();
        });
        if (found) {
          const foundName = String(found.name || found.fullName || found.studentName || found.learnerName || [found.firstName, found.lastName].filter(Boolean).join(' ') || '').trim();
          if (foundName && !foundName.toLowerCase().startsWith('learner') && !isLikelySubject(foundName)) {
            return foundName;
          }
        }
        if (rawName && !rawName.toLowerCase().startsWith('learner') && !isLikelySubject(rawName) && rawName !== cleanAdm) {
          return rawName;
        }
        return `Learner ${cleanAdm}`;
      };

      let localMarks: any[] = [];

      // 2. Unpack `munyaka_assessment_scores` master object properly
      const storedScores = localStorage.getItem("munyaka_assessment_scores");
      if (storedScores) {
        try {
          const parsedMaster = JSON.parse(storedScores);
          if (parsedMaster && typeof parsedMaster === "object") {
            for (const [targetKey, matrix] of Object.entries(parsedMaster)) {
              if (matrix && typeof matrix === "object") {
                const parts = targetKey.split('_');
                // Format: Year_Term_Grade_Subject_ExamType or similar
                const academicYear = parts[0] && parts[0].length === 4 ? parts[0] : '2026';
                let termRaw = parts[1] || 'Term 3';
                const term = termRaw.toLowerCase().startsWith('term') ? termRaw : `Term ${termRaw}`;
                const grade = parts[2] ? parts.slice(2, parts.length - 2).join(' ') || 'Grade 4' : 'Grade 4';
                const subjectFromKey = parts.length >= 5 ? parts[parts.length - 2] : (parts[3] || 'General');
                const examType = parts[parts.length - 1] || 'Formative Assessment';

                // matrix can be:
                // Case A: { "adm_1": { score: 50, subject: "English", ... } }
                // Case B: { "Mathematics": { "adm_1": { score: 50 } } }
                // Case C: { "learner-MUN-9068-2026": 75 } or { "MUN-8663-2026": { English: 65, Mathematics: 80 } }
                for (const [keyOrSubject, studentOrSubjData] of Object.entries(matrix as any)) {
                  if (studentOrSubjData && typeof studentOrSubjData === 'object' && !('score' in studentOrSubjData) && !('marks' in studentOrSubjData) && !('end' in studentOrSubjData) && !('mid' in studentOrSubjData)) {
                    // It's keyed by Subject name: { "Mathematics": { "adm_1": 80 } }
                    const subjectName = keyOrSubject;
                    for (const [admKey, scoreValObj] of Object.entries(studentOrSubjData as any)) {
                      const cleanAdm = admKey.replace(/^learner-/i, '');
                      const scoreVal = typeof scoreValObj === 'object' && scoreValObj !== null ? ((scoreValObj as any).score ?? (scoreValObj as any).marks ?? (scoreValObj as any).end ?? (scoreValObj as any).mid ?? 0) : scoreValObj;
                      const remarks = typeof scoreValObj === 'object' && scoreValObj !== null ? ((scoreValObj as any).remarks || '') : '';
                      const learnerInfo = learnerMap.get(admKey.toLowerCase()) || learnerMap.get(cleanAdm.toLowerCase()) || { name: '', grade, stream: 'Green', admissionNumber: cleanAdm };
                      const resolvedLearnerName = learnerInfo.name && !learnerInfo.name.toLowerCase().startsWith('learner') ? learnerInfo.name : (allLearners.find(l => String(l.admissionNumber || l.admNo || l.id || '').replace(/^learner-/i, '').toLowerCase() === cleanAdm.toLowerCase())?.name || cleanAdm);

                      localMarks.push({
                        id: `${cleanAdm}_${subjectName}_${term}_${academicYear}`.toLowerCase().replace(/[^a-z0-9_]/g, '_'),
                        admissionNumber: cleanAdm,
                        learnerName: resolvedLearnerName,
                        grade: learnerInfo.grade || grade,
                        stream: learnerInfo.stream || 'Green',
                        learningArea: subjectName,
                        score: Number(scoreVal || 0),
                        maxScore: 100,
                        term,
                        academicYear,
                        examType,
                        remarks,
                        updatedAt: new Date().toISOString()
                      });
                    }
                  } else {
                    // It's keyed by admissionNo / learner ID: { "MUN-8663-2026": { English: 65, Mathematics: 80 } } or { "MUN-8663-2026": { score: 70 } }
                    const admKey = keyOrSubject;
                    const cleanAdm = admKey.replace(/^learner-/i, '');
                    const learnerInfo = learnerMap.get(admKey.toLowerCase()) || learnerMap.get(cleanAdm.toLowerCase()) || { name: '', grade, stream: 'Green', admissionNumber: cleanAdm };
                    const resolvedLearnerName = learnerInfo.name && !learnerInfo.name.toLowerCase().startsWith('learner') ? learnerInfo.name : (allLearners.find(l => String(l.admissionNumber || l.admNo || l.id || '').replace(/^learner-/i, '').toLowerCase() === cleanAdm.toLowerCase())?.name || cleanAdm);

                    if (studentOrSubjData && typeof studentOrSubjData === 'object' && !('score' in studentOrSubjData) && !('marks' in studentOrSubjData)) {
                      // Student data is a map of subjects: { English: 65, Mathematics: 80 } or { English: { score: 65 } }
                      for (const [subName, subVal] of Object.entries(studentOrSubjData as any)) {
                        const scoreVal = typeof subVal === 'object' && subVal !== null ? ((subVal as any).score ?? (subVal as any).marks ?? (subVal as any).end ?? (subVal as any).mid ?? 0) : subVal;
                        const remarks = typeof subVal === 'object' && subVal !== null ? ((subVal as any).remarks || '') : '';
                        
                        localMarks.push({
                          id: `${cleanAdm}_${subName}_${term}_${academicYear}`.toLowerCase().replace(/[^a-z0-9_]/g, '_'),
                          admissionNumber: cleanAdm,
                          learnerName: resolvedLearnerName,
                          grade: learnerInfo.grade || grade,
                          stream: learnerInfo.stream || 'Green',
                          learningArea: subName,
                          score: Number(scoreVal || 0),
                          maxScore: 100,
                          term,
                          academicYear,
                          examType,
                          remarks,
                          updatedAt: new Date().toISOString()
                        });
                      }
                    } else {
                      // Single score value or object
                      const scoreVal = typeof studentOrSubjData === 'object' && studentOrSubjData !== null ? ((studentOrSubjData as any).score ?? (studentOrSubjData as any).marks ?? (studentOrSubjData as any).end ?? (studentOrSubjData as any).mid ?? 0) : studentOrSubjData;
                      const remarks = typeof studentOrSubjData === 'object' && studentOrSubjData !== null ? ((studentOrSubjData as any).remarks || '') : '';
                      const subjectName = subjectFromKey !== 'All Subjects' ? subjectFromKey : 'General';

                      localMarks.push({
                        id: `${cleanAdm}_${subjectName}_${term}_${academicYear}`.toLowerCase().replace(/[^a-z0-9_]/g, '_'),
                        admissionNumber: cleanAdm,
                        learnerName: resolvedLearnerName,
                        grade: learnerInfo.grade || grade,
                        stream: learnerInfo.stream || 'Green',
                        learningArea: subjectName,
                        score: Number(scoreVal || 0),
                        maxScore: 100,
                        term,
                        academicYear,
                        examType,
                        remarks,
                        updatedAt: new Date().toISOString()
                      });
                    }
                  }
                }
              }
            }
          }
        } catch (e) {
          console.error("Error parsing munyaka_assessment_scores:", e);
        }
      }

      // 3. Also scan all localStorage keys for any term/assessment score entries
      for (let i = 0; i < localStorage.length; i++) {
        const keyName = localStorage.key(i);
        if (keyName && (keyName.includes("Term ") || keyName.includes("Assessment") || keyName.includes("Exam") || keyName.includes("munyaka_assessment") || keyName.includes("munyaka_teacher_input"))) {
          const rawVal = localStorage.getItem(keyName);
          if (rawVal) {
            try {
              const parsed = JSON.parse(rawVal);
              if (parsed && typeof parsed === "object") {
                if (Array.isArray(parsed)) {
                  parsed.forEach((m: any) => {
                    if (!m) return;
                    const adm = String(m.admissionNumber || m.admission_number || m.learnerId || '').trim();
                    const cleanAdm = adm.replace(/^learner-/i, '');
                    if (!cleanAdm) return;
                    const sub = String(m.learningArea || m.learning_area || m.subject || 'General').trim();
                    const learnerInfo = learnerMap.get(adm.toLowerCase()) || learnerMap.get(cleanAdm.toLowerCase()) || {};
                    const termRaw = m.term || 'Term 3';
                    const term = termRaw.toLowerCase().startsWith('term') ? termRaw : `Term ${termRaw}`;

                    localMarks.push({
                      id: `${cleanAdm}_${sub}_${term}_2026`.toLowerCase().replace(/[^a-z0-9_]/g, '_'),
                      admissionNumber: cleanAdm,
                      learnerName: resolveRealLearnerName(cleanAdm, m.learnerName || m.learner_name || m.name),
                      grade: m.grade || learnerInfo.grade || 'Grade 4',
                      stream: m.stream || learnerInfo.stream || 'Green',
                      learningArea: sub,
                      score: Number(m.score ?? m.marks ?? 0),
                      maxScore: Number(m.maxScore || m.max_score || 100),
                      term,
                      academicYear: m.academicYear || '2026',
                      examType: m.examType || 'Formative Assessment',
                      remarks: m.remarks || '',
                      updatedAt: new Date().toISOString()
                    });
                  });
                } else {
                  // Object mapping key -> value
                  for (const [admKey, val] of Object.entries(parsed)) {
                    const cleanAdm = admKey.replace(/^learner-/i, '');
                    const learnerInfo = learnerMap.get(admKey.toLowerCase()) || learnerMap.get(cleanAdm.toLowerCase()) || {};
                    if (val && typeof val === 'object' && !('score' in val) && !('marks' in val)) {
                      // Sub-object of subjects: { English: 70, Maths: 85 }
                      for (const [subName, subScore] of Object.entries(val as any)) {
                        const scoreNum = typeof subScore === 'object' && subScore !== null ? ((subScore as any).score ?? (subScore as any).marks ?? 0) : subScore;
                        localMarks.push({
                          id: `${cleanAdm}_${subName}_Term_3_2026`.toLowerCase().replace(/[^a-z0-9_]/g, '_'),
                          admissionNumber: cleanAdm,
                          learnerName: learnerInfo.name || `Learner ${cleanAdm}`,
                          grade: learnerInfo.grade || 'Grade 4',
                          stream: learnerInfo.stream || 'East',
                          learningArea: subName,
                          score: Number(scoreNum || 0),
                          maxScore: 100,
                          term: 'Term 3',
                          academicYear: '2026',
                          examType: 'Formative Assessment',
                          updatedAt: new Date().toISOString()
                        });
                      }
                    } else {
                      const scoreNum = typeof val === 'object' && val !== null ? ((val as any).score ?? (val as any).marks ?? 0) : val;
                      localMarks.push({
                        id: `${cleanAdm}_General_Term_3_2026`.toLowerCase().replace(/[^a-z0-9_]/g, '_'),
                        admissionNumber: cleanAdm,
                        learnerName: learnerInfo.name || `Learner ${cleanAdm}`,
                        grade: learnerInfo.grade || 'Grade 4',
                        stream: learnerInfo.stream || 'East',
                        learningArea: 'General',
                        score: Number(scoreNum || 0),
                        maxScore: 100,
                        term: 'Term 3',
                        academicYear: '2026',
                        examType: 'Formative Assessment',
                        updatedAt: new Date().toISOString()
                      });
                    }
                  }
                }
              }
            } catch {}
          }
        }
      }

      // Filter out invalid items or pure composite keys
      localMarks = localMarks.filter(m => {
        if (!m || !m.admissionNumber) return false;
        if (m.admissionNumber.includes('2026_Term') || m.admissionNumber === 'adm_unknown') return false;
        if (m.learningArea === 'All Subjects' && m.score === 0) return false;
        return true;
      });

      const seen = new Set<string>();
      localMarks = localMarks.filter(m => {
        const key = `${m.admissionNumber}_${m.learningArea}_${m.term}_${m.academicYear}`.toLowerCase();
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });

      if (localMarks.length === 0) {
        showError('No local assessment marks found to sync.');
        return 0;
      }

      const marksPayload = localMarks.map((m: any) => {
        let rawSubj = String(m.learningArea || m.learning_area || m.subject || 'General').trim();
        let normalizedSubj = rawSubj;
        const subL = rawSubj.toLowerCase();
        if (subL.includes('creative') || subL.includes('arts') || subL.includes('art & craft')) {
          normalizedSubj = 'Creative Arts';
        } else if (subL.includes('religious') || subL.includes('cre') || subL.includes('ire') || subL.includes('hre') || subL.includes('religious education')) {
          normalizedSubj = 'Religious Education (CRE/IRE/HRE)';
        } else if (subL.includes('math')) {
          normalizedSubj = 'Mathematics';
        } else if (subL.includes('eng')) {
          normalizedSubj = 'English';
        } else if (subL.includes('kisw')) {
          normalizedSubj = 'Kiswahili';
        } else if (subL.includes('science') && subL.includes('tech')) {
          normalizedSubj = 'Science & Technology';
        } else if (subL.includes('social')) {
          normalizedSubj = 'Social Studies';
        } else if (subL.includes('agri') || subL.includes('nutrition')) {
          normalizedSubj = 'Agriculture & Nutrition';
        }

        const admNo = String(m.admissionNumber || m.admission_number || m.learner_id || '').trim();
        const learnerName = String(m.learnerName || m.learner_name || m.name || '').trim();

        return {
          learner_id: admNo,
          admission_number: admNo,
          learner_name: learnerName,
          grade: m.grade || '',
          stream: m.stream || '',
          subject: normalizedSubj,
          learning_area: normalizedSubj,
          score: Number(m.score || 0),
          max_score: Number(m.maxScore || 100),
          term: m.term || 'Term 3',
          academic_year: m.academicYear || '2026',
          exam_type: m.examType || 'Formative Assessment',
          remarks: m.remarks || '',
          updated_at: new Date().toISOString()
        };
      });

      // ── Incremental: fingerprint each mark and push ONLY new/modified
      // ones (fingerprint excludes `updated_at`). Each changed mark still
      // mirrors to both collections (2 ops), so halve the chunk size.
      const marksSummary: ModuleSyncSummary = { added: 0, updated: 0, unchangedSkipped: 0, deleted: 0 };
      const marksToPush: Array<{ key: string; docId: string; payload: Record<string, any>; hash: string; isNew: boolean }> = [];
      for (const mark of marksPayload) {
        const docId = `${mark.admission_number}_${mark.learning_area}_${mark.term}_${mark.academic_year}`.toLowerCase().replace(/[^a-z0-9_]/g, '_');
        const key = `assessment_marks/${docId}`;
        const { hash } = fingerprintPayload(mark);
        if (isUnchanged(key, hash)) {
          marksSummary.unchangedSkipped++;
          clearDirty(key);
          continue;
        }
        marksToPush.push({ key, docId, payload: mark, hash, isNew: !hasSyncedHash(key) });
      }

      await commitInBatches(marksToPush.length, Math.floor(SYNC_BATCH_SIZE / 2), (batch, i) => {
        const { docId, payload } = marksToPush[i];
        const sanitizedMark = sanitizeDocument(payload);
        batch.set(doc(db, 'assessment_marks', docId), sanitizedMark, { merge: true });

        // Also save to schools/munyaka-primary-js/marks
        batch.set(doc(db, 'schools', 'munyaka-primary-js', 'marks', docId), sanitizedMark, { merge: true });
      });
      for (const rec of marksToPush) {
        recordSyncedHash(rec.key, rec.hash);
        clearDirty(rec.key);
        if (rec.isNew) marksSummary.added++;
        else marksSummary.updated++;
      }

      setLastSynced(new Date());
      showSuccess(formatSyncSummary('Assessment Marks', marksSummary));
      return marksSummary.added + marksSummary.updated;

      await handleTestCloudTables();

    } catch (err: any) {
      console.error('Firestore assessment marks sync error:', err);
      const msg = err.message || 'Unknown error';
      setErrorMessage(msg);
      showError(`Assessment marks sync failed: ${msg}`);
    } finally {
      setIsSyncingAssessments(false);
    }
  }

  const handleSyncGrades = async (): Promise<number> => {
    if (isSyncingGrades) return;
    setIsSyncingGrades(true);

    try {
      // Pull configured grades from local storage or app state, fallback to the 11 distinct grade levels (PP1 through Grade 9)
      const config = readGradesAndStreams();
      let gradesList: any[] = [];

      if (config && Array.isArray(config.grades) && config.grades.length > 0) {
        gradesList = config.grades.map((gName, idx) => {
          const lower = gName.toLowerCase();
          const id = lower.replace(/\s+/g, '_');
          let category = 'Primary';
          if (lower.includes('pp')) category = 'Pre-Primary';
          else if (lower.includes('7') || lower.includes('8') || lower.includes('9') || lower.includes('junior')) category = 'Junior School';
          else if (lower.includes('1') || lower.includes('2') || lower.includes('3')) category = 'Lower Primary';
          else if (lower.includes('4') || lower.includes('5') || lower.includes('6')) category = 'Upper Primary';

          return {
            id,
            name: gName,
            level: idx + 1,
            category
          };
        });
      }

      if (gradesList.length === 0) {
        gradesList = [
          { id: 'pp1', name: 'PP1', level: 1, category: 'Pre-Primary' },
          { id: 'pp2', name: 'PP2', level: 2, category: 'Pre-Primary' },
          { id: 'grade_1', name: 'Grade 1', level: 3, category: 'Lower Primary' },
          { id: 'grade_2', name: 'Grade 2', level: 4, category: 'Lower Primary' },
          { id: 'grade_3', name: 'Grade 3', level: 5, category: 'Lower Primary' },
          { id: 'grade_4', name: 'Grade 4', level: 6, category: 'Upper Primary' },
          { id: 'grade_5', name: 'Grade 5', level: 7, category: 'Upper Primary' },
          { id: 'grade_6', name: 'Grade 6', level: 8, category: 'Upper Primary' },
          { id: 'grade_7', name: 'Grade 7', level: 9, category: 'Junior School' },
          { id: 'grade_8', name: 'Grade 8', level: 10, category: 'Junior School' },
          { id: 'grade_9', name: 'Grade 9', level: 11, category: 'Junior School' }
        ];
      }

      localStorage.setItem('munyaka_grades', JSON.stringify(gradesList));
      localStorage.setItem('grades', JSON.stringify(gradesList));

      // ── Incremental: push only new/modified grade cards. The payload
      // fingerprint excludes `updated_at`, so an unchanged grade card is
      // skipped instead of re-uploaded on every sync.
      const gradeSummary: ModuleSyncSummary = { added: 0, updated: 0, unchangedSkipped: 0, deleted: 0 };
      const gradesToPush: Array<{ key: string; id: string; payload: Record<string, any>; hash: string; isNew: boolean }> = [];
      for (const g of gradesList) {
        const payload = { ...g, updated_at: new Date().toISOString() };
        const key = `grades/${g.id}`;
        const { hash } = fingerprintPayload(payload);
        if (isUnchanged(key, hash)) {
          gradeSummary.unchangedSkipped++;
          clearDirty(key);
          continue;
        }
        gradesToPush.push({ key, id: g.id, payload, hash, isNew: !hasSyncedHash(key) });
      }

      await commitInBatches(gradesToPush.length, SYNC_BATCH_SIZE, (batch, i) => {
        const { id, payload } = gradesToPush[i];
        batch.set(doc(db, 'grades', id), sanitizeDocument(payload), { merge: true });
      });
      for (const rec of gradesToPush) {
        recordSyncedHash(rec.key, rec.hash);
        clearDirty(rec.key);
        if (rec.isNew) gradeSummary.added++;
        else gradeSummary.updated++;
      }

      const gradesSnap = await readCloudCollection('grades', true);
      const countToReport = gradesSnap.size || gradesList.length;

      showSuccess(formatSyncSummary('Grades', gradeSummary));
      return countToReport;
      await handleTestCloudTables();

    } catch (err: any) {
      console.error('Grades sync error:', err);
      const msg = err.message || 'Unknown error';
      setErrorMessage(msg);
      showError(msg);
    } finally {
      setIsSyncingGrades(false);
    }
  };

  const handleSyncStreams = async (): Promise<number> => {
    if (isSyncingStreams) return;
    setIsSyncingStreams(true);

    try {
      // 1. Pull exclusively from our actual configured school streams database table / local storage configuration.
      const config = readGradesAndStreams();
      const generatedStreams: any[] = [];

      if (config && config.gradeStreamMap) {
        Object.entries(config.gradeStreamMap).forEach(([matchKey, streams]) => {
          const gradeName = config.grades.find(g => g.toLowerCase().replace(/\s+/g, '') === matchKey || g.toLowerCase() === matchKey) || matchKey.toUpperCase();
          if (Array.isArray(streams)) {
            streams.forEach(stream => {
              if (stream) {
                generatedStreams.push({
                  grade: gradeName,
                  name: stream,
                  stream_name: stream,
                  class_teacher: 'Unassigned'
                });
              }
            });
          }
        });
      }

      if (generatedStreams.length === 0 && config && Array.isArray(config.grades)) {
        config.grades.forEach(grade => {
          const defaultStreamList = config.streams?.length > 0 ? config.streams : ['BLUE', 'RED', 'GREEN', 'YELLOW'];
          defaultStreamList.forEach(stream => {
            generatedStreams.push({
              grade,
              name: stream,
              stream_name: stream,
              class_teacher: 'Unassigned'
            });
          });
        });
      }

      // 2. Clear / purge old local mock items and ensure ONLY the configured actual streams are stored locally and synced.
      localStorage.setItem('configured_streams', JSON.stringify(config.grades ? config.grades.map(g => ({
        name: g,
        streams: config.gradeStreamMap[g.toLowerCase().replace(/\s+/g, '')] || ['BLUE', 'RED', 'GREEN', 'YELLOW']
      })) : []));

      // Fetch existing streams in Firestore so we can purge stale/mock directional streams if needed, or overwrite in a batch.
      const existingStreamsSnap = await readCloudCollection('streams', true);

      // Optionally delete old docs if they are not in our 37 actual streams
      const validDocIds = new Set<string>();

      // ── Incremental: build every stream payload first, fingerprint it,
      // and push ONLY new/modified streams. Unchanged streams are skipped
      // (the `updated_at` stamp is excluded from the fingerprint).
      const streamSummary: ModuleSyncSummary = { added: 0, updated: 0, unchangedSkipped: 0, deleted: 0 };
      const streamsToPush: Array<{ key: string; docId: string; payload: Record<string, any>; hash: string; isNew: boolean }> = [];
      for (const stream of generatedStreams) {
        const gradeVal = String(stream.grade || 'Grade 1').trim();
        const streamNameVal = String(stream.name || stream.stream_name || 'Blue').trim();
        const normalizedGradeId = gradeVal.toLowerCase().replace(/\s+/g, '_');
        const normalizedStreamName = streamNameVal.toLowerCase().replace(/\s+/g, '_');
        const streamDocId = `${normalizedGradeId}_${normalizedStreamName}`;

        validDocIds.add(streamDocId);

        const payload = {
          id: streamDocId,
          grade_id: normalizedGradeId,
          grade: gradeVal,
          name: streamNameVal,
          stream_name: streamNameVal,
          class_teacher: String(stream.class_teacher || 'Unassigned').trim(),
          updated_at: new Date().toISOString()
        };

        const key = `streams/${streamDocId}`;
        const { hash } = fingerprintPayload(payload);
        if (isUnchanged(key, hash)) {
          streamSummary.unchangedSkipped++;
          clearDirty(key);
          continue;
        }
        streamsToPush.push({ key, docId: streamDocId, payload, hash, isNew: !hasSyncedHash(key) });
      }

      await commitInBatches(streamsToPush.length, SYNC_BATCH_SIZE, (batch, i) => {
        const { docId, payload } = streamsToPush[i];
        batch.set(doc(db, 'streams', docId), sanitizeDocument(payload), { merge: false }); // Overwrite completely to purge old mock properties
      });
      for (const rec of streamsToPush) {
        recordSyncedHash(rec.key, rec.hash);
        clearDirty(rec.key);
        if (rec.isNew) streamSummary.added++;
        else streamSummary.updated++;
      }

      // Purge any extraneous legacy docs in cloud streams that aren't part of our pure configuration
      existingStreamsSnap.forEach((docSnap) => {
        if (!validDocIds.has(docSnap.id)) {
          // If it's a legacy or mock directional stream, we can delete it or overwrite it
          // batch.delete(docSnap.ref);
        }
      });

      const streamsSnap = await readCloudCollection('streams', true);
      const countToReport = streamsSnap.size || validDocIds.size;

      showSuccess(formatSyncSummary('Streams', streamSummary));
      return countToReport;

      await handleTestCloudTables();

    } catch (err: any) {
      console.error('Streams sync error:', err);
      const msg = err.message || 'Unknown error';
      setErrorMessage(msg);
      showError(msg);
    } finally {
      setIsSyncingStreams(false);
    }
  };

  const handleSyncAttendance = async (): Promise<number> => {
    if (isSyncingAttendance) return;
    setIsSyncingAttendance(true);

    try {
      const attendanceSources = [
        'munyaka_attendance',
        'attendance_records',
        'student_attendance',
        'attendance',
        'daily_roll_call',
        'munyaka_attendance_records',
        'roll_call_records',
        'munyaka_roll_call',
        'school_attendance_v1',
        'roll_call',
        'munyaka_teacher_checkins',
        'munyaka_staff_checkins',
        'school_attendance_logs'
      ];

      let localAttendance: any[] = [];
      for (const key of attendanceSources) {
        const raw = localStorage.getItem(key);
        if (raw) {
          try {
            const parsed = JSON.parse(raw);
            if (Array.isArray(parsed) && parsed.length > 0) {
              localAttendance = [...localAttendance, ...parsed];
            } else if (parsed && typeof parsed === 'object') {
              // Handle map structures date -> records
              Object.entries(parsed).forEach(([dateKey, val]: [string, any]) => {
                if (Array.isArray(val)) {
                  val.forEach(item => localAttendance.push({ ...item, date: item.date || dateKey }));
                }
              });
            }
          } catch {}
        }
      }

      // Deduplicate records
      const seen = new Set<string>();
      localAttendance = localAttendance.filter(a => {
        if (!a) return false;
        const key = String(a.id || `${a.learner_id || a.admissionNumber || a.admission_number || ''}_${a.date || ''}`);
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });

      if (localAttendance.length === 0) {
        showError('No local attendance records found to sync.');
        return 0;
      }

      const attendancePayload = localAttendance.map((a: any, idx: number) => {
        const admNo = String(a.admissionNumber || a.admission_number || a.learner_id || a.admNo || `ADM${idx}`).trim();
        const date = String(a.date || new Date().toISOString().split('T')[0]).trim();
        return {
          id: a.id || `${admNo}_${date}`,
          admission_number: admNo,
          learner_name: String(a.learner_name || a.learnerName || a.name || '').trim(),
          grade: String(a.grade || '').trim(),
          stream: String(a.stream || '').trim(),
          date,
          status: String(a.status || 'present').toLowerCase(),
          remarks: String(a.remarks || ''),
          updated_at: new Date().toISOString()
        };
      });

      // ── Incremental: push only new/modified attendance records. The
      // fingerprint excludes `updated_at`, so unchanged days are skipped.
      const attendanceSummary: ModuleSyncSummary = { added: 0, updated: 0, unchangedSkipped: 0, deleted: 0 };
      const attendanceToPush: Array<{ key: string; id: string; payload: Record<string, any>; hash: string; isNew: boolean }> = [];
      for (const record of attendancePayload) {
        const key = `attendance_records/${record.id}`;
        const { hash } = fingerprintPayload(record);
        if (isUnchanged(key, hash)) {
          attendanceSummary.unchangedSkipped++;
          clearDirty(key);
          continue;
        }
        attendanceToPush.push({ key, id: record.id, payload: record, hash, isNew: !hasSyncedHash(key) });
      }

      await commitInBatches(attendanceToPush.length, SYNC_BATCH_SIZE, (batch, i) => {
        const { id, payload } = attendanceToPush[i];
        batch.set(doc(db, 'attendance_records', id), sanitizeDocument(payload), { merge: true });
      });
      for (const rec of attendanceToPush) {
        recordSyncedHash(rec.key, rec.hash);
        clearDirty(rec.key);
        if (rec.isNew) attendanceSummary.added++;
        else attendanceSummary.updated++;
      }
      showSuccess(formatSyncSummary('Attendance', attendanceSummary));
      return attendanceSummary.added + attendanceSummary.updated;

      await handleTestCloudTables();

    } catch (err: any) {
      console.error('Attendance sync error:', err);
      const msg = err.message || 'Unknown error';
      setErrorMessage(msg);
      showError(msg);
    } finally {
      setIsSyncingAttendance(false);
    }
  };

  const handleResetAndPullFromCloud = async () => {
    try {
      // 1. Fetch real documents from Firestore
      const snapshot = await readCloudCollection("learners", true);
      const trueLearners = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));

      // 2. Overwrite local storage with TRUE learners only
      localStorage.setItem('munyaka_learners_v2', JSON.stringify(trueLearners));

      // 3. Clean up legacy keys completely
      localStorage.removeItem('students');
      localStorage.removeItem('cached_learners');

      // 4. Pull institutional settings from the cloud too, so the Cover
      //    Page reflects cloud values immediately (no reload needed).
      let pulledSettingsCount = 0;
      try {
        const settingsSnap = await readCloudCollection('settings', true);
        const settingsDocs = settingsSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
        const merged: Record<string, any> = {};
        settingsDocs.forEach((docData: any) => {
          const extracted = extractLiveSchoolSettings(docData);
          Object.assign(merged, extracted);
          const sourceKey = String(docData.sourceKey || docData.id || '').trim();
          if (sourceKey && sourceKey !== docData.id) {
            try {
              const existing = JSON.parse(localStorage.getItem(sourceKey) || '{}');
              localStorage.setItem(sourceKey, JSON.stringify({ ...existing, ...docData }));
            } catch {}
          }
        });
        if (Object.keys(merged).length > 0) {
          applyLiveSchoolSettings(merged);
          pulledSettingsCount = settingsDocs.length;
        }
      } catch (settingsErr) {
        console.warn('Settings cloud pull skipped:', settingsErr);
      }

      // 5. Pull the Transferred Archive from the cloud too, so environments
      //    with an empty local archive (e.g. Vercel) hydrate synced records.
      let pulledArchiveCount = 0;
      try {
        const archiveResult = await pullAndHydrateTransferredArchive();
        pulledArchiveCount = archiveResult.pulled;
      } catch (archiveErr) {
        console.warn('Transferred Archive cloud pull skipped:', archiveErr);
      }

      // 6. Notify UI
      window.dispatchEvent(new Event('learners_updated'));
      showSuccess(
        `Cleaned local storage! Now showing ${trueLearners.length} verified learners.` +
          (pulledSettingsCount > 0
            ? ` Pulled ${pulledSettingsCount} settings record(s) — Cover Page updated.`
            : '') +
          (pulledArchiveCount > 0
            ? ` Pulled ${pulledArchiveCount} transferred archive record(s) — Archive updated.`
            : ''),
      );

      // Update cloud counter and local count state
      setCloudLearnersCount(trueLearners.length);
      setCloudLearnersList(trueLearners);
    } catch (err) {
      console.error("Error fetching learners cloud count:", err);
      showError("Failed to pull clean cloud data. Check console.");
    }
  };

  const handleLocalToCloudHarmonize = async () => {
    if (isSyncing) return;
    setIsSyncing(true);

    try {
      const authInstance = getAuth();
      if (!authInstance.currentUser) {
        await signInAnonymously(authInstance).catch(() => {});
      }

      // Gather ALL local learners across every storage key (no break-after-first)
      const localRecords = gatherAllLocalLearners();

      if (localRecords.length === 0) {
        showError('No local learners found to sync.');
        setIsSyncing(false);
        return;
      }

      console.log(`Total local learners found to sync: ${localRecords.length}`);

      // Build unique document IDs for each learner based on admission number (primary) or id (fallback)
      // This prevents document ID collisions that would overwrite records in Firestore
      const seenDocIds = new Set<string>();
      const normalizedRecords = localRecords.map((record: any, idx: number) => {
        if (!record) return null;

        const adm = String(record.admissionNumber || record.admission_number || record.admission_no || record.admissionNo || record.admNo || '').trim();
        const rawId = String(record.id || '').trim();
        const name = String(record.name || record.fullName || `${record.firstName || ''} ${record.lastName || ''}`).trim() || 'Learner';

        let baseKey = adm || rawId || `learner_${idx + 1}`;
        baseKey = baseKey.replace(/^learner-/i, '');

        let docId = `learner-${baseKey}`;
        let counter = 1;
        while (seenDocIds.has(docId)) {
          docId = `learner-${baseKey}_${counter}`;
          counter++;
        }
        seenDocIds.add(docId);

        return {
          ...record,
          id: docId,
          admission_number: adm || docId,
          name,
          grade: String(record.grade || record.gradeLevel || 'Grade 1').trim(),
          stream: String(record.stream || '').trim(),
          parent_phone: String(record.parentPhone || record.guardianPhone || record.parent_phone || record.phone || '').trim(),
          updated_at: new Date().toISOString()
        };
      }).filter(Boolean);

      // Push all normalized local records to Firestore in chunked
      // WriteBatches (<= SYNC_BATCH_SIZE ops/commit) — never one unbounded
      // batch, which exceeds Firestore's 500-op limit on large schools.
      await commitInBatches(normalizedRecords.length, SYNC_BATCH_SIZE, (batch, i) => {
        const record = normalizedRecords[i];
        batch.set(doc(db, "learners", record.id), sanitizeDocument(record), { merge: true });
      });

      // Save standardized list back to local storage so all keys stay consistent
      localStorage.setItem('munyaka_learners_v2', JSON.stringify(normalizedRecords));
      localStorage.setItem('munyaka_learners', JSON.stringify(normalizedRecords));
      localStorage.setItem('munyaka_learners_directory', JSON.stringify(normalizedRecords));

      // Fetch updated clean snapshot back from Cloud
      const snapshot = await readCloudCollection("learners", true);
      const freshCloudRecords = snapshot.docs.map(d => ({ id: d.id, ...d.data() }));

      setCloudLearnersCount(freshCloudRecords.length);
      setCloudLearnersList(freshCloudRecords);
      setCloudCount(freshCloudRecords.length);

      // Notify UI counters
      window.dispatchEvent(new Event('learners_updated'));
      showSuccess(`Successfully pushed local changes and harmonized ${freshCloudRecords.length} records!`);
    } catch (error: any) {
      console.error("Local-to-cloud sync failed:", error);
      showError(error.message || 'Sync failed');
    } finally {
      setIsSyncing(false);
    }
  };

  const handleSyncToCloud = async (): Promise<number> => {
    if (isSyncing) return;
    setIsSyncing(true);

    try {
      const authInstance = getAuth();
      if (!authInstance.currentUser) {
        await signInAnonymously(authInstance).catch(() => {});
      }

      // Gather ALL local learners across every storage key (no break-after-first)
      const localLearnersList = gatherAllLocalLearners();

      if (localLearnersList.length === 0) {
        showError('No local learners found to sync.');
        setIsSyncing(false);
        return;
      }

      // Build a unique document ID for each learner based on admission number (primary) or id (fallback)
      // This prevents document ID collisions that would overwrite records in Firestore
      const seenDocIds = new Set<string>();
      const normalizedLearners = localLearnersList.map((l: any, idx: number) => {
        if (!l) return null;

        const adm = String(l.admissionNumber || l.admission_number || l.admission_no || l.admissionNo || l.admNo || '').trim();
        const rawId = String(l.id || '').trim();
        const name = String(l.name || l.fullName || `${l.firstName || ''} ${l.lastName || ''}`).trim() || 'Learner';

        // Prefer admission number as the unique key; fall back to id; then to a generated key
        let baseKey = adm || rawId || `learner_${idx + 1}`;
        baseKey = baseKey.replace(/^learner-/i, '');

        // Ensure uniqueness: if this docId was already used, append a suffix
        let docId = `learner-${baseKey}`;
        let counter = 1;
        while (seenDocIds.has(docId)) {
          docId = `learner-${baseKey}_${counter}`;
          counter++;
        }
        seenDocIds.add(docId);

        return {
          ...l,
          id: docId,
          admission_number: adm || docId,
          name,
          grade: String(l.grade || l.gradeLevel || 'Grade 1').trim(),
          stream: String(l.stream || '').trim(),
          gender: String(l.gender || 'Unknown').trim(),
          parent_phone: String(l.parentPhone || l.guardianPhone || l.parent_phone || l.phone || '').trim(),
          updated_at: new Date().toISOString()
        };
      }).filter(Boolean);

      // Persist the normalized, de-duplicated list back to local storage so all keys stay consistent
      localStorage.setItem('munyaka_learners', JSON.stringify(normalizedLearners));
      localStorage.setItem('munyaka_learners_v2', JSON.stringify(normalizedLearners));
      localStorage.setItem('munyaka_learners_directory', JSON.stringify(normalizedLearners));

      // ── Incremental: push ONLY new/modified learners. The fingerprint
      // excludes `updated_at`, so unchanged learners are skipped instead
      // of being re-uploaded (and re-duplicated) on every sync. Hashes
      // are recorded only after the batch commits are confirmed.
      const learnerSummary: ModuleSyncSummary = { added: 0, updated: 0, unchangedSkipped: 0, deleted: 0 };
      const learnersToPush: Array<{ key: string; id: string; payload: Record<string, any>; hash: string; isNew: boolean }> = [];
      for (const learner of normalizedLearners) {
        const key = `learners/${learner.id}`;
        const { hash } = fingerprintPayload(learner);
        if (isUnchanged(key, hash)) {
          learnerSummary.unchangedSkipped++;
          clearDirty(key);
          continue;
        }
        learnersToPush.push({ key, id: learner.id, payload: learner, hash, isNew: !hasSyncedHash(key) });
      }

      // Push changed records to Firestore in chunked WriteBatches
      // (<= SYNC_BATCH_SIZE ops/commit). The previous single unbounded
      // batch exceeded Firestore's 500-op limit on large schools and
      // stalled the Universal Sync run at "Module 0 of 27".
      await commitInBatches(learnersToPush.length, SYNC_BATCH_SIZE, (batch, i) => {
        const { id, payload } = learnersToPush[i];
        batch.set(doc(db, "learners", id), sanitizeDocument(payload), { merge: true });
      });
      for (const rec of learnersToPush) {
        recordSyncedHash(rec.key, rec.hash);
        clearDirty(rec.key);
        if (rec.isNew) learnerSummary.added++;
        else learnerSummary.updated++;
      }

      setLastSynced(new Date());

      // Refresh cloud count and list from Firestore (no artificial limits or filters)
      const snapshot = await readCloudCollection("learners", true);
      setCloudLearnersCount(snapshot.size);
      setCloudLearnersList(snapshot.docs.map(d => ({ id: d.id, ...d.data() })));
      setCloudCount(snapshot.size);

      showSuccess(formatSyncSummary('Learners', learnerSummary));
      return learnerSummary.added + learnerSummary.updated;

      window.dispatchEvent(new Event('learners_updated'));
      handleTestCloudTables().catch(console.error);

    } catch (err: any) {
      console.error('Learners exact sync error:', err);
      const msg = err.message || 'Unknown error';
      setErrorMessage(msg);
      showError(msg);
    } finally {
      setIsSyncing(false);
    }
  };

  const handleSyncLibraryToCloud = async (): Promise<number> => {
    if (isSyncingLibrary) return;
    setIsSyncingLibrary(true);

    try {
      const recordsToSync: any[] = [];

      // 0. Real local library data first — inventory + circulation/loans
      //    from every key the Library pages actually write. (Previously
      //    this handler ignored local data entirely and only pushed
      //    hardcoded samples, so real books never reached Firestore.)
      const librarySources = [
        'munyaka_library_inventory',
        'munyaka_library_books',
        'library_inventory',
        'library_books',
        'munyaka_library_circulation',
        'munyaka_library_loans',
        'school_library_inventory_v1',
        'school_library_logs_v1',
        'textbook_inventory',
        'munyaka_library_borrowings',
      ];
      const seenLibrary = new Set<string>();
      for (const key of librarySources) {
        try {
          const raw = localStorage.getItem(key);
          if (!raw) continue;
          const parsed = JSON.parse(raw);
          const list: any[] = Array.isArray(parsed)
            ? parsed
            : parsed && typeof parsed === 'object'
              ? (Array.isArray(parsed.books) ? parsed.books
                : Array.isArray(parsed.data) ? parsed.data
                : Array.isArray(parsed.records) ? parsed.records
                : [])
              : [];
          list.forEach((item: any, idx: number) => {
            if (!item || typeof item !== 'object') return;
            const docId = String(item.id || item.book_id || item.bookId || item.isbn || `${key}_${idx}`).trim().toLowerCase().replace(/[^a-z0-9_.-]/g, '_');
            if (!docId || seenLibrary.has(docId)) return;
            seenLibrary.add(docId);
            recordsToSync.push({
              ...item,
              id: docId,
              synced_at: new Date().toISOString(),
            });
          });
        } catch {}
      }

      // Create sample books
      const bookDocId = 'book_bk001_to_kill_a_mockingbird'.toLowerCase().replace(/\s+/g, '_');
      recordsToSync.push({
        id: bookDocId,
        type: 'book',
        book_id: 'BK001',
        title: 'To Kill a Mockingbird',
        author: 'Harper Lee',
        isbn: '9780143127741',
        category: 'Fiction',
        subcategory: 'Classic',
        total_copies: 5,
        available_copies: 4,
        shelf_location: 'Shelf A-3',
        publisher: 'Penguin Books',
        publication_year: 1960,
        synced_at: new Date().toISOString()
      });

      // Create a sample borrowing log
      const borrowDocId = 'borrow_STU001_BK001'.toLowerCase().replace(/\s+/g, '_');
      recordsToSync.push({
        id: borrowDocId,
        type: 'borrowing_log',
        student_id: 'STU001',
        student_name: 'John Doe',
        book_id: 'BK001',
        book_title: 'To Kill a Mockingbird',
        isbn: '9780143127741',
        borrow_date: '2024-01-15',
        due_date: '2024-02-15',
        return_date: '',
        status: 'Borrowed',
        fine_amount: 0,
        condition_borrowed: 'Good',
        condition_returned: '',
        librarian: 'Ms. Smith',
        notes: 'First time borrower',
        synced_at: new Date().toISOString()
      });

      // Create a sample digital resource
      const eresDocId = 'eres_math_grade5_algebra'.toLowerCase().replace(/\s+/g, '_');
      recordsToSync.push({
        id: eresDocId,
        type: 'digital_resource',
        resource_id: 'math_grade5_algebra',
        title: 'Grade 5 Algebra Basics',
        description: 'Interactive video lessons on algebraic expressions and equations',
        category: 'Mathematics',
        subcategory: 'Algebra',
        format: 'Video',
        url: 'https://example.com/resources/math/grade5/algebra',
        file_size: '125 MB',
        grade_level: 'Grade 5',
        subject: 'Mathematics',
        term: 'Term 1',
        academic_year: '2024',
        publisher: 'EduLearn Kenya',
        publication_date: '2023-12-01',
        is_free: true,
        cost: 0,
        license_type: 'Educational Use',
        access_count: 142,
        rating: 4,
        tags: ['algebra', 'equations', 'variables', 'grade5'],
        synced_at: new Date().toISOString()
      });

      // ── Incremental: push only new/modified library records. The
      // fingerprint excludes `synced_at`, so unchanged books/resources
      // (including the built-in samples) are skipped after first sync.
      const librarySummary: ModuleSyncSummary = { added: 0, updated: 0, unchangedSkipped: 0, deleted: 0 };
      const libraryToPush: Array<{ key: string; id: string; payload: Record<string, any>; hash: string; isNew: boolean }> = [];
      for (const record of recordsToSync) {
        const key = `library_records/${record.id}`;
        const { hash } = fingerprintPayload(record);
        if (isUnchanged(key, hash)) {
          librarySummary.unchangedSkipped++;
          clearDirty(key);
          continue;
        }
        libraryToPush.push({ key, id: record.id, payload: record, hash, isNew: !hasSyncedHash(key) });
      }

      await commitInBatches(libraryToPush.length, SYNC_BATCH_SIZE, (batch, i) => {
        const { id, payload } = libraryToPush[i];
        batch.set(doc(db, 'library_records', id), sanitizeDocument(payload), { merge: true });
      });
      for (const rec of libraryToPush) {
        recordSyncedHash(rec.key, rec.hash);
        clearDirty(rec.key);
        if (rec.isNew) librarySummary.added++;
        else librarySummary.updated++;
      }

      setLastSynced(new Date());
      showSuccess(formatSyncSummary('Library & E-Resources', librarySummary));
      return librarySummary.added + librarySummary.updated;

      // Refresh cloud counts
      await handleTestCloudTables();

    } catch (err: any) {
      console.error('Library sync error:', err);
      const msg = err.message || 'Unknown error';
      setErrorMessage(msg);
      showError(msg);
    } finally {
      setIsSyncingLibrary(false);
    }
  };

  return (
    <div className="space-y-6 pb-12">
      <Card className="border-none shadow-sm rounded-3xl bg-white p-6 sm:p-8">
        <CardHeader className="px-0 pt-0 pb-6 border-b">
          <div className="flex items-center justify-between">
            <CardTitle className="text-xl font-bold text-slate-900 flex items-center gap-2">
              <Cloud className="text-amber-500" size={24} /> Firebase Firestore Sync Center
            </CardTitle>
            <div className="flex items-center gap-2 flex-wrap">
              <Badge variant="outline" className="bg-amber-50 text-amber-700 border-amber-300 font-bold px-3 py-1">
                Connected to Firebase
              </Badge>
              <Badge variant="outline" className="bg-blue-50 text-blue-700 border-blue-300 font-bold px-3 py-1">
                Local: {localCount} | Cloud: {cloudLearnersCount}
              </Badge>
              <Badge variant="outline" className="bg-purple-50 text-purple-700 border-purple-300 font-bold px-3 py-1">
                Timetables Local: {localTimetablesCount} | Cloud: {cloudTimetablesCount}
              </Badge>
            </div>
          </div>
          <CardDescription>
            Synchronize learners, assessment marks, staff members, and attendance in real-time across all connected devices using Firebase Firestore cloud database.
          </CardDescription>
        </CardHeader>

        <CardContent className="px-0 pt-6 space-y-6">
          {/* CloudDBSyncCard (Sync All Modules to Firestore) */}
          <div className="bg-white p-6 rounded-2xl border border-gray-100 shadow-sm space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h3 className="text-lg font-bold text-gray-900">🔥 Firestore Cloud DB Universal Sync</h3>
                <p className="text-xs text-gray-500">
                  Batch push all local workstation data across all {MODULE_REGISTRY.length} synced modules — including Learners, Staff, Marks, Report Cards, Exam Types, Fees &amp; Finance, Attendance, Timetable, Library &amp; E-Resources, ICT Lab, Science Lab, Store &amp; Inventory, Promote Learners (Promotions), Settings and Transferred Archive — to Firestore collections.
                </p>
              </div>
              {lastSyncInfo && (
                <span className="px-3 py-1 rounded-full text-xs font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
                  {lastSyncInfo.count} Records Synced at {lastSyncInfo.time}
                </span>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <Button
                onClick={handleSyncAllModulesToFirestore}
                disabled={isSyncingAllModules || isClearingAllCloudModules}
                className={`flex-1 sm:flex-initial px-6 py-3 rounded-xl font-bold text-sm text-white transition-all shadow-md flex items-center justify-center space-x-2 ${
                  isSyncingAllModules ? 'bg-gray-400 cursor-not-allowed' : 'bg-emerald-600 hover:bg-emerald-700 active:scale-95'
                }`}
              >
                {isSyncingAllModules ? (
                  <>
                    <svg className="animate-spin h-4 w-4 text-white mr-2" viewBox="0 0 24 24" fill="none">
                      <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                      <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
                    </svg>
                    <span>Syncing All Modules...</span>
                  </>
                ) : (
                  <>
                    <span className="mr-1">🔥</span>
                    <span>Sync All Modules to Firestore</span>
                  </>
                )}
              </Button>

              <Button
                onClick={handleClearAllCloudModules}
                disabled={isSyncingAllModules || isClearingAllCloudModules}
                variant="destructive"
                className={`flex-1 sm:flex-initial px-6 py-3 rounded-xl font-bold text-sm text-white transition-all shadow-md flex items-center justify-center space-x-2 ${
                  isClearingAllCloudModules ? 'bg-gray-400 cursor-not-allowed' : 'bg-red-600 hover:bg-red-700 active:scale-95'
                }`}
              >
                {isClearingAllCloudModules ? (
                  <>
                    <svg className="animate-spin h-4 w-4 text-white mr-2" viewBox="0 0 24 24" fill="none">
                      <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                      <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
                    </svg>
                    <span>Clearing All Cloud...</span>
                  </>
                ) : (
                  <>
                    <span className="mr-1">🗑️</span>
                    <span>Clear All Cloud Modules</span>
                  </>
                )}
              </Button>

              <Button
                onClick={handleSyncNow}
                disabled={isSyncingNow || isSyncingAllModules || isClearingAllCloudModules}
                className={`flex-1 sm:flex-initial px-6 py-3 rounded-xl font-bold text-sm text-white transition-all shadow-md flex items-center justify-center space-x-2 ${
                  isSyncingNow ? 'bg-gray-400 cursor-not-allowed' : 'bg-blue-600 hover:bg-blue-700 active:scale-95'
                }`}
                data-testid="sync-now-button"
              >
                {isSyncingNow ? (
                  <>
                    <RefreshCw className="w-4 h-4 mr-2 animate-spin" />
                    <span>Syncing Now...</span>
                  </>
                ) : (
                  <>
                    <RefreshCw className="w-4 h-4 mr-2" />
                    <span>Sync Now</span>
                  </>
                )}
              </Button>
            </div>

            {/* Centralized pull status — 5-minute cooldown info */}
            <div className="p-3 bg-blue-50 border border-blue-200 rounded-xl text-xs text-blue-800">
              <span className="font-bold">Read-budget protection:</span> Cloud data is pulled on demand (5-minute cooldown) instead of continuous listeners.
              {lastPullTime > 0 && (
                <span> Last pull: {new Date(lastPullTime).toLocaleTimeString()}.</span>
              )}
              {' '}Use <span className="font-bold">Sync Now</span> to fetch fresh cloud data immediately.
            </div>

            {allModulesStatusMessage && (
              <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl text-xs font-medium text-slate-700">
                {allModulesStatusMessage}
              </div>
            )}

            {/* Safe recovery for a stalled transport / poisoned offline queue.
                Clears ONLY the local Firestore cache + pending retry queues —
                never localStorage school data or cloud records. */}
            <div className="p-4 rounded-2xl border border-amber-200 bg-amber-50 space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <p className="text-sm font-bold text-amber-900">Sync stuck? Reset the local Firestore cache</p>
                  <p className="text-xs text-amber-800 mt-1">
                    If every module times out after 120s, the Firestore transport or its offline write queue is stalled.
                    This clears the local cache and {pendingQueueCount} pending queued mutation(s), then reloads the app.
                    Your localStorage school data and all cloud records stay untouched — the next Universal Sync re-pushes them.
                  </p>
                </div>
                <Button
                  onClick={handleResetLocalFirestoreCache}
                  disabled={isResettingCache || isSyncingAllModules || isClearingAllCloudModules}
                  variant="outline"
                  className={`shrink-0 px-4 py-2 rounded-xl font-bold text-sm border-amber-300 text-amber-800 hover:bg-amber-100 transition-all ${
                    isResettingCache ? 'opacity-60 cursor-not-allowed' : 'active:scale-95'
                  }`}
                >
                  {isResettingCache ? (
                    <>
                      <RefreshCw className="w-4 h-4 mr-2 animate-spin" />
                      <span>Resetting Cache…</span>
                    </>
                  ) : (
                    <>
                      <RefreshCw className="w-4 h-4 mr-2" />
                      <span>Reset Local Firestore Cache / Clear Pending Sync Queue</span>
                    </>
                  )}
                </Button>
              </div>
            </div>

            {/* System Messages — exact per-module Universal Sync outcomes.
                Every failure shows the module name, exact Firebase error
                code/message, and how many local records were found, so
                nothing ever fails silently with "Synced 0 records". */}
            {systemMessages.length > 0 && (
              <div className="p-4 rounded-2xl border border-slate-200 bg-slate-50 space-y-3" data-testid="universal-sync-system-messages">
                <div className="flex items-center justify-between gap-3">
                  <p className="text-sm font-bold text-slate-900">System Messages</p>
                  <Button
                    size="sm"
                    variant="outline"
                    className="shrink-0 px-3 py-1 rounded-lg text-xs font-bold border-slate-300 text-slate-700 hover:bg-slate-100"
                    onClick={() => {
                      setSystemMessages([]);
                      try {
                        localStorage.removeItem(SYSTEM_MESSAGES_KEY);
                      } catch {
                        /* ignore */
                      }
                    }}
                  >
                    Clear Log
                  </Button>
                </div>
                <ScrollArea className="max-h-64">
                  <div className="space-y-2 pr-3">
                    {systemMessages.map((m, mIdx) => (
                      <div
                        key={`${m.id ?? m.module ?? 'msg'}-${mIdx}`}
                        className={`p-3 rounded-xl border text-xs ${
                          m.level === 'error'
                            ? 'bg-red-50 border-red-200 text-red-900'
                            : m.level === 'warning'
                              ? 'bg-amber-50 border-amber-200 text-amber-900'
                              : m.level === 'success'
                                ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                                : 'bg-white border-slate-200 text-slate-800'
                        }`}
                      >
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                          <span className="font-bold">{m.module}</span>
                          <span className="text-[10px] font-semibold uppercase tracking-wide opacity-70">
                            {new Date(m.at).toLocaleTimeString()}
                          </span>
                          <span className="text-[10px] font-semibold opacity-80">
                            Local: {m.localRecords} · Synced: {m.syncedRecords}
                          </span>
                          {m.code && (
                            <span className="text-[10px] font-mono font-bold bg-white/70 border border-current/20 rounded px-1.5 py-0.5">
                              {m.code}
                            </span>
                          )}
                        </div>
                        <p className="mt-1 break-words">{m.message}</p>
                      </div>
                    ))}
                  </div>
                </ScrollArea>
              </div>
            )}

            {/* Live progress bar for Sync All / Clear All */}
            {syncProgress.mode && (
              <div className="mt-3 p-4 rounded-2xl border bg-white/80 backdrop-blur-sm">
                <div className="flex items-center justify-between mb-2">
                  <span className={`text-xs font-bold uppercase tracking-wider ${
                    syncProgress.mode === 'sync' ? 'text-emerald-700' : 'text-rose-700'
                  }`}>
                    {syncProgress.mode === 'sync' ? '🔄 Syncing to Firestore' : '🗑️ Clearing Cloud Modules'}
                  </span>
                  <span className={`text-xs font-bold ${
                    syncProgress.mode === 'sync' ? 'text-emerald-600' : 'text-rose-600'
                  }`}>
                    {syncProgress.totalModules > 0 && (
                      <span className="mr-2 font-medium text-slate-500" data-testid="universal-sync-step-counter">
                        Module {syncProgress.completedModules} of {syncProgress.totalModules}
                      </span>
                    )}
                    {syncProgress.percent}%
                  </span>
                </div>
                <Progress
                  value={syncProgress.percent}
                  className={cn(
                    "h-2",
                    syncProgress.mode === 'sync'
                      ? "bg-emerald-100 [&>div]:bg-emerald-600"
                      : "bg-rose-100 [&>div]:bg-rose-600"
                  )}
                />
                <div className="flex items-center justify-between mt-2 text-xs">
                  <span className={`font-medium ${
                    syncProgress.mode === 'sync' ? 'text-emerald-800' : 'text-rose-800'
                  }`}>
                    {syncProgress.currentModule}
                  </span>
                  <span className="text-slate-500">
                    {syncProgress.detailText}
                  </span>
                </div>
              </div>
            )}
          </div>

          {/* Error Banner if any */}
          {errorMessage && (
            <div className="p-4 rounded-2xl bg-red-50 border border-red-200 text-red-800 text-sm flex items-center justify-between">
              <div>
                <span className="font-bold">Firestore Notice:</span> {errorMessage}
              </div>
              <Button size="sm" variant="outline" className="border-red-300 text-red-700 hover:bg-red-100" onClick={() => handleTestCloudTables(true)}>
                Retry Connection
              </Button>
            </div>
          )}

          {/* Status Bar */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 w-full">
            <div className="p-4 rounded-2xl bg-slate-50 border flex items-center justify-between col-span-full">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-purple-100 flex items-center justify-center text-purple-600 shrink-0">
                  <RefreshCw size={20} className={isMigratingIds ? "animate-spin" : ""} />
                </div>
                <div>
                  <p className="text-xs text-muted-foreground font-semibold">Legacy Learner ID Normalization</p>
                  <p className="text-sm font-bold text-slate-900">
                    Migrate numeric learner IDs (e.g. "12345") to standardized format ("learner-12345")
                  </p>
                </div>
              </div>
              <Button
                onClick={handleRunLearnerIdMigration}
                disabled={isMigratingIds}
                size="sm"
                className="bg-purple-600 hover:bg-purple-700 text-white rounded-xl gap-2 shrink-0"
              >
                {isMigratingIds ? <RefreshCw className="w-4 h-4 animate-spin" /> : <RefreshCw className="w-4 h-4" />}
                {isMigratingIds ? 'Migrating IDs...' : 'Run ID Migration'}
              </Button>
            </div>

            <div className="p-4 rounded-2xl bg-slate-50 border flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-emerald-100 flex items-center justify-center text-emerald-600 shrink-0">
                <CheckCircle2 size={20} />
              </div>
              <div>
                <p className="text-xs text-muted-foreground font-semibold">Last Synchronized</p>
                <p className="text-sm font-bold text-slate-900">
                  {lastSynced ? lastSynced.toLocaleTimeString() : 'Not synced yet'}
                </p>
              </div>
            </div>

            <div className="p-4 rounded-2xl bg-slate-50 border flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-blue-100 flex items-center justify-center text-blue-600 shrink-0">
                <ShieldCheck size={20} />
              </div>
              <div>
                <p className="text-xs text-muted-foreground font-semibold">Ready State</p>
                <p className="text-sm font-bold text-slate-900">
                  {localCount} Local Learners Ready
                </p>
              </div>
            </div>
          </div>

          {/* Table Counts Overview */}
          <div className="w-full max-w-full overflow-hidden p-3 sm:p-6 bg-slate-900 rounded-xl text-white space-y-4">
            <div className="w-full flex flex-col gap-3 mb-6 sm:flex-row sm:items-center sm:justify-between">
              <h2 className="text-base sm:text-xl font-bold text-white break-normal whitespace-normal leading-normal">
                <Database className="text-amber-400 shrink-0 inline-block align-middle mr-1" size={18} /> Firestore Cloud Collections Status
              </h2>
              <button
                onClick={() => handleTestCloudTables(true)}
                disabled={isCheckingCollections}
                className="w-full sm:w-auto px-4 py-2 text-xs sm:text-sm font-medium bg-slate-800 hover:bg-slate-700 text-white rounded-lg flex items-center justify-center gap-2 border border-slate-700 disabled:opacity-50"
              >
                <RefreshCw size={14} className={`${isCheckingCollections ? 'animate-spin' : ''}`} />
                {isCheckingCollections ? 'Checking Collections...' : 'Test Cloud Collections'}
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 w-full" data-testid="firestore-status-grid">
              <div className="w-full p-3 bg-slate-800/80 rounded-lg flex flex-col justify-between border border-slate-700/50">
                <div className="flex flex-wrap items-center justify-between gap-1">
                  <p className="text-xs text-slate-400 min-w-0 break-words">Learners</p>
                  <span className="text-[10px] whitespace-nowrap shrink-0 bg-amber-500/20 text-amber-300 px-1.5 py-0.5 rounded">
                    Cloud: {cloudLearnersCount}
                  </span>
                </div>
                <p className="text-2xl font-extrabold text-amber-400 mt-1">
                  {cloudLearnersCount}
                </p>
              </div>
              <div className="w-full p-3 bg-slate-800/80 rounded-lg flex flex-col justify-between border border-slate-700/50">
                <div className="flex flex-wrap items-center justify-between gap-1">
                  <p className="text-xs text-slate-400 min-w-0 break-words">Fees</p>
                  <span className="text-[10px] whitespace-nowrap shrink-0 bg-cyan-500/20 text-cyan-300 px-1.5 py-0.5 rounded">
                    Cloud: {cloudFeesCount}
                  </span>
                </div>
                <p className="text-2xl font-extrabold text-cyan-400 mt-1">
                  {cloudFeesCount}
                </p>
              </div>
              <div className="w-full p-3 bg-slate-800/80 rounded-lg flex flex-col justify-between border border-slate-700/50">
                <div className="flex flex-wrap items-center justify-between gap-1">
                  <p className="text-xs text-slate-400 min-w-0 break-words">Library & E-Resources</p>
                  <span className="text-[10px] whitespace-nowrap shrink-0 bg-amber-500/20 text-amber-300 px-1.5 py-0.5 rounded">
                    Cloud: {cloudLibraryCount}
                  </span>
                </div>
                <p className="text-2xl font-extrabold text-amber-400 mt-1">
                  {cloudLibraryCount}
                </p>
              </div>
              <div className="w-full p-3 bg-slate-800/80 rounded-lg flex flex-col justify-between border border-slate-700/50">
                <div className="flex flex-wrap items-center justify-between gap-1">
                  <p className="text-xs text-slate-400 min-w-0 break-words">ICT Lab</p>
                  <span className="text-[10px] whitespace-nowrap shrink-0 bg-cyan-500/20 text-cyan-300 px-1.5 py-0.5 rounded">
                    Cloud: {cloudIctLabCount}
                  </span>
                </div>
                <p className="text-2xl font-extrabold text-cyan-400 mt-1">
                  {cloudIctLabCount}
                </p>
              </div>
              <div className="w-full p-3 bg-slate-800/80 rounded-lg flex flex-col justify-between border border-slate-700/50">
                <div className="flex flex-wrap items-center justify-between gap-1">
                  <p className="text-xs text-slate-400 min-w-0 break-words">Store &amp; Inventory</p>
                  <span className="text-[10px] whitespace-nowrap shrink-0 bg-amber-500/20 text-amber-300 px-1.5 py-0.5 rounded">
                    Cloud: {cloudStoreCount}
                  </span>
                </div>
                <p className="text-2xl font-extrabold text-amber-400 mt-1">
                  {cloudStoreCount}
                </p>
              </div>
              <div className="w-full p-3 bg-slate-800/80 rounded-lg flex flex-col justify-between border border-slate-700/50">
                <div className="flex flex-wrap items-center justify-between gap-1">
                  <p className="text-xs text-slate-400 min-w-0 break-words">Staff Registry</p>
                  <span className="text-[10px] whitespace-nowrap shrink-0 bg-indigo-500/20 text-indigo-300 px-1.5 py-0.5 rounded">
                    Cloud: {cloudStaffCount}
                  </span>
                </div>
                <p className="text-2xl font-extrabold text-indigo-400 mt-1">
                  {cloudStaffCount}
                </p>
              </div>
              <div className="w-full p-3 bg-slate-800/80 rounded-lg flex flex-col justify-between border border-slate-700/50">
                <div className="flex flex-wrap items-center justify-between gap-1">
                  <p className="text-xs text-slate-400 min-w-0 break-words">Report Cards</p>
                  <span className="text-[10px] whitespace-nowrap shrink-0 bg-emerald-500/20 text-emerald-300 px-1.5 py-0.5 rounded">
                    Cloud: {cloudReportCardsCount}
                  </span>
                </div>
                <p className="text-2xl font-extrabold text-emerald-400 mt-1">
                  {cloudReportCardsCount}
                </p>
              </div>

              <div className="w-full p-3 bg-slate-800/80 rounded-lg flex flex-col justify-between border border-slate-700/50">
                <div className="flex flex-wrap items-center justify-between gap-1">
                  <p className="text-xs text-slate-400 min-w-0 break-words">Learning Areas</p>
                  <span className="text-[10px] whitespace-nowrap shrink-0 bg-amber-500/20 text-amber-300 px-1.5 py-0.5 rounded">
                    Cloud: {cloudLearningAreasCount}
                  </span>
                </div>
                <p className="text-2xl font-extrabold text-amber-400 mt-1">
                  {cloudLearningAreasCount}
                </p>
              </div>
              <div className="w-full p-3 bg-slate-800/80 rounded-lg flex flex-col justify-between border border-slate-700/50">
                <div className="flex flex-wrap items-center justify-between gap-1">
                  <p className="text-xs text-slate-400 min-w-0 break-words">Exam Types</p>
                  <span className="text-[10px] whitespace-nowrap shrink-0 bg-purple-500/20 text-purple-300 px-1.5 py-0.5 rounded">
                    Cloud: {cloudExamTypesCount}
                  </span>
                </div>
                <p className="text-2xl font-extrabold text-purple-400 mt-1">
                  {cloudExamTypesCount}
                </p>
              </div>
              <div className="w-full p-3 bg-slate-800/80 rounded-lg flex flex-col justify-between border border-slate-700/50">
                <div className="flex flex-wrap items-center justify-between gap-1">
                  <p className="text-xs text-slate-400 min-w-0 break-words">Events &amp; Notices</p>
                  <span className="text-[10px] whitespace-nowrap shrink-0 bg-emerald-500/20 text-emerald-300 px-1.5 py-0.5 rounded">
                    Cloud: {cloudEventsNoticesCount}
                  </span>
                </div>
                <p className="text-2xl font-extrabold text-emerald-400 mt-1">
                  {cloudEventsNoticesCount}
                </p>
              </div>
              <div className="w-full p-3 bg-slate-800/80 rounded-lg flex flex-col justify-between border border-slate-700/50">
                <div className="flex flex-wrap items-center justify-between gap-1">
                  <p className="text-xs text-slate-400 min-w-0 break-words">Communication</p>
                  <span className="text-[10px] whitespace-nowrap shrink-0 bg-cyan-500/20 text-cyan-300 px-1.5 py-0.5 rounded">
                    Cloud: {cloudCommunicationCount}
                  </span>
                </div>
                <p className="text-2xl font-extrabold text-cyan-400 mt-1">
                  {cloudCommunicationCount}
                </p>
              </div>
              <div className="w-full p-3 bg-slate-800/80 rounded-lg flex flex-col justify-between border border-slate-700/50">
                <div className="flex flex-wrap items-center justify-between gap-1">
                  <p className="text-xs text-slate-400 min-w-0 break-words">Assessment Marks</p>
                  <span className="text-[10px] whitespace-nowrap shrink-0 bg-emerald-500/20 text-emerald-300 px-1.5 py-0.5 rounded">
                    Cloud: {cloudAssessmentCount}
                  </span>
                </div>
                <p className="text-2xl font-extrabold text-emerald-400 mt-1">
                  {cloudAssessmentCount}
                </p>
              </div>
              <div className="w-full p-3 bg-slate-800/80 rounded-lg flex flex-col justify-between border border-slate-700/50">
                <div className="flex flex-wrap items-center justify-between gap-1">
                  <p className="text-xs text-slate-400 min-w-0 break-words">Exam Creator</p>
                  <span className="text-[10px] whitespace-nowrap shrink-0 bg-purple-500/20 text-purple-300 px-1.5 py-0.5 rounded">
                    Cloud: {cloudExamsCount}
                  </span>
                </div>
                <p className="text-2xl font-extrabold text-purple-400 mt-1">
                  {cloudExamsCount}
                </p>
              </div>

              <div className="w-full p-3 bg-slate-800/80 rounded-lg flex flex-col justify-between border border-slate-700/50">
                <div className="flex flex-wrap items-center justify-between gap-1">
                  <p className="text-xs text-slate-400 min-w-0 break-words">Grades</p>
                  <span className="text-[10px] whitespace-nowrap shrink-0 bg-indigo-500/20 text-indigo-300 px-1.5 py-0.5 rounded">
                    Cloud: {cloudGradesCount}
                  </span>
                </div>
                <p className="text-2xl font-extrabold text-indigo-400 mt-1">
                  {cloudGradesCount}
                </p>
              </div>
              <div className="w-full p-3 bg-slate-800/80 rounded-lg flex flex-col justify-between border border-slate-700/50">
                <div className="flex flex-wrap items-center justify-between gap-1">
                  <p className="text-xs text-slate-400 min-w-0 break-words">Streams</p>
                  <span className="text-[10px] whitespace-nowrap shrink-0 bg-purple-500/20 text-purple-300 px-1.5 py-0.5 rounded">
                    Cloud: {cloudStreamsCount}
                  </span>
                </div>
                <p className="text-2xl font-extrabold text-purple-400 mt-1">
                  {cloudStreamsCount}
                </p>
              </div>
              <div className="w-full p-3 bg-slate-800/80 rounded-lg flex flex-col justify-between border border-slate-700/50">
                              <div className="flex flex-wrap items-center justify-between gap-1">
                                <p className="text-xs text-slate-400 min-w-0 break-words">Attendance</p>
                                <span className="text-[10px] whitespace-nowrap shrink-0 bg-blue-500/20 text-blue-300 px-1.5 py-0.5 rounded">
                                  Cloud: {cloudAttendanceCount}
                                </span>
                              </div>
                              <p className="text-2xl font-extrabold text-blue-400 mt-1">
                                {cloudAttendanceCount}
                              </p>
                            </div>
                            <div className="w-full p-3 bg-slate-800/80 rounded-lg flex flex-col justify-between border border-slate-700/50">
                              <div className="flex flex-wrap items-center justify-between gap-1">
                                <p className="text-xs text-slate-400 min-w-0 break-words">User Management / Auth</p>
                                <span className="text-[10px] whitespace-nowrap shrink-0 bg-rose-500/20 text-rose-300 px-1.5 py-0.5 rounded">
                                  Cloud: {cloudUsersCount}
                                </span>
                              </div>
                              <p className="text-2xl font-extrabold text-rose-400 mt-1">
                                {cloudUsersCount}
                              </p>
                            </div>
                            <div className="w-full p-3 bg-slate-800/80 rounded-lg flex flex-col justify-between border border-slate-700/50" data-testid="timetable-status-card">
                              <div className="flex flex-wrap items-center justify-between gap-1">
                                <p className="text-xs text-slate-400 min-w-0 break-words">Timetable</p>
                                <span className="text-[10px] whitespace-nowrap shrink-0 bg-cyan-500/20 text-cyan-300 px-1.5 py-0.5 rounded">
                                  Cloud: {cloudTimetablesCount}
                                </span>
                              </div>
                              <p className="text-2xl font-extrabold text-cyan-400 mt-1">
                                {cloudTimetablesCount}
                              </p>
                              <span className="text-[10px] whitespace-nowrap shrink-0 bg-purple-500/20 text-purple-300 px-1.5 py-0.5 rounded">
                                Local: {localTimetablesCount}
                              </span>
                            </div>
                            <div className="w-full p-3 bg-slate-800/80 rounded-lg flex flex-col justify-between border border-slate-700/50" data-testid="promote-status-card">
                              <div className="flex flex-wrap items-center justify-between gap-1">
                                <p className="text-xs text-slate-400 min-w-0 break-words">Promote Learners</p>
                                <span className="text-[10px] whitespace-nowrap shrink-0 bg-indigo-500/20 text-indigo-300 px-1.5 py-0.5 rounded">
                                  Cloud: {cloudPromoteCount}
                                </span>
                              </div>
                              <p className="text-2xl font-extrabold text-indigo-400 mt-1">
                                {cloudPromoteCount}
                              </p>
                            </div>
                            <div className="w-full p-3 bg-slate-800/80 rounded-lg flex flex-col justify-between border border-slate-700/50" data-testid="settings-status-card">
                              <div className="flex flex-wrap items-center justify-between gap-1">
                                <p className="text-xs text-slate-400 min-w-0 break-words">Settings</p>
                                <span className="text-[10px] whitespace-nowrap shrink-0 bg-indigo-500/20 text-indigo-300 px-1.5 py-0.5 rounded">
                                  Cloud: {cloudSettingsCount}
                                </span>
                              </div>
                              <p className="text-2xl font-extrabold text-indigo-400 mt-1">
                                {cloudSettingsCount}
                              </p>
                            </div>
                            <div className="w-full p-3 bg-slate-800/80 rounded-lg flex flex-col justify-between border border-slate-700/50" data-testid="transferred-archive-status-card">
                              <div className="flex flex-wrap items-center justify-between gap-1">
                                <p className="text-xs text-slate-400 min-w-0 break-words">Transferred Archive</p>
                                <span className="text-[10px] whitespace-nowrap shrink-0 bg-amber-500/20 text-amber-300 px-1.5 py-0.5 rounded">
                                  Cloud: {cloudArchiveCount}
                                </span>
                              </div>
                              <p className="text-2xl font-extrabold text-amber-400 mt-1">
                                {cloudArchiveCount}
                              </p>
                            </div>
                          </div>
                        </div>

          {/* Fees & Finance Cloud Sync & Preview Section */}
          <div className="bg-card p-6 rounded-xl border border-border shadow-sm mt-6">
            <div className="flex items-center justify-between mb-2">
              <h3 className="text-lg font-semibold">Fees &amp; Finance Cloud Sync</h3>
              <Badge variant="outline" className="bg-cyan-50 text-cyan-700 border-cyan-300">
                Cloud Records: {cloudFeesCount}
              </Badge>
            </div>
            <p className="text-sm text-muted-foreground mb-4">
              Sync fee structures, payment transactions, student balances, and finance records to Firebase Firestore.
            </p>
            <div className="flex flex-col sm:flex-row items-center gap-3">
              <Button
                onClick={syncFeesToCloud}
                disabled={isSyncingFees}
                className="w-full sm:w-auto py-3 px-6 bg-cyan-600 hover:bg-cyan-700 text-white rounded-lg font-medium disabled:opacity-50 flex items-center justify-center gap-2"
              >
                {isSyncingFees && <RefreshCw className="w-5 h-5 animate-spin"/>}
                {isSyncingFees ? 'Syncing Fees...' : 'Sync Fees &amp; Finance to Cloud'}
              </Button>
              <ClearCloudButton
                moduleKey="fees"
                label="Clear Cloud Fees"
                collectionName="fees"
                displayName="Fees"
                count={cloudFeesCount}
                onResetList={() => setCloudFeesList([])}
                onResetCount={setCloudFeesCount}
                className="w-full sm:w-auto"
              />
            </div>

            {cloudFeesList.length > 0 && (
              <div className="mt-6 border-t border-border pt-4">
                <h4 className="text-sm font-semibold mb-3 flex items-center justify-between">
                  <span>Synced Fees &amp; Finance Preview ({cloudFeesList.length})</span>
                  <div className="flex items-center gap-3">
                    <button
                      onClick={() => handleTestCloudTables(true)}
                      className="text-xs text-primary hover:underline flex items-center gap-1 font-medium"
                    >
                      <RefreshCw size={12} /> Refresh Fees
                    </button>
                  </div>
                </h4>
                <div className="w-full overflow-x-auto min-w-0 scrollbar-thin max-h-60 border border-border rounded-lg">
                  <Table className="w-full text-left border-collapse min-w-[600px]">
                    <TableHeader className="bg-muted/50 sticky top-0">
                      <TableRow>
                        <TableHead className="p-2 font-medium whitespace-nowrap">Student / Adm No</TableHead>
                        <TableHead className="p-2 font-medium whitespace-nowrap">Fee Amount</TableHead>
                        <TableHead className="p-2 font-medium whitespace-nowrap">Payment Type / Ref</TableHead>
                        <TableHead className="p-2 font-medium whitespace-nowrap">Status</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {cloudFeesList.map((f, idx) => (
                        <TableRow key={`${f.id ?? f.key ?? f.name ?? 'row'}-${idx}`} className="hover:bg-muted/20">
                          <TableCell className="p-2 whitespace-nowrap truncate max-w-[150px] sm:max-w-none">
                            <div className="font-semibold text-slate-900 truncate">{f.student_name || '—'}</div>
                            <div className="font-mono text-xs text-muted-foreground">{f.admission_number || f.id}</div>
                          </TableCell>
                          <TableCell className="p-2 font-semibold text-cyan-700 whitespace-nowrap">
                            KES {Number(f.amount || 0).toLocaleString()}
                            {f.balance > 0 && <span className="block text-[10px] text-red-500 font-normal">Bal: KES {Number(f.balance).toLocaleString()}</span>}
                          </TableCell>
                          <TableCell className="p-2 text-xs whitespace-nowrap">
                            <div className="uppercase font-medium text-slate-800">{f.payment_method || 'Cash'}</div>
                            <div className="text-muted-foreground font-mono truncate max-w-[150px]">{f.transaction_ref || '—'}</div>
                          </TableCell>
                          <TableCell className="p-2 whitespace-nowrap">
                            <Badge
                              variant="outline"
                              className={
                                f.status === 'Fully Cleared' || f.status === 'Paid'
                                  ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                                  : 'bg-amber-50 text-amber-700 border-amber-200'
                              }
                            >
                              {f.status || 'Paid'}
                            </Badge>
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              </div>
            )}
          </div>

          {/* Promote Learners Cloud Sync & Preview Section */}
          <div className="bg-card p-6 rounded-xl border border-border shadow-sm mt-6" data-testid="promote-cloud-sync-card">
            <div className="flex items-center justify-between mb-2">
              <h3 className="text-lg font-semibold">Promote Learners Cloud Sync</h3>
              <Badge variant="outline" className="bg-indigo-50 text-indigo-700 border-indigo-300">
                Cloud Records: {cloudPromoteCount}
              </Badge>
            </div>
            <p className="text-sm text-muted-foreground mb-4">
              Sync learner promotion logs, class transition history, and promoted/graduated records to Firebase Firestore.
            </p>
            <div className="flex flex-col sm:flex-row items-center gap-3">
              <Button
                onClick={handleSyncPromoteLearners}
                disabled={isSyncingPromote}
                className="w-full sm:w-auto py-3 px-6 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg font-medium disabled:opacity-50 flex items-center justify-center gap-2"
              >
                {isSyncingPromote && <RefreshCw className="w-5 h-5 animate-spin"/>}
                {isSyncingPromote ? 'Syncing Promote Learners...' : 'Sync Promote Learners to Cloud'}
              </Button>
              <Button
                type="button"
                variant="destructive"
                onClick={handleClearPromoteLearners}
                disabled={cloudPromoteCount === 0 || isClearingPromote}
                className="w-full sm:w-auto py-3 px-6 bg-red-600 hover:bg-red-700 text-white rounded-lg font-medium disabled:opacity-50 flex items-center justify-center gap-2"
              >
                {isClearingPromote ? <RefreshCw className="w-5 h-5 animate-spin" /> : <span aria-hidden="true">🗑️</span>}
                {isClearingPromote ? 'Clearing Promotions...' : 'Clear Cloud Promotions'}
              </Button>
            </div>

            {cloudPromoteList.length > 0 && (
              <div className="mt-6 border-t border-border pt-4">
                <h4 className="text-sm font-semibold mb-3 flex items-center justify-between">
                  <span>Synced Promote Learners Preview ({cloudPromoteList.length})</span>
                  <div className="flex items-center gap-3">
                    <button
                      onClick={() => handleTestCloudTables(true)}
                      className="text-xs text-primary hover:underline flex items-center gap-1 font-medium"
                    >
                      <RefreshCw size={12} /> Refresh Promotions
                    </button>
                  </div>
                </h4>
                <div className="w-full overflow-x-auto min-w-0 scrollbar-thin max-h-60 border border-border rounded-lg">
                  <Table className="w-full text-left border-collapse min-w-[600px]">
                    <TableHeader className="bg-muted/50 sticky top-0">
                      <TableRow>
                        <TableHead className="p-2 font-medium whitespace-nowrap">Learner / Adm No</TableHead>
                        <TableHead className="p-2 font-medium whitespace-nowrap">Class Transition</TableHead>
                        <TableHead className="p-2 font-medium whitespace-nowrap">Status</TableHead>
                        <TableHead className="p-2 font-medium whitespace-nowrap">Academic Year</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {cloudPromoteList.map((p, idx) => (
                        <TableRow key={`${p.id ?? p.key ?? p.name ?? 'row'}-${idx}`} className="hover:bg-muted/20">
                          <TableCell className="p-2 whitespace-nowrap truncate max-w-[150px] sm:max-w-none">
                            <div className="font-semibold text-slate-900 truncate">{p.learner_name || p.learnerName || p.promotedBy || '—'}</div>
                            <div className="font-mono text-xs text-muted-foreground">{p.admission_number || p.admissionNumber || p.id}</div>
                          </TableCell>
                          <TableCell className="p-2 text-xs whitespace-nowrap">
                            {p.from_grade && p.to_grade ? (
                              <span className="font-medium text-slate-800">{p.from_grade} → {p.to_grade}</span>
                            ) : (
                              <span className="text-muted-foreground">{p.to_grade || p.newGrade || '—'}</span>
                            )}
                          </TableCell>
                          <TableCell className="p-2 whitespace-nowrap">
                            <Badge
                              variant="outline"
                              className={
                                p.status === 'Graduated'
                                  ? 'bg-amber-50 text-amber-700 border-amber-200'
                                  : 'bg-indigo-50 text-indigo-700 border-indigo-200'
                              }
                            >
                              {p.status || p.recordType || 'Promoted'}
                            </Badge>
                          </TableCell>
                          <TableCell className="p-2 text-xs text-muted-foreground whitespace-nowrap">
                            {p.academic_year || p.academicYear || p.year || '—'}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              </div>
            )}
          </div>

          {/* Settings Cloud Sync & Preview Section */}
          <div className="bg-card p-6 rounded-xl border border-border shadow-sm mt-6" data-testid="settings-cloud-sync-card">
            <div className="flex items-center justify-between mb-2">
              <h3 className="text-lg font-semibold">Settings Cloud Sync</h3>
              <Badge variant="outline" className="bg-indigo-50 text-indigo-700 border-indigo-300">
                Cloud Records: {cloudSettingsCount}
              </Badge>
            </div>
            <p className="text-sm text-muted-foreground mb-4">
              Sync school system settings, preferences, and profile configuration to Firebase Firestore.
            </p>
            <div className="flex flex-col sm:flex-row items-center gap-3">
              <Button
                onClick={handleSyncSettings}
                disabled={isSyncingSettings}
                className="w-full sm:w-auto py-3 px-6 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg font-medium disabled:opacity-50 flex items-center justify-center gap-2"
              >
                {isSyncingSettings && <RefreshCw className="w-5 h-5 animate-spin"/>}
                {isSyncingSettings ? 'Syncing Settings...' : 'Sync Settings to Cloud'}
              </Button>
              <Button
                type="button"
                variant="destructive"
                onClick={handleClearSettings}
                disabled={cloudSettingsCount === 0 || isClearingSettings}
                className="w-full sm:w-auto py-3 px-6 bg-red-600 hover:bg-red-700 text-white rounded-lg font-medium disabled:opacity-50 flex items-center justify-center gap-2"
              >
                {isClearingSettings ? <RefreshCw className="w-5 h-5 animate-spin" /> : <span aria-hidden="true">🗑️</span>}
                {isClearingSettings ? 'Clearing Settings...' : 'Clear Cloud Settings'}
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={async () => {
                  try {
                    const settingsSnap = await readCloudCollection('settings', true);
                    const settingsDocs = settingsSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
                    const merged: Record<string, any> = {};
                    settingsDocs.forEach((docData: any) => {
                      Object.assign(merged, extractLiveSchoolSettings(docData));
                      const sourceKey = String(docData.sourceKey || docData.id || '').trim();
                      if (sourceKey && sourceKey !== docData.id) {
                        try {
                          const existing = JSON.parse(localStorage.getItem(sourceKey) || '{}');
                          localStorage.setItem(sourceKey, JSON.stringify({ ...existing, ...docData }));
                        } catch {}
                      }
                    });
                    if (Object.keys(merged).length > 0) {
                      applyLiveSchoolSettings(merged);
                      showSuccess(`Pulled ${settingsDocs.length} settings record(s) from Firestore — Cover Page updated instantly!`);
                    } else {
                      showError('No settings records found in Firestore to pull.');
                    }
                    setCloudSettingsList(settingsDocs);
                    setCloudSettingsCount(settingsDocs.length);
                  } catch (err: any) {
                    console.error('Settings pull error:', err);
                    showError(`Failed to pull settings from Firestore: ${err?.message || 'Unknown error'}`);
                  }
                }}
                disabled={isSyncingSettings}
                className="w-full sm:w-auto py-3 px-6 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg font-medium disabled:opacity-50 flex items-center justify-center gap-2"
              >
                <RefreshCw className="w-4 h-4" />
                Pull Settings from Cloud
              </Button>
            </div>

            {cloudSettingsList.length > 0 && (
              <div className="mt-6 border-t border-border pt-4">
                <h4 className="text-sm font-semibold mb-3 flex items-center justify-between">
                  <span>Synced Settings Preview ({cloudSettingsList.length})</span>
                  <div className="flex items-center gap-3">
                    <button
                      onClick={() => handleTestCloudTables(true)}
                      className="text-xs text-primary hover:underline flex items-center gap-1 font-medium"
                    >
                      <RefreshCw size={12} /> Refresh Settings
                    </button>
                  </div>
                </h4>
                <div className="w-full overflow-x-auto min-w-0 scrollbar-thin max-h-60 border border-border rounded-lg">
                  <Table className="w-full text-left border-collapse min-w-[600px]">
                    <TableHeader className="bg-muted/50 sticky top-0">
                      <TableRow>
                        <TableHead className="p-2 font-medium whitespace-nowrap">Settings Key / Document</TableHead>
                        <TableHead className="p-2 font-medium whitespace-nowrap">School / Term</TableHead>
                        <TableHead className="p-2 font-medium whitespace-nowrap">Status</TableHead>
                        <TableHead className="p-2 font-medium whitespace-nowrap">Last Synced</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {cloudSettingsList.map((s, idx) => (
                        <TableRow key={`${s.id ?? s.key ?? s.name ?? 'row'}-${idx}`} className="hover:bg-muted/20">
                          <TableCell className="p-2 whitespace-nowrap truncate max-w-[150px] sm:max-w-none">
                            <div className="font-semibold text-slate-900 truncate">{s.schoolName || s.school_name || s.sourceKey || '—'}</div>
                            <div className="font-mono text-xs text-muted-foreground">{s.sourceKey || s.id}</div>
                          </TableCell>
                          <TableCell className="p-2 text-xs whitespace-nowrap">
                            <span className="font-medium text-slate-800">{normalizeTermValue(s.currentTerm || s.term) || s.currentTerm || s.term || '—'}</span>
                            <span className="text-muted-foreground"> ({s.academicYear || s.academic_year || s.year || '—'})</span>
                          </TableCell>
                          <TableCell className="p-2 whitespace-nowrap">
                            <Badge
                              variant="outline"
                              className="bg-indigo-50 text-indigo-700 border-indigo-200"
                            >
                              {s.recordType || 'Settings'}
                            </Badge>
                          </TableCell>
                          <TableCell className="p-2 text-xs text-muted-foreground whitespace-nowrap">
                            {s.syncedAt || s.updatedAt || s.updated_at || '—'}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              </div>
            )}
          </div>

          {/* Transferred Archive Cloud Sync & Preview Section */}
          <div className="bg-card p-6 rounded-xl border border-border shadow-sm mt-6" data-testid="transferred-archive-cloud-sync-card">
            <div className="flex items-center justify-between mb-2">
              <h3 className="text-lg font-semibold">Transferred Archive Cloud Sync</h3>
              <Badge variant="outline" className="bg-amber-50 text-amber-700 border-amber-300">
                Cloud Records: {cloudArchiveCount}
              </Badge>
            </div>
            <p className="text-sm text-muted-foreground mb-4">
              Sync transferred learner &amp; clearance records to Firebase Firestore.
            </p>
            <div className="flex flex-col sm:flex-row items-center gap-3">
              <Button
                onClick={handleSyncTransferredArchiveToCloud}
                disabled={isSyncingArchive}
                className="w-full sm:w-auto py-3 px-6 bg-amber-600 hover:bg-amber-700 text-white rounded-lg font-medium disabled:opacity-50 flex items-center justify-center gap-2"
              >
                {isSyncingArchive && <RefreshCw className="w-5 h-5 animate-spin"/>}
                {isSyncingArchive ? 'Syncing Transferred Archive...' : 'Sync Transferred Archive to Cloud'}
              </Button>
              <Button
                type="button"
                variant="destructive"
                onClick={handleClearTransferredArchive}
                disabled={cloudArchiveCount === 0 || isClearingArchive}
                className="w-full sm:w-auto py-3 px-6 bg-red-600 hover:bg-red-700 text-white rounded-lg font-medium disabled:opacity-50 flex items-center justify-center gap-2"
              >
                {isClearingArchive ? <RefreshCw className="w-5 h-5 animate-spin" /> : <span aria-hidden="true">🗑️</span>}
                {isClearingArchive ? 'Clearing Cloud Archive...' : 'Clear Cloud Archive'}
              </Button>
            </div>

            {cloudArchiveList.length > 0 && (
              <div className="mt-6 border-t border-border pt-4">
                <h4 className="text-sm font-semibold mb-3 flex items-center justify-between">
                  <span>Synced Transferred Archive Preview ({cloudArchiveList.length})</span>
                  <div className="flex items-center gap-3">
                    <button
                      onClick={() => handleTestCloudTables(true)}
                      className="text-xs text-primary hover:underline flex items-center gap-1 font-medium"
                    >
                      <RefreshCw size={12} /> Refresh Archive
                    </button>
                  </div>
                </h4>
                <div className="w-full overflow-x-auto min-w-0 scrollbar-thin max-h-60 border border-border rounded-lg">
                  <Table className="w-full text-left border-collapse min-w-[600px]">
                    <TableHeader className="bg-muted/50 sticky top-0">
                      <TableRow>
                        <TableHead className="p-2 font-medium whitespace-nowrap">Learner / Adm No</TableHead>
                        <TableHead className="p-2 font-medium whitespace-nowrap">Transfer Ref #</TableHead>
                        <TableHead className="p-2 font-medium whitespace-nowrap">Destination</TableHead>
                        <TableHead className="p-2 font-medium whitespace-nowrap">Transfer Date</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {cloudArchiveList.map((r, idx) => (
                        <TableRow key={`${r.id ?? r.key ?? r.name ?? 'row'}-${idx}`} className="hover:bg-muted/20">
                          <TableCell className="p-2 whitespace-nowrap truncate max-w-[150px] sm:max-w-none">
                            <div className="font-semibold text-slate-900 truncate">{r.name || '—'}</div>
                            <div className="font-mono text-xs text-muted-foreground">{r.admNo || r.id}</div>
                          </TableCell>
                          <TableCell className="p-2 whitespace-nowrap">
                            <code className="text-[11px] font-black text-slate-600 bg-slate-100 px-2 py-1 rounded-md whitespace-nowrap inline-block">
                              {r.certificateNumber || '—'}
                            </code>
                          </TableCell>
                          <TableCell className="p-2 text-xs whitespace-nowrap">
                            <span className="font-medium text-slate-800">{r.destinationSchool || '—'}</span>
                          </TableCell>
                          <TableCell className="p-2 text-xs text-muted-foreground whitespace-nowrap">
                            {r.transferDate || '—'}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              </div>
            )}
          </div>

          {/* Attendance Records Cloud Sync & Preview Section */}
          <div className="bg-card p-6 rounded-xl border border-border shadow-sm mt-6">
            <div className="flex items-center justify-between mb-2">
              <h3 className="text-lg font-semibold">Attendance Records Cloud Sync</h3>
              <span className="text-xs bg-blue-100 text-blue-800 dark:bg-blue-900 dark:text-blue-200 px-2.5 py-1 rounded-full font-medium">
                Cloud: {cloudAttendanceCount}
              </span>
            </div>
            <p className="text-sm text-muted-foreground mb-4">
              Sync daily roll call check-ins and attendance records to Firebase Firestore.
            </p>
            <div className="flex flex-col sm:flex-row items-center gap-3">
              <button
                onClick={handleSyncAttendance}
                disabled={isSyncingAttendance}
                className="w-full sm:flex-1 py-3 px-4 bg-primary text-primary-foreground rounded-lg font-medium hover:opacity-90 disabled:opacity-50 flex items-center justify-center gap-2"
              >
                {isSyncingAttendance && <RefreshCw className="w-5 h-5 animate-spin"/>}
                {isSyncingAttendance ? 'Syncing Attendance...' : 'Sync Attendance Records to Cloud'}
              </button>
              <ClearCloudButton
                moduleKey="attendance"
                label="Clear Cloud Attendance"
                collectionName="attendance_records"
                displayName="Attendance"
                count={cloudAttendanceCount}
                onResetList={() => setCloudAttendanceList([])}
                onResetCount={setCloudAttendanceCount}
                className="w-full sm:w-auto"
              />
            </div>

            {cloudAttendanceList.length > 0 && (
              <div className="mt-6 border-t border-border pt-4">
                <h4 className="text-sm font-semibold mb-3 flex items-center justify-between">
                  <span>Synced Attendance Records Preview ({cloudAttendanceList.length})</span>
                  <button
                    onClick={() => handleTestCloudTables(true)}
                    className="text-xs text-primary hover:underline flex items-center gap-1 font-medium"
                  >
                    <RefreshCw size={12} /> Refresh Attendance
                  </button>
                </h4>
                <div className="w-full overflow-x-auto min-w-0 scrollbar-thin max-h-60 border border-border rounded-lg">
                  <Table className="w-full text-left border-collapse min-w-[600px]">
                    <TableHeader className="bg-muted/50 sticky top-0">
                      <TableRow>
                        <TableHead className="p-2 font-medium">Adm No</TableHead>
                        <TableHead className="p-2 font-medium">Learner</TableHead>
                        <TableHead className="p-2 font-medium">Date</TableHead>
                        <TableHead className="p-2 font-medium">Status</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {cloudAttendanceList.map((a, idx) => (
                        <TableRow key={`${a.id ?? a.key ?? a.name ?? 'row'}-${idx}`} className="hover:bg-muted/20">
                          <TableCell className="p-2 font-mono text-xs">{a.admission_number}</TableCell>
                          <TableCell className="p-2 font-medium">{a.learner_name || '—'}</TableCell>
                          <TableCell className="p-2 text-xs text-muted-foreground">{a.date}</TableCell>
                          <TableCell className="p-2">
                            <Badge 
                              variant="outline" 
                              className={
                                a.status === 'present' 
                                  ? 'bg-emerald-50 text-emerald-700 border-emerald-200' 
                                  : 'bg-red-50 text-red-700 border-red-200'
                              }
                            >
                              {a.status}
                            </Badge>
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              </div>
            )}
          </div>

          {/* Grades Cloud Sync & Preview Section */}
          <div className="bg-card p-6 rounded-xl border border-border shadow-sm mt-6">
            <div className="flex items-center justify-between mb-2">
              <h3 className="text-lg font-semibold">Exam Creator Cloud Sync</h3>
              <Badge variant="outline" className="bg-purple-50 text-purple-700 border-purple-300">
                Cloud Exams: {cloudExamsCount}
              </Badge>
            </div>
            <p className="text-sm text-muted-foreground mb-4">
              Sync exams created in the Exam Creator module to the 'exam_creator_records' Firestore collection.
            </p>
            <div className="flex flex-col sm:flex-row items-center gap-3">
              <Button
                onClick={syncExamsToCloud}
                disabled={isSyncingExams}
                className="w-full sm:flex-1 py-3 px-4 bg-purple-600 hover:bg-purple-700 text-white rounded-lg font-medium disabled:opacity-50 flex items-center justify-center gap-2"
              >
                {isSyncingExams && <RefreshCw className="w-5 h-5 animate-spin"/>}
                {isSyncingExams ? 'Syncing Exam Records...' : 'Sync Exam Creator Records'}
              </Button>
              <ClearCloudButton
                moduleKey="exams"
                label="Clear Cloud Exam Creator"
                collectionName="exam_creator_records"
                displayName="Exam Creator"
                count={cloudExamsCount}
                onResetList={() => setCloudExamsList([])}
                onResetCount={setCloudExamsCount}
                className="w-full sm:w-auto"
              />
            </div>

            {cloudExamsList.length > 0 && (
              <div className="mt-6 border-t border-border pt-4">
                <h4 className="text-sm font-semibold mb-3 flex items-center justify-between">
                  <span>Synced Exam Creator Preview ({cloudExamsList.length})</span>
                  <button
                    onClick={() => handleTestCloudTables(true)}
                    className="text-xs text-primary hover:underline flex items-center gap-1 font-medium"
                  >
                    <RefreshCw size={12} /> Refresh Exams
                  </button>
                </h4>
                <div className="max-h-60 overflow-y-auto border border-border rounded-lg">
                  <Table>
                    <TableHeader className="bg-muted/50 sticky top-0">
                      <TableRow>
                        <TableHead className="p-2 font-medium">Exam ID / Ref</TableHead>
                        <TableHead className="p-2 font-medium">Title</TableHead>
                        <TableHead className="p-2 font-medium">Subject & Grade</TableHead>
                        <TableHead className="p-2 font-medium">Questions</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {cloudExamsList.map((ex, idx) => (
                        <TableRow key={`${ex.id ?? ex.key ?? ex.name ?? 'row'}-${idx}`} className="hover:bg-muted/20">
                          <TableCell className="p-2 font-mono text-xs">{ex.exam_id || ex.id || '—'}</TableCell>
                          <TableCell className="p-2 font-semibold text-slate-900">{ex.title || ex.exam_title || '—'}</TableCell>
                          <TableCell className="p-2 text-xs">
                            <div className="font-medium text-slate-800">{ex.subject || '—'}</div>
                            <div className="text-muted-foreground">{ex.grade_level || ex.grade_id || '—'}</div>
                          </TableCell>
                          <TableCell className="p-2 text-xs">
                            <Badge variant="outline" className="bg-purple-50 text-purple-700 border-purple-200">
                              {Array.isArray(ex.question_bank) ? ex.question_bank.length : (ex.total_questions || 0)} Qs
                            </Badge>
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              </div>
            )}
          </div>

          {/* Grades Cloud Sync & Preview Section */}
          <div className="bg-card p-6 rounded-xl border border-border shadow-sm mt-6">
            <div className="flex items-center justify-between mb-2">
              <h3 className="text-lg font-semibold">Grades Collection Cloud Sync</h3>
              <Badge variant="outline" className="bg-indigo-50 text-indigo-700 border-indigo-300">
                Cloud Grades: {cloudGradesCount}
              </Badge>
            </div>
            <p className="text-sm text-muted-foreground mb-4">
              Sync our 11 main grade levels (PP1 through Grade 9) to the 'grades' collection in Firebase Firestore.
            </p>
            <div className="flex flex-col sm:flex-row items-center gap-3">
              <Button
                onClick={handleSyncGrades}
                disabled={isSyncingGrades}
                className="w-full sm:flex-1 py-3 px-4 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg font-medium disabled:opacity-50 flex items-center justify-center gap-2"
              >
                {isSyncingGrades && <RefreshCw className="w-5 h-5 animate-spin"/>}
                {isSyncingGrades ? 'Syncing Grades...' : 'Sync 11 Grades to Firestore'}
              </Button>
              <ClearCloudButton
                moduleKey="grades"
                label="Clear Cloud Grades"
                collectionName="grades"
                displayName="Grades"
                count={cloudGradesCount}
                onResetList={() => setCloudGradesList([])}
                onResetCount={setCloudGradesCount}
                className="w-full sm:w-auto"
              />
            </div>

            {cloudGradesList.length > 0 && (
              <div className="mt-6 border-t border-border pt-4">
                <h4 className="text-sm font-semibold mb-3 flex items-center justify-between">
                  <span>Synced Grades Preview ({cloudGradesList.length})</span>
                  <button
                    onClick={() => handleTestCloudTables(true)}
                    className="text-xs text-primary hover:underline flex items-center gap-1 font-medium"
                  >
                    <RefreshCw size={12} /> Refresh Grades
                  </button>
                </h4>
                <div className="max-h-60 overflow-y-auto border border-border rounded-lg">
                  <Table>
                    <TableHeader className="bg-muted/50 sticky top-0">
                      <TableRow>
                        <TableHead className="p-2 font-medium">Grade ID</TableHead>
                        <TableHead className="p-2 font-medium">Grade Name</TableHead>
                        <TableHead className="p-2 font-medium">Category</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {cloudGradesList.map((g, idx) => (
                        <TableRow key={`${g.id ?? g.key ?? g.name ?? 'row'}-${idx}`} className="hover:bg-muted/20">
                          <TableCell className="p-2 font-mono text-xs">{g.id}</TableCell>
                          <TableCell className="p-2 font-semibold text-slate-900">{g.name}</TableCell>
                          <TableCell className="p-2">
                            <Badge variant="outline" className="bg-indigo-50 text-indigo-700 border-indigo-200">
                              {g.category}
                            </Badge>
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              </div>
            )}
          </div>

          {/* Streams & Classes Cloud Sync & Preview Section */}
          <div className="bg-card p-6 rounded-xl border border-border shadow-sm mt-6">
            <div className="flex items-center justify-between mb-2">
              <h3 className="text-lg font-semibold">Streams & Classes Cloud Sync</h3>
              <Badge variant="outline" className="bg-purple-50 text-purple-700 border-purple-300">
                Cloud Streams: {cloudStreamsCount}
              </Badge>
            </div>
            <p className="text-sm text-muted-foreground mb-4">
              Sync local grades, streams, and class structures to Firebase Firestore.
            </p>
            <div className="flex flex-col sm:flex-row items-center gap-3">
              <Button
                onClick={handleSyncStreams}
                disabled={isSyncingStreams}
                className="w-full sm:flex-1 py-3 px-4 bg-purple-600 hover:bg-purple-700 text-white rounded-lg font-medium disabled:opacity-50 flex items-center justify-center gap-2"
              >
                {isSyncingStreams && <RefreshCw className="w-5 h-5 animate-spin"/>}
                {isSyncingStreams ? 'Syncing Streams...' : 'Sync Streams & Classes to Cloud'}
              </Button>
              <ClearCloudButton
                moduleKey="streams"
                label="Clear Cloud Streams"
                collectionName="streams"
                displayName="Streams"
                count={cloudStreamsCount}
                onResetList={() => setCloudStreamsList([])}
                onResetCount={setCloudStreamsCount}
                className="w-full sm:w-auto"
              />
            </div>

            {cloudStreamsList.length > 0 && (
              <div className="mt-6 border-t border-border pt-4">
                <h4 className="text-sm font-semibold mb-3 flex items-center justify-between">
                  <span>Synced Streams & Classes Preview ({cloudStreamsList.length})</span>
                  <button
                    onClick={() => handleTestCloudTables(true)}
                    className="text-xs text-primary hover:underline flex items-center gap-1 font-medium"
                  >
                    <RefreshCw size={12} /> Refresh Streams
                  </button>
                </h4>
                <div className="max-h-60 overflow-y-auto border border-border rounded-lg">
                  <Table>
                    <TableHeader className="bg-muted/50 sticky top-0">
                      <TableRow>
                        <TableHead className="p-2 font-medium">Grade</TableHead>
                        <TableHead className="p-2 font-medium">Stream Name</TableHead>
                        <TableHead className="p-2 font-medium">Class Teacher</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {cloudStreamsList.map((s, idx) => (
                        <TableRow key={`${s.id ?? s.key ?? s.name ?? 'row'}-${idx}`} className="hover:bg-muted/20">
                          <TableCell className="p-2 font-semibold text-slate-900">{s.grade}</TableCell>
                          <TableCell className="p-2">
                            <Badge variant="outline" className="bg-purple-50 text-purple-700 border-purple-200">
                              {s.stream_name || s.stream || s.name}
                            </Badge>
                          </TableCell>
                          <TableCell className="p-2 text-muted-foreground text-xs">{s.class_teacher || s.teacher || 'Unassigned'}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              </div>
            )}
          </div>

          {/* Assessment Marks Cloud Sync & Preview Section */}
          <div className="bg-card p-6 rounded-xl border border-border shadow-sm mt-6">
            <div className="flex items-center justify-between mb-2">
              <h3 className="text-lg font-semibold">Assessment Marks Cloud Sync</h3>
              <Badge variant="outline" className="bg-emerald-50 text-emerald-700 border-emerald-300">
                Cloud Marks: {cloudAssessmentCount}
              </Badge>
            </div>
            <p className="text-sm text-muted-foreground mb-4">
              Sync local CBC assessment scores to Firebase Firestore.
            </p>
            <div className="flex flex-col sm:flex-row items-center gap-3">
              <Button
                onClick={handleSyncAssessmentMarks}
                disabled={isSyncingAssessments}
                className="w-full sm:flex-1 py-3 px-4 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg font-medium disabled:opacity-50 flex items-center justify-center gap-2"
              >
                {isSyncingAssessments && <RefreshCw className="w-5 h-5 animate-spin"/>}
                {isSyncingAssessments ? 'Syncing Assessment Marks...' : 'Sync Assessment Marks to Cloud'}
              </Button>
              <ClearCloudButton
                moduleKey="assessmentMarks"
                label="Clear Cloud Assessment Marks"
                collectionName="schools/munyaka-primary-js/marks"
                displayName="Assessment Marks"
                count={cloudAssessmentCount}
                onResetList={() => { setCloudAssessmentMarks([]); setCloudMarksList([]); setCloudMarksCount(0); setMarksCount(0); }}
                onResetCount={setCloudAssessmentCount}
                className="w-full sm:w-auto"
                extraCollectionName="marks"
              />
            </div>

            {cloudAssessmentMarks.length > 0 && (() => {
              // Build a lookup map from learners list: normalized adm -> learner name
              const learnerNameByAdm = new Map<string, string>();
              const allLocalL = gatherAllLocalLearners();
              const combinedLearnersForPreview = [...(cloudLearnersList || []), ...allLocalL];
              combinedLearnersForPreview.forEach((l: any) => {
                const rawAdm = String(l.admissionNumber || l.admission_number || l.admNo || l.admission_no || l.id || '').replace(/^learner-/i, '').trim();
                if (!rawAdm) return;
                const name = String(l.name || l.fullName || l.studentName || l.learnerName || l.otherNames || [l.firstName, l.lastName].filter(Boolean).join(' ') || '').trim();
                if (name) {
                  learnerNameByAdm.set(rawAdm.toLowerCase(), name);
                  learnerNameByAdm.set(`learner-${rawAdm}`.toLowerCase(), name);
                }
              });

              // Filter out orphaned / unregistered mark IDs (e.g. MUN-8663-2026, MUN-9068-2026) that are not in learnerNameByAdm
              const registeredAdmSet = new Set(Array.from(learnerNameByAdm.keys()).map(k => k.replace(/^learner-/i, '').trim().toLowerCase()));

              // Detect unregistered mark IDs in cloud data for auditing & warning (excluding known subject names)
              const knownSubjects = [
                'english','kiswahili','mathematic','mathematics','science','social studies',
                'agriculture','creative arts','creative','religious education','cre','ire','hre',
                'arabic','french','german','mandarin','music','art & craft','physical education',
                'pe','business','computer science'
              ];
              const unregisteredMarkIds = new Set<string>();
              const malformedSubjectDocs: string[] = [];

              cloudAssessmentMarks.forEach((m: any) => {
                let cleanAdm = String(m.admission_number || m.admissionNumber || m.learner_id || '').trim().replace(/^learner-/i, '').toLowerCase();
                if (!cleanAdm) return;
                const isSubject = knownSubjects.some(subj => cleanAdm.includes(subj));
                if (isSubject) {
                  malformedSubjectDocs.push(m.id || cleanAdm);
                } else if (registeredAdmSet.size > 0 && !registeredAdmSet.has(cleanAdm)) {
                  unregisteredMarkIds.add(cleanAdm);
                }
              });

              // Normalize each mark into { cleanAdm, learnerName, subject, score, maxScore, term }
              type NormMark = { cleanAdm: string; learnerName: string; subject: string; score: number; maxScore: number; term: string };
              const normMarks: NormMark[] = [];
              cloudAssessmentMarks.forEach((m: any) => {
                let cleanAdm = String(m.admission_number || m.admissionNumber || m.learner_id || '').trim();
                let subName = String(m.learning_area || m.learningArea || m.subject || 'General').trim();

                // Detect and fix swapped fields where admission_number is actually a subject name
                const isAdmSubject = [
                  'english','kiswahili','mathematic','mathematics','science','social studies',
                  'agriculture','creative arts','creative','religious education','cre','ire','hre',
                  'arabic','french','german','mandarin','music','art & craft','physical education',
                  'pe','business','computer science'
                ].some(s => cleanAdm.toLowerCase().includes(s));

                if (isAdmSubject && !subName.toLowerCase().includes('creative') && !subName.toLowerCase().includes('religious')) {
                  const temp = cleanAdm;
                  cleanAdm = subName;
                  subName = temp;
                }

                cleanAdm = cleanAdm.replace(/^learner-/i, '').trim();
                if (!cleanAdm) return;

                // Check against registered learners (if any learners exist, drop unregistered ones)
                const checkKey = cleanAdm.toLowerCase();
                if (registeredAdmSet.size > 0 && !registeredAdmSet.has(checkKey) && !registeredAdmSet.has(`mun-${checkKey}`)) {
                  return; // Skip unregistered / orphaned mark IDs
                }

                // If cleanAdm looks like a subject name (not a learner id), skip it
                const lowerAdm = cleanAdm.toLowerCase();
                const looksLikeSubject = [
                  'english','kiswahili','mathematic','mathematics','science','social studies',
                  'agriculture','creative arts','creative','religious education','cre','ire','hre',
                  'arabic','french','german','mandarin','music','art & craft','physical education',
                  'pe','business','computer science'
                ].some(s => lowerAdm.includes(s));
                if (looksLikeSubject) {
                  return;
                }

                // Resolve learner name strictly prioritizing learners directory (learnerNameByAdm) by normalized cleanAdm
                const lookupKey = cleanAdm.toLowerCase();
                let learnerName = learnerNameByAdm.get(lookupKey) || learnerNameByAdm.get(`mun-${lookupKey}`.toLowerCase()) || learnerNameByAdm.get(`learner-${lookupKey}`.toLowerCase()) || '';

                if (!learnerName) {
                  const rawName = String(m.learner_name || m.learnerName || m.studentName || m.name || '').trim();
                  const isRawNameSubject = [
                    'english','kiswahili','mathematic','mathematics','science','social studies',
                    'agriculture','creative arts','creative','religious education','cre','ire','hre',
                    'arabic','french','german','mandarin','music','art & craft','physical education',
                    'pe','business','computer science'
                  ].some(s => rawName.toLowerCase().includes(s));

                  if (!isRawNameSubject && rawName && !rawName.toLowerCase().startsWith('learner') && rawName !== cleanAdm) {
                    learnerName = rawName;
                  }
                }

                // Final guard: never allow subject names to be used as learner name
                const isLearnerNameASubject = [
                  'english','kiswahili','mathematic','mathematics','science','social studies',
                  'agriculture','creative arts','creative','religious education','cre','ire','hre',
                  'arabic','french','german','mandarin','music','art & craft','physical education',
                  'pe','business','computer science'
                ].some(s => learnerName.toLowerCase().includes(s));

                if (isLearnerNameASubject) {
                  learnerName = '';
                }

                const rawSubject = subName;
                let subject = rawSubject;
                const subLower = rawSubject.toLowerCase();
                if (subLower.includes('creative') || subLower.includes('arts') || subLower.includes('art & craft')) {
                  subject = 'Creative Arts';
                } else if (subLower.includes('religious') || subLower.includes('cre') || subLower.includes('ire') || subLower.includes('hre') || subLower.includes('religious education')) {
                  subject = 'Religious Education (CRE/IRE/HRE)';
                } else if (subLower.includes('math')) {
                  subject = 'Mathematics';
                } else if (subLower.includes('eng')) {
                  subject = 'English';
                } else if (subLower.includes('kisw')) {
                  subject = 'Kiswahili';
                } else if (subLower.includes('science') && subLower.includes('tech')) {
                  subject = 'Science & Technology';
                } else if (subLower.includes('social')) {
                  subject = 'Social Studies';
                } else if (subLower.includes('agri') || subLower.includes('nutrition')) {
                  subject = 'Agriculture & Nutrition';
                }

                const score = Number(m.score ?? m.marks ?? m.points ?? 0);
                const maxScore = Number(m.max_score || m.maxScore || 100);
                const term = String(m.term || 'Term 3');

                normMarks.push({ cleanAdm, learnerName, subject, score, maxScore, term });
              });

              // Group strictly by cleanAdm (learner key) — never by subject
              const groupedMap = new Map<string, { admNo: string; learnerName: string; term: string; entries: { subject: string; score: number; maxScore: number }[] }>();
              normMarks.forEach((nm) => {
                if (!nm.cleanAdm || nm.cleanAdm === '' || nm.cleanAdm === 'undefined') return;
                if (!groupedMap.has(nm.cleanAdm)) {
                  groupedMap.set(nm.cleanAdm, {
                    admNo: nm.cleanAdm,
                    learnerName: nm.learnerName,
                    term: nm.term,
                    entries: []
                  });
                }
                const group = groupedMap.get(nm.cleanAdm)!;
                if (nm.learnerName && !group.learnerName) {
                  group.learnerName = nm.learnerName;
                }
                const existingEntry = group.entries.find(e => e.subject.toLowerCase() === nm.subject.toLowerCase());
                if (existingEntry) {
                  if (nm.score > existingEntry.score) {
                    existingEntry.score = nm.score;
                    existingEntry.maxScore = nm.maxScore;
                  }
                } else {
                  group.entries.push({ subject: nm.subject, score: nm.score, maxScore: nm.maxScore });
                }
                if (nm.term && nm.term !== 'Term 3') {
                  group.term = nm.term;
                }
              });
              const groupedList = Array.from(groupedMap.values()).filter(g => g.admNo && g.admNo !== '' && g.learnerName && g.learnerName !== '' && !g.learnerName.toLowerCase().startsWith('learner'));

              return (
              <div className="mt-6 border-t border-border pt-4">
                <h4 className="text-sm font-semibold mb-3 flex items-center justify-between flex-wrap gap-2">
                  <span>Synced Assessment Marks Preview ({normMarks.length} valid mark records across {groupedList.length} registered learners)</span>
                  <div className="flex items-center gap-2">
                    {unregisteredMarkIds.size > 0 && (
                      <span className="text-xs px-2 py-0.5 rounded bg-amber-100 text-amber-800 font-medium">
                        {unregisteredMarkIds.size} orphaned learner ID(s): {Array.from(unregisteredMarkIds).join(', ')}
                      </span>
                    )}
                    {malformedSubjectDocs.length > 0 && (
                      <span className="text-xs px-2 py-0.5 rounded bg-purple-100 text-purple-800 font-medium">
                        {malformedSubjectDocs.length} legacy subject document(s)
                      </span>
                    )}
                    {(unregisteredMarkIds.size > 0 || malformedSubjectDocs.length > 0) && (
                      <button
                        onClick={async () => {
                          const schoolId = "munyaka-primary-js";
                          if (!confirm(`Are you sure you want to purge ${unregisteredMarkIds.size} orphaned learner mark(s) and ${malformedSubjectDocs.length} legacy subject document(s) from Firestore?`)) return;
                          try {
                            const { deleteEntity } = await import('@/services/cascadeDelete');
                            const snap = await readCloudCollection(`schools/${schoolId}/marks`, true);
                            let deletedCount = 0;
                            for (const dSnap of snap.docs) {
                              const data = dSnap.data();
                              const adm = String(data.admission_number || data.admissionNumber || data.learner_id || '').trim().replace(/^learner-/i, '').toLowerCase();
                              if (unregisteredMarkIds.has(adm) || malformedSubjectDocs.includes(dSnap.id) || malformedSubjectDocs.some(s => adm.includes(s))) {
                                // Unified cascading delete per orphaned mark.
                                await deleteEntity('marks', dSnap.id, { record: data });
                                deletedCount++;
                              }
                            }
                            showSuccess(`Successfully purged ${deletedCount} orphaned/legacy mark document(s) from Firestore.`);
                            handleTestCloudTables(true);
                          } catch (e: any) {
                            console.error("Error purging orphaned marks:", e);
                            showError("Failed to purge orphaned marks: " + e.message);
                          }
                        }}
                        className="text-xs bg-red-600 hover:bg-red-700 text-white px-2.5 py-1 rounded font-medium flex items-center gap-1 shadow-sm"
                      >
                        Purge Orphaned / Legacy Marks
                      </button>
                    )}
                    <button
                      onClick={() => handleTestCloudTables(true)}
                      className="text-xs text-primary hover:underline flex items-center gap-1 font-medium"
                    >
                      <RefreshCw size={12} /> Refresh Marks
                    </button>
                  </div>
                </h4>
                <div className="max-h-60 overflow-y-auto border border-border rounded-lg">
                  <Table>
                    <TableHeader className="bg-muted/50 sticky top-0">
                      <TableRow>
                        <TableHead className="p-2 font-medium">Adm No</TableHead>
                        <TableHead className="p-2 font-medium">Learner</TableHead>
                        <TableHead className="p-2 font-medium">Subjects & Scores</TableHead>
                        <TableHead className="p-2 font-medium">Term</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {groupedList.map((g, idx) => (
                        <TableRow key={`${g.admNo ?? 'row'}-${idx}`} className="hover:bg-muted/20">
                          <TableCell className="p-2 font-mono text-xs font-semibold">{g.admNo}</TableCell>
                          <TableCell className="p-2 font-medium text-slate-900">{g.learnerName ? g.learnerName : <span className="text-muted-foreground italic">—</span>}</TableCell>
                          <TableCell className="p-2 text-xs">
                            <div className="flex flex-wrap gap-1.5">
                              {g.entries.map((e, eIdx) => (
                                <span key={eIdx} className="inline-flex items-center px-2 py-0.5 rounded text-xs font-medium bg-emerald-50 text-emerald-800 border border-emerald-200">
                                  {e.subject}: <strong className="ml-1 font-semibold">{e.score}/{e.maxScore}</strong>
                                </span>
                              ))}
                            </div>
                          </TableCell>
                          <TableCell className="p-2 text-muted-foreground text-xs">{g.term}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              </div>
              );
            })()}
          </div>

          {/* Library & E-Resources Cloud Sync & Preview Section */}
          <div className="bg-card p-6 rounded-xl border border-border shadow-sm mt-6">
            <div className="flex items-center justify-between mb-2">
              <h3 className="text-lg font-semibold">Library &amp; E-Resources Cloud Sync</h3>
              <Badge variant="outline" className="bg-amber-50 text-amber-700 border-amber-300">
                Cloud Records: {cloudLibraryCount}
              </Badge>
            </div>
            <p className="text-sm text-muted-foreground mb-4">
              Sync book inventories, borrowing logs, and digital learning resources to Firebase Firestore.
            </p>
            <div className="flex flex-col sm:flex-row items-center gap-3">
              <Button
                onClick={handleSyncLibraryToCloud}
                disabled={isSyncingLibrary}
                className="w-full sm:flex-1 py-3 px-4 bg-amber-600 hover:bg-amber-700 text-white rounded-lg font-medium disabled:opacity-50 flex items-center justify-center gap-2"
              >
                {isSyncingLibrary && <RefreshCw className="w-5 h-5 animate-spin"/>}
                {isSyncingLibrary ? 'Syncing Library Records...' : 'Sync Library Records to Cloud'}
              </Button>
              <ClearCloudButton
                moduleKey="library"
                label="Clear Cloud Library"
                collectionName="library_records"
                displayName="Library"
                count={cloudLibraryCount}
                onResetList={() => setCloudLibraryList([])}
                onResetCount={setCloudLibraryCount}
                className="w-full sm:w-auto"
              />
            </div>

            {cloudLibraryList.length > 0 && (
              <div className="mt-6 border-t border-border pt-4">
                <h4 className="text-sm font-semibold mb-3 flex items-center justify-between">
                  <span>Synced Library &amp; E-Resources Preview ({validCloudLibraryList.length} books / {cloudLibraryList.length} total records)</span>
                  <div className="flex items-center gap-3">
                    <button
                      onClick={() => handleTestCloudTables(true)}
                      className="text-xs text-primary hover:underline flex items-center gap-1 font-medium"
                    >
                      <RefreshCw size={12} /> Refresh Library
                    </button>
                  </div>
                </h4>
                <div className="max-h-60 overflow-y-auto border border-border rounded-lg">
                  <Table>
                    <TableHeader className="bg-muted/50 sticky top-0">
                      <TableRow>
                        <TableHead className="p-2 font-medium">Book Title</TableHead>
                        <TableHead className="p-2 font-medium">Category</TableHead>
                        <TableHead className="p-2 font-medium">Author / ISBN</TableHead>
                        <TableHead className="p-2 font-medium">Copies</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {validCloudLibraryList.length > 0 ? (
                        validCloudLibraryList.map((lib, idx) => (
                          <TableRow key={`${lib.id ?? lib.key ?? lib.name ?? 'row'}-${idx}`} className="hover:bg-muted/20">
                            <TableCell className="p-2 font-semibold text-slate-900">{lib.title || lib.name || lib.bookTitle || '—'}</TableCell>
                            <TableCell className="p-2 text-xs">
                              <Badge variant="outline" className="bg-amber-50 text-amber-700 border-amber-200">
                                {lib.category || lib.type || 'Book'}
                              </Badge>
                            </TableCell>
                            <TableCell className="p-2 text-xs text-muted-foreground">{lib.author || lib.isbn || lib.borrowerName || '—'}</TableCell>
                            <TableCell className="p-2 text-xs font-semibold">{lib.copies || lib.stock || 1}</TableCell>
                          </TableRow>
                        ))
                      ) : (
                        <TableRow>
                          <TableCell colSpan={4} className="p-4 text-center text-xs text-muted-foreground italic">
                            No active library book/e-resource records in cloud (borrowing logs / legacy records are filtered out).
                          </TableCell>
                        </TableRow>
                      )}
                    </TableBody>
                  </Table>
                </div>
              </div>
            )}
          </div>

          {/* Staff Registry Cloud Sync & Preview Section */}
          <div className="bg-card p-6 rounded-xl border border-border shadow-sm mt-6">
            <div className="flex items-center justify-between mb-2">
              <h3 className="text-lg font-semibold">Staff Registry Cloud Sync</h3>
              <Badge variant="outline" className="bg-indigo-50 text-indigo-700 border-indigo-300">
                Cloud Records: {cloudStaffCount}
              </Badge>
            </div>
            <p className="text-sm text-muted-foreground mb-4">
              Sync teaching and non-teaching staff records to the 'staff' Firestore collection.
            </p>
            <div className="flex flex-col sm:flex-row items-center gap-3">
              <Button
                onClick={syncStaffToCloud}
                disabled={isSyncingStaff}
                className="w-full sm:flex-1 py-3 px-4 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg font-medium disabled:opacity-50 flex items-center justify-center gap-2"
              >
                {isSyncingStaff && <RefreshCw className="w-5 h-5 animate-spin"/>}
                {isSyncingStaff ? 'Syncing Staff Registry...' : 'Sync Staff Registry'}
              </Button>
              <ClearCloudButton
                moduleKey="staff"
                label="Clear Cloud Staff"
                collectionName="staff"
                displayName="Staff Registry"
                count={cloudStaffCount}
                onResetList={() => setCloudStaffList([])}
                onResetCount={setCloudStaffCount}
                className="w-full sm:w-auto"
              />
            </div>

            {cloudStaffList.length > 0 && (
              <div className="mt-6 border-t border-border pt-4">
                <h4 className="text-sm font-semibold mb-3 flex items-center justify-between">
                  <span>Synced Staff Registry Preview ({cloudStaffList.length})</span>
                  <div className="flex items-center gap-3">
                    <button
                      onClick={() => handleTestCloudTables(true)}
                      className="text-xs text-primary hover:underline flex items-center gap-1 font-medium"
                    >
                      <RefreshCw size={12} /> Refresh Staff
                    </button>
                  </div>
                </h4>
                <div className="max-h-60 overflow-y-auto border border-border rounded-lg">
                  <Table>
                    <TableHeader className="bg-muted/50 sticky top-0">
                      <TableRow>
                        <TableHead className="p-2 font-medium">Full Name</TableHead>
                        <TableHead className="p-2 font-medium">Role / Designation</TableHead>
                        <TableHead className="p-2 font-medium">TSC / Staff ID</TableHead>
                        <TableHead className="p-2 font-medium">Domain Email</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {cloudStaffList.map((st, idx) => (
                        <TableRow key={`${st.id ?? st.key ?? st.name ?? 'row'}-${idx}`} className="hover:bg-muted/20">
                          <TableCell className="p-2 font-semibold text-slate-900">{st.name || st.fullName || '—'}</TableCell>
                          <TableCell className="p-2 text-xs">
                            <Badge variant="outline" className="bg-indigo-50 text-indigo-700 border-indigo-200">
                              {st.role || st.designation || 'Staff'}
                            </Badge>
                          </TableCell>
                          <TableCell className="p-2 text-xs font-mono text-muted-foreground">{st.tscNumber || st.staffId || st.nationalId || '—'}</TableCell>
                          <TableCell className="p-2 text-xs font-mono text-slate-700">{st.email || '—'}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              </div>
            )}
          </div>

          {/* Report Cards Cloud Sync & Preview Section */}
          <div className="bg-card p-6 rounded-xl border border-border shadow-sm mt-6">
            <div className="flex items-center justify-between mb-2">
              <h3 className="text-lg font-semibold">Report Cards Cloud Sync</h3>
              <Badge variant="outline" className="bg-emerald-50 text-emerald-700 border-emerald-300">
                Cloud Records: {cloudReportCardsCount}
              </Badge>
            </div>
            <p className="text-sm text-muted-foreground mb-4">
              Sync generated termly report card data, overall grade averages, and teacher comments to the 'report_cards' Firestore collection.
            </p>
            <div className="flex flex-col sm:flex-row items-center gap-3">
              <Button
                onClick={syncReportCardsToCloud}
                disabled={isSyncingReportCards}
                className="w-full sm:flex-1 py-3 px-4 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg font-medium disabled:opacity-50 flex items-center justify-center gap-2"
              >
                {isSyncingReportCards && <RefreshCw className="w-5 h-5 animate-spin"/>}
                {isSyncingReportCards ? 'Syncing Report Cards...' : 'Sync Report Cards'}
              </Button>
              <ClearCloudButton
                moduleKey="reportCards"
                label="Clear Cloud Report Cards"
                collectionName="report_cards"
                displayName="Report Cards"
                count={cloudReportCardsCount}
                onResetList={() => setCloudReportCardsList([])}
                onResetCount={setCloudReportCardsCount}
                className="w-full sm:w-auto"
              />
            </div>

            {cloudReportCardsList.length > 0 && (
              <div className="mt-6 border-t border-border pt-4">
                <h4 className="text-sm font-semibold mb-3 flex items-center justify-between">
                  <span>Synced Report Cards Preview ({cloudReportCardsList.length})</span>
                  <div className="flex items-center gap-3">
                    <button
                      onClick={() => handleTestCloudTables(true)}
                      className="text-xs text-primary hover:underline flex items-center gap-1 font-medium"
                    >
                      <RefreshCw size={12} /> Refresh Report Cards
                    </button>
                  </div>
                </h4>
                <div className="max-h-60 overflow-y-auto border border-border rounded-lg">
                  <Table>
                    <TableHeader className="bg-muted/50 sticky top-0">
                      <TableRow>
                        <TableHead className="p-2 font-medium">Student Name / Adm No</TableHead>
                        <TableHead className="p-2 font-medium">Grade & Stream</TableHead>
                        <TableHead className="p-2 font-medium">Term / Year</TableHead>
                        <TableHead className="p-2 font-medium">Overall Level / Status</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {cloudReportCardsList.map((rep, idx) => (
                        <TableRow key={`${rep.id ?? rep.key ?? rep.name ?? 'row'}-${idx}`} className="hover:bg-muted/20">
                          <TableCell className="p-2 font-semibold text-slate-900">
                            {rep.studentName || '—'}
                            <div className="text-[10px] font-mono text-muted-foreground">{rep.studentAdmission || ''}</div>
                          </TableCell>
                          <TableCell className="p-2 text-xs">
                            <Badge variant="outline" className="bg-emerald-50 text-emerald-700 border-emerald-200">
                              {rep.grade || 'Grade'} {rep.stream || ''}
                            </Badge>
                          </TableCell>
                          <TableCell className="p-2 text-xs text-muted-foreground">{rep.term || 'Term 1'} ({rep.year || '2025'})</TableCell>
                          <TableCell className="p-2 text-xs">
                            <span className="font-semibold text-emerald-700">{rep.overallLevel || 'Meeting Expectation'}</span>
                            <div className="text-[10px] text-slate-500">Generated: {rep.generatedDate || '—'}</div>
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              </div>
            )}
          </div>

          {/* Events & Notices Cloud Sync & Preview Section */}
          <div className="bg-card p-6 rounded-xl border border-border shadow-sm mt-6">
            <div className="flex items-center justify-between mb-2">
              <h3 className="text-lg font-semibold">Events &amp; Notices Cloud Sync</h3>
              <Badge variant="outline" className="bg-emerald-50 text-emerald-700 border-emerald-300">
                Cloud Records: {cloudEventsNoticesCount}
              </Badge>
            </div>
            <p className="text-sm text-muted-foreground mb-4">
              Sync school events, term opening/closing dates, staff briefings, and official noticeboard entries to the 'events_notices' Firestore collection.
            </p>
            <div className="flex flex-col sm:flex-row items-center gap-3">
              <Button
                onClick={handleSyncEventsNotices}
                disabled={isSyncingEventsNotices}
                className="w-full sm:flex-1 py-3 px-4 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg font-medium disabled:opacity-50 flex items-center justify-center gap-2"
              >
                {isSyncingEventsNotices && <RefreshCw className="w-5 h-5 animate-spin"/>}
                {isSyncingEventsNotices ? 'Syncing Events & Notices...' : 'Sync Events & Notices'}
              </Button>
              <ClearCloudButton
                moduleKey="eventsNotices"
                label="Clear Cloud Events & Notices"
                collectionName="events_notices"
                displayName="Events & Notices"
                count={cloudEventsNoticesCount}
                onResetList={() => setCloudEventsNoticesList([])}
                onResetCount={setCloudEventsNoticesCount}
                className="w-full sm:w-auto"
              />
            </div>

            {cloudEventsNoticesList.length > 0 && (
              <div className="mt-6 border-t border-border pt-4">
                <h4 className="text-sm font-semibold mb-3 flex items-center justify-between">
                  <span>Synced Events &amp; Notices Preview ({cloudEventsNoticesList.length})</span>
                  <div className="flex items-center gap-3">
                    <button
                      onClick={() => handleTestCloudTables(true)}
                      className="text-xs text-primary hover:underline flex items-center gap-1 font-medium"
                    >
                      <RefreshCw size={12} /> Refresh Events &amp; Notices
                    </button>
                  </div>
                </h4>
                <div className="max-h-60 overflow-y-auto border border-border rounded-lg">
                  <Table>
                    <TableHeader className="bg-muted/50 sticky top-0">
                      <TableRow>
                        <TableHead className="p-2 font-medium">Title</TableHead>
                        <TableHead className="p-2 font-medium">Event Date</TableHead>
                        <TableHead className="p-2 font-medium">Target Group / Audience</TableHead>
                        <TableHead className="p-2 font-medium">Category</TableHead>
                        <TableHead className="p-2 font-medium">Status</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {cloudEventsNoticesList.map((item, idx) => (
                        <TableRow key={`${item.id ?? item.key ?? item.name ?? 'row'}-${idx}`} className="hover:bg-muted/20">
                          <TableCell className="p-2 font-semibold text-slate-900">
                            {item.title || '—'}
                          </TableCell>
                          <TableCell className="p-2 text-xs font-mono text-slate-700">
                            {item.eventDate || '—'}
                          </TableCell>
                          <TableCell className="p-2 text-xs text-slate-600">
                            {item.targetGroup || 'All'}
                          </TableCell>
                          <TableCell className="p-2 text-xs">
                            <Badge variant="outline" className="bg-emerald-50 text-emerald-700 border-emerald-200">
                              {item.category || 'General'}
                            </Badge>
                          </TableCell>
                          <TableCell className="p-2 text-xs">
                            <span className="font-semibold text-emerald-700">{item.status || 'Active'}</span>
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              </div>
            )}
          </div>

          {/* Timetable Cloud Sync & Preview Section */}
          <div className="bg-card p-6 rounded-xl border border-border shadow-sm mt-6">
            <div className="flex items-center justify-between mb-2">
              <h3 className="text-lg font-semibold">Timetable Cloud Sync</h3>
              <Badge variant="outline" className="bg-purple-50 text-purple-700 border-purple-300">
                Cloud Schedules: {cloudTimetablesCount}
              </Badge>
            </div>
            <p className="text-sm text-muted-foreground mb-4">
              Sync per-grade timetable schedules (time slots and entries) to the 'timetables' Firestore collection.
            </p>
            <div className="flex flex-col sm:flex-row items-center gap-3">
              <Button
                onClick={handleSyncTimetables}
                disabled={isSyncingTimetables}
                className="w-full sm:flex-1 py-3 px-4 bg-purple-600 hover:bg-purple-700 text-white rounded-lg font-medium disabled:opacity-50 flex items-center justify-center gap-2"
              >
                {isSyncingTimetables && <RefreshCw className="w-5 h-5 animate-spin"/>}
                {isSyncingTimetables ? 'Syncing Timetables...' : 'Sync Timetables to Cloud'}
              </Button>
              <ClearCloudButton
                moduleKey="timetables"
                label="Clear Cloud Timetable"
                collectionName="timetables"
                displayName="Timetable"
                count={cloudTimetablesCount}
                onResetList={() => setCloudTimetablesList([])}
                onResetCount={setCloudTimetablesCount}
                className="w-full sm:w-auto"
              />
            </div>

            {cloudTimetablesList.length > 0 && (
              <div className="mt-6 border-t border-border pt-4">
                <h4 className="text-sm font-semibold mb-3 flex items-center justify-between">
                  <span>Synced Timetable Schedules Preview ({cloudTimetablesList.length})</span>
                  <button
                    onClick={() => handleTestCloudTables(true)}
                    className="text-xs text-primary hover:underline flex items-center gap-1 font-medium"
                  >
                    <RefreshCw size={12} /> Refresh Timetables
                  </button>
                </h4>
                <div className="max-h-60 overflow-y-auto border border-border rounded-lg">
                  <Table>
                    <TableHeader className="bg-muted/50 sticky top-0">
                      <TableRow>
                        <TableHead className="p-2 font-medium">Grade ID</TableHead>
                        <TableHead className="p-2 font-medium">Time Slots</TableHead>
                        <TableHead className="p-2 font-medium">Entries</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {cloudTimetablesList.map((t, idx) => (
                        <TableRow key={`${t.id ?? t.key ?? t.name ?? 'row'}-${idx}`} className="hover:bg-muted/20">
                          <TableCell className="p-2 font-mono text-xs">{t.grade_id || t.id}</TableCell>
                          <TableCell className="p-2 text-xs">
                            <Badge variant="outline" className="bg-purple-50 text-purple-700 border-purple-200">
                              {Array.isArray(t.timeSlots) ? t.timeSlots.length : 0} slots
                            </Badge>
                          </TableCell>
                          <TableCell className="p-2 text-xs">
                            <Badge variant="outline" className="bg-purple-50 text-purple-700 border-purple-200">
                              {Array.isArray(t.entries) ? t.entries.length : 0} entries
                            </Badge>
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              </div>
            )}
          </div>

          {/* Exam Types Cloud Sync & Preview Section */}
          <div className="bg-card p-6 rounded-xl border border-border shadow-sm mt-6">
            <div className="flex items-center justify-between mb-2">
              <h3 className="text-lg font-semibold">Exam Types Cloud Sync</h3>
              <Badge variant="outline" className="bg-purple-50 text-purple-700 border-purple-300">
                Cloud Records: {cloudExamTypesCount}
              </Badge>
            </div>
            <p className="text-sm text-muted-foreground mb-4">
              Sync school exam types, weighting rules, total mark baselines, and assessment categories to the 'exam_types' Firestore collection.
            </p>
            <div className="flex flex-col sm:flex-row items-center gap-3">
              <Button
                onClick={syncExamTypesToCloud}
                disabled={isSyncingExamTypes}
                className="w-full sm:flex-1 py-3 px-4 bg-purple-600 hover:bg-purple-700 text-white rounded-lg font-medium disabled:opacity-50 flex items-center justify-center gap-2"
              >
                {isSyncingExamTypes && <RefreshCw className="w-5 h-5 animate-spin"/>}
                {isSyncingExamTypes ? 'Syncing Exam Types...' : 'Sync Exam Types'}
              </Button>
              <ClearCloudButton
                moduleKey="examTypes"
                label="Clear Cloud Exam Types"
                collectionName="exam_types"
                displayName="Exam Types"
                count={cloudExamTypesCount}
                onResetList={() => setCloudExamTypesList([])}
                onResetCount={setCloudExamTypesCount}
                className="w-full sm:w-auto"
              />
            </div>

            {cloudExamTypesList.length > 0 && (
              <div className="mt-6 border-t border-border pt-4">
                <h4 className="text-sm font-semibold mb-3 flex items-center justify-between">
                  <span>Synced Exam Types Preview ({cloudExamTypesList.length})</span>
                  <div className="flex items-center gap-3">
                    <button
                      onClick={() => handleTestCloudTables(true)}
                      className="text-xs text-primary hover:underline flex items-center gap-1 font-medium"
                    >
                      <RefreshCw size={12} /> Refresh Exam Types
                    </button>
                  </div>
                </h4>
                <div className="max-h-60 overflow-y-auto border border-border rounded-lg">
                  <Table>
                    <TableHeader className="bg-muted/50 sticky top-0">
                      <TableRow>
                        <TableHead className="p-2 font-medium">Exam Name</TableHead>
                        <TableHead className="p-2 font-medium">Code</TableHead>
                        <TableHead className="p-2 font-medium">Weighting %</TableHead>
                        <TableHead className="p-2 font-medium">Term / Year</TableHead>
                        <TableHead className="p-2 font-medium">Description</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {cloudExamTypesList.map((et, idx) => (
                        <TableRow key={`${et.id ?? et.key ?? et.name ?? 'row'}-${idx}`} className="hover:bg-muted/20">
                          <TableCell className="p-2 font-semibold text-slate-900">
                            {et.name || '—'}
                          </TableCell>
                          <TableCell className="p-2 text-xs font-mono">
                            <Badge variant="outline" className="bg-purple-50 text-purple-700 border-purple-200">
                              {et.code || 'CODE'}
                            </Badge>
                          </TableCell>
                          <TableCell className="p-2 text-xs font-bold text-slate-800">
                            {et.weightPercentage ?? 25}%
                          </TableCell>
                          <TableCell className="p-2 text-xs text-muted-foreground">{et.term || 'Term 1'} ({et.year || '2025'})</TableCell>
                          <TableCell className="p-2 text-xs text-slate-600 truncate max-w-[200px]" title={et.description}>
                            {et.description || '—'}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              </div>
            )}
          </div>

          {/* Communication Cloud Sync & Preview Section */}
          <div className="bg-card p-6 rounded-xl border border-border shadow-sm mt-6">
            <div className="flex items-center justify-between mb-2">
              <h3 className="text-lg font-semibold">Communication & Circulars Cloud Sync</h3>
              <Badge variant="outline" className="bg-cyan-50 text-cyan-700 border-cyan-300">
                Cloud Records: {cloudCommunicationCount}
              </Badge>
            </div>
            <p className="text-sm text-muted-foreground mb-4">
              Sync broad messages, general circulars, parent SMS broadcast logs, and staff announcements to the 'communications' Firestore collection.
            </p>
            <div className="flex flex-col sm:flex-row items-center gap-3">
              <Button
                onClick={syncCommunicationToCloud}
                disabled={isSyncingCommunication}
                className="w-full sm:flex-1 py-3 px-4 bg-cyan-600 hover:bg-cyan-700 text-white rounded-lg font-medium disabled:opacity-50 flex items-center justify-center gap-2"
              >
                {isSyncingCommunication && <RefreshCw className="w-5 h-5 animate-spin"/>}
                {isSyncingCommunication ? 'Syncing Communication Records...' : 'Sync Communication Records'}
              </Button>
              <ClearCloudButton
                moduleKey="communications"
                label="Clear Cloud Communications"
                collectionName="communications"
                displayName="Communications"
                count={cloudCommunicationCount}
                onResetList={() => setCloudCommunicationList([])}
                onResetCount={setCloudCommunicationCount}
                className="w-full sm:w-auto"
              />
            </div>

            {cloudCommunicationList.length > 0 && (
              <div className="mt-6 border-t border-border pt-4">
                <h4 className="text-sm font-semibold mb-3 flex items-center justify-between">
                  <span>Synced Communication Preview ({cloudCommunicationList.length})</span>
                  <div className="flex items-center gap-3">
                    <button
                      onClick={() => handleTestCloudTables(true)}
                      className="text-xs text-primary hover:underline flex items-center gap-1 font-medium"
                    >
                      <RefreshCw size={12} /> Refresh Communications
                    </button>
                  </div>
                </h4>
                <div className="max-h-60 overflow-y-auto border border-border rounded-lg">
                  <Table>
                    <TableHeader className="bg-muted/50 sticky top-0">
                      <TableRow>
                        <TableHead className="p-2 font-medium">Title / Subject</TableHead>
                        <TableHead className="p-2 font-medium">Recipient Audience</TableHead>
                        <TableHead className="p-2 font-medium">Channel</TableHead>
                        <TableHead className="p-2 font-medium">Date Sent</TableHead>
                        <TableHead className="p-2 font-medium">Status</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {cloudCommunicationList.map((comm, idx) => (
                        <TableRow key={`${comm.id ?? comm.key ?? comm.name ?? 'row'}-${idx}`} className="hover:bg-muted/20">
                          <TableCell className="p-2 font-semibold text-slate-900">
                            {comm.title || '—'}
                            <div className="text-[10px] text-muted-foreground">{comm.category || comm.senderName || ''}</div>
                          </TableCell>
                          <TableCell className="p-2 text-xs text-slate-700">
                            {comm.recipientAudience || 'All Parents'}
                          </TableCell>
                          <TableCell className="p-2 text-xs">
                            <Badge variant="outline" className="bg-cyan-50 text-cyan-700 border-cyan-200">
                              {comm.channel || 'Noticeboard'}
                            </Badge>
                          </TableCell>
                          <TableCell className="p-2 text-xs text-muted-foreground">{comm.dateSent || '—'}</TableCell>
                          <TableCell className="p-2 text-xs">
                            <span className="font-semibold text-emerald-700">{comm.status || 'Sent'}</span>
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              </div>
            )}
          </div>
          <div className="bg-card p-6 rounded-xl border border-border shadow-sm mt-6">
            <div className="flex items-center justify-between mb-2">
              <h3 className="text-lg font-semibold">Learning Areas Cloud Sync</h3>
              <Badge variant="outline" className="bg-amber-50 text-amber-700 border-amber-300">
                Cloud Records: {cloudLearningAreasCount}
              </Badge>
            </div>
            <p className="text-sm text-muted-foreground mb-4">
              Sync CBC learning areas, subject definitions, grade-level allocations, sub-strand competencies, and assessment rubrics to the 'learning_areas' Firestore collection.
            </p>
            <div className="flex flex-col sm:flex-row items-center gap-3">
              <Button
                onClick={syncLearningAreasToCloud}
                disabled={isSyncingLearningAreas}
                className="w-full sm:flex-1 py-3 px-4 bg-amber-600 hover:bg-amber-700 text-white rounded-lg font-medium disabled:opacity-50 flex items-center justify-center gap-2"
              >
                {isSyncingLearningAreas && <RefreshCw className="w-5 h-5 animate-spin"/>}
                {isSyncingLearningAreas ? 'Syncing Learning Areas...' : 'Sync Learning Areas'}
              </Button>
              <ClearCloudButton
                moduleKey="learningAreas"
                label="Clear Cloud Learning Areas"
                collectionName="learning_areas"
                displayName="Learning Areas"
                count={cloudLearningAreasCount}
                onResetList={() => setCloudLearningAreasList([])}
                onResetCount={setCloudLearningAreasCount}
                className="w-full sm:w-auto"
              />
            </div>

            {cloudLearningAreasList.length > 0 && (
              <div className="mt-6 border-t border-border pt-4">
                <h4 className="text-sm font-semibold mb-3 flex items-center justify-between">
                  <span>Synced Learning Areas Preview ({cloudLearningAreasList.length})</span>
                  <button
                    onClick={() => handleTestCloudTables(true)}
                    className="text-xs text-primary hover:underline flex items-center gap-1 font-medium"
                  >
                    <RefreshCw size={12} /> Refresh Learning Areas
                  </button>
                </h4>
                <div className="max-h-60 overflow-y-auto border border-border rounded-lg">
                  <Table>
                    <TableHeader className="bg-muted/50 sticky top-0">
                      <TableRow>
                        <TableHead className="p-2 font-medium">Subject Name</TableHead>
                        <TableHead className="p-2 font-medium">Code / Abbreviation</TableHead>
                        <TableHead className="p-2 font-medium">Target Grade / Level</TableHead>
                        <TableHead className="p-2 font-medium">Learning Strands Count</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {cloudLearningAreasList.map((la, idx) => (
                        <TableRow key={`${la.id ?? la.key ?? la.name ?? 'row'}-${idx}`} className="hover:bg-muted/20">
                          <TableCell className="p-2 font-semibold text-slate-900">
                            {la.subjectName || la.name || '—'}
                            <div className="text-[10px] font-mono text-muted-foreground">{la.sectionName || ''}</div>
                          </TableCell>
                          <TableCell className="p-2 text-xs font-mono">
                            <Badge variant="outline" className="bg-amber-50 text-amber-700 border-amber-200">
                              {la.codeOrAbbreviation || la.code || 'CODE'}
                            </Badge>
                          </TableCell>
                          <TableCell className="p-2 text-xs text-muted-foreground">{la.targetGradeLevel || la.gradeLevel || 'Primary'}</TableCell>
                          <TableCell className="p-2 text-xs font-semibold text-slate-800">
                            {la.learningStrandsCount ?? (Array.isArray(la.subStrands) ? la.subStrands.length : 0)} Strands
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              </div>
            )}
          </div>

          {/* Store & Inventory Cloud Sync & Preview Section */}
          <div className="bg-card p-6 rounded-xl border border-border shadow-sm mt-6">
            <div className="flex items-center justify-between mb-2">
              <h3 className="text-lg font-semibold">Store &amp; Inventory Cloud Sync</h3>
              <Badge variant="outline" className="bg-amber-50 text-amber-700 border-amber-300">
                Cloud Records: {cloudStoreCount}
              </Badge>
            </div>
            <p className="text-sm text-muted-foreground mb-4">
              Sync tool inventories, stationery, consumables, equipment, and stock logs to the 'store_records' Firestore collection.
            </p>
            <div className="flex flex-col sm:flex-row items-center gap-3">
              <Button
                onClick={syncStoreToCloud}
                disabled={isSyncingStore}
                className="w-full sm:flex-1 py-3 px-4 bg-amber-600 hover:bg-amber-700 text-white rounded-lg font-medium disabled:opacity-50 flex items-center justify-center gap-2"
              >
                {isSyncingStore && <RefreshCw className="w-5 h-5 animate-spin"/>}
                {isSyncingStore ? 'Syncing Store & Inventory Records...' : 'Sync Store & Inventory Records'}
              </Button>
              <ClearCloudButton
                moduleKey="store"
                label="Clear Cloud Store"
                collectionName="store_records"
                displayName="Store & Inventory"
                count={cloudStoreCount}
                onResetList={() => setCloudStoreList([])}
                onResetCount={setCloudStoreCount}
                className="w-full sm:w-auto"
              />
            </div>

            {cloudStoreList.length > 0 && (
              <div className="mt-6 border-t border-border pt-4">
                <h4 className="text-sm font-semibold mb-3 flex items-center justify-between">
                  <span>Synced Store &amp; Inventory Preview ({cloudStoreList.length})</span>
                  <button
                    onClick={() => handleTestCloudTables(true)}
                    className="text-xs text-primary hover:underline flex items-center gap-1 font-medium"
                  >
                    <RefreshCw size={12} /> Refresh Store
                  </button>
                </h4>
                <div className="max-h-60 overflow-y-auto border border-border rounded-lg">
                  <Table>
                    <TableHeader className="bg-muted/50 sticky top-0">
                      <TableRow>
                        <TableHead className="p-2 font-medium">Item Name / SKU</TableHead>
                        <TableHead className="p-2 font-medium">Category</TableHead>
                        <TableHead className="p-2 font-medium">Quantity in Stock</TableHead>
                        <TableHead className="p-2 font-medium">Unit Price / Status</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {cloudStoreList.map((item, idx) => (
                        <TableRow key={`${item.id ?? item.key ?? item.name ?? 'row'}-${idx}`} className="hover:bg-muted/20">
                          <TableCell className="p-2 font-semibold text-slate-900">
                            {item.itemName || item.name || '—'}
                            <div className="text-[10px] font-mono text-muted-foreground">{item.itemId || item.id || ''}</div>
                          </TableCell>
                          <TableCell className="p-2 text-xs">
                            <Badge variant="outline" className="bg-amber-50 text-amber-700 border-amber-200">
                              {item.category || 'Inventory'}
                            </Badge>
                          </TableCell>
                          <TableCell className="p-2 text-xs font-bold text-slate-800">{item.quantity ?? 0} units</TableCell>
                          <TableCell className="p-2 text-xs">
                            <div className="font-semibold text-slate-900">KES {Number(item.unitPrice || 0).toLocaleString()}</div>
                            <span className="text-[10px] text-emerald-600 font-medium">{item.status || 'In Stock'}</span>
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              </div>
            )}
          </div>
          <div className="bg-card p-6 rounded-xl border border-border shadow-sm mt-6">
            <div className="flex items-center justify-between mb-2">
              <h3 className="text-lg font-semibold">ICT Lab &amp; Hardware Inventory Cloud Sync</h3>
              <Badge variant="outline" className="bg-cyan-50 text-cyan-700 border-cyan-300">
                Cloud Records: {cloudIctLabCount}
              </Badge>
            </div>
            <p className="text-sm text-muted-foreground mb-4">
              Sync computers, servers, networking gear, and lab inventory to the 'ict_lab_records' Firestore collection.
            </p>
            <div className="flex flex-col sm:flex-row items-center gap-3">
              <Button
                onClick={syncIctLabToCloud}
                disabled={isSyncingIctLab}
                className="w-full sm:flex-1 py-3 px-4 bg-cyan-600 hover:bg-cyan-700 text-white rounded-lg font-medium disabled:opacity-50 flex items-center justify-center gap-2"
              >
                {isSyncingIctLab && <RefreshCw className="w-5 h-5 animate-spin"/>}
                {isSyncingIctLab ? 'Syncing ICT Lab Records...' : 'Sync ICT Lab Records'}
              </Button>
              <ClearCloudButton
                moduleKey="ictLab"
                label="Clear Cloud ICT Lab"
                collectionName="ict_lab_records"
                displayName="ICT Lab"
                count={cloudIctLabCount}
                onResetList={() => setCloudIctLabList([])}
                onResetCount={setCloudIctLabCount}
                className="w-full sm:w-auto"
              />
            </div>

            {cloudIctLabList.length > 0 && (
              <div className="mt-6 border-t border-border pt-4">
                <h4 className="text-sm font-semibold mb-3 flex items-center justify-between">
                  <span>Synced ICT Lab Records Preview ({cloudIctLabList.length})</span>
                  <button
                    onClick={() => handleTestCloudTables(true)}
                    className="text-xs text-primary hover:underline flex items-center gap-1 font-medium"
                  >
                    <RefreshCw size={12} /> Refresh ICT Lab
                  </button>
                </h4>
                <div className="max-h-60 overflow-y-auto border border-border rounded-lg">
                  <Table>
                    <TableHeader className="bg-muted/50 sticky top-0">
                      <TableRow>
                        <TableHead className="p-2 font-medium">Asset / Device ID</TableHead>
                        <TableHead className="p-2 font-medium">Name</TableHead>
                        <TableHead className="p-2 font-medium">Category</TableHead>
                        <TableHead className="p-2 font-medium">Status</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {cloudIctLabList.map((item, idx) => (
                        <TableRow key={`${item.id ?? item.key ?? item.name ?? 'row'}-${idx}`} className="hover:bg-muted/20">
                          <TableCell className="p-2 font-mono text-xs">{item.id || item.code || `DEV-${idx+1}`}</TableCell>
                          <TableCell className="p-2 font-semibold text-slate-900">{item.name || item.owner || '—'}</TableCell>
                          <TableCell className="p-2 text-xs">
                            <Badge variant="outline" className="bg-cyan-50 text-cyan-700 border-cyan-200">
                              {item.category || item.role || 'Hardware'}
                            </Badge>
                          </TableCell>
                          <TableCell className="p-2 text-xs">
                            <span className="text-emerald-600 font-semibold">{item.status || 'Active'}</span>
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              </div>
            )}
          </div>

          {/* User Management / Auth Cloud Sync & Preview Section */}
                    <div className="bg-card p-6 rounded-xl border border-border shadow-sm mt-6">
                      <div className="flex items-center justify-between mb-2">
                        <h3 className="text-lg font-semibold">User Management &amp; Auth Cloud Sync</h3>
                        <Badge variant="outline" className="bg-rose-50 text-rose-700 border-rose-300">
                          Cloud Records: {cloudUsersCount}
                        </Badge>
                      </div>
                      <p className="text-sm text-muted-foreground mb-4">
                        Sync user accounts, authentication profiles, and access credentials to the 'users' Firestore collection.
                      </p>
                      <div className="flex flex-col sm:flex-row items-center gap-3">
                        <Button
                          onClick={handleSyncUsers}
                          disabled={isSyncingUsers}
                          className="w-full sm:flex-1 py-3 px-4 bg-rose-600 hover:bg-rose-700 text-white rounded-lg font-medium disabled:opacity-50 flex items-center justify-center gap-2"
                        >
                          {isSyncingUsers && <RefreshCw className="w-5 h-5 animate-spin"/>}
                          {isSyncingUsers ? 'Syncing User Management...' : 'Sync User Management / Auth'}
                        </Button>
                        <ClearCloudButton
                          moduleKey="users"
                          label="Clear Cloud Users"
                          collectionName="users"
                          displayName="Users"
                          count={cloudUsersCount}
                          onResetList={() => setCloudUsersList([])}
                          onResetCount={setCloudUsersCount}
                          className="w-full sm:w-auto"
                        />
                      </div>
          
                      {cloudUsersList.length > 0 && (
                        <div className="mt-6 border-t border-border pt-4">
                          <h4 className="text-sm font-semibold mb-3 flex items-center justify-between">
                            <span>Synced Users &amp; Auth Preview ({cloudUsersList.length})</span>
                            <button
                              onClick={() => handleTestCloudTables(true)}
                              className="text-xs text-primary hover:underline flex items-center gap-1 font-medium"
                            >
                              <RefreshCw size={12} /> Refresh Users
                            </button>
                          </h4>
                          <div className="max-h-60 overflow-y-auto border border-border rounded-lg">
                            <Table>
                              <TableHeader className="bg-muted/50 sticky top-0">
                                <TableRow>
                                  <TableHead className="p-2 font-medium">User ID</TableHead>
                                  <TableHead className="p-2 font-medium">Full Name</TableHead>
                                  <TableHead className="p-2 font-medium">Email</TableHead>
                                  <TableHead className="p-2 font-medium">Role / Access</TableHead>
                                  <TableHead className="p-2 font-medium">Status</TableHead>
                                </TableRow>
                              </TableHeader>
                              <TableBody>
                                {cloudUsersList.map((u, idx) => (
                                  <TableRow key={`${u.id ?? u.key ?? u.name ?? 'row'}-${idx}`} className="hover:bg-muted/20">
                                    <TableCell className="p-2 font-mono text-xs">{u.staffId || u.id || '—'}</TableCell>
                                    <TableCell className="p-2 font-semibold text-slate-900">{u.fullName || u.name || '—'}</TableCell>
                                    <TableCell className="p-2 text-xs font-mono text-slate-700">{u.email || '—'}</TableCell>
                                    <TableCell className="p-2 text-xs">
                                      <Badge variant="outline" className="bg-rose-50 text-rose-700 border-rose-200">
                                        {u.role || 'Staff'}
                                      </Badge>
                                    </TableCell>
                                    <TableCell className="p-2 text-xs">
                                      <span className="font-semibold text-emerald-700">{u.syncStatus || 'Active'}</span>
                                    </TableCell>
                                  </TableRow>
                                ))}
                              </TableBody>
                            </Table>
                          </div>
                        </div>
                      )}
                    </div>

          {/* Games Hub Cloud Sync & Preview Section */}
          <div className="bg-card p-6 rounded-xl border border-border shadow-sm mt-6">
            <div className="flex items-center justify-between mb-2">
              <h3 className="text-lg font-semibold">Games Hub Cloud Sync</h3>
              <Badge variant="outline" className="bg-indigo-50 text-indigo-700 border-indigo-300">
                Cloud Records: {cloudGamesCount} | Local: {gamesCount}
              </Badge>
            </div>
            <p className="text-sm text-muted-foreground mb-4">
              Sync educational games, quizzes, and learner play logs to the 'games_hub' Firestore collection.
            </p>
            <div className="flex flex-col sm:flex-row items-center gap-3">
              <Button
                onClick={handleSyncGamesHub}
                disabled={isSyncingGames}
                className="w-full sm:flex-1 py-3 px-4 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg font-medium disabled:opacity-50 flex items-center justify-center gap-2"
              >
                {isSyncingGames && <RefreshCw className="w-5 h-5 animate-spin"/>}
                {isSyncingGames ? 'Syncing Games Hub...' : 'Sync Games Hub to Cloud'}
              </Button>
              <ClearCloudButton
                moduleKey="games"
                label="Clear Cloud Games Hub"
                collectionName="games_hub"
                displayName="Games Hub"
                count={cloudGamesCount}
                onResetList={() => setCloudGamesList([])}
                onResetCount={setCloudGamesCount}
                className="w-full sm:w-auto"
              />
            </div>

            {cloudGamesList.length > 0 && (
              <div className="mt-6 border-t border-border pt-4">
                <h4 className="text-sm font-semibold mb-3 flex items-center justify-between">
                  <span>Synced Games Hub Preview ({cloudGamesList.length})</span>
                  <button
                    onClick={() => handleTestCloudTables(true)}
                    className="text-xs text-primary hover:underline flex items-center gap-1 font-medium"
                  >
                    <RefreshCw size={12} /> Refresh Games
                  </button>
                </h4>
                <div className="max-h-60 overflow-y-auto border border-border rounded-lg">
                  <Table>
                    <TableHeader className="bg-muted/50 sticky top-0">
                      <TableRow>
                        <TableHead className="p-2 font-medium">Game ID</TableHead>
                        <TableHead className="p-2 font-medium">Title</TableHead>
                        <TableHead className="p-2 font-medium">Category</TableHead>
                        <TableHead className="p-2 font-medium">Status</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {cloudGamesList.map((g, idx) => (
                        <TableRow key={`${g.id ?? g.key ?? g.name ?? 'row'}-${idx}`} className="hover:bg-muted/20">
                          <TableCell className="p-2 font-mono text-xs">{g.id || g.gameId || `game_${idx+1}`}</TableCell>
                          <TableCell className="p-2 font-semibold text-slate-900">{g.title || g.name || 'Untitled Game'}</TableCell>
                          <TableCell className="p-2 text-xs">
                            <Badge variant="outline" className="bg-indigo-50 text-indigo-700 border-indigo-200">
                              {g.category || g.subject || 'Educational'}
                            </Badge>
                          </TableCell>
                          <TableCell className="p-2 text-xs">
                            <span className="font-semibold text-emerald-700">Synced</span>
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              </div>
            )}
          </div>
          
                    {/* Cloud Learners Preview Table */}
                    <div className="p-5 rounded-2xl bg-white border border-slate-200 shadow-sm space-y-4">
            <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 pb-3 border-b">
              <div>
                <h3 className="font-bold text-slate-900 text-base flex items-center gap-2">
                  <TableIcon className="text-amber-600" size={18} /> Cloud Learners Preview ({cloudLearnersList.length} Records)
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">Live view of records synchronized in Firebase Firestore</p>
              </div>
            <div className="flex items-center gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => handleTestCloudTables(true)}
                  disabled={isCheckingCollections}
                  className="text-amber-700 border-amber-300 bg-amber-50/50 hover:bg-amber-100 font-semibold"
                >
                  <RefreshCw size={14} className={`mr-1.5 ${isCheckingCollections ? 'animate-spin' : ''}`} />
                  Refresh Cloud Preview
                </Button>
              </div>
            </div>

            <ScrollArea className="h-[320px] rounded-xl border">
              <Table>
                <TableHeader className="bg-slate-50 sticky top-0">
                  <TableRow>
                    <TableHead className="font-bold text-slate-700">Admission No</TableHead>
                    <TableHead className="font-bold text-slate-700">Learner Name</TableHead>
                    <TableHead className="font-bold text-slate-700">Grade / Stream</TableHead>
                    <TableHead className="font-bold text-slate-700">Parent Contact</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {cloudLearnersList.length > 0 ? (
                    cloudLearnersList.map((learner, idx) => (
                      <TableRow key={`${learner.id ?? learner.key ?? learner.name ?? 'row'}-${idx}`} className="hover:bg-slate-50/80">
                        <TableCell className="font-mono text-xs text-slate-600">
                          {learner.admission_number || learner.admissionNo || learner.admNo || learner.admission_no || learner.id || 'N/A'}
                        </TableCell>
                        <TableCell className="font-semibold text-slate-900">
                          {learner.name || learner.fullName || `${learner.firstName || ''} ${learner.lastName || ''}`.trim() || 'Unnamed Learner'}
                        </TableCell>
                        <TableCell>
                          <Badge variant="outline" className="bg-slate-100 text-slate-800 font-medium">
                            {learner.grade || learner.gradeLevel || 'Grade 1'} {learner.stream ? `(${learner.stream})` : ''}
                          </Badge>
                        </TableCell>
                        <TableCell className="text-slate-600 text-xs">
                          {learner.parent_phone || learner.guardianPhone || learner.parentPhone || learner.phone || 'N/A'}
                        </TableCell>
                      </TableRow>
                    ))
                  ) : (
                    <TableRow>
                      <TableCell colSpan={4} className="text-center py-12 text-slate-400">
                        No cloud learners loaded yet. Click "Refresh Cloud Preview" or sync records above.
                      </TableCell>
                    </TableRow>
                  )}
                </TableBody>
              </Table>
            </ScrollArea>
          </div>

          {/* Action Trigger */}
          <div className="flex flex-col sm:flex-row items-center justify-between gap-4 pt-4 border-t">
            <div className="text-sm text-slate-600 flex items-center gap-2">
              <span>Local: <strong className="text-slate-900">{localCount}</strong></span>
              <span>•</span>
              <span>Cloud: <strong className="text-slate-900">{cloudLearnersCount}</strong></span>
            </div>
            <div className="flex items-center gap-3 w-full sm:w-auto">
              <Button
                variant="outline"
                onClick={handleResetAndPullFromCloud}
                className="w-full sm:w-auto border-emerald-300 text-emerald-700 bg-emerald-50/50 hover:bg-emerald-100 font-bold px-5 py-2.5 rounded-xl shadow-sm transition-all flex items-center justify-center gap-2"
              >
                <Cloud size={18} />
                Clean Local Storage & Pull Fresh Cloud Data
              </Button>
              <Button
                onClick={handleLocalToCloudHarmonize}
                disabled={isSyncing}
                className="w-full sm:w-auto bg-amber-600 hover:bg-amber-700 text-white font-bold px-6 py-2.5 rounded-xl shadow-md transition-all flex items-center justify-center gap-2"
              >
                {isSyncing ? (
                  <>
                    <RefreshCw className="animate-spin" size={18} />
                    Syncing to Firestore...
                  </>
                ) : (
                  <>
                    <Cloud size={18} />
                    Sync {localCount} Learners to Firestore
                  </>
                )}
              </Button>
              <ClearCloudButton
                moduleKey="learners"
                label="Clear Cloud Learners"
                collectionName="learners"
                displayName="Learners"
                count={cloudLearnersCount}
                onResetList={() => setCloudLearnersList([])}
                onResetCount={setCloudLearnersCount}
                className="w-full sm:w-auto rounded-xl font-bold px-6 py-2.5 shadow-md"
              />
            </div>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
