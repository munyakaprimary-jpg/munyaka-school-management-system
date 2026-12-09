/**
 * firestoreSanitize.ts — Shared Firestore payload sanitizer.
 *
 * Firestore rejects documents containing:
 *   - arrays nested directly inside other arrays
 *   - `undefined` values, functions, symbols, class instances
 *   - non-finite numbers (NaN / Infinity)
 *   - circular references
 *
 * This module is the single shared implementation used by the realtime
 * sync engine (and available to any other sync path). It mirrors the
 * rules previously inlined in FirestoreSyncTab.tsx.
 */

export function sanitizeForFirestore(value: any, seen: WeakSet<object> = new WeakSet()): any {
  if (value === null || value === undefined) return null;

  const t = typeof value;
  if (t === 'string' || t === 'boolean') return value;
  if (t === 'number') return Number.isFinite(value) ? value : 0;
  if (t === 'bigint') return Number(value);
  if (t === 'function' || t === 'symbol') return null;

  if (value instanceof Date) return value.toISOString();

  if (Array.isArray(value)) {
    if (seen.has(value)) return null;
    seen.add(value);
    return value.map((item) => {
      // Firestore forbids arrays directly inside arrays — serialize them.
      if (Array.isArray(item)) {
        try {
          return JSON.stringify(item);
        } catch {
          return null;
        }
      }
      const sanitized = sanitizeForFirestore(item, seen);
      return sanitized === undefined ? null : sanitized;
    });
  }

  if (t === 'object') {
    if (seen.has(value)) return null;
    seen.add(value);

    const proto = Object.getPrototypeOf(value);
    const isPlain = proto === Object.prototype || proto === null;
    if (!isPlain) {
      // Class instance / Firestore sentinel — try a JSON round-trip.
      try {
        const roundTripped = JSON.parse(JSON.stringify(value));
        return sanitizeForFirestore(roundTripped, seen);
      } catch {
        return null;
      }
    }

    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(value)) {
      if (v === undefined) continue; // strip undefined keys
      if (typeof v === 'function' || typeof v === 'symbol') continue;
      const sanitized = sanitizeForFirestore(v, seen);
      if (sanitized !== undefined) out[k] = sanitized;
    }
    return out;
  }

  return null;
}

/** Sanitizes a whole document payload and guarantees a plain object result. */
export function sanitizeDocument(payload: Record<string, any>): Record<string, any> {
  const sanitized = sanitizeForFirestore(payload);
  return sanitized && typeof sanitized === 'object' && !Array.isArray(sanitized)
    ? sanitized
    : {};
}

/** Parse a timestamp-ish value (ISO string, epoch ms, Firestore Timestamp) to epoch ms. */
export function toEpochMs(value: any): number {
  if (value === null || value === undefined || value === '') return 0;
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
  if (value instanceof Date) return value.getTime();
  // Firestore Timestamp-like objects
  if (typeof value === 'object') {
    if (typeof value.toMillis === 'function') {
      try { return value.toMillis(); } catch { return 0; }
    }
    if (typeof value.seconds === 'number') {
      return value.seconds * 1000 + Math.floor((value.nanoseconds || 0) / 1e6);
    }
    return 0;
  }
  const parsed = Date.parse(String(value));
  return Number.isNaN(parsed) ? 0 : parsed;
}

/** Best-effort "last modified" epoch for a record, checking common field names. */
export function recordUpdatedAtMs(record: any): number {
  if (!record || typeof record !== 'object') return 0;
  const candidates = [
    record.updatedAt,
    record.updated_at,
    record.lastSyncedAt,
    record.syncedAt,
    record.synced_at,
    record.lastModified,
    record.modifiedAt,
    record.createdAt,
    record.created_at,
  ];
  let best = 0;
  for (const c of candidates) {
    const ms = toEpochMs(c);
    if (ms > best) best = ms;
  }
  return best;
}

/** Stable, Firestore-safe document id slug. */
export function slugDocId(raw: string): string {
  return String(raw || '')
    .trim()
    .replace(/\s+/g, '_')
    .replace(/[^a-zA-Z0-9_.-]/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '');
}
