/**
 * localStorage-backed CRUD for the Transferred Learners Archive.
 *
 * Storage layout:
 *   key:   `munyaka_transferred_archive`
 *   value: JSON-encoded `TransferredLearnerArchive[]` (most recent first)
 *
 * The archive is intentionally separate from the active roster
 * (`school_learners_data`). The active roster holds a `status: 'TRANSFERRED'`
 * marker on the learner record so existing filters exclude them; the
 * archive holds the full historical snapshot for audit and re-issuance.
 */

import type {
  TransferredLearnerArchive,
  ArchiveAuditMetadata,
} from '@/types/archive';
import { keyIncludes, normalizeKey } from '@/utils/caseNormalize';

const ARCHIVE_KEY = 'munyaka_transferred_archive';

/** Event names — exported so consumers can subscribe. */
export const ARCHIVE_UPDATED_EVENT = 'archive_updated';
export const LEARNERS_UPDATED_EVENT = 'learners_data_updated';

// ──────────────────────────────────────────────────────────────────────────
//  Internal helpers
// ──────────────────────────────────────────────────────────────────────────

function readArchive(): TransferredLearnerArchive[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(ARCHIVE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed as TransferredLearnerArchive[];
  } catch (err) {
    console.warn('[archiveStorage] Failed to read archive:', err);
    return [];
  }
}

function writeArchive(records: TransferredLearnerArchive[]): void {
  if (typeof window === 'undefined') return;
  // NON-DESTRUCTIVE GUARD: Never overwrite a non-empty archive with an
  // empty array. Legitimate deletions go through deleteArchivedLearner()
  // which filters by id — an empty write here is always a bug or a
  // transient empty state.
  if (records.length === 0) {
    const existing = readArchive();
    if (existing.length > 0) {
      console.warn(
        `[archiveStorage] BLOCKED empty write — ${existing.length} archive record(s) preserved.`,
      );
      return;
    }
  }
  try {
    window.localStorage.setItem(ARCHIVE_KEY, JSON.stringify(records));
  } catch (err) {
    console.warn('[archiveStorage] Failed to write archive:', err);
  }
}

function sortByDateDesc(
  records: TransferredLearnerArchive[]
): TransferredLearnerArchive[] {
  return [...records].sort((a, b) => {
    const aTs = a.transferDate || a.audit?.executedAt || '';
    const bTs = b.transferDate || b.audit?.executedAt || '';
    return new Date(bTs).getTime() - new Date(aTs).getTime();
  });
}

/**
 * Fire a 'cross-component' event so other components that subscribe to
 * 'archive_updated' get notified without needing a shared context.
 * We dispatch BOTH `archive_updated` and a `storage` event for the
 * archive key so legacy listeners still wake up.
 */
function emitArchiveUpdated(): void {
  if (typeof window === 'undefined') return;
  try {
    window.dispatchEvent(new Event(ARCHIVE_UPDATED_EVENT));
    window.dispatchEvent(new StorageEvent('storage', { key: ARCHIVE_KEY }));
  } catch {
    /* SSR / worker context */
  }
}

/**
 * Notify subscribers that the active roster (`school_learners_data`) has
 * changed — used after a restore to flush any "still showing the old
 * status" UI without waiting for the user to refresh the page.
 */
function emitLearnersUpdated(): void {
  if (typeof window === 'undefined') return;
  try {
    window.dispatchEvent(new Event(LEARNERS_UPDATED_EVENT));
    window.dispatchEvent(
      new StorageEvent('storage', { key: 'school_learners_data' },
    ));
  } catch {
    /* ignore */
  }
}

// ──────────────────────────────────────────────────────────────────────────
//  Public API
// ──────────────────────────────────────────────────────────────────────────

/** Get the full archive, most recent transfer first. */
export function getArchive(): TransferredLearnerArchive[] {
  return sortByDateDesc(readArchive());
}

