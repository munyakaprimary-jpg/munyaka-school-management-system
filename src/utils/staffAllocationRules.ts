/**
 * Independent per-grade/per-stream staff allocation rules.
 *
 * A staff member may teach different subjects in different grades/streams
 * (e.g. Grade 5 → Subjects A, B, C; Grade 6 Blue → Subjects A, B, C).
 * `allocationRules` is the structured source of truth for that; every
 * legacy flat field (`assignedClasses`, `assignedGrades`, `assignedStreams`,
 * `streams`, `subjects`, `learningAreas`, `teachingSubjects`, `allocations`,
 * `subjectAssignments`) is DERIVED from the rules so existing staff cards,
 * badges, timetables, mark-entry filters and exports keep working unchanged.
 *
 * Firestore note: arrays inside rule objects are legal (only arrays directly
 * inside arrays are rejected and wrapped by `firestoreSanitize`), so rules
 * round-trip natively. `streams: ['*']` means "all streams of this grade".
 */

import { dedupeCaseInsensitive, normalizeKey } from '@/utils/caseNormalize';
import { extractSubjectLabels, isObjectObjectString } from '@/utils/subjectLabels';

export interface StaffAllocationRule {
  id: string;
  grade: string;
  /** Stream names for this grade, or ['*'] when the teacher covers every stream. */
  streams: string[];
  subjects: string[];
}

export interface StaffAllocationRecord {
  subject: string;
  grade: string;
  stream: string;
}

/** Sentinel stored in `rule.streams` when the teacher covers all streams of the grade. */
export const ALL_STREAMS = '*';

let ruleCounter = 0;
export function createAllocationRuleId(): string {
  ruleCounter += 1;
  return `rule-${Date.now().toString(36)}-${ruleCounter}-${Math.floor(Math.random() * 1e6).toString(36)}`;
}

export function createEmptyAllocationRule(grade = ''): StaffAllocationRule {
  return { id: createAllocationRuleId(), grade, streams: [], subjects: [] };
}

export function isAllStreamsRule(rule: StaffAllocationRule): boolean {
  return Array.isArray(rule?.streams) && rule.streams.includes(ALL_STREAMS);
}

/**
 * Clean a raw streams/subjects array: strings only, trimmed,
 * case-insensitively deduped. Object entries contribute their text label
 * (`name`/`title`/`subject`/`learningArea`/`stream`/`grade`) — never a
 * `String(object)` coercion, which is what produced `"[object Object]"`
 * pills in the Assigned Homeroom Lock card. Literal `"[object Object]"`
 * residue from previously stored data is discarded.
 */
function cleanStringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    if (typeof item === 'string') {
      const v = item.trim();
      if (v && !isObjectObjectString(v)) out.push(v);
    } else if (item && typeof item === 'object') {
      const rec = item as Record<string, any>;
      const rawLabel = rec.name || rec.title || rec.subject || rec.learningArea || rec.stream || rec.grade || '';
      const v = (typeof rawLabel === 'string' || typeof rawLabel === 'number' ? String(rawLabel) : '').trim();
      if (v && !isObjectObjectString(v)) out.push(v);
    }
  }
  return dedupeCaseInsensitive(out);
}

/** Normalize any raw rule-shaped value into a clean StaffAllocationRule (or null). */
export function normalizeAllocationRule(raw: any): StaffAllocationRule | null {
  if (!raw || typeof raw !== 'object') return null;
  const grade = String(raw.grade || raw.class || raw.assignedGrade || '').trim();
  if (!grade) return null;
  let streams = cleanStringList(raw.streams || raw.assignedStreams || (raw.stream ? [raw.stream] : []));
  // 'Mercury' is a legacy placeholder stream that must never surface.
  streams = streams.filter((s) => normalizeKey(s) !== 'mercury');
  const subjects = extractSubjectLabels(raw.subjects || raw.learningAreas || raw.teachingSubjects || (raw.subject ? [raw.subject] : []));
  return {
    id: String(raw.id || createAllocationRuleId()),
    grade,
    streams,
    subjects,
  };
}

/** Normalize a raw `allocationRules` value (handles Firestore `{ items }` wrappers defensively). */
export function normalizeAllocationRules(raw: unknown): StaffAllocationRule[] {
  if (!Array.isArray(raw)) return [];
  const out: StaffAllocationRule[] = [];
  for (const item of raw) {
    const candidate = item && typeof item === 'object' && !Array.isArray(item) && Array.isArray((item as any).items)
      ? (item as any).items
      : item;
    if (Array.isArray(candidate)) {
      candidate.forEach((c) => {
        const rule = normalizeAllocationRule(c);
        if (rule) out.push(rule);
      });
    } else {
      const rule = normalizeAllocationRule(candidate);
      if (rule) out.push(rule);
    }
  }
  return out;
}

