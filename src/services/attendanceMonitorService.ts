/**
 * attendanceMonitorService.ts — Real attendance aggregation for the
 * Attendance Monitor page.
 *
 * The monitor previously built its rows from the staff directory alone
 * with a hardcoded "Not Marked" status, so PRESENT / DEPARTED /
 * EARLY DEPARTURE always showed 0 even when attendance records existed.
 * This service reads EVERY attendance source the app writes to and
 * merges the evidence per staff member:
 *
 *   Staff sources (localStorage, read fresh on every call):
 *     • munyaka_master_staff_register_{date}   — daily master register
 *       { [staffId]: { staffId, staffName, morning?, afternoon?, date } }
 *     • munyaka_staff_attendance_{userId}      — personal check-in history
 *       { [date]: { morning?, afternoon? } }
 *     • munyaka_teacher_attendance             — clock-in/out records
 *       [{ teacherId, date, status, arrivalTime, departureTime, earlyDepartureReason }]
 *     • munyaka_teacher_checkins / munyaka_staff_checkins — check-in arrays
 *     • munyaka_checkin_{date}_{slug}          — granular per-record check-ins
 *       (also mirrored to Firestore schools/{schoolId}/checkins/{key})
 *     • munyaka_pending_sync                   — offline outbox payloads
 *     • munyaka_central_db.attendance / .checkIns — central DB envelopes
 *
 *   Learner sources (diagnostics only — never mixed into staff counts):
 *     • roll_call_records / munyaka_roll_call / school_attendance_v1
 *     • munyaka_attendance_records (array or map)
 *     • munyaka_attendance_v2_{grade}_{stream}_{date} registers
 *     • munyaka_attendance_records_{grade}_{stream}_{date} per-class keys
 *     • munyaka_attendance / attendance_records / student_attendance /
 *       attendance / daily_roll_call / roll_call / school_attendance_logs
 *
 * Date matching is format-agnostic via `@/utils/dateKeys`: YYYY-MM-DD,
 * DD/MM/YYYY, MM/DD/YYYY, slash vs. dash, missing leading zeros, ISO
 * datetimes (EAT + UTC), compact YYYYMMDD and dates embedded in
 * composite storage keys all match the canonical query date.
 *
 * Status derivation (per staff member, highest-precedence evidence wins),
 * driven by the configurable `settings.attendanceRules` (Settings →
 * Security & Auth → Staff Arrival, Departure & Early Departure Rules):
 *   • EARLY DEPARTURE — flagged early departure, or ANY checkout
 *     strictly before the configured shift end (no buffer window), or
 *     an explicit early-departure reason.
 *   • DEPARTED        — checked out at/after the configured shift end.
 *   • PRESENT         — checked in / marked present or late, no checkout.
 *     (Arrival after expected arrival + late threshold is flagged late.)
 *   • ABSENT          — explicitly marked absent/excused.
 *   • NOT MARKED      — no evidence for the queried date.
 *
 * This module only READS. It never writes storage, so all anti-wipe
 * guards, tombstones and sync safeguards elsewhere stay untouched.
 */

import {
  dateKeyCandidates,
  normalizeDateKey,
  extractDateKey,
  eatTodayKey,
  formatTimeDisplay,
  isBeforeEarlyDepartureCutoff,
  isLateArrival,
  parseTimeToMinutes,
  SHIFT_END_MINUTES,
} from '@/utils/dateKeys';
import { normalizeKey } from '@/utils/caseNormalize';
import { capitalizeWords } from '@/utils/capitalize';
import { getStaffMaster, isTeachingRole, type MasterStaffRecord } from '@/services/staffMasterService';
import { getLocalStorage, tryParse } from '@/utils/storageUtils';
import {
  readAttendanceRules,
  type AttendanceRules,
} from '@/utils/schoolSettings';

// ─── Public types ─────────────────────────────────────────────────────────────

export type MonitorStatus = 'Present' | 'Departed' | 'Early Departure' | 'Absent' | 'Not Marked';

export interface MonitorRow {
  /** Stable unique React key: staff id (or evidence identity). */
  id: string;
  teacherName: string;
  department: string;
  /** Canonical YYYY-MM-DD query date this row was computed for. */
  date: string;
  arrival: string;
  departure: string;
  status: MonitorStatus;
  /** True when arrival was after expected arrival + late threshold. */
  isLate?: boolean;
  earlyDepartureReason?: string;
  /** Which source(s) supplied evidence for this row (diagnostics). */
  sources: string[];
}

export interface SourceDiagnostic {
  /** Human-readable source label. */
  label: string;
  /** Records found for the queried date in this source. */
  matched: number;
  /** Records found across all dates in this source. */
  total: number;
}

export interface LearnerDiagnostic {
  present: number;
  absent: number;
  late: number;
  excused: number;
  /** Distinct learners with any status for the queried date. */
  marked: number;
  /** Roll-call register documents matched for the queried date. */
  registers: number;
  /** Per-source matched counts (diagnostics). */
  sources: SourceDiagnostic[];
}

export interface MonitorSnapshot {
  /** Canonical query date (YYYY-MM-DD). */
  queryDate: string;
  rows: MonitorRow[];
  presentCount: number;
  departedCount: number;
  earlyDepartureCount: number;
  absentCount: number;
  notMarkedCount: number;
  /** Staff whose arrival exceeded expected arrival + late threshold. */
  lateCount: number;
  /** The configured rules this snapshot was evaluated against. */
  attendanceRules: AttendanceRules;
  /** Teaching staff in the directory (rows before evidence-only extras). */
  directoryCount: number;
  /** Staff with any evidence for the queried date. */
  evidenceCount: number;
  /** Per-source matched/total counts for staff sources. */
  staffSources: SourceDiagnostic[];
  /** Learner roll-call diagnostics for the same date (separate bucket). */
  learners: LearnerDiagnostic;
  /** Canonical dates that have any attendance evidence, newest first. */
  availableDates: string[];
  /** ISO timestamp of when this snapshot was computed. */
  computedAt: string;
}

