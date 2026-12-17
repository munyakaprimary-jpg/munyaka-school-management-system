/**
 * universalFirestoreSync.ts — Automatic real-time two-way sync between
 * localStorage and Firebase Firestore across ALL devices and roles.
 *
 * How it works
 * ────────────
 * 1. AUTO-PUSH: `Storage.prototype.setItem` / `removeItem` are wrapped once.
 *    Every write to a *shared* school key (learners, staff, marks, fees,
 *    attendance, timetable, library, ICT/science labs, store, promotions,
 *    transferred archive, settings, …) is diffed against the previous value
 *    by record `id` and immediately pushed to Firestore with
 *    `setDoc(..., { merge: true })` + `updatedAt: serverTimestamp()`
 *    (deletes use `deleteDoc`). When offline (or the write fails) the
 *    mutation is queued in localStorage and flushed automatically on the
 *    `online` event, on window `focus`, and when the tab becomes visible
 *    again (`visibilitychange`). The top-bar `Sync (N)` counter reads the
 *    live queue length.
 *
 * 2. GOVERNED PULL: On app init (and on every login) the shared
 *    collections are pulled through the centralized pull service
 *    (`centralizedPull.ts`) under the SAME institutional tenant path
 *    used by the Settings → Cloud DB tab
 *    (`schools/munyaka-primary-js/...` plus the top-level collections that
 *    tab already writes to), so ADMIN and STAFF read/write the exact same
 *    documents. Remote changes are merged by record `id` (cloud wins,
 *    except records with a still-queued local mutation), written back to
 *    localStorage under a suppression flag (no infinite write loop), and
 *    the active screens re-render via the same events the app already
 *    listens to (`munyaka:data-changed`, `storage`, `archive_updated`, …).
 *    Continuous `onSnapshot` listeners were removed (386 peak listeners
 *    exhausted the 50K daily Spark read limit); the governed pull runs
 *    on startup / login, on window focus / tab-visible / `online`
 *    (debounced), and as a slow background safety poll while online —
 *    feeding the same merge path, so entries made on the live
 *    browser/Vercel app appear here automatically. Automatic pulls
 *    respect the strict 5-minute cooldown (persisted across reloads);
 *    only a manual "Sync Now" bypasses it.
 *
 * 3. ERROR SURFACING: Every outgoing payload is deep-sanitized
 *    (`@/utils/firestoreSanitize`) before queueing AND again immediately
 *    before pushing (which also cleans legacy poison already sitting in
 *    the retry queue). Non-transient failures (`invalid-argument`,
 *    `permission-denied`, …) are dead-lettered after logging the exact
 *    offending field/document — never retried in a tight loop — while
 *    transient failures retry with exponential backoff (capped). All
 *    failures in a flush round collapse into at most ONE summary toast.
 *
 * Loop safety: writes that originate from a remote snapshot are applied
 * with `applyingRemote` = true, which makes the storage interceptor skip
 * them. Our own pushes are additionally de-duplicated by a content hash
 * per document, so re-saving an unchanged array never re-writes Firestore.
 */

import { db, firebaseConfig } from '@/config/firebase';
import {
  collection,
  doc,
  setDoc,
  deleteDoc,
  serverTimestamp,
  Timestamp,
  writeBatch,
  getDocsFromServer,
} from 'firebase/firestore';
import { getActiveSchoolId } from '@/services/granularFirestoreSync';
import {
  canAutoPull,
  getLastPullTimestamp,
  recordPull,
  isQuotaError,
} from '@/services/centralizedPull';
import { setSyncState } from '@/services/firestoreSync';
import { showError } from '@/utils/toast';
import {
  sanitizeDocument,
  sanitizeForFirestore,
  findInvalidField,
} from '@/utils/firestoreSanitize';
import {
  extractAttendanceRules,
  extractQuoteTimestampMs,
  hasCorruptedSettingsFields,
  isValidLoginQuoteText,
  normalizeAttendanceRules,
  normalizeSettings,
  normalizeTermValue,
  quoteTimestampMs,
  readLiveQuoteSettings,
  resolveLoginQuoteText,
  unwrapSettingsValue,
} from '@/utils/schoolSettings';
import {
  takePreOperationSnapshot,
  isEmptyValue,
} from '@/utils/dataBackup';
import { normalizeKey, mergeDuplicateGradeRecords } from '@/utils/caseNormalize';
import { filterDeletedStaff, isTombstonedStaff } from '@/utils/staffTombstones';
import {
  filterTombstoned,
  isRecordTombstoned,
  tombstonedIdsFor,
  readDeletedTombstones,
  mergeRemoteTombstones,
  DELETED_TOMBSTONES_KEY,
  LIBRARY_TOMBSTONE_COLLECTIONS,
  tombstonedIdsForLibraryFamily,
  isLibraryRecordTombstoned,
  isLibraryInventoryRecord,
} from '@/utils/deletedTombstones';
import {
  fingerprintPayload,
  recordSyncedHashes,
  markDirty,
} from '@/services/incrementalSyncEngine';
import {
  normalizeStaffCredential,
  normalizeStaffSubjectLabels,
} from '@/utils/staffCanonicalUtils';
import { withDerivedAllocations } from '@/utils/staffAllocationRules';

// ─── Constants ──────────────────────────────────────────────────────────────

const QUEUE_KEY = 'jamlyan_universal_sync_queue_v1';
const HASH_KEY = 'jamlyan_universal_sync_hashes_v1';
const LAST_ERROR_KEY = 'jamlyan_universal_sync_last_error_v1';
const DEAD_LETTER_KEY = 'jamlyan_universal_sync_dead_letter_v1';
const RECENT_SYNC_KEY = 'jamlyan_universal_sync_recent_v1';
/** Cap on persisted recently-synced entries shown in the Sync modal. */
const MAX_RECENT_SYNC_ENTRIES = 25;

/** Max push attempts per queued mutation before it is dead-lettered. */
const MAX_PUSH_ATTEMPTS = 3;
/** Base backoff between retry rounds for transient failures. */
const RETRY_BASE_DELAY_MS = 5000;
/** Cap on persisted dead-letter entries (oldest dropped first). */
const MAX_DEAD_LETTER_ENTRIES = 50;
/** Minimum gap between summary error toasts. */
const SUMMARY_TOAST_MIN_GAP_MS = 60000;
/**
 * SDK write budget for the REST fallback path. When `setDoc` stalls
 * (deadline-exceeded / unavailable) we abandon it after this many
 * milliseconds and write the same sanitized document directly through
 * the Firestore REST API, which bypasses the SDK's WebChannel transport
 * and offline queue entirely.
 *
 * The budget SCALES with payload size (`writeTimeoutForPayload`): a
 * settings doc carrying a base64 `logoUrl` data-URL can be hundreds of
 * KB, and a flat 6s budget aborted those uploads mid-flight — surfacing
 * only as the cryptic `20 — signal is aborted without reason` toast
 * (DOMException code 20) while the modal showed `0 Items Pending`.
 */
const FIRESTORE_REST_WRITE_TIMEOUT_MS = 6000;
/** Extra budget per 100 KB of payload (capped) for large docs (logoUrl…). */
const FIRESTORE_REST_WRITE_TIMEOUT_PER_100KB_MS = 4000;
const FIRESTORE_REST_WRITE_TIMEOUT_MAX_MS = 30000;

/** Scale the write budget to the serialized payload size. */
function writeTimeoutForPayload(data: Record<string, any> | null | undefined): number {
  let bytes = 0;
  try {
    bytes = JSON.stringify(data ?? {}).length;
  } catch {
    bytes = 0;
  }
  const extra = Math.floor(bytes / (100 * 1024)) * FIRESTORE_REST_WRITE_TIMEOUT_PER_100KB_MS;
  return Math.min(FIRESTORE_REST_WRITE_TIMEOUT_MS + extra, FIRESTORE_REST_WRITE_TIMEOUT_MAX_MS);
}
/**
 * Flush performance tuning. The queue previously pushed mutations one
 * `setDoc` at a time, sequentially — a 2,000-learner backlog meant 2,000
 * sequential round-trips and a visibly frozen sync. We now commit
 * WriteBatches of up to FLUSH_BATCH_SIZE ops (Firestore allows 500;
 * 250 keeps each commit small enough to complete quickly on unstable
 * connections) and run up to FLUSH_CONCURRENCY batches in parallel. A
 * failed batch falls back to per-document pushes so one poison record
 * cannot block its healthy neighbours.
 */
const FLUSH_BATCH_SIZE = 250;
const FLUSH_CONCURRENCY = 4;

/**
 * Settings sync as ONE document. The `settings` module previously diffed
 * every top-level key of the settings blob into its own queued mutation
 * (`settings/updated_at`, `settings/logoUrl`, …) — so a mere timestamp
 * refresh queued a phantom item, and a large base64 logo queued a
 * separate oversized push that timed out and stayed stuck in the Sync
 * Queue modal forever. Settings now sync as a single document
 * `schools/{schoolId}/settings/general` carrying the whole normalized
 * blob; `updated_at`/`updatedAt` are excluded from the dirty-comparison
 * hash so timestamp-only refreshes never queue anything.
 */
const SETTINGS_GENERAL_DOC_ID = 'general';
/** Volatile bookkeeping fields excluded from settings dirty-comparison. */
const SETTINGS_VOLATILE_FIELDS = new Set(['updated_at', 'updatedAt', 'syncedAt', 'synced_at', 'lastSyncedAt', 'lastSynced_at']);
/** One-time marker: legacy per-field `settings/*` queue items purged. */
const SETTINGS_LEGACY_PURGE_KEY = 'jamlyan_universal_settings_legacy_purge_v1';

/** True for legacy per-field settings mutations (docId = a settings key). */
function isLegacySettingsMutation(m: { moduleKey?: string; collectionPath?: string; docId?: string }): boolean {
  if (m.moduleKey !== 'settings') return false;
  const docId = String(m.docId || '').trim();
  if (!docId || docId === SETTINGS_GENERAL_DOC_ID) return false;
  const collectionPath = String(m.collectionPath || '');
  return collectionPath.endsWith('/settings') || collectionPath === 'settings';
}

/** Copy of `obj` without volatile sync-bookkeeping fields (root level). */
function withoutVolatileFields(obj: Record<string, any>): Record<string, any> {
  const out: Record<string, any> = {};
  for (const k of Object.keys(obj || {})) {
    if (!SETTINGS_VOLATILE_FIELDS.has(k)) out[k] = obj[k];
  }
  return out;
}

/**
 * One-time migration: drop legacy per-field `settings/*` items from the
 * retry queue and the dead-letter store (they are superseded by the
 * single `general` document, which the next settings write re-pushes in
 * full). Also drops stale per-field hashes so the `general` doc is
 * pushed once with the complete blob. Idempotent via a marker key.
 */
function purgeLegacySettingsQueueItems(): void {
  try {
    if (localStorage.getItem(SETTINGS_LEGACY_PURGE_KEY)) return;
    const queue = readQueue();
    const kept = queue.filter((q) => !isLegacySettingsMutation(q));
    if (kept.length !== queue.length) writeQueue(kept);
    try {
      const raw = localStorage.getItem(DEAD_LETTER_KEY);
      if (raw) {
        const list: any[] = JSON.parse(raw);
        if (Array.isArray(list)) {
          const keptDead = list.filter((d) => !isLegacySettingsMutation(d));
          if (keptDead.length !== list.length) {
            if (keptDead.length > 0) localStorage.setItem(DEAD_LETTER_KEY, JSON.stringify(keptDead));
            else localStorage.removeItem(DEAD_LETTER_KEY);
          }
        }
      }
    } catch {
      /* dead-letter store is best-effort */
    }
    try {
      const rawHashes = localStorage.getItem(HASH_KEY);
      if (rawHashes) {
        const hashes = JSON.parse(rawHashes);
        if (hashes && typeof hashes === 'object' && !Array.isArray(hashes)) {
          let changed = false;
          for (const key of Object.keys(hashes)) {
            const segs = key.split('/');
            if (segs.length === 4 && segs[2] === 'settings' && segs[3] !== SETTINGS_GENERAL_DOC_ID) {
              delete hashes[key];
              changed = true;
            }
          }
          if (changed) localStorage.setItem(HASH_KEY, JSON.stringify(hashes));
        }
      }
    } catch {
      /* hashes are an optimisation only */
    }
    localStorage.setItem(SETTINGS_LEGACY_PURGE_KEY, new Date().toISOString());
  } catch {
    /* purge is best-effort — the enqueue guard still blocks new items */
  }
}

/**
 * Background REST cloud-sync poll interval. The Firestore SDK's
 * WebChannel/long-polling stream can stall silently in Electron (Dyad)
 * and behind some proxies — `onSnapshot` then never fires again and the
 * app never sees entries made on the live browser/Vercel app. A
 * lightweight REST `GET` of every shared collection on a slow cadence
 * (plus on startup, login, window focus and the `online` event) keeps
 * Dyad and every browser current even when the SDK stream is dead.
 * The poll is a no-op while offline or signed out, and merges through
 * the exact same `mergeRemoteSnapshot` path as the live listeners, so
 * all anti-wipe guards and `updatedAt` arbitration apply identically.
 *
 * READ BUDGET (Spark free tier = 50K reads/day): a full pull reads
 * every document in every shared collection (~1–3K reads for a typical
 * school). The previous 20s poll therefore burned ~2–4K reads/minute
 * per open device — 96K+ reads/day with only a handful of devices.
 * The poll is now a 5-minute safety net (the governed centralized
 * pull remains the primary realtime path), automatic pulls are
 * throttled to at most one per `AUTO_PULL_MIN_GAP_MS` and respect the
 * strict 5-minute cooldown, and the automatic initial hydration runs
 * at most once per app session. Manual Pull / Sync (`manual: true`)
 * always bypass the throttle.
 */
const REST_POLL_INTERVAL_MS = 5 * 60 * 1000;
/** Per-collection REST read budget — a stalled read must never block the poll loop. */
const REST_PULL_TIMEOUT_MS = 8000;
/**
 * Strict per-collection pull budget (SDK attempt + REST fallback
 * COMBINED). A single slow/stalled Firestore WebChannel request must
 * never freeze the pull banner at "0/N collections": every collection
 * read in `pullFromFirestore` is bounded by this budget, after which
 * the collection is counted as failed and the pull moves on.
 */
const PULL_COLLECTION_TIMEOUT_MS = 6000;
/** SDK (`getDocsFromServer`) attempt budget before REST takes over. */
const PULL_SDK_TIMEOUT_MS = 3000;
/** Minimum gap between full REST pulls (focus/online bursts coalesce). */
const REST_PULL_MIN_GAP_MS = 5000;
/**
 * Minimum gap between AUTOMATIC (non-manual) full pulls. Flaky
 * Wi-Fi/mobile data fires `online`/`focus`/`visibilitychange` in
 * bursts; without this gap each burst re-read every collection.
 * Manual Pull / Sync pass `manual: true` and bypass it.
 *
 * STRICT 5-MINUTE COOLDOWN: automatic pulls (reload, tab focus,
 * visibility change, login, background poll) are governed by the
 * shared persisted cooldown in `centralizedPull.ts`
 * (`munyaka_last_pull_timestamp_v1`) — a sync within the last
 * 5 minutes blocks every automatic re-read, across page reloads.
 * Only a manual "Sync Now" (`manual: true`) bypasses it. The
 * in-memory `lastAutoPullAt` stamp below is kept as a second,
 * same-session guard and mirrors the same 5-minute window.
 */
const AUTO_PULL_MIN_GAP_MS = 5 * 60 * 1000;
/** Debounce for reconnect handlers so a burst collapses to one pull. */
const RECONNECT_DEBOUNCE_MS = 3000;

/** Keys that must never be synced (auth/session/device-local state). */
const EXCLUDED_KEYS = new Set<string>([
  'munyaka_session',
  'munyaka_current_user',
  'munyaka_auth_user',
  'munyaka_current_auth_role',
  'munyaka_auth_state',
  'munyaka_current_student_session',
  'munyaka_student_logged_in',
  'munyaka_portal_user',
  'active_learner',
  'active_learner_session',
  'munyaka_active_learner',
  'munyaka_selected_learner_id',
  'munyaka_selected_target_exam',
  'munyaka_device_id',
  'munyaka_active_session_id',
  'munyaka_active_sessions',
  'munyaka_active_sessions_store',
  'revoked_munyaka_active_session_id',
  'munyaka_pending_sync',
  'munyaka_sync_queue',
  'munyaka_sync_queue_cleared',
  'munyaka_sync_state_v1',
  'munyaka_offline_pending_mutations',
  'jamlyan_firestore_sync_queue_v1',
  'jamlyan_granular_firestore_sync_queue_v3',
  QUEUE_KEY,
  HASH_KEY,
  LAST_ERROR_KEY,
  RECENT_SYNC_KEY,
  // Incremental-sync bookkeeping (per-device fingerprints + dirty flags) —
  // device-local by design; never pushed to Firestore.
  'munyaka_last_synced_hashes_v1',
  'munyaka_dirty_queue_v1',
  'munyaka_purged_staff_tombstones_v1',
  // Unified tombstone registry — device-local deletion ledger; never pushed.
  'munyaka_deleted_tombstones_v1',
  'deletedStaffTombstones',
  'deleted_learner_ids',
  'munyaka_last_sync_status',
  'munyaka_last_sync',
  'munyaka_hydration_done',
  'munyaka_schema_version',
  'munyaka_initialized',
  'munyaka_seed_version',
  'stored_seed_version',
  'app_seed_version',
  'munyaka_legacy_migration_v2_done',
  'munyaka_fee_sanitizer_v1',
  'munyaka_learner_purge_v1',
  'admin_pin',
  'owner_pin',
  'munyaka_admin_pin',
  'munyaka_owner_pin',
  'munyaka_custom_pin',
  'munyaka_admin_password',
  'munyaka_owner_password',
  'munyaka_sysadmin_pass',
  'munyaka_owner_pass',
  'admin_password',
  'owner_password',
  'isAuthenticated',
  'userRole',
  'user_role',
  'munyaka_admin_session',
  'jamlyan_operator_session',
  'saved_password',
  'munyaka_saved_password',
  'munyaka_remembered_user',
  'munyaka_rbac_permissions',
  'munyaka_staff_class_overrides',
  'munyaka_teacher_apps_lock_persistent',
  'munyaka_global_app_lock',
  'munyaka_teacher_app_locked',
  'munyaka_lock_bypass',
  'isTeacherAppLocked',
  'munyaka_geofence_locked',
  'password_updated_at',
  // Retired legacy LAN server keys — device-local only, never synced.
  // Leftover values in settings/general or JSON backups are ignored.
  'lan_server_url',
  'munyaka_lan_server_url',
  'munyaka_munyaka_lan_server_url',
  'server_ip',
  'admin_server_url',
  // NOTE: `munyaka_app_theme`, `munyaka_idle_auto_logout_minutes`,
  // `munyaka_active_term`, `activeTerm`, and `munyaka_term_locked` were
  // previously excluded here, which kept Theme & Appearance, the idle
  // auto-logout, and Academic Setup term state device-local only. They
  // are now registered as scalar settings modules below so every System
  // Settings submenu syncs bidirectionally with Firestore.
  'attendance_morning_from',
  'attendance_morning_cutoff',
  'attendance_afternoon_from',
  'attendance_afternoon_cutoff',
  'manual_morning_lock',
  'manual_afternoon_lock',
  'adminScheduleOverride',
  'session_submitted_data',
  'munyaka_billing_status',
  'munyaka_active_tenant_name',
  'munyaka_active_tenant_code',
  'munyaka_fee_per_seat',
  'monthlyLicenseFeePerSeat',
  'munyaka_payment_due_date',
  'monthlyPaymentDueDate',
  'munyaka_billing_due_date',
  'munyaka_billing_due_day',
  'billingDueDayOfMonth',
  'gracePeriodDays',
  'munyaka_billing_history',
  'munyaka_billing_invoices',
  'munyaka_next_billing_date',
  'school_license_expiry',
  'monitored_devices',
  'munyaka_admin_tab',
  'munyaka_system_tab',
  'lastAdminTab',
  'lastSystemTab',
  'munyaka_portal_mode',
  'munyaka_active_portal',
  // NOTE: `munyaka_completed_assessments` was previously excluded here,
  // which kept completed learner assessments device-local only. It is now
  // registered under the Marks module above so it syncs like every other
  // marks source.
  'assessment_published_munyaka_selected_target_exam',
]);

/** Prefixes that are always device-local (locks…). NOTE: `munyaka:games`
 *  stats were previously excluded here, which kept Games Hub progress
 *  device-local only; the Games Hub module now owns `munyaka:games:meta`
 *  explicitly, so the prefix exclusion was removed. */
const EXCLUDED_PREFIXES = ['revoked_', 'submitted_', 'munyaka_checkin_'];

/** Keys whose values are plain strings/numbers — synced as single docs. */
const SCALAR_KEYS = new Set<string>([
  'munyaka_login_quote',
  'munyaka_login_author',
  'munyaka_login_quote_transform',
  'munyaka_login_quote_color',
  'munyaka_login_quote_theme',
  // System Settings scalar submenus (Theme, idle logout, Academic Setup).
  'munyaka_app_theme',
  'munyaka_idle_auto_logout_minutes',
  'munyaka_active_term',
  'activeTerm',
  'munyaka_term_locked',
]);

