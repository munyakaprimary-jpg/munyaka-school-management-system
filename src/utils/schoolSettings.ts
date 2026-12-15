import { useEffect, useState } from 'react';
import { capitalizeSentences } from '@/utils/capitalize';

/**
 * Shared live school-settings resolver.
 *
 * The Institutional Profile saved in Settings is persisted under several
 * legacy localStorage keys (camelCase system settings + snake_case school
 * profile). This module is the single place that knows how to read those
 * keys, merge them into one normalized object, and broadcast changes so
 * every mounted component (e.g. the Cover Page) updates immediately —
 * no page reload required.
 */

/** Dispatched on `window` whenever saved school settings change. */
export const SCHOOL_SETTINGS_UPDATED_EVENT = 'munyaka:school-settings-updated';

/** Every localStorage key that may hold institutional profile/settings data. */
export const SCHOOL_SETTINGS_STORAGE_KEYS = [
  'munyaka_system_settings_v3',
  'munyaka_settings',
  'system_settings',
  'munyaka_school_profile',
  'munyaka_system_settings',
  'school_profile',
] as const;

export interface LiveSchoolSettings {
  schoolName: string;
  schoolCode: string;
  yearEstablished: string;
  motto: string;
  logoUrl: string;
  address: string;
  phone: string;
  email: string;
  emailDomain: string;
}

/** Placeholder previously used as the default school code — never a real value. */
export const SCHOOL_CODE_PLACEHOLDER = 'MUNYAKA-001';
/** Real institutional centre code used whenever no valid code is saved. */
export const DEFAULT_SCHOOL_CODE = '26534178';

/** Clean fallbacks used only when a saved field is empty/missing. */
export const DEFAULT_LIVE_SCHOOL_SETTINGS: LiveSchoolSettings = {
  schoolName: 'Munyaka Primary and Junior School',
  schoolCode: DEFAULT_SCHOOL_CODE,
  yearEstablished: '1991',
  motto: 'Knowledge is Power',
  logoUrl: '',
  address: 'P.O. Box 5239-30100, Eldoret, Kenya',
  phone: '+254 738 873 359',
  email: '',
  emailDomain: '',
};

type SettingsRecord = Record<string, any>;

const isRecord = (value: unknown): value is SettingsRecord =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Recursively unwrap a settings field value down to a primitive string.
 *
 * The universal sync engine stores each settings field as its own
 * Firestore document (`{ id, key, value }`) and merges those documents
 * back into localStorage as nested objects (`{ schoolName: { id, key,
 * value } }`). Spreading such an object into React state renders
 * `[object Object]` in the inputs. This unwrapper peels every known
 * wrapper shape — `{ value }`, `{ data }`, `{ text }`, `{ quote }`,
 * `{ [fieldName]: ... }`, `{ general: { ... } }`, single-key objects,
 * and arrays — until a string/number/boolean is found. Returns `''`
 * when nothing unwrappable exists so callers can fall back to defaults.
 */
export function unwrapSettingsValue(value: unknown, depth = 0): string {
  if (depth > 8) return '';
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (Array.isArray(value)) {
    for (const item of value) {
      const unwrapped = unwrapSettingsValue(item, depth + 1);
      if (unwrapped !== '') return unwrapped;
    }
    return '';
  }
  if (isRecord(value)) {
    const preferredKeys = [
      'value',
      'data',
      'text',
      'quote',
      'general',
      'settings',
      'profile',
      'schoolName',
      'school_name',
      'name',
      'schoolCode',
      'school_code',
      'code',
      'postalAddress',
      'postal_address',
      'address',
      'phone',
      'phoneNumber',
      'email',
      'officialEmail',
      'official_email',
      'emailDomain',
      'email_domain',
      'yearEstablished',
      'year_established',
      'motto',
      'schoolMotto',
      'school_motto',
      'logoUrl',
      'logo_url',
      'logo',
      'crestUrl',
      'crest_url',
      'crest',
    ];
    for (const key of preferredKeys) {
      if (key in value) {
        const unwrapped = unwrapSettingsValue(value[key], depth + 1);
        if (unwrapped !== '') return unwrapped;
      }
    }
    // Single-key wrapper: `{ anything: <primitive> }`.
    const keys = Object.keys(value);
    if (keys.length === 1) {
      return unwrapSettingsValue(value[keys[0]], depth + 1);
    }
    // Last resort: first string/number value among the entries.
    for (const key of keys) {
      const unwrapped = unwrapSettingsValue(value[key], depth + 1);
      if (unwrapped !== '') return unwrapped;
    }
  }
  return '';
}

/** True when a value is a nested wrapper object rather than a primitive. */
export function isWrappedSettingsValue(value: unknown): boolean {
  return isRecord(value) || Array.isArray(value);
}

/**
 * Normalize any term-shaped value to a clean display string.
 *
 * Term values have been repeatedly JSON/backslash-escaped across
 * state → localStorage → Firestore/REST sync → backup import cycles,
 * so a stored term can arrive as e.g. `"\"\\\"\"\\\\\"Term 3\\\\\\\"\\\"\"\""`
 * (nested `\"` / `\\` sequences around the real label). This helper
 * unwraps that corruption in a bounded loop until stable:
 *   • `\\` → `\` and `\"` → `"` (repeated JSON-style unescaping),
 *   • a fully-quoted string is JSON-parsed when possible,
 *   • leading/trailing `"` or `'` characters are stripped,
 *   • whitespace is trimmed and internal runs collapsed.
 * The cleaned value is then mapped case-insensitively to the canonical
 * labels `Term 1` / `Term 2` / `Term 3` (also accepting the slug forms
 * `term1` / `term-1` / `term_1`); anything else falls back to the
 * cleaned string itself. Non-string input is first unwrapped via
 * `unwrapSettingsValue` so per-field wrapper docs (`{ value: ... }`)
 * are handled too. Returns `''` for empty/unusable input so callers
 * can layer their own defaults.
 *
 * NOTE: distinct from `normalizeTerm` in `firestoreKeys.ts`, which
 * produces Firestore doc-id slugs (`Term 1` → `term-1`). This helper
 * produces the human-readable label and must be applied at every
 * hydration/render/save boundary so escaped strings are repaired once
 * and never re-escaped on save.
 */