export interface ExtraCheckIn {
  date?: unknown;
  staffId?: unknown;
  staffName?: unknown;
  checkInTime?: unknown;
  checkOutTime?: unknown;
  [key: string]: unknown;
}

// ─── Internal evidence model ──────────────────────────────────────────────────

type EvidenceKind =
  | 'present'
  | 'late'
  | 'absent'
  | 'excused'
  | 'departed'
  | 'early_departure'
  | 'checked_in'
  | 'checked_out';

interface StaffEvidence {
  kind: EvidenceKind;
  /** Lower = stronger. Explicit flags beat inferred times. */
  precedence: number;
  arrival?: string;
  departure?: string;
  earlyReason?: string;
  source: string;
}

interface StaffBucket {
  /** Directory record when the person is in the staff master. */
  directory?: MasterStaffRecord;
  /** Display name fallback from evidence. */
  evidenceName?: string;
  evidence: StaffEvidence[];
}

/** Attendance rules with pre-parsed minute-of-day determinants. */
interface ResolvedRules extends AttendanceRules {
  expectedArrivalMinutes: number;
  shiftEndMinutes: number;
}

const MASTER_REGISTER_PREFIX = 'munyaka_master_staff_register_';
const PERSONAL_PREFIX = 'munyaka_staff_attendance_';
const CHECKIN_PREFIX = 'munyaka_checkin_';
const ATTENDANCE_V2_PREFIX = 'munyaka_attendance_v2_';
const ATTENDANCE_RECORDS_CLASS_PREFIX = 'munyaka_attendance_records_';

const LEARNER_ARRAY_KEYS = [
  'munyaka_attendance_records',
  'munyaka_attendance',
  'attendance_records',
  'student_attendance',
  'attendance',
  'daily_roll_call',
  'school_attendance_logs',
] as const;

const LEARNER_MAP_KEYS = [
  'roll_call_records',
  'munyaka_roll_call',
  'school_attendance_v1',
  'roll_call',
] as const;

// ─── Small helpers ────────────────────────────────────────────────────────────

function readKey(ls: Storage, key: string): unknown {
  try {
    return tryParse<unknown>(ls.getItem(key));
  } catch {
    return null;
  }
}

function asRecord(value: unknown): Record<string, any> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, any>)
    : null;
}

function asArray(value: unknown): any[] {
  if (Array.isArray(value)) return value;
  const rec = asRecord(value);
  if (rec) return Object.values(rec);
  return [];
}

function str(value: unknown): string {
  if (value === null || value === undefined) return '';
  const s = String(value).trim();
  if (s === 'null' || s === 'undefined' || s === '[object Object]') return '';
  return s;
}

/** Identity keys for a staff member — matched case-insensitively. */
function identityKeysOf(person: {
  id?: unknown;
  staffId?: unknown;
  teacherId?: unknown;
  tscNumber?: unknown;
  tsc_number?: unknown;
  canonicalId?: unknown;
  name?: unknown;
  fullName?: unknown;
  staffName?: unknown;
  teacherName?: unknown;
  email?: unknown;
}): string[] {
  const keys = new Set<string>();
  const push = (v: unknown) => {
    const k = normalizeKey(v);
    if (k) keys.add(k);
  };
  push(person.id);
  push(person.staffId);
  push(person.teacherId);
  push(person.tscNumber);
  push(person.tsc_number);
  push(person.canonicalId);
  push(person.name);
  push(person.fullName);
  push(person.staffName);
  push(person.teacherName);
  push(person.email);
  return Array.from(keys);
}

function slugKey(value: unknown): string {
  return normalizeKey(value).replace(/[\s_]+/g, '-');
}

function nameKey(value: unknown): string {
  return normalizeKey(value);
}

/** Normalize a raw status token to an evidence kind (or null). */
function statusKind(raw: unknown): EvidenceKind | null {
  const s = normalizeKey(raw).replace(/[\s-]+/g, '_');
  if (!s) return null;
  if (s === 'p' || s === 'present' || s === 'checked_in' || s === 'checkin' || s === 'check_in' || s === 'in') return 'present';
  if (s === 'l' || s === 'late') return 'late';
  if (s === 'a' || s === 'absent') return 'absent';
  if (s === 'e' || s === 'excused') return 'excused';
  if (s === 'departed' || s === 'checked_out' || s === 'checkout' || s === 'check_out' || s === 'out' || s === 'left') return 'departed';
  if (s === 'early_departure' || s === 'early' || s === 'early_leave') return 'early_departure';
  return null;
}

function isEarlyFlag(rec: Record<string, any>): boolean {
  return (
    rec.earlyDeparture === true ||
    rec.isEarlyDeparture === true ||
    rec.early_departure === true ||
    normalizeKey(rec.departureStatus) === 'early_departure' ||
    normalizeKey(rec.departureType) === 'early' ||
    normalizeKey(rec.checkOutType) === 'early' ||
    // Standalone Early Departure card evidence: an explicit reason or
    // timestamp stamped by the card (even if a legacy writer dropped
    // the boolean flags) still classifies as an early departure.
    Boolean(str(rec.earlyDepartureReason || rec.early_departure_reason)) ||
    Boolean(str(rec.earlyDepartureTime || rec.early_departure_time))
  );
}

/** Standalone Early Departure timestamp (top-level card field). */
function earlyTimeOf(rec: Record<string, any>): string {
  return str(
    rec.earlyDepartureTime ||
      rec.early_departure_time ||
      rec.departureTime ||
      rec.departure_time ||
      rec.checkOutTime ||
      rec.checkoutTime,
  );
}

function earlyReasonOf(rec: Record<string, any>): string {
  return str(
    rec.earlyDepartureReason ||
      rec.early_departure_reason ||
      rec.earlyReason ||
      rec.departureReason ||
      rec.reason,
  );
}

