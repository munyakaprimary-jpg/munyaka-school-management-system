import { useEffect, useState } from 'react';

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
  schoolName: 'Munyaka Primary & Junior School',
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
      for (const fieldKey of Object.keys(cleaned)) {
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

  const text = pick(record, ['text', 'quote', 'quoteText', 'value']);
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
  if (text) out.text = text;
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
  return out;
}

/** Merge layers left-to-right; the last non-empty value per field wins. */
export function mergeLiveQuoteSettings(
  ...layers: Array<Partial<LiveQuoteSettings> | null | undefined>
): LiveQuoteSettings {
  const merged: LiveQuoteSettings = { ...DEFAULT_LIVE_QUOTE_SETTINGS };
  for (const layer of layers) {
    if (!layer) continue;
    if (typeof layer.text === 'string' && layer.text.trim() !== '') {
      merged.text = layer.text.trim();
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

  const configObj = readStorageObject(LOGIN_QUOTE_CONFIG_KEY);
  if (configObj) layers.push(extractLiveQuoteSettings(configObj));

  const settingsObj = readStorageObject(LOGIN_QUOTE_SETTINGS_KEY);
  if (settingsObj) layers.push(extractLiveQuoteSettings(settingsObj));

  const scalarLayer: Partial<LiveQuoteSettings> = {};
  try {
    const text = asNonEmptyString(localStorage.getItem(LOGIN_QUOTE_TEXT_KEY));
    if (text) scalarLayer.text = text;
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

  const config: SettingsRecord = {
    text: merged.text,
    quote: merged.text,
    colorId: merged.colorId,
    accentColor: merged.colorId,
    textTransform: merged.textTransform,
    textStyle: merged.textTransform,
    isUppercase: merged.isUppercase,
    isFlashing: merged.isFlashing,
    author: merged.author,
    updated_at: new Date().toISOString(),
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