// ─── Module registry ────────────────────────────────────────────────────────
// Mirrors the Settings → Cloud DB (Firestore) MODULE_REGISTRY exactly, so
// automatic sync and the manual "Sync All Modules" button always target the
// same Firestore collections. `schoolScoped: true` means the collection
// lives under schools/{schoolId}/… (the institutional tenant path).

interface SyncModule {
  key: string;
  label: string;
  /** Firestore collection path segments (without the school prefix). */
  collection: string;
  schoolScoped?: boolean;
  /** localStorage keys holding this module's data. */
  localKeys: string[];
  /** How the local value maps to documents. */
  shape: 'array' | 'object' | 'scalar';
  /** Extra localStorage keys to mirror remote data into (aliases). */
  aliases?: string[];
  /** Events to fire after a remote merge so screens re-render. */
  events?: string[];
  /** Strip these fields before writing locally (cloud bookkeeping). */
  stripOnPull?: string[];
}

const STRIP_SYNC_META = ['syncedAt', 'synced_at', 'lastSyncedAt', 'lastSynced_at', 'source'];

export const UNIVERSAL_SYNC_MODULES: SyncModule[] = [
  {
    key: 'learners',
    label: 'Learners',
    collection: 'learners',
    schoolScoped: true,
    localKeys: [
      'munyaka_learners_directory',
      'munyaka_learners',
      'munyaka_learners_v2',
      'school_learners_data',
      'munyaka_students',
      'munyaka_app_learners_v1',
      'munyaka_master_learner_list',
      'cached_learners',
      'munyaka_learners_db',
      'munyaka_master_learners',
      'munyaka_central_db',
      'munyaka_master_state',
    ],
    shape: 'array',
    aliases: ['munyaka_learners_directory', 'munyaka_learners', 'munyaka_learners_v2', 'school_learners_data', 'munyaka_students'],
    events: ['munyaka:data-changed', 'munyaka_learners_updated', 'learners_updated', 'learners_data_updated', 'students-updated', 'learners-updated', 'storage'],
  },
  {
    key: 'staff',
    label: 'Staff Registry',
    collection: 'staff',
    schoolScoped: true,
    localKeys: [
      'munyaka_staff_registry',
      'munyaka_staff',
      'munyaka_staff_directory',
      'munyaka_staff_db',
      'munyaka_staff_v2',
      'munyaka_master_staff_list',
      'staff_list',
      'munyaka_staff_backup',
      'munyaka_staff_master_v2',
      'munyaka_staff_prereg',
    ],
    shape: 'array',
    aliases: ['munyaka_staff_registry', 'munyaka_staff', 'munyaka_staff_directory', 'munyaka_staff_db'],
    events: ['munyaka:data-changed', 'munyaka_staff_updated', 'staff-changed', 'munyaka:staff-directory-changed', 'storage'],
  },
  {
    key: 'users',
    label: 'User Management & Auth',
    collection: 'users',
    schoolScoped: true,
    localKeys: ['munyaka_user_accounts', 'munyaka_users'],
    shape: 'array',
    events: ['munyaka:data-changed', 'storage'],
  },
  {
    key: 'marks',
    label: 'Marks & Assessments',
    collection: 'marks',
    schoolScoped: true,
    localKeys: [
      'munyaka_marks',
      'munyaka_marks_records',
      'munyaka_assessment_scores',
      'marked_student_submissions',
      'assessment_submissions',
      'student_submissions',
      'munyaka_assessments',
      'munyaka_completed_assessments',
    ],
    shape: 'object',
    events: ['munyaka:data-changed', 'munyaka_learners_updated', 'storage'],
  },
  {
    key: 'reportCards',
    label: 'Report Cards',
    collection: 'report_cards',
    schoolScoped: true,
    localKeys: ['munyaka_report_cards', 'report_cards', 'term_reports', 'student_reports', 'reportCards'],
    shape: 'array',
    events: ['munyaka:data-changed', 'storage'],
  },
  {
    key: 'examTypes',
    label: 'Exam Types',
    collection: 'exam_types',
    schoolScoped: true,
    localKeys: ['munyaka_exam_types', 'exam_types', 'examTypes'],
    shape: 'array',
    events: ['munyaka:data-changed', 'storage'],
  },
  {
    key: 'exams',
    label: 'Exam Creator',
    collection: 'exam_creator_records',
    schoolScoped: true,
    localKeys: ['all_set_exams', 'assessments', 'question_bank', 'munyaka_exams', 'exams'],
    shape: 'array',
    events: ['munyaka:data-changed', 'storage'],
  },
  {
    // Unified Staff Attendance Register records (`munyaka_staff_attendance`
    // + per-person `munyaka_staff_attendance_<userId>` keys). Pulled from
    // the canonical `staff_attendance` collection so a fresh APK install
    // hydrates the register instead of starting empty. The granular
    // `checkins` collection remains the live check-in transport; this
    // module owns the register-shaped records.
    key: 'staffAttendance',
    label: 'Staff Attendance',
    collection: 'staff_attendance',
    schoolScoped: true,
    localKeys: [
      'munyaka_staff_attendance',
      'munyaka_teacher_attendance',
      'munyaka_teacher_checkins',
      'munyaka_staff_checkins',
      'munyaka_checkins',
    ],
    shape: 'array',
    aliases: ['munyaka_staff_attendance'],
    events: ['munyaka:data-changed', 'munyaka_staff_attendance_updated', 'staff-attendance-changed', 'storage'],
  },
  {
    key: 'attendance',
    label: 'Attendance',
    collection: 'attendance_records',
    schoolScoped: true,
    localKeys: [
      'munyaka_attendance_records',
      'roll_call',
      'roll_call_records',
      'munyaka_roll_call',
      'school_attendance_v1',
      'munyaka_attendance',
      'attendance_records',
      'student_attendance',
      'attendance',
      'daily_roll_call',
      'munyaka_teacher_checkins',
      'munyaka_staff_checkins',
      'school_attendance_logs',
    ],
    shape: 'object',
    events: ['munyaka:data-changed', 'munyaka_learners_updated', 'storage'],
  },
  {
    key: 'fees',
    label: 'Fees & Finance',
    collection: 'fees',
    schoolScoped: true,
    localKeys: [
      'munyaka_fees_records',
      'munyaka_transactions',
      'munyaka_fee_payments_db',
      'munyaka_payments',
      'munyaka_fee_transactions',
      'fee_records',
      'payments',
      'munyaka_fees',
      'munyaka_student_fees',
      'munyaka_payment_records',
    ],
    shape: 'array',
    events: ['munyaka:data-changed', 'storage'],
  },
  {
    // `munyaka_fee_structures` is an ARRAY of {year, term, gradeId, amount}
    // records (read by Fees.tsx / LearnerProfile.tsx with .find/.filter).
    // It must stay array-shaped: declaring it 'object' made remote merges
    // write a plain object into the key, crashing `.find` callers.
    key: 'feeStructures',
    label: 'Fee Structures',
    collection: 'fee_structures',
    schoolScoped: true,
    localKeys: ['munyaka_fee_structures', 'fee_structures'],
    shape: 'array',
    events: ['munyaka:data-changed', 'storage'],
  },
  {
    // Fee transactions ledger (`munyaka_transactions` + payment keys).
    // Pulled from the canonical `transactions` collection so a fresh
    // install hydrates the fee ledger. The `fees` module above keeps
    // owning the `fees` collection; both read the same local keys, and
    // the merge is by canonical id with `updatedAt` arbitration.
    key: 'transactions',
    label: 'Transactions',
    collection: 'transactions',
    schoolScoped: true,
    localKeys: [
      'munyaka_transactions',
      'munyaka_fee_payments_db',
      'munyaka_payments',
      'munyaka_fee_transactions',
      'fee_records',
      'payments',
      'munyaka_payment_records',
    ],
    shape: 'array',
    events: ['munyaka:data-changed', 'storage'],
  },
  {
    // `munyaka_fee_structures_db` is a genuine object map:
    // `${year}_${term}_${gradeId}` -> amount. Synced to the same
    // fee_structures collection as scalar-valued documents.
    key: 'feeStructuresDb',
    label: 'Fee Structures DB',
    collection: 'fee_structures',
    schoolScoped: true,
    localKeys: ['munyaka_fee_structures_db'],
    shape: 'object',
    events: ['munyaka:data-changed', 'storage'],
  },
  {
    key: 'timetable',
    label: 'Timetable',
    collection: 'timetables',
    schoolScoped: true,
    localKeys: ['school-timetable-data', 'munyaka_timetable', 'munyaka_timetable_allocations'],
    shape: 'object',
    events: ['munyaka:data-changed', 'storage'],
  },
  {
    // Assessment scores master object (`munyaka_assessment_scores`).
    // Pulled from the canonical `assessment_scores` collection (the
    // Settings → Cloud DB manual-sync target) so a fresh install
    // hydrates marks instead of starting empty. Object-shaped: each
    // top-level entry becomes one document, exactly like `marks`.
    key: 'assessmentScores',
    label: 'Assessment Scores',
    collection: 'assessment_scores',
    schoolScoped: true,
    localKeys: [
      'munyaka_assessment_scores',
      'munyaka_marks_records',
      'assessment_marks_data',
      'assessment_marks',
      'marks',
      'munyaka_marks',
      'marked_student_submissions',
      'student_submissions',
      'munyaka_assessments',
      'munyaka_completed_assessments',
    ],
    shape: 'object',
    events: ['munyaka:data-changed', 'munyaka_learners_updated', 'storage'],
  },
  {
    // Marked assessment results (`munyaka_assessment_results`) — the
    // per-learner graded outcomes written by the Teacher Grading
    // Dashboard / Grading Review. Array-shaped, pulled from the
    // canonical `assessment_results` collection.
    key: 'assessmentResults',
    label: 'Assessment Results',
    collection: 'assessment_results',
    schoolScoped: true,
    localKeys: ['munyaka_assessment_results'],
    shape: 'array',
    events: ['munyaka:data-changed', 'storage'],
  },
  {
    // Canonical `library` collection (Settings → Cloud DB manual-sync
    // target). Pulled alongside `library_records` above so a fresh
    // install hydrates the library from whichever collection the
    // manual sync populated; both merge into the same local keys by
    // canonical id with `updatedAt` arbitration.
    key: 'libraryCanonical',
    label: 'Library (Canonical)',
    collection: 'library',
    schoolScoped: true,
    localKeys: [
      'munyaka_library_inventory',
      'munyaka_library_books',
      'munyaka_library_circulation',
      'munyaka_library_loans',
      'munyaka_library_allocations',
      'munyaka_book_allocations',
      'munyaka_library_eresources',
      'munyaka_study_materials',
      'school_library_inventory_v1',
      'school_library_logs_v1',
      'textbook_inventory',
      'library_inventory',
      'library_books',
    ],
    shape: 'array',
    aliases: ['munyaka_library_inventory', 'munyaka_library_books', 'munyaka_library_allocations', 'munyaka_library_eresources'],
    events: ['munyaka:data-changed', 'storage'],
  },
  {
    key: 'library',
    label: 'Library & E-Resources',
    collection: 'library_records',
    schoolScoped: true,
    localKeys: [
      'munyaka_library_inventory',
      'munyaka_library_books',
      'munyaka_library_circulation',
      'munyaka_library_loans',
      'munyaka_library_allocations',
      'munyaka_book_allocations',
      'munyaka_library_eresources',
      'munyaka_study_materials',
      'school_library_inventory_v1',
      'school_library_logs_v1',
      'textbook_inventory',
      'library_inventory',
      'library_books',
    ],
    shape: 'array',
    aliases: ['munyaka_library_inventory', 'munyaka_library_books', 'munyaka_library_allocations', 'munyaka_library_eresources'],
    events: ['munyaka:data-changed', 'storage'],
  },
  {
    // ICT assets (`munyaka_ict_assets`) — pulled from the canonical
    // `ict_assets` collection (the Settings → Cloud DB manual-sync
    // target) so a fresh install hydrates the ICT inventory. The
    // `ictLab` module below keeps owning `ict_lab_records`; both read
    // the same local keys and merge by canonical id.
    key: 'ictAssets',
    label: 'ICT Assets',
    collection: 'ict_assets',
    schoolScoped: true,
    localKeys: [
      'munyaka_ict_assets',
      'munyaka_ict_logs',
      'munyaka_ict_lab',
      'ict_hardware_inventory',
      'munyaka_lab_accessories',
      'ict_accessories',
      'munyaka_ict_maintenance',
      'ict_maintenance_logs',
      'munyaka_station_allocations',
      'ict_student_stations',
      'munyaka_lab_reservations',
      'munyaka_system_devices',
      'munyaka_system_users',
    ],
    shape: 'array',
    aliases: ['munyaka_ict_assets'],
    events: ['munyaka:data-changed', 'storage'],
  },
  {
    key: 'ictLab',
    label: 'ICT Lab',
    collection: 'ict_lab_records',
    schoolScoped: true,
    localKeys: [
      'munyaka_ict_assets',
      'munyaka_ict_logs',
      'munyaka_ict_lab',
      'ict_hardware_inventory',
      'munyaka_lab_accessories',
      'ict_accessories',
      'munyaka_ict_maintenance',
      'ict_maintenance_logs',
      'munyaka_station_allocations',
      'ict_student_stations',
      'munyaka_lab_reservations',
      'munyaka_system_devices',
      'munyaka_system_users',
    ],
    shape: 'array',
    events: ['munyaka:data-changed', 'storage'],
  },
  {
    key: 'scienceLab',
    label: 'Science Lab',
    collection: 'science_lab',
    schoolScoped: true,
    localKeys: ['munyaka_science_lab_inventory', 'munyaka_science_lab'],
    shape: 'array',
    events: ['munyaka:data-changed', 'storage'],
  },
  {
    key: 'store',
    label: 'Store & Inventory',
    collection: 'store_records',
    schoolScoped: true,
    localKeys: [
      'munyaka_store',
      'store_inventory',
      'munyaka_stationery',
      'stationery',
      'munyaka_consumables',
      'consumables',
      'munyaka_equipment',
      'equipment',
      'munyaka_inventory',
      'munyaka_asset_logs',
      'munyaka_store_items',
    ],
    shape: 'array',
    events: ['munyaka:data-changed', 'storage'],
  },
  {
    key: 'promote',
    label: 'Promote Learners',
    collection: 'learner_promotions',
    schoolScoped: true,
    localKeys: ['munyaka_promotions', 'promotion_history', 'promotion_logs', 'learner_promotions'],
    shape: 'array',
    events: ['munyaka:data-changed', 'storage'],
  },
  {
    key: 'transferredArchive',
    label: 'Transferred Archive',
    collection: 'transferred_learners',
    schoolScoped: true,
    localKeys: ['munyaka_transferred_archive', 'munyaka_transferred_learners'],
    shape: 'array',
    aliases: ['munyaka_transferred_archive'],
    events: ['archive_updated', 'munyaka:data-changed', 'storage'],
    stripOnPull: STRIP_SYNC_META,
  },
  {
    key: 'settings',
    label: 'Settings',
    collection: 'settings',
    schoolScoped: true,
    localKeys: [
      'munyaka_system_settings',
      'munyaka_system_settings_v3',
      'munyaka_settings',
      'school_profile',
      'munyaka_school_profile',
      'security_auth_settings',
      'system_settings',
      'munyaka_login_quote_config',
      'munyaka_login_quote_settings',
      // Security & Auth geofence settings (SecurityAuthTab).
      'munyaka_security_settings',
    ],
    shape: 'object',
    events: ['munyaka:data-changed', 'munyaka:school-settings-updated', 'storage'],
  },
  {
    // RBAC Roles & Permissions Matrix (Settings → RBAC Roles). Previously
    // local-only — never registered with the realtime sync engine, so
    // permission changes never reached Firestore or other devices.
    key: 'rbacMatrix',
    label: 'RBAC Roles & Permissions',
    collection: 'settings',
    schoolScoped: true,
    localKeys: ['munyaka_rbac_matrix'],
    shape: 'object',
    events: ['munyaka:data-changed', 'munyaka:school-settings-updated', 'storage'],
  },
  {
    // Theme & Appearance selection — scalar doc under the settings
    // collection (doc id = storage key, same convention as loginQuote).
    key: 'appTheme',
    label: 'Theme & Appearance',
    collection: 'settings',
    schoolScoped: true,
    localKeys: ['munyaka_app_theme'],
    shape: 'scalar',
    events: ['munyaka:data-changed', 'storage'],
  },
  {
    // Idle auto-logout timeout (Security & Auth) — scalar minutes string.
    key: 'idleAutoLogout',
    label: 'Idle Auto-Logout',
    collection: 'settings',
    schoolScoped: true,
    localKeys: ['munyaka_idle_auto_logout_minutes'],
    shape: 'scalar',
    events: ['munyaka:data-changed', 'storage'],
  },
  {
    // Academic Setup: active term + term-lock flag — scalar docs.
    key: 'activeTerm',
    label: 'Active Term',
    collection: 'settings',
    schoolScoped: true,
    localKeys: ['munyaka_active_term', 'activeTerm'],
    shape: 'scalar',
    events: ['munyaka:data-changed', 'storage'],
  },
  {
    key: 'termLocked',
    label: 'Term Locked',
    collection: 'settings',
    schoolScoped: true,
    localKeys: ['munyaka_term_locked'],
    shape: 'scalar',
    events: ['munyaka:data-changed', 'storage'],
  },
  {
    key: 'grades',
    label: 'Grades',
    collection: 'grades',
    schoolScoped: true,
    localKeys: ['munyaka_grades', 'grades'],
    shape: 'array',
    events: ['munyaka:data-changed', 'storage'],
  },
  {
    key: 'streams',
    label: 'Streams',
    collection: 'streams',
    schoolScoped: true,
    localKeys: ['configured_streams'],
    shape: 'array',
    events: ['munyaka:data-changed', 'storage'],
  },
  {
    key: 'learningAreas',
    label: 'Learning Areas',
    collection: 'learning_areas',
    schoolScoped: true,
    localKeys: [
      'munyaka_flat_learning_areas_v2',
      'munyaka_learning_areas',
      'learning_areas',
      'cbc_learning_areas',
      'munyaka_cbc_learning_area_clusters',
    ],
    shape: 'array',
    events: ['munyaka:data-changed', 'storage'],
  },
  {
    key: 'communications',
    label: 'Communications',
    collection: 'communications',
    schoolScoped: true,
    localKeys: ['munyaka_communications', 'communications', 'announcements', 'broadcasts'],
    shape: 'array',
    events: ['munyaka:data-changed', 'storage'],
  },
  {
    key: 'eventsNotices',
    label: 'Events & Notices',
    collection: 'events_notices',
    schoolScoped: true,
    localKeys: ['munyaka_events_v2', 'munyaka_events', 'munyaka_notices', 'munyaka_notices_v2', 'munyaka_notices_board'],
    shape: 'array',
    events: ['munyaka:data-changed', 'storage'],
  },
  {
    // Noticeboard & Advertisement Corner — visual notices uploaded by Admins and
    // Teachers. Images are canvas-compressed client-side (max 1080px,
    // WebP/JPEG q0.78, well under 300 KB) so each `posters/{posterId}`
    // document stays far below Firestore's 1 MB limit. Delta sync via
    // `lastSyncedHashes`, tombstone deletes via `deleteEntity`, and the
    // manual Sync/Pull paths all flow through this module registration.
    key: 'posters',
    label: 'Noticeboard & Advertisement Corner',
    collection: 'posters',
    schoolScoped: true,
    localKeys: ['munyaka_posters'],
    shape: 'array',
    aliases: ['munyaka_posters'],
    events: ['munyaka:posters-updated', 'munyaka:data-changed', 'storage'],
  },
  {
    key: 'gamesHub',
    label: 'Games Hub',
    collection: 'games_hub',
    schoolScoped: true,
    localKeys: ['munyaka_games_v1', 'munyaka:games:meta'],
    shape: 'array',
    events: ['munyaka:data-changed', 'storage'],
  },
  {
    // Digital Hub media METADATA only ({ id, title, type, mimeType,
    // size, createdAt }). The raw audio/video/poster/document Blobs
    // live in IndexedDB (`digital_hub_media`) on the uploading device
    // and are NEVER pushed to Firestore — manual "Sync Now" syncs
    // these lightweight records/links only. A metadata record pulled
    // onto another device simply has no local Blob there.
    key: 'digitalHubMedia',
    label: 'Digital Hub Media',
    collection: 'digital_hub_media',
    schoolScoped: true,
    localKeys: ['munyaka_digital_hub_media'],
    shape: 'array',
    aliases: ['munyaka_digital_hub_media'],
    events: ['munyaka:digital-hub-media-updated', 'munyaka:data-changed', 'storage'],
  },
  {
    key: 'canteen',
    label: 'Canteen',
    collection: 'canteen_records',
    schoolScoped: true,
    localKeys: ['munyaka_canteen', 'canteen_records', 'munyaka_cafeteria', 'cafeteria_records'],
    shape: 'array',
    events: ['munyaka:data-changed', 'storage'],
  },
  {
    key: 'visitors',
    label: 'Visitors (Security Gate)',
    collection: 'visitors',
    schoolScoped: true,
    localKeys: ['munyaka_visitors', 'visitor_logs', 'security_visitor_logs'],
    shape: 'array',
    events: ['munyaka:data-changed', 'storage'],
  },
  {
    key: 'discipline',
    label: 'Discipline',
    collection: 'discipline_records',
    schoolScoped: true,
    localKeys: ['munyaka_discipline', 'discipline_records', 'munyaka_behavior_records', 'behavior_records'],
    shape: 'array',
    events: ['munyaka:data-changed', 'storage'],
  },
  {
    key: 'subscriptions',
    label: 'Subscriptions & Billing',
    collection: 'subscriptions',
    schoolScoped: true,
    localKeys: ['munyaka_subscriptions', 'munyaka_billing_settings'],
    shape: 'object',
    events: ['munyaka:data-changed', 'storage'],
  },
  {
    // Unified deletion tombstone registry — synced as ONE document
    // (`deletedTombstones/general`) carrying the whole
    // `{ collection: { canonicalId: deletedAtISO } }` map, exactly like
    // `settings/general`. Pulled FIRST on every pull so a fresh install
    // learns every deletion before any record merge runs (a deleted
    // record can then never be resurrected by a stale cloud copy).
    // The local key is device-local for the storage interceptor (see
    // EXCLUDED_KEYS) — this module is pull/push driven explicitly by
    // `pullFromFirestore` / `pushTombstoneRegistry`.
    key: 'deletedTombstones',
    label: 'Deleted Tombstones',
    collection: 'deletedTombstones',
    schoolScoped: true,
    localKeys: [DELETED_TOMBSTONES_KEY],
    shape: 'object',
    events: ['munyaka:tombstones-updated', 'munyaka:data-changed', 'storage'],
  },
  {
    key: 'loginQuote',
    label: 'Login Quote',
    collection: 'settings',
    schoolScoped: true,
    // The scalar doc id IS the explicit quote key — the pull path reads
    // only this doc (never docs[0]) and writes the exact string under
    // `loginQuote` semantics via `munyaka_login_quote`.
    localKeys: ['munyaka_login_quote'],
    shape: 'scalar',
    events: ['munyaka:data-changed', 'storage'],
  },
];

