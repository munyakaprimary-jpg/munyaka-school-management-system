/**
 * Transferred Archive — Firestore cloud pull/hydration helpers.
 *
 * The Transferred Learners Archive is localStorage-backed
 * (`munyaka_transferred_archive`, see `utils/archiveStorage.ts`), so a
 * fresh environment (e.g. the Vercel build) starts with an empty archive
 * even though records were synced to Firestore from another workstation.
 *
 * This module is the single source of truth for the archive's cloud
 * collections and for pulling synced records back into localStorage:
 *
 *   - `transferred_learners` — primary collection (written by the
 *     Transferred Archive Cloud Sync card in FirestoreSyncTab).
 *   - `transfer_archive`     — mirror collection (same documents), so
 *     either collection name resolves to the full archive.
 *
 * Pulling merges cloud records into the local archive by learner `id`
 * (cloud copy wins for matching ids, local-only records are preserved),
 * then dispatches the same `archive_updated` / `storage` events used by
 * `archiveStorage` so the archive view refreshes immediately.
 */

import type { TransferredLearnerArchive } from '@/types/archive';
import { ARCHIVE_UPDATED_EVENT } from '@/utils/archiveStorage';
import { normalizeKey } from '@/utils/caseNormalize';
import { pullCollectionGoverned } from '@/services/centralizedPull';

/** Firestore collections holding transferred learner archive records. */
export const TRANSFERRED_ARCHIVE_COLLECTIONS = [
  'transferred_learners',
  'transfer_archive',
] as const;

/** localStorage key backing the Transferred Learners Archive. */
export const TRANSFERRED_ARCHIVE_LOCAL_KEY = 'munyaka_transferred_archive';

/** Cloud-sync bookkeeping fields that must never be persisted locally. */
const CLOUD_METADATA_KEYS = [
  'syncedAt',
  'synced_at',
  'lastSyncedAt',
  'updatedAt',
  'updated_at',
  'source',
  'recordType',
];

/**
 * Strips cloud-sync metadata from a Firestore document so it can be stored
 * locally as a clean `TransferredLearnerArchive` record, and backfills
 * `transferYear` from `transferDate` when missing.
 */
export function stripArchiveCloudMetadata(
  record: Record<string, any>
): TransferredLearnerArchive {
  const clean: Record<string, any> = { ...record };
  for (const key of CLOUD_METADATA_KEYS) {
    delete clean[key];
  }
  if (!clean.transferYear && clean.transferDate) {
    const year = new Date(clean.transferDate).getFullYear();
    if (!Number.isNaN(year)) clean.transferYear = year;
  }
  return clean as TransferredLearnerArchive;
}

/**
 * Reads every transferred-archive document from Firestore (both the
 * primary and mirror collections, de-duplicated by learner id) and
 * returns them as clean local archive records.
 */
export async function pullTransferredArchiveFromCloud(
  options?: { force?: boolean },
): Promise<TransferredLearnerArchive[]> {
  // Keyed by the case-insensitive learner id so the same learner synced
  // under "ADM-001" in one collection and "adm-001" in the mirror merges
  // into ONE record — while two distinct learners (different ids) are
  // never merged together.
  // Governed centralized pull (strict 5-minute cooldown): automatic
  // mount hydration never re-reads within the window; manual
  // "Sync Now" passes force. Quota errors fail silently to [].
  const byId = new Map<string, TransferredLearnerArchive>();
  for (const collectionName of TRANSFERRED_ARCHIVE_COLLECTIONS) {
    try {
      const docs = await pullCollectionGoverned(collectionName, { force: options?.force });
      if (!docs) continue;
      docs.forEach((d) => {
        const data = (d.data || {}) as Record<string, any>;
        const id = String(data.id || d.id || '').trim();
        if (!id) return;
        const key = normalizeKey(id);
        if (!key) return;
        byId.set(key, stripArchiveCloudMetadata({ ...data, id }));
      });
    } catch (err) {
      console.warn(
        `[transferredArchiveCloud] Failed to read '${collectionName}':`,
        err
      );
    }
  }
  return Array.from(byId.values());
}

function readLocalArchive(): TransferredLearnerArchive[] {
  try {
    const raw = window.localStorage.getItem(TRANSFERRED_ARCHIVE_LOCAL_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as TransferredLearnerArchive[]) : [];
  } catch {
    return [];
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
 * Merges cloud archive records into the local `munyaka_transferred_archive`
 * store (cloud copy wins per learner id; local-only records are kept),
 * persists the result, and notifies listeners so the archive view updates
 * without a reload. Returns the total number of local records afterwards.
 */
export function hydrateLocalTransferredArchive(
  cloudRecords: TransferredLearnerArchive[]
): number {
  if (typeof window === 'undefined') return 0;
  // Case-insensitive id keys: the same learner stored under different
  // id casing locally vs. in the cloud merges into one record; distinct
  // learners (different ids) are never merged together.
  const merged = new Map<string, TransferredLearnerArchive>();
  for (const record of readLocalArchive()) {
    const key = normalizeKey(record?.id);
    if (key) merged.set(key, record);
  }
  for (const record of cloudRecords) {
    const key = normalizeKey(record?.id);
    if (key) merged.set(key, record);
  }
  const sorted = sortByDateDesc(Array.from(merged.values()));
  try {
    window.localStorage.setItem(
      TRANSFERRED_ARCHIVE_LOCAL_KEY,
      JSON.stringify(sorted)
    );
  } catch (err) {
    console.warn('[transferredArchiveCloud] Failed to write local archive:', err);
    return sorted.length;
  }
  try {
    window.dispatchEvent(new Event(ARCHIVE_UPDATED_EVENT));
    window.dispatchEvent(
      new StorageEvent('storage', { key: TRANSFERRED_ARCHIVE_LOCAL_KEY })
    );
  } catch {
    /* SSR / worker context */
  }
  return sorted.length;
}

/**
 * Pulls the transferred archive from Firestore and hydrates localStorage.
 * Returns how many records were pulled from the cloud and the resulting
 * local total.
 *
 * NON-DESTRUCTIVE GUARD: If the cloud pull returns zero records but local
 * data exists, the local archive is preserved untouched. An empty cloud
 * response (fresh tenant, permission error, transient failure) must never
 * wipe the transferred learners archive.
 */
export async function pullAndHydrateTransferredArchive(
  options?: { force?: boolean },
): Promise<{
  pulled: number;
  total: number;
}> {
  const cloudRecords = await pullTransferredArchiveFromCloud(options);
  const localCount = readLocalArchive().length;

  if (cloudRecords.length === 0 && localCount > 0) {
    console.warn(
      `[transferredArchiveCloud] BLOCKED empty cloud pull — ${localCount} local archive record(s) preserved.`,
    );
    return { pulled: 0, total: localCount };
  }

  const total =
    cloudRecords.length > 0
      ? hydrateLocalTransferredArchive(cloudRecords)
      : localCount;
  return { pulled: cloudRecords.length, total };
}
