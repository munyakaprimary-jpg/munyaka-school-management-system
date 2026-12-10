/**
 * Shared case-insensitive normalization helpers.
 *
 * `normalizeKey` is for COMPARISONS ONLY (matching, grouping, filtering,
 * deduplication, lookups). It never replaces the stored/display string:
 * "Grade 1", "GRADE 1" and "grade 1 yellow" all produce the same key while
 * the original display values ("Grade 1", "Yellow") are preserved untouched
 * for rendering.
 *
 * Corruption literals ("[object Object]", "undefined", "null", "NaN") are
 * the only values normalized away to "" — everything else is preserved.
 */

const CORRUPT_LITERALS = new Set(['[object object]', 'undefined', 'null', 'nan']);

/**
 * Canonical comparison key: trimmed, whitespace-collapsed, lower-cased.
 * Returns "" for null/undefined/empty/corrupt values.
 */
export function normalizeKey(value: unknown): string {
  if (value === null || value === undefined) return '';
  const s = String(value).trim().replace(/\s+/g, ' ').toLowerCase();
  if (CORRUPT_LITERALS.has(s)) return '';
  return s;
}

/** True when two values are equal ignoring case/whitespace differences. */
export function keysEqual(a: unknown, b: unknown): boolean {
  const ka = normalizeKey(a);
  const kb = normalizeKey(b);
  return ka !== '' && ka === kb;
}

/** Case-insensitive "value contains query" for search/filter inputs. */
export function keyIncludes(value: unknown, query: unknown): boolean {
  const q = normalizeKey(query);
  if (!q) return true;
  return normalizeKey(value).includes(q);
}

/** True when the value is an "all" sentinel in any casing ("all", "ALL", "All Grades"...). */
export function isAllKey(value: unknown): boolean {
  const k = normalizeKey(value);
  return k === 'all' || k === 'all grades' || k === 'all streams' || k === 'all grade' || k === 'all stream';
}

/**
 * Deduplicate an array of strings case-insensitively, keeping the FIRST
 * occurrence's original display casing. Non-string entries pass through.
 */
export function dedupeCaseInsensitive<T>(items: readonly T[]): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const item of items) {
    const key = typeof item === 'string' ? normalizeKey(item) : '';
    if (key) {
      if (seen.has(key)) continue;
      seen.add(key);
    }
    out.push(item);
  }
  return out;
}

/**
 * Group items by a case-insensitive key derived from `keyOf`, preserving the
 * first-seen original key value for display. Returns a Map keyed by
 * normalizeKey(...) with { displayKey, items } values.
 */
export function groupByKey<T>(
  items: readonly T[],
  keyOf: (item: T) => unknown,
): Map<string, { displayKey: string; items: T[] }> {
  const map = new Map<string, { displayKey: string; items: T[] }>();
  for (const item of items) {
    const raw = keyOf(item);
    const key = normalizeKey(raw);
    if (!key) continue;
    const existing = map.get(key);
    if (existing) {
      existing.items.push(item);
    } else {
      map.set(key, { displayKey: String(raw).trim().replace(/\s+/g, ' '), items: [item] });
    }
  }
  return map;
}

/**
 * Non-destructively merge duplicate GRADE records (same `normalizeKey(name)`
 * but different ids — e.g. two "Grade 1" cards created before duplicate
 * blocking existed, or arriving via sync from two devices).
 *
 * - The FIRST record for each name wins as the base (its id, display name,
 *   and category are kept).
 * - Streams from every duplicate are UNIONED into the base, deduplicated
 *   case-insensitively by stream name — nothing is lost.
 * - Streams within a single grade are also deduplicated the same way.
 * - `streamCount` is recomputed from the merged streams; `studentsCount`
 *   is recomputed as the sum of merged stream counts when streams carry
 *   numeric counts.
 * - Records that are not grade-shaped (no `name` + `streams` array) pass
 *   through untouched, and original ordering is preserved.
 */
export function mergeDuplicateGradeRecords<T extends Record<string, any>>(records: readonly T[]): T[] {
  const streamKeyOf = (s: any): string =>
    normalizeKey(typeof s === 'string' ? s : s?.name ?? s?.label ?? '');

  const dedupeStreams = (streams: any[]): any[] => {
    const seen = new Set<string>();
    const out: any[] = [];
    for (const s of streams) {
      const k = streamKeyOf(s);
      if (k) {
        if (seen.has(k)) continue;
        seen.add(k);
      }
      out.push(s);
    }
    return out;
  };

  const baseByKey = new Map<string, T>();
  const out: T[] = [];

  for (const rec of records) {
    if (!rec || typeof rec !== 'object' || !Array.isArray((rec as any).streams) || !normalizeKey((rec as any).name)) {
      out.push(rec);
      continue;
    }
    const key = normalizeKey((rec as any).name);
    const base = baseByKey.get(key);
    if (!base) {
      // First occurrence — dedupe its own streams, keep as the base record.
      const streams = dedupeStreams((rec as any).streams);
      const copy: T = { ...rec, streams } as T;
      (copy as any).streamCount = streams.length;
      baseByKey.set(key, copy);
      out.push(copy);
      continue;
    }
    // Duplicate grade — union its streams into the base record.
    const mergedStreams = dedupeStreams([...(base as any).streams, ...(rec as any).streams]);
    (base as any).streams = mergedStreams;
    (base as any).streamCount = mergedStreams.length;
    const streamTotal = mergedStreams.reduce((acc: number, s: any) => {
      const n = typeof s === 'object' && s !== null ? Number(s.studentsCount) : NaN;
      return acc + (Number.isFinite(n) ? n : 0);
    }, 0);
    if (streamTotal > 0) (base as any).studentsCount = streamTotal;
  }

  return out;
}

/**
 * Count items whose derived key matches `target` case-insensitively.
 * Always returns a finite number (never NaN).
 */
export function countByKey<T>(
  items: readonly T[] | null | undefined,
  keyOf: (item: T) => unknown,
  target: unknown,
): number {
  if (!items || items.length === 0) return 0;
  const targetKey = normalizeKey(target);
  if (!targetKey) return 0;
  let count = 0;
  for (const item of items) {
    if (normalizeKey(keyOf(item)) === targetKey) count += 1;
  }
  return Number.isFinite(count) ? count : 0;
}
