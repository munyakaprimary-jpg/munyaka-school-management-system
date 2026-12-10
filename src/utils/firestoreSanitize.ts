/**
 * firestoreSanitize.ts — Deep-sanitize every outgoing Firestore payload.
 *
 * Firestore rejects documents with `invalid-argument` when they contain:
 *  - `undefined` values (unless `ignoreUndefinedProperties` is enabled)
 *  - `NaN` / `Infinity` / `-Infinity` numbers
 *  - functions, symbols, `File`/`Blob` objects, class instances
 *  - arrays nested directly inside arrays
 *  - documents larger than ~1 MiB (e.g. oversized base64 strings)
 *
 * `sanitizeForFirestore` recursively walks any value and returns a plain,
 * JSON-safe structure that Firestore always accepts:
 *  - `undefined` object properties are stripped entirely; `undefined`
 *    array elements become `null`.
 *  - Non-finite numbers (`NaN`, `±Infinity`) become `null`.
 *  - `Date` objects become ISO strings; Firestore `Timestamp`s become ISO
 *    strings too (detected structurally via `toMillis`, so this module has
 *    no hard dependency on the Firestore SDK).
 *  - **Deserialized sentinels** that round-tripped through `localStorage`
 *    (plain objects that used to be a `Timestamp` — `{seconds, nanoseconds}`
 *    — or a `serverTimestamp()` sentinel — `{_methodName: 'serverTimestamp'}`
 *    or `{_serverTimestampBehavior}`) are converted cleanly to ISO strings
 *    instead of leaking their internal shape into the document.
 *  - Functions, symbols, `File`/`Blob`/`ArrayBuffer`/typed arrays and any
 *    other non-plain objects are stripped (object properties dropped,
 *    array elements become `null`). Plain objects are rebuilt key-by-key
 *    so prototype chains never leak into the payload.
 *  - Arrays nested directly inside arrays are wrapped as
 *    `{ items: [...] }` — Firestore rejects arrays inside arrays, and
 *    wrapping preserves the data instead of flattening it away.
 *  - **Invalid field keys** (empty string, or containing `.` `/` `[` `]`
 *    `*` `~`, reserved `__name__`-style names, or longer than 1500 bytes)
 *    are sanitized to a safe key (`_` for empty, offending characters
 *    replaced with `_`) so `setDoc` never rejects the document.
 *  - Circular references are broken (revisited nodes become `null`).
 *  - Strings longer than ~900 KB (oversized base64 blobs) are truncated
 *    byte-accurately with a `console.warn` instead of sending an invalid
 *    oversized payload; lone UTF-16 surrogates (rejected by Firestore)
 *    are stripped. Whole documents are also size-checked by
 *    `sanitizeDocument`, which truncates/drops the largest string fields
 *    at any depth until the document fits the 1 MiB limit.
 *
 * Every sync engine must run payloads through `sanitizeDocument` before
 * calling `setDoc` / `updateDoc`.
 */

/** Firestore's hard document limit is 1 MiB (1,048,576 bytes). */
export const FIRESTORE_MAX_DOC_BYTES = 1024 * 1024;

/** Warn/truncate threshold for individual string fields (~900 KB). */
export const FIRESTORE_MAX_FIELD_BYTES = 900 * 1024;

/** Sentinel returned for values that must be dropped from objects. */
const DROP = Symbol('firestoreSanitize.drop');

function isFileLike(value: unknown): boolean {
  if (typeof File !== 'undefined' && value instanceof File) return true;
  if (typeof Blob !== 'undefined' && value instanceof Blob) return true;
  return false;
}

function isArrayBufferLike(value: unknown): boolean {
  if (typeof ArrayBuffer !== 'undefined' && value instanceof ArrayBuffer) return true;
  if (typeof SharedArrayBuffer !== 'undefined' && value instanceof SharedArrayBuffer) return true;
  if (ArrayBuffer.isView(value as ArrayBufferView)) return true;
  return false;
}

