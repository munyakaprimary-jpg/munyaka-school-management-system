/**
 * poster.ts — Noticeboard & Advertisement Corner record shape.
 *
 * A poster is a visual notice (image + title/caption) uploaded by an
 * Admin or a Teacher. The compressed image travels as a base64 data-URL
 * (`imageUrl`) inside the record itself, so the whole feature rides the
 * existing offline-first store (`munyaka_posters`) and the universal
 * Firestore delta sync (`schools/{schoolId}/posters/{posterId}`) with no
 * separate file-storage backend. Client-side compression
 * (`@/utils/posterCompression`) keeps each record well under Firestore's
 * 1 MB document limit.
 *
 * `Advertisement` posts carry optional ad-specific fields
 * (`advertiserName`, `contactPhone`, `priceBadge`) plus an `expiryDate`
 * after which the ad automatically leaves the board (see
 * `isPosterExpired` / `getVisiblePosters`).
 */

export type PosterCategory =
  | 'Announcement'
  | 'Event'
  | 'Academic'
  | 'Celebration'
  | 'General'
  | 'Advertisement';

export const POSTER_CATEGORIES: PosterCategory[] = [
  'Announcement',
  'Event',
  'Academic',
  'Celebration',
  'General',
  'Advertisement',
];

/** Quick-filter tabs at the top of the Noticeboard & Ads page. */
export type PosterBoardTab = 'All' | 'School Notices' | 'Advertisements';

export const POSTER_BOARD_TABS: PosterBoardTab[] = [
  'All',
  'School Notices',
  'Advertisements',
];

/** True when a poster is a community/school advertisement. */
export function isAdvertisement(poster: Poster | null | undefined): boolean {
  return String(poster?.category || '').trim().toLowerCase() === 'advertisement';
}

/** True when a poster is an official school notice (any non-ad category). */
export function isSchoolNotice(poster: Poster | null | undefined): boolean {
  return !isAdvertisement(poster);
}

/** Whether a poster belongs to the given quick-filter tab. */
export function posterMatchesTab(poster: Poster, tab: PosterBoardTab): boolean {
  if (tab === 'All') return true;
  if (tab === 'Advertisements') return isAdvertisement(poster);
  return isSchoolNotice(poster);
}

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
  // ── Advertisement-only fields (category === 'Advertisement') ──────────
  /** Advertiser / business name shown on the ad card. */
  advertiserName?: string;
  /** Contact phone / WhatsApp number (one-click WhatsApp / Call link). */
  contactPhone?: string;
  /** Short price / offer badge text, e.g. `KSh 1,200` or `Special Offer`. */
  priceBadge?: string;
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

/**
 * Normalize a Kenyan phone number for `tel:` / `wa.me` links.
 * Strips spaces, dashes and parentheses; converts a leading `0`
 * (local format) to the `254` country code. Returns digits only
 * (with a leading `+` preserved for `tel:` use via `telHref`).
 */
export function normalizePhoneDigits(raw: string | null | undefined): string {
  let digits = String(raw || '').replace(/[^\d+]/g, '');
  if (digits.startsWith('+')) digits = digits.slice(1);
  digits = digits.replace(/\D/g, '');
  if (digits.startsWith('0') && digits.length >= 10) {
    digits = `254${digits.slice(1)}`;
  }
  return digits;
}

/** `tel:+254…` href for a contact phone, or '' when unusable. */
export function telHref(raw: string | null | undefined): string {
  const digits = normalizePhoneDigits(raw);
  return digits ? `tel:+${digits}` : '';
}

/** `https://wa.me/254…` href for a contact phone, or '' when unusable. */
export function whatsappHref(raw: string | null | undefined): string {
  const digits = normalizePhoneDigits(raw);
  return digits ? `https://wa.me/${digits}` : '';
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
