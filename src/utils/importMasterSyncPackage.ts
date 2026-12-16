import { showSuccess, showError } from '@/utils/toast';
import { upsertLearnerIntoList, dedupeLearnersByIdentity } from '@/utils/learnerIdentity';
import { normalizeKey } from '@/utils/caseNormalize';
import { fingerprintPayload, recordSyncedHash, readLastSyncedHashes } from '@/services/incrementalSyncEngine';
import { normalizeStaffList } from '@/utils/staffCanonicalUtils';
import {
  isLibraryRecordTombstoned,
  isLibraryInventoryRecord,
} from '@/utils/deletedTombstones';

export interface MasterImportResult {
  success: boolean;
  message: string;
  updatedKeys: string[];
  /** Learners created / updated by the import (0 when none). */
  learnersCreated?: number;
  learnersUpdated?: number;
  /** Records skipped because they are tombstoned (deleted). */
  tombstonedSkipped?: number;
  /** Session keys present in the file but never restored. */
  keysSkippedExcluded?: string[];
}

/** Canonical tombstone registry key (see utils/storage.ts). */
const TOMBSTONES_KEY = 'munyaka_deleted_tombstones_v1';

/**
 * Session/transient keys that must NEVER be restored from a package —
 * restoring them would hijack the current device's login/session.
 * Mirrors BACKUP_EXCLUDED_KEYS in utils/storage.ts.
 */
const IMPORT_EXCLUDED_KEYS: ReadonlySet<string> = new Set([
  'currentUser',
  'munyaka_session',
  'munyaka_auth',
  'munyaka_admin_email',
  'munyaka_admin_password',
  'munyaka_active_tab',
  'munyaka_settings_active_tab',
  'munyaka_last_route',
  'munyaka_ui_state',
  'munyaka_sidebar_collapsed',
  'munyaka_theme',
  'theme',
  'munyaka_device_id',
]);

/** Keys that are package metadata, not storage keys — never written verbatim. */
const PACKAGE_META_KEYS: ReadonlySet<string> = new Set([
  'packageVersion',
  'packageType',
  'exportedAt',
  'schemaVersion',
  'generatedAt',
  'generatedBy',
  'appVersion',
  'version',
  'timestamp',
  'school',
  'institution',
  'totalKeysCaptured',
  'manifest',
  'systemStatus',
  'backupType',
  'exportedBy',
]);

/**
 * Validate a parsed master sync package.
 *
 * Accepts the current Master Sync Package shape (`packageType:
 * 'munyaka_master_sync'` + `data`), the canonical full-backup envelope
 * (`backupType: 'munyaka_full_backup'` + `data`), and legacy shapes
 * (`version`/`exportVersion` + `data`). Anything else is rejected so a
 * random JSON file can never be blindly hydrated into storage.
 */
export function validateMasterPackage(pkg: any): boolean {
  if (!pkg || typeof pkg !== 'object' || Array.isArray(pkg)) return false;
  const hasData = !!pkg.data && typeof pkg.data === 'object' && !Array.isArray(pkg.data);
  if (!hasData) return false;
  if (pkg.packageType === 'munyaka_master_sync') return true;
  if (pkg.backupType === 'munyaka_full_backup') return true;
  if (typeof pkg.packageType === 'string' && pkg.packageType.length > 0) return true;
  if (typeof pkg.version === 'string' && pkg.version.length > 0) return true;
  if (typeof pkg.exportVersion === 'string' && pkg.exportVersion.length > 0) return true;
  return false;
}

