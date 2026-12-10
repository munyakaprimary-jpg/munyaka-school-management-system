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