function pushEvidence(
  buckets: Map<string, StaffBucket>,
  identity: { id?: unknown; staffId?: unknown; teacherId?: unknown; tscNumber?: unknown; tsc_number?: unknown; canonicalId?: unknown; name?: unknown; fullName?: unknown; staffName?: unknown; teacherName?: unknown; email?: unknown },
  evidence: StaffEvidence,
): void {
  const keys = identityKeysOf(identity);
  if (keys.length === 0) return;
  let bucket: StaffBucket | undefined;
  for (const k of keys) {
    const existing = buckets.get(k);
    if (existing) {
      bucket = existing;
      break;
    }
  }
  if (!bucket) {
    bucket = { evidence: [] };
    for (const k of keys) buckets.set(k, bucket);
  } else {
    for (const k of keys) {
      if (!buckets.has(k)) buckets.set(k, bucket);
    }
  }
  bucket.evidence.push(evidence);
  const displayName = str(identity.name || identity.fullName || identity.staffName || identity.teacherName);
  if (displayName && !bucket.evidenceName) bucket.evidenceName = displayName;
}

/** Session evidence from a `{ status, time }` pair (morning/afternoon). */
function sessionEvidence(
  session: unknown,
  sessionName: 'morning' | 'afternoon',
  source: string,
  rules: ResolvedRules,
): StaffEvidence | null {
  const rec = asRecord(session);
  if (!rec) {
    // Bare status strings ("P", "present") also occur in some registers.
    const kind = statusKind(session);
    if (!kind) return null;
    return { kind, precedence: 6, source };
  }
  const kind = statusKind(rec.status);
  const time = str(rec.time || rec.timestamp || rec.at);
  const earlyReason = earlyReasonOf(rec);
  if (isEarlyFlag(rec) || kind === 'early_departure') {
    // Fallback: a session stamped by the standalone Early Departure card
    // may carry the timestamp/reason only on the parent record fields
    // (earlyDepartureTime / earlyDepartureReason) — surface them here so
    // the row still shows the departure time and reason.
    const fallbackTime = time || earlyTimeOf(rec);
    return { kind: 'early_departure', precedence: 1, departure: fallbackTime || undefined, earlyReason: earlyReason || undefined, source };
  }
  if (kind === 'departed') {
    // Afternoon "departed" is a normal checkout unless the time is before
    // the official shift end — ANY checkout strictly before shift end is
    // an Early Departure (no buffer window).
    if (
      sessionName === 'afternoon' &&
      time &&
      isBeforeEarlyDepartureCutoff(time, rules.shiftEndMinutes)
    ) {
      return { kind: 'early_departure', precedence: 2, departure: time, earlyReason: earlyReason || undefined, source };
    }
    return { kind: 'departed', precedence: 3, departure: time || undefined, source };
  }
  if (kind === 'present' || kind === 'late') {
    return {
      kind,
      precedence: sessionName === 'morning' ? 4 : 5,
      arrival: sessionName === 'morning' ? time || undefined : undefined,
      departure: sessionName === 'afternoon' ? time || undefined : undefined,
      source,
    };
  }
  if (kind === 'absent' || kind === 'excused') {
    return { kind, precedence: 7, source };
  }
  // Session object with a time but no recognizable status = checked in/out.
  if (time) {
    return sessionName === 'morning'
      ? { kind: 'checked_in', precedence: 6, arrival: time, source }
      : { kind: 'checked_out', precedence: 6, departure: time, source };
  }
  return null;
}

/** Evidence from a flat clock-in/out record (teacher attendance / check-ins). */
function flatRecordEvidence(rec: Record<string, any>, source: string, rules: ResolvedRules): StaffEvidence[] {
  const out: StaffEvidence[] = [];
  const arrivalRaw = rec.arrivalTime || rec.arrival_time || rec.checkInTime || rec.checkinTime || rec.checkIn || rec.clockInTime || rec.inTime;
  const departureRaw = rec.departureTime || rec.departure_time || rec.checkOutTime || rec.checkoutTime || rec.checkOut || rec.clockOutTime || rec.outTime;
  const arrival = str(arrivalRaw);
  const departure = str(departureRaw);
  const kind = statusKind(rec.status);
  const earlyReason = earlyReasonOf(rec);
  const early = isEarlyFlag(rec) || kind === 'early_departure';

  if (early) {
    // Fallback: standalone Early Departure submissions may carry the
    // timestamp only in `earlyDepartureTime` (no checkOutTime) — use it
    // as the departure time so the Monitor/Register show it.
    const earlyDeparture = departure || earlyTimeOf(rec);
    out.push({
      kind: 'early_departure',
      precedence: 1,
      arrival: arrival || undefined,
      departure: earlyDeparture || undefined,
      earlyReason: earlyReason || undefined,
      source,
    });
    return out;
  }

  if (departure) {
    // Strict rule: any checkout strictly before the official shift end
    // is an Early Departure; at/after shift end is Departed.
    if (isBeforeEarlyDepartureCutoff(departure, rules.shiftEndMinutes)) {
      out.push({
        kind: 'early_departure',
        precedence: 2,
        arrival: arrival || undefined,
        departure,
        earlyReason: earlyReason || undefined,
        source,
      });
    } else {
      out.push({
        kind: 'departed',
        precedence: 3,
        arrival: arrival || undefined,
        departure,
        source,
      });
    }
    return out;
  }

  if (kind === 'departed') {
    out.push({ kind: 'departed', precedence: 3, arrival: arrival || undefined, source });
    return out;
  }

  if (arrival || kind === 'present' || kind === 'late') {
    out.push({
      kind: kind === 'late' ? 'late' : 'checked_in',
      precedence: kind === 'late' ? 5 : 4,
      arrival: arrival || undefined,
      source,
    });
    return out;
  }

  if (kind === 'absent' || kind === 'excused') {
    out.push({ kind, precedence: 7, source });
  }

  return out;
}