/**
 * Canonical ACTIVE pull list — the only collections a pull reads.
 *
 * The full registry above (42 modules) also drives the storage
 * interceptor (local → cloud pushes), the governed centralized pull,
 * and the Settings → Cloud DB manual sync, so it stays intact. But a
 * pull only needs the canonical collections that hold
 * live school data: reading every legacy/duplicate collection
 * (`library_records` next to `library`, `ict_lab_records` next to
 * `ict_assets`, the five `settings`-collection scalar modules, …)
 * burned ~42 collection reads per pull and let one stalled read
 * freeze the banner at "0/42". Pulling only these 18 steps
 * (tombstones + 17 collections) cuts a pull to ~1–2s and drastically
 * reduces daily Firestore reads, while every device still converges
 * to exact parity with Firestore through the same
 * `mergeRemoteSnapshot` anti-wipe path.
 *
 * `settings/general` is the single authoritative settings document
 * (see the `settings` module's pull branch) — the scalar settings
 * modules (`rbacMatrix`, `appTheme`, `idleAutoLogout`, `activeTerm`,
 * `termLocked`, `loginQuote`) share that one collection and are
 * hydrated from the `general` blob, so they are not read separately.
 */
const ACTIVE_PULL_MODULE_KEYS = [
  'deletedTombstones',
  'settings',
  'learners',
  'staff',
  'staffAttendance',
  'attendance',
  'fees',
  'transactions',
  'grades',
  'learningAreas',
  'examTypes',
  'assessmentScores',
  'assessmentResults',
  'libraryCanonical',
  'ictAssets',
  'subscriptions',
  'posters',
  'digitalHubMedia',
] as const;

/** Active pull modules in canonical order (tombstones first). */
const ACTIVE_PULL_MODULES: SyncModule[] = ACTIVE_PULL_MODULE_KEYS.map(
  (key) => UNIVERSAL_SYNC_MODULES.find((m) => m.key === key),
).filter((m): m is SyncModule => Boolean(m));

/** localStorage key → module lookup (built once). */
const KEY_TO_MODULE = new Map<string, SyncModule>();
for (const mod of UNIVERSAL_SYNC_MODULES) {
  for (const key of mod.localKeys) {
    if (!KEY_TO_MODULE.has(key)) KEY_TO_MODULE.set(key, mod);
  }
}

// ─── Small helpers ──────────────────────────────────────────────────────────

function isExcludedKey(key: string): boolean {
  if (EXCLUDED_KEYS.has(key)) return true;
  for (const prefix of EXCLUDED_PREFIXES) {
    if (key.startsWith(prefix)) return true;
  }
  // Dynamic per-date / per-class keys (roll_call_2026-…, munyaka_marks_<docKey>,
  // assessment_<id>, submitted_<date>…) are handled by the granular sync
  // services already; the universal engine only owns the stable keys above.
  return false;
}

function safeParse(raw: string | null): any {
  if (raw == null) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return raw; // plain string value
  }
}

function isPlainObject(v: any): boolean {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** Stable stringify (sorted keys) for content hashing / equality. */
function stableStringify(value: any): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(',')}}`;
}

/** FNV-1a hash — cheap change detection without crypto overhead. */
function hashString(str: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}

function recordIdOf(record: any, fallbackIndex?: number): string | null {
  if (!isPlainObject(record)) return null;
  const raw =
    record.id ||
    record.admissionNumber ||
    record.admission_number ||
    record.admissionNo ||
    record.admNo ||
    record.learnerId ||
    record.studentId ||
    record.staffId ||
    record.tscNumber ||
    record.nationalId ||
    record.email ||
    record.isbn ||
    record.sku ||
    record.code ||
    record.certificateNumber ||
    record.name ||
    record.fullName ||
    // Fee-structure records ({year, term, gradeId, amount}) have no id;
    // use the same composite key as the munyaka_fee_structures_db map so
    // documents stay stable across reordering.
    (record.year !== undefined && record.term !== undefined && record.gradeId !== undefined
      ? `${record.year}_${record.term}_${record.gradeId}`
      : null) ||
    (fallbackIndex !== undefined ? `record_${fallbackIndex}` : null);
  if (raw === null || raw === undefined || String(raw).trim() === '') return null;
  return String(raw).trim().replace(/[^a-zA-Z0-9_.-]/g, '_');
}

/**
 * Case-insensitive identity key for merge/diff maps. The stored document
 * id keeps its original casing (recordIdOf output is used for the actual
 * Firestore doc id), but lookups compare lowercased keys so a record
 * whose id/admission number differs only by case ("ADM-001" vs
 * "adm-001") merges into ONE record instead of duplicating.
 */
function recordKeyOf(record: any, fallbackIndex?: number): string | null {
  const id = recordIdOf(record, fallbackIndex);
  if (!id) return null;
  const key = normalizeKey(id);
  return key || null;
}

/**
 * Library-family tombstone ids for a module collection. Library books
 * live in BOTH `library_records` (module `library`) and `library`
 * (module `libraryCanonical`, the ACTIVE pull). Deletes tombstone under
 * `library_records`, so filtering the `library` pull by its own bucket
 * alone let deleted books resurrect. Library modules therefore filter
 * against the UNION of sibling tombstones.
 */
function tombstoneIdsForModule(collection: string): Set<string> {
  if ((LIBRARY_TOMBSTONE_COLLECTIONS as readonly string[]).includes(collection)) {
    return tombstonedIdsForLibraryFamily();
  }
  return tombstonedIdsFor(collection);
}

/** True when `record` is tombstoned for `collection` (library-aware). */
function isModuleRecordTombstoned(
  collection: string,
  record: any,
  tombstoneIds?: ReadonlySet<string>,
): boolean {
  if ((LIBRARY_TOMBSTONE_COLLECTIONS as readonly string[]).includes(collection)) {
    return isLibraryRecordTombstoned(record, tombstoneIds);
  }
  return isRecordTombstoned(collection, record, tombstoneIds);
}

function recordUpdatedAt(record: any): number {
  if (!isPlainObject(record)) return 0;
  const candidates = [
    record.updatedAt,
    record.updated_at,
    record.lastSyncedAt,
    record.syncedAt,
    record.synced_at,
    record.modifiedAt,
    record.createdAt,
  ];
  for (const c of candidates) {
    if (c == null) continue;
    if (typeof c === 'number') return c;
    if (c instanceof Timestamp) return c.toMillis();
    if (typeof c === 'object' && typeof (c as any).toMillis === 'function') return (c as any).toMillis();
    const t = Date.parse(String(c));
    if (!Number.isNaN(t)) return t;
  }
  return 0;
}

/**
 * Deep-sanitization lives in `@/utils/firestoreSanitize` (shared with the
 * granular sync engine): strips `undefined` properties, converts
 * non-finite numbers to `null`, converts `Date`/`Timestamp` to ISO
 * strings, strips functions/symbols/`File`/`Blob` objects and prototype
 * chains, wraps nested arrays as `{ items: [...] }`, sanitizes invalid or
 * reserved field keys, and guards against oversized fields/documents.
 * `sanitizeDocument` / `sanitizeForFirestore` are imported from there.
 */

// ─── Offline queue ──────────────────────────────────────────────────────────

interface QueuedMutation {
  id: string;
  moduleKey: string;
  collectionPath: string; // e.g. "schools/munyaka-primary-js/learners"
  docId: string;
  action: 'set' | 'delete';
  data?: Record<string, any>;
  queuedAt: number;
  /** Push attempts so far (persisted so legacy poison items age out). */
  attempts?: number;
  /** Earliest time (ms epoch) this item may be retried again. */
  nextRetryAt?: number;
  /** Last Firestore error code seen for this item. */
  lastError?: string;
  /** Human-readable detail of the last failure (shown in the Sync modal). */
  lastErrorMessage?: string;
  /** Epoch ms of the most recent failed attempt. */
  lastAttemptAt?: number;
}

function readQueue(): QueuedMutation[] {
  try {
    const raw = localStorage.getItem(QUEUE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeQueue(queue: QueuedMutation[]): void {
  try {
    localStorage.setItem(QUEUE_KEY, JSON.stringify(queue));
  } catch {
    /* quota — queue is best-effort */
  }
  // Keep the shared sync state (top-bar badge) in real time.
  try {
    setSyncState({ queuedCount: queue.length });
  } catch {
    /* firestoreSync not ready yet */
  }
  try {
    window.dispatchEvent(new CustomEvent('jamlyan:universal-queue-updated', { detail: { count: queue.length } }));
  } catch {
    /* no-op */
  }
}

export function getUniversalQueueLength(): number {
  return readQueue().length;
}

// ─── Live sync activity status (status banner) ──────────────────────────────
// Lightweight phase/progress emitter so the persistent header banner can
// show "Pulling … (Learners 3/16)" / "Syncing …" in real time. Purely
// observational: it never influences the single-flight mutexes, the
// anti-wipe pull gate, or queue flushing.

export const UNIVERSAL_SYNC_STATUS_EVENT = 'jamlyan:universal-sync-status';

export interface UniversalSyncStatus {
  phase: 'idle' | 'pulling' | 'syncing';
  /** Label of the collection currently being pulled (pull phase only). */
  currentCollection?: string;
  collectionsDone?: number;
  collectionsTotal?: number;
  recordsRead?: number;
}

let universalSyncStatus: UniversalSyncStatus = { phase: 'idle' };

export function getUniversalSyncStatus(): UniversalSyncStatus {
  return { ...universalSyncStatus };
}

export function subscribeUniversalSyncStatus(
  listener: (status: UniversalSyncStatus) => void,
): () => void {
  if (typeof window === 'undefined') return () => {};
  const handler = (event: Event) => {
    try {
      listener((event as CustomEvent<UniversalSyncStatus>).detail || { ...universalSyncStatus });
    } catch {
      /* ignore listener errors */
    }
  };
  window.addEventListener(UNIVERSAL_SYNC_STATUS_EVENT, handler as EventListener);
  try {
    listener({ ...universalSyncStatus });
  } catch {
    /* ignore listener errors */
  }
  return () => {
    window.removeEventListener(UNIVERSAL_SYNC_STATUS_EVENT, handler as EventListener);
  };
}

function emitUniversalSyncStatus(partial: Partial<UniversalSyncStatus>): void {
  universalSyncStatus = { ...universalSyncStatus, ...partial };
  try {
    window.dispatchEvent(
      new CustomEvent(UNIVERSAL_SYNC_STATUS_EVENT, { detail: { ...universalSyncStatus } }),
    );
  } catch {
    /* no-op (SSR / pre-mount) */
  }
}

// ─── Pending-items snapshot (Sync modal) ────────────────────────────────────
// The Sync modal must show WHAT is pending — module/collection, record
// title/ID or setting key (e.g. `settings/logoUrl`), operation, and the
// last issue — not just a count. `getUniversalPendingItems()` reads the
// live queue (plus the dead-letter store for quarantined items) and
// `getUniversalRecentSyncItems()` returns the last few successfully
// pushed / retried items so an empty queue can still be verified.

export type UniversalPendingStatus = 'queued' | 'retrying' | 'failed' | 'syncing';

export interface UniversalPendingItem {
  /** Stable unique key for React lists. */
  id: string;
  /** Module key, e.g. `settings`, `learners`. */
  moduleKey: string;
  /** Human-readable module label, e.g. `Settings`. */
  moduleLabel: string;
  /** Firestore collection path, e.g. `schools/munyaka-primary-js/settings`. */
  collectionPath: string;
  /** Document id / setting key, e.g. `logoUrl`. */
  docId: string;
  /** Display title: `settings/logoUrl` for settings, record name otherwise. */
  title: string;
  /** `create` | `update` | `delete` (derived from the queued action). */
  operation: 'create' | 'update' | 'delete';
  status: UniversalPendingStatus;
  /** Last error code/message for this item, when it has failed before. */
  lastIssue?: string;
  attempts: number;
  queuedAt: number;
  nextRetryAt?: number;
}

export interface UniversalRecentSyncItem {
  id: string;
  moduleKey: string;
  moduleLabel: string;
  collectionPath: string;
  docId: string;
  title: string;
  operation: 'create' | 'update' | 'delete';
  /** `synced` = pushed OK; `retrying` = failed transiently, will retry. */
  outcome: 'synced' | 'retrying';
  at: number;
  attempts: number;
  lastIssue?: string;
}

const MODULE_LABELS: Record<string, string> = Object.fromEntries(
  UNIVERSAL_SYNC_MODULES.map((m) => [m.key, m.label]),
);

function moduleLabelFor(moduleKey: string): string {
  return MODULE_LABELS[moduleKey] || moduleKey;
}

/** Best human-readable title for a queued mutation's payload. */
function pendingTitleFor(item: QueuedMutation): string {
  const data: Record<string, any> = (item.data || {}) as Record<string, any>;
  if (item.moduleKey === 'settings' || item.moduleKey === 'rbacMatrix') {
    return `${item.moduleKey}/${item.docId}`;
  }
  const name =
    data.name ||
    data.fullName ||
    data.studentName ||
    data.title ||
    data.subject ||
    data.schoolName ||
    '';
  const adm = data.admissionNumber || data.admNo || data.learnerId || data.studentId || '';
  if (name && adm) return `${String(name)} (${String(adm)})`;
  if (name) return String(name);
  if (adm) return String(adm);
  return `${item.moduleKey}/${item.docId}`;
}

function operationFor(item: { action: string; attempts?: number }): 'create' | 'update' | 'delete' {
  if (item.action === 'delete') return 'delete';
  return (item.attempts || 0) > 0 ? 'update' : 'create';
}

/** True while a flush round is actively pushing the queue. */
export function isUniversalFlushInProgress(): boolean {
  return flushing;
}

/**
 * Snapshot of every pending universal-sync item (queued + retrying +
 * dead-lettered), oldest first. Dead-lettered items are included with
 * status `failed` so quarantined records (e.g. a repeatedly aborted
 * `settings/logoUrl`) stay visible instead of vanishing from the modal.
 */
export function getUniversalPendingItems(): UniversalPendingItem[] {
  const items: UniversalPendingItem[] = [];
  const seen = new Set<string>();
  const now = Date.now();
  for (const q of readQueue()) {
    // Normalize legacy entries with a missing docId so the modal shows
    // the reconstructed document key (e.g. `learners/learner-MUN-VT34-2023`).
    const resolvedQ = resolveDocPath(q);
    const qCollectionPath = resolvedQ ? resolvedQ.collectionPath : q.collectionPath;
    const qDocId = resolvedQ ? resolvedQ.docId : q.docId;
    const key = `${qCollectionPath}/${qDocId}`;
    seen.add(key);
    const backingOff = !!q.nextRetryAt && q.nextRetryAt > now;
    const attempts = q.attempts || 0;
    items.push({
      id: `universal-${q.id || key}`,
      moduleKey: q.moduleKey,
      moduleLabel: moduleLabelFor(q.moduleKey),
      collectionPath: qCollectionPath,
      docId: qDocId,
      title: pendingTitleFor(q),
      operation: operationFor(q),
      status: flushing ? 'syncing' : backingOff || attempts > 0 ? 'retrying' : 'queued',
      lastIssue: q.lastError
        ? q.lastErrorMessage
          ? `${q.lastError} — ${q.lastErrorMessage}`
          : q.lastError
        : undefined,
      attempts,
      queuedAt: q.queuedAt || now,
      nextRetryAt: q.nextRetryAt,
    });
  }
  // Dead-lettered (quarantined) items: still pending from the admin's
  // point of view — surface them so nothing fails silently. Legacy
  // entries stored with an empty docId are normalized here (reconstructed
  // from the payload key when available) so the modal shows the real
  // document key instead of the bare collection path.
  try {
    const raw = localStorage.getItem(DEAD_LETTER_KEY);
    const list: any[] = raw ? JSON.parse(raw) : [];
    if (Array.isArray(list)) {
      for (const d of list) {
        const resolved = resolveDocPath({
          moduleKey: String(d.moduleKey || ''),
          collectionPath: String(d.collectionPath || ''),
          docId: String(d.docId || ''),
          action: d.action === 'delete' ? 'delete' : 'set',
          data: d.data,
        } as QueuedMutation);
        const collectionPath = resolved ? resolved.collectionPath : String(d.collectionPath || '');
        const docId = resolved ? resolved.docId : String(d.docId || '');
        const key = `${collectionPath}/${docId}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const queuedAt = d.deadLetteredAt ? Date.parse(d.deadLetteredAt) || now : now;
        items.push({
          id: `deadletter-${key}`,
          moduleKey: String(d.moduleKey || 'unknown'),
          moduleLabel: moduleLabelFor(String(d.moduleKey || 'unknown')),
          collectionPath,
          docId,
          title: docId ? `${d.moduleKey}/${docId}` : `${d.moduleKey}/${collectionPath}`,
          operation: d.action === 'delete' ? 'delete' : 'update',
          status: 'failed',
          lastIssue: d.code ? `${d.code}${d.message ? ` — ${d.message}` : ''}` : d.message,
          attempts: d.attempts || 0,
          queuedAt,
        });
      }
    }
  } catch {
    /* dead-letter store is best-effort */
  }
  items.sort((a, b) => a.queuedAt - b.queuedAt);
  return items;
}