export function normalizeTermValue(val: unknown): string {
  let s = unwrapSettingsValue(val);
  if (s === '') return '';

  // Bounded unescape loop: each pass removes one layer of JSON/backslash
  // escaping and/or one pair of surrounding quotes. Terminates when a
  // pass changes nothing (or after 8 passes, far beyond observed depth).
  for (let pass = 0; pass < 8; pass++) {
    const before = s;
    s = s.trim();
    // Fully-quoted JSON string (possibly double-encoded): parse it.
    if (
      s.length >= 2 &&
      ((s.startsWith('"') && s.endsWith('"')) ||
        (s.startsWith("'") && s.endsWith("'")))
    ) {
      if (s.startsWith('"')) {
        try {
          const parsed: unknown = JSON.parse(s);
          if (typeof parsed === 'string') s = parsed;
        } catch {
          /* not valid JSON — fall through to manual unescaping */
        }
      }
      if (s.length >= 2 && s.startsWith("'") && s.endsWith("'")) {
        s = s.slice(1, -1);
      }
    }
    // Manual unescape: `\\` → `\`, `\"` → `"`, `\'` → `'`.
    s = s.replace(/\\(.)/g, '$1');
    // Strip any remaining leading/trailing quote characters left behind
    // by partial escaping (e.g. `\"Term 3\"` after one unescape pass).
    s = s.replace(/^["']+/, '').replace(/["']+$/, '');
    s = s.trim().replace(/\s+/g, ' ');
    if (s === before) break;
  }

  if (s === '') return '';

  // Canonical mapping: accept "Term 1", "term1", "term-1", "term_1",
  // "TERM 2", etc. — anything that reduces to `term` + digit 1–3.
  const compact = s.toLowerCase().replace(/[^a-z0-9]/g, '');
  const match = compact.match(/^term([123])$/);
  if (match) return `Term ${match[1]}`;

  return s;
}

/**
 * Safely coerce any value to a finite number, falling back to `0`.
 * Handles wrapper objects, numeric strings, and invalid values.
 * Use for learner counts, grade/stream statistics, fee amounts, etc.
 * so `NaN` can never propagate into the UI.
 */
export function safeNumber(value: unknown, fallback = 0): number {
  if (typeof value === 'number') return Number.isFinite(value) ? value : fallback;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed === '' || trimmed === '[object Object]' || trimmed === 'undefined' || trimmed === 'null') {
      return fallback;
    }
    const n = Number(trimmed);
    return Number.isFinite(n) ? n : fallback;
  }
  if (isRecord(value)) {
    const inner = value.value ?? value.data ?? value.text;
    if (inner !== undefined) return safeNumber(inner, fallback);
  }
  if (Array.isArray(value) && value.length > 0) {
    return safeNumber(value[0], fallback);
  }
  return fallback;
}

/**
 * Safely coerce any value to a string, falling back to `''`.
 * Returns `''` for `[object Object]`, `undefined`, `null`, and
 * non-finite numbers. Use for logoUrl/crestUrl, stream names, etc.
 */
export function safeString(value: unknown, fallback = ''): string {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed === '[object Object]' || trimmed === 'undefined' || trimmed === 'null') {
      return fallback;
    }
    return value;
  }
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : fallback;
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (isRecord(value)) {
    const inner = value.value ?? value.data ?? value.text;
    if (inner !== undefined) return safeString(inner, fallback);
  }
  if (Array.isArray(value) && value.length > 0) {
    return safeString(value[0], fallback);
  }
  return fallback;
}

/**
 * Normalize a logoUrl/crestUrl value: returns `''` for any invalid,
 * empty, or non-string value so callers fall back to the built-in SVG
 * crest with the analogue clock. Never returns `[object Object]`,
 * `undefined`, or `null`.
 *
 * A value is only accepted when it is a plausible image source:
 *  - an `http://` / `https://` URL, or
 *  - a `data:image/...` URI (uploaded crest), or
 *  - a relative/absolute path ending in a known image extension.
 * Everything else — empty/whitespace strings, the corruption literals
 * `"[object Object]"` / `"null"` / `"undefined"` / `"NaN"`, non-image
 * URLs, and arbitrary text — becomes `''` so the built-in crest renders.
 * This guard applies ONLY to logoUrl/crestUrl; it never touches grades,
 * streams, learners, staff, or any other settings field.
 */
export function safeLogoUrl(value: unknown): string {
  const str = safeString(value, '');
  const trimmed = str.trim();
  if (trimmed === '') return '';
  const lower = trimmed.toLowerCase();
  if (
    lower === '[object object]' ||
    lower === 'null' ||
    lower === 'undefined' ||
    lower === 'nan'
  ) {
    return '';
  }
  // Uploaded crest data URI — must be an image.
  if (lower.startsWith('data:')) {
    return lower.startsWith('data:image/') ? trimmed : '';
  }
  // Remote URL — accept http(s) only (rejects javascript:, blob:, etc.).
  if (lower.startsWith('http://') || lower.startsWith('https://')) {
    return trimmed;
  }
  // Local path (absolute or relative) — must look like an image file and
  // contain no whitespace or angle brackets.
  if (/[\s<>"]/.test(trimmed)) return '';
  if (/\.(png|jpe?g|gif|webp|svg|avif|bmp|ico)(\?.*)?$/i.test(trimmed)) {
    return trimmed;
  }
  return '';
}

/**
 * Deep-normalize any settings-shaped value into a Firestore-safe plain
 * structure: nested per-field wrapper objects are unwrapped to their
 * primitive string, `undefined`/functions/symbols are dropped, non-finite
 * numbers become `null`, `Date`s become ISO strings, and the literal
 * corruption strings `"[object Object]"` / `"undefined"` / `"null"` are
 * removed so they can never be persisted or pushed to Firestore. Plain
 * nested objects that are NOT wrappers (e.g. the RBAC matrix, geofence
 * settings) are preserved recursively with every leaf normalized.
 */
export function normalizeSettingsValue(value: unknown, depth = 0): unknown {
  if (depth > 12) return undefined;
  if (value === undefined || typeof value === 'function' || typeof value === 'symbol') {
    return undefined;
  }
  if (value === null) return null;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (
      trimmed === '[object Object]' ||
      trimmed === 'undefined' ||
      trimmed === 'null' ||
      trimmed === 'NaN'
    ) {
      return undefined;
    }
    return value;
  }
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'boolean') return value;
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) ? value.toISOString() : null;
  }
  if (Array.isArray(value)) {
    const out: unknown[] = [];
    for (const item of value) {
      const normalized = normalizeSettingsValue(item, depth + 1);
      out.push(normalized === undefined ? null : normalized);
    }
    return out;
  }
  if (isRecord(value)) {
    // Per-field wrapper doc ({ id, key, value }) — unwrap to primitive.
    const looksLikeWrapper =
      ('value' in value || 'data' in value) &&
      ('id' in value || 'key' in value) &&
      Object.keys(value).length <= 5;
    if (looksLikeWrapper) {
      const unwrapped = unwrapSettingsValue(value);
      return unwrapped === '' ? undefined : unwrapped;
    }
    const out: SettingsRecord = {};
    for (const key of Object.keys(value)) {
      const normalized = normalizeSettingsValue(value[key], depth + 1);
      if (normalized !== undefined) out[key] = normalized;
    }
    return out;
  }
  return undefined;
}

/**
 * Normalize a whole settings payload (any submenu shape) into a flat,
 * Firestore-safe record: every field is deep-normalized via
 * `normalizeSettingsValue`, wrapper objects are unwrapped, and invalid
 * values (`undefined`, `"[object Object]"`, …) are dropped. Returns `{}`
 * for non-object input.
 */
export function normalizeSettingsPayload(raw: unknown): Record<string, any> {
  const normalized = normalizeSettingsValue(raw);
  return isRecord(normalized) ? normalized : {};
}

/** localStorage key for the RBAC roles & permissions matrix. */
export const RBAC_MATRIX_STORAGE_KEY = 'munyaka_rbac_matrix';
/** localStorage key for Security & Auth geofence settings. */
export const SECURITY_SETTINGS_STORAGE_KEY = 'munyaka_security_settings';
/** localStorage key for the Security & Auth audit trail. */
export const SECURITY_AUDIT_LOGS_STORAGE_KEY = 'munyaka_security_audit_logs';
/** localStorage key for the Theme & Appearance selection. */
export const APP_THEME_STORAGE_KEY = 'munyaka_app_theme';
/** localStorage key for the idle auto-logout timeout (minutes). */
export const IDLE_AUTO_LOGOUT_STORAGE_KEY = 'munyaka_idle_auto_logout_minutes';
/** localStorage key for the active term (Academic Setup). */
export const ACTIVE_TERM_STORAGE_KEY = 'munyaka_active_term';
/** localStorage key for the term-lock flag (Academic Setup). */
export const TERM_LOCKED_STORAGE_KEY = 'munyaka_term_locked';

