/**
 * dateKeys.ts — Canonical attendance date-key normalization.
 *
 * Attendance records across the app were written with several different
 * date formats:
 *   • `YYYY-MM-DD`            (date-fns `format(..., 'yyyy-MM-dd')`, `<input type="date">`)
 *   • ISO datetimes           (`new Date().toISOString()` → UTC date part)
 *   • `DD/MM/YYYY`            (Kenyan locale display dates)
 *   • `MM/DD/YYYY`            (US-locale display dates)
 *   • slash vs. dash separators and missing leading zeros (`2026-8-5`, `5/8/2026`)
 *   • compact `YYYYMMDD`      (Firestore check-in document keys strip non-digits)
 *   • local device dates vs. UTC dates vs. East Africa Time (EAT, Africa/Nairobi)
 *
 * Every date is normalized to a canonical `YYYY-MM-DD` key. Ambiguous
 * slash dates (`05/08/2026` could be 5 Aug DD/MM or May 8 MM/DD) produce
 * BOTH candidate keys — DD/MM first (Kenyan convention) — so a query for
 * either interpretation matches the record. ISO datetimes produce both
 * the EAT date and the UTC date part, because writers in this codebase
 * used both `toISOString().split('T')[0]` (UTC) and local formatting.
 *
 * This module is pure (no storage/DOM access) so it can be unit-tested
 * and reused by every attendance reader.
 */

export const EAT_TIME_ZONE = 'Africa/Nairobi';

/** School shift-end cutoff used for early-departure detection (15:30). */
export const SHIFT_END_MINUTES = 15 * 30;

const pad2 = (n: number): string => String(n).padStart(2, '0');

function isValidYMD(year: number, month: number, day: number): boolean {
  if (!Number.isFinite(year) || !Number.isFinite(month) || !Number.isFinite(day)) return false;
  if (year < 1900 || year > 2100 || month < 1 || month > 12 || day < 1) return false;
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return day <= daysInMonth;
}

function toCanonical(year: number, month: number, day: number): string | null {
  if (!isValidYMD(year, month, day)) return null;
  return `${year}-${pad2(month)}-${pad2(day)}`;
}

/** Canonical `YYYY-MM-DD` key for a Date in East Africa Time (Africa/Nairobi). */
export function eatDateKey(date: Date): string {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: EAT_TIME_ZONE,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(date);
    const y = parts.find((p) => p.type === 'year')?.value;
    const m = parts.find((p) => p.type === 'month')?.value;
    const d = parts.find((p) => p.type === 'day')?.value;
    if (y && m && d) return `${y}-${m}-${d}`;
  } catch {
    /* fall through to local-time fallback */
  }
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

/** Canonical `YYYY-MM-DD` key for a Date in UTC. */
export function utcDateKey(date: Date): string {
  return `${date.getUTCFullYear()}-${pad2(date.getUTCMonth() + 1)}-${pad2(date.getUTCDate())}`;
}

/** Today's canonical date key in East Africa Time. */
export function eatTodayKey(now: Date = new Date()): string {
  return eatDateKey(now);
}

/** Minutes since midnight (EAT) for a Date. */
export function eatMinutesOfDay(date: Date): number {
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: EAT_TIME_ZONE,
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(date);
    const h = Number(parts.find((p) => p.type === 'hour')?.value ?? NaN);
    const m = Number(parts.find((p) => p.type === 'minute')?.value ?? NaN);
    if (Number.isFinite(h) && Number.isFinite(m)) return h * 60 + m;
  } catch {
    /* fall through */
  }
  return date.getHours() * 60 + date.getMinutes();
}

const YMD_RE = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/;
const DMY_OR_MDY_RE = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/;
const COMPACT_RE = /^(\d{4})(\d{2})(\d{2})$/;
const COMPACT_DMY_RE = /^(\d{2})(\d{2})(\d{4})$/;
const ISO_DATETIME_RE = /^\d{4}-\d{1,2}-\d{1,2}[T ]\d{1,2}:\d{2}/;

/**
 * All canonical `YYYY-MM-DD` interpretations of a date value.
 * Returns [] when the value carries no recognizable date.
 */
