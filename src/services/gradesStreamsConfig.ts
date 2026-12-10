/**
 * Shared grades & streams configuration reader.
 *
 * Reads the authoritative grades/streams data written by the Grades & Streams
 * setter module (GradesStreams.tsx → localStorage key `'munyaka_grades'`).
 * All pages that need live grade/stream options should import from here instead
 * of reading from static mock-data files.
 */

export interface GradesStreamsConfig {
  grades: string[];
  streams: string[];
  /** Maps a normalised grade key (e.g. "grade4", "pp1") → list of stream names */
  gradeStreamMap: Record<string, string[]>;
}

// Supported localStorage keys (checked in priority order).
// `configured_streams` is the canonical name across the project; the
// historical `munyaka_*` keys are still read so user data isn't lost when
// the key naming is unified.
const STORAGE_KEYS = [
  'configured_streams',
  'munyaka_grades',
  'munyaka_grades_streams',
  'munyaka_grades_streams_data',
  'gradeStreamSettings',
  'school_grades_streams_data',
];

import { normalizeKey } from '../utils/caseNormalize';
import { capitalizeWords } from '../utils/capitalize';

/**
 * Clean a grade/stream display name for rendering: trims, collapses
 * whitespace, and applies automatic word capitalization
 * ("grade 1 yellow" -> "Grade 1 Yellow", "GRADE 1" -> "Grade 1").
 * Mixed-case names ("McDonald", "PP1") keep their inner casing.
 * Case-insensitive matching is handled separately via
 * normalizeKey() / getGradeMatchKey(), so re-casing display labels
 * never breaks lookups, filtering, or deduplication.
 */
function cleanDisplayName(name: string): string {
  if (!name) return '';
  return capitalizeWords(String(name || ''));
}

function getGradeMatchKey(name: string): string {
  if (!name) return '';
  const t = String(name || '').trim().toLowerCase();
  if (t === 'pp1' || t === 'pp2') return t;
  const m = t.match(/(\d+)/);
  if (m) return `grade${m[1]}`;
  return t.replace(/\s+/g, '');
}

import { sortGradesAscending } from "../utils/gradeSort";

function sortCaseInsensitive(a: string, b: string): number {
  return a.localeCompare(b, undefined, { sensitivity: 'base', numeric: true });
}

/** Read the current grades/streams configuration from localStorage. */
export function readGradesAndStreams(): GradesStreamsConfig {
  try {
    let raw: any = null;
    for (const key of STORAGE_KEYS) {
      const val = localStorage.getItem(key);
      if (val) {
        const parsed = JSON.parse(val);
        if (parsed) {
          raw = parsed;
          break;
        }
      }
    }

    // Case-insensitive dedupe: "Grade 1" and "GRADE 1" are the same grade.
    // The first-seen display casing is kept for rendering.
    const gradesByKey = new Map<string, string>();
    const gradeStreamMap: Record<string, string[]> = {};

    if (Array.isArray(raw)) {
      raw.forEach((item: any) => {
        if (!item || typeof item !== 'object') return;
        const rawName = item.name || item.grade || item.label;
        if (!rawName) return;

        const displayGrade = cleanDisplayName(String(rawName));
        if (!displayGrade) return;
        const matchKey = getGradeMatchKey(displayGrade);
        const gradeKey = normalizeKey(displayGrade);
        if (!gradesByKey.has(gradeKey)) {
          gradesByKey.set(gradeKey, displayGrade);
        }

        const rawStreams: any[] = item.streams || item.classes || [];
        const perGradeStreams: string[] = [];
        const seenStreamKeys = new Set<string>();
        rawStreams.forEach((s: any) => {
          const sName = typeof s === 'string' ? s : (s?.name ?? s?.label);
          if (sName) {
            const n = cleanDisplayName(String(sName));
            const sKey = normalizeKey(n);
            if (n && sKey && !seenStreamKeys.has(sKey)) {
              seenStreamKeys.add(sKey);
              perGradeStreams.push(n);
            }
          }
        });

        if (perGradeStreams.length > 0) {
          // Merge with any existing entry for the same grade key so
          // case-variant duplicates ("Grade 1" / "GRADE 1") combine
          // their streams instead of overwriting each other.
          const existing = gradeStreamMap[matchKey] || [];
          const mergedKeys = new Set(existing.map((st) => normalizeKey(st)));
          perGradeStreams.forEach((st) => {
            const k = normalizeKey(st);
            if (!mergedKeys.has(k)) {
              mergedKeys.add(k);
              existing.push(st);
            }
          });
          gradeStreamMap[matchKey] = existing;
        }
      });
    }

    // If no configuration found or empty in localStorage, seed with standard default streams & grades so fresh browsers get full streams
    if (gradesByKey.size === 0 || Object.keys(gradeStreamMap).length === 0) {
      const defaultGrades = ['PP1', 'PP2', 'Grade 1', 'Grade 2', 'Grade 3', 'Grade 4', 'Grade 5', 'Grade 6', 'Grade 7', 'Grade 8', 'Grade 9'];
      const defaultStreams = ['BLUE', 'RED', 'GREEN', 'YELLOW'].map((s) => capitalizeWords(s));
      defaultGrades.forEach(g => {
        const k = normalizeKey(g);
        if (!gradesByKey.has(k)) gradesByKey.set(k, g);
        gradeStreamMap[getGradeMatchKey(g)] = defaultStreams;
      });
    }

    // Build the global unique streams list from gradeStreamMap —
    // deduped case-insensitively, first-seen display casing kept.
    const streamsByKey = new Map<string, string>();
    Object.values(gradeStreamMap).forEach((s) =>
      s.forEach((st) => {
        const k = normalizeKey(st);
        if (k && !streamsByKey.has(k)) streamsByKey.set(k, st);
      }),
    );

    return {
      grades: sortGradesAscending(Array.from(gradesByKey.values())),
      streams: Array.from(streamsByKey.values()).sort(sortCaseInsensitive),
      gradeStreamMap,
    };
  } catch {
    const defaultGrades = ['PP1', 'PP2', 'Grade 1', 'Grade 2', 'Grade 3', 'Grade 4', 'Grade 5', 'Grade 6', 'Grade 7', 'Grade 8', 'Grade 9'];
    const defaultStreams = ['BLUE', 'RED', 'GREEN', 'YELLOW'].map((s) => capitalizeWords(s));
    const gradeStreamMap: Record<string, string[]> = {};
    defaultGrades.forEach(g => {
      gradeStreamMap[getGradeMatchKey(g)] = defaultStreams;
    });
    return { grades: defaultGrades, streams: defaultStreams, gradeStreamMap };
  }
}

/**
 * Get the list of streams available for a given grade key.
 * Returns an empty array if the grade is not found.
 */
export function getStreamsForGrade(gradeName: string, config: GradesStreamsConfig): string[] {
  const key = getGradeMatchKey(gradeName);
  return (config.gradeStreamMap[key] ?? []).slice().sort(sortCaseInsensitive);
}