function readRecentSyncItems(): UniversalRecentSyncItem[] {
  try {
    const raw = localStorage.getItem(RECENT_SYNC_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/** Last few successfully pushed / retried items (newest first). */
export function getUniversalRecentSyncItems(limit = 8): UniversalRecentSyncItem[] {
  return readRecentSyncItems().slice(0, Math.max(0, limit));
}

function recordRecentSync(item: QueuedMutation, outcome: 'synced' | 'retrying', lastIssue?: string): void {
  try {
    const entry: UniversalRecentSyncItem = {
      id: `recent-${item.collectionPath}/${item.docId}-${Date.now()}`,
      moduleKey: item.moduleKey,
      moduleLabel: moduleLabelFor(item.moduleKey),
      collectionPath: item.collectionPath,
      docId: item.docId,
      title: pendingTitleFor(item),
      operation: operationFor(item),
      outcome,
      at: Date.now(),
      attempts: item.attempts || 0,
      lastIssue,
    };
    const list = [entry, ...readRecentSyncItems()].slice(0, MAX_RECENT_SYNC_ENTRIES);
    localStorage.setItem(RECENT_SYNC_KEY, JSON.stringify(list));
  } catch {
    /* recent log is best-effort */
  }
}

/**
 * Queue a 4-segment Firestore deletion for `collection`/`docId` and clean
 * its `lastSyncedHashes` entry. Used by the unified `deleteEntity` helper
 * (cascadeDelete.ts) so every delete button converges on the same
 * offline-safe queue. The path is always
 * `schools/<schoolId>/<collection>/<canonicalId>` (even segments).
 */
export function queueFirestoreDelete(collection: string, docId: string, moduleKey?: string): boolean {
  const cleanDocId = String(docId || '').trim();
  const cleanCollection = String(collection || '').trim();
  if (!cleanDocId || !cleanCollection) return false;
  const collectionPath = `schools/${getActiveSchoolId()}/${cleanCollection}`;
  enqueueMutation({
    moduleKey: moduleKey || cleanCollection,
    collectionPath,
    docId: cleanDocId,
    action: 'delete',
  });
  // Clean the remote-echo hash guard entry for this document.
  try {
    const hashes = readHashes();
    const hashKey = `${collectionPath}/${cleanDocId}`;
    if (hashKey in hashes) {
      delete hashes[hashKey];
      writeHashes(hashes);
    }
  } catch {
    /* hashes are an optimisation only */
  }
  scheduleFlush();
  return true;
}

/** Drop the universal-sync hash for one document (post-delete cleanup). */
export function forgetUniversalHash(collectionPath: string, docId: string): void {
  try {
    const hashes = readHashes();
    const hashKey = `${collectionPath}/${docId}`;
    if (hashKey in hashes) {
      delete hashes[hashKey];
      writeHashes(hashes);
    }
  } catch {
    /* ignore */
  }
}

function enqueueMutation(mutation: Omit<QueuedMutation, 'id' | 'queuedAt'>): void {
  // Guard at the door: never queue a mutation whose document path can't
  // be made even-segment. Reconstruct a missing docId from the payload
  // key; drop the mutation cleanly (with a console warning) when no id
  // exists anywhere instead of poisoning the retry queue forever.
  const resolved = resolveDocPath(mutation as QueuedMutation);
  if (!resolved) {
    console.warn(
      `[RealtimeSync] Dropping queued mutation with unusable document path "${mutation.collectionPath}/${mutation.docId}" — no record key to reconstruct a docId from.`,
    );
    return;
  }
  mutation = { ...mutation, collectionPath: resolved.collectionPath, docId: resolved.docId };
  const queue = readQueue();
  // Coalesce: latest write for the same document wins.
  const existingIdx = queue.findIndex(
    (q) => q.collectionPath === mutation.collectionPath && q.docId === mutation.docId,
  );
  // Settings guard: legacy per-field mutations (`settings/updated_at`,
  // `settings/logoUrl`, …) must never (re-)enter the queue — settings
  // syncs as the single `general` document now. Drop them at the door;
  // the next settings write re-pushes the whole blob as `general`.
  if (isLegacySettingsMutation(mutation)) {
    console.warn(
      `[RealtimeSync] Dropping legacy per-field settings mutation "${mutation.collectionPath}/${mutation.docId}" — settings now sync as the single "${SETTINGS_GENERAL_DOC_ID}" document.`,
    );
    return;
  }
  // Deep-sanitize BEFORE queueing so invalid payloads never enter the
  // retry queue (the flush path re-sanitizes as a second layer).
  const cleanData =
    mutation.action === 'set' && mutation.data
      ? sanitizeDocument(mutation.data, `${mutation.collectionPath}/${mutation.docId}`)
      : mutation.data;
  const entry: QueuedMutation = {
    ...mutation,
    data: cleanData,
    id: `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    queuedAt: Date.now(),
    attempts: 0,
  };
  if (existingIdx >= 0) queue[existingIdx] = entry;
  else queue.push(entry);
  writeQueue(queue);
}

// ─── Document hash cache (loop / duplicate-write guard) ─────────────────────

function readHashes(): Record<string, string> {
  try {
    const raw = localStorage.getItem(HASH_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return isPlainObject(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function writeHashes(hashes: Record<string, string>): void {
  try {
    localStorage.setItem(HASH_KEY, JSON.stringify(hashes));
  } catch {
    /* quota — hashes are an optimisation only */
  }
}

// ─── Error surfacing ────────────────────────────────────────────────────────

/**
 * Firestore error codes that will NEVER succeed on retry with the same
 * payload — retrying them only floods the UI. Everything else (offline,
 * unavailable, deadline-exceeded, resource-exhausted, aborted, …) is
 * treated as transient and retried with backoff.
 */
const NON_TRANSIENT_CODES = new Set([
  'invalid-argument',
  'permission-denied',
  'not-found',
  'already-exists',
  'failed-precondition',
  'out-of-range',
  'unimplemented',
  'data-loss',
]);

function errorCodeOf(err: any): string {
  // DOMException AbortError (fetch timeout / overlapping abort): the
  // numeric `code` is 20 and the message is the cryptic
  // "signal is aborted without reason" — normalize to a readable,
  // retryable `aborted` code so toasts and the modal explain themselves.
  if (err?.name === 'AbortError' || err?.code === 20 || err?.code === '20') {
    return 'aborted';
  }
  const raw = String(err?.code || err?.message || 'unknown');
  // Firestore codes look like "firestore/invalid-argument" or
  // "invalid-argument" — normalize to the bare code.
  const bare = raw.includes('/') ? raw.split('/').pop() || raw : raw;
  const code = bare.toLowerCase();
  if (code === '20' || code.includes('signal is aborted')) return 'aborted';
  return code;
}

/** Human-readable message for an error (AbortError gets a clear reason). */
function errorMessageOf(err: any): string {
  if (err?.name === 'AbortError' || err?.code === 20 || err?.code === '20') {
    return 'Request aborted (timeout) — the push was too slow and will retry automatically.';
  }
  const message = String(err?.message || err || 'unknown');
  if (message.includes('signal is aborted')) {
    return 'Request aborted (timeout) — the push was too slow and will retry automatically.';
  }
  return message;
}

function isNonTransient(err: any): boolean {
  return NON_TRANSIENT_CODES.has(errorCodeOf(err));
}

/** Persist a permanently-failed mutation for later inspection/repair. */
function deadLetter(item: QueuedMutation, err: any): void {
  try {
    const raw = localStorage.getItem(DEAD_LETTER_KEY);
    const list: any[] = raw ? JSON.parse(raw) : [];
    const arr = Array.isArray(list) ? list : [];
    // Store the NORMALIZED even-segment path so the Sync modal shows the
    // real document (e.g. `learners/learner-MUN-VT34-2023`) and a later
    // retry/dismiss targets the right key — never the bare 3-segment
    // collection path that caused the failure.
    const resolved = resolveDocPath(item);
    arr.push({
      moduleKey: item.moduleKey,
      collectionPath: resolved ? resolved.collectionPath : item.collectionPath,
      docId: resolved ? resolved.docId : item.docId,
      action: item.action,
      code: errorCodeOf(err),
      message: String(err?.message || err),
      attempts: item.attempts ?? 0,
      deadLetteredAt: new Date().toISOString(),
    });
    while (arr.length > MAX_DEAD_LETTER_ENTRIES) arr.shift();
    localStorage.setItem(DEAD_LETTER_KEY, JSON.stringify(arr));
  } catch {
    /* best-effort */
  }
}

/**
 * Dismiss one dead-lettered (failed) item from the Sync modal. Matches
 * on the normalized `collectionPath/docId` key so legacy entries stored
 * with an empty docId are still removable via their reconstructed key.
 * Returns true when an entry was removed.
 */
export function dismissDeadLetterItem(collectionPath: string, docId: string): boolean {
  try {
    const raw = localStorage.getItem(DEAD_LETTER_KEY);
    if (!raw) return false;
    const list: any[] = JSON.parse(raw);
    if (!Array.isArray(list)) return false;
    const targetKey = `${collectionPath}/${docId}`;
    const next = list.filter((d) => {
      const resolved = resolveDocPath({
        moduleKey: String(d.moduleKey || ''),
        collectionPath: String(d.collectionPath || ''),
        docId: String(d.docId || ''),
        action: d.action === 'delete' ? 'delete' : 'set',
        data: d.data,
      } as QueuedMutation);
      const key = resolved
        ? `${resolved.collectionPath}/${resolved.docId}`
        : `${d.collectionPath}/${d.docId}`;
      return key !== targetKey;
    });
    if (next.length === list.length) return false;
    localStorage.setItem(DEAD_LETTER_KEY, JSON.stringify(next));
    return true;
  } catch {
    return false;
  }
}

/** Clear every dead-lettered (failed) item. Returns how many were removed. */
export function clearDeadLetterItems(): number {
  try {
    const raw = localStorage.getItem(DEAD_LETTER_KEY);
    if (!raw) return 0;
    const list: any[] = JSON.parse(raw);
    const count = Array.isArray(list) ? list.length : 0;
    localStorage.removeItem(DEAD_LETTER_KEY);
    return count;
  } catch {
    return 0;
  }
}

let lastSummaryToastAt = 0;

/**
 * Report a failed push WITHOUT toasting per record. Logs the exact
 * offending document/field to the console, updates the shared sync
 * state (badge tooltip), and shows at most ONE summary toast per
 * `SUMMARY_TOAST_MIN_GAP_MS` window — no matter how many records failed.
 */
function reportSyncError(context: string, err: any, item?: QueuedMutation): void {
  const code = errorCodeOf(err);
  const message = errorMessageOf(err);
  const offendingField = item?.data ? findInvalidField(item.data) : null;
  const path = item ? `${item.collectionPath}/${item.docId}` : context;
  console.error(
    `[RealtimeSync] Push failed: ${path} (${code}) — ${message}` +
      (offendingField ? ` — offending field: ${offendingField}` : ''),
    err,
  );
  try {
    localStorage.setItem(
      LAST_ERROR_KEY,
      JSON.stringify({ context, code, message, at: new Date().toISOString() }),
    );
  } catch {
    /* ignore */
  }
  try {
    setSyncState({
      state: navigator.onLine ? 'error' : 'offline',
      errorMessage: `${context} — ${code}: ${message}`,
    });
  } catch {
    /* ignore */
  }
}

/** Show the single consolidated summary toast for a failed flush round. */
function reportSyncSummary(failures: { context: string; code: string; message?: string }[]): void {
  if (failures.length === 0) return;
  // Never toast sync errors before sign-in (public Cover Page).
  if (!syncActivated) return;
  const now = Date.now();
  if (now - lastSummaryToastAt < SUMMARY_TOAST_MIN_GAP_MS) return;
  lastSummaryToastAt = now;
  const first = failures[0];
  const codes = Array.from(new Set(failures.map((f) => f.code)));
  const codeLabel = codes.length === 1 ? codes[0] : codes.join(', ');
  // Surface the ACTUAL Firebase error message (not just the code) so the
  // failure can be diagnosed from the banner alone. Truncated to keep the
  // toast readable; the full message is in the console + sync state.
  const detail = first.message ? ` — ${first.message}` : '';
  const message =
    failures.length === 1
      ? `Cloud sync issue (${first.context}): ${codeLabel}${detail}. Changes are saved on this device and will retry automatically.`
      : `Cloud sync issue: ${failures.length} records failed to sync (${codeLabel}). First: ${first.context}${detail}. Changes are saved on this device and will retry automatically.`;
  try {
    showError(message, 6000);
  } catch {
    /* toast unavailable (e.g. before mount) — badge tooltip still shows it */
  }
}

function reportSyncSuccess(): void {
  try {
    if (readQueue().length === 0) {
      setSyncState({ state: navigator.onLine ? 'synced' : 'offline', errorMessage: null, lastSync: new Date().toISOString() });
    }
  } catch {
    /* ignore */
  }
}

// ─── Push: local → Firestore ────────────────────────────────────────────────

function collectionPathFor(mod: SyncModule): string {
  return mod.schoolScoped
    ? `schools/${getActiveSchoolId()}/${mod.collection}`
    : mod.collection;
}

/** Paths already logged as rejected — guarantees one log per failed path. */
const rejectedLogSeen = new Set<string>();

/**
 * Resolve the document id for a queued mutation, reconstructing it when
 * the stored `docId` is missing/empty. Legacy queue entries (and
 * dead-lettered learner deletions) were sometimes recorded with an
 * empty `docId` — the payload still carries the record key
 * (`id: "learner-MUN-VT34-2023"`, admission number, …), so the
 * 4-segment path `schools/<school>/learners/<docId>` can be rebuilt
 * instead of failing forever with an odd-segment `invalid-argument`.
 * Returns `null` only when no usable id exists anywhere.
 */
function resolveDocId(mutation: QueuedMutation): string | null {
  const direct = typeof mutation.docId === 'string' ? mutation.docId.trim() : '';
  if (direct && direct !== '.' && direct !== '..') return direct;
  const fromData = recordIdOf(mutation.data || {});
  if (fromData) return fromData;
  // Last resort: a collectionPath that already ends with the doc id
  // (even segment count) — split it back into collection + docId.
  const segs = String(mutation.collectionPath || '')
    .split('/')
    .map((s) => s.trim())
    .filter(Boolean);
  if (segs.length >= 2 && segs.length % 2 === 0) return segs[segs.length - 1];
  return null;
}

/**
 * Normalize a queued mutation's path to a guaranteed even-segment
 * document path. Returns the resolved `{ collectionPath, docId }` or
 * `null` when the item is unusable (caller dead-letters/drops it).
 * Handles both shapes seen in the wild:
 *  - collectionPath `schools/<school>/learners` (3 segs) + docId → 4 segs
 *  - collectionPath already a full doc path (4 segs) + empty docId → split
 */
function resolveDocPath(
  mutation: QueuedMutation,
): { collectionPath: string; docId: string } | null {
  const docId = resolveDocId(mutation);
  if (!docId) return null;
  let collectionPath = String(mutation.collectionPath || '')
    .split('/')
    .map((s) => s.trim())
    .filter((s) => s !== '' && s !== '.' && s !== '..')
    .join('/');
  // If the stored collectionPath already ends with this docId (full
  // document path recorded as the collection), strip the trailing id
  // so appending it below doesn't duplicate the segment.
  if (collectionPath === docId) {
    collectionPath = '';
  } else if (collectionPath.endsWith(`/${docId}`)) {
    collectionPath = collectionPath.slice(0, -(docId.length + 1));
  }
  if (!collectionPath) return null;
  const segments = [...collectionPath.split('/'), docId];
  if (segments.length < 2 || segments.length % 2 !== 0) return null;
  return { collectionPath, docId };
}

/**
 * Build a Firestore document reference from a queued mutation, validating
 * EVERY path segment first. `collectionPath` is the collection path
 * (e.g. `schools/munyaka-primary-js/learners`); the document id MUST be
 * appended — `doc()` with an odd segment count (or an empty/undefined
 * segment) throws `invalid-argument` before `setDoc` is even reached.
 * Missing docIds are reconstructed from the payload key first (see
 * `resolveDocPath`); returns `null` only when truly unusable (caller
 * dead-letters instead of retrying forever).
 */
function buildDocRef(mutation: QueuedMutation) {
  const resolved = resolveDocPath(mutation);
  if (!resolved) return null;
  const segments = [...resolved.collectionPath.split('/'), resolved.docId];
  if (segments.length < 2 || segments.length % 2 !== 0) return null;
  return doc(db, ...(segments as [string, ...string[]]));
}

/**
 * Validate + sanitize one queued mutation into a ready-to-write op.
 * Throws a coded error (invalid-argument) for unusable paths / empty
 * payloads so the caller can dead-letter instead of retrying forever.
 * Shared by the single-push path and the batched flush path so both
 * enforce identical guards.
 */
function prepareMutation(mutation: QueuedMutation): { ref: any; data: Record<string, any> | null } {
  // Normalize first: reconstruct a missing docId from the payload key
  // (e.g. `learner-MUN-VT34-2023`) so the path is always the even-segment
  // `schools/<school>/<collection>/<docId>` — never the bare 3-segment
  // collection path that Firestore rejects with `invalid-argument`.
  const resolved = resolveDocPath(mutation);
  const path = resolved
    ? `${resolved.collectionPath}/${resolved.docId}`
    : `${mutation.collectionPath}/${mutation.docId}`;
  const ref = buildDocRef(mutation);
  if (!ref) {
    // Invalid document path (empty/undefined segment or odd segment
    // count) — Firestore would reject this with `invalid-argument`.
    // Fail fast with a descriptive error so the flush loop dead-letters
    // the mutation instead of retrying it forever.
    const err: any = new Error(
      `Invalid Firestore document path "${path}" — every segment must be a non-empty string and the path must have an even number of segments.`,
    );
    err.code = 'invalid-argument';
    throw err;
  }
  if (mutation.action === 'delete') return { ref, data: null };
  // NON-DESTRUCTIVE GUARD: Never push an empty payload to Firestore — that
  // would wipe the remote document with merge: true.
  const incoming = mutation.data || {};
  if (isEmptyValue(incoming)) {
    const err: any = new Error(
      `Refusing to push empty payload to ${path} — would wipe existing remote data.`,
    );
    err.code = 'invalid-argument';
    throw err;
  }

  // Sanitize IMMEDIATELY before writing — never trust pre-serialized queue
  // items from localStorage as already clean. This also cleans legacy
  // poison queued before the deep sanitizer existed. `updatedAt` is added
  // after sanitization so the serverTimestamp sentinel survives intact.
  // Always merge — never `updateDoc`, which would interpret dots in keys
  // as nested field paths.
  const cleanData = sanitizeDocument(mutation.data || {}, path);
  // Settings guard (defense in depth): a queued settings mutation must
  // never carry nested wrapper objects — flatten any that slipped in
  // (e.g. legacy poison already sitting in the retry queue).
  if (
    (mutation.moduleKey === 'settings' || mutation.moduleKey === 'rbacMatrix') &&
    hasCorruptedSettingsFields(cleanData)
  ) {
    const flat = normalizeSettings(cleanData);
    for (const k of Object.keys(cleanData)) {
      if (cleanData[k] !== null && typeof cleanData[k] === 'object') delete cleanData[k];
    }
    Object.assign(cleanData, flat);
  }
  return { ref, data: { ...cleanData, updatedAt: serverTimestamp() } };
}

/**
 * Convert a sanitized JavaScript value into a Firestore REST API
 * `Value` object (`{ stringValue, integerValue, doubleValue, booleanValue,
 * nullValue, arrayValue, mapValue, ... }`). The input has already been
 * run through `sanitizeDocument` so it contains only plain JSON-safe
 * values (strings, finite numbers, booleans, null, arrays, plain objects).
 * ISO date strings (from Date/Timestamp conversion) are sent as
 * `stringValue` — the REST fallback is about getting the write through,
 * not about preserving serverTimestamp semantics.
 */
function toFirestoreRestValue(value: any): any {
  if (value === null || value === undefined) return { nullValue: null };
  const t = typeof value;
  if (t === 'string') return { stringValue: value };
  if (t === 'number') {
    if (Number.isInteger(value)) return { integerValue: String(value) };
    return { doubleValue: value };
  }
  if (t === 'boolean') return { booleanValue: value };
  if (Array.isArray(value)) {
    return { arrayValue: { values: value.map(toFirestoreRestValue) } };
  }
  if (t === 'object') {
    const fields: Record<string, any> = {};
    for (const k of Object.keys(value)) {
      fields[k] = toFirestoreRestValue(value[k]);
    }
    return { mapValue: { fields } };
  }
  return { nullValue: null };
}

/**
 * Write a single sanitized document directly through the Firestore REST
 * API (PATCH), completely bypassing the SDK's WebChannel transport and
 * offline write queue. Used as a fallback when `setDoc` stalls with
 * `deadline-exceeded` / `unavailable` while the network is fine
 * (REST diagnostic passes HTTP 200).
 *
 * PATCH https://firestore.googleapis.com/v1/projects/{projectId}/databases/(default)/documents/{collectionPath}/{docId}?key={apiKey}
 */
async function restWriteDocument(
  collectionPath: string,
  docId: string,
  data: Record<string, any>,
): Promise<void> {
  const projectId = String(firebaseConfig?.projectId || '').trim();
  const apiKey = String(firebaseConfig?.apiKey || '').trim();
  if (!projectId || !apiKey) {
    throw new Error('Firebase config incomplete — cannot fall back to REST write.');
  }

  const url =
    `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}` +
    `/databases/(default)/documents/${encodeURIComponent(collectionPath)}/${encodeURIComponent(docId)}` +
    `?key=${encodeURIComponent(apiKey)}`;

  const fields: Record<string, any> = {};
  for (const k of Object.keys(data)) {
    fields[k] = toFirestoreRestValue(data[k]);
  }

  const timeoutMs = writeTimeoutForPayload(data);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fields }),
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!res.ok) {
      let detail = '';
      try {
        const body = await res.json();
        detail = String(body?.error?.message || res.statusText);
      } catch {
        /* non-JSON error body */
      }
      throw new Error(`REST write failed: HTTP ${res.status} ${detail}`);
    }
  } catch (err: any) {
    clearTimeout(timer);
    throw err;
  }
}

/**
 * Try `setDoc` with a short timeout; if the SDK transport stalls
 * (`deadline-exceeded` / `unavailable`) fall back to a direct Firestore
 * REST write of the same sanitized document. Permanent errors
 * (`invalid-argument`, `permission-denied`, …) are re-thrown so the
 * caller dead-letters them instead of retrying forever.
 */
async function setDocWithRestFallback(
  ref: any,
  data: Record<string, any>,
  collectionPath: string,
  docId: string,
): Promise<void> {
  const timeoutMs = writeTimeoutForPayload(data);
  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        const err: any = new Error(`Firestore setDoc timed out after ${Math.round(timeoutMs / 1000)}s`);
        err.code = 'deadline-exceeded';
        reject(err);
      }, timeoutMs);
      setDoc(ref, data, { merge: true }).then(
        () => { clearTimeout(timer); resolve(); },
        (err) => { clearTimeout(timer); reject(err); },
      );
    });
  } catch (sdkErr: any) {
    const code = errorCodeOf(sdkErr);
    // Only fall back on transport stalls / timeouts — never on permanent
    // errors (those would just fail again via REST and waste time).
    // `aborted` (DOMException code 20) is a transport stall too: the SDK
    // write was aborted mid-flight, so the REST path gets its chance.
    if (code !== 'deadline-exceeded' && code !== 'unavailable' && code !== 'aborted') {
      throw sdkErr;
    }
    console.warn(
      `[RealtimeSync] SDK setDoc stalled (${code}) — falling back to Firestore REST write for ${collectionPath}/${docId}`,
    );
    await restWriteDocument(collectionPath, docId, data);
  }
}

async function pushMutation(mutation: QueuedMutation): Promise<void> {
  const resolved = resolveDocPath(mutation);
  const path = resolved
    ? `${resolved.collectionPath}/${resolved.docId}`
    : `${mutation.collectionPath}/${mutation.docId}`;
  const { ref, data } = prepareMutation(mutation);
  if (mutation.action === 'delete' || data === null) {
    await deleteDoc(ref);
    return;
  }
  try {
    await setDocWithRestFallback(
      ref,
      data,
      resolved ? resolved.collectionPath : mutation.collectionPath,
      resolved ? resolved.docId : mutation.docId,
    );
  } catch (err: any) {
    // Log the exact Firebase SDK reason + rejected document ONCE per
    // failed path so the bad field is visible in DevTools if anything
    // still slips through sanitization.
    if (!rejectedLogSeen.has(path)) {
      rejectedLogSeen.add(path);
      console.error('[RealtimeSync] Push failed:', path, err?.code, err?.message, data);
    }
    throw err;
  }
}

let flushing = false;
/** Promise of the in-flight flush round (overlapping callers coalesce). */
let flushInFlight: Promise<{ successCount: number; failedCount: number }> | null = null;

/**
 * Sync is only *activated* after authentication succeeds (login or a
 * restored session). Before that — e.g. on the public Cover Page — no
 * background retries run and no sync error toasts are shown. The storage
 * interceptor still queues writes while inactive so nothing is lost;
 * they flush as soon as the user signs in.
 */
let syncActivated = false;

export function isUniversalSyncActivated(): boolean {
  return syncActivated;
}

export async function flushUniversalQueue(): Promise<{ successCount: number; failedCount: number }> {
  if (!syncActivated) return { successCount: 0, failedCount: 0 };
  // Coalesce overlapping background flushes (focus / online / visibility
  // bursts + the manual Sync button): a second caller awaits the SAME
  // in-flight round instead of starting a competing one whose writes
  // could abort the first round's REST pushes mid-flight.
  if (flushInFlight) return flushInFlight;
  const run = flushUniversalQueueOnce();
  flushInFlight = run;
  try {
    return await run;
  } finally {
    if (flushInFlight === run) flushInFlight = null;
  }
}

async function flushUniversalQueueOnce(): Promise<{ successCount: number; failedCount: number }> {
  if (!syncActivated) return { successCount: 0, failedCount: 0 };
  if (flushing) return { successCount: 0, failedCount: 0 };
  // ANTI-WIPE GATE: the first flush of a session must wait for the
  // initial Firestore pull to settle, so an empty/outdated local store
  // (fresh APK install, cleared storage, post-update relaunch) hydrates
  // from the cloud BEFORE any local-to-cloud push can run. Bounded by
  // INITIAL_PULL_GATE_TIMEOUT_MS inside awaitInitialPull.
  await awaitInitialPull();
  if (flushing) return { successCount: 0, failedCount: 0 };
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    try {
      setSyncState({ state: 'offline', errorMessage: null });
    } catch {
      /* ignore */
    }
    return { successCount: 0, failedCount: 0 };
  }
  const queue = readQueue();
  if (queue.length === 0) {
    reportSyncSuccess();
    return { successCount: 0, failedCount: 0 };
  }
  flushing = true;
  try {
    setSyncState({ state: 'syncing', errorMessage: null });
  } catch {
    /* ignore */
  }
  emitUniversalSyncStatus({ phase: 'syncing' });
  let successCount = 0;
  let failedCount = 0;
  const remaining: QueuedMutation[] = [];
  const failures: { context: string; code: string; message?: string }[] = [];
  const now = Date.now();

  // Record one item's failure: dead-letter permanent errors, back off
  // transient ones. Shared by the batched and fallback paths.
  const recordFailure = (item: QueuedMutation, err: any) => {
    failedCount++;
    const context = `Push ${item.moduleKey}/${item.docId}`;
    const code = errorCodeOf(err);
    const message = errorMessageOf(err);
    reportSyncError(context, err, item);
    failures.push({ context, code, message });

    const attempts = (item.attempts || 0) + 1;
    const nonTransient = isNonTransient(err);
    if (nonTransient || attempts >= MAX_PUSH_ATTEMPTS) {
      // Permanent failure (or retries exhausted): stop the tight
      // retry loop, park the mutation in the dead-letter store, and
      // log the exact offending field/document for repair.
      const offendingField = item.data ? findInvalidField(item.data) : null;
      console.error(
        `[RealtimeSync] Quarantining ${item.collectionPath}/${item.docId} after ${attempts} attempt(s) (${code}): ${String((err as any)?.message || err)}` +
          (offendingField ? ` — offending field: ${offendingField}` : ''),
        err,
      );
      deadLetter({ ...item, attempts }, err);
    } else {
      // Transient failure: exponential backoff, then retry later. The
      // item STAYS in the queue (visible in the Sync modal as
      // `retrying` with its last issue) and is logged as recently
      // retried so the modal can show what is still in flight.
      const backoffMs = RETRY_BASE_DELAY_MS * Math.pow(2, attempts - 1);
      remaining.push({
        ...item,
        attempts,
        lastError: code,
        lastErrorMessage: message,
        lastAttemptAt: Date.now(),
        nextRetryAt: Date.now() + backoffMs,
      });
      recordRecentSync({ ...item, attempts }, 'retrying', `${code} — ${message}`);
    }
  };

  // Partition: items still backing off stay queued untouched; the rest
  // are prepared (validated + sanitized) up front so invalid paths /
  // empty payloads fail fast without a network round-trip.
  const ready: Array<{ item: QueuedMutation; ref: any; data: Record<string, any> | null }> = [];
  for (const item of queue) {
    if (item.nextRetryAt && item.nextRetryAt > now) {
      remaining.push(item);
      continue;
    }
    // Flush-time tombstone guard: a `set` queued BEFORE its record was
    // deleted (e.g. an offline marks write) must never resurrect the
    // record when the queue finally flushes — drop it silently (the
    // explicit 4-segment delete queued by `deleteEntity` owns removal).
    // Mirrors the SyncEngine flush guard; the diff-time filters alone
    // can't catch mutations already sitting in the queue.
    if (item.action === 'set' && item.data) {
      const collectionName = String(item.collectionPath || '').split('/').pop() || '';
      if (
        collectionName &&
        isModuleRecordTombstoned(collectionName, { ...item.data, id: item.docId })
      ) {
        successCount++;
        continue;
      }
    }
    try {
      const { ref, data } = prepareMutation(item);
      ready.push({ item, ref, data });
    } catch (err) {
      recordFailure(item, err);
    }
  }

  // Commit in WriteBatches of <= FLUSH_BATCH_SIZE ops, up to
  // FLUSH_CONCURRENCY batches in flight. If a batch commit fails (one
  // poison record rejects the whole batch), fall back to pushing that
  // batch's documents individually so healthy neighbours still land
  // and only the truly bad record is quarantined.
  const commitChunk = async (chunk: typeof ready): Promise<void> => {
    if (chunk.length === 0) return;
    try {
      const batch = writeBatch(db);
      for (const { item, ref, data } of chunk) {
        if (item.action === 'delete' || data === null) batch.delete(ref);
        else batch.set(ref, data, { merge: true });
      }
      // Scale the commit budget to the chunk's total payload size so a
      // batch carrying a large base64 logoUrl is not aborted at 6s.
      const chunkBytes = chunk.reduce((sum, e) => {
        try {
          return sum + JSON.stringify(e.data ?? {}).length;
        } catch {
          return sum;
        }
      }, 0);
      const chunkTimeoutMs = Math.min(
        FIRESTORE_REST_WRITE_TIMEOUT_MS +
          Math.floor(chunkBytes / (100 * 1024)) * FIRESTORE_REST_WRITE_TIMEOUT_PER_100KB_MS,
        FIRESTORE_REST_WRITE_TIMEOUT_MAX_MS,
      );
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
          const err: any = new Error(`Firestore batch.commit() timed out after ${Math.round(chunkTimeoutMs / 1000)}s`);
          err.code = 'deadline-exceeded';
          reject(err);
        }, chunkTimeoutMs);
        batch.commit().then(
          () => { clearTimeout(timer); resolve(); },
          (err) => { clearTimeout(timer); reject(err); },
        );
      });
      successCount += chunk.length;
      for (const entry of chunk) recordRecentSync(entry.item, 'synced');
    } catch (batchErr) {
      for (const entry of chunk) {
        try {
          await pushMutation(entry.item);
          successCount++;
          recordRecentSync(entry.item, 'synced');
        } catch (err) {
          recordFailure(entry.item, err);
        }
      }
    }
  };

  const chunks: Array<typeof ready> = [];
  for (let i = 0; i < ready.length; i += FLUSH_BATCH_SIZE) {
    chunks.push(ready.slice(i, i + FLUSH_BATCH_SIZE));
  }
  let nextChunk = 0;
  const workers = Array.from(
    { length: Math.min(FLUSH_CONCURRENCY, Math.max(1, chunks.length)) },
    async () => {
      while (nextChunk < chunks.length) {
        const chunk = chunks[nextChunk++];
        await commitChunk(chunk);
      }
    },
  );
  await Promise.all(workers);

  // Merge instead of overwrite: mutations enqueued WHILE this round was
  // in flight (fresh localStorage writes) must survive — overwriting
  // with the round's `remaining` snapshot silently dropped them (and
  // made the modal show 0 pending while a toast reported failures).
  // Fresh queue entries win over this round's stale copies.
  const freshQueue = readQueue();
  const freshKeys = new Set(freshQueue.map((q) => `${q.collectionPath}/${q.docId}`));
  const mergedRemaining = [
    ...remaining.filter((r) => !freshKeys.has(`${r.collectionPath}/${r.docId}`)),
    ...freshQueue.filter((q) => !queue.some((orig) => orig.id === q.id)),
  ];
  writeQueue(mergedRemaining);
  flushing = false;
  emitUniversalSyncStatus({ phase: 'idle' });
  // ONE consolidated summary toast per flush round (rate-limited) —
  // never one toast per failed record.
  reportSyncSummary(failures);
  if (mergedRemaining.length === 0) {
    reportSyncSuccess();
  }
  return { successCount, failedCount };
}

let flushTimer: ReturnType<typeof setTimeout> | null = null;
function scheduleFlush(delayMs = 400): void {
  if (flushTimer) clearTimeout(flushTimer);
  flushTimer = setTimeout(() => {
    flushTimer = null;
    void flushUniversalQueue();
  }, delayMs);
}

/**
 * Diff a module's previous vs next local value and push the changes.
 * `prevRaw`/`nextRaw` are the raw localStorage strings (null = absent).
 */
function diffAndPush(mod: SyncModule, prevRaw: string | null, nextRaw: string | null): void {
  if (prevRaw === nextRaw) return;
  const collectionPath = collectionPathFor(mod);
  const hashes = readHashes();
  let hashesDirty = false;

  const pushSet = (docId: string, data: Record<string, any>) => {
    const hashKey = `${collectionPath}/${docId}`;
    const contentHash = hashString(stableStringify(data));
    if (hashes[hashKey] === contentHash) return; // unchanged — skip duplicate write
    hashes[hashKey] = contentHash;
    hashesDirty = true;
    enqueueMutation({ moduleKey: mod.key, collectionPath, docId, action: 'set', data });
    // Persist a dirty marker so the manual Sync button can detect this
    // record even if the React pending-count state is stale.
    markDirty(hashKey);
  };

  const pushDelete = (docId: string) => {
    const hashKey = `${collectionPath}/${docId}`;
    if (hashes[hashKey] !== undefined) {
      delete hashes[hashKey];
      hashesDirty = true;
    }
    enqueueMutation({ moduleKey: mod.key, collectionPath, docId, action: 'delete' });
    // Persist a dirty marker so the manual Sync button can detect this
    // deletion even if the React pending-count state is stale.
    markDirty(hashKey);
  };

  try {
    if (mod.shape === 'scalar') {
      const nextVal = nextRaw ?? '';
      const prevVal = prevRaw ?? '';
      // Quote guard on push: never write a postal address or a bare
      // year ("2026") into the quote scalar doc — that is how a
      // neighbouring settings field ends up rendered as the Login quote
      // on every other device. The canonical `loginQuote` field only
      // ever carries a real quote string.
      if (mod.key === 'loginQuote') {
        if (nextVal !== prevVal && isValidLoginQuoteText(nextVal)) {
          // Stamp the scalar doc with the quote's true save time (the
          // live-settings `updatedAt` written by applyLiveQuoteSettings)
          // so freshness comparisons on other devices arbitrate against
          // the real save moment, not this push moment.
          const savedTsMs = quoteTimestampMs(
            readLiveQuoteSettings().updatedAt,
          );
          pushSet(mod.localKeys[0], {
            key: mod.localKeys[0],
            value: nextVal,
            updatedAt:
              savedTsMs > 0
                ? new Date(savedTsMs).toISOString()
                : new Date().toISOString(),
          });
        }
      } else if (nextVal !== prevVal && nextVal !== '') {
        // Generic scalar settings (theme, idle minutes, active term,
        // term lock): push the exact string under the module's primary
        // key so the pull path can find it by doc id. The active-term
        // scalar is repaired first so a repeatedly escaped value can
        // never be re-escaped and pushed back to Firestore.
        const pushValue =
          mod.key === 'activeTerm' ? normalizeTermValue(nextVal) || nextVal : nextVal;
        pushSet(mod.localKeys[0], { key: mod.localKeys[0], value: pushValue });
      }
    } else if (mod.shape === 'array') {
      const prevList: any[] = (() => {
        const p = safeParse(prevRaw);
        return Array.isArray(p) ? p : [];
      })();
      const nextList: any[] = (() => {
        const p = safeParse(nextRaw);
        return Array.isArray(p) ? p : [];
      })();

      // ── NON-DESTRUCTIVE GUARD ──────────────────────────────────────────
      // If the next value is an empty array but the previous value had
      // records, BLOCK the push. This prevents a transient empty write
      // (e.g. a component mounting with [] before hydration) from wiping
      // grades, streams, learners, transferred archive, or staff in
      // Firestore. Legitimate deletions go through explicit delete actions.
      if (nextList.length === 0 && prevList.length > 0) {
        console.warn(
          `[RealtimeSync] BLOCKED empty-array push for "${mod.key}" — ${prevList.length} existing record(s) preserved.`,
        );
        return;
      }
      // Unified tombstones: a tombstoned record must never be pushed back
      // to Firestore (e.g. a stale local array still carrying it). Filter
      // both sides so the diff neither re-creates nor re-deletes it — the
      // explicit 4-segment delete queued by `deleteEntity` owns removal.
      // Library modules filter against the sibling-collection UNION (see
      // tombstoneIdsForModule) so a book deleted under `library_records`
      // is never re-pushed into the `library` collection either.
      const tombstoneIds = tombstoneIdsForModule(mod.collection);
      const livePrevList =
        tombstoneIds.size > 0
          ? prevList.filter((rec) => !isModuleRecordTombstoned(mod.collection, rec, tombstoneIds))
          : prevList;
      const liveNextList =
        tombstoneIds.size > 0
          ? nextList.filter((rec) => !isModuleRecordTombstoned(mod.collection, rec, tombstoneIds))
          : nextList;

      // Case-insensitive identity: prev/next maps are keyed by the
      // lowercased record key so a case-only id change ("ADM-001" →
      // "adm-001") is treated as the same record (update), never as a
      // delete + create pair. The Firestore doc id pushed keeps the
      // record's original casing.
      const prevById = new Map<string, any>();
      livePrevList.forEach((rec, i) => {
        const key = recordKeyOf(rec, i);
        if (key) prevById.set(key, rec);
      });
      const nextKeys = new Set<string>();
      liveNextList.forEach((rec, i) => {
        const id = recordIdOf(rec, i);
        const key = recordKeyOf(rec, i);
        if (!id || !key || !isPlainObject(rec)) return;
        nextKeys.add(key);
        const prev = prevById.get(key);
        if (!prev || stableStringify(prev) !== stableStringify(rec)) {
          pushSet(id, { ...rec, id });
        }
      });
      // Deletions: ids present before but gone now (case-insensitive).
      for (const [key, rec] of prevById) {
        if (!nextKeys.has(key)) {
          const prevId = recordIdOf(rec);
          if (prevId) pushDelete(prevId);
        }
      }
    } else if (mod.key === 'settings') {
      // ── Settings: ONE document (`settings/general`) ────────────────────
      // The whole normalized blob is pushed as a single document instead
      // of one queued mutation per top-level key. Per-field queueing is
      // what produced the stuck `settings/updated_at` (a timestamp-only
      // refresh queued a phantom item) and `settings/logoUrl` (an
      // oversized base64 push that timed out forever) entries in the
      // Sync Queue modal. The dirty-comparison hash excludes volatile
      // bookkeeping fields (`updated_at`/`updatedAt`/…) so a
      // timestamp-only refresh never queues anything at all.
      const prevObj = safeParse(prevRaw);
      const nextObj = safeParse(nextRaw);
      const prevMap: Record<string, any> = isPlainObject(prevObj) ? prevObj : {};
      const nextMap: Record<string, any> = isPlainObject(nextObj) ? nextObj : {};

      // Settings guard: never push nested per-field wrapper objects
      // (`{ schoolName: { id, key, value } }`) to Firestore — that shape
      // is what renders as `[object Object]` on other devices. Unwrap
      // every field to a primitive string before diffing/pushing.
      // EXCEPTION: `attendanceRules` is a legitimate nested rules object
      // (Staff Arrival / Departure / Early Departure determinants) that
      // must survive as an object inside the single `settings/general`
      // document — normalize it instead of unwrapping it to a string.
      for (const k of Object.keys(nextMap)) {
        const v = nextMap[k];
        if (v !== null && typeof v === 'object') {
          if (k === 'attendanceRules') {
            nextMap[k] = normalizeAttendanceRules(v);
            continue;
          }
          const unwrapped = unwrapSettingsValue(v);
          if (unwrapped !== '') nextMap[k] = unwrapped;
        }
      }
      // Quote guard on push: the canonical `loginQuote` (and its
      // aliases) must only ever carry a real quote — never a postal
      // address or a bare year like "2026" copied from `academicYear`.
      // Drop an invalid quote field from the push payload entirely so
      // the previously saved Firestore quote stays authoritative.
      for (const quoteKey of ['loginQuote', 'activeLoginQuote', 'quoteText', 'quote', 'text']) {
        if (quoteKey in nextMap && !isValidLoginQuoteText(String(nextMap[quoteKey] ?? ''), nextMap)) {
          delete nextMap[quoteKey];
        }
      }
      // Term repair on push: `currentTerm` (and its `academic.activeTerm`
      // mirror) must never carry repeated JSON/backslash escaping into
      // the single `settings/general` document — normalize to the
      // canonical label before diffing/pushing.
      for (const termKey of ['currentTerm', 'term', 'activeTerm']) {
        if (termKey in nextMap && typeof nextMap[termKey] === 'string') {
          const cleanedTerm = normalizeTermValue(nextMap[termKey]);
          if (cleanedTerm !== '') nextMap[termKey] = cleanedTerm;
        }
      }
      if (isPlainObject(nextMap.academic) && typeof nextMap.academic.activeTerm === 'string') {
        const cleanedAcademicTerm = normalizeTermValue(nextMap.academic.activeTerm);
        if (cleanedAcademicTerm !== '') nextMap.academic.activeTerm = cleanedAcademicTerm;
      }

      // Anti-wipe guard: never push an empty settings blob over the
      // cloud copy (a transient empty write must not erase settings).
      if (Object.keys(nextMap).length === 0) {
        if (Object.keys(prevMap).length > 0) {
          console.warn(
            '[RealtimeSync] BLOCKED empty settings push — existing settings preserved.',
          );
        }
      } else if (
        stableStringify(withoutVolatileFields(prevMap)) !==
        stableStringify(withoutVolatileFields(nextMap))
      ) {
        // Single-document push: the entire normalized blob under
        // `settings/general` (merge:true on the flush path). The
        // per-document hash in `pushSet` additionally de-duplicates
        // against the last confirmed push.
        pushSet(SETTINGS_GENERAL_DOC_ID, { ...nextMap, id: SETTINGS_GENERAL_DOC_ID });
      }
    } else {
      // object shape: each top-level entry becomes one document; a nested
      // object whose values are all records is flattened one level when the
      // module is marks/attendance-style maps keyed by record id.
      const prevObj = safeParse(prevRaw);
      const nextObj = safeParse(nextRaw);
      const prevMap: Record<string, any> = isPlainObject(prevObj) ? prevObj : {};
      const nextMap: Record<string, any> = isPlainObject(nextObj) ? nextObj : {};

      // RBAC guard: never push nested per-field wrapper objects
      // (`{ schoolName: { id, key, value } }`) to Firestore — that shape
      // is what renders as `[object Object]` on other devices. Unwrap
      // every field to a primitive string before diffing/pushing. (The
      // RBAC matrix's nested per-role objects are legitimate maps and
      // are preserved by the per-key push below.)
      if (mod.key === 'rbacMatrix') {
        for (const k of Object.keys(nextMap)) {
          const v = nextMap[k];
          if (v !== null && typeof v === 'object') {
            const unwrapped = unwrapSettingsValue(v);
            if (unwrapped !== '') nextMap[k] = unwrapped;
          }
        }
      }

      // Unified tombstones (object-shaped modules: marks, attendance, …):
      // a tombstoned entry must never be pushed back to Firestore — filter
      // both sides so the diff neither re-creates nor re-deletes it (the
      // explicit 4-segment delete queued by `deleteEntity` owns removal).
      // Mirrors the array-shape guard above; without it a stale local map
      // still carrying a deleted learner's marks/attendance re-created
      // the remote docs on the next write.
      const tombstoneIds = tombstoneIdsForModule(mod.collection);
      if (tombstoneIds.size > 0) {
        for (const k of Object.keys(prevMap)) {
          if (
            tombstoneIds.has(normalizeKey(k)) ||
            isModuleRecordTombstoned(mod.collection, prevMap[k], tombstoneIds)
          ) {
            delete prevMap[k];
          }
        }
        for (const k of Object.keys(nextMap)) {
          if (
            tombstoneIds.has(normalizeKey(k)) ||
            isModuleRecordTombstoned(mod.collection, nextMap[k], tombstoneIds)
          ) {
            delete nextMap[k];
          }
        }
      }

      const allKeys = new Set([...Object.keys(prevMap), ...Object.keys(nextMap)]);
      for (const k of allKeys) {
        const docId = k.replace(/[^a-zA-Z0-9_.-]/g, '_');
        if (!(k in nextMap)) {
          pushDelete(docId);
          continue;
        }
        const nextVal = nextMap[k];
        const prevVal = prevMap[k];
        if (stableStringify(prevVal) === stableStringify(nextVal)) continue;
        if (isPlainObject(nextVal)) {
          pushSet(docId, { ...nextVal, id: docId });
        } else {
          pushSet(docId, { id: docId, key: k, value: nextVal });
        }
      }
    }
  } catch (err) {
    reportSyncError(`Diff ${mod.key}`, err);
  }

  if (hashesDirty) writeHashes(hashes);
  scheduleFlush();
}

// ─── Pull: Firestore → localStorage ─────────────────────────────────────────

let applyingRemote = false;

function withRemoteSuppressed(fn: () => void): void {
  applyingRemote = true;
  try {
    fn();
  } finally {
    applyingRemote = false;
  }
}

function stripCloudMeta(record: any, stripKeys?: string[]): any {
  if (!isPlainObject(record)) return record;
  const out: Record<string, any> = { ...record };
  const keys = stripKeys && stripKeys.length > 0 ? stripKeys : STRIP_SYNC_META;
  for (const k of keys) delete out[k];
  // updatedAt may be a Firestore Timestamp on the wire — normalize to ISO.
  if (out.updatedAt instanceof Timestamp) out.updatedAt = new Date(out.updatedAt.toMillis()).toISOString();
  else if (out.updatedAt && typeof out.updatedAt === 'object' && typeof out.updatedAt.toMillis === 'function') {
    out.updatedAt = new Date(out.updatedAt.toMillis()).toISOString();
  }
  return out;
}

function readLocalList(mod: SyncModule): any[] {
  // Library modules: read the PRIMARY inventory key only. The old
  // fallback chain (first non-empty key) resurrected deleted books —
  // after a delete emptied `munyaka_library_inventory`, a stale mirror
  // (`munyaka_library_books`, `library_books`, …) still held the book
  // and the merge re-hydrated it. An empty primary key is authoritative.
  if (
    mod.key === 'library' ||
    mod.key === 'libraryCanonical' ||
    (LIBRARY_TOMBSTONE_COLLECTIONS as readonly string[]).includes(mod.collection)
  ) {
    try {
      const raw = localStorage.getItem(mod.localKeys[0]);
      if (!raw) return [];
      const parsed = safeParse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  for (const key of mod.localKeys) {
    try {
      const raw = localStorage.getItem(key);
      if (!raw) continue;
      const parsed = safeParse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) return parsed;
    } catch {
      /* try next key */
    }
  }
  return [];
}

function readLocalObject(mod: SyncModule): Record<string, any> {
  for (const key of mod.localKeys) {
    try {
      const raw = localStorage.getItem(key);
      if (!raw) continue;
      const parsed = safeParse(raw);
      if (isPlainObject(parsed) && Object.keys(parsed).length > 0) return parsed;
    } catch {
      /* try next key */
    }
  }
  return {};
}

function queuedDocIdsFor(collectionPath: string): Set<string> {
  const ids = new Set<string>();
  for (const q of readQueue()) {
    if (q.collectionPath === collectionPath) ids.add(q.docId);
  }
  return ids;
}

function fireModuleEvents(mod: SyncModule): void {
  const events = mod.events && mod.events.length > 0 ? mod.events : ['munyaka:data-changed', 'storage'];
  for (const name of events) {
    try {
      if (name === 'storage') {
        window.dispatchEvent(new StorageEvent('storage', { key: mod.localKeys[0] }));
      } else {
        window.dispatchEvent(new Event(name));
      }
    } catch {
      /* ignore */
    }
  }
  try {
    window.dispatchEvent(
      new CustomEvent('jamlyan:firestore-updated', { detail: { type: mod.key, module: mod.key } }),
    );
  } catch {
    /* ignore */
  }
}

/**
 * Merge a remote collection snapshot into localStorage.
 * Cloud is authoritative by record id, except records that still have a
 * queued (not-yet-pushed) local mutation — those keep their local value
 * until the queue flushes, then the next snapshot reconciles them.
 */
function mergeRemoteSnapshot(mod: SyncModule, docs: Array<{ id: string; data: Record<string, any> }>): void {
  const collectionPath = collectionPathFor(mod);
  const pendingIds = queuedDocIdsFor(collectionPath);
  const hashes = readHashes();
  let hashesDirty = false;

  // ── NON-DESTRUCTIVE GUARD ────────────────────────────────────────────────
  // Take a safety snapshot before merging any remote data into localStorage.
  takePreOperationSnapshot();

  // If the remote snapshot is empty but local data exists, BLOCK the merge.
  // An empty Firestore collection (e.g. a fresh tenant, a misconfigured
  // schoolId, or a transient read error) must NEVER wipe local grades,
  // streams, learners, transferred archive, staff, or settings.
  if (docs.length === 0) {
    const hasLocalData =
      mod.shape === 'array'
        ? readLocalList(mod).length > 0
        : mod.shape === 'object'
          ? Object.keys(readLocalObject(mod)).length > 0
          : false;
    if (hasLocalData) {
      console.warn(
        `[RealtimeSync] BLOCKED empty remote snapshot for "${mod.key}" — local data preserved (${mod.shape}).`,
      );
      return;
    }
  }

  const rememberHash = (docId: string, data: Record<string, any>) => {
    const hashKey = `${collectionPath}/${docId}`;
    const h = hashString(stableStringify(data));
    if (hashes[hashKey] !== h) {
      hashes[hashKey] = h;
      hashesDirty = true;
    }
  };

  withRemoteSuppressed(() => {
    if (mod.shape === 'array') {
      const localList = readLocalList(mod);
      // Case-insensitive identity keys: a cloud record whose id differs
      // from the local one only by case ("ADM-001" vs "adm-001") merges
      // into the local record instead of creating a duplicate. The
      // merged record keeps the winning side's original casing.
      const localByKey = new Map<string, any>();
      localList.forEach((rec, i) => {
        const key = recordKeyOf(rec, i);
        if (key) localByKey.set(key, rec);
      });

      const merged = new Map<string, any>();
      // Start from local (preserves local-only records not yet pushed).
      for (const [key, rec] of localByKey) merged.set(key, rec);

      for (const { id: docId, data } of docs) {
        const recordId = recordIdOf(data) || docId;
        const recordKey = normalizeKey(recordId) || recordId;
        const clean = stripCloudMeta({ ...data, id: data.id || recordId }, mod.stripOnPull);
        if (
          pendingIds.has(docId) ||
          pendingIds.has(recordId) ||
          pendingIds.has(recordKey)
        ) {
          // Local edit still queued — keep local value, don't fight it.
          continue;
        }
        const local = merged.get(recordKey);
        if (local) {
          // Cloud wins only when it is at least as new as the local copy.
          if (recordUpdatedAt(data) >= recordUpdatedAt(local)) {
            merged.set(recordKey, clean);
          }
        } else {
          merged.set(recordKey, clean);
        }
        rememberHash(docId, data);
        if (recordId !== docId) rememberHash(recordId, data);
      }

      let mergedList = Array.from(merged.values());
      // Non-destructive schema normalization on hydrate: staff accessCode
      // unification + allocationRules derivation, term repair, etc.
      mergedList = normalizePulledList(mod, mergedList);
      // Grades/streams modules: non-destructively merge duplicate grade
      // cards (same name, different ids — e.g. created on two devices
      // before duplicate blocking existed) by unioning their streams.
      // Nothing is lost; the first record per name stays the base.
      if (mod.key === 'grades' || mod.key === 'streams') {
        mergedList = mergeDuplicateGradeRecords(mergedList);
      }
      // Staff/users modules: a deleted staff member (tombstoned) or the
      // synthetic `staff@munyaka.sc.ke` placeholder must NEVER be merged
      // back in from a remote snapshot — the cloud copy is deleted by the
      // purge, but a stale snapshot can still carry it.
      if (mod.key === 'staff' || mod.key === 'users' || mod.key === 'staffAttendance') {
        mergedList = filterDeletedStaff(mergedList);
      }
      // Unified tombstones: a record deleted via `deleteEntity` (any
      // collection) must NEVER be resurrected by a remote snapshot — the
      // cloud copy is deleted by the queued 4-segment delete, but a stale
      // snapshot (or another device's not-yet-flushed copy) can still
      // carry it. Filter by the module's Firestore collection.
      // Library modules: filter against the sibling-collection UNION —
      // the ACTIVE pull reads `library` while deletes tombstone under
      // `library_records`, so a per-collection filter alone resurrected
      // deleted books. Also drop id-less/title-less ghost records and
      // loan-shaped circulation debris merged into inventory keys (they
      // rendered as "Untitled Book" / "CBC Curriculum" cards).
      if (
        mod.key === 'library' ||
        mod.key === 'libraryCanonical' ||
        (LIBRARY_TOMBSTONE_COLLECTIONS as readonly string[]).includes(mod.collection)
      ) {
        const familyIds = tombstonedIdsForLibraryFamily();
        mergedList = mergedList.filter(
          (rec) =>
            !isLibraryRecordTombstoned(rec, familyIds) &&
            isLibraryInventoryRecord(rec),
        );
      } else {
        mergedList = filterTombstoned(mod.collection, mergedList);
      }
      const serialized = JSON.stringify(mergedList);
      const targets = mod.aliases && mod.aliases.length > 0 ? mod.aliases : [mod.localKeys[0]];
      for (const key of targets) {
        if (localStorage.getItem(key) !== serialized) {
          localStorage.setItem(key, serialized);
        }
      }
    } else if (mod.shape === 'scalar') {
      // STRICT explicit-key read: only the doc whose id is the scalar's
      // own storage key may supply the value. The previous `|| docs[0]`
      // fallback grabbed the FIRST settings document in the collection
      // (often the postalAddress per-field doc) and wrote it into
      // `munyaka_login_quote` — the exact mix-up that rendered
      // "P.O. BOX 5239-30100, ELDORET" in the Login banner.
      // `isValidLoginQuoteText` also rejects bare year-only values
      // (e.g. "2026" from `academicYear`) so they can never overwrite
      // the configured quote here.
      const docEntry = docs.find((d) => d.id === mod.localKeys[0]);
      if (docEntry) {
        const rawValue = docEntry.data.value;
        const rawStringValue =
          typeof rawValue === 'string'
            ? rawValue
            : rawValue === null || rawValue === undefined
              ? ''
              : String(rawValue);
        // Active-term scalar: repair repeated JSON/backslash escaping on
        // pull so the escaped form never lands in localStorage (and can
        // never be re-escaped by a later push).
        const value =
          mod.key === 'activeTerm'
            ? normalizeTermValue(rawStringValue) || rawStringValue
            : rawStringValue;
        const isQuoteScalar = mod.key === 'loginQuote';
        const usable = isQuoteScalar ? isValidLoginQuoteText(value) : value !== '';
        // Freshness guard (quote scalar only): never let a stale scalar
        // doc overwrite a newer locally saved quote. When both sides
        // carry timestamps and the incoming one is strictly older, skip
        // the write entirely — the newer local quote stays authoritative
        // and will push back up on the next diff.
        const incomingTsMs = isQuoteScalar
          ? extractQuoteTimestampMs(docEntry.data)
          : 0;
        const localTsMs = isQuoteScalar
          ? quoteTimestampMs(readLiveQuoteSettings().updatedAt)
          : 0;
        const staleScalar =
          isQuoteScalar &&
          incomingTsMs > 0 &&
          localTsMs > 0 &&
          incomingTsMs < localTsMs;
        if (usable && !staleScalar && localStorage.getItem(mod.localKeys[0]) !== value) {
          if (!pendingIds.has(docEntry.id)) {
            localStorage.setItem(mod.localKeys[0], value);
            // Mirror into alias keys (e.g. `activeTerm` alongside
            // `munyaka_active_term`) so every reader sees the update.
            for (const alias of mod.localKeys.slice(1)) {
              localStorage.setItem(alias, value);
            }
          }
        }
        rememberHash(docEntry.id, docEntry.data);
      }
    } else if (mod.key === 'deletedTombstones') {
      // ── Tombstone registry pull: UNION-merge the single `general`
      // document into the local registry (deletions only ever ADD).
      // The registry is persisted under DELETED_TOMBSTONES_KEY by
      // mergeRemoteTombstones itself; this branch only records the
      // remote-echo hash so the document is never re-applied as a
      // "new" change. (pullFromFirestore also pulls the registry
      // explicitly BEFORE any record merge — this branch covers the
      // live-listener / REST-poll path.)
      const generalEntry = docs.find((d) => d.id === TOMBSTONES_GENERAL_DOC_ID);
      if (generalEntry) {
        const payload = generalEntry.data;
        const remoteRegistry =
          isPlainObject((payload as any)?.registry) ? (payload as any).registry : payload;
        if (remoteRegistry && typeof remoteRegistry === 'object') {
          mergeRemoteTombstones(remoteRegistry);
        }
        rememberHash(TOMBSTONES_GENERAL_DOC_ID, generalEntry.data);
      }
    } else if (mod.key === 'settings') {
      // ── Settings pull: the single `general` document is authoritative ──
      // Legacy per-field docs (`settings/logoUrl`, `settings/updated_at`,
      // …) are IGNORED on pull — they were the push-side bug's debris and
      // must never overwrite the whole-blob `general` doc. The `general`
      // doc's fields are merged over the local blob (cloud wins per
      // field, except fields with a still-queued local `general` push).
      const localObj = readLocalObject(mod);
      const mergedObj: Record<string, any> = { ...localObj };
      const generalEntry = docs.find((d) => d.id === SETTINGS_GENERAL_DOC_ID);
      if (generalEntry && !pendingIds.has(SETTINGS_GENERAL_DOC_ID)) {
        const clean = stripCloudMeta(generalEntry.data, mod.stripOnPull);
        // Whole-profile shape: flatten wrappers / aliases first.
        if (hasCorruptedSettingsFields(clean)) {
          const flat = normalizeSettings(clean);
          const resolvedQuote = resolveLoginQuoteText(clean);
          if (resolvedQuote !== '') flat.loginQuote = resolvedQuote;
          else delete flat.loginQuote;
          Object.assign(mergedObj, flat);
        }
        // Field-by-field merge (cloud wins), skipping cloud bookkeeping
        // and any invalid quote value (postal address / bare year).
        for (const fieldKey of Object.keys(clean)) {
          if (fieldKey === 'id' || SETTINGS_VOLATILE_FIELDS.has(fieldKey)) continue;
          const rawVal = clean[fieldKey];
          if (rawVal === null || rawVal === undefined) continue;
          // `attendanceRules` is a legitimate nested rules object inside
          // the single `settings/general` document — merge it as an
          // object (normalized), never unwrap it to a primitive string.
          if (fieldKey === 'attendanceRules') {
            const rules = extractAttendanceRules(clean);
            if (rules) mergedObj.attendanceRules = rules;
            continue;
          }
          const unwrappedRaw =
            rawVal !== null && typeof rawVal === 'object'
              ? unwrapSettingsValue(rawVal)
              : String(rawVal);
          if (unwrappedRaw === '') continue;
          // Term fields: repair repeated JSON/backslash escaping on pull
          // so the canonical label is what lands in the local blob.
          const unwrapped =
            fieldKey === 'currentTerm' || fieldKey === 'term' || fieldKey === 'activeTerm'
              ? normalizeTermValue(unwrappedRaw) || unwrappedRaw
              : unwrappedRaw;
          const isQuoteField =
            fieldKey === 'loginQuote' ||
            fieldKey === 'activeLoginQuote' ||
            fieldKey === 'quote' ||
            fieldKey === 'text';
          if (isQuoteField && !isValidLoginQuoteText(unwrapped, clean)) continue;
          mergedObj[fieldKey] = unwrapped;
        }
        rememberHash(SETTINGS_GENERAL_DOC_ID, generalEntry.data);
      }
      const serialized = JSON.stringify(mergedObj);
      const targets = mod.aliases && mod.aliases.length > 0 ? mod.aliases : [mod.localKeys[0]];
      for (const key of targets) {
        if (localStorage.getItem(key) !== serialized) {
          localStorage.setItem(key, serialized);
        }
      }
    } else {
      // object shape
      const localObj = readLocalObject(mod);
      const mergedObj: Record<string, any> = { ...localObj };
      // Unified tombstones (object-shaped modules: marks, attendance, …):
      // drop tombstoned local entries and never merge tombstoned remote
      // docs back in — a deleted learner's marks/attendance stay deleted.
      const tombstoneIds = tombstoneIdsForModule(mod.collection);
      if (tombstoneIds.size > 0) {
        for (const [entryKey, entryVal] of Object.entries(mergedObj)) {
          if (
            tombstoneIds.has(normalizeKey(entryKey)) ||
            isModuleRecordTombstoned(mod.collection, entryVal, tombstoneIds)
          ) {
            delete mergedObj[entryKey];
          }
        }
      }
      for (const { id: docId, data } of docs) {
        if (pendingIds.has(docId)) continue;
        if (
          tombstoneIds.has(normalizeKey(docId)) ||
          isModuleRecordTombstoned(mod.collection, data, tombstoneIds)
        ) {
          continue;
        }
        const clean = stripCloudMeta(data, mod.stripOnPull);
        // Settings-style docs carry their payload at the root; marks-style
        // docs are the record itself. Either way the doc id is the key.
        //
        // Settings guard: per-field docs (`{ id, key, value }`) must be
        // unwrapped to their primitive value before merging — merging
        // the raw doc object is what produced nested
        // `{ schoolName: { id, key, value } }` blobs that render as
        // `[object Object]` in the Settings inputs. Whole-profile docs
        // (school_profile etc.) are flattened via normalizeSettings().
        if (mod.key === 'settings' || mod.key === 'rbacMatrix') {
          const fieldKey =
            typeof clean.key === 'string' && clean.key.trim() !== ''
              ? clean.key
              : docId;
          const unwrappedRaw = unwrapSettingsValue(clean.value ?? clean);
          // Term fields: repair repeated JSON/backslash escaping on pull.
          const unwrapped =
            fieldKey === 'currentTerm' || fieldKey === 'term' || fieldKey === 'activeTerm'
              ? normalizeTermValue(unwrappedRaw) || unwrappedRaw
              : unwrappedRaw;
          if (unwrapped !== '') {
            // Quote isolation: a settings doc whose field is NOT an
            // explicit quote key must never be copied into the quote
            // fields, and a quote field holding a postal address or a
            // bare year ("2026") is dropped so the Login banner falls
            // back to the configured quote / default.
            const isQuoteField =
              fieldKey === 'loginQuote' ||
              fieldKey === 'activeLoginQuote' ||
              fieldKey === 'quote' ||
              fieldKey === 'text';
            if (isQuoteField && !isValidLoginQuoteText(unwrapped, clean)) {
              // contaminated quote value — skip it entirely
            } else {
              mergedObj[fieldKey] = unwrapped;
            }
          } else if (hasCorruptedSettingsFields(clean)) {
            const flat = normalizeSettings(clean);
            // normalizeSettings already guards loginQuote; keep the
            // merged object free of any postal/year-as-quote contamination.
            const resolvedQuote = resolveLoginQuoteText(clean);
            if (resolvedQuote !== '') flat.loginQuote = resolvedQuote;
            else delete flat.loginQuote;
            Object.assign(mergedObj, flat);
          } else {
            mergedObj[docId] = clean;
          }
        } else {
          mergedObj[docId] = clean;
        }
        rememberHash(docId, data);
      }
      const serialized = JSON.stringify(mergedObj);
      const targets = mod.aliases && mod.aliases.length > 0 ? mod.aliases : [mod.localKeys[0]];
      for (const key of targets) {
        if (localStorage.getItem(key) !== serialized) {
          localStorage.setItem(key, serialized);
        }
      }
    }
  });

  if (hashesDirty) writeHashes(hashes);
  fireModuleEvents(mod);
}

// ─── Pull normalization (non-destructive schema repair on hydrate) ──────────

/**
 * Non-destructive schema normalization applied to every record merged
 * from Firestore during a pull, so a fresh install / APK update hydrates
 * into the exact shapes the app's readers expect:
 *  • staff/users — `accessCode` unification (legacy password fields are
 *    migrated into the single canonical credential and stripped) +
 *    `allocationRules` derivation from legacy flat fields + subject
 *    label cleanup;
 *  • settings-shaped records — `normalizeTermValue` repair of any
 *    repeatedly JSON/backslash-escaped term label;
 *  • every record — term-ish fields (`term`, `currentTerm`,
 *    `activeTerm`) repaired the same way.
 * Never throws and never drops a record: on any surprise the original
 * record is returned unchanged.
 */
function normalizePulledRecord(mod: SyncModule, record: any): any {
  if (!isPlainObject(record)) return record;
  try {
    let out: Record<string, any> = record;
    if (mod.key === 'staff' || mod.key === 'users') {
      out = normalizeStaffSubjectLabels(normalizeStaffCredential(out));
      out = withDerivedAllocations(out);
    }
    for (const termField of ['term', 'currentTerm', 'activeTerm']) {
      if (typeof out[termField] === 'string') {
        const cleaned = normalizeTermValue(out[termField]);
        if (cleaned !== '') out = { ...out, [termField]: cleaned };
      }
    }
    if (isPlainObject(out.academic) && typeof out.academic.activeTerm === 'string') {
      const cleanedAcademic = normalizeTermValue(out.academic.activeTerm);
      if (cleanedAcademic !== '') {
        out = { ...out, academic: { ...out.academic, activeTerm: cleanedAcademic } };
      }
    }
    return out;
  } catch {
    return record;
  }
}

/** Apply `normalizePulledRecord` to every record of a merged list. */
function normalizePulledList(mod: SyncModule, list: any[]): any[] {
  if (!Array.isArray(list) || list.length === 0) return list;
  // ICT modules: drop the legacy seeded demo rows (ACC-ETH-40, ACC-KEY-12,
  // ICT-PC-102, ICT-PRN-05, ICT-SRV-01, LOG-2025-01) that an older build
  // pushed to Firestore, so a pull can never re-inject them into
  // `munyaka_ict_assets` / `munyaka_ict_logs`. Matched on the exact demo
  // tags / log id only — real registrations are untouched.
  if (mod.key === 'ictAssets' || mod.key === 'ictLab') {
    const seedTags = new Set(['ACC-ETH-40', 'ACC-KEY-12', 'ICT-PC-102', 'ICT-PRN-05', 'ICT-SRV-01']);
    const seedLogIds = new Set(['LOG-2025-01']);
    list = list.filter((rec) => {
      if (!isPlainObject(rec)) return true;
      const tag = String(rec.assetTag ?? '').trim().toUpperCase();
      const id = String(rec.id ?? '').trim().toUpperCase();
      return !seedTags.has(tag) && !seedLogIds.has(id);
    });
  }
  // Library modules: drop loan-shaped circulation debris and
  // id-less/title-less ghost records merged into the inventory keys
  // (they rendered as "Untitled Book" / "CBC Curriculum" cards).
  // Genuine inventory books (real title, not loan-shaped) pass through.
  if (
    mod.key === 'library' ||
    mod.key === 'libraryCanonical' ||
    (LIBRARY_TOMBSTONE_COLLECTIONS as readonly string[]).includes(mod.collection)
  ) {
    list = list.filter((rec) => isLibraryInventoryRecord(rec));
  }
  return list.map((rec) => normalizePulledRecord(mod, rec));
}

// ─── Tombstone registry sync (deletedTombstones/general) ────────────────────

const TOMBSTONES_GENERAL_DOC_ID = 'general';

/**
 * Pull the unified tombstone registry from Firestore
 * (`schools/{schoolId}/deletedTombstones/general`) and UNION-merge it
 * into the local registry. Runs FIRST in every pull so deletions made
 * on any device are known locally before any record merge — a deleted
 * record can then never be resurrected by a stale cloud copy on a
 * fresh install. Returns true when the local registry changed.
 */
async function pullTombstoneRegistry(): Promise<{ changed: boolean; ok: boolean }> {
  const schoolId = getActiveSchoolId();
  const collectionPath = `schools/${schoolId}/deletedTombstones`;
  // Bounded by the same strict per-collection pull budget so the
  // tombstone read at the head of every pull can never stall the
  // banner at "0/N" (SDK first, REST fallback within the budget).
  let docs = await listCollectionWithTimeout(collectionPath);
  // `ok` distinguishes a successful (possibly empty) read from a failed
  // one, so the manual-pull outcome can report "unreachable" honestly.
  if (!docs) return { changed: false, ok: false };
  if (docs.length === 0) return { changed: false, ok: true };
  const general = docs.find((d) => d.id === TOMBSTONES_GENERAL_DOC_ID);
  const payload = general?.data;
  if (!payload || typeof payload !== 'object') return { changed: false, ok: true };
  // The registry map may sit at the document root or under a `registry`
  // field (defensive against both write shapes).
  const remoteRegistry =
    isPlainObject((payload as any).registry) ? (payload as any).registry : payload;
  try {
    return { changed: mergeRemoteTombstones(remoteRegistry), ok: true };
  } catch {
    return { changed: false, ok: true };
  }
}

/**
 * Push the local tombstone registry to Firestore as the single
 * `deletedTombstones/general` document (merge:true). Best-effort and
 * never throws — failures are logged once via the sync error reporter.
 * Called after a pull that learned new tombstones (so other devices
 * converge) and after local deletions via `deleteEntity` (through the
 * `munyaka:tombstones-updated` listener installed at activation).
 */
async function pushTombstoneRegistry(): Promise<void> {
  try {
    const registry = readDeletedTombstones();
    if (Object.keys(registry).length === 0) return;
    const schoolId = getActiveSchoolId();
    const collectionPath = `schools/${schoolId}/deletedTombstones`;
    const ref = doc(db, 'schools', schoolId, 'deletedTombstones', TOMBSTONES_GENERAL_DOC_ID);
    const clean = sanitizeDocument(
      { ...registry, id: TOMBSTONES_GENERAL_DOC_ID },
      `${collectionPath}/${TOMBSTONES_GENERAL_DOC_ID}`,
    );
    await setDocWithRestFallback(ref, { ...clean, updatedAt: serverTimestamp() }, collectionPath, TOMBSTONES_GENERAL_DOC_ID);
  } catch (err) {
    reportSyncError('Push deletedTombstones/general', err);
  }
}

// ─── Listeners (REMOVED — replaced by centralized pull) ─────────────────────
// Continuous `onSnapshot` collection listeners caused 386 peak listeners
// across 10 connections, exhausting the 50K daily Spark read limit.
// All remote data now flows through the centralized `pullFromFirestore`
// engine (getDocs/getDoc with 5-minute cooldown) plus the manual
// "Sync Now" button. The functions below are kept as no-ops for API
// compatibility — `pullFromFirestore` is the single pull path.

let interceptorInstalled = false;

/** @deprecated No-op — listeners replaced by centralized pull. Kept for API compatibility. */
export function startUniversalSyncListeners(): void {
  // Intentionally empty: continuous onSnapshot listeners removed.
  // Remote data flows through pullFromFirestore (5-min cooldown) and
  // the manual Sync Now button. See centralizedPull.ts.
}

/** @deprecated No-op — listeners replaced by centralized pull. Kept for API compatibility. */
export function stopUniversalSyncListeners(): void {
  // Intentionally empty: no listeners to detach.
}

// ─── Storage interceptor (the central persistence wrapper) ──────────────────

function installStorageInterceptor(): void {
  if (interceptorInstalled || typeof window === 'undefined') return;
  interceptorInstalled = true;

  const originalSetItem = Storage.prototype.setItem;
  const originalRemoveItem = Storage.prototype.removeItem;

  Storage.prototype.setItem = function patchedSetItem(key: string, value: string): void {
    const prevRaw = (() => {
      try {
        return this.getItem(key);
      } catch {
        return null;
      }
    })();
    originalSetItem.call(this, key, value);
    if (applyingRemote) return;
    if (isExcludedKey(key)) return;
    const mod = KEY_TO_MODULE.get(key);
    if (!mod) return;
    // Scalar string keys (login quote text etc.) are handled by the scalar
    // module; everything else goes through the diff.
    diffAndPush(mod, prevRaw, value);
  };

  Storage.prototype.removeItem = function patchedRemoveItem(key: string): void {
    const prevRaw = (() => {
      try {
        return this.getItem(key);
      } catch {
        return null;
      }
    })();
    originalRemoveItem.call(this, key);
    if (applyingRemote) return;
    if (isExcludedKey(key)) return;
    const mod = KEY_TO_MODULE.get(key);
    if (!mod) return;
    diffAndPush(mod, prevRaw, null);
  };
}

// ─── REST cloud pull (SDK-stall-proof live sync) ────────────────────────────
//
// The Firestore SDK transport (WebChannel / long-polling) can stall
// silently — most notably inside Electron (Dyad) — after which SDK
// reads never complete and entries made on the live browser/Vercel
// app never reach this device. The REST pull below is the safety net:
// a direct `fetch` against the Firestore REST API (bypassing the SDK
// entirely) reads every shared collection and feeds the results
// through the SAME `mergeRemoteSnapshot` used by the governed pull,
// so `updatedAt` arbitration, pending-mutation protection and every
// anti-wipe guard apply identically. It runs:
//   • on activation (app startup with a restored session / login),
//   • every 5 minutes while online and signed in (safety poll),
//   • on window focus / tab visible / `online` (debounced + throttled).
// An empty or failed collection read NEVER wipes local data —
// `mergeRemoteSnapshot` blocks empty remote snapshots when local data
// exists, and failed reads are simply skipped.

/** Convert a Firestore REST `Value` object back to a plain JS value. */
function fromFirestoreRestValue(value: any): any {
  if (!value || typeof value !== 'object') return null;
  if ('stringValue' in value) return value.stringValue;
  if ('integerValue' in value) {
    const n = Number(value.integerValue);
    return Number.isFinite(n) ? n : 0;
  }
  if ('doubleValue' in value) {
    const n = Number(value.doubleValue);
    return Number.isFinite(n) ? n : null;
  }
  if ('booleanValue' in value) return Boolean(value.booleanValue);
  if ('nullValue' in value) return null;
  if ('timestampValue' in value) return value.timestampValue;
  if ('arrayValue' in value) {
    const values = Array.isArray(value.arrayValue?.values) ? value.arrayValue.values : [];
    return values.map(fromFirestoreRestValue);
  }
  if ('mapValue' in value) {
    const fields = value.mapValue?.fields || {};
    const out: Record<string, any> = {};
    for (const k of Object.keys(fields)) out[k] = fromFirestoreRestValue(fields[k]);
    return out;
  }
  return null;
}

/** Convert a REST document (`{ name, fields, updateTime }`) to `{ id, data }`. */
function restDocumentToPlain(docJson: any): { id: string; data: Record<string, any> } | null {
  if (!docJson || typeof docJson !== 'object') return null;
  const name = String(docJson.name || '');
  const id = name.split('/').pop() || '';
  if (!id) return null;
  const fields = docJson.fields || {};
  const data: Record<string, any> = {};
  for (const k of Object.keys(fields)) data[k] = fromFirestoreRestValue(fields[k]);
  // Carry the server update time so `updatedAt` arbitration works even
  // for documents whose payload has no client-side timestamp.
  if (docJson.updateTime && data.updatedAt === undefined) data.updatedAt = docJson.updateTime;
  return { id, data };
}

/**
 * Read one collection directly through the Firestore REST API.
 * Resolves with the plain documents, or `null` when the read failed /
 * timed out (caller skips the merge — local data is never touched).
 */
async function restListCollection(
  collectionPath: string,
  timeoutMs: number = REST_PULL_TIMEOUT_MS,
): Promise<Array<{ id: string; data: Record<string, any> }> | null> {
  const projectId = String(firebaseConfig?.projectId || '').trim();
  const apiKey = String(firebaseConfig?.apiKey || '').trim();
  if (!projectId || !apiKey) return null;

  const url =
    `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}` +
    `/databases/(default)/documents/${encodeURIComponent(collectionPath)}` +
    `?key=${encodeURIComponent(apiKey)}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
      cache: 'no-store',
    });
    clearTimeout(timer);
    if (!res.ok) return null;
    const body: any = await res.json();
    const docsJson: any[] = Array.isArray(body?.documents) ? body.documents : [];
    const docs: Array<{ id: string; data: Record<string, any> }> = [];
    for (const d of docsJson) {
      const plain = restDocumentToPlain(d);
      if (plain) docs.push(plain);
    }
    return docs;
  } catch {
    clearTimeout(timer);
    return null;
  }
}