/** Resolve the winning status + times from all evidence for one person. */
function resolveBucket(bucket: StaffBucket, rules: ResolvedRules): {
  status: MonitorStatus;
  arrival: string;
  departure: string;
  isLate: boolean;
  earlyDepartureReason?: string;
  sources: string[];
} {
  const sorted = [...bucket.evidence].sort((a, b) => a.precedence - b.precedence);
  const sources = Array.from(new Set(sorted.map((e) => e.source)));

  const firstTime = (pick: (e: StaffEvidence) => string | undefined): string => {
    for (const e of sorted) {
      const v = pick(e);
      if (v) return formatTimeDisplay(v);
    }
    return '-';
  };

  const arrival = firstTime((e) => e.arrival);
  const departure = firstTime((e) => e.departure);
  const winner = sorted[0];

  // Late determinant: arrival after expected arrival + late threshold
  // (or an explicit "late" evidence kind) — flagged on the row while the
  // status itself stays Present/Departed per the checkout evidence.
  const arrivalRaw = sorted.find((e) => e.arrival)?.arrival;
  const isLate =
    sorted.some((e) => e.kind === 'late') ||
    isLateArrival(arrivalRaw, rules.expectedArrivalMinutes, rules.lateThresholdMinutes);

  if (!winner) {
    return { status: 'Not Marked', arrival: '-', departure: '-', isLate: false, sources };
  }

  switch (winner.kind) {
    case 'early_departure': {
      const reasonEv = sorted.find((e) => e.earlyReason);
      return {
        status: 'Early Departure',
        arrival,
        departure,
        isLate,
        earlyDepartureReason: reasonEv?.earlyReason,
        sources,
      };
    }
    case 'departed':
    case 'checked_out':
      return { status: 'Departed', arrival, departure, isLate, sources };
    case 'present':
    case 'late':
    case 'checked_in':
      return { status: 'Present', arrival, departure, isLate, sources };
    case 'absent':
    case 'excused':
      return { status: 'Absent', arrival, departure, isLate, sources };
    default:
      return { status: 'Not Marked', arrival, departure, isLate, sources };
  }
}

// ─── Learner roll-call parsing ────────────────────────────────────────────────

interface LearnerBucket {
  present: boolean;
  absent: boolean;
  late: boolean;
  excused: boolean;
}

function learnerStatusKind(raw: unknown): 'present' | 'absent' | 'late' | 'excused' | null {
  const s = normalizeKey(raw).replace(/[\s-]+/g, '_');
  if (s === 'p' || s === 'present') return 'present';
  if (s === 'a' || s === 'absent') return 'absent';
  if (s === 'l' || s === 'late') return 'late';
  if (s === 'e' || s === 'excused') return 'excused';
  return null;
}

function markLearner(
  map: Map<string, LearnerBucket>,
  learnerId: unknown,
  kind: 'present' | 'absent' | 'late' | 'excused',
): void {
  const id = normalizeKey(learnerId);
  if (!id) return;
  const bucket = map.get(id) ?? { present: false, absent: false, late: false, excused: false };
  bucket[kind] = true;
  map.set(id, bucket);
}

/**
 * Walk one learner attendance value (register document, flat record, or
 * per-learner session map) and mark learner statuses. `dateHint` is the
 * canonical date extracted from the storage key when the record itself
 * carries no date field.
 */
function walkLearnerValue(
  value: unknown,
  dateHint: string | null,
  queryDate: string,
  map: Map<string, LearnerBucket>,
  dates: Set<string>,
): number {
  let matched = 0;
  const rec = asRecord(value);
  if (!rec) return 0;

  const ownDate = normalizeDateKey(rec.date || rec.attendanceDate || rec.day);
  const effectiveDate = ownDate ?? dateHint;
  const candidates = dateKeyCandidates(rec.date || rec.attendanceDate || rec.day);
  if (effectiveDate) {
    for (const c of candidates.length > 0 ? candidates : [effectiveDate]) dates.add(c);
  }
  const onQueryDate = effectiveDate !== null && dateKeysInclude(candidates, effectiveDate, queryDate);

  // Register document: { students: { [id]: { morning, afternoon, status } } }
  const studentsObj = asRecord(rec.students) || asRecord(rec.learners) || asRecord(rec.records);
  if (studentsObj) {
    let anyStatus = false;
    for (const [learnerId, entry] of Object.entries(studentsObj)) {
      const e = asRecord(entry);
      if (!e) {
        const k = learnerStatusKind(entry);
        if (k) {
          anyStatus = true;
          if (onQueryDate) markLearner(map, learnerId, k);
        }
        continue;
      }
      const kinds = [
        learnerStatusKind(e.morning ?? e.morningStatus),
        learnerStatusKind(e.afternoon ?? e.afternoonStatus),
        learnerStatusKind(e.status),
      ];
      for (const k of kinds) {
        if (k) {
          anyStatus = true;
          if (onQueryDate) markLearner(map, learnerId, k);
        }
      }
    }
    if (anyStatus && onQueryDate) matched += 1;
    return matched;
  }

  // Flat per-learner record.
  const learnerId = rec.learnerId || rec.studentId || rec.id || rec.admissionNumber || rec.admissionNo || rec.admNo;
  const kinds = [
    learnerStatusKind(rec.morning ?? rec.morningStatus),
    learnerStatusKind(rec.afternoon ?? rec.afternoonStatus),
    learnerStatusKind(rec.status),
  ].filter(Boolean) as Array<'present' | 'absent' | 'late' | 'excused'>;
  if (learnerId && kinds.length > 0) {
    if (onQueryDate) {
      for (const k of kinds) markLearner(map, learnerId, k);
      matched += 1;
    }
    return matched;
  }

  // Session register map: { [learnerId]: 'P' | 'A' | 'L' | 'E' }
  const metaKeys = new Set(['session', 'class', 'stream', 'date', 'savedAt', 'grade', 'updatedAt', 'markedBy']);
  let mapMatched = 0;
  for (const [key, entry] of Object.entries(rec)) {
    if (metaKeys.has(key)) continue;
    const k = learnerStatusKind(entry) ?? learnerStatusKind(asRecord(entry)?.status);
    if (k && onQueryDate) {
      markLearner(map, key, k);
      mapMatched += 1;
    }
  }
  return matched + mapMatched;
}

