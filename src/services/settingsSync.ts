/**
 * settingsSync.ts — Centralized System Settings & Preferences sync.
 *
 * Every submenu of Settings → System Settings & Preferences (School
 * Profile, Theme & Appearance, Academic Setup, RBAC Roles, Security &
 * Auth, Cloud DB (Firestore), Login Quote, Database & Backups) persists
 * through this module so that:
 *
 *  1. Every payload is NORMALIZED before it touches localStorage or
 *     Firestore — nested per-field wrapper objects are unwrapped,
 *     `undefined` / `"[object Object]"` / non-finite numbers are dropped,
 *     and the login quote is validated (never a postal address or a bare
 *     year like "2026").
 *  2. Local persistence goes through `persistentStore` (localStorage +
 *     IndexedDB write-through) under the canonical keys each submenu
 *     already reads, so the realtime sync engine's storage interceptor
 *     queues the Firestore push automatically.
 *  3. Save All Changes additionally pushes the sanitized payloads
 *     IMMEDIATELY to their canonical Firestore documents (public
 *     branding/quote docs + the school-scoped settings collection) so
 *     every device picks them up on its next load — no manual cloud sync
 *     required. Failures are logged via `[SettingsSync]` and never throw
 *     (the local save already succeeded).
 *  4. Remote hydration (`hydrateSettingsFromFirestore`) reads the same
 *     canonical documents with `getDoc` and merges them into localStorage
 *     through the shared live-settings helpers, updating the public
 *     Cover/Login branding when unauthenticated. Callers guard against
 *     overwriting in-progress typing (see Settings.tsx `isDirtyRef`).
 *
 * Canonical Firestore paths (school-scoped, matching the realtime sync
 * engine's `settings` module):
 *  - schools/{schoolId}/settings/school_profile   (public branding)
 *  - schools/{schoolId}/settings/login_quote      (public quote)
 *  - schools/{schoolId}/settings/munyaka_system_settings (full blob)
 *  - schools/{schoolId}/settings/munyaka_rbac_matrix     (RBAC)
 *  - schools/{schoolId}/settings/munyaka_security_settings (geofence)
 *  - schools/{schoolId}/settings/munyaka_app_theme       (theme scalar)
 *  - schools/{schoolId}/settings/munyaka_idle_auto_logout_minutes
 *  - schools/{schoolId}/settings/munyaka_active_term
 *  - schools/{schoolId}/settings/munyaka_term_locked
 */

import { db } from '@/config/firebase';
import { doc, setDoc } from 'firebase/firestore';
import { pullDocumentGoverned, isQuotaError } from '@/services/centralizedPull';
import { getActiveSchoolId } from '@/services/granularFirestoreSync';
import { writeStorage } from '@/services/persistentStore';
import { sanitizeDocument } from '@/utils/firestoreSanitize';
import {
  ACTIVE_TERM_STORAGE_KEY,
  APP_THEME_STORAGE_KEY,
  IDLE_AUTO_LOGOUT_STORAGE_KEY,
  RBAC_MATRIX_STORAGE_KEY,
  SCHOOL_SETTINGS_STORAGE_KEYS,
  SECURITY_SETTINGS_STORAGE_KEY,
  TERM_LOCKED_STORAGE_KEY,
  applyLiveQuoteSettings,
  applyLiveSchoolSettings,
  extractAttendanceRules,
  extractLiveQuoteSettings,
  extractLiveSchoolSettings,
  isValidLoginQuoteText,
  normalizeAttendanceRules,
  normalizeRbacMatrix,
  normalizeSecuritySettings,
  normalizeSettingsPayload,
  normalizeTermValue,
  readAttendanceRules,
  readLiveQuoteSettings,
  readLiveSchoolSettings,
  resolveLoginQuoteText,
  type AttendanceRules,
  type LiveQuoteSettings,
  type LiveSchoolSettings,
} from '@/utils/schoolSettings';
import {
  PUBLIC_PROFILE_DOC_ID,
  PUBLIC_QUOTE_DOC_ID,
  pushPublicBrandingToFirestore,
  pushPublicQuoteToFirestore,
} from '@/services/publicBrandingSync';