/*────────────────────────────────────────────────────────────────────────────
  Staff Arrival, Departure & Early Departure Rules
 ────────────────────────────────────────────────────────────────────────────
 The rules live INSIDE the single settings blob as
 `settings.attendanceRules` (synced as the one
 `schools/{schoolId}/settings/general` document — never as individual
 per-field queue keys). They drive the Attendance Monitor's
 PRESENT / DEPARTED / EARLY DEPARTURE derivation:

   • arrival after expectedArrivalTime + lateThresholdMinutes → late
   • checkout before (shiftEndTime − earlyDepartureThresholdMinutes)
     → Early Departure
   • checkout at/after shiftEndTime → Departed
   • checked in with no checkout → Present
*/

/** Configurable staff arrival / departure determinant rules. */
export interface AttendanceRules {
  /** Expected staff arrival time, 24h "HH:MM" (e.g. "07:30"). */
  expectedArrivalTime: string;
  /** Minutes after expected arrival before an arrival counts as late. */
  lateThresholdMinutes: number;
  /** Official departure / shift-end time, 24h "HH:MM" (e.g. "16:00"). */
  shiftEndTime: string;
  /** Minutes before shift end: leaving earlier than this counts as early. */
  earlyDepartureThresholdMinutes: number;
}

/** Clean defaults used when no rules have been saved yet. */
export const DEFAULT_ATTENDANCE_RULES: AttendanceRules = {
  expectedArrivalTime: '07:30',
  lateThresholdMinutes: 15,
  shiftEndTime: '16:00',
  earlyDepartureThresholdMinutes: 30,
};

/** Normalize a "HH:MM" (24h) time string; returns null when unusable. */
function normalizeClockTime(value: unknown): string | null {
  const s = unwrapSettingsValue(value);
  const m = s.match(/^(\d{1,2}):(\d{2})(?::\d{2})?\s*([AaPp][Mm])?$/);
  if (!m) return null;
  let hour = Number(m[1]);
  const minute = Number(m[2]);
  if (minute > 59) return null;
  const meridiem = m[3]?.toUpperCase();
  if (meridiem === 'AM') {
    if (hour === 12) hour = 0;
  } else if (meridiem === 'PM') {
    if (hour !== 12) hour += 12;
  } else if (hour > 23) {
    return null;
  }
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}

/** Coerce a threshold to a whole number of minutes clamped to [0, 720]. */
function normalizeThresholdMinutes(value: unknown, fallback: number): number {
  const n = Math.round(safeNumber(value, NaN));
  if (!Number.isFinite(n)) return fallback;
  return Math.min(720, Math.max(0, n));
}

/**
 * Normalize any attendance-rules-shaped value (saved blob, Firestore doc,
 * or partial input) into a clean `AttendanceRules`. Missing/invalid
 * fields fall back to `DEFAULT_ATTENDANCE_RULES` so the monitor always
 * has usable determinants.
 */
export function normalizeAttendanceRules(raw: unknown): AttendanceRules {
  const src: SettingsRecord = isRecord(raw) ? raw : {};
  return {
    expectedArrivalTime:
      normalizeClockTime(src.expectedArrivalTime) ??
      DEFAULT_ATTENDANCE_RULES.expectedArrivalTime,
    lateThresholdMinutes: normalizeThresholdMinutes(
      src.lateThresholdMinutes,
      DEFAULT_ATTENDANCE_RULES.lateThresholdMinutes,
    ),
    shiftEndTime:
      normalizeClockTime(src.shiftEndTime) ??
      DEFAULT_ATTENDANCE_RULES.shiftEndTime,
    earlyDepartureThresholdMinutes: normalizeThresholdMinutes(
      src.earlyDepartureThresholdMinutes,
      DEFAULT_ATTENDANCE_RULES.earlyDepartureThresholdMinutes,
    ),
  };
}

/**
 * Read the saved `settings.attendanceRules` from any settings-shaped
 * source (blob, Firestore `general` doc, or nested `general.*` /
 * `settings.*` wrappers). Returns null when no rules object exists
 * anywhere so callers can fall back to defaults.
 */
export function extractAttendanceRules(source: unknown): AttendanceRules | null {
  if (!isRecord(source)) return null;
  const candidates: unknown[] = [
    source.attendanceRules,
    isRecord(source.general) ? source.general.attendanceRules : undefined,
    isRecord(source.settings) ? source.settings.attendanceRules : undefined,
    isRecord(source.profile) ? source.profile.attendanceRules : undefined,
  ];
  for (const candidate of candidates) {
    if (isRecord(candidate)) return normalizeAttendanceRules(candidate);
  }
  return null;
}

/**
 * Read the currently saved attendance rules from localStorage (every
 * known settings key, highest-priority last), falling back to defaults.
 */
export function readAttendanceRules(): AttendanceRules {
  let found: AttendanceRules | null = null;
  for (const key of SCHOOL_SETTINGS_STORAGE_KEYS) {
    const obj = readStorageObject(key);
    if (!obj) continue;
    const rules = extractAttendanceRules(obj);
    if (rules) found = rules;
  }
  return found ?? { ...DEFAULT_ATTENDANCE_RULES };
}

/**
 * Normalize an RBAC matrix (`{ role: { module: boolean } }`) into a clean
 * record: only boolean permission values survive, non-object roles are
 * dropped, and wrapper values are unwrapped. Returns `{}` for bad input.
 */
export function normalizeRbacMatrix(raw: unknown): Record<string, Record<string, boolean>> {
  if (!isRecord(raw)) return {};
  const out: Record<string, Record<string, boolean>> = {};
  for (const role of Object.keys(raw)) {
    const perms = raw[role];
    if (!isRecord(perms)) continue;
    const cleanPerms: Record<string, boolean> = {};
    for (const mod of Object.keys(perms)) {
      const v = perms[mod];
      if (typeof v === 'boolean') cleanPerms[mod] = v;
      else if (v === 'true') cleanPerms[mod] = true;
      else if (v === 'false') cleanPerms[mod] = false;
    }
    out[role] = cleanPerms;
  }
  return out;
}

export interface NormalizedSecuritySettings {
  enforceGeofence: boolean;
  latitude: number;
  longitude: number;
  geofenceRadiusMeters: number;
  localhostBypass: boolean;
}

/** Clean defaults for the Security & Auth geofence settings. */
export const DEFAULT_SECURITY_SETTINGS: NormalizedSecuritySettings = {
  enforceGeofence: true,
  latitude: -0.5143,
  longitude: 35.2698,
  geofenceRadiusMeters: 100,
  localhostBypass: true,
};

/**
 * Normalize Security & Auth geofence settings: booleans coerced, numbers
 * clamped to valid ranges (latitude ±90, longitude ±180, radius 1–100000),
 * wrapper values unwrapped, missing fields fall back to defaults.
 */