/** Look up a single archived record by learner ID. */
export function getArchivedLearner(
  id: string
): TransferredLearnerArchive | null {
  return readArchive().find((r) => r.id === id) ?? null;
}

/**
 * Insert or replace a transfer record in the archive.
 * Idempotent: re-saving the same certificate number is a no-op overwrite.
 *
 * Always emits `archive_updated` so the Transferred Learners Archive
 * page (and any other listener) refreshes immediately. Without this,
 * the page would not know a new row was written by `TransferWorkflow`
 * and the learner would appear to have "disappeared".
 */
export function saveArchivedLearner(
  record: TransferredLearnerArchive
): TransferredLearnerArchive {
  const all = readArchive();
  const idx = all.findIndex((r) => r.id === record.id);
  if (idx >= 0) {
    all[idx] = record;
  } else {
    all.push(record);
  }
  writeArchive(all);
  emitArchiveUpdated();
  return record;
}

/** Delete a single archive entry (used by the restore flow). */
export function deleteArchivedLearner(id: string): boolean {
  const all = readArchive();
  const filtered = all.filter((r) => r.id !== id);
  if (filtered.length === all.length) return false;
  writeArchive(filtered);
  emitArchiveUpdated();
  return true;
}

/**
 * Search the archive. Matches against name, admission number, certificate
 * number, and destination school. Case-insensitive.
 */
export function searchArchive(
  query: string
): TransferredLearnerArchive[] {
  const all = getArchive();
  if (!String(query || '').trim()) return all;
  return all.filter((r) =>
    [
      r.name,
      r.admNo,
      r.uliNumber,
      r.certificateNumber,
      r.destinationSchool,
      r.guardian,
    ].some((field) => keyIncludes(field, query))
  );
}

/** Filter the archive by transfer year. Pass `null` to skip. */
export function filterArchiveByYear(
  year: number | null
): TransferredLearnerArchive[] {
  const all = getArchive();
  if (year === null) return all;
  return all.filter((r) => r.transferYear === year);
}

/** Distinct transfer years in the archive, newest first. */
export function getArchiveYears(): number[] {
  const years = new Set<number>();
  readArchive().forEach((r) => years.add(r.transferYear));
  return Array.from(years).sort((a, b) => b - a);
}

/** Total number of archived transfers (used for the sidebar badge). */
export function getArchiveCount(): number {
  return readArchive().length;
}

// ──────────────────────────────────────────────────────────────────────────
//  Recovery sweep — restore transferred learners that fell out of the
//  primary archive key
// ──────────────────────────────────────────────────────────────────────────
//
// A transferred learner can end up missing from `munyaka_transferred_archive`
// when:
//   • an older build wrote the transfer to the legacy
//     `munyaka_transferred_learners` key (transferArchiveService) instead,
//   • a sync/normalization pass stripped the archive record while the
//     roster record kept its TRANSFERRED status,
//   • the record exists only in a rolling safety snapshot, or
//   • the roster record was marked transferred on another device and the
//     archive record never synced down.
//
// `recoverTransferredLearners()` sweeps every local source, merges records
// back into the primary archive key, and returns how many were recovered.
// Deduplication is STRICTLY by learner `id` (case-insensitive) — two
// distinct learners are never merged unless they share the exact same
// unique id. Existing archive records are never modified or removed.

/** Legacy archive key written by `transferArchiveService` (older builds). */
const LEGACY_ARCHIVE_KEY = 'munyaka_transferred_learners';

/** Roster status values (any casing) that mark a learner as transferred out. */
const TRANSFERRED_STATUS_KEYS = new Set([
  'transferred',
  'transferred_out',
  'transferred out',
  'archived',
  'exited',
  'left',
]);

function isTransferredStatus(status: unknown): boolean {
  return TRANSFERRED_STATUS_KEYS.has(normalizeKey(String(status ?? '')));
}