/**
 * Expand a rule's streams against the streams configured for its grade.
 * `['*']` (All Streams) expands to every configured stream; when no config
 * is available the sentinel is kept so "all streams" intent is preserved.
 */
export function expandRuleStreams(rule: StaffAllocationRule, streamsForGrade: string[]): string[] {
  if (!isAllStreamsRule(rule)) return rule.streams || [];
  const configured = cleanStringList(streamsForGrade).filter((s) => normalizeKey(s) !== 'mercury');
  return configured.length > 0 ? configured : [ALL_STREAMS];
}

export interface DerivedAllocationFields {
  allocationRules: StaffAllocationRule[];
  assignedClasses: string[];
  assignedGrades: string[];
  assignedStreams: string[];
  streams: string[];
  subjects: string[];
  learningAreas: string[];
  teachingSubjects: string[];
  allocations: StaffAllocationRecord[];
  subjectAssignments: StaffAllocationRecord[];
}

/**
 * Derive every backward-compatible flat field from the allocation rules.
 * `getStreamsForGrade` resolves the `All Streams` sentinel against the
 * live grades/streams configuration.
 */
export function deriveLegacyAllocationFields(
  rules: StaffAllocationRule[],
  getStreamsForGrade?: (grade: string) => string[],
): DerivedAllocationFields {
  const cleanRules = normalizeAllocationRules(rules);
  const grades: string[] = [];
  const streams: string[] = [];
  const subjects: string[] = [];
  const allocations: StaffAllocationRecord[] = [];

  for (const rule of cleanRules) {
    grades.push(rule.grade);
    const expanded = expandRuleStreams(rule, getStreamsForGrade ? getStreamsForGrade(rule.grade) : []);
    expanded.forEach((s) => {
      if (s !== ALL_STREAMS) streams.push(s);
    });
    rule.subjects.forEach((subject) => {
      subjects.push(subject);
      if (expanded.length === 0) {
        allocations.push({ subject, grade: rule.grade, stream: '' });
      } else {
        expanded.forEach((stream) => {
          allocations.push({ subject, grade: rule.grade, stream: stream === ALL_STREAMS ? '' : stream });
        });
      }
    });
  }

  const uniqueGrades = dedupeCaseInsensitive(grades);
  const uniqueStreams = dedupeCaseInsensitive(streams);
  const uniqueSubjects = dedupeCaseInsensitive(subjects);

  return {
    allocationRules: cleanRules,
    assignedClasses: uniqueGrades,
    assignedGrades: uniqueGrades,
    assignedStreams: uniqueStreams,
    streams: uniqueStreams,
    subjects: uniqueSubjects,
    learningAreas: uniqueSubjects,
    teachingSubjects: uniqueSubjects,
    allocations,
    subjectAssignments: allocations,
  };
}

/** Human-readable label for one rule, e.g. "Grade 6 · Blue · Mathematics, English". */
export function allocationRuleLabel(rule: StaffAllocationRule, getStreamsForGrade?: (grade: string) => string[]): string {
  const parts: string[] = [];
  if (rule.grade) parts.push(rule.grade);
  if (isAllStreamsRule(rule)) {
    const expanded = expandRuleStreams(rule, getStreamsForGrade ? getStreamsForGrade(rule.grade) : []);
    parts.push(expanded.length > 0 && expanded[0] !== ALL_STREAMS ? `All Streams (${expanded.join(', ')})` : 'All Streams');
  } else if (rule.streams && rule.streams.length > 0) {
    parts.push(rule.streams.join(', '));
  }
  const label = parts.join(' · ');
  return rule.subjects && rule.subjects.length > 0 ? `${label} — ${rule.subjects.join(', ')}` : label;
}

/** Readable allocation labels for staff cards/badges (one per rule). */
export function allocationRuleLabels(
  rules: StaffAllocationRule[],
  getStreamsForGrade?: (grade: string) => string[],
): string[] {
  return normalizeAllocationRules(rules)
    .map((r) => allocationRuleLabel(r, getStreamsForGrade))
    .filter(Boolean);
}

export interface AllocationRulesSummary {
  ruleCount: number;
  grades: string[];
  streams: string[];
  subjects: string[];
  allStreamsGrades: string[];
}

/** Live summary counts for the editor header. */
export function summarizeAllocationRules(
  rules: StaffAllocationRule[],
  getStreamsForGrade?: (grade: string) => string[],
): AllocationRulesSummary {
  const clean = normalizeAllocationRules(rules);
  const grades: string[] = [];
  const streams: string[] = [];
  const subjects: string[] = [];
  const allStreamsGrades: string[] = [];
  for (const rule of clean) {
    grades.push(rule.grade);
    if (isAllStreamsRule(rule)) allStreamsGrades.push(rule.grade);
    expandRuleStreams(rule, getStreamsForGrade ? getStreamsForGrade(rule.grade) : []).forEach((s) => {
      if (s !== ALL_STREAMS) streams.push(s);
    });
    subjects.push(...rule.subjects);
  }
  return {
    ruleCount: clean.length,
    grades: dedupeCaseInsensitive(grades),
    streams: dedupeCaseInsensitive(streams),
    subjects: dedupeCaseInsensitive(subjects),
    allStreamsGrades: dedupeCaseInsensitive(allStreamsGrades),
  };
}

