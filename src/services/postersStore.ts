/**
 * postersStore.ts — Reactive offline-first store for Noticeboard & Advertisement Corner.
 *
 * Posters live in the canonical reactive store under `munyaka_posters`
 * (an array of `Poster` records). Every write goes through
 * `localStorage.setItem`, which the universal Firestore sync interceptor
 * diffs per record and pushes to `schools/{schoolId}/posters/{posterId}`
 * (even-segment path, `firestoreSanitize`, `lastSyncedHashes` delta
 * guard, `isApplyingRemoteRef` echo protection). Remote pulls merge back
 * into the same key and fire the module events below, so every screen
 * re-renders without a reload.
 *
 * Deletions go through the unified `deleteEntity('posters', …)` cascade
 * (tombstone + local scrub + queued 4-segment Firestore delete), so a
 * deleted poster can never be resurrected by a stale cloud copy.
 *
 * This module is the single read/write surface for posters: the
 * Noticeboard page, the Dashboard pinned-poster card, and the backup
 * flow all read/write through here (or the same storage key).
 */

import { useEffect, useState } from 'react';
import {
  Poster,
  POSTER_CATEGORIES,
  comparePostersNewestFirst,
  isAdvertisement,
  isPosterExpired,
} from '@/types/poster';
import { filterTombstoned } from '@/utils/deletedTombstones';
import { markDirty } from '@/services/incrementalSyncEngine';
import { capitalizeWords } from '@/utils/capitalize';

/** Canonical localStorage key for the posters store. */
export const POSTERS_STORAGE_KEY = 'munyaka_posters';
/** Firestore collection name (school-scoped: `schools/{schoolId}/posters`). */
export const POSTERS_COLLECTION = 'posters';

/** Events fired whenever the posters store changes (local or remote). */
export const POSTERS_CHANGED_EVENTS = [
  'munyaka:posters-updated',
  'munyaka:data-changed',
  'storage',
] as const;