/** Read the local tombstone registry (collection → canonical id → ts). */
function readLocalTombstones(): Record<string, Record<string, string>> {
  try {
    const raw = localStorage.getItem(TOMBSTONES_KEY) || localStorage.getItem('deletedTombstones');
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

/**
 * Union-merge two tombstone registries (case-insensitive canonical ids,
 * latest deletion timestamp wins). A restore must never un-delete a
 * record that was deleted on this device after the package was made.
 */
function mergeTombstoneRegistries(
  local: Record<string, Record<string, string>>,
  incoming: Record<string, Record<string, string>>,
): Record<string, Record<string, string>> {
  const merged: Record<string, Record<string, string>> = {};
  const absorb = (registry: Record<string, Record<string, string>>) => {
    for (const [collection, bucket] of Object.entries(registry || {})) {
      if (!bucket || typeof bucket !== 'object' || Array.isArray(bucket)) continue;
      const target = (merged[collection] ||= {});
      for (const [id, at] of Object.entries(bucket)) {
        const cid = normalizeKey(id);
        if (!cid) continue;
        const stamp = typeof at === 'string' && at ? at : new Date().toISOString();
        if (!target[cid] || stamp > target[cid]) target[cid] = stamp;
      }
    }
  };
  absorb(local);
  absorb(incoming);
  return merged;
}

/** Tombstone buckets (canonical ids per collection) from a merged registry. */
function tombstoneBucketsFrom(registry: Record<string, Record<string, string>>): Map<string, Set<string>> {
  const buckets = new Map<string, Set<string>>();
  for (const [collection, bucket] of Object.entries(registry || {})) {
    const set = new Set<string>();
    for (const id of Object.keys(bucket || {})) {
      const cid = normalizeKey(id);
      if (cid) set.add(cid);
    }
    buckets.set(collection, set);
  }
  return buckets;
}

/** Identity candidates for a record (case-insensitive canonical ids). */
function recordIdentityCandidates(record: any): string[] {
  if (!record || typeof record !== 'object') return [];
  const fields = [
    'id', '_id', 'docId', 'learnerId', 'studentId', 'staffId', 'teacherId', 'userId',
    'admissionNo', 'admissionNumber', 'admNo', 'admNumber', 'assessmentNo', 'assessmentNumber',
    'upi', 'tscNumber', 'nationalId', 'email', 'accessCode',
  ];
  const out: string[] = [];
  for (const field of fields) {
    const cid = normalizeKey(record[field]);
    if (cid) out.push(cid);
  }
  return out;
}

/** True when any identity candidate is tombstoned in `collection`. */
function isTombstonedIn(collection: string, record: any, buckets: Map<string, Set<string>>): boolean {
  const ids = buckets.get(collection);
  if (!ids || ids.size === 0) return false;
  return recordIdentityCandidates(record).some((cid) => {
    if (ids.has(cid)) return true;
    if (cid.startsWith('learner-') && ids.has(cid.slice('learner-'.length))) return true;
    if (cid.includes('@') && ids.has(cid.split('@')[0])) return true;
    return false;
  });
}

/**
 * Load the current master learner list from all known storage keys.
 */
function loadMasterLearners(): any[] {
  const keys = ['munyaka_learners_db', 'munyaka_central_db', 'school_learners_master', 'school_learners_data', 'munyaka_students', 'students', 'munyaka_learners_directory', 'munyaka_learners'];
  for (const key of keys) {
    const raw = localStorage.getItem(key);
    if (raw) {
      try {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed) && parsed.length > 0) return parsed;
        if (parsed && typeof parsed === 'object' && Array.isArray(parsed.learners) && parsed.learners.length > 0) return parsed.learners;
        if (parsed && typeof parsed === 'object' && Array.isArray(parsed.students) && parsed.students.length > 0) return parsed.students;
      } catch {}
    }
  }
  return [];
}

/**
 * Upsert incoming learners into the master list, keyed by Admission Number +
 * Assessment / Birth Certificate Number. Incoming duplicates within the same
 * package are collapsed; existing records are updated rather than duplicated.
 * Tombstoned learners are skipped so deleted records never resurrect.
 */
function upsertMasterLearners(
  incoming: any[],
  tombstoneBuckets: Map<string, Set<string>>,
): { merged: any[]; created: number; updated: number; tombstonedSkipped: number } {
  const master = loadMasterLearners();
  const merged = [...master];
  let created = 0;
  let updated = 0;
  let tombstonedSkipped = 0;

  for (const learner of incoming) {
    if (!learner || typeof learner !== 'object') continue;
    if (isTombstonedIn('learners', learner, tombstoneBuckets)) {
      tombstonedSkipped++;
      continue;
    }
    const { list, merged: wasMerged } = upsertLearnerIntoList(merged, learner);
    if (wasMerged) {
      updated++;
    } else {
      created++;
    }
    merged.length = 0;
    merged.push(...list);
  }

  // Final safety net: collapse any residual duplicates by identity key
  const finalList = dedupeLearnersByIdentity(merged);

  return { merged: finalList, created, updated, tombstonedSkipped };
}