/** Structural Firestore Timestamp check (avoids importing the SDK here). */
function isTimestampLike(value: any): boolean {
  return (
    value !== null &&
    typeof value === 'object' &&
    typeof value.toMillis === 'function' &&
    typeof value.toDate === 'function'
  );
}

/**
 * Detect a *deserialized* Firestore sentinel: a plain object that was once
 * a `Timestamp` or a `serverTimestamp()` sentinel but round-tripped
 * through `JSON.stringify`/`localStorage`, losing its prototype/methods.
 * Returns the epoch millis it represents, or `null` when the value is not
 * a sentinel. Shapes handled:
 *  - `{ seconds: number, nanoseconds?: number }` (Timestamp JSON form)
 *  - `{ _methodName: 'serverTimestamp', ... }` (serverTimestamp sentinel)
 *  - `{ _serverTimestampBehavior: ... }` (serverTimestamp sentinel)
 *  - `{ _seconds, _nanoseconds }` (internal Timestamp fields)
 */
function deserializedSentinelMillis(value: any): number | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  const keys = Object.keys(value);

  // serverTimestamp() sentinel — no meaningful local time; use "now" so
  // the field still carries a valid timestamp value.
  if (
    value._methodName === 'serverTimestamp' ||
    '_serverTimestampBehavior' in value ||
    (keys.length <= 3 && keys.some((k) => k.startsWith('_methodName')))
  ) {
    return Date.now();
  }

  // Timestamp JSON form: { seconds, nanoseconds? }
  const seconds = typeof value.seconds === 'number' ? value.seconds : value._seconds;
  if (typeof seconds === 'number' && Number.isFinite(seconds)) {
    const nanos =
      typeof value.nanoseconds === 'number'
        ? value.nanoseconds
        : typeof value._nanoseconds === 'number'
          ? value._nanoseconds
          : 0;
    const ms = seconds * 1000 + Math.floor((Number.isFinite(nanos) ? nanos : 0) / 1e6);
    return Number.isFinite(ms) ? ms : null;
  }
  return null;
}

/** Characters Firestore forbids in field names: `.` `/` `[` `]` `*` `~`. */
const INVALID_KEY_CHARS = /[.\/\[\]*~]/g;

/**
 * Sanitize an object key into a Firestore-safe field name: empty keys
 * become `_`, forbidden characters are replaced with `_`. Returns `null`
 * when the key cannot be made safe (caller drops the property).
 */
function sanitizeKey(key: string): string | null {
  if (key === '') return '_';
  let cleaned = key.replace(INVALID_KEY_CHARS, '_');
  // Reserved `__name__`-style keys: prefix with `field_` so the result no
  // longer matches `^__.*__$` (a single `_` prefix would still match).
  if (RESERVED_KEY_PATTERN.test(cleaned)) cleaned = `field_${cleaned}`;
  if (byteLength(cleaned) > MAX_KEY_BYTES) {
    cleaned = truncateToBytes(cleaned, MAX_KEY_BYTES);
  }
  return cleaned === '' ? null : cleaned;
}

/** True when a key would be rejected by Firestore as-is. */
function isInvalidKey(key: string): boolean {
  return (
    key === '' ||
    /[.\/\[\]*~]/.test(key) ||
    RESERVED_KEY_PATTERN.test(key) ||
    byteLength(key) > MAX_KEY_BYTES
  );
}

/** Firestore reserves field names matching `__.*__` (e.g. `__name__`). */
const RESERVED_KEY_PATTERN = /^__.*__$/;

/** Firestore field-name limit is 1500 bytes. */
const MAX_KEY_BYTES = 1500;

/**
 * Truncate a string to at most `maxBytes` UTF-8 bytes without splitting a
 * multi-byte character (or a surrogate pair).
 */