export function dateKeyCandidates(value: unknown): string[] {
  if (value === null || value === undefined) return [];

  // Date objects
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return [];
    const eat = eatDateKey(value);
    const utc = utcDateKey(value);
    return eat === utc ? [eat] : [eat, utc];
  }

  // Firestore Timestamp-like { seconds, nanoseconds } or epoch millis
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    const d = new Date(value > 1e12 ? value : value * 1000);
    if (!Number.isNaN(d.getTime())) {
      const eat = eatDateKey(d);
      const utc = utcDateKey(d);
      return eat === utc ? [eat] : [eat, utc];
    }
    return [];
  }
  if (typeof value === 'object') {
    const secs = (value as { seconds?: unknown }).seconds;
    if (typeof secs === 'number' && Number.isFinite(secs) && secs > 0) {
      return dateKeyCandidates(new Date(secs * 1000));
    }
    return [];
  }

  const s = String(value).trim();
  if (!s) return [];

  // ISO datetime (with time): EAT date + UTC date part both count, because
  // writers used both toISOString() (UTC) and local/EAT formatting.
  if (ISO_DATETIME_RE.test(s)) {
    const parsed = new Date(s.replace(' ', 'T'));
    if (!Number.isNaN(parsed.getTime())) {
      const eat = eatDateKey(parsed);
      const utcPart = s.slice(0, 10).replace(/\//g, '-');
      const utcNorm = normalizeDateKey(utcPart);
      const out = [eat];
      if (utcNorm && utcNorm !== eat) out.push(utcNorm);
      return out;
    }
    const datePart = normalizeDateKey(s.slice(0, 10));
    return datePart ? [datePart] : [];
  }

  // YYYY-MM-DD / YYYY/MM/DD (unambiguous)
  const ymd = s.match(YMD_RE);
  if (ymd) {
    const c = toCanonical(Number(ymd[1]), Number(ymd[2]), Number(ymd[3]));
    return c ? [c] : [];
  }

  // DD/MM/YYYY or MM/DD/YYYY (ambiguous when both parts ≤ 12)
  const dmy = s.match(DMY_OR_MDY_RE);
  if (dmy) {
    const a = Number(dmy[1]);
    const b = Number(dmy[2]);
    const y = Number(dmy[3]);
    const out: string[] = [];
    const asDMY = toCanonical(y, b, a); // DD/MM/YYYY — Kenyan convention, first
    if (asDMY) out.push(asDMY);
    const asMDY = toCanonical(y, a, b); // MM/DD/YYYY — alternate interpretation
    if (asMDY && asMDY !== asDMY) out.push(asMDY);
    return out;
  }

  // Compact YYYYMMDD (Firestore check-in keys strip separators)
  const compact = s.match(COMPACT_RE);
  if (compact) {
    const c = toCanonical(Number(compact[1]), Number(compact[2]), Number(compact[3]));
    if (c) return [c];
  }
  // Compact DDMMYYYY
  const compactDmy = s.match(COMPACT_DMY_RE);
  if (compactDmy) {
    const c = toCanonical(Number(compactDmy[3]), Number(compactDmy[2]), Number(compactDmy[1]));
    if (c) return [c];
  }

  // Embedded date inside a storage/document key, e.g.
  // "munyaka_attendance_v2_Grade 6_YELLOW_2026-08-28" or
  // "2026-08-28_Grade 6_YELLOW_morning".
  const embedded = findDateSubstring(s);
  if (embedded && embedded !== s) {
    return dateKeyCandidates(embedded);
  }

  // Long-form dates ("28 August 2026", "Aug 28, 2026") — only when the
  // string contains a month name, so ambiguous slash dates never reach
  // the US-biased Date parser.
  if (/[a-zA-Z]/.test(s) && /(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)/i.test(s)) {
    const parsed = new Date(s);
    if (!Number.isNaN(parsed.getTime())) return [eatDateKey(parsed)];
  }

  return [];
}

/**
 * Primary canonical `YYYY-MM-DD` key for a date value, or null.
 * For ambiguous slash dates the DD/MM/YYYY (Kenyan) interpretation wins;
 * use {@link dateKeyCandidates} when every interpretation must match.
 */
export function normalizeDateKey(value: unknown): string | null {
  const candidates = dateKeyCandidates(value);
  return candidates.length > 0 ? candidates[0] : null;
}

/**
 * Find the first recognizable date substring inside a larger string
 * (storage key, document id, composite map key). Returns the raw
 * matched substring or null.
 */
export function findDateSubstring(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const s = String(value);
  const re = /\d{4}-\d{1,2}-\d{1,2}|\d{4}\/\d{1,2}\/\d{1,2}|\d{1,2}\/\d{1,2}\/\d{4}|\d{1,2}-\d{1,2}-\d{4}|\d{8}/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(s)) !== null) {
    const raw = match[0];
    const before = match.index > 0 ? s[match.index - 1] : '';
    const after = s[match.index + raw.length] ?? '';
    // Reject matches glued to other digits (ids, phone numbers, …).
    if (/\d/.test(before) || /\d/.test(after)) continue;
    if (dateKeyCandidates(raw).length > 0) return raw;
  }
  return null;
}

