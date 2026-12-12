/**
 * fullBackup.ts — Complete school-data backup export / import.
 *
 * A full backup captures EVERY active app store, not just the handful of
 * keys in `STORAGE_KEYS`:
 *
 *   • the standalone learners master collection (`munyaka_learners_directory`
 *     and its aliases — stored separately from fees/attendance),
 *   • staff check-ins / staff attendance (`munyaka_staff_attendance`,
 *     `munyaka_teacher_checkins`, `munyaka_staff_checkins`, per-person
 *     `munyaka_staff_attendance_<id>` histories, per-day
 *     `munyaka_master_staff_register_<date>` registers and granular
 *     `munyaka_checkin_<date>_<slug>` mirrors),
 *   • `munyaka_central_db` (and `munyaka_master_state`),
 *   • `deletedTombstones` — the unified registry
 *     (`munyaka_deleted_tombstones_v1`) plus the legacy staff tombstones
 *     (`deletedStaffTombstones`) and learner deleted ids
 *     (`deleted_learner_ids`), so deleted records can never resurrect
 *     after a restore,
 *   • sync metadata — `lastSyncedHashes`
 *     (`munyaka_last_synced_hashes_v1`), the dirty queue
 *     (`munyaka_dirty_queue_v1`), purged staff tombstones, the pending
 *     outbox (`munyaka_pending_sync`) and the sync queue
 *     (`munyaka_sync_queue`),
 *   • alongside the long-standing collections: `munyaka_staff`,
 *     `munyaka_system_settings`, `munyaka_system_settings_v3`,
 *     `munyaka_fees_records`, `munyaka_transactions`,
 *     `munyaka_learning_areas`, `munyaka_grades`, `munyaka_exam_types`,
 *     `munyaka_assessment_scores`, `munyaka_assessment_results`,
 *     `munyaka_attendance_records`, `munyaka_library_books`,
 *     `munyaka_ict_assets` and `munyaka_subscriptions`.
 *
 * On top of the curated list, every other `munyaka_*` / `school_*` key
 * present in localStorage is swept in automatically (except rolling
 * pre-operation snapshots, backup indexes and device-local session
 * state), so newly added stores are captured without code changes.
 *
 * File format (v2):
 *   {
 *     "manifest": { ... record counts per collection ... },
 *     "data":     { "<storageKey>": <parsed value>, ... },
 *     "deletedTombstones": { ... }   // convenience mirror of the registry
 *   }
 *
 * The manifest states plainly that a backup exports SCHOOL DATA, not
 * application source code.
 *
 * Import accepts the v2 format, the legacy flat format produced by the
 * old `exportAllData()` (a bare `{ "<storageKey>": value }` map), the
 * double-encoded string the old Settings handler produced, and the
 * named-field format of `UnifiedDataService` (mapped back to storage
 * keys). Anti-wipe guards are preserved: an empty incoming payload
 * never overwrites non-empty local data for protected keys, tombstones
 * are MERGED (never replaced by a smaller set), and a pre-operation
 * snapshot is taken before any restore.
 *
 * This module is intentionally dependency-light (only the tombstone
 * registry + case normalization) so it can be used from the storage
 * layer, the unified data layer and React screens without cycles.
 */

import {
  DELETED_TOMBSTONES_KEY,
  LEGACY_DELETED_LEARNER_IDS_KEY,
  readDeletedTombstones,
  type DeletedTombstones,
} from '@/utils/deletedTombstones';
import { DELETED_STAFF_TOMBSTONES_KEY } from '@/utils/staffTombstones';
import { normalizeKey } from '@/utils/caseNormalize';
import { takePreOperationSnapshot } from '@/utils/dataBackup';

/** Bump when the envelope shape changes. v1 = legacy flat key→value map. */
export const FULL_BACKUP_FORMAT_VERSION = 2;
export const FULL_BACKUP_KIND = 'munyaka-school-data-backup';

/** localStorage keys that hold sync metadata (delta-sync fingerprints etc.). */
export const SYNC_METADATA_KEYS = [
  'munyaka_last_synced_hashes_v1', // lastSyncedHashes
  'munyaka_dirty_queue_v1',
  'munyaka_purged_staff_tombstones_v1',
  'munyaka_pending_sync',
  'munyaka_sync_queue',
  'munyaka_last_sync',
] as const;