/** Canonical localStorage key for the full system-settings blob. */
export const SYSTEM_SETTINGS_STORAGE_KEY = 'munyaka_system_settings';
/** Legacy alias key kept in sync with the canonical blob. */
export const SYSTEM_SETTINGS_V3_STORAGE_KEY = 'munyaka_system_settings_v3';
/** localStorage key for the institutional profile payload. */
export const SCHOOL_PROFILE_STORAGE_KEY = 'school_profile';

/** Firestore doc ids (under schools/{schoolId}/settings) per submenu. */
export const SETTINGS_DOC_IDS = {
  systemSettings: 'munyaka_system_settings',
  rbacMatrix: 'munyaka_rbac_matrix',
  securitySettings: 'munyaka_security_settings',
  appTheme: 'munyaka_app_theme',
  idleAutoLogout: 'munyaka_idle_auto_logout_minutes',
  activeTerm: 'munyaka_active_term',
  termLocked: 'munyaka_term_locked',
} as const;

const isOnline = (): boolean =>
  typeof navigator === 'undefined' || navigator.onLine;

const settingsDocRef = (schoolId: string, docId: string) =>
  doc(db, 'schools', schoolId, 'settings', docId);

/**
 * Write one sanitized settings document to Firestore. Never throws —
 * failures are logged via `[SettingsSync]` and reported as `false` so a
 * blocked write (offline / permission-denied) never breaks the local save.
 */
async function pushSettingsDoc(
  schoolId: string,
  docId: string,
  payload: Record<string, any>,
): Promise<boolean> {
  if (!isOnline()) return false;
  const path = `schools/${schoolId}/settings/${docId}`;
  const clean = sanitizeDocument(
    { ...normalizeSettingsPayload(payload), updatedAt: new Date().toISOString() },
    path,
  );
  try {
    await setDoc(settingsDocRef(schoolId, docId), clean, { merge: true });
    console.log('[SettingsSync] Saved settings doc to Firestore:', path);
    return true;
  } catch (err: any) {
    console.error('[SettingsSync] Save failed:', path, err?.code, err?.message);
    return false;
  }
}

/** Persist a value through persistentStore (localStorage + IDB + notify). */
function persistLocal(key: string, value: unknown): void {
  try {
    writeStorage(key, value);
  } catch {
    try {
      localStorage.setItem(key, typeof value === 'string' ? value : JSON.stringify(value));
    } catch {
      /* quota — best effort */
    }
  }
}

export interface SaveAllSettingsInput {
  /** Full SystemSettings blob (School Profile + Academic + Security flags). */
  settings: Record<string, any>;
  /** RBAC roles & permissions matrix. */
  rbacMatrix?: Record<string, Record<string, boolean>>;
  /** Theme & Appearance selection (e.g. 'light', 'navy', 'emerald'). */
  theme?: string;
  /** Security & Auth geofence settings. */
  securitySettings?: Record<string, any>;
  /** Login Quote settings (validated; invalid quotes are dropped). */
  quoteSettings?: Partial<LiveQuoteSettings> & Record<string, any>;
}

export interface SaveAllSettingsResult {
  /** Canonical Firestore paths successfully written. */
  pushedPaths: string[];
  /** Canonical Firestore paths that failed (offline / permission-denied). */
  failedPaths: string[];
}

/**
 * Save All Changes — the single entry point used by the System Settings
 * page header button. Normalizes every submenu payload, persists it
 * locally through `persistentStore` (which the realtime sync engine
 * intercepts and queues for Firestore), and immediately pushes the
 * sanitized payloads to their canonical Firestore documents.
 *
 * Never throws: local persistence always succeeds first; Firestore
 * failures are collected in `failedPaths` and logged.
 */