export function normalizeSecuritySettings(raw: unknown): NormalizedSecuritySettings {
  const src: SettingsRecord = isRecord(raw) ? raw : {};
  const toBool = (v: unknown, fallback: boolean): boolean => {
    if (typeof v === 'boolean') return v;
    const s = unwrapSettingsValue(v);
    if (s === 'true') return true;
    if (s === 'false') return false;
    return fallback;
  };
  const toNum = (v: unknown, fallback: number): number => {
    if (typeof v === 'number' && Number.isFinite(v)) return v;
    const n = parseFloat(unwrapSettingsValue(v));
    return Number.isFinite(n) ? n : fallback;
  };
  const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));
  return {
    enforceGeofence: toBool(src.enforceGeofence, DEFAULT_SECURITY_SETTINGS.enforceGeofence),
    latitude: clamp(toNum(src.latitude, DEFAULT_SECURITY_SETTINGS.latitude), -90, 90),
    longitude: clamp(toNum(src.longitude, DEFAULT_SECURITY_SETTINGS.longitude), -180, 180),
    geofenceRadiusMeters: clamp(
      Math.round(toNum(src.geofenceRadiusMeters, DEFAULT_SECURITY_SETTINGS.geofenceRadiusMeters)),
      1,
      100000,
    ),
    localhostBypass: toBool(src.localhostBypass, DEFAULT_SECURITY_SETTINGS.localhostBypass),
  };
}

/**
 * Explicit keys that may carry the Login-page quote text. The quote is
 * read STRICTLY from these keys — never by array index, `Object.values()`,
 * or a generic `value`/`text` fallback on a whole settings blob — so a
 * neighbouring field (`postalAddress`, `motto`, …) can never be mistaken
 * for the quote.
 */
export const LOGIN_QUOTE_TEXT_KEYS = [
  'loginQuote',
  'activeLoginQuote',
  'quoteText',
  'quote',
  'text',
] as const;

/** True when a string looks like a postal address rather than a quote. */
export function isPostalAddressLike(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  const v = value.trim();
  if (v === '') return false;
  return /\bp\.?\s*o\.?\s*box\b/i.test(v) || /\b\d{5}\s*-\s*\d{3,}\b/.test(v);
}

/**
 * True when a string is a bare numeric / year-only token (e.g. `"2026"`,
 * `"1991"`, `"42"`) rather than a real quote. The system-settings blob
 * carries `academicYear: "2026"` and `yearEstablished: "1991"`; when a
 * sync merge copies a neighbouring numeric field into a quote key, the
 * Login banner renders `"2026"` instead of the configured quote. A real
 * inspirational quote always contains words, so a digits-only candidate
 * (optionally with a trailing period) is never a valid login quote.
 */
export function isNumericOnlyQuoteCandidate(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  const v = value.trim();
  if (v === '') return false;
  return /^\d[\d\s.,-]*$/.test(v);
}

/**
 * Defensive guard: a candidate login-quote string is valid only when it
 * is non-empty, does not look like a P.O. Box address, is not a bare
 * numeric/year-only token (e.g. `"2026"` from `academicYear`), and does
 * not exactly match the `postalAddress` / `address` / `motto` /
 * `schoolName` / `academicYear` / `yearEstablished` carried by the same
 * source object (the field mix-ups that rendered
 * "P.O. BOX 5239-30100, ELDORET" and `"2026"` in the Login quote banner).
 */
export function isValidLoginQuoteText(
  candidate: unknown,
  source?: unknown,
): candidate is string {
  if (typeof candidate !== 'string') return false;
  const text = candidate.trim();
  if (text === '') return false;
  if (isPostalAddressLike(text)) return false;
  if (isNumericOnlyQuoteCandidate(text)) return false;
  if (isRecord(source)) {
    const neighbours = [
      source.postalAddress,
      source.postal_address,
      source.address,
      source.motto,
      source.schoolMotto,
      source.schoolName,
      source.school_name,
      source.academicYear,
      source.academic_year,
      source.currentYear,
      source.yearEstablished,
      source.year_established,
    ];
    for (const neighbour of neighbours) {
      if (typeof neighbour === 'string' && neighbour.trim().toLowerCase() === text.toLowerCase()) {
        return false;
      }
    }
    if (isRecord(source.general)) {
      const g = source.general;
      const generalNeighbours = [
        g.postalAddress,
        g.postal_address,
        g.address,
        g.motto,
        g.academicYear,
        g.yearEstablished,
      ];
      for (const neighbour of generalNeighbours) {
        if (typeof neighbour === 'string' && neighbour.trim().toLowerCase() === text.toLowerCase()) {
          return false;
        }
      }
    }
  }
  return true;
}

/**
 * Resolve the login-quote text from any settings-shaped source using
 * ONLY the explicit quote keys (`loginQuote` / `activeLoginQuote` /
 * `quoteText` / `quote` / `text`). Returns `''` when no explicit key
 * holds a valid (non-postal) quote string.
 */
export function resolveLoginQuoteText(source: unknown): string {
  if (!isRecord(source)) return '';
  const sources: SettingsRecord[] = [source];
  if (isRecord(source.general)) sources.push(source.general);
  if (isRecord(source.settings)) sources.push(source.settings);
  if (isRecord(source.profile)) sources.push(source.profile);
  for (const src of sources) {
    for (const key of LOGIN_QUOTE_TEXT_KEYS) {
      if (!(key in src)) continue;
      const rawVal = src[key];
      let candidate = '';
      if (typeof rawVal === 'string') {
        candidate = rawVal.trim();
      } else if (typeof rawVal === 'number' && Number.isFinite(rawVal)) {
        candidate = String(rawVal);
      } else if (isRecord(rawVal)) {
        // Per-field wrapper doc ({ id, key, value }) — only unwrap when
        // the wrapper explicitly carries a quote/value key. Never fall
        // back to "first entry" on a whole settings object.
        for (const wk of [...LOGIN_QUOTE_TEXT_KEYS, 'value']) {
          if (wk in rawVal) {
            const inner = rawVal[wk];
            if (typeof inner === 'string' && inner.trim() !== '') {
              candidate = inner.trim();
              break;
            }
            if (typeof inner === 'number' && Number.isFinite(inner)) {
              candidate = String(inner);
              break;
            }
          }
        }
      }
      if (candidate !== '' && isValidLoginQuoteText(candidate, source)) {
        // Automatic sentence capitalization for display: first letter of
        // the quote and after each full stop is uppercased. Validation
        // above already rejected postal addresses / bare years, and
        // capitalizeSentences leaves emails/URLs/IDs untouched.
        return capitalizeSentences(candidate);
      }
    }
  }
  return '';
}

/**
 * Normalize any settings-shaped payload (localStorage blob, Firestore
 * document, or universal-sync merged object) into a flat record of
 * primitive strings. Every known field alias is unwrapped recursively;
 * fields that cannot be unwrapped to a non-empty string are omitted so
 * callers layer them over clean defaults — `[object Object]` can never
 * survive normalization.
 */