function dateKeysInclude(candidates: string[], effectiveDate: string, queryDate: string): boolean {
  if (candidates.length > 0) return candidates.includes(queryDate);
  return effectiveDate === queryDate;
}

// ─── Main snapshot builder ────────────────────────────────────────────────────

/**
 * Build the Attendance Monitor snapshot for `queryDateInput` (any
 * supported date format). Reads localStorage fresh on every call and
 * merges any Firestore check-ins supplied via `extraCheckIns`.
 */
export interface BuildSnapshotOptions {
  /**
   * Include EVERY staff-directory entry (teaching + non-teaching) instead
   * of teaching staff only. The Staff Attendance Register covers the full
   * 18-person directory, so it opts in; the Attendance Monitor keeps its
   * teaching-only scope by default.
   */
  includeAllStaff?: boolean;
}

export function buildAttendanceMonitorSnapshot(
  queryDateInput: string,
  extraCheckIns: ExtraCheckIn[] = [],
  rulesOverride?: AttendanceRules,
  options?: BuildSnapshotOptions,
): MonitorSnapshot {
  const queryDate = normalizeDateKey(queryDateInput) ?? eatTodayKey();
  const ls = getLocalStorage();
  const availableDates = new Set<string>();
  const staffSources: SourceDiagnostic[] = [];
  const buckets = new Map<string, StaffBucket>();

  // Configured determinants (settings.attendanceRules) — read fresh on
  // every snapshot so a Settings save takes effect immediately.
  const attendanceRules = rulesOverride ?? readAttendanceRules();
  const rules: ResolvedRules = {
    ...attendanceRules,
    expectedArrivalMinutes:
      parseTimeToMinutes(attendanceRules.expectedArrivalTime) ?? 7 * 60 + 30,
    shiftEndMinutes:
      parseTimeToMinutes(attendanceRules.shiftEndTime) ?? SHIFT_END_MINUTES,
  };

  const noteDates = (value: unknown) => {
    for (const c of dateKeyCandidates(value)) availableDates.add(c);
  };
  const onDate = (value: unknown): boolean => dateKeyCandidates(value).includes(queryDate);

  // ── 1. Staff directory (teaching staff only, as before) ──────────────────
  // The Staff Attendance Register passes includeAllStaff so its rows and
  // NOT CHECKED IN count cover the full directory (all 18 staff), while
  // the Attendance Monitor keeps its teaching-only scope.
  let directory: MasterStaffRecord[] = [];
  try {
    const allStaff = getStaffMaster();
    directory = options?.includeAllStaff
      ? allStaff
      : allStaff.filter((s) => isTeachingRole(s.systemRole || s.role || ''));
  } catch {
    directory = [];
  }
  for (const person of directory) {
    const bucket: StaffBucket = { directory: person, evidence: [] };
    for (const k of identityKeysOf(person)) buckets.set(k, bucket);
  }

  if (!ls) {
    return finalizeSnapshot(queryDate, buckets, directory.length, staffSources, emptyLearners(), availableDates, rules);
  }

  // ── 2. Master staff register for the queried date ────────────────────────
  {
    let matched = 0;
    let total = 0;
    // Exact canonical key first, then any same-date variant keys.
    const candidateKeys = new Set<string>([`${MASTER_REGISTER_PREFIX}${queryDate}`]);
    for (let i = 0; i < ls.length; i++) {
      const key = ls.key(i);
      if (key && key.startsWith(MASTER_REGISTER_PREFIX)) {
        const keyDate = extractDateKey(key.slice(MASTER_REGISTER_PREFIX.length));
        if (keyDate) availableDates.add(keyDate);
        if (keyDate === queryDate) candidateKeys.add(key);
      }
    }
    for (const key of candidateKeys) {
      const register = asRecord(readKey(ls, key));
      if (!register) continue;
      const entries = Object.values(register);
      total += entries.length;
      for (const entry of entries) {
        const rec = asRecord(entry);
        if (!rec) continue;
        noteDates(rec.date);
        if (rec.date && !onDate(rec.date) && extractDateKey(key) !== queryDate) continue;
        const morning = sessionEvidence(rec.morning, 'morning', 'Master register', rules);
        const afternoon = sessionEvidence(rec.afternoon, 'afternoon', 'Master register', rules);
        const flat = flatRecordEvidence(rec, 'Master register', rules);
        const evs = [...(morning ? [morning] : []), ...(afternoon ? [afternoon] : []), ...flat];
        // Standalone Early Departure card: top-level flags on the master
        // register row (independent of the afternoon session) count as
        // precedence-1 early-departure evidence with the card's reason.
        if (isEarlyFlag(rec) && !evs.some((e) => e.kind === 'early_departure')) {
          evs.push({
            kind: 'early_departure',
            precedence: 1,
            departure: earlyTimeOf(rec) || afternoon?.departure || undefined,
            earlyReason: earlyReasonOf(rec) || undefined,
            source: 'Master register',
          });
        }
        if (evs.length === 0) continue;
        matched += 1;
        for (const ev of evs) {
          pushEvidence(buckets, rec, ev);
        }
      }
    }
    staffSources.push({ label: 'Master staff register', matched, total });
  }

  // ── 3. Personal staff attendance histories ───────────────────────────────
  {
    let matched = 0;
    let total = 0;
    for (let i = 0; i < ls.length; i++) {
      const key = ls.key(i);
      if (!key || !key.startsWith(PERSONAL_PREFIX)) continue;
      const history = asRecord(readKey(ls, key));
      if (!history) continue;
      const userId = key.slice(PERSONAL_PREFIX.length);
      for (const [dateKey, dayValue] of Object.entries(history)) {
        const canonical = normalizeDateKey(dateKey);
        if (canonical) availableDates.add(canonical);
        total += 1;
        if (canonical !== queryDate) continue;
        const day = asRecord(dayValue);
        if (!day) continue;
        const morning = sessionEvidence(day.morning, 'morning', 'Personal check-in', rules);
        const afternoon = sessionEvidence(day.afternoon, 'afternoon', 'Personal check-in', rules);
        const evs = [...(morning ? [morning] : []), ...(afternoon ? [afternoon] : [])];
        // Standalone Early Departure card: top-level flags on the day
        // record (independent of the afternoon session) count as
        // precedence-1 early-departure evidence.
        if (isEarlyFlag(day)) {
          evs.push({
            kind: 'early_departure',
            precedence: 1,
            departure:
              str(day.earlyDepartureTime) ||
              str(day.departureTime) ||
              str(day.checkOutTime) ||
              afternoon?.departure ||
              undefined,
            earlyReason: earlyReasonOf(day) || undefined,
            source: 'Personal check-in',
          });
        }
        if (evs.length === 0) continue;
        matched += 1;
        for (const ev of evs) {
          pushEvidence(buckets, { id: userId }, ev);
        }
      }
    }
    staffSources.push({ label: 'Personal check-in history', matched, total });
  }

  // ── 4. Teacher attendance clock-in/out records ───────────────────────────
  {
    let matched = 0;
    let total = 0;
    const records = asArray(readKey(ls, 'munyaka_teacher_attendance'));
    for (const entry of records) {
      const rec = asRecord(entry);
      if (!rec) continue;
      total += 1;
      noteDates(rec.date);
      if (!onDate(rec.date)) continue;
      const evs = flatRecordEvidence(rec, 'Teacher attendance', rules);
      if (evs.length === 0) continue;
      matched += 1;
      for (const ev of evs) pushEvidence(buckets, rec, ev);
    }
    staffSources.push({ label: 'Teacher attendance', matched, total });
  }

  // ── 5. Teacher / staff check-in arrays ───────────────────────────────────
  for (const [storageKey, label] of [
    ['munyaka_teacher_checkins', 'Teacher check-ins'],
    ['munyaka_staff_checkins', 'Staff check-ins'],
  ] as const) {
    let matched = 0;
    let total = 0;
    const records = asArray(readKey(ls, storageKey));
    for (const entry of records) {
      const rec = asRecord(entry);
      if (!rec) continue;
      total += 1;
      const recDate = rec.date || rec.checkInDate || rec.timestamp || rec.updatedAt || rec.createdAt;
      noteDates(recDate);
      if (!onDate(recDate)) continue;
      const evs = flatRecordEvidence(rec, label, rules);
      // Check-in arrays sometimes carry morning/afternoon sessions instead.
      const morning = sessionEvidence(rec.morning, 'morning', label, rules);
      const afternoon = sessionEvidence(rec.afternoon, 'afternoon', label, rules);
      const all = [...evs, ...(morning ? [morning] : []), ...(afternoon ? [afternoon] : [])];
      // Standalone Early Departure card evidence on the flat record.
      if (isEarlyFlag(rec) && !all.some((e) => e.kind === 'early_departure')) {
        all.push({
          kind: 'early_departure',
          precedence: 1,
          departure: earlyTimeOf(rec) || afternoon?.departure || undefined,
          earlyReason: earlyReasonOf(rec) || undefined,
          source: label,
        });
      }
      if (all.length === 0) continue;
      matched += 1;
      for (const ev of all) pushEvidence(buckets, rec, ev);
    }
    staffSources.push({ label, matched, total });
  }

  // ── 6. Granular per-record check-ins (localStorage mirror) ───────────────
  {
    let matched = 0;
    let total = 0;
    for (let i = 0; i < ls.length; i++) {
      const key = ls.key(i);
      if (!key || !key.startsWith(CHECKIN_PREFIX)) continue;
      const rec = asRecord(readKey(ls, key));
      if (!rec) continue;
      total += 1;
      const keyDate = extractDateKey(key.slice(CHECKIN_PREFIX.length));
      if (keyDate) availableDates.add(keyDate);
      const recDate = rec.date || keyDate;
      noteDates(recDate);
      if (!onDate(recDate)) continue;
      const evs = flatRecordEvidence(rec, 'Granular check-in', rules);
      if (evs.length === 0) continue;
      matched += 1;
      for (const ev of evs) pushEvidence(buckets, rec, ev);
    }
    staffSources.push({ label: 'Granular check-ins (local)', matched, total });
  }

  // ── 7. Firestore check-ins supplied by the page subscription ─────────────
  {
    let matched = 0;
    let total = 0;
    for (const entry of extraCheckIns) {
      const rec = entry as Record<string, any>;
      total += 1;
      noteDates(rec.date);
      if (!onDate(rec.date)) continue;
      const evs = flatRecordEvidence(rec, 'Firestore check-ins', rules);
      if (evs.length === 0) continue;
      matched += 1;
      for (const ev of evs) pushEvidence(buckets, rec, ev);
    }
    staffSources.push({ label: 'Firestore check-ins', matched, total });
  }

  // ── 8. Offline outbox payloads (munyaka_pending_sync) ────────────────────
  {
    let matched = 0;
    let total = 0;
    const items = asArray(readKey(ls, 'munyaka_pending_sync'));
    for (const entry of items) {
      const item = asRecord(entry);
      const payload = asRecord(item?.payload);
      if (!payload) continue;
      total += 1;
      noteDates(payload.date);
      if (!onDate(payload.date)) continue;
      const sessionName = normalizeKey(payload.session) === 'afternoon' ? 'afternoon' : 'morning';
      // Standalone Early Departure outbox payloads carry the explicit
      // flags + reason — keep them precedence-1 so an offline-recorded
      // early departure still counts before the queue flushes.
      const isEarlyPayload = isEarlyFlag(payload) || statusKind(payload.status) === 'early_departure';
      const ev: StaffEvidence = isEarlyPayload
        ? {
            kind: 'early_departure',
            precedence: 1,
            departure:
              str(payload.earlyDepartureTime) ||
              str(payload.departureTime) ||
              str(payload.checkOutTime) ||
              str(payload.time) ||
              undefined,
            earlyReason: earlyReasonOf(payload) || undefined,
            source: 'Pending sync queue',
          }
        : {
            kind: statusKind(payload.status) ?? 'present',
            precedence: sessionName === 'morning' ? 4 : 5,
            arrival: sessionName === 'morning' ? str(payload.time) || undefined : undefined,
            departure: sessionName === 'afternoon' ? str(payload.time) || undefined : undefined,
            source: 'Pending sync queue',
          };
      matched += 1;
      pushEvidence(buckets, payload, ev);
    }
    staffSources.push({ label: 'Pending sync queue', matched, total });
  }

  // ── 9. Central DB envelopes ──────────────────────────────────────────────
  {
    let matched = 0;
    let total = 0;
    const central = asRecord(readKey(ls, 'munyaka_central_db'));
    const lists = [
      ...(Array.isArray(central?.attendance) ? central.attendance : []),
      ...(Array.isArray(central?.checkIns) ? central.checkIns : []),
      ...(Array.isArray(central?.teacherAttendance) ? central.teacherAttendance : []),
    ];
    for (const entry of lists) {
      const rec = asRecord(entry);
      if (!rec) continue;
      total += 1;
      noteDates(rec.date);
      if (!onDate(rec.date)) continue;
      const evs = flatRecordEvidence(rec, 'Central DB', rules);
      if (evs.length === 0) continue;
      matched += 1;
      for (const ev of evs) pushEvidence(buckets, rec, ev);
    }
    staffSources.push({ label: 'Central DB attendance', matched, total });
  }

  // ── 9b. Unified staff-attendance array (munyaka_staff_attendance) ────────
  // Written by UnifiedDataService.saveStaffAttendance and mirrored from
  // Firestore `schools/{schoolId}/staff_attendance` REST pulls. Records
  // are flat clock-in/out rows keyed by staffId/tscNumber/email/fullName.
  {
    let matched = 0;
    let total = 0;
    const records = asArray(readKey(ls, 'munyaka_staff_attendance'));
    for (const entry of records) {
      const rec = asRecord(entry);
      if (!rec) continue;
      total += 1;
      const recDate = rec.date || rec.checkInDate || rec.timestamp || rec.updatedAt || rec.createdAt;
      noteDates(recDate);
      if (!onDate(recDate)) continue;
      const evs = flatRecordEvidence(rec, 'Unified staff attendance', rules);
      const morning = sessionEvidence(rec.morning, 'morning', 'Unified staff attendance', rules);
      const afternoon = sessionEvidence(rec.afternoon, 'afternoon', 'Unified staff attendance', rules);
      const all = [...evs, ...(morning ? [morning] : []), ...(afternoon ? [afternoon] : [])];
      // Standalone Early Departure card evidence on the unified record.
      if (isEarlyFlag(rec) && !all.some((e) => e.kind === 'early_departure')) {
        all.push({
          kind: 'early_departure',
          precedence: 1,
          departure: earlyTimeOf(rec) || afternoon?.departure || undefined,
          earlyReason: earlyReasonOf(rec) || undefined,
          source: 'Unified staff attendance',
        });
      }
      if (all.length === 0) continue;
      matched += 1;
      for (const ev of all) pushEvidence(buckets, rec, ev);
    }
    staffSources.push({ label: 'Unified staff attendance', matched, total });
  }

  // ── 9c. Firestore check_ins mirror (munyaka_checkins) ────────────────────
  // Local mirror of Firestore `schools/{schoolId}/check_ins` documents
  // (REST pull / universal sync). Same flat clock-in/out shape as the
  // granular `checkins` collection read via subscribeStaffCheckIns.
  {
    let matched = 0;
    let total = 0;
    const records = asArray(readKey(ls, 'munyaka_checkins'));
    for (const entry of records) {
      const rec = asRecord(entry);
      if (!rec) continue;
      total += 1;
      const recDate = rec.date || rec.checkInDate || rec.timestamp || rec.updatedAt || rec.createdAt;
      noteDates(recDate);
      if (!onDate(recDate)) continue;
      const evs = flatRecordEvidence(rec, 'Firestore check_ins', rules);
      if (evs.length === 0) continue;
      matched += 1;
      for (const ev of evs) pushEvidence(buckets, rec, ev);
    }
    staffSources.push({ label: 'Firestore check_ins', matched, total });
  }

  // ── 10. Learner roll-call diagnostics (separate bucket) ──────────────────
  const learners = collectLearnerDiagnostics(ls, queryDate, availableDates);

  return finalizeSnapshot(queryDate, buckets, directory.length, staffSources, learners, availableDates, rules);
}