/** Read the raw posters array from localStorage (tombstone-filtered). */
export function readPosters(): Poster[] {
  try {
    const raw = localStorage.getItem(POSTERS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const clean = parsed.filter(
      (p: any) => p && typeof p === 'object' && typeof p.id === 'string' && typeof p.imageUrl === 'string' && p.imageUrl,
    ) as Poster[];
    return filterTombstoned(POSTERS_COLLECTION, clean);
  } catch {
    return [];
  }
}

/** Persist the posters array and notify every subscriber. */
export function writePosters(posters: Poster[]): void {
  try {
    const live = filterTombstoned(POSTERS_COLLECTION, posters || []);
    localStorage.setItem(POSTERS_STORAGE_KEY, JSON.stringify(live));
  } catch (err) {
    console.warn('[postersStore] Failed to persist posters:', err);
  }
  firePostersChanged();
}

/** Fire the reactive events every poster surface listens to. */
export function firePostersChanged(): void {
  if (typeof window === 'undefined') return;
  for (const name of POSTERS_CHANGED_EVENTS) {
    try {
      if (name === 'storage') {
        window.dispatchEvent(new StorageEvent('storage', { key: POSTERS_STORAGE_KEY }));
      } else if (name === 'munyaka:data-changed') {
        window.dispatchEvent(new CustomEvent(name, { detail: { key: POSTERS_STORAGE_KEY } }));
      } else {
        window.dispatchEvent(new Event(name));
      }
    } catch {
      /* ignore */
    }
  }
}

/** Generate a stable, Firestore-safe poster document id. */
export function newPosterId(): string {
  const rand = Math.random().toString(36).slice(2, 8);
  return `poster-${Date.now()}-${rand}`;
}

/**
 * Normalize a poster record before persisting: trimmed/capitalized
 * display text, canonical category, ISO timestamps, and the uploader
 * identity stamped by the caller. Never carries `undefined` fields
 * (Firestore rejects them; the sanitizer would strip them anyway).
 */
export function normalizePoster(poster: Poster): Poster {
  const now = new Date().toISOString();
  const title = capitalizeWords(String(poster.title || '').trim()) || 'Untitled Poster';
  const caption = String(poster.caption || '').trim();
  const expiry = String(poster.expiryDate || '').trim().slice(0, 10);
  // Canonical category (case-insensitive match against the known list).
  const rawCategory = String(poster.category || '').trim();
  const category =
    (POSTER_CATEGORIES as string[]).find(
      (c) => c.toLowerCase() === rawCategory.toLowerCase(),
    ) || 'General';
  const isAd = category === 'Advertisement';
  const advertiserName = String(poster.advertiserName || '').trim();
  const contactPhone = String(poster.contactPhone || '').trim();
  const priceBadge = String(poster.priceBadge || '').trim();
  const out: Poster = {
    ...poster,
    id: String(poster.id || newPosterId()),
    title,
    caption: caption || undefined,
    category: category as Poster['category'],
    imageUrl: String(poster.imageUrl || ''),
    imageMimeType: poster.imageMimeType || undefined,
    imageWidth: poster.imageWidth,
    imageHeight: poster.imageHeight,
    imageBytes: poster.imageBytes,
    fileName: poster.fileName || undefined,
    pinned: Boolean(poster.pinned),
    pinnedAt: poster.pinned ? poster.pinnedAt || now : undefined,
    expiryDate: expiry || undefined,
    // Ad fields only ride along on Advertisement posts; switching a
    // post back to a school notice drops them so stale contact details
    // never linger on an official notice.
    advertiserName: isAd ? advertiserName || undefined : undefined,
    contactPhone: isAd ? contactPhone || undefined : undefined,
    priceBadge: isAd ? priceBadge || undefined : undefined,
    uploadedBy: String(poster.uploadedBy || '').trim() || 'Staff Member',
    uploadedById: String(poster.uploadedById || '').trim(),
    uploadedByEmail: poster.uploadedByEmail || undefined,
    uploadedAt: poster.uploadedAt || now,
    createdAt: poster.createdAt || poster.uploadedAt || now,
    updatedAt: now,
  };
  return out;
}

/** Insert or replace one poster (by id) and persist the store. */
export function upsertPoster(poster: Poster): Poster[] {
  const normalized = normalizePoster(poster);
  const current = readPosters();
  const idx = current.findIndex((p) => p.id === normalized.id);
  const next = idx >= 0
    ? current.map((p) => (p.id === normalized.id ? normalized : p))
    : [normalized, ...current];
  writePosters(next);
  try {
    markDirty(`${POSTERS_COLLECTION}/${normalized.id}`);
  } catch {
    /* dirty tracking is best-effort — the universal queue still pushes */
  }
  return next;
}

/**
 * Remove one poster from the local store WITHOUT tombstoning — the
 * caller pairs this with `deleteEntity('posters', …)` (see the
 * Noticeboard page) so the tombstone + queued Firestore delete happen
 * exactly once through the unified cascade.
 */
export function removePosterLocally(posterId: string): Poster[] {
  const next = readPosters().filter((p) => p.id !== posterId);
  writePosters(next);
  return next;
}

/** Sort posters for display: pinned first, then newest first. */
export function sortPostersForBoard(posters: Poster[]): Poster[] {
  return [...posters].sort((a, b) => {
    const pinDiff = Number(Boolean(b.pinned)) - Number(Boolean(a.pinned));
    if (pinDiff !== 0) return pinDiff;
    return comparePostersNewestFirst(a, b);
  });
}

/** Posters currently visible on the board (not expired), board-sorted. */
export function getVisiblePosters(posters: Poster[]): Poster[] {
  return sortPostersForBoard((posters || []).filter((p) => !isPosterExpired(p)));
}

/** Visible advertisements only (expired ads auto-hide), board-sorted. */
export function getVisibleAdvertisements(posters: Poster[]): Poster[] {
  return getVisiblePosters(posters).filter((p) => isAdvertisement(p));
}

/** Visible official school notices only (non-ad), board-sorted. */
export function getVisibleSchoolNotices(posters: Poster[]): Poster[] {
  return getVisiblePosters(posters).filter((p) => !isAdvertisement(p));
}

/**
 * Reactive hook: the live posters array, refreshed on every store
 * change (local writes, remote pulls, tombstone updates). Expired
 * posters are filtered out unless `includeExpired` is set.
 */
export function usePosters(options?: { includeExpired?: boolean }): Poster[] {
  const [posters, setPosters] = useState<Poster[]>(() => readPosters());
  useEffect(() => {
    const refresh = () => setPosters(readPosters());
    refresh();
    window.addEventListener('munyaka:posters-updated', refresh);
    window.addEventListener('munyaka:data-changed', refresh);
    window.addEventListener('munyaka:tombstones-updated', refresh);
    window.addEventListener('storage', refresh);
    window.addEventListener('jamlyan:firestore-updated', refresh);
    return () => {
      window.removeEventListener('munyaka:posters-updated', refresh);
      window.removeEventListener('munyaka:data-changed', refresh);
      window.removeEventListener('munyaka:tombstones-updated', refresh);
      window.removeEventListener('storage', refresh);
      window.removeEventListener('jamlyan:firestore-updated', refresh);
    };
  }, []);
  if (options?.includeExpired) return posters;
  return posters.filter((p) => !isPosterExpired(p));
}