export function normalizeSettings(raw: unknown): Record<string, string> {
  if (!isRecord(raw)) return {};

  const aliasGroups: Record<string, string[]> = {
    schoolName: ['schoolName', 'school_name', 'name'],
    schoolCode: ['schoolCode', 'school_code', 'code', 'centreCode', 'centre_code'],
    yearEstablished: ['yearEstablished', 'year_established', 'establishedYear', 'established_year', 'estYear'],
    motto: ['motto', 'schoolMotto', 'school_motto'],
    logoUrl: ['logoUrl', 'logo_url', 'schoolLogo', 'school_logo', 'crestUrl', 'crest_url', 'logo', 'crest'],
    address: ['postalAddress', 'postal_address', 'address'],
    phone: ['phone', 'phoneNumber', 'phone_number', 'telephone', 'tel'],
    email: ['email', 'officialEmail', 'official_email'],
    emailDomain: ['emailDomain', 'email_domain', 'domain'],
    // Login quote — explicit keys only, guarded against postal-address
    // contamination (see resolveLoginQuoteText / isValidLoginQuoteText).
    loginQuote: [...LOGIN_QUOTE_TEXT_KEYS],
  };

  const out: Record<string, string> = {};
  const sources: SettingsRecord[] = [raw];
  if (isRecord(raw.general)) sources.push(raw.general);
  if (isRecord(raw.settings)) sources.push(raw.settings);
  if (isRecord(raw.profile)) sources.push(raw.profile);

  for (const [field, aliases] of Object.entries(aliasGroups)) {
    for (const source of sources) {
      let found = '';
      for (const alias of aliases) {
        if (alias in source) {
          found = unwrapSettingsValue(source[alias]);
          if (found !== '') break;
        }
      }
      if (found !== '') {
        out[field] = found;
        break;
      }
    }
  }
  // Defensive guard: never let a postal address, a bare year (`"2026"`
  // from `academicYear`), or the motto / school name survive as the login
  // quote. If the resolved quote matches the address/motto/name/year —
  // or looks like a P.O. Box — drop it entirely so callers fall back to
  // the configured `loginQuote` or the default quote.
  if (out.loginQuote) {
    const resolved = resolveLoginQuoteText(raw);
    if (resolved !== '' && isValidLoginQuoteText(resolved, raw)) {
      out.loginQuote = resolved;
    } else {
      delete out.loginQuote;
    }
  }

  // Logo/crest guard: invalid or empty logoUrl/crestUrl values become ""
  // so the built-in SVG crest with the analogue clock is used as fallback.
  if (out.logoUrl !== undefined) {
    out.logoUrl = safeLogoUrl(out.logoUrl);
  }

  return out;
}

/** First non-empty string/number found under any of `keys` (supports dotted paths). */
function pick(source: SettingsRecord, keys: string[]): string {
  for (const key of keys) {
    const parts = key.split('.');
    let current: any = source;
    for (const part of parts) {
      if (!isRecord(current)) {
        current = undefined;
        break;
      }
      current = current[part];
    }
    const unwrapped = unwrapSettingsValue(current);
    if (unwrapped !== '') return unwrapped;
  }
  return '';
}

/**
 * Extract the normalized institutional fields from any settings-shaped
 * object (camelCase, snake_case, or nested `general.*`). Only non-empty
 * fields are returned so callers can layer objects safely.
 */
export function extractLiveSchoolSettings(
  source: unknown,
): Partial<LiveSchoolSettings> {
  if (!isRecord(source)) return {};

  const fields: Partial<LiveSchoolSettings> = {
    schoolName: pick(source, [
      'schoolName',
      'school_name',
      'name',
      'general.schoolName',
      'general.school_name',
      'general.name',
    ]),
    schoolCode: pick(source, [
      'schoolCode',
      'school_code',
      'code',
      'centreCode',
      'centre_code',
      'general.schoolCode',
      'general.school_code',
      'general.code',
    ]),
    yearEstablished: pick(source, [
      'yearEstablished',
      'year_established',
      'establishedYear',
      'established_year',
      'estYear',
      'general.yearEstablished',
      'general.year_established',
    ]),
    motto: pick(source, [
      'motto',
      'schoolMotto',
      'school_motto',
      'general.motto',
      'general.schoolMotto',
    ]),
    logoUrl: pick(source, [
      'logoUrl',
      'logo_url',
      'schoolLogo',
      'school_logo',
      'crestUrl',
      'crest_url',
      'logo',
      'crest',
      'general.logoUrl',
      'general.logo_url',
    ]),
    address: pick(source, [
      'postalAddress',
      'postal_address',
      'address',
      'general.postalAddress',
      'general.postal_address',
      'general.address',
    ]),
    phone: pick(source, [
      'phone',
      'phoneNumber',
      'phone_number',
      'telephone',
      'tel',
      'general.phone',
    ]),
    email: pick(source, [
      'email',
      'officialEmail',
      'official_email',
      'general.email',
    ]),
    emailDomain: pick(source, [
      'emailDomain',
      'email_domain',
      'domain',
      'general.emailDomain',
      'general.email_domain',
    ]),
  };

  const out: Partial<LiveSchoolSettings> = {};
  (Object.keys(fields) as Array<keyof LiveSchoolSettings>).forEach((key) => {
    const value = fields[key];
    if (value && value.trim() !== '') out[key] = value;
  });

  // Logo/crest purge (logoUrl ONLY — never touches grades, streams,
  // learners, staff, or any other field): empty, whitespace, corruption
  // literals ("[object Object]", "null", "undefined"), and non-image
  // URLs become "" so the built-in SVG crest with the live analogue
  // clock renders instead of a broken <img>.
  if (out.logoUrl !== undefined) {
    const cleaned = safeLogoUrl(out.logoUrl);
    if (cleaned === '') {
      delete out.logoUrl;
    } else {
      out.logoUrl = cleaned;
    }
  }

  return out;
}

/** Merge layers left-to-right; the last non-empty value per field wins. */
export function mergeLiveSchoolSettings(
  ...layers: Array<Partial<LiveSchoolSettings> | null | undefined>
): LiveSchoolSettings {
  const merged: LiveSchoolSettings = { ...DEFAULT_LIVE_SCHOOL_SETTINGS };
  for (const layer of layers) {
    if (!layer) continue;
    (Object.keys(DEFAULT_LIVE_SCHOOL_SETTINGS) as Array<keyof LiveSchoolSettings>).forEach(
      (key) => {
        const value = layer[key];
        if (typeof value === 'string' && value.trim() !== '') {
          merged[key] = value.trim();
        }
      },
    );
  }
  return merged;
}

