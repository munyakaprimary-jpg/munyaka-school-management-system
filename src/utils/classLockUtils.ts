/**
 * Strict Class Lock & Matching Utilities for Teachers
 *
 * Provides robust parsing and matching for bound class strings like
 * "Grade 8 Jupiter" or "Grade 8 (Jupiter)" against learner records.
 *
 * Allocation-aware helpers (`getStaffAllocationClassOptions`,
 * `getTeacherBoundClass`) read the FULL staff allocation picture —
 * `allocationRules`, `assignedGrades`, `assignedStreams`, `subjects` /
 * `learningAreas` — not just a single legacy homeroom field, so a
 * SUBJECT_TEACHER with grades/streams/subjects on their staff record
 * (e.g. Grade 5 Blue / Grade 6) auto-binds instead of showing
 * "No Class Assigned / UNBOUND".
 */

import { normalizeAllocationRules, expandRuleStreams } from '@/utils/staffAllocationRules';
import { normalizeKey } from '@/utils/caseNormalize';
import { extractSubjectLabels } from '@/utils/subjectLabels';

export interface ParsedClass {
  grade: string;
  stream: string;
}

/**
 * All grade+stream pairs a staff record is allocated to, derived from its
 * independent allocation rules (falling back to legacy flat fields).
 * `['*']` (All Streams) rules contribute the grade with an empty stream,
 * meaning "every stream of this grade".
 */
export function getStaffAllocationPairs(staffRecord: any): ParsedClass[] {
  if (!staffRecord || typeof staffRecord !== 'object') return [];
  const pairs: ParsedClass[] = [];
  const push = (grade: string, stream: string) => {
    const g = String(grade || '').trim();
    const s = String(stream || '').trim();
    if (!g) return;
    if (!pairs.some((p) => p.grade.toLowerCase() === g.toLowerCase() && p.stream.toLowerCase() === s.toLowerCase())) {
      pairs.push({ grade: g, stream: s });
    }
  };

  const rules = Array.isArray(staffRecord.allocationRules) ? staffRecord.allocationRules : [];
  for (const rule of rules) {
    if (!rule || typeof rule !== 'object') continue;
    const grade = String(rule.grade || '').trim();
    if (!grade) continue;
    const streams = Array.isArray(rule.streams) ? rule.streams : [];
    if (streams.length === 0 || streams.includes('*')) {
      push(grade, '');
    } else {
      streams.forEach((s: any) => push(grade, String(s || '')));
    }
  }
  if (pairs.length > 0) return pairs;

  // Legacy fallback: flat assignedClasses / homeroom fields.
  const classes = Array.isArray(staffRecord.assignedClasses) ? staffRecord.assignedClasses : [];
  classes.forEach((c: any) => {
    const parsed = parseBoundClass(String(c || ''));
    if (parsed.grade) push(parsed.grade, parsed.stream);
  });
  if (staffRecord.homeroomGrade) push(String(staffRecord.homeroomGrade), String(staffRecord.homeroomStream || ''));

  // Flat allocation fields: assignedGrades × assignedStreams (and the
  // singular assignedGrade/assignedStream pair). These are the fields
  // the Staff Registry writes for teachers registered before allocation
  // rules existed — they must bind the dashboard too.
  const flatGrades: string[] = [];
  const pushGrade = (g: any) => {
    const v = String(g || '').trim();
    if (v && !flatGrades.some((x) => x.toLowerCase() === v.toLowerCase())) flatGrades.push(v);
  };
  (Array.isArray(staffRecord.assignedGrades) ? staffRecord.assignedGrades : []).forEach(pushGrade);
  pushGrade(staffRecord.assignedGrade);
  pushGrade(staffRecord.grade);
  const flatStreams: string[] = [];
  const pushStream = (s: any) => {
    const v = String(s || '').trim();
    if (v && normalizeKey(v) !== 'mercury' && !flatStreams.some((x) => x.toLowerCase() === v.toLowerCase())) flatStreams.push(v);
  };
  (Array.isArray(staffRecord.assignedStreams) ? staffRecord.assignedStreams : []).forEach(pushStream);
  (Array.isArray(staffRecord.streams) ? staffRecord.streams : []).forEach(pushStream);
  pushStream(staffRecord.assignedStream);
  pushStream(staffRecord.stream);
  if (flatGrades.length > 0) {
    if (flatStreams.length > 0) {
      flatGrades.forEach((g) => flatStreams.forEach((s) => push(g, s)));
    } else {
      flatGrades.forEach((g) => push(g, ''));
    }
  }
  return pairs;
}

/** Display-format a grade for class labels: "5" → "Grade 5", "Grade 5" stays. */
export function formatGradeLabel(grade: string): string {
  const g = String(grade || '').trim();
  if (!g) return '';
  if (/^grade\b/i.test(g)) return g.replace(/\s+/g, ' ');
  if (/^\d+$/.test(g)) return `Grade ${g}`;
  return g;
}