/** Tombstone stores that must travel with every backup. */
export const TOMBSTONE_BACKUP_KEYS = [
  DELETED_TOMBSTONES_KEY, // munyaka_deleted_tombstones_v1 (deletedTombstones)
  DELETED_STAFF_TOMBSTONES_KEY, // deletedStaffTombstones (legacy staff)
  LEGACY_DELETED_LEARNER_IDS_KEY, // deleted_learner_ids (legacy learners)
] as const;

/**
 * Curated collections that are ALWAYS exported when present — including
 * the ones the old exporter missed (standalone learners master, staff
 * registry/check-ins, central DB, assessment results, transferred
 * archive, tombstones and sync metadata).
 */
export const FULL_BACKUP_CORE_KEYS: readonly string[] = [
  // ── Learners master collection (standalone, separate from fees/attendance)
  'munyaka_learners_directory',
  'munyaka_app_learners_v1',
  'munyaka_learners',
  'munyaka_learners_v2',
  'munyaka_learners_db',
  'munyaka_master_learner_list',
  'munyaka_master_learners',
  'school_learners_data',
  'munyaka_students',
  'munyaka_transferred_archive',
  'munyaka_transferred_learners',
  // ── Staff master + registry
  'munyaka_staff',
  'munyaka_staff_registry',
  'munyaka_staff_directory',
  'munyaka_staff_db',
  'munyaka_staff_v2',
  'munyaka_staff_master',
  'munyaka_staff_master_v2',
  'munyaka_master_staff_list',
  'munyaka_staff_prereg',
  'munyaka_user_accounts',
  'munyaka_users',
  // ── Staff check-ins / staff attendance (unified + legacy + per-person/day)
  'munyaka_staff_attendance',
  'munyaka_teacher_checkins',
  'munyaka_staff_checkins',
  'munyaka_teacher_attendance',
  'munyaka_checkins',
  // ── Central DB / master state
  'munyaka_central_db',
  'munyaka_master_state',
  // ── Settings
  'munyaka_system_settings',
  'munyaka_system_settings_v3',
  'school_profile',
  'munyaka_school_profile',
  'munyaka_billing_settings',
  // ── Fees & transactions
  'munyaka_fees_records',
  'munyaka_transactions',
  'munyaka_fee_structures',
  'munyaka_student_fees',
  'munyaka_fee_payments_db',
  // ── Curriculum structure
  'munyaka_learning_areas',
  'munyaka_flat_learning_areas_v2',
  'munyaka_cbc_learning_area_clusters',
  'munyaka_grades',
  'configured_streams',
  'munyaka_exam_types',
  // ── Assessments & marks
  'munyaka_assessment_scores',
  'munyaka_assessment_results',
  'munyaka_marks_records',
  'munyaka_marks',
  'marked_student_submissions',
  'all_set_exams',
  'munyaka_completed_assessments',
  'munyaka_report_cards',
  // ── Attendance (learners)
  'munyaka_attendance_records',
  'munyaka_attendance',
  'daily_roll_call',
  'school_attendance_logs',
  // ── Library / ICT / inventory
  'munyaka_library_books',
  'munyaka_library_inventory',
  'munyaka_library_circulation',
  'munyaka_ict_assets',
  'munyaka_ict_logs',
  'munyaka_science_lab_inventory',
  'munyaka_store',
  'munyaka_inventory',
  // ── Comms, timetable, misc school data
  'munyaka_notices',
  'munyaka_notices_v2',
  'munyaka_communications',
  'munyaka_events',
  'munyaka_events_v2',
  'school-timetable-data',
  'school-timetable-grades',
  'munyaka_timetable',
  'munyaka_promotions',
  'promotion_history',
  'munyaka_portfolio_artifacts',
  'munyaka_term_locks',
  'munyaka_academic_calendar',
  'school_academic_settings',
  // ── Subscriptions / licensing
  'munyaka_subscriptions',
  // ── Tombstones (deletedTombstones + legacy folds)
  ...TOMBSTONE_BACKUP_KEYS,
  // ── Sync metadata (lastSyncedHashes, dirty queue, outboxes)
  ...SYNC_METADATA_KEYS,
];