function readStorageObject(key: string): SettingsRecord | null {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Detect whether a stored settings blob is corrupted — any known
 * branding field holds a nested wrapper object/array instead of a
 * primitive string (the universal-sync merge shape that renders as
 * `[object Object]` in inputs).
 */
export function hasCorruptedSettingsFields(raw: unknown): boolean {
  if (!isRecord(raw)) return false;
  const fieldKeys = [
    'schoolName', 'school_name', 'name',
    'schoolCode', 'school_code', 'code', 'centreCode', 'centre_code',
    'yearEstablished', 'year_established', 'establishedYear', 'established_year',
    'motto', 'schoolMotto', 'school_motto',
    'logoUrl', 'logo_url', 'schoolLogo', 'school_logo', 'crestUrl', 'crest_url', 'logo', 'crest',
    'postalAddress', 'postal_address', 'address',
    'phone', 'phoneNumber', 'phone_number', 'telephone', 'tel',
    'email', 'officialEmail', 'official_email',
    'emailDomain', 'email_domain', 'domain',
  ];
  const check = (obj: SettingsRecord): boolean =>
    fieldKeys.some((key) => key in obj && isWrappedSettingsValue(obj[key]));
  if (check(raw)) return true;
  if (isRecord(raw.general) && check(raw.general)) return true;
  if (isRecord(raw.settings) && check(raw.settings)) return true;
  if (isRecord(raw.profile) && check(raw.profile)) return true;
  return false;
}

/**
 * Auto-repair every known settings key in localStorage: unwrap any
 * nested per-field wrapper objects back to flat primitive strings and
 * rewrite the blob in place. Returns true when at least one key was
 * repaired. Safe to call on every app boot / Settings mount — clean
 * blobs are left untouched.
 */
export function repairCorruptedSettingsStorage(): boolean {
  let repaired = false;
  for (const key of SCHOOL_SETTINGS_STORAGE_KEYS) {
    try {
      const raw = localStorage.getItem(key);
      if (!raw) continue;
      const parsed = JSON.parse(raw);
      if (!isRecord(parsed)) continue;
      if (!hasCorruptedSettingsFields(parsed)) continue;

      const flat = normalizeSettings(parsed);
      const cleaned: SettingsRecord = { ...parsed };
      // Drop nested wrapper fields entirely, then write the unwrapped
      // primitives back under both camelCase and snake_case aliases.
      // (`attendanceRules` is a legitimate nested rules object — kept.)
      for (const fieldKey of Object.keys(cleaned)) {
        if (fieldKey === 'attendanceRules') continue;
        if (isWrappedSettingsValue(cleaned[fieldKey])) delete cleaned[fieldKey];
      }
      if (isRecord(cleaned.general)) {
        for (const fieldKey of Object.keys(cleaned.general)) {
          if (isWrappedSettingsValue(cleaned.general[fieldKey])) delete cleaned.general[fieldKey];
        }
      }
      Object.assign(cleaned, flat);
      if (flat.schoolName) cleaned.school_name = flat.schoolName;
      if (flat.schoolCode) cleaned.school_code = flat.schoolCode;
      if (flat.address) {
        cleaned.postalAddress = flat.address;
        cleaned.postal_address = flat.address;
      }
      if (flat.motto) {
        cleaned.schoolMotto = flat.motto;
        cleaned.school_motto = flat.motto;
      }
      if (flat.logoUrl) {
        cleaned.logo_url = flat.logoUrl;
        cleaned.crestUrl = flat.logoUrl;
        cleaned.crest_url = flat.logoUrl;
      }
      if (flat.yearEstablished) cleaned.year_established = flat.yearEstablished;
      if (flat.email) cleaned.officialEmail = flat.email;
      if (flat.emailDomain) cleaned.email_domain = flat.emailDomain;
      cleaned.updated_at = new Date().toISOString();
      localStorage.setItem(key, JSON.stringify(cleaned));
      repaired = true;
    } catch {
      /* unreadable blob — leave it; readers fall back to defaults */
    }
  }
  if (repaired) {
    console.warn(
      '[SettingsRepair] Repaired corrupted settings blobs in localStorage (unwrapped nested field objects).',
    );
  }
  return repaired;
}

/**
 * Read the current live school settings from localStorage, merging every
 * known settings key (lowest → highest priority) over clean defaults.
 */
export function readLiveSchoolSettings(): LiveSchoolSettings {
  const layers: Array<Partial<LiveSchoolSettings>> = [];
  for (const key of SCHOOL_SETTINGS_STORAGE_KEYS) {
    const obj = readStorageObject(key);
    if (obj) layers.push(extractLiveSchoolSettings(obj));
  }
  return mergeLiveSchoolSettings(...layers);
}

/** Broadcast a settings change to every listener in this tab. */
export function dispatchSchoolSettingsUpdated(
  detail?: Partial<LiveSchoolSettings>,
): void {
  if (typeof window === 'undefined') return;
  try {
    window.dispatchEvent(
      new CustomEvent(SCHOOL_SETTINGS_UPDATED_EVENT, { detail: detail ?? null }),
    );
    window.dispatchEvent(new CustomEvent('munyaka:data-changed'));
    window.dispatchEvent(new CustomEvent('storage-updated'));
  } catch {
    /* no-op */
  }
}

/**
 * Persist institutional fields into every known settings key (preserving
 * unrelated fields already stored there) and broadcast the update so the
 * Cover Page and any other listener refresh immediately.
 */
export function applyLiveSchoolSettings(
  partial: Partial<LiveSchoolSettings>,
): LiveSchoolSettings {
  const merged = mergeLiveSchoolSettings(readLiveSchoolSettings(), partial);

  const camelAndSnake: SettingsRecord = {
    schoolName: merged.schoolName,
    school_name: merged.schoolName,
    schoolCode: merged.schoolCode,
    school_code: merged.schoolCode,
    yearEstablished: merged.yearEstablished,
    year_established: merged.yearEstablished,
    motto: merged.motto,
    schoolMotto: merged.motto,
    school_motto: merged.motto,
    logoUrl: merged.logoUrl,
    logo_url: merged.logoUrl,
    address: merged.address,
    postalAddress: merged.address,
    postal_address: merged.address,
    phone: merged.phone,
    email: merged.email,
    officialEmail: merged.email,
    official_email: merged.email,
    emailDomain: merged.emailDomain,
    email_domain: merged.emailDomain,
    updated_at: new Date().toISOString(),
  };

  for (const key of SCHOOL_SETTINGS_STORAGE_KEYS) {
    try {
      const existing = readStorageObject(key) ?? {};
      // Strip any nested wrapper fields from the existing blob first so a
      // previously corrupted entry can never resurrect `[object Object]`.
      const cleanedExisting: SettingsRecord = { ...existing };
      for (const fieldKey of Object.keys(cleanedExisting)) {
        // `attendanceRules` is a legitimate nested rules object inside
        // the single settings blob — never strip it as a "wrapper".
        if (fieldKey === 'attendanceRules') continue;
        if (isWrappedSettingsValue(cleanedExisting[fieldKey])) {
          delete cleanedExisting[fieldKey];
        }
      }
      localStorage.setItem(key, JSON.stringify({ ...cleanedExisting, ...camelAndSnake }));
    } catch {
      /* quota / unavailable — dispatch below still refreshes listeners */
    }
  }

  dispatchSchoolSettingsUpdated(merged);
  return merged;
}

/*────────────────────────────────────────────────────────────────────────────
  Live login-quote helpers
 ────────────────────────────────────────────────────────────────────────────
 The institutional quote shown on the Login screen is persisted under
 several legacy localStorage keys (a JSON config object plus scalar
 fallbacks). These helpers are the single place that knows how to read,
 normalize, and write them so the Login banner, the Settings quote
 manager, and the Firestore sync layer always agree on the same shape.
*/

/** localStorage key holding the full login-quote config object. */
export const LOGIN_QUOTE_CONFIG_KEY = 'munyaka_login_quote_config';
/** localStorage key holding the plain quote text (scalar fallback). */
export const LOGIN_QUOTE_TEXT_KEY = 'munyaka_login_quote';
/** localStorage key holding the quote author (scalar fallback). */
export const LOGIN_QUOTE_AUTHOR_KEY = 'munyaka_login_author';
/** localStorage key holding the quote text transform (scalar fallback). */
export const LOGIN_QUOTE_TRANSFORM_KEY = 'munyaka_login_quote_transform';
/** localStorage key holding the quote accent color (scalar fallback). */
export const LOGIN_QUOTE_COLOR_KEY = 'munyaka_login_quote_color';
/** localStorage key holding the quote theme (scalar fallback). */
export const LOGIN_QUOTE_THEME_KEY = 'munyaka_login_quote_theme';
/** localStorage key holding the last synced quote payload (JSON). */
export const LOGIN_QUOTE_SETTINGS_KEY = 'munyaka_login_quote_settings';

/** Every localStorage key that may hold login-quote data. */
export const LOGIN_QUOTE_STORAGE_KEYS = [
  LOGIN_QUOTE_CONFIG_KEY,
  LOGIN_QUOTE_TEXT_KEY,
  LOGIN_QUOTE_AUTHOR_KEY,
  LOGIN_QUOTE_TRANSFORM_KEY,
  LOGIN_QUOTE_COLOR_KEY,
  LOGIN_QUOTE_THEME_KEY,
  LOGIN_QUOTE_SETTINGS_KEY,
] as const;

export interface LiveQuoteSettings {
  text: string;
  colorId: string;
  textTransform: string;
  isUppercase: boolean;
  isFlashing: boolean;
  author: string;
  /**
   * ISO timestamp of the save that produced `text`. Carried through
   * extraction/merging so a stale cached quote (older timestamp) can
   * never overwrite a newer saved one during hydration/sync. Absent on
   * legacy/untimestamped values — those layer normally (back-compat).
   */
  updatedAt?: string;
}

/** Parse an ISO string / epoch-ms number into epoch ms (0 when unusable). */
export function quoteTimestampMs(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    // Seconds-since-epoch values (< 1e11) are scaled to ms.
    return value < 1e11 ? value * 1000 : value;
  }
  if (typeof value === 'string' && value.trim() !== '') {
    const ms = Date.parse(value.trim());
    return Number.isFinite(ms) ? ms : 0;
  }
  // Firestore Timestamp-like objects ({ toMillis } / { seconds }).
  if (value && typeof value === 'object') {
    const rec = value as Record<string, any>;
    if (typeof rec.toMillis === 'function') {
      const ms = rec.toMillis();
      return typeof ms === 'number' && Number.isFinite(ms) ? ms : 0;
    }
    if (typeof rec.seconds === 'number' && Number.isFinite(rec.seconds)) {
      return rec.seconds * 1000;
    }
  }
  return 0;
}