export async function saveAllSettings(input: SaveAllSettingsInput): Promise<SaveAllSettingsResult> {
  const schoolId = getActiveSchoolId();
  const pushedPaths: string[] = [];
  const failedPaths: string[] = [];
  const track = (path: string, ok: boolean) => {
    if (ok) pushedPaths.push(path);
    else failedPaths.push(path);
  };

  // ── 1. System settings blob (School Profile + Academic Setup +
  //       Security flags + idle timeout) ────────────────────────────────
  const cleanSettings = normalizeSettingsPayload(input.settings ?? {});
  // Attendance rules guard: `attendanceRules` is a legitimate nested
  // rules object inside the single settings blob. If the incoming blob
  // doesn't carry it (e.g. the Settings page's Save All builds its
  // payload from branding fields only), preserve the currently saved
  // rules so a Save All can never wipe them. When present, normalize.
  if (cleanSettings.attendanceRules !== undefined && cleanSettings.attendanceRules !== null) {
    cleanSettings.attendanceRules = normalizeAttendanceRules(cleanSettings.attendanceRules);
  } else {
    const existingRules = extractAttendanceRules(cleanSettings) ?? readAttendanceRules();
    cleanSettings.attendanceRules = existingRules;
  }
  // Quote guard: the blob must never carry a postal address / bare year
  // as its loginQuote — drop invalid quote fields from the push payload.
  for (const quoteKey of ['loginQuote', 'activeLoginQuote', 'quoteText', 'quote', 'text']) {
    if (quoteKey in cleanSettings && !isValidLoginQuoteText(String(cleanSettings[quoteKey] ?? ''), cleanSettings)) {
      delete cleanSettings[quoteKey];
    }
  }
  persistLocal(SYSTEM_SETTINGS_STORAGE_KEY, cleanSettings);
  persistLocal(SYSTEM_SETTINGS_V3_STORAGE_KEY, cleanSettings);
  persistLocal(SCHOOL_PROFILE_STORAGE_KEY, cleanSettings);
  track(
    `schools/${schoolId}/settings/${SETTINGS_DOC_IDS.systemSettings}`,
    await pushSettingsDoc(schoolId, SETTINGS_DOC_IDS.systemSettings, cleanSettings),
  );

  // ── 2. Public branding (Cover/Login pre-login hydration) ─────────────
  const branding: Partial<LiveSchoolSettings> = extractLiveSchoolSettings(cleanSettings);
  if (Object.keys(branding).length > 0) {
    applyLiveSchoolSettings(branding);
    track(
      `schools/${schoolId}/settings/${PUBLIC_PROFILE_DOC_ID}`,
      await pushPublicBrandingToFirestore(branding),
    );
  }

  // ── 3. Academic Setup scalars (active term / term lock) ──────────────
  // Repair any repeated JSON/backslash escaping on the term before it is
  // persisted or pushed, so an escaped value can never be re-escaped on
  // save and round-trip back into localStorage/Firestore.
  const activeTerm =
    normalizeTermValue(cleanSettings.currentTerm) ||
    (typeof cleanSettings.currentTerm === 'string' ? cleanSettings.currentTerm : '');
  if (activeTerm) cleanSettings.currentTerm = activeTerm;
  if (activeTerm) {
    persistLocal(ACTIVE_TERM_STORAGE_KEY, activeTerm);
    persistLocal('activeTerm', activeTerm);
    track(
      `schools/${schoolId}/settings/${SETTINGS_DOC_IDS.activeTerm}`,
      await pushSettingsDoc(schoolId, SETTINGS_DOC_IDS.activeTerm, {
        id: SETTINGS_DOC_IDS.activeTerm,
        key: ACTIVE_TERM_STORAGE_KEY,
        value: activeTerm,
      }),
    );
  }
  if (typeof cleanSettings.isTermLocked === 'boolean') {
    persistLocal(TERM_LOCKED_STORAGE_KEY, String(cleanSettings.isTermLocked));
    track(
      `schools/${schoolId}/settings/${SETTINGS_DOC_IDS.termLocked}`,
      await pushSettingsDoc(schoolId, SETTINGS_DOC_IDS.termLocked, {
        id: SETTINGS_DOC_IDS.termLocked,
        key: TERM_LOCKED_STORAGE_KEY,
        value: String(cleanSettings.isTermLocked),
      }),
    );
  }

  // ── 4. Idle auto-logout (Security & Auth) ────────────────────────────
  const idleMinutes =
    typeof cleanSettings.idleAutoLogoutMinutes === 'number' &&
    Number.isFinite(cleanSettings.idleAutoLogoutMinutes)
      ? cleanSettings.idleAutoLogoutMinutes
      : null;
  if (idleMinutes !== null) {
    persistLocal(IDLE_AUTO_LOGOUT_STORAGE_KEY, String(idleMinutes));
    track(
      `schools/${schoolId}/settings/${SETTINGS_DOC_IDS.idleAutoLogout}`,
      await pushSettingsDoc(schoolId, SETTINGS_DOC_IDS.idleAutoLogout, {
        id: SETTINGS_DOC_IDS.idleAutoLogout,
        key: IDLE_AUTO_LOGOUT_STORAGE_KEY,
        value: String(idleMinutes),
      }),
    );
  }

  // ── 5. RBAC Roles matrix ─────────────────────────────────────────────
  if (input.rbacMatrix) {
    const cleanMatrix = normalizeRbacMatrix(input.rbacMatrix);
    persistLocal(RBAC_MATRIX_STORAGE_KEY, cleanMatrix);
    track(
      `schools/${schoolId}/settings/${SETTINGS_DOC_IDS.rbacMatrix}`,
      await pushSettingsDoc(schoolId, SETTINGS_DOC_IDS.rbacMatrix, {
        ...cleanMatrix,
        id: SETTINGS_DOC_IDS.rbacMatrix,
      }),
    );
  }

  // ── 6. Theme & Appearance ────────────────────────────────────────────
  const theme = typeof input.theme === 'string' ? input.theme.trim() : '';
  if (theme) {
    persistLocal(APP_THEME_STORAGE_KEY, theme);
    track(
      `schools/${schoolId}/settings/${SETTINGS_DOC_IDS.appTheme}`,
      await pushSettingsDoc(schoolId, SETTINGS_DOC_IDS.appTheme, {
        id: SETTINGS_DOC_IDS.appTheme,
        key: APP_THEME_STORAGE_KEY,
        value: theme,
      }),
    );
  }

  // ── 7. Security & Auth geofence settings ─────────────────────────────
  if (input.securitySettings) {
    const cleanSecurity = normalizeSecuritySettings(input.securitySettings);
    persistLocal(SECURITY_SETTINGS_STORAGE_KEY, cleanSecurity);
    track(
      `schools/${schoolId}/settings/${SETTINGS_DOC_IDS.securitySettings}`,
      await pushSettingsDoc(schoolId, SETTINGS_DOC_IDS.securitySettings, {
        ...cleanSecurity,
        id: SETTINGS_DOC_IDS.securitySettings,
      }),
    );
  }

  // ── 8. Login Quote (validated canonical field only) ──────────────────
  const quoteSource: Record<string, any> = input.quoteSettings ?? {};
  const resolvedQuote = resolveLoginQuoteText(quoteSource);
  const quoteText =
    resolvedQuote !== ''
      ? resolvedQuote
      : isValidLoginQuoteText(quoteSource.text, quoteSource)
        ? String(quoteSource.text).trim()
        : '';
  if (quoteText) {
    const quotePartial: Partial<LiveQuoteSettings> = {
      text: quoteText,
      colorId: typeof quoteSource.colorId === 'string' ? quoteSource.colorId : undefined,
      textTransform:
        typeof quoteSource.textTransform === 'string' ? quoteSource.textTransform : undefined,
      isUppercase: typeof quoteSource.isUppercase === 'boolean' ? quoteSource.isUppercase : undefined,
      isFlashing: typeof quoteSource.isFlashing === 'boolean' ? quoteSource.isFlashing : undefined,
      author: typeof quoteSource.author === 'string' ? quoteSource.author : undefined,
    };
    applyLiveQuoteSettings(quotePartial);
    track(
      `schools/${schoolId}/settings/${PUBLIC_QUOTE_DOC_ID}`,
      await pushPublicQuoteToFirestore(quotePartial),
    );
  }

  return { pushedPaths, failedPaths };
}