/**
 * SDK server-fresh read of one collection (`getDocsFromServer`).
 * Used as the first attempt because it reuses the configured transport
 * when healthy; falls back to REST when the SDK stream is stalled.
 * Resolves `null` on any failure (caller then tries REST / skips).
 * The caught error is exposed via `lastSdkError` so the caller can
 * distinguish a quota failure (fail silently to offline mode — never
 * a parallel REST read) from a transport failure (REST fallback).
 */
let lastSdkError: any = null;

async function sdkListCollection(
  collectionPath: string,
  timeoutMs: number = REST_PULL_TIMEOUT_MS,
): Promise<Array<{ id: string; data: Record<string, any> }> | null> {
  lastSdkError = null;
  const segments = collectionPath.split('/');
  let colRef: any;
  try {
    colRef = collection(db, ...(segments as [string, ...string[]]));
  } catch (err) {
    lastSdkError = err;
    return null;
  }
  try {
    const snap: any = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const err: any = new Error(`Firestore getDocs timed out after ${Math.round(timeoutMs / 1000)}s`);
        err.code = 'deadline-exceeded';
        reject(err);
      }, timeoutMs);
      getDocsFromServer(colRef).then(
        (s) => { clearTimeout(timer); resolve(s); },
        (err) => {
          clearTimeout(timer);
          // Quota exhausted: fail silently to offline mode — never
          // fall through to a parallel REST read (which would burn
          // the same exhausted quota) and never surface an error.
          if (isQuotaError(err)) {
            console.warn(
              `[UniversalSync] Quota exhausted reading ${collectionPath} — falling back to local storage silently.`,
            );
            const quotaErr: any = new Error('resource-exhausted');
            quotaErr.code = 'resource-exhausted';
            quotaErr.quotaExhausted = true;
            reject(quotaErr);
            return;
          }
          reject(err);
        },
      );
    });
    const docs: Array<{ id: string; data: Record<string, any> }> = [];
    snap.forEach((d: any) => {
      docs.push({ id: d.id, data: (d.data() || {}) as Record<string, any> });
    });
    return docs;
  } catch (err) {
    lastSdkError = err;
    return null;
  }
}