/** First usable save timestamp found on a quote-shaped record (epoch ms). */
export function extractQuoteTimestampMs(source: unknown): number {
  if (!isRecord(source)) return 0;
  for (const key of ['updatedAt', 'updated_at', 'lastModified', 'modifiedAt', 'savedAt']) {
    const ms = quoteTimestampMs(source[key]);
    if (ms > 0) return ms;
  }
  return 0;
}

/** Clean fallback used only when no saved quote exists anywhere. */
export const DEFAULT_LIVE_QUOTE_SETTINGS: LiveQuoteSettings = {
  text: 'Even if we lack every thing in life, i pray we never lack the favour of God',
  colorId: 'indigo',
  textTransform: 'standard',
  isUppercase: false,
  isFlashing: false,
  author: '',
};

const asNonEmptyString = (value: unknown): string =>
  typeof value === 'string' && value.trim() !== '' ? value.trim() : '';

/**
 * Normalize any quote-shaped object (Firestore doc, localStorage config,
 * or scalar fallbacks) into a `LiveQuoteSettings`. Only non-empty fields
 * are returned so callers can layer objects safely.
 */
export function extractLiveQuoteSettings(
  source: unknown,
): Partial<LiveQuoteSettings> {
  if (!isRecord(source)) return {};
  // Unwrap universal-sync per-field docs ({ text: { value: "..." } }) first.
  const normalized: SettingsRecord = {};
  for (const key of Object.keys(source)) {
    normalized[key] = isWrappedSettingsValue(source[key])
      ? unwrapSettingsValue(source[key])
      : source[key];
  }
  const record: SettingsRecord = normalized;

  // STRICT explicit-key read: loginQuote / activeLoginQuote / quoteText /
  // quote / text only — never `value` on a whole settings blob, never by
  // index or Object.values(). A candidate that matches the source's
  // postalAddress/motto/schoolName/academicYear (or looks like a P.O. Box
  // or a bare year like "2026") is rejected.
  const explicitText = resolveLoginQuoteText(source);
  const text = explicitText !== '' ? explicitText : '';
  const colorId = pick(record, [
    'colorId',
    'accentColor',
    'accent_color',
    'color',
    'theme',
  ]);
  const textTransform = pick(record, [
    'textTransform',
    'text_transform',
    'textStyle',
    'text_style',
  ]);
  const author = pick(record, ['author', 'quoteAuthor', 'quote_author']);

  const out: Partial<LiveQuoteSettings> = {};
  if (text && isValidLoginQuoteText(text, source)) out.text = text;
  if (colorId) out.colorId = colorId;
  if (textTransform) out.textTransform = textTransform;
  if (author) out.author = author;
  if (typeof record.isUppercase === 'boolean') {
    out.isUppercase = record.isUppercase;
  } else if (textTransform) {
    out.isUppercase = textTransform === 'uppercase';
  }
  if (typeof record.isFlashing === 'boolean') {
    out.isFlashing = record.isFlashing;
  }
  // Carry the save timestamp through so merges can arbitrate freshness:
  // a newer saved quote must always beat an older cached one.
  const tsMs = extractQuoteTimestampMs(source);
  if (tsMs > 0) out.updatedAt = new Date(tsMs).toISOString();
  return out;
}

/**
 * Merge layers left-to-right; the last non-empty value per field wins —
 * EXCEPT the quote text, which is timestamp-arbitrated: when both the
 * layer being merged and the accumulated result carry a save timestamp
 * and the layer's timestamp is strictly older, its text is skipped so a
 * stale cached quote can never overwrite a newer saved one. Styling
 * fields still layer normally, and untimestamped layers (legacy saves,
 * scalar fallbacks) keep the historical last-wins behavior.
 */
export function mergeLiveQuoteSettings(
  ...layers: Array<Partial<LiveQuoteSettings> | null | undefined>
): LiveQuoteSettings {
  const merged: LiveQuoteSettings = { ...DEFAULT_LIVE_QUOTE_SETTINGS };
  let mergedTsMs = 0;
  for (const layer of layers) {
    if (!layer) continue;
    const layerTsMs = quoteTimestampMs(layer.updatedAt);
    const layerIsStale =
      layerTsMs > 0 && mergedTsMs > 0 && layerTsMs < mergedTsMs;
    if (
      !layerIsStale &&
      typeof layer.text === 'string' &&
      layer.text.trim() !== '' &&
      isValidLoginQuoteText(layer.text)
    ) {
      merged.text = layer.text.trim();
    }
    if (layerTsMs > mergedTsMs) {
      mergedTsMs = layerTsMs;
      merged.updatedAt = new Date(layerTsMs).toISOString();
    }
    if (typeof layer.colorId === 'string' && layer.colorId.trim() !== '') {
      merged.colorId = layer.colorId.trim();
    }
    if (typeof layer.textTransform === 'string' && layer.textTransform.trim() !== '') {
      merged.textTransform = layer.textTransform.trim();
    }
    if (typeof layer.author === 'string' && layer.author.trim() !== '') {
      merged.author = layer.author.trim();
    }
    if (typeof layer.isUppercase === 'boolean') {
      merged.isUppercase = layer.isUppercase;
    }
    if (typeof layer.isFlashing === 'boolean') {
      merged.isFlashing = layer.isFlashing;
    }
  }
  // Keep the boolean flag and the transform string consistent.
  if (merged.textTransform === 'uppercase') merged.isUppercase = true;
  return merged;
}

/**
 * Read the current live quote settings from localStorage, merging the
 * JSON config object over the scalar fallback keys and clean defaults.
 */