/**
 * Save the Staff Arrival, Departure & Early Departure Rules into the
 * single settings blob (`settings.attendanceRules`) and push the whole
 * blob to the single `schools/{schoolId}/settings/general` document.
 * The rules are NEVER queued as individual per-field keys. Never throws.
 */
export async function saveAttendanceRules(rules: AttendanceRules): Promise<boolean> {
  const schoolId = getActiveSchoolId();
  const cleanRules = normalizeAttendanceRules(rules);

  // Merge into every known settings blob key (preserving all other
  // fields) so every reader sees the new rules immediately.
  let mergedBlob: Record<string, any> = {};
  for (const key of SCHOOL_SETTINGS_STORAGE_KEYS) {
    try {
      const raw = localStorage.getItem(key);
      const parsed = raw ? JSON.parse(raw) : null;
      const base: Record<string, any> =
        parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
      const next = { ...base, attendanceRules: cleanRules };
      persistLocal(key, next);
      if (Object.keys(mergedBlob).length === 0) mergedBlob = next;
    } catch {
      /* best effort per key */
    }
  }
  if (Object.keys(mergedBlob).length === 0) {
    mergedBlob = { attendanceRules: cleanRules };
    persistLocal(SYSTEM_SETTINGS_STORAGE_KEY, mergedBlob);
  }

  // Push the whole blob as the single `settings/general` document.
  return pushSettingsDoc(schoolId, SETTINGS_DOC_IDS.systemSettings, mergedBlob);
}

