import { useEffect, useState } from 'react';

// ─────────────────────────────────────────────────────────────────────────────
// Shared live school settings
// ─────────────────────────────────────────────────────────────────────────────
// Single source of truth for the institutional profile shown on the Cover
// Page (and anywhere else that needs it). Reads the same localStorage keys
// that Settings persists to — `munyaka_system_settings` (camelCase) and
// `school_profile` (snake_case) — and re-reads them whenever a
// settings-updated event fires, so a save in Settings (or a cloud pull that
// rewrites those keys) is reflected immediately without a page reload.

export const SETTINGS_UPDATED_EVENT = 'munyaka:settings-updated';
export const SETTINGS_STORAGE_KEY = 'munyaka_system_settings';
export const SCHOOL_PROFILE_STORAGE_KEY = 'school_profile';

export interface SchoolSettings {
  schoolName: string;
  yearEstablished: string;
  motto: string;
  logoUrl: string;
  address: string;
  phone: string;
  email: string;
  emailDomain: string;
}

export const DEFAULT_SCHOOL_SETTINGS: SchoolSettings = {
  schoolName: 'Munyaka Primary & Junior School',
  yearEstablished: '1991',
  motto: 'Knowledge is Power',
  logoUrl: '',
  address: 'P.O. Box 5239-30100, Eldoret, Kenya',
  phone: '+254 738 873 359',
  email: 'info@munyaka.ac.ke',
  emailDomain: '@munyaka.sc.ke',
};

const clean = (value: unknown): string =>
  typeof value === 'string' ? value.trim() : value == null ? '' : String(value).trim();

const readJson = (key: string): Record<string, any> => {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
};

/**
 * Read the live institutional profile from localStorage.
 * `school_profile` (snake_case, written by Settings save) takes precedence,
 * then `munyaka_system_settings` (camelCase), then clean fallbacks.
 */
export function readSchoolSettings(): SchoolSettings {
  const profile = readJson(SCHOOL_PROFILE_STORAGE_KEY);
  const settings = readJson(SETTINGS_STORAGE_KEY);

  const pick = (...values: unknown[]): string => {
    for (const value of values) {
      const cleaned = clean(value);
      if (cleaned) return cleaned;
    }
    return '';
  };

  return {
    schoolName:
      pick(profile.school_name, profile.schoolName, settings.schoolName, settings.school_name) ||
      DEFAULT_SCHOOL_SETTINGS.schoolName,
    yearEstablished:
      pick(profile.year_established, profile.yearEstablished, settings.yearEstablished, settings.year_established) ||
      DEFAULT_SCHOOL_SETTINGS.yearEstablished,
    motto:
      pick(profile.motto, settings.motto, settings.schoolMotto, settings.school_motto) ||
      DEFAULT_SCHOOL_SETTINGS.motto,
    logoUrl: pick(
      profile.logo_url,
      profile.logoUrl,
      profile.school_logo,
      profile.schoolLogo,
      profile.crest_url,
      profile.crestUrl,
      settings.logoUrl,
      settings.logo_url,
      settings.schoolLogo,
      settings.school_logo,
      settings.crestUrl,
      settings.crest_url,
    ),
    address:
      pick(profile.postal_address, profile.address, settings.address, settings.postalAddress, settings.postal_address) ||
      DEFAULT_SCHOOL_SETTINGS.address,
    phone: pick(profile.phone, settings.phone) || DEFAULT_SCHOOL_SETTINGS.phone,
    email: pick(profile.email, settings.email) || DEFAULT_SCHOOL_SETTINGS.email,
    emailDomain:
      pick(profile.email_domain, profile.emailDomain, settings.emailDomain, settings.email_domain) ||
      DEFAULT_SCHOOL_SETTINGS.emailDomain,
  };
}

/**
 * Broadcast that school settings changed. Fired after Settings saves and
 * after cloud pulls rewrite the settings keys, so every mounted consumer
 * (Cover Page, SchoolContext, …) re-reads immediately.
 */
export function notifySettingsUpdated(): void {
  if (typeof window === 'undefined') return;
  try {
    window.dispatchEvent(new CustomEvent(SETTINGS_UPDATED_EVENT, { detail: { key: SETTINGS_STORAGE_KEY } }));
    window.dispatchEvent(new CustomEvent('munyaka:data-changed', { detail: { key: SETTINGS_STORAGE_KEY } }));
    window.dispatchEvent(new Event('storage'));
  } catch {
    /* no-op */
  }
}

/**
 * React hook: returns the live school settings and re-reads them whenever
 * settings are saved/pulled (same-tab custom events) or changed in another
 * tab (native `storage` event).
 */
export function useSchoolSettings(): SchoolSettings {
  const [settings, setSettings] = useState<SchoolSettings>(() => readSchoolSettings());

  useEffect(() => {
    const refresh = () => setSettings(readSchoolSettings());
    refresh();
    window.addEventListener(SETTINGS_UPDATED_EVENT, refresh);
    window.addEventListener('munyaka:data-changed', refresh);
    window.addEventListener('storage', refresh);
    return () => {
      window.removeEventListener(SETTINGS_UPDATED_EVENT, refresh);
      window.removeEventListener('munyaka:data-changed', refresh);
      window.removeEventListener('storage', refresh);
    };
  }, []);

  return settings;
}