/** Dynamic key families swept in automatically (per-person / per-day stores). */
const DYNAMIC_BACKUP_PREFIXES: readonly string[] = [
  'munyaka_staff_attendance_', // per-person check-in history
  'munyaka_master_staff_register_', // per-day master staff register
  'munyaka_checkin_', // granular per-day check-in mirrors
];

/**
 * Keys deliberately excluded from a full backup: rolling pre-operation
 * snapshots + their indexes (device-local safety copies, potentially
 * huge), and device-local session/presence state that must never be
 * restored onto another device.
 */
const BACKUP_EXCLUDED_PREFIXES: readonly string[] = [
  'munyaka_backup_', // munyaka_backup_<key>_<ts> snapshots
  'munyaka_backup_index_', // snapshot indexes
];

const BACKUP_EXCLUDED_KEYS: ReadonlySet<string> = new Set([
  'munyaka_device_id',
  'munyaka_session',
  'munyaka_active_session',
  'munyaka_presence',
  'munyaka_heartbeat',
  'munyaka_sync_queue_cleared',
]);

/** Human-readable labels for the manifest / UI summary. */
const COLLECTION_LABELS: Record<string, string> = {
  munyaka_learners_directory: 'Learners (master directory)',
  munyaka_app_learners_v1: 'Learners (app store v1)',
  munyaka_learners: 'Learners (legacy store)',
  munyaka_learners_v2: 'Learners (store v2)',
  munyaka_learners_db: 'Learners (db store)',
  munyaka_master_learner_list: 'Learners (master list)',
  munyaka_master_learners: 'Learners (master)',
  school_learners_data: 'Learners (school data)',
  munyaka_students: 'Learners (students store)',
  munyaka_transferred_archive: 'Transferred learners archive',
  munyaka_transferred_learners: 'Transferred learners',
  munyaka_staff: 'Staff',
  munyaka_staff_registry: 'Staff registry',
  munyaka_staff_directory: 'Staff directory',
  munyaka_staff_db: 'Staff (db store)',
  munyaka_staff_v2: 'Staff (store v2)',
  munyaka_staff_master: 'Staff master',
  munyaka_staff_master_v2: 'Staff master v2',
  munyaka_master_staff_list: 'Staff master list',
  munyaka_staff_prereg: 'Staff pre-registrations',
  munyaka_user_accounts: 'User accounts',
  munyaka_users: 'Users',
  munyaka_staff_attendance: 'Staff attendance (unified)',
  munyaka_teacher_checkins: 'Teacher check-ins',
  munyaka_staff_checkins: 'Staff check-ins',
  munyaka_teacher_attendance: 'Teacher attendance',
  munyaka_checkins: 'Check-ins',
  munyaka_central_db: 'Central DB (munyaka_central_db)',
  munyaka_master_state: 'Master state',
  munyaka_system_settings: 'System settings',
  munyaka_system_settings_v3: 'System settings v3',
  school_profile: 'School profile',
  munyaka_school_profile: 'School profile (munyaka)',
  munyaka_billing_settings: 'Billing settings',
  munyaka_fees_records: 'Fee records',
  munyaka_transactions: 'Transactions',
  munyaka_fee_structures: 'Fee structures',
  munyaka_student_fees: 'Student fees',
  munyaka_fee_payments_db: 'Fee payments',
  munyaka_learning_areas: 'Learning areas',
  munyaka_flat_learning_areas_v2: 'Learning areas (flat v2)',
  munyaka_cbc_learning_area_clusters: 'Learning area clusters',
  munyaka_grades: 'Grades',
  configured_streams: 'Streams',
  munyaka_exam_types: 'Exam types',
  munyaka_assessment_scores: 'Assessment scores',
  munyaka_assessment_results: 'Assessment results',
  munyaka_marks_records: 'Marks records',
  munyaka_marks: 'Marks',
  marked_student_submissions: 'Marked submissions',
  all_set_exams: 'Set exams',
  munyaka_completed_assessments: 'Completed assessments',
  munyaka_report_cards: 'Report cards',
  munyaka_attendance_records: 'Attendance records',
  munyaka_attendance: 'Attendance',
  daily_roll_call: 'Daily roll call',
  school_attendance_logs: 'Attendance logs',
  munyaka_library_books: 'Library books',
  munyaka_library_inventory: 'Library inventory',
  munyaka_library_circulation: 'Library circulation',
  munyaka_ict_assets: 'ICT assets',
  munyaka_ict_logs: 'ICT logs',
  munyaka_science_lab_inventory: 'Science lab inventory',
  munyaka_store: 'Store',
  munyaka_inventory: 'Inventory',
  munyaka_notices: 'Notices',
  munyaka_notices_v2: 'Notices v2',
  munyaka_communications: 'Communications',
  munyaka_events: 'Events',
  munyaka_events_v2: 'Events v2',
  'school-timetable-data': 'Timetable',
  'school-timetable-grades': 'Timetable grades',
  munyaka_timetable: 'Timetable (munyaka)',
  munyaka_promotions: 'Promotions',
  promotion_history: 'Promotion history',
  munyaka_portfolio_artifacts: 'Portfolio artifacts',
  munyaka_term_locks: 'Term locks',
  munyaka_academic_calendar: 'Academic calendar',
  school_academic_settings: 'Academic settings',
  munyaka_subscriptions: 'Subscriptions',
  [DELETED_TOMBSTONES_KEY]: 'Deleted tombstones (deletedTombstones)',
  [DELETED_STAFF_TOMBSTONES_KEY]: 'Deleted staff tombstones',
  [LEGACY_DELETED_LEARNER_IDS_KEY]: 'Deleted learner ids (legacy)',
  munyaka_last_synced_hashes_v1: 'Sync metadata — lastSyncedHashes',
  munyaka_dirty_queue_v1: 'Sync metadata — dirty queue',
  munyaka_purged_staff_tombstones_v1: 'Sync metadata — purged tombstones',
  munyaka_pending_sync: 'Sync metadata — pending outbox',
  munyaka_sync_queue: 'Sync metadata — sync queue',
  munyaka_last_sync: 'Sync metadata — last sync',
};