/**
 * Read one collection for a pull under a STRICT total budget
 * (`PULL_COLLECTION_TIMEOUT_MS`): SDK server-fresh read first with a
 * short attempt budget, then an automatic REST fallback for whatever
 * time remains. Resolves `null` when the budget is exhausted or both
 * transports fail — the caller counts the collection as failed and
 * moves on, so a stalled Firestore WebChannel request can never
 * freeze the pull banner at "0/N collections". Local data is never
 * touched on failure (the merge is simply skipped).
 */
async function listCollectionWithTimeout(
  collectionPath: string,
): Promise<Array<{ id: string; data: Record<string, any> }> | null> {
  // Ignore malformed/legacy paths (defense in depth): URL-encoded
  // separators and the legacy `settings_records` collection.
  if (
    collectionPath.includes('%2F') ||
    collectionPath.includes('%2f') ||
    collectionPath.includes('settings_records')
  ) {
    console.warn(
      `[UniversalSync] Skipping malformed collection path: ${collectionPath}`,
    );
    return null;
  }
  const deadline = Date.now() + PULL_COLLECTION_TIMEOUT_MS;
  const remaining = () => Math.max(0, deadline - Date.now());

  let docs = await sdkListCollection(
    collectionPath,
    Math.min(PULL_SDK_TIMEOUT_MS, remaining()),
  );
  if (docs !== null) return docs;
  // Quota exhausted: fail silently to offline mode. Never run a
  // parallel REST read against the same exhausted quota, and never
  // surface an error — local data stays untouched.
  if (isQuotaError(lastSdkError)) return null;
  if (remaining() <= 0) return null;
  docs = await restListCollection(collectionPath, remaining());
  return docs;
}