/** Canonical collection name for a storage key (for hash keys + tombstones). */
function canonicalCollectionForKey(key: string): string {
  const map: Record<string, string> = {
    munyaka_learners: 'learners',
    munyaka_learners_db: 'learners',
    munyaka_learners_directory: 'learners',
    munyaka_learners_v2: 'learners',
    school_learners_master: 'learners',
    school_learners_data: 'learners',
    munyaka_students: 'learners',
    students: 'learners',
    munyaka_staff: 'staff',
    munyaka_staff_directory: 'staff',
    munyaka_master_staff_list: 'staff',
    staff: 'staff',
    munyaka_attendance_records: 'attendance',
    munyaka_attendance: 'attendance',
    attendance_records: 'attendance',
    munyaka_staff_attendance: 'staff_attendance',
    munyaka_teacher_attendance: 'staff_attendance',
    munyaka_fees_records: 'fees',
    munyaka_transactions: 'fees',
    munyaka_marks: 'marks',
    marked_student_submissions: 'marks',
    munyaka_assessment_scores: 'marks',
    munyaka_library_books: 'library',
    munyaka_ict_assets: 'ict_lab',
    munyaka_grades: 'grades',
    munyaka_learning_areas: 'learning_areas',
    munyaka_exam_types: 'exam_types',
    munyaka_subscriptions: 'subscriptions',
  };
  if (map[key]) return map[key];
  if (key.startsWith('munyaka_staff_attendance_') || key.startsWith('munyaka_checkin_')) return 'staff_attendance';
  if (key.startsWith('munyaka_attendance_')) return 'attendance';
  return key;
}

/** Canonical record id for hash keys (mirrors the sync engine's keying). */
function canonicalRecordId(record: any): string {
  if (!record || typeof record !== 'object') return '';
  const fields = ['id', '_id', 'docId', 'learnerId', 'studentId', 'staffId', 'teacherId', 'userId', 'admissionNo', 'admissionNumber', 'admNo', 'assessmentNo', 'assessmentNumber', 'upi', 'tscNumber', 'email', 'accessCode'];
  for (const field of fields) {
    const cid = normalizeKey(record[field]);
    if (cid) return cid;
  }
  return '';
}

/**
 * After hydration, record the fingerprint of every imported record in
 * `lastSyncedHashes` so the delta sync engine treats the imported state
 * as already-synced. Without this, every imported record looks "new or
 * changed" and bounces between Syncing... and Pending forever.
 *
 * Only records that were actually written by this import are stamped;
 * pre-existing local records keep their existing hashes untouched.
 */
function stampImportedHashes(written: Array<{ key: string; value: any }>): number {
  let stamped = 0;
  const existing = readLastSyncedHashes();
  for (const { key, value } of written) {
    const collection = canonicalCollectionForKey(key);
    const records = Array.isArray(value) ? value : [value];
    for (const record of records) {
      if (!record || typeof record !== 'object') continue;
      const cid = canonicalRecordId(record);
      if (!cid) continue;
      const hashKey = `${collection}/${cid}`;
      try {
        const { hash } = fingerprintPayload(record as Record<string, any>);
        if (existing[hashKey] !== hash) {
          recordSyncedHash(hashKey, hash);
          existing[hashKey] = hash;
        }
        stamped++;
      } catch {
        /* fingerprinting is best-effort */
      }
    }
  }
  return stamped;
}