export function backupCollectionLabel(key: string): string {
  if (COLLECTION_LABELS[key]) return COLLECTION_LABELS[key];
  if (key.startsWith('munyaka_staff_attendance_')) return 'Staff check-in history (per person)';
  if (key.startsWith('munyaka_master_staff_register_')) return 'Staff attendance register (per day)';
  if (key.startsWith('munyaka_checkin_')) return 'Staff check-in (per day)';
  return key;
}

/** Record count for one stored value (array length / object key count / 1). */
export function countBackupRecords(value: unknown): number {
  if (value === null || value === undefined) return 0;
  if (Array.isArray(value)) return value.length;
  if (typeof value === 'object') return Object.keys(value as Record<string, unknown>).length;
  return 1;
}

export interface BackupCollectionSummary {
  key: string;
  label: string;
  /** Records in this collection (array length, object key count, or 1). */
  recordCount: number;
  /** Serialized size in bytes (approx. UTF-16 length × 2 is avoided; chars used). */
  sizeChars: number;
}

export interface FullBackupManifest {
  kind: typeof FULL_BACKUP_KIND;
  formatVersion: number;
  exportedAt: string;
  /** Plain-language statement of what the file contains. */
  contentsNote: string;
  /** Total number of collections (storage keys) included. */
  collectionCount: number;
  /** Total records across every collection. */
  totalRecords: number;
  /** Per-collection record counts. */
  collections: BackupCollectionSummary[];
  /** Sync-metadata keys included (lastSyncedHashes, dirty queue, outboxes…). */
  syncMetadataKeys: string[];
  /** Tombstone stores included (deletedTombstones + legacy folds). */
  tombstoneKeys: string[];
  /** True when the standalone learners master collection was captured. */
  includesLearnersMaster: boolean;
  /** True when staff check-ins / staff attendance were captured. */
  includesStaffCheckIns: boolean;
  /** True when munyaka_central_db was captured. */
  includesCentralDb: boolean;
}

export interface FullBackupFile {
  manifest: FullBackupManifest;
  data: Record<string, unknown>;
  /** Convenience mirror of the unified tombstone registry. */
  deletedTombstones: DeletedTombstones;
}

