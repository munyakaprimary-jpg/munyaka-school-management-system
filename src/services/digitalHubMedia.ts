/**
 * digitalHubMedia.ts — Offline-first Digital Hub media library.
 *
 * Uploaded audio, video, and poster/document files are stored as raw
 * `Blob`s in IndexedDB (`digital_hub_media` store, munyaka_db v2).
 * Only lightweight metadata — { id, title, type, mimeType, size,
 * createdAt } — is kept in localStorage (`munyaka_digital_hub_media`),
 * so large media never hits the ~5 MB localStorage quota and uploads
 * are instantaneous and fully offline.
 *
 * Playback/preview (including after a full page reload while offline)
 * retrieves the Blob from IndexedDB and mints a fresh
 * `URL.createObjectURL(blob)` on demand; callers revoke it on
 * unmount/close. Raw blobs are NEVER pushed to Firestore — the
 * universal sync engine only ever sees the metadata mirror, and the
 * manual "Sync Now" path syncs metadata/links only.
 *
 * An empty store is a clean `[]` — there are no hardcoded sample
 * videos, audios, or posters anywhere in this module.
 */

import { idbStore } from '@/services/idbStore';
import {
  addTombstone,
  clearTombstone,
  isTombstoned,
  tombstonedIdsFor,
} from '@/utils/deletedTombstones';

/** IndexedDB store holding the raw media Blobs. */
export const DIGITAL_HUB_MEDIA_STORE = 'digital_hub_media';

/**
 * Firestore collection the metadata mirror syncs to
 * (`schools/<schoolId>/digital_hub_media/<id>` — see the
 * `digitalHubMedia` module in universalFirestoreSync). Deletions are
 * tombstoned under this collection name so every sync path (pull
 * merge, storage-interceptor push diff, manual "Sync Now") filters
 * the deleted id out permanently.
 */
export const DIGITAL_HUB_MEDIA_COLLECTION = 'digital_hub_media';

/** localStorage key holding ONLY lightweight metadata (never blobs). */
export const DIGITAL_HUB_MEDIA_KEY = 'munyaka_digital_hub_media';

/** Fired (plus `munyaka:data-changed` / `storage`) whenever the library changes. */
export const DIGITAL_HUB_MEDIA_CHANGED_EVENT = 'munyaka:digital-hub-media-updated';

export type DigitalHubMediaType = 'audio' | 'video' | 'image' | 'document';

/** Lightweight metadata record — the only shape localStorage/Firestore ever see. */
export interface DigitalHubMediaMeta {
  id: string;
  title: string;
  type: DigitalHubMediaType;
  mimeType: string;
  size: number;
  createdAt: string;
}

/** IndexedDB record: metadata + the raw Blob (device-local only). */
export interface DigitalHubMediaRecord extends DigitalHubMediaMeta {
  blob: Blob;
}