/**
 * Build allocation rules from a legacy staff record (flat fields only).
 * Used when opening the editor for a staff member registered before rules
 * existed: existing `allocations`/`subjectAssignments` are grouped by
 * grade+stream; otherwise subjects are bound to the flat grade/stream lists.
 */
export function rulesFromLegacyStaff(staff: any): StaffAllocationRule[] {
  if (!staff || typeof staff !== 'object') return [];

  const existing = normalizeAllocationRules(staff.allocationRules);
  if (existing.length > 0) return existing;

  const grades = cleanStringList(staff.assignedClasses || staff.assignedGrades || staff.classes || (staff.assignedGrade ? [staff.assignedGrade] : staff.homeroomGrade ? [staff.homeroomGrade] : []));
  const streams = cleanStringList(staff.assignedStreams || staff.streams || (staff.assignedStream ? [staff.assignedStream] : staff.homeroomStream ? [staff.homeroomStream] : [])).filter((s) => normalizeKey(s) !== 'mercury');
  const subjects = extractSubjectLabels(staff.teachingSubjects || staff.subjects || staff.learningAreas || staff.assignedSubjects);

  const rawAllocations: any[] = Array.isArray(staff.subjectAssignments)
    ? staff.subjectAssignments
    : Array.isArray(staff.allocations)
      ? staff.allocations
      : [];

  if (rawAllocations.length > 0) {
    const grouped = new Map<string, StaffAllocationRule>();
    for (const a of rawAllocations) {
      if (!a || typeof a !== 'object') continue;
      const subject = String(a.subject || a.name || '').trim();
      const grade = String(a.grade || a.class || grades[0] || '').trim();
      const stream = String(a.stream || '').trim();
      if (!subject || !grade) continue;
      const key = `${normalizeKey(grade)}|${normalizeKey(stream)}`;
      let rule = grouped.get(key);
      if (!rule) {
        rule = { id: createAllocationRuleId(), grade, streams: stream ? [stream] : [], subjects: [] };
        grouped.set(key, rule);
      }
      if (!rule.subjects.some((s) => normalizeKey(s) === normalizeKey(subject))) rule.subjects.push(subject);
    }
    const rules = Array.from(grouped.values());
    if (rules.length > 0) return rules;
  }

  if (grades.length === 0) return [];
  // Legacy flat coupling: every subject bound to every grade + stream.
  return grades.map((grade) => ({
    id: createAllocationRuleId(),
    grade,
    streams: [...streams],
    subjects: [...subjects],
  }));
}

/**
 * Attach `allocationRules` + all derived legacy fields to a staff record.
 * When the record already carries rules they win; otherwise rules are
 * synthesized from its legacy fields so downstream consumers always see a
 * consistent structured + flat pair. Never mutates the input.
 */
export function withDerivedAllocations<T extends Record<string, any>>(
  staff: T,
  getStreamsForGrade?: (grade: string) => string[],
): T {
  if (!staff || typeof staff !== 'object') return staff;
  const rules = rulesFromLegacyStaff(staff);
  if (rules.length === 0) {
    // No structured rules: still normalize the flat subject fields so any
    // stored object-shaped entries or "[object Object]" residue are
    // cleaned before they reach cards, pills, or the next save/sync.
    const cleanSubjects = extractSubjectLabels(
      staff.subjects || staff.learningAreas || staff.teachingSubjects || staff.assignedSubjects,
    );
    const hadSubjectFields =
      'subjects' in staff || 'learningAreas' in staff || 'teachingSubjects' in staff || 'assignedSubjects' in staff;
    return {
      ...staff,
      allocationRules: [],
      ...(hadSubjectFields
        ? { subjects: cleanSubjects, learningAreas: cleanSubjects, teachingSubjects: cleanSubjects }
        : {}),
    };
  }
  const derived = deriveLegacyAllocationFields(rules, getStreamsForGrade);
  return {
    ...staff,
    allocationRules: derived.allocationRules,
    assignedClasses: derived.assignedClasses,
    assignedGrades: derived.assignedGrades,
    assignedStreams: derived.assignedStreams,
    streams: derived.streams,
    subjects: derived.subjects,
    learningAreas: derived.learningAreas,
    teachingSubjects: derived.teachingSubjects,
    allocations: derived.allocations,
    subjectAssignments: derived.subjectAssignments,
  };
}