export interface FullBackupImportResult {
  success: boolean;
  keysRestored: string[];
  errors: string[];
  /** Manifest of the imported file (v2 backups only). */
  manifest?: FullBackupManifest;
  /** Detected source format: 'v2' | 'legacy-flat' | 'unified-named'. */
  sourceFormat?: 'v2' | 'legacy-flat' | 'unified-named';
  /** Keys skipped by the anti-wipe guard (empty incoming vs non-empty local). */
  skippedEmptyKeys: string[];
}

function isBackupExcludedKey(key: string): boolean {
  if (BACKUP_EXCLUDED_KEYS.has(key)) return true;
  return BACKUP_EXCLUDED_PREFIXES.some((p) => key.startsWith(p));
}

function isDynamicBackupKey(key: string): boolean {
  return DYNAMIC_BACKUP_PREFIXES.some((p) => key.startsWith(p));
}

/** Every localStorage key that belongs in a full backup, right now. */
export function collectFullBackupKeys(): string[] {
  const keys = new Set<string>();
  for (const key of FULL_BACKUP_CORE_KEYS) keys.add(key);

  // Sweep: every other munyaka_* / school_* store currently present, plus
  // the dynamic per-person/per-day staff-attendance families.
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key) continue;
      if (isBackupExcludedKey(key)) continue;
      if (
        key.startsWith('munyaka_') ||
        key.startsWith('munyaka:') ||
        key.startsWith('school_') ||
        key.startsWith('school-') ||
        isDynamicBackupKey(key)
      ) {
        keys.add(key);
      }
    }
  } catch {
    /* localStorage unavailable — curated keys still apply */
  }

  return Array.from(keys).filter((k) => !isBackupExcludedKey(k));
}

function readStoredValue(key: string): { present: boolean; value: unknown } {
  try {
    const raw = localStorage.getItem(key);
    if (raw === null) return { present: false, value: undefined };
    try {
      return { present: true, value: JSON.parse(raw) };
    } catch {
      return { present: true, value: raw };
    }
  } catch {
    return { present: false, value: undefined };
  }
}

/**
 * Build a complete full-backup object (manifest + data + tombstones).
 * Pure read — never mutates local storage.
 */
export function buildFullBackup(): FullBackupFile {
  const data: Record<string, unknown> = {};
  const collections: BackupCollectionSummary[] = [];
  let totalRecords = 0;

  for (const key of collectFullBackupKeys()) {
    const { present, value } = readStoredValue(key);
    if (!present) continue;
    data[key] = value;
    const recordCount = countBackupRecords(value);
    totalRecords += recordCount;
    let sizeChars = 0;
    try {
      sizeChars = JSON.stringify(value)?.length ?? 0;
    } catch {
      sizeChars = 0;
    }
    collections.push({ key, label: backupCollectionLabel(key), recordCount, sizeChars });
  }

  collections.sort((a, b) => a.label.localeCompare(b.label));

  const hasKey = (k: string) => Object.prototype.hasOwnProperty.call(data, k);
  const includesStaffCheckIns =
    hasKey('munyaka_staff_attendance') ||
    hasKey('munyaka_teacher_checkins') ||
    hasKey('munyaka_staff_checkins') ||
    Object.keys(data).some(
      (k) =>
        k.startsWith('munyaka_staff_attendance_') ||
        k.startsWith('munyaka_master_staff_register_') ||
        k.startsWith('munyaka_checkin_'),
    );

  const manifest: FullBackupManifest = {
    kind: FULL_BACKUP_KIND,
    formatVersion: FULL_BACKUP_FORMAT_VERSION,
    exportedAt: new Date().toISOString(),
    contentsNote:
      'This backup exports SCHOOL DATA only (learners, staff, fees, attendance, ' +
      'assessments, settings, central DB, tombstones and sync metadata) — it does ' +
      'not contain application source code.',
    collectionCount: collections.length,
    totalRecords,
    collections,
    syncMetadataKeys: SYNC_METADATA_KEYS.filter((k) => hasKey(k)),
    tombstoneKeys: TOMBSTONE_BACKUP_KEYS.filter((k) => hasKey(k)),
    includesLearnersMaster: hasKey('munyaka_learners_directory'),
    includesStaffCheckIns,
    includesCentralDb: hasKey('munyaka_central_db'),
  };

  return { manifest, data, deletedTombstones: readDeletedTombstones() };
}

