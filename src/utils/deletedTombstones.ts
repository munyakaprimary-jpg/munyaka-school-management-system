/**
 * deletedTombstones.ts — Unified, persistent tombstone registry.
 *
 * Every deletion in the app (Staff, Learners, Exams, Marks, Fees,
 * Grades/Streams, Attendance, …) records the deleted record's canonical
 * identifiers here, keyed by Firestore collection:
 *
 *   deletedTombstones = {
 *     staff:    { "<canonicalId>": "<deletedAtISO>", ... },
 *     learners: { "<canonicalId>": "<deletedAtISO>", ... },
 *     exam_types: { ... },
 *     ...
 *   }
 *
 * The registry is persisted in localStorage under `munyaka_deleted_tombstones_v1`
 * and is the single source of truth that prevents a deleted record from
 * EVER being resurrected by:
 *   • incoming Firestore snapshots (universal sync pull / REST poll),
 *   • the protected-key anti-wipe merge in persistentStore,
 *   • local re-hydration (learner merge, staff getters, dashboards),
 *   • backup-snapshot restores.
 *
 * Canonical IDs are normalized with `trim()` + consistent casing
 * (lowercase, whitespace-collapsed — see `normalizeKey` in caseNormalize),
 * so "ADM-001", "adm-001" and " adm-001 " all resolve to the same tombstone.
 *
 * Legacy compatibility: the pre-existing staff tombstones
 * (`deletedStaffTombstones`, identifier-set based) and learner deleted ids
 * (`deleted_learner_ids`, bare/prefixed/admission forms) are folded into
 * this registry on read, so deletions made before this system existed keep
 * working. The legacy stores are still written by their original purge
 * services (staffPurgeService / purgeLearnerService) — this module only
 * READS them as an additional filter source.
 *
 * This module is intentionally dependency-free (no imports from services
 * that import it) so it can be used safely from the storage layer,
 * the sync engines, and React selectors without import cycles.
 */

import { normalizeKey } from '@/utils/caseNormalize';
import {
  readStaffTombstones,
  isTombstonedStaff,
  type StaffTombstone,
} from '@/utils/staffTombstones';

/** localStorage key holding the unified tombstone registry. */
export const DELETED_TOMBSTONES_KEY = 'munyaka_deleted_tombstones_v1';

/**
 * Merge a remote tombstone registry (pulled from Firestore
 * `schools/{schoolId}/deletedTombstones/general`) into the local one.
 * UNION semantics: a deletion recorded on ANY device must propagate to
 * every device, so entries are only ever ADDED — never removed — and
 * the earliest `deletedAt` per id wins. Returns true when the local
 * registry changed (caller persists + fires reactive events).
 */
export function mergeRemoteTombstones(remote: unknown): boolean {
  if (!remote || typeof remote !== 'object' || Array.isArray(remote)) return false;
  const registry = readDeletedTombstones();
  let changed = false;
  for (const [collection, map] of Object.entries(remote as Record<string, unknown>)) {
    if (!map || typeof map !== 'object' || Array.isArray(map)) continue;
    const bucket = registry[collection] || (registry[collection] = {});
    for (const [rawId, at] of Object.entries(map as Record<string, unknown>)) {
      const cid = canonicalIdOf(rawId);
      if (!cid) continue;
      const atStr = typeof at === 'string' && at ? at : new Date().toISOString();
      const existing = bucket[cid];
      if (!existing) {
        bucket[cid] = atStr;
        changed = true;
      } else if (atStr < existing) {
        bucket[cid] = atStr;
        changed = true;
      }
    }
    if (Object.keys(bucket).length === 0) delete registry[collection];
  }
  if (changed) writeDeletedTombstones(registry);
  return changed;
}

/** Legacy learner deleted-ids key (read for compatibility). */
export const LEGACY_DELETED_LEARNER_IDS_KEY = 'deleted_learner_ids';

/** `deletedTombstones[collection][canonicalId] = deletedAtISO` */
export type DeletedTombstones = Record<string, Record<string, string>>;

/** Canonical form of an id for tombstone storage/comparison. */
export function canonicalIdOf(rawId: unknown): string {
  return normalizeKey(rawId);
}

