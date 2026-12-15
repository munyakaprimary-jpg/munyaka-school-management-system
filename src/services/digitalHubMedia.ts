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

/** IndexedDB store holding the raw media Blobs. */
export const DIGITAL_HUB_MEDIA_STORE = 'digital_hub_media';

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

/** Read the metadata mirror from localStorage. Empty store → clean `[]`. */
export function readDigitalHubMediaMeta(): DigitalHubMediaMeta[] {
  try {
    const raw = localStorage.getItem(DIGITAL_HUB_MEDIA_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((m: any) => m && typeof m === 'object' && typeof m.id === 'string' && m.id)
      .map((m: any) => toMediaMeta(m))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  } catch {
    return [];
  }
}

/** Persist the metadata mirror and notify every subscriber. */
export function writeDigitalHubMediaMeta(items: DigitalHubMediaMeta[]): void {
  try {
    const clean = (items || []).map(toMediaMeta).filter((m) => m.id);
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

/** Delete a media item: IndexedDB blob + metadata mirror entry. */
export async function deleteDigitalHubMedia(id: string): Promise<void> {
  try {
    await idbStore.delete(DIGITAL_HUB_MEDIA_STORE, id);
  } catch (err) {
    console.warn('[digitalHubMedia] Blob delete failed:', err);
  }
  writeDigitalHubMediaMeta(readDigitalHubMediaMeta().filter((m) => m.id !== id));
}

/** Human-readable file size for list rows. */
export function formatMediaSize(bytes: number): string {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}