/** Serialize a full backup to a JSON string (the downloadable file body). */
export function serializeFullBackup(): string {
  return JSON.stringify(buildFullBackup(), null, 2);
}

/** Build + download a full backup file (`munyaka_system_backup_<date>.json`). */
export function downloadFullBackup(): FullBackupManifest {
  const backup = buildFullBackup();
  const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `munyaka_system_backup_${new Date().toISOString().slice(0, 10)}.json`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
  return backup.manifest;
}

/** Lightweight manifest of what a full backup would contain right now (for UI). */
export function getFullBackupManifestPreview(): FullBackupManifest {
  return buildFullBackup().manifest;
}

// ─── Import ─────────────────────────────────────────────────────────────────

/** Named-field → storage-key map for the UnifiedDataService backup format. */
const UNIFIED_NAMED_FIELD_KEYS: Record<string, string> = {
  students: 'school_learners_data',
  staff: 'munyaka_staff',
  staffPrereg: 'munyaka_staff_prereg',
  fees: 'munyaka_fees_records',
  feeStructures: 'munyaka_fee_structures',
  transactions: 'munyaka_transactions',
  attendance: 'munyaka_attendance_records',
  grades: 'munyaka_grades',
  examTypes: 'munyaka_exam_types',
  learningAreas: 'munyaka_learning_areas',
  assessmentScores: 'munyaka_assessment_scores',
  libraryBooks: 'munyaka_library_books',
  ictAssets: 'munyaka_ict_assets',
  notices: 'munyaka_notices',
  userSettings: 'munyaka_system_settings_v3',
  subscriptions: 'munyaka_subscriptions',
  billingSettings: 'munyaka_billing_settings',
  marks: 'munyaka_marks_records',
  timetable: 'school-timetable-data',
  termLocks: 'munyaka_term_locks',
  syncQueue: 'munyaka_sync_queue',
};

function isEmptyBackupValue(value: unknown): boolean {
  if (value === null || value === undefined) return true;
  if (Array.isArray(value)) return value.length === 0;
  if (typeof value === 'object') return Object.keys(value as Record<string, unknown>).length === 0;
  if (typeof value === 'string') return value.trim() === '';
  return false;
}

function hasNonEmptyLocalValue(key: string): boolean {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return false;
    try {
      return !isEmptyBackupValue(JSON.parse(raw));
    } catch {
      return raw.trim() !== '';
    }
  } catch {
    return false;
  }
}

/**
 * Merge an incoming tombstone registry into the local one. Tombstones are
 * append-only: the union is kept (newest deletedAt wins per id) so a
 * restore can never resurrect a record deleted on either device.
 */
function mergeTombstoneRegistry(incoming: unknown): void {
  if (!incoming || typeof incoming !== 'object' || Array.isArray(incoming)) return;
  const merged: DeletedTombstones = readDeletedTombstones();
  for (const [collection, map] of Object.entries(incoming as Record<string, unknown>)) {
    if (!map || typeof map !== 'object' || Array.isArray(map)) continue;
    const bucket = merged[collection] || (merged[collection] = {});
    for (const [rawId, at] of Object.entries(map as Record<string, unknown>)) {
      const cid = normalizeKey(rawId);
      if (!cid) continue;
      const atStr = typeof at === 'string' && at ? at : new Date().toISOString();
      const existing = bucket[cid];
      if (!existing || atStr > existing) bucket[cid] = atStr;
    }
    if (Object.keys(bucket).length === 0) delete merged[collection];
  }
  try {
    localStorage.setItem(DELETED_TOMBSTONES_KEY, JSON.stringify(merged));
  } catch {
    /* quota — best effort; legacy tombstone keys still restore below */
  }
}

/**
 * Parse + restore a backup file of any supported format:
 *   • v2 envelope `{ manifest, data, deletedTombstones }` (current)
 *   • legacy flat `{ "<storageKey>": value }` (old exportAllData output,
 *     including the double-encoded string the old Settings handler wrote)
 *   • UnifiedDataService named fields (`{ students, staff, fees, … }`)
 *
 * Anti-wipe guards: a pre-operation snapshot is taken first; empty
 * incoming values never overwrite non-empty local data for protected
 * keys; tombstones are merged, never shrunk.
 */