function truncateToBytes(value: string, maxBytes: number): string {
  if (byteLength(value) <= maxBytes) return value;
  let bytes = 0;
  let end = 0;
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    let charBytes = 1;
    let charLen = 1;
    if (code >= 0x80 && code < 0x800) charBytes = 2;
    else if (code >= 0xd800 && code <= 0xdbff) {
      charBytes = 4;
      charLen = 2;
    } else if (code >= 0x800) charBytes = 3;
    if (bytes + charBytes > maxBytes) break;
    bytes += charBytes;
    end = i + charLen;
    i += charLen - 1;
  }
  return value.slice(0, end);
}

/**
 * Strip lone UTF-16 surrogates. Firestore (like protobuf strings) rejects
 * strings containing unpaired surrogates with `invalid-argument`.
 */
function stripLoneSurrogates(value: string): string {
  let out = '';
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        out += value[i] + value[i + 1];
        i++;
      }
      // unpaired high surrogate — dropped
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      // unpaired low surrogate — dropped
    } else {
      out += value[i];
    }
  }
  return out;
}

function truncateString(value: string, path: string): string {
  // Lone surrogates are rejected by Firestore — strip them first.
  const clean = stripLoneSurrogates(value);
  // ~900 KB guard (byte-accurate): oversized base64 blobs would blow the
  // 1 MiB document limit.
  if (byteLength(clean) > FIRESTORE_MAX_FIELD_BYTES) {
    console.warn(
      `[firestoreSanitize] Field "${path}" is ${byteLength(clean)} bytes (> ~900 KB) — truncating before Firestore push.`,
    );
    return truncateToBytes(clean, FIRESTORE_MAX_FIELD_BYTES);
  }
  return clean;
}

function sanitizeValue(value: any, seen: WeakSet<object>, path: string): any {
  if (value === null || value === undefined) return DROP;

  const t = typeof value;
  if (t === 'string') {
    // Guard against "[object Object]" corruption strings — these arise when
    // a nested object is coerced to string (e.g. String(obj) or template
    // literal). They must never reach Firestore or localStorage.
    const trimmed = value.trim();
    if (trimmed === '[object Object]' || trimmed === 'undefined' || trimmed === 'null') {
      return DROP;
    }
    return truncateString(value, path);
  }
  if (t === 'boolean') return value;
  if (t === 'number') return Number.isFinite(value) ? value : null;
  if (t === 'bigint') {
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }
  if (t === 'function' || t === 'symbol') return DROP;

  // Objects from here on.
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) ? value.toISOString() : null;
  }
  if (isTimestampLike(value)) {
    try {
      return new Date(value.toMillis()).toISOString();
    } catch {
      return null;
    }
  }
  // Deserialized Timestamp / serverTimestamp sentinels (from localStorage
  // JSON round-trips) — convert cleanly to ISO strings.
  const sentinelMs = deserializedSentinelMillis(value);
  if (sentinelMs !== null) {
    return new Date(sentinelMs).toISOString();
  }
  if (isFileLike(value) || isArrayBufferLike(value)) return DROP;
  // RegExp / Error instances have no Firestore representation — drop them
  // instead of leaking their (empty) own-key shape into the document.
  if (value instanceof RegExp || value instanceof Error) return DROP;

  if (Array.isArray(value)) {
    if (seen.has(value)) return null;
    seen.add(value);
    const out: any[] = [];
    for (let i = 0; i < value.length; i++) {
      const item = value[i];
      if (Array.isArray(item)) {
        // Firestore rejects arrays directly inside arrays. Wrap the inner
        // array as `{ items: [...] }` (recursively sanitized) so the data
        // survives instead of being flattened away.
        const inner = sanitizeValue(item, seen, `${path}[${i}]`);
        out.push({ items: Array.isArray(inner) ? inner : [] });
        continue;
      }
      const sanitized = sanitizeValue(item, seen, `${path}[${i}]`);
      out.push(sanitized === DROP ? null : sanitized);
    }
    return out;
  }

  if (t === 'object') {
    if (seen.has(value)) return null;
    seen.add(value);
    const proto = Object.getPrototypeOf(value);
    const isPlain = proto === Object.prototype || proto === null;
    // Plain objects AND class instances are rebuilt key-by-key as plain
    // objects (no prototype chain leaks). Keys are sanitized so empty or
    // `.`/`/`[`/`]`/`*`/`~`-containing names never reach Firestore.
    const out: Record<string, any> = {};
    for (const k of Object.keys(value)) {
      const safeKey = sanitizeKey(k);
      if (safeKey === null) continue;
      const sanitized = sanitizeValue(value[k], seen, path ? `${path}.${k}` : k);
      if (sanitized !== DROP) out[safeKey] = sanitized;
    }
    void isPlain;
    return out;
  }

  return DROP;
}

