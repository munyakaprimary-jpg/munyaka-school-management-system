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
 *  - Functions, symbols, `File`/`Blob`/`ArrayBuffer`/typed arrays and any
 *    other non-plain objects are stripped (object properties dropped,
 *    array elements become `null`). Plain objects are rebuilt key-by-key
 *    so prototype chains never leak into the payload.
 *  - Arrays nested directly inside arrays are flattened one level at a
 *    time (recursively), so the result never contains array-in-array.
 *  - Circular references are broken (revisited nodes become `null`).
 *  - Strings longer than ~900 KB (oversized base64 blobs) are truncated
 *    with a `console.warn` instead of sending an invalid oversized
 *    payload. Whole documents are also size-checked by
 *    `sanitizeDocument` / `assertDocumentSize`.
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

function truncateString(value: string, path: string): string {
  // ~900 KB guard: oversized base64 blobs would blow the 1 MiB doc limit.
  if (value.length > FIRESTORE_MAX_FIELD_BYTES) {
    console.warn(
      `[firestoreSanitize] Field "${path}" is ${value.length} chars (> ~900 KB) — truncating before Firestore push.`,
    );
    return value.slice(0, FIRESTORE_MAX_FIELD_BYTES);
  }
  return value;
}

function sanitizeValue(value: any, seen: WeakSet<object>, path: string): any {
  if (value === null || value === undefined) return DROP;

  const t = typeof value;
  if (t === 'string') return truncateString(value, path);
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
  if (isFileLike(value) || isArrayBufferLike(value)) return DROP;

  if (Array.isArray(value)) {
    if (seen.has(value)) return null;
    seen.add(value);
    const out: any[] = [];
    for (let i = 0; i < value.length; i++) {
      const item = value[i];
      if (Array.isArray(item)) {
        // Flatten nested arrays (recursively) — Firestore forbids
        // arrays directly inside arrays.
        const flat = sanitizeValue(item, seen, `${path}[${i}]`);
        if (Array.isArray(flat)) out.push(...flat);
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
    if (!isPlain) {
      // Class instances / exotic objects: keep only their own enumerable
      // JSON-safe properties, rebuilt as a plain object (no prototype).
      const out: Record<string, any> = {};
      for (const k of Object.keys(value)) {
        const sanitized = sanitizeValue(value[k], seen, path ? `${path}.${k}` : k);
        if (sanitized !== DROP) out[k] = sanitized;
      }
      return out;
    }
    const out: Record<string, any> = {};
    for (const k of Object.keys(value)) {
      const sanitized = sanitizeValue(value[k], seen, path ? `${path}.${k}` : k);
      if (sanitized !== DROP) out[k] = sanitized;
    }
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

/**
 * Sanitize a document payload and enforce the ~1 MiB Firestore limit.
 * Oversized documents have their largest string fields truncated (with a
 * warning) until they fit; if still oversized, the largest fields are
 * dropped entirely. Always returns a plain object safe for `setDoc`.
 */
export function sanitizeDocument(
  payload: Record<string, any>,
  context = 'document',
): Record<string, any> {
  const sanitized = sanitizeForFirestore(payload);
  const docObj: Record<string, any> =
    sanitized && typeof sanitized === 'object' && !Array.isArray(sanitized) ? sanitized : {};

  let json = '';
  try {
    json = JSON.stringify(docObj);
  } catch {
    return {};
  }
  if (byteLength(json) <= FIRESTORE_MAX_DOC_BYTES) return docObj;

  console.warn(
    `[firestoreSanitize] ${context} is ${byteLength(json)} bytes (> 1 MiB Firestore limit) — truncating largest fields.`,
  );

  // Truncate string fields largest-first until the document fits.
  const stringKeys = Object.keys(docObj)
    .filter((k) => typeof docObj[k] === 'string')
    .sort((a, b) => (docObj[b] as string).length - (docObj[a] as string).length);

  for (const key of stringKeys) {
    const overBy = byteLength(JSON.stringify(docObj)) - FIRESTORE_MAX_DOC_BYTES;
    if (overBy <= 0) break;
    const current: string = docObj[key];
    const keep = Math.max(0, current.length - overBy - 64);
    console.warn(
      `[firestoreSanitize] ${context}: truncating field "${key}" from ${current.length} to ${keep} chars to fit Firestore limit.`,
    );
    docObj[key] = current.slice(0, keep);
  }

  // Last resort: drop remaining oversized string fields entirely.
  try {
    json = JSON.stringify(docObj);
  } catch {
    return {};
  }
  if (byteLength(json) > FIRESTORE_MAX_DOC_BYTES) {
    for (const key of Object.keys(docObj)) {
      if (typeof docObj[key] === 'string' && (docObj[key] as string).length > 1024) {
        console.warn(
          `[firestoreSanitize] ${context}: dropping oversized field "${key}" (${(docObj[key] as string).length} chars) — document still exceeds Firestore limit.`,
        );
        delete docObj[key];
      }
    }
  }
  return docObj;
}

/**
 * Find the first field path in a payload that Firestore would reject
 * (undefined, non-finite number, function/symbol/File/Blob, nested array,
 * oversized string). Used to log the exact offending field when a push
 * fails with `invalid-argument`. Returns `null` when the payload is clean.
 */
export function findInvalidField(value: any, path = '', seen: WeakSet<object> = new WeakSet()): string | null {
  if (value === undefined) return path || '(root)';
  const t = typeof value;
  if (t === 'number' && !Number.isFinite(value)) return path || '(root)';
  if (t === 'function' || t === 'symbol') return path || '(root)';
  if (t === 'string') {
    return value.length > FIRESTORE_MAX_FIELD_BYTES ? path || '(root)' : null;
  }
  if (value === null || t !== 'object') return null;
  if (value instanceof Date || isTimestampLike(value)) return null;
  if (isFileLike(value) || isArrayBufferLike(value)) return path || '(root)';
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
    const bad = findInvalidField(value[k], path ? `${path}.${k}` : k, seen);
    if (bad) return bad;
  }
  return null;
}