export function parseAndImportFullBackup(jsonStr: string): FullBackupImportResult {
  const result: FullBackupImportResult = {
    success: false,
    keysRestored: [],
    errors: [],
    skippedEmptyKeys: [],
  };

  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonStr);
  } catch (err) {
    result.errors.push(`Failed to parse JSON backup: ${err instanceof Error ? err.message : String(err)}`);
    return result;
  }

  // Unwrap the double-encoded string produced by the old Settings handler
  // (JSON.stringify(exportAllData()) where exportAllData already returned
  // a string) — possibly nested more than once.
  let guard = 0;
  while (typeof parsed === 'string' && guard < 3) {
    try {
      parsed = JSON.parse(parsed);
    } catch {
      break;
    }
    guard++;
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    result.errors.push('Invalid backup format: root must be a JSON object.');
    return result;
  }

  const root = parsed as Record<string, unknown>;
  const entries: Array<[string, unknown]> = [];
  let tombstoneRegistry: unknown = root['deletedTombstones'];

  if (
    root['data'] &&
    typeof root['data'] === 'object' &&
    !Array.isArray(root['data']) &&
    (root['manifest'] !== undefined || root['kind'] !== undefined)
  ) {
    // ── v2 envelope ──────────────────────────────────────────────────
    result.sourceFormat = 'v2';
    const manifest = root['manifest'] as FullBackupManifest | undefined;
    if (manifest && typeof manifest === 'object') result.manifest = manifest;
    for (const [k, v] of Object.entries(root['data'] as Record<string, unknown>)) {
      entries.push([k, v]);
    }
    if (tombstoneRegistry === undefined) {
      tombstoneRegistry = (root['data'] as Record<string, unknown>)[DELETED_TOMBSTONES_KEY];
    }
  } else if (
    Object.keys(UNIFIED_NAMED_FIELD_KEYS).some((f) => f in root) &&
    !Object.keys(root).some((k) => k.startsWith('munyaka_') || k.startsWith('school_'))
  ) {
    // ── UnifiedDataService named-field format ────────────────────────
    result.sourceFormat = 'unified-named';
    for (const [field, key] of Object.entries(UNIFIED_NAMED_FIELD_KEYS)) {
      if (field in root && root[field] !== undefined) entries.push([key, root[field]]);
    }
  } else {
    // ── Legacy flat key→value map ────────────────────────────────────
    result.sourceFormat = 'legacy-flat';
    for (const [k, v] of Object.entries(root)) {
      if (k === 'manifest' || k === 'data') continue;
      entries.push([k, v]);
    }
  }

  if (entries.length === 0) {
    result.errors.push('Backup file contains no restorable data collections.');
    return result;
  }

  // Safety snapshot before any destructive restore (best effort).
  try {
    takePreOperationSnapshot({ force: true });
  } catch {
    /* snapshots are a safety net, never a blocker */
  }

  // Merge tombstones FIRST so restored collections are filtered against
  // the union of local + incoming deletions by every read path.
  mergeTombstoneRegistry(tombstoneRegistry);

  for (const [key, value] of entries) {
    if (isBackupExcludedKey(key)) continue;
    try {
      // Anti-wipe guard: never replace non-empty local data with an
      // empty incoming payload (mirrors persistentStore's guard).
      if (isEmptyBackupValue(value) && hasNonEmptyLocalValue(key)) {
        result.skippedEmptyKeys.push(key);
        continue;
      }
      // Tombstone registry: already merged above — write the merged
      // registry back so the restored key reflects the union.
      if (key === DELETED_TOMBSTONES_KEY) {
        localStorage.setItem(key, JSON.stringify(readDeletedTombstones()));
        result.keysRestored.push(key);
        continue;
      }
      localStorage.setItem(key, typeof value === 'string' ? value : JSON.stringify(value));
      result.keysRestored.push(key);
    } catch (err) {
      result.errors.push(
        `Failed to restore ${key}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  result.success = result.keysRestored.length > 0 && result.errors.length === 0;
  if (result.keysRestored.length > 0) {
    try {
      window.dispatchEvent(new CustomEvent('munyaka:data-changed'));
    } catch {
      /* no-op outside the browser */
    }
  }
  return result;
}