/** Read a JSON array from any localStorage key; [] on any failure. */
function readJsonArray(key: string): any[] {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/** Map a legacy `TransferredLearnerRecord` onto the archive shape. */
function legacyRecordToArchive(rec: any): TransferredLearnerArchive | null {
  if (!rec || typeof rec !== 'object') return null;
  const id = String(rec.id || '').trim();
  if (!id) return null;
  const transferDate =
    String(rec.transferDate || rec.audit?.executedAt || '').trim() ||
    new Date().toISOString().split('T')[0];
  const year = Number(rec.transferYear) || new Date(transferDate).getFullYear();
  return {
    id,
    admNo: String(rec.admNo || rec.admissionNo || rec.admissionNumber || ''),
    name: String(rec.name || rec.fullName || ''),
    grade: String(rec.grade || ''),
    stream: String(rec.stream || ''),
    gender: (rec.gender === 'M' || rec.gender === 'Male'
      ? 'Male'
      : rec.gender === 'F' || rec.gender === 'Female'
        ? 'Female'
        : 'Other') as TransferredLearnerArchive['gender'],
    guardian: String(rec.guardian || ''),
    phone: String(rec.phone || ''),
    email: rec.email ? String(rec.email) : undefined,
    dob: rec.dob ? String(rec.dob) : undefined,
    birthCertificateNo: rec.birthCertificateNo
      ? String(rec.birthCertificateNo)
      : undefined,
    assessmentNumber: rec.assessmentNumber
      ? String(rec.assessmentNumber)
      : undefined,
    dateOfAdmission: rec.dateOfAdmission
      ? String(rec.dateOfAdmission)
      : undefined,
    transferDate,
    transferYear: Number.isNaN(year) ? new Date().getFullYear() : year,
    destinationSchool: String(rec.destinationSchool || '—'),
    uliNumber: rec.uliNumber ? String(rec.uliNumber) : undefined,
    reason: String(rec.reason || 'Other'),
    reasonNotes: rec.reasonNotes ? String(rec.reasonNotes) : undefined,
    headteacherRemarks: String(rec.headteacherRemarks || '—'),
    coCurricularActivities: rec.coCurricularActivities
      ? String(rec.coCurricularActivities)
      : undefined,
    certificateNumber: String(rec.certificateNumber || ''),
    feeBalanceAtExit: Number(rec.feeBalanceAtExit ?? rec.feeBalance ?? 0) || 0,
    isFeeCleared: Boolean(rec.isFeeCleared ?? (Number(rec.feeBalance ?? 0) <= 0)),
    feesStatus: rec.feesStatus ? String(rec.feesStatus) : undefined,
    feesBalance: rec.feesBalance ? String(rec.feesBalance) : undefined,
    textbookStatus: rec.textbookStatus ? String(rec.textbookStatus) : undefined,
    textbookDetails: rec.textbookDetails
      ? String(rec.textbookDetails)
      : undefined,
    propertyNotes: rec.propertyNotes ? String(rec.propertyNotes) : undefined,
    audit: {
      executedBy: String(rec.audit?.executedBy || 'Admin'),
      executedAt: String(rec.audit?.executedAt || new Date().toISOString()),
      authorizedVia:
        rec.audit?.authorizedVia === 'superadmin' ||
        rec.audit?.authorizedVia === 'import'
          ? rec.audit.authorizedVia
          : 'admin_password',
      notes: rec.audit?.notes
        ? `${String(rec.audit.notes)} [Recovered from legacy archive store]`
        : 'Recovered from legacy archive store',
    },
  };
}

/** Synthesize an archive record from a roster learner marked transferred. */
function rosterLearnerToArchive(l: any): TransferredLearnerArchive | null {
  if (!l || typeof l !== 'object') return null;
  const id = String(l.id || l._id || l.learnerId || '').trim();
  if (!id) return null;
  const transferDate =
    String(l.transferDate || l.dateOfExit || l.exitedAt || '').trim() ||
    new Date().toISOString().split('T')[0];
  const year = new Date(transferDate).getFullYear();
  const feeBalance = Number(l.feeBalance ?? l.feesBalance ?? 0) || 0;
  return {
    id,
    admNo: String(l.admNo || l.admissionNo || l.admissionNumber || ''),
    name: String(l.fullName || l.name || l.studentName || l.learnerName || ''),
    grade: String(l.grade || ''),
    stream: String(l.stream || ''),
    gender: (l.gender === 'M' || l.gender === 'Male'
      ? 'Male'
      : l.gender === 'F' || l.gender === 'Female'
        ? 'Female'
        : 'Other') as TransferredLearnerArchive['gender'],
    guardian: String(l.guardian || l.parentName || ''),
    phone: String(l.phone || l.phoneNumber || l.parentPhone || ''),
    email: l.email ? String(l.email) : undefined,
    dob: l.dob ? String(l.dob) : undefined,
    birthCertificateNo: l.birthCertificateNo
      ? String(l.birthCertificateNo)
      : undefined,
    assessmentNumber: l.assessmentNumber || l.assessmentNo || l.upi
      ? String(l.assessmentNumber || l.assessmentNo || l.upi)
      : undefined,
    dateOfAdmission: l.dateOfAdmission ? String(l.dateOfAdmission) : undefined,
    transferDate,
    transferYear: Number.isNaN(year) ? new Date().getFullYear() : year,
    destinationSchool: String(l.destinationSchool || l.transferDestination || '—'),
    uliNumber: l.uliNumber || l.uli || l.upiNumber
      ? String(l.uliNumber || l.uli || l.upiNumber)
      : undefined,
    reason: String(l.transferReason || l.reason || 'Other'),
    reasonNotes: l.reasonNotes ? String(l.reasonNotes) : undefined,
    headteacherRemarks: String(l.headteacherRemarks || l.remarks || '—'),
    coCurricularActivities: l.coCurricularActivities
      ? String(l.coCurricularActivities)
      : undefined,
    certificateNumber: String(l.certificateNumber || l.transferCertificateNumber || ''),
    feeBalanceAtExit: feeBalance,
    isFeeCleared: feeBalance <= 0,
    feesStatus: l.feesStatus ? String(l.feesStatus) : undefined,
    feesBalance: l.feesBalance ? String(l.feesBalance) : undefined,
    textbookStatus: l.textbookStatus ? String(l.textbookStatus) : undefined,
    textbookDetails: l.textbookDetails ? String(l.textbookDetails) : undefined,
    propertyNotes: l.propertyNotes ? String(l.propertyNotes) : undefined,
    audit: {
      executedBy: String(l.audit?.executedBy || 'Admin'),
      executedAt: String(l.audit?.executedAt || new Date().toISOString()),
      authorizedVia: 'admin_password',
      notes: 'Recovered from active roster (transferred status, archive record missing)',
    },
  };
}

/**
 * Sweep every local source for transferred learners missing from the
 * primary archive and merge them back in. Sources checked, in order:
 *   1. Legacy key `munyaka_transferred_learners`
 *   2. Rolling safety snapshots of the archive key
 *   3. Active roster keys — learners whose status/flags mark them
 *      transferred/archived/exited but who have no archive record
 *
 * Dedupe is by exact learner `id` only (case-insensitive). Returns the
 * number of records recovered. Never removes or alters existing records.
 */
export function recoverTransferredLearners(): number {
  if (typeof window === 'undefined') return 0;

  const existing = readArchive();
  const byId = new Map<string, TransferredLearnerArchive>();
  for (const rec of existing) {
    const key = normalizeKey(rec?.id);
    if (key) byId.set(key, rec);
  }
  const before = byId.size;

  const consider = (candidate: TransferredLearnerArchive | null) => {
    if (!candidate) return;
    const key = normalizeKey(candidate.id);
    if (!key || byId.has(key)) return;
    byId.set(key, candidate);
  };

  // 1. Legacy archive key (older builds wrote transfers here).
  for (const rec of readJsonArray(LEGACY_ARCHIVE_KEY)) {
    consider(legacyRecordToArchive(rec));
  }

  // 2. Rolling safety snapshots of the primary archive key.
  try {
    const indexRaw = window.localStorage.getItem(
      `munyaka_backup_index_${ARCHIVE_KEY}`,
    );
    const index = indexRaw ? JSON.parse(indexRaw) : [];
    if (Array.isArray(index)) {
      for (const ts of index) {
        for (const rec of readJsonArray(`munyaka_backup_${ARCHIVE_KEY}_${ts}`)) {
          consider(rec as TransferredLearnerArchive);
        }
      }
    }
  } catch {
    /* snapshots are best-effort */
  }

  // 3. Roster learners marked transferred/archived/exited with no
  //    archive record (status may have arrived via Firestore sync while
  //    the archive record did not).
  const rosterKeys = [
    'school_learners_data',
    'munyaka_learners_directory',
    'munyaka_learners',
    'munyaka_learners_v2',
    'munyaka_students',
    'munyaka_central_db',
    'munyaka_master_learners',
  ];
  for (const key of rosterKeys) {
    let list: any[] = [];
    try {
      const raw = window.localStorage.getItem(key);
      if (!raw) continue;
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) list = parsed;
      else if (parsed && typeof parsed === 'object') {
        if (Array.isArray(parsed.learners)) list = parsed.learners;
        else if (Array.isArray(parsed.students)) list = parsed.students;
        else if (Array.isArray(parsed.data)) list = parsed.data;
        else if (Array.isArray(parsed.records)) list = parsed.records;
      }
    } catch {
      continue;
    }
    for (const l of list) {
      if (!l || typeof l !== 'object') continue;
      const marked =
        isTransferredStatus(l.status) ||
        isTransferredStatus(l.enrollmentStatus) ||
        l.isTransferred === true ||
        l.archived === true;
      if (!marked) continue;
      consider(rosterLearnerToArchive(l));
    }
  }

  const recovered = byId.size - before;
  if (recovered > 0) {
    writeArchive(sortByDateDesc(Array.from(byId.values())));
    emitArchiveUpdated();
    console.warn(
      `[archiveStorage] Recovered ${recovered} transferred learner(s) into the archive.`,
    );
  }
  return recovered;
}