export function readLiveQuoteSettings(): LiveQuoteSettings {
  const layers: Array<Partial<LiveQuoteSettings>> = [];

  // Scalar fallback keys FIRST: they carry no timestamp, so layering them
  // last would let a stale scalar string beat a newer timestamped config
  // object. The timestamped config/settings objects layer after them and
  // win whenever they hold a valid quote.
  const scalarLayer: Partial<LiveQuoteSettings> = {};
  try {
    const text = asNonEmptyString(localStorage.getItem(LOGIN_QUOTE_TEXT_KEY));
    if (text && isValidLoginQuoteText(text)) scalarLayer.text = text;
    const color = asNonEmptyString(localStorage.getItem(LOGIN_QUOTE_COLOR_KEY));
    if (color) scalarLayer.colorId = color;
    const transform = asNonEmptyString(
      localStorage.getItem(LOGIN_QUOTE_TRANSFORM_KEY),
    );
    if (transform) {
      scalarLayer.textTransform = transform;
      scalarLayer.isUppercase = transform === 'uppercase';
    }
    const author = asNonEmptyString(localStorage.getItem(LOGIN_QUOTE_AUTHOR_KEY));
    if (author) scalarLayer.author = author;
  } catch {
    /* localStorage unavailable — defaults below still apply */
  }
  layers.push(scalarLayer);

  const configObj = readStorageObject(LOGIN_QUOTE_CONFIG_KEY);
  if (configObj) layers.push(extractLiveQuoteSettings(configObj));

  const settingsObj = readStorageObject(LOGIN_QUOTE_SETTINGS_KEY);
  if (settingsObj) layers.push(extractLiveQuoteSettings(settingsObj));

  return mergeLiveQuoteSettings(...layers);
}

/** Broadcast a quote change to every listener in this tab. */
export function dispatchQuoteSettingsUpdated(
  detail?: Partial<LiveQuoteSettings>,
): void {
  if (typeof window === 'undefined') return;
  try {
    window.dispatchEvent(
      new CustomEvent('munyaka:login-quote-updated', { detail: detail ?? null }),
    );
    window.dispatchEvent(new CustomEvent('munyaka:data-changed'));
    window.dispatchEvent(new CustomEvent('storage-updated'));
  } catch {
    /* no-op */
  }
}

/**
 * Persist quote fields into every known quote key (config object +
 * scalar fallbacks, preserving unrelated fields already stored) and
 * broadcast the update so the Login banner refreshes immediately.
 */
export function applyLiveQuoteSettings(
  partial: Partial<LiveQuoteSettings>,
): LiveQuoteSettings {
  const merged = mergeLiveQuoteSettings(readLiveQuoteSettings(), partial);

  // Fresh save stamp: a genuine save (no incoming timestamp, or an
  // incoming one that is not newer than what is already stored) is
  // stamped NOW so it always wins future freshness comparisons. An
  // incoming NEWER timestamp (a fresher Firestore doc) is preserved
  // verbatim so other devices compare against the true save time.
  const incomingTsMs = quoteTimestampMs(partial.updatedAt);
  const storedTsMs = quoteTimestampMs(merged.updatedAt);
  const effectiveTsMs =
    incomingTsMs > 0 && incomingTsMs >= storedTsMs
      ? incomingTsMs
      : Math.max(Date.now(), storedTsMs);
  const effectiveUpdatedAt = new Date(effectiveTsMs).toISOString();
  merged.updatedAt = effectiveUpdatedAt;

  const config: SettingsRecord = {
    loginQuote: merged.text,
    activeLoginQuote: merged.text,
    text: merged.text,
    quote: merged.text,
    colorId: merged.colorId,
    accentColor: merged.colorId,
    textTransform: merged.textTransform,
    textStyle: merged.textTransform,
    isUppercase: merged.isUppercase,
    isFlashing: merged.isFlashing,
    author: merged.author,
    updatedAt: effectiveUpdatedAt,
    updated_at: effectiveUpdatedAt,
  };

  try {
    const existingConfig = readStorageObject(LOGIN_QUOTE_CONFIG_KEY) ?? {};
    const cleanedConfig: SettingsRecord = { ...existingConfig };
    for (const fieldKey of Object.keys(cleanedConfig)) {
      if (isWrappedSettingsValue(cleanedConfig[fieldKey])) {
        delete cleanedConfig[fieldKey];
      }
    }
    localStorage.setItem(
      LOGIN_QUOTE_CONFIG_KEY,
      JSON.stringify({ ...cleanedConfig, ...config }),
    );
    localStorage.setItem(LOGIN_QUOTE_TEXT_KEY, merged.text);
    localStorage.setItem(LOGIN_QUOTE_COLOR_KEY, merged.colorId);
    localStorage.setItem(LOGIN_QUOTE_TRANSFORM_KEY, merged.textTransform);
    localStorage.setItem(LOGIN_QUOTE_THEME_KEY, merged.colorId);
    if (merged.author) {
      localStorage.setItem(LOGIN_QUOTE_AUTHOR_KEY, merged.author);
    }
    localStorage.setItem(LOGIN_QUOTE_SETTINGS_KEY, JSON.stringify(config));
  } catch {
    /* quota / unavailable — dispatch below still refreshes listeners */
  }

  dispatchQuoteSettingsUpdated(merged);
  return merged;
}

/**
 * React hook returning the live login-quote settings. Re-reads
 * localStorage whenever the quote is saved, pulled from the cloud, or
 * changed in another tab — so the Login banner updates without a reload.
 */
export function useLiveQuoteSettings(): LiveQuoteSettings {
  const [settings, setSettings] = useState<LiveQuoteSettings>(() =>
    readLiveQuoteSettings(),
  );

  useEffect(() => {
    const update = () => setSettings(readLiveQuoteSettings());
    const events = [
      'munyaka:login-quote-updated',
      'munyaka:data-changed',
      'storage-updated',
      'storage',
    ];
    events.forEach((eventName) => window.addEventListener(eventName, update));
    return () => {
      events.forEach((eventName) => window.removeEventListener(eventName, update));
    };
  }, []);

  return settings;
}

/**
 * React hook returning the live school settings. Re-reads localStorage
 * whenever settings are saved (Settings page), pulled from the cloud, or
 * changed in another tab — so consumers update without a reload.
 *
 * `contextSettings` (e.g. from SchoolContext) is only used as an initial
 * fallback layer beneath localStorage; later updates always come from
 * storage so a stale context snapshot can never override a fresh save.
 */
export function useLiveSchoolSettings(
  contextSettings?: SettingsRecord | null,
): LiveSchoolSettings {
  const [settings, setSettings] = useState<LiveSchoolSettings>(() => {
    const fromStorage = readLiveSchoolSettings();
    if (isRecord(contextSettings)) {
      return mergeLiveSchoolSettings(
        extractLiveSchoolSettings(contextSettings),
        fromStorage,
      );
    }
    return fromStorage;
  });

  useEffect(() => {
    const update = () => setSettings(readLiveSchoolSettings());
    const events = [
      SCHOOL_SETTINGS_UPDATED_EVENT,
      'munyaka:data-changed',
      'storage-updated',
      'storage',
    ];
    events.forEach((eventName) => window.addEventListener(eventName, update));
    return () => {
      events.forEach((eventName) => window.removeEventListener(eventName, update));
    };
  }, []);

  return settings;
}