/**
 * Save a single submenu payload (used by individual tab save buttons).
 * Normalizes, persists locally via persistentStore, and pushes the
 * sanitized document to Firestore immediately. Never throws.
 */
export async function saveSettingsSubmenu(
  submenu: 'rbac' | 'security' | 'theme' | 'quote' | 'profile',
  payload: Record<string, any>,
): Promise<boolean> {
  const schoolId = getActiveSchoolId();
  switch (submenu) {
    case 'rbac': {
      const cleanMatrix = normalizeRbacMatrix(payload);
      persistLocal(RBAC_MATRIX_STORAGE_KEY, cleanMatrix);
      return pushSettingsDoc(schoolId, SETTINGS_DOC_IDS.rbacMatrix, {
        ...cleanMatrix,
        id: SETTINGS_DOC_IDS.rbacMatrix,
      });
    }
    case 'security': {
      const cleanSecurity = normalizeSecuritySettings(payload);
      persistLocal(SECURITY_SETTINGS_STORAGE_KEY, cleanSecurity);
      return pushSettingsDoc(schoolId, SETTINGS_DOC_IDS.securitySettings, {
        ...cleanSecurity,
        id: SETTINGS_DOC_IDS.securitySettings,
      });
    }
    case 'theme': {
      const theme = String(payload.theme ?? payload.value ?? '').trim();
      if (!theme) return false;
      persistLocal(APP_THEME_STORAGE_KEY, theme);
      return pushSettingsDoc(schoolId, SETTINGS_DOC_IDS.appTheme, {
        id: SETTINGS_DOC_IDS.appTheme,
        key: APP_THEME_STORAGE_KEY,
        value: theme,
      });
    }
    case 'quote': {
      const extracted = extractLiveQuoteSettings(payload);
      if (!extracted.text || !isValidLoginQuoteText(extracted.text, payload)) return false;
      applyLiveQuoteSettings(extracted);
      return pushPublicQuoteToFirestore(extracted);
    }
    case 'profile': {
      const clean = normalizeSettingsPayload(payload);
      persistLocal(SYSTEM_SETTINGS_STORAGE_KEY, clean);
      persistLocal(SCHOOL_PROFILE_STORAGE_KEY, clean);
      const branding = extractLiveSchoolSettings(clean);
      if (Object.keys(branding).length > 0) applyLiveSchoolSettings(branding);
      const brandingOk = await pushPublicBrandingToFirestore(branding);
      const blobOk = await pushSettingsDoc(schoolId, SETTINGS_DOC_IDS.systemSettings, clean);
      return brandingOk || blobOk;
    }
    default:
      return false;
  }
}