let restPullInFlight = false;
let lastRestPullAt = 0;
let restPollTimer: ReturnType<typeof setInterval> | null = null;

/**
 * Session-once hydration guard (module-level `hasPulledSessionRef`
 * analogue): the automatic initial Firestore hydration runs at most
 * ONCE per app session. `startUniversalSync()` (boot, pre-auth) and
 * `ensureUniversalSyncStarted()` (post-login) both request it, and
 * AuthContext calls the latter from several login paths — without this
 * flag each call re-read every collection. Manual Pull / Sync pass
 * `manual: true` and are never blocked by it. Reset on logout
 * (`deactivateUniversalSync`) so the next login hydrates again.
 */
let hasPulledSessionRef = false;
/** Epoch ms of the last completed automatic full pull (throttle). */
let lastAutoPullAt = 0;
/** Epoch ms of the last completed pre-login staff pull (throttle). */
let lastPreLoginPullAt = 0;
/** Pre-login staff pulls are throttled too (repeated login attempts). */
const PRELOGIN_PULL_MIN_GAP_MS = 30000;
/**
 * Session-once hydration is ALSO bounded by the persisted 5-minute
 * cooldown: a reload or re-login within 5 minutes of the last
 * successful sync must not re-read full collections. The boot/login
 * hydration checks `getLastPullTimestamp()` before pulling; manual
 * "Sync Now" always bypasses.
 */
const SESSION_HYDRATION_COOLDOWN_MS = 5 * 60 * 1000;

/** In-flight `pullFromFirestore` promise — overlapping callers coalesce. */
let pullInFlight: Promise<PullFromFirestoreResult> | null = null;
/** Resolves once the FIRST pull of this session has settled (gate). */
let initialPullPromise: Promise<void> | null = null;
let initialPullResolve: (() => void) | null = null;
/** True once the first pull has settled (successfully or not). */
let initialPullSettled = false;
/** Bounded wait for the initial pull before a flush may proceed anyway. */
const INITIAL_PULL_GATE_TIMEOUT_MS = 60000;
/** Bounded wait for Firebase anonymous auth before the mount pull. */
const AUTH_WAIT_TIMEOUT_MS = 8000;
/** Max collections read concurrently during a pull. */
const PULL_CONCURRENCY = 6;

/**
 * Wait (bounded) for the anonymous Firebase session the app establishes
 * on startup (`src/config/firebase.ts`) so the mount-time pull reads
 * with `request.auth != null` instead of racing the sign-in. Resolves
 * immediately when a user is already present or after the timeout —
 * the pull itself is best-effort either way.
 */
async function waitForFirebaseAuth(timeoutMs: number): Promise<void> {
  try {
    const { auth } = await import('@/config/firebase');
    if (auth.currentUser) return;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, timeoutMs);
      const unsub = auth.onAuthStateChanged((u: any) => {
        if (u) {
          clearTimeout(timer);
          try { unsub(); } catch { /* ignore */ }
          resolve();
        }
      });
    });
  } catch {
    /* auth wait is best-effort — the pull proceeds regardless */
  }
}