/**
 * Restore a learner to the active roster.
 *
 * Writes the learner back into `school_learners_data` with
 * `status: 'Active'` so they reappear in attendance, marks, and fee
 * rosters. By default the archive entry is preserved (audit history
 * remains intact); pass `{ deleteArchiveEntry: true }` to also remove
 * the archived record.
 *
 * Emits both `learners_data_updated` and `archive_updated` events on
 * success so the Learners table AND the Archive page reflect the
 * restore immediately.
 */
export interface RestoreOptions {
  /**
   * When true (the default), permanently removes the archive entry so the
   * learner does not reappear in the archive list after a page refresh or a
   * cross-tab storage sync. Set to false only if the archive row must be
   * preserved for audit purposes — in that case the caller is responsible for
   * keeping the UI in sync with the storage state.
   */
  deleteArchiveEntry?: boolean;
}

export interface RestoredLearner {
  id: string;
  admNo: string;
  name: string;
  grade: string;
  stream: string;
  gender: 'Male' | 'Female' | 'Other';
  guardian: string;
  phone: string;
  email?: string;
  dob?: string;
  dateOfAdmission?: string;
  birthCertificateNo?: string;
  /** Canonical active status. Must be the exact string 'Active' (case-sensitive)
   *  so that roster filters using `status === 'Active'` work correctly. */
  status: 'Active';
  restoredAt: string;
}