/**
 * Recursively sanitize any value into a Firestore-safe, plain JSON-safe
 * structure. Returns `null` for values that cannot be represented.
 */
export function sanitizeForFirestore(value: any): any {
  const sanitized = sanitizeValue(value, new WeakSet(), '');
  return sanitized === DROP ? null : sanitized;
}

/** Approximate UTF-8 byte length of a string. */
export function byteLength(str: string): number {
  let bytes = 0;
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff) {
      bytes += 4;
      i++; // skip low surrogate
    } else bytes += 3;
  }
  return bytes;
}

/** Collect every string field (at any depth) with a setter for it. */
function collectStringFields(
  node: any,
  path: string,
  out: Array<{ path: string; get: () => string; set: (v: string) => void }>,
  seen: WeakSet<object>,
): void {
  if (node === null || typeof node !== 'object' || seen.has(node)) return;
  seen.add(node);
  if (Array.isArray(node)) {
    node.forEach((item, i) => {
      const itemPath = `${path}[${i}]`;
      if (typeof item === 'string') {
        out.push({ path: itemPath, get: () => node[i] as string, set: (v) => { node[i] = v; } });
      } else {
        collectStringFields(item, itemPath, out, seen);
      }
    });
    return;
  }
  for (const k of Object.keys(node)) {
    const childPath = path ? `${path}.${k}` : k;
    const v = node[k];
    if (typeof v === 'string') {
      out.push({ path: childPath, get: () => node[k] as string, set: (nv) => { node[k] = nv; } });
    } else {
      collectStringFields(v, childPath, out, seen);
    }
  }
}

/**
 * Sanitize a document payload and enforce the ~1 MiB Firestore limit.
 * Oversized documents have their largest string fields — at ANY depth,
 * including inside nested objects and arrays — truncated (with a warning)
 * until they fit; if still oversized, the largest fields are dropped
 * entirely. Always returns a plain object safe for `setDoc`.
 */
export function sanitizeDocument(
  payload: Record<string, any>,
  context = 'document',
): Record<string, any> {
  const sanitized = sanitizeForFirestore(payload);
  const docObj: Record<string, any> =
    sanitized && typeof sanitized === 'object' && !Array.isArray(sanitized) ? sanitized : {};

  const measure = (): number => {
    try {
      return byteLength(JSON.stringify(docObj));
    } catch {
      return Number.POSITIVE_INFINITY;
    }
  };

  let size = measure();
  if (size === Number.POSITIVE_INFINITY) return {};
  if (size <= FIRESTORE_MAX_DOC_BYTES) return docObj;

  console.warn(
    `[firestoreSanitize] ${context} is ${size} bytes (> 1 MiB Firestore limit) — truncating largest fields.`,
  );

  // Truncate string fields largest-first (any depth) until the doc fits.
  const fields: Array<{ path: string; get: () => string; set: (v: string) => void }> = [];
  collectStringFields(docObj, '', fields, new WeakSet());
  fields.sort((a, b) => byteLength(b.get()) - byteLength(a.get()));

  for (const field of fields) {
    if (size <= FIRESTORE_MAX_DOC_BYTES) break;
    const current = field.get();
    const overBy = size - FIRESTORE_MAX_DOC_BYTES;
    const keepBytes = Math.max(0, byteLength(current) - overBy - 64);
    const truncated = truncateToBytes(current, keepBytes);
    console.warn(
      `[firestoreSanitize] ${context}: truncating field "${field.path}" from ${byteLength(current)} to ${byteLength(truncated)} bytes to fit Firestore limit.`,
    );
    field.set(truncated);
    size = measure();
    if (size === Number.POSITIVE_INFINITY) return {};
  }

  // Last resort: drop remaining oversized string fields entirely.
  if (size > FIRESTORE_MAX_DOC_BYTES) {
    for (const field of fields) {
      if (size <= FIRESTORE_MAX_DOC_BYTES) break;
      const current = field.get();
      if (byteLength(current) > 1024) {
        console.warn(
          `[firestoreSanitize] ${context}: dropping oversized field "${field.path}" (${byteLength(current)} bytes) — document still exceeds Firestore limit.`,
        );
        field.set('');
        size = measure();
        if (size === Number.POSITIVE_INFINITY) return {};
      }
    }
  }
  return docObj;
}