const MIME_TO_TYPE: Array<[RegExp, DigitalHubMediaType]> = [
  [/^audio\//, 'audio'],
  [/^video\//, 'video'],
  [/^image\//, 'image'],
];

export function mediaTypeForMime(mimeType: string): DigitalHubMediaType {
  const mime = String(mimeType || '').toLowerCase();
  for (const [pattern, type] of MIME_TO_TYPE) {
    if (pattern.test(mime)) return type;
  }
  return 'document';
}

/** Extension → MIME fallback for files whose browser-reported type is empty/generic. */
const EXT_TO_MIME: Record<string, string> = {
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.ogv': 'video/ogg',
  '.ogg': 'video/ogg',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.pdf': 'application/pdf',
};

/**
 * Resolve a usable MIME type for a file/blob: prefer the real type,
 * fall back to the filename extension, and finally to `video/mp4`
 * for video items (some browsers report an empty type for .mp4
 * uploads, which would otherwise make the <video> element reject
 * the source before it even tries to decode).
 */
export function resolveMediaMimeType(
  mimeType: string | undefined,
  fileName: string | undefined,
  type?: DigitalHubMediaType,
): string {
  const mime = String(mimeType || '').trim().toLowerCase();
  if (mime && mime !== 'application/octet-stream') return mime;
  const name = String(fileName || '').toLowerCase();
  const dot = name.lastIndexOf('.');
  if (dot >= 0) {
    const byExt = EXT_TO_MIME[name.slice(dot)];
    if (byExt) return byExt;
  }
  if (type === 'video') return 'video/mp4';
  if (type === 'audio') return 'audio/mpeg';
  return mime || 'application/octet-stream';
}

export function newDigitalHubMediaId(): string {
  const rand = Math.random().toString(36).slice(2, 8);
  return `dhmedia-${Date.now()}-${rand}`;
}

/** Strip a record down to the sync-safe metadata shape (never carries a Blob). */
export function toMediaMeta(record: DigitalHubMediaMeta): DigitalHubMediaMeta {
  return {
    id: String(record.id || ''),
    title: String(record.title || 'Untitled'),
    type: record.type,
    mimeType: String(record.mimeType || 'application/octet-stream'),
    size: Number(record.size) || 0,
    createdAt: String(record.createdAt || new Date().toISOString()),
  };
}

/**
 * Deduplicate metadata by `id` (first occurrence wins — the list is
 * newest-first, so the freshest copy of an upload is kept) and drop
 * tombstoned ids. Applied on EVERY hydration path so duplicate
 * entries for the same upload can never render in the Media Library
 * or Digital Literacy Videos, and a deleted item can never reappear
 * from a stale localStorage mirror.
 */
export function dedupeDigitalHubMediaMeta(
  items: readonly DigitalHubMediaMeta[],
): DigitalHubMediaMeta[] {
  const tombstoned = tombstonedIdsFor(DIGITAL_HUB_MEDIA_COLLECTION);
  const seen = new Set<string>();
  const out: DigitalHubMediaMeta[] = [];
  for (const item of items || []) {
    if (!item || typeof item.id !== 'string' || !item.id) continue;
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    if (tombstoned.has(item.id.toLowerCase()) || isTombstoned(DIGITAL_HUB_MEDIA_COLLECTION, item.id)) {
      continue;
    }
    out.push(item);
  }
  return out;
}

/** Read the metadata mirror from localStorage. Empty store → clean `[]`. */
export function readDigitalHubMediaMeta(): DigitalHubMediaMeta[] {
  try {
    const raw = localStorage.getItem(DIGITAL_HUB_MEDIA_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const cleaned = parsed
      .filter((m: any) => m && typeof m === 'object' && typeof m.id === 'string' && m.id)
      .map((m: any) => toMediaMeta(m))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return dedupeDigitalHubMediaMeta(cleaned);
  } catch {
    return [];
  }
}

/** Persist the metadata mirror and notify every subscriber. */
export function writeDigitalHubMediaMeta(items: DigitalHubMediaMeta[]): void {
  try {
    const clean = dedupeDigitalHubMediaMeta(
      (items || []).map(toMediaMeta).filter((m) => m.id),
    );
    localStorage.setItem(DIGITAL_HUB_MEDIA_KEY, JSON.stringify(clean));
  } catch (err) {
    console.warn('[digitalHubMedia] Failed to persist metadata mirror:', err);
  }
  fireDigitalHubMediaChanged();
}

export function fireDigitalHubMediaChanged(): void {
  if (typeof window === 'undefined') return;
  try {
    window.dispatchEvent(new Event(DIGITAL_HUB_MEDIA_CHANGED_EVENT));
  } catch {
    /* ignore */
  }
  try {
    window.dispatchEvent(
      new CustomEvent('munyaka:data-changed', { detail: { key: DIGITAL_HUB_MEDIA_KEY } }),
    );
  } catch {
    /* ignore */
  }
  try {
    window.dispatchEvent(new StorageEvent('storage', { key: DIGITAL_HUB_MEDIA_KEY }));
  } catch {
    /* ignore */
  }
}

/**
 * Store one uploaded file: the Blob goes to IndexedDB, only its
 * metadata lands in localStorage. Resolves with the metadata record.
 * Works fully offline — no network, no Firestore write of binary data.
 */
export async function saveDigitalHubMediaFile(file: File | Blob, title?: string): Promise<DigitalHubMediaMeta> {
  const name = (file as File).name || '';
  const type = mediaTypeForMime(file.type);
  const meta: DigitalHubMediaMeta = {
    id: newDigitalHubMediaId(),
    title: String(title || '').trim() || name.replace(/\.[^/.]+$/, '') || 'Untitled',
    type,
    mimeType: resolveMediaMimeType(file.type, name, type),
    size: file.size || 0,
    createdAt: new Date().toISOString(),
  };
  const record: DigitalHubMediaRecord = { ...meta, blob: file };
  await idbStore.put(DIGITAL_HUB_MEDIA_STORE, record);
  // A fresh upload always gets a brand-new id, so it can never collide
  // with a tombstone — clear defensively in case an id is ever reused,
  // so a deliberate re-upload is never blocked by an old deletion.
  try {
    clearTombstone(DIGITAL_HUB_MEDIA_COLLECTION, meta.id);
  } catch {
    /* ignore */
  }
  const current = readDigitalHubMediaMeta();
  writeDigitalHubMediaMeta([meta, ...current.filter((m) => m.id !== meta.id)]);
  return meta;
}

/** Retrieve the raw Blob for a media id from IndexedDB (undefined when absent). */
export async function getDigitalHubMediaBlob(id: string): Promise<Blob | undefined> {
  try {
    const record = await idbStore.get<DigitalHubMediaRecord>(DIGITAL_HUB_MEDIA_STORE, id);
    return record?.blob;
  } catch (err) {
    console.warn('[digitalHubMedia] Blob lookup failed:', err);
    return undefined;
  }
}

/**
 * Mint a fresh object URL for a stored media item on demand.
 * The caller owns the URL and MUST revoke it on unmount/close.
 * Returns null when the blob is missing (e.g. metadata synced from
 * another device whose binary never left that device).
 */
export async function createDigitalHubMediaObjectUrl(id: string): Promise<string | null> {
  const blob = await getDigitalHubMediaBlob(id);
  if (!blob) return null;
  return URL.createObjectURL(blob);
}

/**
 * Resolve a stored media item into a playable object URL with a
 * guaranteed-valid MIME type. The Blob is re-typed when its stored
 * type is empty/generic (e.g. `video/mp4` fallback for videos) so
 * the player never rejects the source on type grounds. Returns
 * `{ url, mimeType }`, or null when no Blob exists on this device.
 * The caller owns the URL and MUST revoke it on close/unmount.
 */
export async function resolveDigitalHubMediaPlayback(
  id: string,
  fallbackMimeType?: string,
): Promise<{ url: string; mimeType: string } | null> {
  const blob = await getDigitalHubMediaBlob(id);
  if (!blob) return null;
  const mimeType = resolveMediaMimeType(blob.type || fallbackMimeType, undefined, mediaTypeForMime(blob.type || fallbackMimeType || ''));
  const typedBlob = blob.type === mimeType ? blob : new Blob([blob], { type: mimeType });
  return { url: URL.createObjectURL(typedBlob), mimeType };
}

/**
 * Unified cascading delete — the SINGLE delete path for Digital Hub
 * media, used by BOTH the Media Library (DigitalHub) and Digital
 * Literacy Videos trash icons (and the media player's queue removal).
 *
 * One atomic flow, in order:
 *   1. Tombstone the id FIRST (`deletedTombstones.digital_hub_media`)
 *      so no later pull/push/manual "Sync Now" can resurrect it, and
 *      queue the remote metadata-doc deletion in the universal sync
 *      queue (`schools/<schoolId>/digital_hub_media/<id>`, action
 *      `delete`) — executed on the next flush, offline-safe.
 *   2. Delete the binary Blob + metadata record from IndexedDB
 *      (`objectStore.delete(id)`), awaiting transaction completion.
 *   3. Remove the entry from the localStorage metadata mirror and
 *      fire the change events so every mounted screen (Media
 *      Library count, Digital Literacy Videos grid) updates
 *      immediately — no manual refresh.
 *
 * The tombstone is recorded even if IndexedDB is unavailable, so the
 * item stays deleted everywhere regardless of which store failed.
 */
export async function deleteDigitalHubMedia(id: string): Promise<void> {
  const mediaId = String(id || '').trim();
  if (!mediaId) return;

  // 1a. Tombstone first — every later merge/pull filters on this.
  try {
    addTombstone(DIGITAL_HUB_MEDIA_COLLECTION, mediaId);
  } catch (err) {
    console.warn('[digitalHubMedia] Tombstone write failed:', err);
  }

  // 1b. Queue the remote metadata-doc deletion (offline-safe; the
  // universal sync flush executes it, and the tombstone filter stops
  // the storage-interceptor diff from re-creating the doc meanwhile).
  queueDigitalHubMediaRemoteDelete(mediaId);

  // 2. IndexedDB: delete the Blob + metadata record, awaiting the
  // transaction commit before any UI state updates.
  try {
    await idbStore.delete(DIGITAL_HUB_MEDIA_STORE, mediaId);
  } catch (err) {
    console.warn('[digitalHubMedia] Blob delete failed:', err);
  }

  // 3. localStorage mirror + reactive fan-out (counts update instantly).
  writeDigitalHubMediaMeta(readDigitalHubMediaMeta().filter((m) => m.id !== mediaId));
  try {
    window.dispatchEvent(new Event('munyaka:tombstones-updated'));
  } catch {
    /* ignore */
  }
}

/**
 * Append an explicit `delete` mutation for this media id to the
 * universal sync queue (the same persisted queue `cascadeDelete`
 * writes), and drop any queued `set` mutations that would re-create
 * the doc. Best-effort and offline-safe: when offline the entry
 * simply waits for the next flush; the tombstone guarantees the doc
 * is never re-pushed in the meantime.
 */
function queueDigitalHubMediaRemoteDelete(mediaId: string): void {
  try {
    const QUEUE_KEY = 'jamlyan_universal_sync_queue_v1';
    const raw = localStorage.getItem(QUEUE_KEY);
    const queue: any[] = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(queue)) return;
    const docId = mediaId.replace(/[^a-zA-Z0-9_.-]/g, '_');
    const kept = queue.filter((item: any) => {
      if (!item || typeof item !== 'object') return true;
      const sameDoc =
        String(item.docId || '') === docId ||
        String(item.payload?.id || item.data?.id || '') === mediaId;
      const sameCollection = String(item.collectionPath || '').endsWith(`/${DIGITAL_HUB_MEDIA_COLLECTION}`);
      return !(sameDoc && sameCollection && item.action !== 'delete');
    });
    const now = Date.now();
    kept.push({
      id: `${now}_${Math.random().toString(36).slice(2, 8)}`,
      moduleKey: 'digitalHubMedia',
      collectionPath: `schools/munyaka-primary-js/${DIGITAL_HUB_MEDIA_COLLECTION}`,
      docId,
      action: 'delete',
      queuedAt: now,
      attempts: 0,
    });
    localStorage.setItem(QUEUE_KEY, JSON.stringify(kept));
  } catch (err) {
    console.warn('[digitalHubMedia] Remote delete queueing failed:', err);
  }
}

/** Human-readable file size for list rows. */
export function formatMediaSize(bytes: number): string {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}