/**
 * Restore multiple learners to the active roster in a single batch.
 *
 * Returns an array of successfully restored learners and a list of
 * IDs that failed to restore (e.g. not found in archive).
 */
export interface BatchRestoreResult {
  restored: RestoredLearner[];
  failed: { id: string; error: string }[];
}

export function batchRestoreLearnersToActiveRoster(
  ids: string[],
  targetGrade?: string,
  targetStream?: string,
  options: RestoreOptions = { deleteArchiveEntry: true }
): BatchRestoreResult {
  const result: BatchRestoreResult = { restored: [], failed: [] };

  if (!Array.isArray(ids) || ids.length === 0) {
    return result;
  }

  for (const id of ids) {
    const restored = restoreLearnerToActiveRoster(id, targetGrade, targetStream, options);
    if (restored) {
      result.restored.push(restored);
    } else {
      result.failed.push({ id, error: 'Learner not found in archive or restore failed.' });
    }
  }

  return result;
}

export function restoreLearnerToActiveRoster(
  id: string,
  targetGrade?: string,
  targetStream?: string,
  options: RestoreOptions = { deleteArchiveEntry: true }
): RestoredLearner | null {
  const record = getArchivedLearner(id);
  if (!record) return null;

  // Allow the caller to specify the grade/stream to restore to.
  // If not provided, defaults to the last known grade/stream from the archive.
  const restoredGrade = targetGrade ?? record.grade;
  const restoredStream = targetStream ?? record.stream;

  const restored: RestoredLearner = {
    id: record.id,
    admNo: record.admNo,
    name: record.name,
    grade: restoredGrade,
    stream: restoredStream,
    gender: record.gender,
    guardian: record.guardian,
    phone: record.phone,
    email: record.email,
    dob: record.dob,
    dateOfAdmission: record.dateOfAdmission,
    birthCertificateNo: record.birthCertificateNo,
    status: 'Active',
    restoredAt: new Date().toISOString(),
  };

  // Push to the active roster, overwriting any existing entry (including one
  // that may have status === 'TRANSFERRED' from a previous transfer-out).
  try {
    const raw = window.localStorage.getItem('school_learners_data');
    const learners: RestoredLearner[] = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(learners)) {
      throw new Error('Active roster is not an array');
    }
    const idx = learners.findIndex((l) => l.id === id);
    if (idx >= 0) {
      learners[idx] = { ...restored };
    } else {
      learners.push({ ...restored });
    }
    window.localStorage.setItem(
      'school_learners_data',
      JSON.stringify(learners)
    );
  } catch (err) {
    console.error('[archiveStorage] Failed to push restored learner:', err);
    return null;
  }

  // ── Archive cleanup ──────────────────────────────────────────────────────
  //
  // By default (deleteArchiveEntry: true) the archive row is PERMANENTLY
  // REMOVED so it will NOT bounce back into the archive list on any future
  // load() call (page refresh, cross-tab storage sync, etc.).
  //
  // The archive entry is deleted BEFORE any success is returned to prevent
  // a race condition where a concurrent storage event could re-fire load()
  // and re-populate the table before the component's setRecords runs.
  if (options.deleteArchiveEntry) {
    deleteArchivedLearner(id);
  } else {
    // Only mark the audit trail — caller is responsible for keeping the
    // component state in sync since the row stays in localStorage.
    const all = readArchive();
    const idx = all.findIndex((r) => r.id === id);
    if (idx >= 0) {
      const existing = all[idx];
      const audit: ArchiveAuditMetadata = {
        ...existing.audit,
        notes:
          (existing.audit?.notes ?? '') +
          ` [Restored to active roster on ${new Date().toISOString()}]`,
      };
      all[idx] = { ...existing, audit };
      writeArchive(all);
    }
  }

  // Notify listeners on BOTH ends: the active roster changed (restore
  // happened) AND the archive changed (row was deleted). Without these
  // emissions, the Learners page and Archive page would still show stale
  // state until the user manually refreshed.
  emitLearnersUpdated();
  emitArchiveUpdated();

  return restored;
}