/**
 * Safely coerce any value to a finite number, falling back to `0`.
 * Handles: numbers (including NaN/Infinity → 0), numeric strings,
 * wrapper objects ({ value: ... }), and everything else → 0.
 * Use this for learner counts, grade/stream statistics, fee amounts, etc.
 * so `NaN` can never propagate into the UI or Firestore.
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
  if (value !== null && typeof value === 'object') {
    // Wrapper object ({ value: ... }) — unwrap one level.
    const inner = (value as Record<string, any>).value;
    if (inner !== undefined) return safeNumber(inner, fallback);
  }
  return fallback;
}

/**
 * Safely coerce any value to a string, falling back to `''`.
 * Handles: strings (trimmed), numbers, booleans, wrapper objects.
 * Returns `''` for objects that cannot be unwrapped, `[object Object]`,
 * `undefined`, `null`, and non-finite numbers.
 * Use this for logoUrl/crestUrl, stream names, teacher names, etc.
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
  if (value !== null && typeof value === 'object') {
    const rec = value as Record<string, any>;
    // Wrapper object ({ value: ... }) — unwrap.
    if ('value' in rec) return safeString(rec.value, fallback);
    if ('data' in rec) return safeString(rec.data, fallback);
    if ('text' in rec) return safeString(rec.text, fallback);
  }
  return fallback;
}

/**
 * Find the first field path in a payload that Firestore would reject
 * (undefined, non-finite number, function/symbol/File/Blob, nested array,
 * oversized string, invalid key, deserialized sentinel). Used to log the
 * exact offending field when a push fails with `invalid-argument`.
 * Returns `null` when the payload is clean.
 */
export function findInvalidField(value: any, path = '', seen: WeakSet<object> = new WeakSet()): string | null {
  if (value === undefined) return path || '(root)';
  const t = typeof value;
  if (t === 'number' && !Number.isFinite(value)) return path || '(root)';
  if (t === 'function' || t === 'symbol') return path || '(root)';
  if (t === 'string') {
    if (byteLength(value) > FIRESTORE_MAX_FIELD_BYTES) return path || '(root)';
    // Lone surrogates are rejected by Firestore.
    if (/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(value)) {
      return path || '(root)';
    }
    return null;
  }
  if (value === null || t !== 'object') return null;
  if (value instanceof Date || isTimestampLike(value)) return null;
  if (deserializedSentinelMillis(value) !== null) return path || '(root)';
  if (isFileLike(value) || isArrayBufferLike(value)) return path || '(root)';
  if (value instanceof RegExp || value instanceof Error) return path || '(root)';
  if (seen.has(value)) return null;
  seen.add(value);

  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      const itemPath = `${path}[${i}]`;
      if (Array.isArray(value[i])) return itemPath;
      const bad = findInvalidField(value[i], itemPath, seen);
      if (bad) return bad;
    }
    return null;
  }

  for (const k of Object.keys(value)) {
    const childPath = path ? `${path}.${k}` : k;
    if (isInvalidKey(k)) return childPath;
    const bad = findInvalidField(value[k], childPath, seen);
    if (bad) return bad;
  }
  return null;
}
