/**
 * poster.ts — Posters & Noticeboard record shape.
 *
 * A poster is a visual notice (image + title/caption) uploaded by an
 * Admin or a Teacher. The compressed image travels as a base64 data-URL
 * (`imageUrl`) inside the record itself, so the whole feature rides the
 * existing offline-first store (`munyaka_posters`) and the universal
 * Firestore delta sync (`schools/{schoolId}/posters/{posterId}`) with no
 * separate file-storage backend. Client-side compression
 * (`@/utils/posterCompression`) keeps each record well under Firestore's
 * 1 MB document limit.
 */

export type PosterCategory =
  | 'Announcement'
  | 'Event'
  | 'Academic'
  | 'Celebration'
  | 'General';

export const POSTER_CATEGORIES: PosterCategory[] = [
  'Announcement',
  'Event',
  'Academic',
  'Celebration',
  'General',
];

export interface Poster {
  /** Stable document id — also the Firestore doc id under `posters/`. */
  id: string;
  /** Poster headline (required). */
  title: string;
  /** Optional supporting caption / description shown under the title. */
  caption?: string;
  category: PosterCategory;
  /** Compressed image data-URL (`data:image/webp;base64,…` or JPEG). */
  imageUrl: string;
  /** MIME type of `imageUrl` (`image/webp` | `image/jpeg` | `image/png`). */
  imageMimeType?: string;
  /** Pixel dimensions of the compressed image. */
  imageWidth?: number;
  imageHeight?: number;
  /** Approximate byte size of the compressed image payload. */
  imageBytes?: number;
  /** Original upload file name (for downloads). */
  fileName?: string;
  /** True when an Admin pinned this poster to the Dashboard. */
  pinned?: boolean;
  /** ISO timestamp when the poster was pinned (latest pin wins). */
  pinnedAt?: string;
  /** Optional expiry date (`YYYY-MM-DD`); expired posters leave the board. */
  expiryDate?: string;
  /** Full name of the staff member who uploaded the poster. */
  uploadedBy: string;
  /** Stable staff id of the uploader (ownership checks). */
  uploadedById: string;
  /** Uploader email (ownership fallback). */
  uploadedByEmail?: string;
  /** ISO upload timestamp. */
  uploadedAt: string;
  createdAt: string;
  updatedAt: string;
  [key: string]: unknown;
}

/** True when the poster has an expiry date that has already passed. */
export function isPosterExpired(poster: Poster, now: Date = new Date()): boolean {
  const raw = String(poster?.expiryDate || '').trim();
  if (!raw) return false;
  const expiry = new Date(`${raw.slice(0, 10)}T23:59:59`);
  if (Number.isNaN(expiry.getTime())) return false;
  return expiry.getTime() < now.getTime();
}

/** Epoch ms used to order posters newest-first. */
export function posterRecencyMs(poster: Poster): number {
  const candidates = [poster.pinnedAt, poster.updatedAt, poster.uploadedAt, poster.createdAt];
  for (const c of candidates) {
    if (!c) continue;
    const t = Date.parse(String(c));
    if (!Number.isNaN(t)) return t;
  }
  return 0;
}

/** Newest-first comparator for poster lists. */
export function comparePostersNewestFirst(a: Poster, b: Poster): number {
  return posterRecencyMs(b) - posterRecencyMs(a);
}

/**
 * The poster shown on the Dashboard: the most recently pinned,
 * non-expired poster. Returns null when nothing is pinned.
 */
export function getPinnedPoster(posters: Poster[]): Poster | null {
  const pinned = (posters || []).filter((p) => p && p.pinned && !isPosterExpired(p));
  if (pinned.length === 0) return null;
  return [...pinned].sort(comparePostersNewestFirst)[0];
}