/** Canonical date key extracted from a storage/document key string. */
export function extractDateKey(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const whole = normalizeDateKey(value);
  if (whole) return whole;
  const sub = findDateSubstring(value);
  return sub ? normalizeDateKey(sub) : null;
}

/**
 * True when a record date (any supported format, or a composite key
 * containing one) matches the canonical query date under ANY valid
 * interpretation.
 */
export function dateKeysMatch(recordDate: unknown, queryCanonical: string): boolean {
  if (!queryCanonical) return false;
  return dateKeyCandidates(recordDate).includes(queryCanonical);
}

/** Shift a canonical date key by whole days (UTC-safe, no DST drift). */
export function addDaysToKey(canonicalKey: string, deltaDays: number): string {
  const base = normalizeDateKey(canonicalKey) ?? canonicalKey;
  const m = base.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return base;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + deltaDays));
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
}

/** Human-friendly display date for a canonical key, e.g. "Fri, 28 Aug 2026". */
export function formatDisplayDate(canonicalKey: string): string {
  const base = normalizeDateKey(canonicalKey) ?? canonicalKey;
  const m = base.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return base;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  try {
    return new Intl.DateTimeFormat('en-GB', {
      timeZone: 'UTC',
      weekday: 'short',
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    }).format(d);
  } catch {
    return base;
  }
}

/**
 * Parse a stored time value to minutes since midnight.
 * Handles "07:45 AM", "7:45am", "07:45", "07:45:22" and ISO datetimes
 * (converted to EAT wall-clock). Returns null when unparseable.
 */
export function parseTimeToMinutes(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : eatMinutesOfDay(value);
  }
  const s = String(value).trim();
  if (!s) return null;

  if (ISO_DATETIME_RE.test(s)) {
    const parsed = new Date(s.replace(' ', 'T'));
    return Number.isNaN(parsed.getTime()) ? null : eatMinutesOfDay(parsed);
  }

  const m = s.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AaPp][Mm])?$/);
  if (!m) return null;
  let hour = Number(m[1]);
  const minute = Number(m[2]);
  const meridiem = m[4]?.toUpperCase();
  if (minute > 59) return null;
  if (meridiem === 'AM') {
    if (hour === 12) hour = 0;
  } else if (meridiem === 'PM') {
    if (hour !== 12) hour += 12;
  } else if (hour > 23) {
    return null;
  }
  return hour * 60 + minute;
}

/** Display-ready time string: ISO datetimes become EAT "hh:mm AM/PM". */
export function formatTimeDisplay(value: unknown): string {
  if (value === null || value === undefined || value === '') return '-';
  const s = String(value).trim();
  if (!s) return '-';
  if (ISO_DATETIME_RE.test(s)) {
    const parsed = new Date(s.replace(' ', 'T'));
    if (!Number.isNaN(parsed.getTime())) {
      try {
        return new Intl.DateTimeFormat('en-US', {
          timeZone: EAT_TIME_ZONE,
          hour: '2-digit',
          minute: '2-digit',
          hour12: true,
        }).format(parsed);
      } catch {
        return s;
      }
    }
  }
  return s;
}

/** True when a departure time is before the 15:30 shift-end cutoff. */
export function isBeforeShiftEnd(value: unknown): boolean {
  const minutes = parseTimeToMinutes(value);
  return minutes !== null && minutes < SHIFT_END_MINUTES;
}

/**
 * True when a departure time falls strictly before the official
 * departure / shift-end time. There is NO buffer window: any checkout
 * earlier than shift end is an Early Departure; at/after shift end is
 * Departed. `shiftEndMinutes` defaults to the legacy 15:30 cutoff; the
 * Attendance Monitor passes the configured `settings.attendanceRules`
 * shift end instead.
 *
 * @deprecated The third `earlyThresholdMinutes` argument is ignored —
 * the buffer setting was removed. Kept only so legacy callers compile.
 */
export function isBeforeEarlyDepartureCutoff(
  value: unknown,
  shiftEndMinutes: number = SHIFT_END_MINUTES,
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  earlyThresholdMinutes = 0,
): boolean {
  const minutes = parseTimeToMinutes(value);
  if (minutes === null) return false;
  return minutes < shiftEndMinutes;
}

/** True when an arrival time is later than expected arrival + late threshold. */
export function isLateArrival(
  value: unknown,
  expectedArrivalMinutes: number,
  lateThresholdMinutes = 0,
): boolean {
  const minutes = parseTimeToMinutes(value);
  if (minutes === null || !Number.isFinite(expectedArrivalMinutes)) return false;
  return minutes > expectedArrivalMinutes + Math.max(0, lateThresholdMinutes || 0);
}