/** Display-format a grade+stream pair as a class label ("Grade 5 Blue"). */
export function formatClassLabel(grade: string, stream: string): string {
  const g = formatGradeLabel(grade);
  const s = String(stream || '').trim();
  return s ? `${g} ${s}`.trim() : g;
}

/**
 * Every concrete class label ("Grade 5 Blue") a staff record is allocated
 * to, derived from `allocationRules` first (expanding `['*']` All-Streams
 * rules against the configured streams for the grade), then from the flat
 * `assignedGrades`/`assignedStreams`/`assignedClasses`/homeroom fields.
 * Case-insensitively deduped, first-seen display casing kept.
 */
export function getStaffAllocationClassOptions(
  staffRecord: any,
  getStreamsForGrade?: (grade: string) => string[],
): string[] {
  if (!staffRecord || typeof staffRecord !== 'object') return [];
  const options: string[] = [];
  const pushLabel = (label: string) => {
    const v = String(label || '').trim();
    if (!v) return;
    if (!options.some((o) => o.toLowerCase() === v.toLowerCase())) options.push(v);
  };

  // 1. Structured allocation rules (source of truth).
  const rules = normalizeAllocationRules(staffRecord.allocationRules);
  for (const rule of rules) {
    const expanded = expandRuleStreams(rule, getStreamsForGrade ? getStreamsForGrade(rule.grade) : []);
    if (expanded.length === 0) {
      pushLabel(formatClassLabel(rule.grade, ''));
    } else {
      expanded.forEach((s) => pushLabel(formatClassLabel(rule.grade, s === '*' ? '' : s)));
    }
  }

  // 2. Flat pairs (assignedGrades × assignedStreams, assignedClasses, homeroom).
  for (const pair of getStaffAllocationPairs(staffRecord)) {
    pushLabel(formatClassLabel(pair.grade, pair.stream));
  }

  // 3. Legacy single fields.
  if (staffRecord.assignedClass) pushLabel(String(staffRecord.assignedClass));
  if (staffRecord.lockedClass) pushLabel(String(staffRecord.lockedClass));
  if (staffRecord.homeroomGrade) {
    pushLabel(formatClassLabel(String(staffRecord.homeroomGrade), String(staffRecord.homeroomStream || '')));
  }
  return options;
}

/**
 * Subjects/learning areas a staff record is allocated to (case-insensitive
 * dedupe). Every source goes through `extractSubjectLabels`, so
 * object-shaped entries contribute their text label and any stored
 * `"[object Object]"` residue is dropped — this is what feeds the
 * Assigned Homeroom Lock subtitle and Allocated Subjects pills.
 */
export function getStaffAllocatedSubjects(staffRecord: any): string[] {
  if (!staffRecord || typeof staffRecord !== 'object') return [];
  const out: string[] = [];
  const seen = new Set<string>();
  const pushAll = (labels: string[]) => {
    for (const label of labels) {
      const key = label.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(label);
    }
  };
  normalizeAllocationRules(staffRecord.allocationRules).forEach((r) => pushAll(extractSubjectLabels(r.subjects)));
  pushAll(extractSubjectLabels(staffRecord.subjects));
  pushAll(extractSubjectLabels(staffRecord.learningAreas));
  pushAll(extractSubjectLabels(staffRecord.teachingSubjects));
  pushAll(extractSubjectLabels(staffRecord.assignedSubjects));
  if (staffRecord.subject) pushAll(extractSubjectLabels(staffRecord.subject));
  return out;
}

/** True when `classLabel` is one of the staff member's own allocated classes. */
export function isAllocatedClass(staffRecord: any, classLabel: string | null | undefined): boolean {
  if (!classLabel) return false;
  const target = parseBoundClass(classLabel);
  if (!target.grade) return false;
  return getStaffAllocationPairs(staffRecord).some((p) => {
    const gradeOk = p.grade.toLowerCase() === target.grade.toLowerCase() || normalizeKey(p.grade) === normalizeKey(target.grade);
    if (!gradeOk) return false;
    // Empty stream on either side = grade-wide allocation.
    return !p.stream || !target.stream || p.stream.toLowerCase() === target.stream.toLowerCase();
  });
}

/**
 * Parses a class string like "Grade 8 Jupiter", "Grade 8 (Jupiter)", or "Grade 8"
 * into a normalized { grade, stream } object.
 * - Case-insensitive
 * - Ignores parentheses
 * - Strips "Grade" keyword
 */