function emptyLearners(): LearnerDiagnostic {
  return { present: 0, absent: 0, late: 0, excused: 0, marked: 0, registers: 0, sources: [] };
}

function collectLearnerDiagnostics(
  ls: Storage,
  queryDate: string,
  availableDates: Set<string>,
): LearnerDiagnostic {
  const learnerMap = new Map<string, LearnerBucket>();
  const sources: SourceDiagnostic[] = [];
  let registers = 0;

  const walkList = (label: string, values: unknown[], dateHint: string | null) => {
    let matched = 0;
    for (const value of values) {
      matched += walkLearnerValue(value, dateHint, queryDate, learnerMap, availableDates);
    }
    sources.push({ label, matched, total: values.length });
    return matched;
  };

  // Array-shaped learner keys.
  for (const key of LEARNER_ARRAY_KEYS) {
    const raw = readKey(ls, key);
    if (raw === null || raw === undefined) continue;
    const values = asArray(raw);
    if (values.length === 0) continue;
    registers += walkList(key, values, null);
  }

  // Map-shaped roll-call keys: { [compositeKey]: register }.
  for (const key of LEARNER_MAP_KEYS) {
    const raw = readKey(ls, key);
    const rec = asRecord(raw);
    if (!rec) {
      if (Array.isArray(raw) && raw.length > 0) registers += walkList(key, raw, null);
      continue;
    }
    let matched = 0;
    let total = 0;
    for (const [mapKey, value] of Object.entries(rec)) {
      total += 1;
      const hint = extractDateKey(mapKey);
      if (hint) availableDates.add(hint);
      matched += walkLearnerValue(value, hint, queryDate, learnerMap, availableDates);
    }
    sources.push({ label: key, matched, total });
    registers += matched;
  }

  // Per-grade/stream register keys (v2 + per-class records keys).
  {
    let matched = 0;
    let total = 0;
    for (let i = 0; i < ls.length; i++) {
      const key = ls.key(i);
      if (!key) continue;
      const isV2 = key.startsWith(ATTENDANCE_V2_PREFIX);
      const isClassKey = key.startsWith(ATTENDANCE_RECORDS_CLASS_PREFIX);
      if (!isV2 && !isClassKey) continue;
      total += 1;
      const hint = extractDateKey(key);
      if (hint) availableDates.add(hint);
      const raw = readKey(ls, key);
      const values = Array.isArray(raw) ? raw : [raw];
      for (const value of values) {
        matched += walkLearnerValue(value, hint, queryDate, learnerMap, availableDates);
      }
    }
    if (total > 0) {
      sources.push({ label: 'Per-class registers (v2)', matched, total });
      registers += matched;
    }
  }

  // Central DB learner attendance.
  {
    const central = asRecord(readKey(ls, 'munyaka_central_db'));
    const lists = [
      ...(Array.isArray(central?.attendance) ? central.attendance : []),
      ...(Array.isArray(central?.rollCall) ? central.rollCall : []),
    ];
    if (lists.length > 0) registers += walkList('munyaka_central_db.attendance', lists, null);
  }

  let present = 0;
  let absent = 0;
  let late = 0;
  let excused = 0;
  for (const bucket of learnerMap.values()) {
    if (bucket.present) present += 1;
    if (bucket.absent) absent += 1;
    if (bucket.late) late += 1;
    if (bucket.excused) excused += 1;
  }

  return {
    present,
    absent,
    late,
    excused,
    marked: learnerMap.size,
    registers,
    sources,
  };
}