export async function importMasterSyncPackage(file: File): Promise<MasterImportResult> {
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = async (event) => {
      try {
        const text = event.target?.result as string;
        let parsed: any;
        try {
          parsed = JSON.parse(text);
        } catch {
          showError('Error importing package. Invalid JSON file format.');
          resolve({ success: false, message: 'Error importing package. Invalid JSON file format.', updatedKeys: [] });
          return;
        }

        // ── Validate package shape before touching storage ──────────────
        if (!validateMasterPackage(parsed)) {
          const message =
            'Invalid Master Sync Package: missing package header (packageType/backupType) or data envelope. ' +
            'Please import a file exported via Export Master Sync Package or Database & Backups.';
          showError(message);
          resolve({ success: false, message, updatedKeys: [] });
          return;
        }

        const payloadData: Record<string, any> = parsed.data || {};
        const updatedKeys: string[] = [];
        const keysSkippedExcluded: string[] = [];
        const written: Array<{ key: string; value: any }> = [];

        // ── Tombstones: union-merge so deletes never resurrect ──────────
        const incomingTombstones: Record<string, Record<string, string>> =
          (parsed.deletedTombstones && typeof parsed.deletedTombstones === 'object' ? parsed.deletedTombstones : null) ||
          (payloadData[TOMBSTONES_KEY] && typeof payloadData[TOMBSTONES_KEY] === 'object' ? payloadData[TOMBSTONES_KEY] : null) ||
          (payloadData['deletedTombstones'] && typeof payloadData['deletedTombstones'] === 'object' ? payloadData['deletedTombstones'] : null) ||
          {};
        const mergedTombstones = mergeTombstoneRegistries(readLocalTombstones(), incomingTombstones);
        const tombstoneBuckets = tombstoneBucketsFrom(mergedTombstones);
        try {
          localStorage.setItem(TOMBSTONES_KEY, JSON.stringify(mergedTombstones));
          updatedKeys.push(TOMBSTONES_KEY);
        } catch {
          /* quota — tombstones are critical but best-effort here */
        }

        // ── 1. Learners: upsert by identity, tombstone-filtered ─────────
        let extractedLearners: any[] = [];
        const learnerSources = [
          payloadData.learners,
          payloadData.munyaka_learners_db,
          payloadData.school_learners_master,
          payloadData.school_learners_data,
          payloadData.munyaka_students,
          payloadData.students,
          parsed.learners,
          parsed.munyaka_learners_db,
        ];
        for (const source of learnerSources) {
          if (Array.isArray(source) && source.length > 0) {
            extractedLearners = source;
            break;
          }
        }
        if (extractedLearners.length === 0) {
          // Fallback: search any array that looks like learner records.
          for (const container of [payloadData, parsed]) {
            if (!container || typeof container !== 'object') continue;
            for (const k of Object.keys(container)) {
              const val = container[k];
              if (Array.isArray(val) && val.length > 0) {
                const sample = val[0];
                if (sample && typeof sample === 'object' && (sample.admNo || sample.admissionNo || sample.grade || sample.guardian || (sample.name && sample.id))) {
                  extractedLearners = val;
                  break;
                }
              }
            }
            if (extractedLearners.length > 0) break;
          }
        }

        let learnersCreated = 0;
        let learnersUpdated = 0;
        let tombstonedSkipped = 0;

        if (extractedLearners.length > 0) {
          const result = upsertMasterLearners(extractedLearners, tombstoneBuckets);
          learnersCreated = result.created;
          learnersUpdated = result.updated;
          tombstonedSkipped += result.tombstonedSkipped;
          const learnersJson = JSON.stringify(result.merged);
          const learnerKeys = [
            'munyaka_learners_db',
            'school_learners_master',
            'school_learners_data',
            'munyaka_students',
            'students',
            'munyaka_learners_directory',
            'munyaka_learners',
          ];
          for (const key of learnerKeys) {
            try {
              localStorage.setItem(key, learnersJson);
              written.push({ key, value: result.merged });
            } catch (err) {
              console.error(`Failed to store master learners key ${key}:`, err);
            }
          }
          // NOTE: munyaka_central_db is an envelope object — never overwrite
          // it with a bare learner array. It is hydrated from the package
          // payload below (or left untouched when absent).
          updatedKeys.push('munyaka_learners_db', 'school_learners_master', 'school_learners_data');
        }

        // ── 2. Every other store in the package (session keys excluded) ─
        const skipKeys = new Set<string>([
          'learners',
          'munyaka_learners_db',
          'school_learners_master',
          'school_learners_data',
          'munyaka_students',
          'students',
          'munyaka_learners_directory',
          'munyaka_learners',
          TOMBSTONES_KEY,
          'deletedTombstones',
          'munyaka_last_synced_hashes_v1',
          'munyaka_dirty_queue_v1',
          'munyaka_purged_staff_tombstones_v1',
          'munyaka_pending_sync',
          'munyaka_sync_queue',
        ]);

        // Staff stores: normalize credentials on import — accessCode is the
        // ONLY credential field (legacy password migrated in once, stripped).
        const STAFF_IMPORT_KEYS = new Set([
          'munyaka_staff', 'munyaka_staff_directory', 'munyaka_staff_registry',
          'munyaka_staff_v2', 'munyaka_staff_db', 'munyaka_staff_master',
          'munyaka_staff_master_v2', 'munyaka_master_staff_list',
          'munyaka_staff_members', 'munyaka_staff_backup', 'munyaka_staff_prereg',
          'staff_registry', 'staff_list', 'staff', 'teachers',
        ]);

        // Library inventory keys: a deleted book must never ride an
        // imported package back in. Filter against the merged tombstone
        // registry (library family union) + drop loan-shaped/id-less
        // ghosts so "Untitled Book" cards cannot re-appear.
        const LIBRARY_IMPORT_KEYS = new Set([
          'munyaka_library_inventory', 'munyaka_library_books',
          'library_inventory', 'library_books',
          'school_library_inventory_v1', 'textbook_inventory',
          'library',
        ]);

        const writeStore = (key: string, val: any) => {
          if (val === undefined || val === null) return;
          if (IMPORT_EXCLUDED_KEYS.has(key)) {
            keysSkippedExcluded.push(key);
            return;
          }
          if (skipKeys.has(key) || PACKAGE_META_KEYS.has(key)) return;
          if (STAFF_IMPORT_KEYS.has(key) && Array.isArray(val)) {
            val = normalizeStaffList(val);
          }
          if (LIBRARY_IMPORT_KEYS.has(key) && Array.isArray(val)) {
            const before = val.length;
            val = val.filter(
              (rec: any) =>
                isLibraryInventoryRecord(rec) && !isLibraryRecordTombstoned(rec),
            );
            tombstonedSkipped += before - val.length;
          }
          // Anti-wipe: never overwrite a non-empty local collection with
          // an empty one from the package.
          if (Array.isArray(val) && val.length === 0) {
            try {
              const existingRaw = localStorage.getItem(key);
              if (existingRaw) {
                const existing = JSON.parse(existingRaw);
                if (Array.isArray(existing) && existing.length > 0) return;
              }
            } catch {
              /* fall through and write */
            }
          }
          try {
            localStorage.setItem(key, typeof val === 'string' ? val : JSON.stringify(val));
            written.push({ key, value: val });
            if (!updatedKeys.includes(key)) updatedKeys.push(key);
          } catch (err) {
            console.error(`Failed to store master key ${key}:`, err);
          }
        };

        // Package payload stores (payloadData is the data envelope).
        if (payloadData && typeof payloadData === 'object') {
          for (const key of Object.keys(payloadData)) {
            writeStore(key, payloadData[key]);
          }
        }

        // Root-level stores for legacy flat packages (skip meta keys).
        if (parsed && typeof parsed === 'object') {
          for (const key of Object.keys(parsed)) {
            if (key === 'data') continue;
            writeStore(key, parsed[key]);
          }
        }

        // ── 3. Stamp lastSyncedHashes for everything just written ───────
        // Imported records are now the local truth; marking them synced
        // prevents the Syncing... ↔ Pending bounce loop.
        const stamped = stampImportedHashes(written);

        const summary =
          `Master sync package imported — ${updatedKeys.length} store(s) updated` +
          (extractedLearners.length > 0
            ? `, ${learnersCreated} learner(s) created, ${learnersUpdated} updated`
            : '') +
          (tombstonedSkipped > 0 ? `, ${tombstonedSkipped} tombstoned skipped` : '') +
          (stamped > 0 ? `, ${stamped} record hash(es) synced` : '') +
          '.';

        showSuccess(`${summary} Refreshing dashboard...`);

        // ── 4. Reload so the app re-initializes from hydrated storage ───
        setTimeout(() => {
          window.location.reload();
        }, 800);

        resolve({
          success: true,
          message: summary,
          updatedKeys,
          learnersCreated,
          learnersUpdated,
          tombstonedSkipped,
          keysSkippedExcluded,
        });
      } catch (err: any) {
        console.error('Failed to parse master sync package:', err);
        showError('Error importing package. Invalid JSON file format.');
        resolve({
          success: false,
          message: 'Error importing package. Invalid JSON file format.',
          updatedKeys: []
        });
      }
    };
    reader.onerror = () => {
      showError('Failed to read the uploaded file.');
      resolve({
        success: false,
        message: 'Failed to read the uploaded file.',
        updatedKeys: []
      });
    };
    reader.readAsText(file);
  });
}
