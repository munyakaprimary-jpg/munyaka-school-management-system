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
  yearEstablished: string;
  motto: string;
  logoUrl: string;
  address: string;
  phone: string;
  email: string;
  emailDomain: string;
}

/** Clean fallbacks used only when a saved field is empty/missing. */
export const DEFAULT_LIVE_SCHOOL_SETTINGS: LiveSchoolSettings = {
  schoolName: 'Munyaka Primary & Junior School',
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
    if (typeof current === 'string' && current.trim() !== '') return current.trim();
    if (typeof current === 'number' && Number.isFinite(current)) return String(current);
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
    emailDomain: merged.emailDomain,
    email_domain: merged.emailDomain,
    updated_at: new Date().toISOString(),
  };

  for (const key of SCHOOL_SETTINGS_STORAGE_KEYS) {
    try {
      const existing = readStorageObject(key) ?? {};
      localStorage.setItem(key, JSON.stringify({ ...existing, ...camelAndSnake }));
    } catch {
      /* quota / unavailable — dispatch below still refreshes listeners */
    }
  }

  dispatchSchoolSettingsUpdated(merged);
  return merged;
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
