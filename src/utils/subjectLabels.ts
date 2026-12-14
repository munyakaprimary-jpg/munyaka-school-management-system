/**
 * Subject / Learning-Area Label Extraction
 * =========================================
 *
 * Staff subject fields (`subjects`, `learningAreas`, `teachingSubjects`,
 * `assignedSubjects`, and the `subjects` array inside each
 * `allocationRules` entry) have, over time, been written in several
 * shapes: plain strings, `{ name }` / `{ subject }` / `{ learningArea }`
 * objects, and even the literal string `"[object Object]"` produced when
 * an object was coerced with `String(...)` somewhere upstream.
 *
 * `extractSubjectLabels` is the single normalizer for all of them: it
 * safely handles strings, arrays, and objects, extracts a human-readable
 * text label from object-shaped entries, discards empty strings and any
 * `"[object Object]"` residue, and returns a deduplicated `string[]`.
 *
 * Apply it at every boundary where subject data is read or written —
 * staff load, save, sync, backup import, session hydration, and the
 * Teacher Dashboard's Assigned Homeroom Lock / Allocated Subjects UI —
 * so only clean subject names ever reach the screen or storage.
 */

const SUBJECT_LABEL_FIELDS = ['name', 'subject', 'learningArea', 'label', 'title'] as const;

/** True for the literal residue left behind by `String(object)` coercion. */
export function isObjectObjectString(value: unknown): boolean {
  return typeof value === 'string' && value.trim().toLowerCase() === '[object object]';
}

/**
 * Extract clean subject/learning-area labels from any raw value.
 *
 * - Strings: trimmed; empty strings and `"[object Object]"` are discarded.
 * - Arrays: each item is processed recursively.
 * - Objects: the first non-empty of `name`, `subject`, `learningArea`,
 *   `label`, `title` is used; when the object carries a nested `subjects`
 *   array (e.g. an `allocationRules` entry), those labels are extracted
 *   recursively as well.
 * - Numbers: stringified (defensive; subject labels are normally text).
 *
 * The result is deduplicated case-insensitively, preserving first-seen
 * order and casing.
 */
export function extractSubjectLabels(input: unknown): string[] {
  const out: string[] = [];
  const seen = new Set<string>();

  const push = (raw: unknown) => {
    if (typeof raw === 'string') {
      const v = raw.trim();
      if (!v || isObjectObjectString(v)) return;
      const key = v.toLowerCase();
      if (seen.has(key)) return;
      seen.add(key);
      out.push(v);
    } else if (typeof raw === 'number' && Number.isFinite(raw)) {
      push(String(raw));
    }
  };

  const visit = (value: unknown): void => {
    if (value === null || value === undefined) return;
    if (typeof value === 'string' || typeof value === 'number') {
      push(value);
      return;
    }
    if (Array.isArray(value)) {
      value.forEach(visit);
      return;
    }
    if (typeof value === 'object') {
      const rec = value as Record<string, any>;
      // Direct label fields first (name/subject/learningArea/label/title).
      for (const field of SUBJECT_LABEL_FIELDS) {
        const fieldValue = rec[field];
        if (typeof fieldValue === 'string' || typeof fieldValue === 'number') {
          push(fieldValue);
        } else if (fieldValue && typeof fieldValue === 'object') {
          // e.g. { subject: { name: 'Kiswahili' } } — recurse one level.
          visit(fieldValue);
        }
      }
      // Nested subjects array (allocationRules entries, grouped objects).
      if (Array.isArray(rec.subjects)) visit(rec.subjects);
      if (Array.isArray(rec.learningAreas)) visit(rec.learningAreas);
      if (Array.isArray(rec.teachingSubjects)) visit(rec.teachingSubjects);
      if (Array.isArray(rec.items)) visit(rec.items);
    }
  };

  visit(input);
  return out;
}