/** Read the raw persisted registry (no legacy folding). */
export function readDeletedTombstones(): DeletedTombstones {
  try {
    const raw = localStorage.getItem(DELETED_TOMBSTONES_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: DeletedTombstones = {};
    for (const [collection, map] of Object.entries(parsed)) {
      if (!map || typeof map !== 'object' || Array.isArray(map)) continue;
      const clean: Record<string, string> = {};
      for (const [id, at] of Object.entries(map as Record<string, unknown>)) {
        const cid = canonicalIdOf(id);
        if (cid) clean[cid] = typeof at === 'string' && at ? at : new Date().toISOString();
      }
      if (Object.keys(clean).length > 0) out[collection] = clean;
    }
    return out;
  } catch {
    return {};
  }
}

function writeDeletedTombstones(registry: DeletedTombstones): void {
  try {
    localStorage.setItem(DELETED_TOMBSTONES_KEY, JSON.stringify(registry));
  } catch {
    /* quota — tombstones are critical but best-effort at the storage layer */
  }
}

/**
 * Record a tombstone for `collection` + `rawId` (normalized to canonical
 * form). Returns the canonical id, or '' when the id is unusable.
 */
export function addTombstone(collection: string, rawId: unknown, deletedAtISO?: string): string {
  const cid = canonicalIdOf(rawId);
  if (!cid || !collection) return '';
  const registry = readDeletedTombstones();
  const bucket = registry[collection] || (registry[collection] = {});
  bucket[cid] = deletedAtISO || new Date().toISOString();
  writeDeletedTombstones(registry);
  return cid;
}

/** Record tombstones for several ids in one collection (single write). */
export function addTombstones(collection: string, rawIds: readonly unknown[], deletedAtISO?: string): string[] {
  if (!collection || rawIds.length === 0) return [];
  const at = deletedAtISO || new Date().toISOString();
  const registry = readDeletedTombstones();
  const bucket = registry[collection] || (registry[collection] = {});
  const added: string[] = [];
  for (const rawId of rawIds) {
    const cid = canonicalIdOf(rawId);
    if (!cid) continue;
    bucket[cid] = at;
    added.push(cid);
  }
  if (added.length > 0) writeDeletedTombstones(registry);
  return added;
}

/** True when `rawId` is tombstoned in `collection` (case-insensitive). */
export function isTombstoned(collection: string, rawId: unknown): boolean {
  const cid = canonicalIdOf(rawId);
  if (!cid) return false;
  const registry = readDeletedTombstones();
  if (registry[collection]?.[cid]) return true;
  // Legacy folds (read-only): staff identifier tombstones + learner ids.
  if (collection === 'staff' || collection === 'users') {
    if (isTombstonedStaff({ id: cid })) return true;
  }
  if (collection === 'learners') {
    if (readLegacyDeletedLearnerIds().has(cid)) return true;
  }
  return false;
}

/** All canonical tombstoned ids for a collection (legacy folds included). */
export function tombstonedIdsFor(collection: string): Set<string> {
  const registry = readDeletedTombstones();
  const ids = new Set<string>(Object.keys(registry[collection] || {}));
  if (collection === 'staff' || collection === 'users') {
    for (const t of readStaffTombstones()) {
      for (const v of [...(t.ids || []), ...(t.emails || [])]) {
        const cid = canonicalIdOf(v);
        if (cid) ids.add(cid);
      }
    }
  }
  if (collection === 'learners') {
    for (const v of readLegacyDeletedLearnerIds()) ids.add(v);
  }
  return ids;
}

/** Legacy `deleted_learner_ids` (bare + `learner-` prefixed + admission forms). */
export function readLegacyDeletedLearnerIds(): Set<string> {
  const out = new Set<string>();
  try {
    const raw = localStorage.getItem(LEGACY_DELETED_LEARNER_IDS_KEY);
    if (!raw) return out;
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return out;
    for (const v of parsed) {
      const cid = canonicalIdOf(v);
      if (cid) out.add(cid);
    }
  } catch {
    /* ignore */
  }
  return out;
}

/**
 * Clear tombstones for a record — called ONLY when a record is manually
 * re-added/re-registered with the same identity, so a deliberate re-add is
 * never blocked. Never called by sync merges.
 */
export function clearTombstone(collection: string, rawId: unknown): void {
  const cid = canonicalIdOf(rawId);
  if (!cid) return;
  const registry = readDeletedTombstones();
  const bucket = registry[collection];
  if (!bucket || !bucket[cid]) return;
  delete bucket[cid];
  if (Object.keys(bucket).length === 0) delete registry[collection];
  writeDeletedTombstones(registry);
}

/** Every identifier field a record may carry, per collection family. */
const LEARNER_ID_FIELDS = [
  'id', '_id', 'learnerId', 'documentId',
  'admissionNo', 'admissionNumber', 'admNo', 'admNumber',
  'assessmentNo', 'assessmentNumber', 'upi',
] as const;

const STAFF_ID_FIELDS = [
  'id', 'staffId', 'staff_id', 'canonicalId', 'canonical_id', 'userId', 'uid',
  'tscNumber', 'tsc_number', 'tscNo', 'nationalId', 'national_id', 'id_no', 'idNo',
  'accessCode', 'code', 'teacherCode', 'tempAccessCode', 'access_key', 'ref', 'pin',
  'phone', 'phoneNumber', 'email', 'domainEmail', 'username', 'userEmail',
] as const;

const GENERIC_ID_FIELDS = [
  'id', '_id', 'docId', 'documentId', 'recordId',
  'admissionNo', 'admissionNumber', 'admNo', 'learnerId', 'studentId',
  'staffId', 'teacherId', 'tscNumber', 'nationalId', 'email',
  'isbn', 'sku', 'code', 'certificateNumber', 'name', 'fullName', 'title',
] as const;

function idFieldsFor(collection: string): readonly string[] {
  if (collection === 'learners') return LEARNER_ID_FIELDS;
  if (collection === 'staff' || collection === 'users') return STAFF_ID_FIELDS;
  return GENERIC_ID_FIELDS;
}

/**
 * Collect every canonical identifier a record carries for `collection`
 * (including the `learner-` prefix-stripped form and the email local-part
 * for staff, mirroring the legacy staff tombstone semantics).
 */
export function collectRecordIdentifiers(collection: string, record: any): string[] {
  if (!record || typeof record !== 'object') return [];
  const out = new Set<string>();
  const push = (v: unknown) => {
    const cid = canonicalIdOf(v);
    if (!cid) return;
    out.add(cid);
    // `learner-<raw>` and `<raw>` are the same learner.
    if (cid.startsWith('learner-')) out.add(cid.slice('learner-'.length));
    else if (collection === 'learners') out.add(`learner-${cid}`);
    // Email local-part matches the bare username (staff@… ↔ staff).
    if (cid.includes('@')) {
      const local = cid.split('@')[0];
      if (local) out.add(local);
    }
  };
  for (const field of idFieldsFor(collection)) push(record[field]);
  // Fee-structure composite key ({year, term, gradeId}) — same convention
  // as the universal sync engine's recordIdOf.
  if (
    record.year !== undefined &&
    record.term !== undefined &&
    record.gradeId !== undefined
  ) {
    push(`${record.year}_${record.term}_${record.gradeId}`);
  }
  return Array.from(out);
}

/**
 * True when ANY of the record's identifiers is tombstoned in `collection`.
 * Staff records additionally honour the legacy identifier-set tombstones.
 */
export function isRecordTombstoned(
  collection: string,
  record: any,
  tombstoneIds?: ReadonlySet<string>,
): boolean {
  if (!record || typeof record !== 'object') return false;
  if (collection === 'staff' || collection === 'users') {
    if (isTombstonedStaff(record)) return true;
  }
  const ids = tombstoneIds ?? tombstonedIdsFor(collection);
  if (ids.size === 0) return false;
  return collectRecordIdentifiers(collection, record).some((cid) => ids.has(cid));
}

/** Drop tombstoned records from a list (returns a new array when changed). */
export function filterTombstoned<T>(
  collection: string,
  list: readonly T[],
  tombstoneIds?: ReadonlySet<string>,
): T[] {
  if (!Array.isArray(list) || list.length === 0) return list as T[];
  const ids = tombstoneIds ?? tombstonedIdsFor(collection);
  if (ids.size === 0 && collection !== 'staff' && collection !== 'users') return list as T[];
  const kept = (list as any[]).filter((rec) => !isRecordTombstoned(collection, rec, ids));
  return kept.length === (list as any[]).length ? (list as T[]) : (kept as T[]);
}

/** Re-exported for callers that need the legacy staff tombstone list. */
export { readStaffTombstones };
export type { StaffTombstone };

// ─── Library family (dual-collection) ───────────────────────────────────────
//
// Library books live in TWO Firestore collections that mirror the same
// localStorage keys: `library_records` (universal-sync module `library`)
// and `library` (module `libraryCanonical`, the Settings manual-sync
// target). Deletes tombstone under `library_records`, but the ACTIVE
// pull reads `library` — so a tombstone recorded only under
// `library_records` never filtered the `library` pull and deleted books
// ("Untitled Book" / "CBC Curriculum" ghosts) resurrected on every
// sync/reload. The helpers below treat the whole family as ONE
// tombstone namespace: a deletion recorded under ANY sibling collection
// (`library_records`, `library`, `library_books`) blocks the record
// everywhere. `deleteEntity` also mirrors the tombstone into every
// sibling bucket (see cascadeDelete) so the registry stays consistent
// for other devices that pull only one collection.

/** Firestore collections that mirror the same library local keys. */
export const LIBRARY_TOMBSTONE_COLLECTIONS = [
  'library_records',
  'library',
  'library_books',
] as const;

/** Union of tombstoned ids across the whole library family. */
export function tombstonedIdsForLibraryFamily(): Set<string> {
  const ids = new Set<string>();
  for (const collection of LIBRARY_TOMBSTONE_COLLECTIONS) {
    for (const cid of tombstonedIdsFor(collection)) ids.add(cid);
  }
  return ids;
}

/** True when a record is tombstoned under ANY library sibling collection. */
export function isLibraryRecordTombstoned(
  record: any,
  tombstoneIds?: ReadonlySet<string>,
): boolean {
  if (!record || typeof record !== 'object') return false;
  const ids = tombstoneIds ?? tombstonedIdsForLibraryFamily();
  if (ids.size === 0) return false;
  return collectRecordIdentifiers('library_records', record).some((cid) => ids.has(cid));
}

/** Drop library-family tombstoned records from a list. */
export function filterLibraryTombstoned<T>(
  list: readonly T[],
  tombstoneIds?: ReadonlySet<string>,
): T[] {
  if (!Array.isArray(list) || list.length === 0) return list as T[];
  const ids = tombstoneIds ?? tombstonedIdsForLibraryFamily();
  if (ids.size === 0) return list as T[];
  const kept = (list as any[]).filter((rec) => !isLibraryRecordTombstoned(rec, ids));
  return kept.length === (list as any[]).length ? (list as T[]) : (kept as T[]);
}

/**
 * True when a record looks like a circulation/loan log rather than an
 * inventory book. Loan records carry borrower + issue/due fields and
 * usually no `title`/`name` — when the universal sync merges the
 * `library` + `library_records` collections into the shared inventory
 * keys, loan-shaped records land in `munyaka_library_inventory` and
 * render as "Untitled Book" / "CBC Curriculum" / "ISBN: N/A" cards.
 * Inventory loaders must drop these (they belong to circulation keys).
 */
export function isLibraryLoanShapedRecord(record: any): boolean {
  if (!record || typeof record !== 'object') return false;
  const hasBorrower =
    record.borrowerName !== undefined ||
    record.learnerName !== undefined ||
    record.borrower_name !== undefined ||
    record.borrowerType !== undefined ||
    record.borrower_type !== undefined;
  const hasLoanDates =
    record.issuedDate !== undefined ||
    record.issueDate !== undefined ||
    record.date_issued !== undefined ||
    record.dueDate !== undefined ||
    record.returnDate !== undefined ||
    record.returnDeadline !== undefined;
  const hasLoanQty =
    record.qty_issued !== undefined ||
    record.qty_returned !== undefined ||
    record.qty_lost !== undefined;
  const hasBookRef =
    record.bookId !== undefined ||
    record.book_id !== undefined ||
    record.bookTitle !== undefined ||
    record.book_title !== undefined;
  const hasTitle =
    String(record.title || record.name || '').trim() !== '';
  if (hasTitle && !hasBorrower && !hasLoanDates && !hasLoanQty) return false;
  return (hasBorrower || hasLoanDates || hasLoanQty) && (hasBookRef || !hasTitle);
}

/**
 * True when a record is a genuine inventory book/item: it carries a
 * real title/name AND is not loan-shaped. Id-less, title-less records
 * are sync ghosts (e.g. `{}` or loan debris merged into inventory
 * keys) and must never render as placeholder cards.
 */
export function isLibraryInventoryRecord(record: any): boolean {
  if (!record || typeof record !== 'object') return false;
  const title = String(record.title || record.name || '').trim();
  if (!title) return false;
  if (isLibraryLoanShapedRecord(record)) return false;
  return true;
}