export function parseBoundClass(boundClass: string | null | undefined): ParsedClass {
  if (!boundClass) return { grade: '', stream: '' };

  const raw = String(boundClass).trim();
  if (!raw) return { grade: '', stream: '' };

  // Remove parentheses and their contents if they contain the stream
  let cleaned = raw.replace(/\([^)]*\)/g, '').trim();
  // If parentheses contained the stream, extract it
  const parenMatch = raw.match(/\(([^)]+)\)/);
  const parenStream = parenMatch ? parenMatch[1].trim() : '';

  const parts = cleaned.split(/\s+/);
  let grade = '';
  let stream = '';

  if (parts.length >= 2) {
    stream = parts[parts.length - 1];
    grade = parts.slice(0, parts.length - 1).join(' ');
  } else {
    grade = raw;
  }

  // Normalize grade: strip "Grade" keyword, keep numbers/letters
  const normalizedGrade = grade.replace(/grade/gi, '').replace(/[^a-zA-Z0-9]/g, '').trim();
  const normalizedStream = (stream || parenStream).replace(/[^a-zA-Z0-9]/g, '').trim();

  return {
    grade: normalizedGrade,
    stream: normalizedStream
  };
}

/**
 * Checks if a learner record matches a bound class string.
 * Matches against learner's grade, gradeLevel, class, and stream fields.
 * Case-insensitive, ignores parentheses and extra whitespace.
 */
export function matchesBoundClass(learner: any, boundClass: string | null | undefined): boolean {
  if (!boundClass) return true; // No lock = see all
  if (!learner) return false;

  const target = parseBoundClass(boundClass);
  if (!target.grade && !target.stream) return true;

  // Gather candidate grade strings from the learner record
  const learnerGradeRaw = String(
    learner?.grade || learner?.gradeLevel || learner?.class || learner?.currentGrade || ''
  ).trim();
  const learnerStreamRaw = String(learner?.stream || '').trim();

  // Parse learner's class similarly
  const learnerParsed = parseBoundClass(
    learnerGradeRaw + (learnerStreamRaw ? ' ' + learnerStreamRaw : '')
  );

  // Grade matching: exact or substring inclusion
  const gradeMatches = !target.grade ||
    learnerParsed.grade === target.grade ||
    learnerParsed.grade.includes(target.grade) ||
    target.grade.includes(learnerParsed.grade);

  // Stream matching: exact or substring inclusion (if target stream is specified)
  const streamMatches = !target.stream ||
    !learnerParsed.stream ||
    learnerParsed.stream === target.stream ||
    learnerParsed.stream.includes(target.stream) ||
    target.stream.includes(learnerParsed.stream);

  return gradeMatches && streamMatches;
}

/**
 * Extracts the bound class info from a teacher's session/localStorage record.
 * Checks multiple sources: user object, matchedStaffRecord, localStorage.
 */
export function getTeacherBoundClass(user: any, staffRecord: any): string | null {
  // Priority order for bound class sources. Explicit locks win, then the
  // full allocation picture (allocationRules / assignedGrades /
  // assignedStreams / assignedClasses / homeroom) from BOTH the session
  // user and the staff record — a teacher with allocations on their staff
  // record must auto-bind even when the session only carries a role.
  const sources = [
    user?.lockedClass,
    staffRecord?.lockedClass,
    user?.assignedClass,
    staffRecord?.assignedClass,
    user?.homeroomGrade && user?.homeroomStream ? `${user.homeroomGrade} ${user.homeroomStream}` : null,
    staffRecord?.homeroomGrade && staffRecord?.homeroomStream ? `${staffRecord.homeroomGrade} ${staffRecord.homeroomStream}` : null,
    Array.isArray(user?.assignedClasses) && user.assignedClasses.length > 0 ? user.assignedClasses[0] : null,
    Array.isArray(staffRecord?.assignedClasses) && staffRecord.assignedClasses.length > 0 ? staffRecord.assignedClasses[0] : null,
    // Independent allocation rules: first concrete grade+stream pair.
    (() => {
      const pair = getStaffAllocationPairs(staffRecord).find((p) => p.stream);
      return pair ? formatClassLabel(pair.grade, pair.stream) : null;
    })(),
    (() => {
      const pair = getStaffAllocationPairs(user).find((p) => p.stream);
      return pair ? formatClassLabel(pair.grade, pair.stream) : null;
    })(),
    // Grade-wide allocations (no stream): still a real binding.
    (() => {
      const pair = getStaffAllocationPairs(staffRecord)[0];
      return pair ? formatClassLabel(pair.grade, pair.stream) : null;
    })(),
    (() => {
      const pair = getStaffAllocationPairs(user)[0];
      return pair ? formatClassLabel(pair.grade, pair.stream) : null;
    })(),
  ].filter(Boolean) as string[];

  // Ignore generic placeholders
  const placeholders = ['Grade 1 Blue', 'Grade 1', 'All Grades', 'all', ''];
  for (const src of sources) {
    if (!placeholders.includes(src)) return src;
  }

  return null;
}