function finalizeSnapshot(
  queryDate: string,
  buckets: Map<string, StaffBucket>,
  directoryCount: number,
  staffSources: SourceDiagnostic[],
  learners: LearnerDiagnostic,
  availableDates: Set<string>,
  rules: ResolvedRules,
): MonitorSnapshot {
  const uniqueBuckets = new Set<StaffBucket>(buckets.values());
  const rows: MonitorRow[] = [];

  for (const bucket of uniqueBuckets) {
    const resolved = resolveBucket(bucket, rules);
    const person = bucket.directory;
    const teacherName = person?.name || bucket.evidenceName || 'Staff Member';
    const department = person?.department || person?.role || 'School Administration';
    const id = person?.id || firstIdentityKey(bucket) || slugKey(teacherName) || `staff-${rows.length}`;
    rows.push({
      id,
      teacherName: capitalizeWords(teacherName),
      department: capitalizeWords(department),
      date: queryDate,
      arrival: resolved.arrival,
      departure: resolved.departure,
      status: resolved.status,
      isLate: resolved.isLate,
      earlyDepartureReason: resolved.earlyDepartureReason,
      sources: resolved.sources,
    });
  }

  rows.sort((a, b) => {
    const rank = (s: MonitorStatus) =>
      s === 'Present' ? 0 : s === 'Departed' ? 1 : s === 'Early Departure' ? 2 : s === 'Absent' ? 3 : 4;
    const byStatus = rank(a.status) - rank(b.status);
    if (byStatus !== 0) return byStatus;
    return a.teacherName.localeCompare(b.teacherName);
  });

  const dates = Array.from(availableDates)
    .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d))
    .sort((a, b) => b.localeCompare(a));

  return {
    queryDate,
    rows,
    presentCount: rows.filter((r) => r.status === 'Present').length,
    departedCount: rows.filter((r) => r.status === 'Departed').length,
    earlyDepartureCount: rows.filter((r) => r.status === 'Early Departure').length,
    absentCount: rows.filter((r) => r.status === 'Absent').length,
    notMarkedCount: rows.filter((r) => r.status === 'Not Marked').length,
    lateCount: rows.filter((r) => r.isLate).length,
    attendanceRules: {
      expectedArrivalTime: rules.expectedArrivalTime,
      lateThresholdMinutes: rules.lateThresholdMinutes,
      shiftEndTime: rules.shiftEndTime,
    },
    directoryCount,
    evidenceCount: rows.filter((r) => r.status !== 'Not Marked').length,
    staffSources,
    learners,
    availableDates: dates,
    computedAt: new Date().toISOString(),
  };
}

function firstIdentityKey(bucket: StaffBucket): string {
  const person = bucket.directory;
  if (person) {
    const keys = identityKeysOf(person);
    if (keys.length > 0) return keys[0];
  }
  if (bucket.evidenceName) return slugKey(bucket.evidenceName);
  return '';
}

/** Re-exported for the monitor page (shift-end cutoff display). */
export { SHIFT_END_MINUTES, parseTimeToMinutes };
export type { AttendanceRules };