export interface HydratedSettings {
  settings: Record<string, any>;
  rbacMatrix: Record<string, Record<string, boolean>>;
  securitySettings: ReturnType<typeof normalizeSecuritySettings> | null;
  theme: string;
  idleAutoLogoutMinutes: number | null;
  activeTerm: string;
  termLocked: boolean | null;
  branding: Partial<LiveSchoolSettings>;
  quote: Partial<LiveQuoteSettings>;
  /** Staff arrival/departure rules from the single settings blob. */
  attendanceRules: AttendanceRules;
}

/**
 * Hydrate every System Settings submenu from Firestore (`getDoc` on the
 * canonical documents) and merge into localStorage through the shared
 * live-settings helpers. Also updates the public Cover/Login branding
 * (via `applyLiveSchoolSettings` / `applyLiveQuoteSettings`) so it works
 * pre-login. No-op (returns null) when offline.
 *
 * The caller (Settings page) decides whether to apply the result to
 * React state — it must NOT overwrite fields the user is mid-typing
 * (guarded there via a dirty-field ref).
 */
export async function hydrateSettingsFromFirestore(options?: { force?: boolean }): Promise<HydratedSettings | null> {
  if (typeof window === 'undefined' || !isOnline()) return null;
  const schoolId = getActiveSchoolId();

  // Governed centralized pull (strict 5-minute cooldown): automatic
  // mount hydration never re-reads the settings docs within the
  // window; manual "Sync Now" passes force. Quota errors fail
  // silently to null (offline fallback) inside the pull service.
  const readDoc = async (docId: string): Promise<Record<string, any> | null> => {
    try {
      const data = await pullDocumentGoverned(
        `schools/${schoolId}/settings/${docId}`,
        { force: options?.force },
      );
      return data && typeof data === 'object' ? data : null;
    } catch (err: any) {
      if (!isQuotaError(err)) {
        console.warn('[SettingsSync] Hydration read skipped:', docId, err?.code, err?.message);
      }
      return null;
    }
  };

  const [blobDoc, rbacDoc, securityDoc, themeDoc, idleDoc, termDoc, lockDoc, profileDoc, quoteDoc] =
    await Promise.all([
      readDoc(SETTINGS_DOC_IDS.systemSettings),
      readDoc(SETTINGS_DOC_IDS.rbacMatrix),
      readDoc(SETTINGS_DOC_IDS.securitySettings),
      readDoc(SETTINGS_DOC_IDS.appTheme),
      readDoc(SETTINGS_DOC_IDS.idleAutoLogout),
      readDoc(SETTINGS_DOC_IDS.activeTerm),
      readDoc(SETTINGS_DOC_IDS.termLocked),
      readDoc(PUBLIC_PROFILE_DOC_ID),
      readDoc(PUBLIC_QUOTE_DOC_ID),
    ]);

  // Merge blob + public profile (profile wins for branding fields).
  const mergedSettings: Record<string, any> = {
    ...normalizeSettingsPayload(blobDoc ?? {}),
    ...normalizeSettingsPayload(profileDoc ?? {}),
  };
  // Attendance rules: the nested object must survive hydration as an
  // object (never unwrapped to a string). Prefer the blob's rules;
  // fall back to whatever is already saved locally.
  const hydratedRules =
    extractAttendanceRules(blobDoc) ??
    extractAttendanceRules(profileDoc) ??
    extractAttendanceRules(mergedSettings) ??
    readAttendanceRules();
  mergedSettings.attendanceRules = hydratedRules;

  const branding = extractLiveSchoolSettings(mergedSettings);
  if (Object.keys(branding).length > 0) {
    applyLiveSchoolSettings(branding);
  }

  const quote = quoteDoc ? extractLiveQuoteSettings(quoteDoc) : {};
  if (Object.keys(quote).length > 0) {
    applyLiveQuoteSettings(quote);
  }

  const rbacMatrix = normalizeRbacMatrix(rbacDoc ?? {});
  if (Object.keys(rbacMatrix).length > 0) {
    persistLocal(RBAC_MATRIX_STORAGE_KEY, rbacMatrix);
  }

  const securitySettings = securityDoc ? normalizeSecuritySettings(securityDoc) : null;
  if (securitySettings) {
    persistLocal(SECURITY_SETTINGS_STORAGE_KEY, securitySettings);
  }

  const scalarValue = (docData: Record<string, any> | null): string => {
    if (!docData) return '';
    const raw = docData.value ?? docData.text ?? docData.theme ?? '';
    return typeof raw === 'string' ? raw.trim() : String(raw ?? '').trim();
  };

  const theme = scalarValue(themeDoc);
  if (theme) persistLocal(APP_THEME_STORAGE_KEY, theme);

  const idleRaw = scalarValue(idleDoc);
  const idleParsed = idleRaw !== '' ? parseInt(idleRaw, 10) : NaN;
  const idleAutoLogoutMinutes = Number.isFinite(idleParsed) ? idleParsed : null;
  if (idleAutoLogoutMinutes !== null) {
    persistLocal(IDLE_AUTO_LOGOUT_STORAGE_KEY, String(idleAutoLogoutMinutes));
  }

  const activeTerm = normalizeTermValue(scalarValue(termDoc)) || scalarValue(termDoc);
  if (activeTerm) {
    persistLocal(ACTIVE_TERM_STORAGE_KEY, activeTerm);
    persistLocal('activeTerm', activeTerm);
    mergedSettings.currentTerm = activeTerm;
  }

  const lockRaw = scalarValue(lockDoc);
  const termLocked = lockRaw === 'true' ? true : lockRaw === 'false' ? false : null;
  if (termLocked !== null) {
    persistLocal(TERM_LOCKED_STORAGE_KEY, String(termLocked));
  }

  // Persist the merged blob locally so every reader (hooks, context,
  // other tabs) sees the hydrated values without a reload.
  if (Object.keys(mergedSettings).length > 0) {
    persistLocal(SYSTEM_SETTINGS_STORAGE_KEY, mergedSettings);
    persistLocal(SYSTEM_SETTINGS_V3_STORAGE_KEY, mergedSettings);
    persistLocal(SCHOOL_PROFILE_STORAGE_KEY, mergedSettings);
  }

  return {
    settings: mergedSettings,
    rbacMatrix,
    securitySettings,
    theme,
    idleAutoLogoutMinutes,
    activeTerm,
    termLocked,
    branding,
    quote,
    attendanceRules: hydratedRules,
  };
}

/** Re-exported for callers that need the current local quote/branding. */
export { readLiveQuoteSettings, readLiveSchoolSettings };