/**
 * Stamp `lastSyncedHashes` (incremental engine) for every record a pull
 * just hydrated, so the delta engines treat the pulled local state as
 * already-synced and never re-push it. Keys mirror the manual-sync
 * convention `<collection>/<canonicalId>`; the fingerprint excludes
 * volatile bookkeeping fields exactly like the push path.
 */
function recordPulledHashes(mod: SyncModule, docs: Array<{ id: string; data: Record<string, any> }>): void {
  try {
    const entries: Record<string, string> = {};
    for (const { id: docId, data } of docs) {
      const recordId = recordIdOf(data) || docId;
      const { hash } = fingerprintPayload({ ...data, id: recordId });
      entries[`${mod.collection}/${recordId}`] = hash;
      if (recordId !== docId) entries[`${mod.collection}/${docId}`] = hash;
    }
    if (Object.keys(entries).length > 0) recordSyncedHashes(entries);
  } catch {
    /* hashes are an optimisation only */
  }
}

/**
 * pullFromFirestore — the safe startup / login / reconnect / manual
 * cloud pull across ALL shared collections.
 *
 * Order of operations (the anti-wipe contract):
 *  1. Tombstone registry FIRST (`deletedTombstones/general`, union
 *     merge) so deletions from any device are known before any record
 *     merge runs.
 *  2. Every module collection is read (SDK server-fresh first, REST
 *     fallback per collection) and merged through the SAME
 *     `mergeRemoteSnapshot` path as the governed pull: canonical-id
 *     merge preferring newer `updatedAt`, queued local mutations win,
 *     tombstoned records stripped, non-destructive normalization
 *     applied, and an empty remote snapshot NEVER wipes non-empty
 *     local data (so an empty local store hydrates from Firestore
 *     while a non-empty cloud copy is never wiped by an empty local
 *     store).
 *  3. Pulled records are fingerprinted into `lastSyncedHashes` while
 *     `applyingRemote` is true, so hydrated state does not echo back
 *     as a push storm.
 *
 * Single-flight: overlapping callers (mount + login + focus bursts)
 * coalesce onto one in-flight pull. The FIRST pull of a session also
 * releases the flush gate (`awaitInitialPull`) so no local-to-cloud
 * push can run before the initial hydration settles.
 *
 * Never throws. No-op while offline. When `options.preLogin` is true
 * the pull runs before authentication (fresh-install staff login):
 * only the `staff` collection is read and merged — enough for
 * `verifyStaffLogin` to authenticate against the cloud directory —
 * and the full pull still runs after login via
 * `ensureUniversalSyncStarted`.
 */
/**
 * Outcome of a `pullFromFirestore` run, surfaced to manual-pull UI so
 * the header can distinguish a real cloud refresh from an offline or
 * unreachable device. `pulled` means at least one collection read
 * succeeded (per-collection failures are counted, never fatal);
 * `unreachable` means every read failed; `offline` means the browser
 * reported no network before the pull even started.
 */
export interface PullFromFirestoreResult {
  status: 'pulled' | 'offline' | 'unreachable' | 'skipped';
  collectionsRead: number;
  collectionsFailed: number;
  recordsRead: number;
  tombstonesChanged: boolean;
}

const SKIPPED_PULL_RESULT: PullFromFirestoreResult = {
  status: 'skipped',
  collectionsRead: 0,
  collectionsFailed: 0,
  recordsRead: 0,
  tombstonesChanged: false,
};

export async function pullFromFirestore(options?: { force?: boolean; preLogin?: boolean; manual?: boolean }): Promise<PullFromFirestoreResult> {
  if (typeof window === 'undefined') {
    return { status: 'offline', collectionsRead: 0, collectionsFailed: 0, recordsRead: 0, tombstonesChanged: false };
  }
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return { status: 'offline', collectionsRead: 0, collectionsFailed: 0, recordsRead: 0, tombstonesChanged: false };
  }
  if (pullInFlight) return pullInFlight;

  // ── Read-budget guards (automatic pulls only) ──────────────────────────
  // Manual Pull / Sync (`manual: true`) always run — the user explicitly
  // asked for a fresh cloud read. Automatic triggers (startup, login,
  // focus, online, visibility, background poll) are throttled so flaky
  // networks and repeated mounts can never re-read every collection in
  // a burst. The pre-login staff pull has its own shorter throttle.
  const isManual = options?.manual === true;
  if (!isManual && options?.preLogin) {
    const now = Date.now();
    if (lastPreLoginPullAt > 0 && now - lastPreLoginPullAt < PRELOGIN_PULL_MIN_GAP_MS) {
      return SKIPPED_PULL_RESULT;
    }
    lastPreLoginPullAt = now;
  } else if (!isManual) {
    const now = Date.now();
    // Strict 5-minute cooldown (persisted across reloads): a sync
    // within the last 5 minutes blocks automatic re-reads on reload,
    // tab focus, visibility change, login and the background poll.
    // Only a manual "Sync Now" (`manual: true`) bypasses it.
    if (!canAutoPull()) {
      return SKIPPED_PULL_RESULT;
    }
    if (lastAutoPullAt > 0 && now - lastAutoPullAt < AUTO_PULL_MIN_GAP_MS) {
      return SKIPPED_PULL_RESULT;
    }
  }

  const run = (async (): Promise<PullFromFirestoreResult> => {
    let tombstonesChanged = false;
    let collectionsRead = 0;
    let collectionsFailed = 0;
    let recordsRead = 0;
    // Pull scope: the canonical ACTIVE collections only (tombstones +
    // 17 collections = 18 steps) — or just `staff` pre-login. The
    // banner total matches this scope exactly, so progress always
    // advances 0/18 → 18/18 instead of stalling on legacy reads.
    const modules = options?.preLogin
      ? UNIVERSAL_SYNC_MODULES.filter((m) => m.key === 'staff')
      : ACTIVE_PULL_MODULES.filter((m) => m.key !== 'deletedTombstones');
    const collectionsTotal = options?.preLogin ? 1 : modules.length + 1;
    emitUniversalSyncStatus({
      phase: 'pulling',
      currentCollection: 'Deleted Tombstones',
      collectionsDone: 0,
      collectionsTotal,
      recordsRead: 0,
    });
    try {
      // 1. Tombstones first (union merge) — bounded by the strict
      // per-collection pull budget so this head read can never stall
      // the banner at "0/N".
      try {
        const tombstoneResult = await pullTombstoneRegistry();
        tombstonesChanged = tombstoneResult.changed;
        // A failed tombstone read is folded into the outcome below:
        // when every collection read also fails the pull reports
        // `unreachable`; a successful record read still counts.
        void tombstoneResult.ok;
      } catch {
        /* tombstone pull is best-effort — local registry still applies */
      }
      // Tombstone step settled — advance the banner past 0/N.
      emitUniversalSyncStatus({
        phase: 'pulling',
        currentCollection: modules[0]?.label,
        collectionsDone: 1,
        collectionsTotal,
        recordsRead,
      });

      // 2. Every ACTIVE collection (or just `staff` pre-login), each
      // read bounded by the strict per-collection timeout with an
      // automatic REST fallback.
      let nextIndex = 0;
      const worker = async () => {
        while (nextIndex < modules.length) {
          const mod = modules[nextIndex++];
          emitUniversalSyncStatus({
            phase: 'pulling',
            currentCollection: mod.label,
            collectionsDone: 1 + collectionsRead + collectionsFailed,
            collectionsTotal,
            recordsRead,
          });
          const collectionPath = collectionPathFor(mod);
          const docs = await listCollectionWithTimeout(collectionPath);
          // Failed read (null) → skip this collection entirely; local
          // data is untouched. An EMPTY successful read is handed to
          // mergeRemoteSnapshot, whose anti-wipe guard blocks it
          // whenever local data exists.
          if (docs === null) {
            collectionsFailed += 1;
          } else {
            collectionsRead += 1;
            recordsRead += docs.length;
            try {
              mergeRemoteSnapshot(mod, docs);
              // Record pulled hashes under the remote-suppression flag so
              // hydrated records are treated as already-synced.
              withRemoteSuppressed(() => recordPulledHashes(mod, docs));
            } catch (err) {
              reportSyncError(`Pull ${mod.key}`, err);
            }
          }
          // Advance progress after EVERY collection (success or
          // failure) so the banner can never sit at 0/N.
          emitUniversalSyncStatus({
            phase: 'pulling',
            currentCollection: mod.label,
            collectionsDone: 1 + collectionsRead + collectionsFailed,
            collectionsTotal,
            recordsRead,
          });
        }
      };
      await Promise.all(
        Array.from({ length: Math.min(PULL_CONCURRENCY, Math.max(1, modules.length)) }, () => worker()),
      );

      // 3. Converge tombstones: if this pull learned deletions from
      // another device, push the union back so every device converges.
      if (tombstonesChanged) {
        void pushTombstoneRegistry();
        try {
          window.dispatchEvent(new Event('munyaka:tombstones-updated'));
          window.dispatchEvent(new Event('munyaka:data-changed'));
        } catch {
          /* ignore */
        }
      }
    } catch {
      /* pull is best-effort — the next trigger retries */
    } finally {
      // Return to idle unless a flush round is actively pushing — the
      // banner then keeps showing "Syncing…" instead of flickering.
      emitUniversalSyncStatus({ phase: flushing ? 'syncing' : 'idle' });
      if (pullInFlight === run) pullInFlight = null;
      // Stamp the automatic-pull throttle clock (manual pulls also
      // refresh it — a manual pull just read everything, so an
      // automatic trigger seconds later would only re-read it).
      lastAutoPullAt = Date.now();
      // Persist the shared 5-minute cooldown timestamp so automatic
      // pulls stay blocked across page reloads (memoryLocalCache
      // clears on reload). Stamp when at least one collection actually
      // read — a fully failed/offline pull must not block the next
      // automatic retry for 5 minutes — OR when every collection
      // failed (quota exhausted): automatic triggers then fail
      // silently to offline mode instead of hammering the exhausted
      // quota (manual "Sync Now" still bypasses).
      if (collectionsRead > 0 || (collectionsFailed > 0 && collectionsRead === 0)) {
        try {
          recordPull();
        } catch {
          /* cooldown persistence is best-effort */
        }
      }
      if (!initialPullSettled) {
        initialPullSettled = true;
        try { initialPullResolve?.(); } catch { /* ignore */ }
      }
    }
    // Manual-pull outcome: `pulled` when at least one collection read
    // succeeded (partial failures are counted, never fatal); otherwise
    // the cloud was unreachable this round and local data is untouched.
    const status: PullFromFirestoreResult['status'] =
      collectionsRead > 0 ? 'pulled' : 'unreachable';
    return { status, collectionsRead, collectionsFailed, recordsRead, tombstonesChanged };
  })();

  pullInFlight = run;
  if (!initialPullPromise) {
    initialPullPromise = run.then(() => undefined);
  }
  return run;
}

/**
 * Gate for the local-to-cloud push path: resolves once the first pull
 * of this session has settled, or after a bounded timeout so a stalled
 * network can never wedge sync forever. `flushUniversalQueue` awaits
 * this before its first round — guaranteeing the startup/login pull
 * (which hydrates an empty local store from Firestore) always runs
 * BEFORE any local-to-cloud push.
 */
export async function awaitInitialPull(): Promise<void> {
  if (initialPullSettled) return;
  if (!initialPullPromise) return;
  try {
    await Promise.race([
      initialPullPromise,
      new Promise<void>((resolve) => setTimeout(resolve, INITIAL_PULL_GATE_TIMEOUT_MS)),
    ]);
  } catch {
    /* gate is best-effort */
  }
}

/**
 * Pull every shared collection from Firestore and merge newer cloud
 * records into localStorage (refreshing React state via the module
 * events). SDK server-fresh read first; REST fallback per collection
 * when the SDK stream stalls. No-op while offline or signed out.
 * Never throws.
 */
export async function pullCloudUpdatesViaRest(options?: { force?: boolean; manual?: boolean }): Promise<void> {
  if (typeof window === 'undefined') return;
  if (!syncActivated) return;
  if (typeof navigator !== 'undefined' && !navigator.onLine) return;
  if (restPullInFlight) return;
  const now = Date.now();
  // Manual refreshes (page Refresh buttons) bypass the gap; automatic
  // triggers coalesce. `force` alone no longer bypasses — it used to
  // let every focus/online burst and the 20s poll re-read everything.
  if (!options?.manual && lastRestPullAt > 0 && now - lastRestPullAt < REST_PULL_MIN_GAP_MS) return;

  restPullInFlight = true;
  lastRestPullAt = now;
  try {
    // Delegate to the canonical pull engine (tombstones-first, bounded
    // concurrency, hash recording) so every trigger — startup, login,
    // focus, online, the background poll, manual Sync — converges
    // through the exact same anti-wipe merge path. The engine applies
    // the automatic-pull throttle unless this is a manual refresh.
    await pullFromFirestore({ force: options?.force, manual: options?.manual });
  } catch {
    /* pull is best-effort — the next poll retries */
  } finally {
    restPullInFlight = false;
  }
}

/** Start the slow background REST safety poll (idempotent). */
function startRestPoll(): void {
  if (restPollTimer) return;
  restPollTimer = setInterval(() => {
    if (syncActivated && navigator.onLine) {
      void pullCloudUpdatesViaRest();
    }
  }, REST_POLL_INTERVAL_MS);
}

/** Stop the background REST poll (logout). */
function stopRestPoll(): void {
  if (restPollTimer) {
    clearInterval(restPollTimer);
    restPollTimer = null;
  }
}

// ─── Reconnect / focus flushing + pulling ───────────────────────────────────

let reconnectHandlersInstalled = false;
let reconnectDebounceTimer: ReturnType<typeof setTimeout> | null = null;

function installReconnectHandlers(): void {
  // Idempotent: `startUniversalSync()` (boot) and
  // `ensureUniversalSyncStarted()` (every login path) both call this —
  // without the guard each call stacked another set of online/focus/
  // visibility listeners, multiplying full pulls on every reconnect.
  if (reconnectHandlersInstalled || typeof window === 'undefined') return;
  reconnectHandlersInstalled = true;
  const flushAndPull = () => {
    if (!navigator.onLine) return;
    // Debounce bursts (flaky Wi-Fi/mobile fires online+focus+visible
    // together, repeatedly): collapse to ONE pull+flush a few seconds
    // after the last trigger. The pull engine's automatic throttle is
    // the second line of defence.
    if (reconnectDebounceTimer) clearTimeout(reconnectDebounceTimer);
    reconnectDebounceTimer = setTimeout(() => {
      reconnectDebounceTimer = null;
      if (!navigator.onLine) return;
      // Pull FIRST (anti-wipe: hydrate newer cloud records before any
      // local-to-cloud push), then flush anything still queued locally
      // so this device converges in both directions on every reconnect.
      void pullFromFirestore().then(() => flushUniversalQueue());
    }, RECONNECT_DEBOUNCE_MS);
  };
  window.addEventListener('online', flushAndPull);
  window.addEventListener('focus', flushAndPull);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') flushAndPull();
  });
  window.addEventListener('offline', () => {
    try {
      setSyncState({ state: 'offline', errorMessage: null });
    } catch {
      /* ignore */
    }
  });
}

// ─── Public lifecycle ───────────────────────────────────────────────────────

/**
 * Install the storage interceptor at app boot (idempotent). This only
 * *queues* writes — it does NOT attach listeners, flush the queue, or
 * show toasts. Background sync starts only after authentication via
 * `ensureUniversalSyncStarted()`, so the public Cover Page never shows
 * sync errors or runs retries before sign-in.
 */
export function startUniversalSync(): void {
  if (typeof window === 'undefined') return;
  installStorageInterceptor();
  installReconnectHandlers();
  // One-time migration: purge legacy per-field `settings/*` queue items
  // (e.g. stuck `settings/updated_at` / `settings/logoUrl`) superseded by
  // the single `settings/general` document.
  purgeLegacySettingsQueueItems();
  // Reflect the persisted queue in the top-bar counter immediately.
  try {
    setSyncState({ queuedCount: readQueue().length });
  } catch {
    /* ignore */
  }
  // STARTUP CLOUD PULL (post-update / fresh-install hydration): pull
  // every collection from Firestore BEFORE any local-to-cloud push can
  // run. The flush gate (`awaitInitialPull`) holds the first push until
  // this settles, so an empty local store hydrates from the cloud
  // instead of wiping it. Runs pre-authentication (the app's anonymous
  // Firebase session satisfies the rules). Session-once: if the
  // post-login activation already hydrated this session, this boot
  // pull is skipped (and vice versa) — see `hasPulledSessionRef`.
  if (hasPulledSessionRef) return;
  hasPulledSessionRef = true;
  // Strict 5-minute cooldown across reloads: if a sync completed
  // within the last 5 minutes (persisted timestamp), skip the boot
  // re-read entirely — localStorage already holds that data. Manual
  // "Sync Now" remains available for an immediate fresh pull.
  try {
    const lastPullAt = getLastPullTimestamp();
    if (lastPullAt > 0 && Date.now() - lastPullAt < SESSION_HYDRATION_COOLDOWN_MS) {
      return;
    }
  } catch {
    /* cooldown check is best-effort — fall through to the pull */
  }
  void (async () => {
    try {
      await waitForFirebaseAuth(AUTH_WAIT_TIMEOUT_MS);
      await pullFromFirestore();
    } catch {
      /* startup pull is best-effort — login/reconnect pulls retry */
    }
  })();
}

/**
 * Activate background sync after authentication succeeds (login or a
 * restored session). Marks sync active and flushes anything queued
 * while signed out. Idempotent.
 */
let tombstonePushListenerInstalled = false;

/**
 * Push the tombstone registry whenever a local deletion records new
 * tombstones (`munyaka:tombstones-updated`, fired by `deleteEntity`),
 * so deletions propagate to every device's next pull. Debounced and
 * best-effort; installed once at activation.
 */
function installTombstonePushListener(): void {
  if (tombstonePushListenerInstalled || typeof window === 'undefined') return;
  tombstonePushListenerInstalled = true;
  let timer: ReturnType<typeof setTimeout> | null = null;
  window.addEventListener('munyaka:tombstones-updated', () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      void pushTombstoneRegistry();
    }, 800);
  });
}

export function ensureUniversalSyncStarted(): void {
  if (typeof window === 'undefined') return;
  installStorageInterceptor();
  installReconnectHandlers();
  // One-time migration (idempotent): purge legacy per-field `settings/*`
  // queue items superseded by the single `settings/general` document.
  purgeLegacySettingsQueueItems();
  startUniversalSyncListeners();
  installTombstonePushListener();
  if (!syncActivated) {
    syncActivated = true;
    // POST-LOGIN CLOUD PULL: hydrate from Firestore immediately after
    // staff/admin login (and on restored sessions), BEFORE the queued
    // local writes flush — the flush gate holds pushes until this
    // settles. Session-once: the boot pull in `startUniversalSync`
    // usually already hydrated this session, so this is skipped then
    // (the automatic throttle in `pullFromFirestore` is the second
    // guard). Then keep the slow background safety poll running.
    if (!hasPulledSessionRef) {
      hasPulledSessionRef = true;
      // Strict 5-minute cooldown across reloads/logins: a sync within
      // the last 5 minutes (persisted timestamp) blocks the post-login
      // full re-read — localStorage already holds that data. The
      // queued local writes still flush below.
      let withinCooldown = false;
      try {
        const lastPullAt = getLastPullTimestamp();
        withinCooldown =
          lastPullAt > 0 && Date.now() - lastPullAt < SESSION_HYDRATION_COOLDOWN_MS;
      } catch {
        /* cooldown check is best-effort */
      }
      if (withinCooldown) {
        scheduleFlush(600);
      } else {
        void pullFromFirestore().then(() => {
          // Flush anything queued from a previous session / while signed out.
          scheduleFlush(600);
        });
      }
    } else {
      // Already hydrated this session — just flush the backlog.
      scheduleFlush(600);
    }
    startRestPoll();
  }
}

/**
 * Deactivate background sync on logout: queued writes stop flushing
 * (they remain persisted and flush on next login). The storage
 * interceptor stays installed so writes keep queueing.
 */
export function deactivateUniversalSync(): void {
  syncActivated = false;
  stopUniversalSyncListeners();
  stopRestPoll();
  // Next login is a new session: allow one fresh automatic hydration
  // (and clear the throttle clocks so it is not skipped as a burst).
  hasPulledSessionRef = false;
  lastAutoPullAt = 0;
  lastPreLoginPullAt = 0;
}

/**
 * Manual "Sync now" used by the top-bar Sync button: pull FIRST
 * (hydrate newer cloud records, tombstones-first), then push the
 * local delta queue — so a manual sync converges in both directions
 * and can never wipe cloud data with a stale local store.
 */
export async function syncNowUniversal(): Promise<{ successCount: number; failedCount: number }> {
  await pullFromFirestore({ manual: true });
  return flushUniversalQueue();
}

export function getUniversalSyncQueueLength(): number {
  return getUniversalQueueLength();
}

export function getLastUniversalSyncError(): { context: string; code: string; at: string } | null {
  try {
    const raw = localStorage.getItem(LAST_ERROR_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}
