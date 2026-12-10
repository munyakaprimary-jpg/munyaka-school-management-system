/**
 * Shared automatic-capitalization helpers for DISPLAY text (quotes,
 * remarks, notes, grade/stream labels, transfer destinations).
 *
 * These helpers are for presentation only — they never touch identifiers.
 * Admission numbers, NEMIS/ULI numbers, emails, and URLs pass through
 * untouched, and case-insensitive matching (`normalizeKey` in
 * `@/utils/caseNormalize`) remains responsible for lookups/filtering/
 * deduplication, so "GRADE 1 YELLOW" and "Grade 1 Yellow" still match.
 *
 * Corruption literals ("[object Object]", "undefined", "null", "NaN")
 * normalize to "" — these helpers can never produce them.
 */

const CORRUPT_LITERALS = new Set(['[object object]', 'undefined', 'null', 'nan']);

/** True when a value looks like an email, URL, or identifier that must never be re-cased. */
function looksLikeIdentifier(value: string): boolean {
  const s = value.trim();
  if (!s) return false;
  // Emails and URLs — never touch.
  if (s.includes('@') || s.includes('://') || /^www\./i.test(s)) return true;
  // Single token with no spaces that contains a digit (admission/NEMIS/
  // ULI numbers, codes like "MUN-1234-2026") — never touch.
  if (!/\s/.test(s) && /\d/.test(s)) return true;
  return false;
}

/** Trim + collapse whitespace; corruption literals become "". */
function cleanText(value: unknown): string {
  if (value === null || value === undefined) return '';
  const s = String(value).trim().replace(/\s+/g, ' ');
  if (CORRUPT_LITERALS.has(s.toLowerCase())) return '';
  return s;
}

/**
 * Capitalize the first letter of each word, trimming/collapsing extra
 * spaces: "grade 1 yellow" -> "Grade 1 Yellow".
 *
 * Words written in uniform casing (all-lower or all-upper) are normalized
 * to Title Case; mixed-case words ("McDonald", "PP1", "eLearning") keep
 * their original casing beyond the first letter. Emails, URLs, and
 * identifier-like tokens pass through untouched.
 */
export function capitalizeWords(value: unknown): string {
  const s = cleanText(value);
  if (!s || looksLikeIdentifier(s)) return s;
  return s
    .split(' ')
    .map((word) => {
      if (!word) return word;
      // Leave identifier-like tokens (emails, URLs, codes) untouched.
      if (looksLikeIdentifier(word)) return word;
      const first = word.charAt(0);
      const rest = word.slice(1);
      const isUniformCase = rest === rest.toLowerCase() || rest === rest.toUpperCase();
      const normalizedRest = isUniformCase ? rest.toLowerCase() : rest;
      return first.toUpperCase() + normalizedRest;
    })
    .join(' ');
}

/**
 * Capitalize the first letter of the string and the first letter after
 * each sentence terminator (`.`, `!`, `?` followed by whitespace):
 * "first sentence. second sentence" -> "First sentence. Second sentence".
 *
 * The rest of each sentence keeps its original casing. Emails, URLs, and
 * identifier-like values pass through untouched.
 */
export function capitalizeSentences(value: unknown): string {
  const s = cleanText(value);
  if (!s || looksLikeIdentifier(s)) return s;
  let out = s.charAt(0).toUpperCase() + s.slice(1);
  out = out.replace(/([.!?])(\s+)([a-z])/g, (_m, punct, spaces, letter) =>
    `${punct}${spaces}${letter.toUpperCase()}`,
  );
  return out;
}
