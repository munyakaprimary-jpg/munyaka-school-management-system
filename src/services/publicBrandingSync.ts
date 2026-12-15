/**
 * publicBrandingSync.ts — Pre-login (public) institutional branding sync.
 *
 * The Cover Page and Login screen are shown BEFORE authentication, so the
 * universal sync engine (which only attaches listeners after login) can
 * never refresh them. This module fills that gap:
 *
 *  1. PUBLIC READ HYDRATION — on mount of the Cover/Login pages, fetch the
 *     latest institutional settings + login-quote documents from Firestore
 *     (only when `navigator.onLine`), merge them into localStorage and the
 *     Settings context, and update the displayed school name, motto, logo,
 *     and quote automatically. localStorage remains the instant offline
 *     fallback, so the pages always render immediately.
 *
 *  2. GOVERNED SUBSCRIPTION — the same public documents are read
 *     through the centralized pull (strict 5-minute cooldown) via the
 *     shared single-document hub, so the Cover/Login branding stays
 *     current without continuous `onSnapshot` listeners burning the
 *     read budget. A manual "Sync Now" re-reads immediately.
 *
 *  3. AUTO-PUSH ON SAVE — whenever branding or the quote is saved in
 *     Settings, the sanitized settings document is written straight to
 *     Firestore so every phone/browser picks it up on its next page load.
 *
 * Canonical Firestore paths — Settings writes EXACTLY these documents
 * and the Cover/Login hooks read EXACTLY these documents:
 *  - Quote:      schools/{schoolId}/settings/login_quote
 *  - Branding:   schools/{schoolId}/settings/school_profile
 *
 * Every quote save ALSO mirrors the quote fields (merge:true, quote
 * fields only) into the actively-used settings documents
 * (`munyaka_system_settings`, `system_settings`, `munyaka_settings`,
 * `school_profile`) — see `mirrorQuoteToActiveSettingsDocs` — so the
 * quote is captured in Firestore through proven write paths even if a
 * ruleset rejects the standalone `login_quote` doc. Hydration falls
 * back to those documents (step 1c) and the Login page subscribes to
 * `munyaka_system_settings` for live mirrored updates.
 *
 * All writes go through `sanitizeDocument` so a malformed payload can
 * never reject with `invalid-argument`.
 */

import { useEffect, useState } from 'react';
import { auth, db } from '@/config/firebase';
import { onAuthStateChanged } from 'firebase/auth';
import {
  doc,
  getDoc,
  getDocFromServer,
  setDoc,
  type DocumentReference,
  type DocumentSnapshot,
} from 'firebase/firestore';
import { getActiveSchoolId } from '@/services/granularFirestoreSync';
import { sanitizeDocument } from '@/utils/firestoreSanitize';
import { subscribeSharedDoc } from '@/services/sharedFirestoreListeners';
import {
  canAutoPull,
  recordPull,
  isQuotaError,
} from '@/services/centralizedPull';
import {
  applyLiveQuoteSettings,
  applyLiveSchoolSettings,
  extractLiveQuoteSettings,
  extractLiveSchoolSettings,
  extractQuoteTimestampMs,
  hasCorruptedSettingsFields,
  mergeLiveQuoteSettings,
  normalizeSettings,
  readLiveQuoteSettings,
  repairCorruptedSettingsStorage,
  resolveLoginQuoteText,
  unwrapSettingsValue,
  type LiveQuoteSettings,
  type LiveSchoolSettings,
} from '@/utils/schoolSettings';

/** Firestore document id for the public login-quote settings. */
export const PUBLIC_QUOTE_DOC_ID = 'login_quote';
/** Firestore document id for the public institutional profile. */
export const PUBLIC_PROFILE_DOC_ID = 'school_profile';
/**
 * Fallback quote document id — the universal sync engine's scalar
 * `loginQuote` module doc (`{ key: 'munyaka_login_quote', value }`).
 * Hydration reads it ONLY when the canonical `login_quote` doc carries
 * no usable quote, so whichever writer succeeded (Quote Manager's
 * immediate push or the post-login universal push) supplies the banner.
 */
export const PUBLIC_QUOTE_SCALAR_DOC_ID = 'munyaka_login_quote';

/**
 * Canonical public branding documents. Settings writes EXACTLY these
 * documents (see `pushPublicBrandingToFirestore` /
 * `pushPublicQuoteToFirestore`) and the Cover/Login hooks read EXACTLY
 * these documents — one path, one payload shape, no collection sweeps
 * that could resurrect stale scalar docs written by other sync engines.
 *
 *  - Quote:    schools/{schoolId}/settings/login_quote
 *  - Branding: schools/{schoolId}/settings/school_profile
 */
export function publicQuoteDocPath(schoolId: string): string {
  return `schools/${schoolId}/settings/${PUBLIC_QUOTE_DOC_ID}`;
}

export function publicProfileDocPath(schoolId: string): string {
  return `schools/${schoolId}/settings/${PUBLIC_PROFILE_DOC_ID}`;
}

/**
 * Settings documents that are ACTIVELY written by the app's settings
 * sync (Settings → Save All Changes / per-submenu saves) and therefore
 * demonstrably accept writes under the project's live Firestore rules:
 *  - `munyaka_system_settings` — canonical whole-settings blob
 *    (settingsSync SETTINGS_DOC_IDS.systemSettings)
 *  - `system_settings` / `munyaka_settings` — legacy whole-settings docs
 *    still present in the collection and read by older flows
 *  - `school_profile` — canonical public branding doc (also a mirror
 *    target so the quote rides along with the crest/name payload)
 *
 * Every quote save ALSO merges the quote fields into these docs
 * (`merge: true`, quote fields only — no other field is touched), so
 * the login quote is captured in Firestore through paths that are
 * proven to work even if a ruleset ever rejects the standalone
 * `login_quote` doc. Hydration reads them back as a fallback (see
 * `hydratePublicBranding` step 1c) and the Login page subscribes to
 * `munyaka_system_settings` for live quote updates.
 */
export const ACTIVE_SETTINGS_DOC_IDS = [
  'munyaka_system_settings',
  'system_settings',
  'munyaka_settings',
  PUBLIC_PROFILE_DOC_ID,
] as const;

/**
 * Mirror the login-quote fields into every actively-used settings doc
 * with `{ merge: true }`. Only the quote fields (`loginQuote`,
 * `activeLoginQuote`, `quote`, `text`, styling aliases, timestamps)
 * are written — all other fields in those documents are preserved
 * untouched. Each write is independent (`allSettled`): one denied path
 * never blocks the others. Resolves `true` when at least one mirror
 * write succeeded. Never throws.
 */
export async function mirrorQuoteToActiveSettingsDocs(
  quoteFields: Record<string, any>,
  schoolId?: string,
): Promise<boolean> {
  if (typeof window === 'undefined' || !isOnline()) return false;
  const resolvedSchoolId = schoolId ?? getActiveSchoolId();
  const clean = sanitizeDocument(
    { ...quoteFields },
    `schools/${resolvedSchoolId}/settings (quote mirror)`,
  );
  if (Object.keys(clean).length === 0) return false;

  const results = await Promise.allSettled(
    ACTIVE_SETTINGS_DOC_IDS.map((docId) =>
      setDoc(
        doc(db, 'schools', resolvedSchoolId, 'settings', docId),
        clean,
        { merge: true },
      ),
    ),
  );

  let anySucceeded = false;
  results.forEach((result, i) => {
    const docId = ACTIVE_SETTINGS_DOC_IDS[i];
    if (result.status === 'fulfilled') {
      anySucceeded = true;
      console.log(
        '[SettingsSync] Mirrored login quote to settings doc:',
        `schools/${resolvedSchoolId}/settings/${docId}`,
      );
    } else {
      const err: any = result.reason;
      console.warn(
        `[SettingsSync] Quote mirror to settings/${docId} failed:`,
        err?.code,
        err?.message,
      );
    }
  });
  return anySucceeded;
}

/** Exact Firestore rule snippet that unblocks pre-login reads/writes. */
export const PUBLIC_BRANDING_RULE_SNIPPET = `// Allow the public Cover/Login pages to read (and Settings to write)
// the institutional branding + login quote before authentication:
match /schools/{schoolId}/settings/{docId} {
  allow read: if docId in ['login_quote', 'school_profile', 'munyaka_login_quote'];
  allow write: if request.auth != null
               && docId in ['login_quote', 'school_profile', 'munyaka_login_quote'];
}
match /settings/{docId} {
  allow read: if docId in ['login_quote', 'school_profile', 'munyaka_login_quote'];
  allow write: if request.auth != null
               && docId in ['login_quote', 'school_profile', 'munyaka_login_quote'];
}`;

/** Log the permission-denied diagnostic exactly once per session. */
let permissionDeniedLogged = false;

export function logPublicBrandingPermissionDenied(context: string): void {
  if (permissionDeniedLogged) return;
  permissionDeniedLogged = true;
  console.warn(
    `[PublicBranding] Firestore read blocked by security rules — allow public read on settings/public branding doc (${context}). ` +
      'The Cover/Login pages will keep showing the localStorage fallback until the rules below are deployed:',
  );
  console.warn(PUBLIC_BRANDING_RULE_SNIPPET);
}

const isPermissionDenied = (err: unknown): boolean =>
  !!err &&
  typeof err === 'object' &&
  (err as { code?: unknown }).code === 'permission-denied';

/**
 * How long a successful public hydration is considered fresh (ms).
 * Aligned with the strict shared 5-minute cooldown: a hydration (or
 * any other successful sync) within the last 5 minutes blocks
 * automatic re-reads on reload, tab focus, visibility change and
 * login. Only a manual "Sync Now" bypasses it.
 */
const HYDRATION_FRESH_MS = 5 * 60 * 1000;
/**
 * Minimum gap between FORCED public hydrations (focus/online/visibility
 * bursts). `force: true` used to bypass the freshness window entirely,
 * so every focus/online/visibility burst re-read the branding docs
 * from the server. Forced hydrations now coalesce to at most one per
 * gap AND respect the shared 5-minute cooldown; the governed
 * centralized-pull hub remains the realtime path.
 */
const HYDRATION_FORCE_MIN_GAP_MS = 30_000;

let lastHydrationAt = 0;
let lastForcedHydrationAt = 0;
let hydrationInFlight: Promise<boolean> | null = null;

const isOnline = (): boolean =>
  typeof navigator === 'undefined' || navigator.onLine;

/** True when a Firestore doc carries any usable branding/quote fields. */
function hasBrandingFields(data: Record<string, any>): boolean {
  return Object.keys(extractLiveSchoolSettings(data)).length > 0;
}

function hasQuoteFields(data: Record<string, any>): boolean {
  return Object.keys(extractLiveQuoteSettings(data)).length > 0;
}

/**
 * Merge one remote settings document into localStorage + context.
 * Branding fields go through `applyLiveSchoolSettings` (which writes every
 * shared settings key and broadcasts), quote fields through
 * `applyLiveQuoteSettings`. Returns true when anything was applied.
 */
export function applyPublicSettingsDocument(
  data: Record<string, any> | null | undefined,
): boolean {
  if (!data || typeof data !== 'object') return false;

  let applied = false;

  const branding = extractLiveSchoolSettings(data);
  if (Object.keys(branding).length > 0) {
    applyLiveSchoolSettings(branding);
    applied = true;
  }

  const quote = extractLiveQuoteSettings(data);
  if (Object.keys(quote).length > 0) {
    applyLiveQuoteSettings(quote);
    applied = true;
  }

  return applied;
}

/**
 * Build the canonical flat branding payload written to Firestore.
 * Every field is unwrapped to a primitive string first, so a nested
 * wrapper object can never be persisted — the document always carries
 * flat `schoolName`, `schoolCode`, `postalAddress`, `phone`,
 * `emailDomain`, `yearEstablished`, `officialEmail`, `motto`, and
 * `logoUrl` strings (plus snake_case aliases).
 */
export function buildFlatBrandingPayload(
  partial?: Partial<LiveSchoolSettings> | Record<string, any>,
): Record<string, string> {
  const flat = normalizeSettings(partial ?? {});
  const pickField = (...keys: string[]): string => {
    for (const key of keys) {
      const value = unwrapSettingsValue((partial as Record<string, any> | undefined)?.[key]);
      if (value !== '') return value;
    }
    return '';
  };
  const schoolName = flat.schoolName || pickField('schoolName', 'school_name', 'name');
  const schoolCode = flat.schoolCode || pickField('schoolCode', 'school_code', 'code', 'centreCode');
  const address = flat.address || pickField('address', 'postalAddress', 'postal_address');
  const phone = flat.phone || pickField('phone', 'phoneNumber', 'phone_number');
  const email = flat.email || pickField('email', 'officialEmail', 'official_email');
  const emailDomain = flat.emailDomain || pickField('emailDomain', 'email_domain', 'domain');
  const yearEstablished =
    flat.yearEstablished || pickField('yearEstablished', 'year_established', 'establishedYear');
  const motto = flat.motto || pickField('motto', 'schoolMotto', 'school_motto');
  const logoUrl = flat.logoUrl || pickField('logoUrl', 'logo_url', 'crestUrl', 'crest_url', 'logo', 'crest');

  const payload: Record<string, string> = {};
  if (schoolName) {
    payload.schoolName = schoolName;
    payload.school_name = schoolName;
  }
  if (schoolCode) {
    payload.schoolCode = schoolCode;
    payload.school_code = schoolCode;
  }
  if (address) {
    payload.address = address;
    payload.postalAddress = address;
    payload.postal_address = address;
  }
  if (phone) payload.phone = phone;
  if (email) {
    payload.email = email;
    payload.officialEmail = email;
    payload.official_email = email;
  }
  if (emailDomain) {
    payload.emailDomain = emailDomain;
    payload.email_domain = emailDomain;
  }
  if (yearEstablished) {
    payload.yearEstablished = yearEstablished;
    payload.year_established = yearEstablished;
  }
  if (motto) {
    payload.motto = motto;
    payload.schoolMotto = motto;
    payload.school_motto = motto;
  }
  if (logoUrl) {
    payload.logoUrl = logoUrl;
    payload.logo_url = logoUrl;
    payload.crestUrl = logoUrl;
    payload.crest_url = logoUrl;
  }
  return payload;
}

/**
 * Detect a malformed (corrupted) branding document — any known field
 * holds a nested wrapper object instead of a primitive string.
 */
export function isMalformedBrandingDocument(data: unknown): boolean {
  return hasCorruptedSettingsFields(data);
}

/**
 * Server-fresh document read for hydration. Plain `getDoc` may return a
 * stale snapshot from the persistent IndexedDB cache without ever
 * hitting the network — exactly how an old login quote stays pinned on
 * a browser while another device shows the newly saved one. Prefer
 * `getDocFromServer`; fall back to the cached read only when the
 * server is unreachable (`unavailable`) or the device is offline.
 * Permission errors propagate so callers keep their existing handling.
 * Quota errors stamp the shared cooldown and fail silently to local
 * storage — never a parallel cached read, never an error toast.
 */
async function getDocServerFresh(
  ref: DocumentReference,
): Promise<DocumentSnapshot> {
  if (!isOnline()) return getDoc(ref);
  try {
    return await getDocFromServer(ref);
  } catch (err: any) {
    // Quota exhausted: stamp the shared 5-minute cooldown so automatic
    // triggers (reload/focus/login) stop hammering the exhausted
    // quota, then fail silently to local storage.
    if (isQuotaError(err)) {
      console.warn(
        `[PublicBranding] Quota exhausted reading ${ref.path} — falling back to local storage silently.`,
      );
      try {
        recordPull();
      } catch {
        /* cooldown persistence is best-effort */
      }
      throw err;
    }
    if (err?.code === 'unavailable' || !isOnline()) {
      return getDoc(ref);
    }
    throw err;
  }
}

/**
 * Fetch the latest public institutional settings + login quote from
 * Firestore and merge them into localStorage/context. No-op (resolves
 * `false`) when offline — localStorage stays the instant fallback.
 * Concurrent calls share one in-flight fetch; repeat calls within
 * `HYDRATION_FRESH_MS` of a successful hydration are skipped.
 */
export async function hydratePublicBranding(
  options?: { force?: boolean; manual?: boolean },
): Promise<boolean> {
  if (typeof window === 'undefined' || !isOnline()) return false;
  // Manual "Sync Now" is the ONLY caller allowed to bypass the strict
  // 5-minute cooldown. Focus/online/auth triggers pass `force: true`
  // for burst coalescing only and remain cooldown-governed below.
  const isManual = options?.manual === true;

  const now = Date.now();
  if (!isManual && !options?.force && lastHydrationAt > 0 && now - lastHydrationAt < HYDRATION_FRESH_MS) {
    return true;
  }
  // Strict shared 5-minute cooldown (persisted across reloads): a sync
  // within the last 5 minutes blocks automatic re-reads on reload,
  // tab focus, visibility change and login. Only a manual "Sync Now"
  // (`manual: true`) bypasses it — the focus/online/auth triggers
  // below pass `force: true` for burst coalescing only and are still
  // governed by this cooldown.
  if (!isManual && !canAutoPull()) {
    return lastHydrationAt > 0;
  }
  // Forced (focus/online/auth) hydrations are throttled too: a burst of
  // focus + online + visibilitychange within a few seconds collapses
  // to a single server read of the branding docs.
  if (options?.force && lastForcedHydrationAt > 0 && now - lastForcedHydrationAt < HYDRATION_FORCE_MIN_GAP_MS) {
    return lastHydrationAt > 0;
  }
  if (options?.force) lastForcedHydrationAt = now;
  if (hydrationInFlight) return hydrationInFlight;

  hydrationInFlight = (async (): Promise<boolean> => {
    const schoolId = getActiveSchoolId();
    let applied = false;

    // 1. Login quote — the canonical document Settings writes:
    //    schools/{schoolId}/settings/login_quote
    let canonicalQuoteApplied = false;
    try {
      const quoteSnap = await getDocServerFresh(
        doc(db, 'schools', schoolId, 'settings', PUBLIC_QUOTE_DOC_ID),
      );
      if (quoteSnap.exists()) {
        const data = quoteSnap.data() as Record<string, any>;
        if (data && hasQuoteFields(data)) {
          applyLiveQuoteSettings(extractLiveQuoteSettings(data));
          applied = true;
          canonicalQuoteApplied = true;
        }
      }
    } catch (err) {
      if (isPermissionDenied(err)) {
        logPublicBrandingPermissionDenied(
          `getDoc ${publicQuoteDocPath(schoolId)}`,
        );
      } else {
        console.warn('[PublicBranding] Quote hydration skipped:', err);
      }
    }

    // 1b. Fallback quote — the universal sync engine's scalar doc
    //     schools/{schoolId}/settings/munyaka_login_quote ({ key, value }).
    //     Read ONLY when the canonical doc yielded no quote, so a save
    //     that reached Firestore through the post-login universal push
    //     (but whose immediate canonical write was blocked/offline) still
    //     shows on every Login page. The canonical doc always wins when
    //     present; this never overwrites a fresher canonical quote.
    if (!canonicalQuoteApplied) {
      try {
        const scalarSnap = await getDocServerFresh(
          doc(db, 'schools', schoolId, 'settings', PUBLIC_QUOTE_SCALAR_DOC_ID),
        );
        if (scalarSnap.exists()) {
          const data = scalarSnap.data() as Record<string, any>;
          const rawValue = data?.value;
          const scalarText =
            typeof rawValue === 'string'
              ? resolveLoginQuoteText({ loginQuote: rawValue })
              : '';
          if (scalarText !== '') {
            // Carry the scalar doc's save timestamp (when present) so
            // the freshness guard in applyLiveQuoteSettings arbitrates
            // against any newer quote already stored locally.
            const scalarTsMs = extractQuoteTimestampMs(data);
            applyLiveQuoteSettings({
              text: scalarText,
              ...(scalarTsMs > 0
                ? { updatedAt: new Date(scalarTsMs).toISOString() }
                : {}),
            });
            applied = true;
          }
        }
      } catch (err) {
        if (isPermissionDenied(err)) {
          logPublicBrandingPermissionDenied(
            `getDoc schools/${schoolId}/settings/${PUBLIC_QUOTE_SCALAR_DOC_ID}`,
          );
        } else {
          console.warn('[PublicBranding] Scalar quote fallback skipped:', err);
        }
      }
    }

    // 1c. Active-settings fallback — every quote save also mirrors the
    //     quote fields into the actively-used settings documents
    //     (munyaka_system_settings / system_settings / munyaka_settings).
    //     Read them (server-fresh) ONLY when neither the canonical nor
    //     the scalar doc yielded a quote, so a save captured through
    //     those proven write paths still reaches every Login page. The
    //     timestamp guard in applyLiveQuoteSettings arbitrates against
    //     any newer quote already stored locally.
    if (!canonicalQuoteApplied) {
      for (const docId of ACTIVE_SETTINGS_DOC_IDS) {
        if (docId === PUBLIC_PROFILE_DOC_ID) continue; // read in step 2
        try {
          const snap = await getDocServerFresh(
            doc(db, 'schools', schoolId, 'settings', docId),
          );
          if (!snap.exists()) continue;
          const data = snap.data() as Record<string, any>;
          if (!data || !hasQuoteFields(data)) continue;
          const extracted = extractLiveQuoteSettings(data);
          if (extracted.text) {
            applyLiveQuoteSettings(extracted);
            applied = true;
            console.log(
              '[PublicBranding] Login quote hydrated from active settings doc:',
              `schools/${schoolId}/settings/${docId}`,
            );
            break;
          }
        } catch (err) {
          if (isPermissionDenied(err)) {
            logPublicBrandingPermissionDenied(
              `getDoc schools/${schoolId}/settings/${docId}`,
            );
          } else {
            console.warn(
              `[PublicBranding] Active-settings quote fallback (${docId}) skipped:`,
              err,
            );
          }
        }
      }
    }

    // 2. Institutional profile — the canonical document Settings writes:
    //    schools/{schoolId}/settings/school_profile
    try {
      const snap = await getDocServerFresh(
        doc(db, 'schools', schoolId, 'settings', PUBLIC_PROFILE_DOC_ID),
      );
      if (snap.exists()) {
        const data = snap.data() as Record<string, any>;
        if (data && hasBrandingFields(data)) {
          applyLiveSchoolSettings(extractLiveSchoolSettings(data));
          applied = true;
          // The profile doc is also a quote-mirror target — apply any
          // mirrored quote fields it carries (timestamp-guarded, so a
          // stale mirror can never beat a newer canonical quote).
          if (hasQuoteFields(data)) {
            const mirroredQuote = extractLiveQuoteSettings(data);
            if (mirroredQuote.text) {
              applyLiveQuoteSettings(mirroredQuote);
            }
          }
          // Auto-repair: a malformed (nested-wrapper) Firestore doc is
          // overwritten with the normalized flat payload so the
          // corruption cannot keep spreading to other devices.
          if (isMalformedBrandingDocument(data)) {
            console.warn(
              '[SettingsRepair] Malformed Firestore branding doc detected at',
              publicProfileDocPath(schoolId),
              '— overwriting with normalized flat fields.',
            );
            void pushPublicBrandingToFirestore(extractLiveSchoolSettings(data));
          }
        }
      }
    } catch (err) {
      if (isPermissionDenied(err)) {
        logPublicBrandingPermissionDenied(
          `getDoc ${publicProfileDocPath(schoolId)}`,
        );
      } else {
        console.warn('[PublicBranding] Profile hydration skipped:', err);
      }
    }

    if (applied) {
      lastHydrationAt = Date.now();
      // Stamp the shared persisted cooldown so every automatic pull
      // path (universal engine, centralized pull, branding) honours
      // the same strict 5-minute window across reloads.
      try {
        recordPull();
      } catch {
        /* cooldown persistence is best-effort */
      }
    }
    return applied;
  })();

  try {
    return await hydrationInFlight;
  } finally {
    hydrationInFlight = null;
  }
}

/**
 * Subscribe to public branding/quote documents through the governed
 * centralized pull (strict 5-minute cooldown) so the Cover/Login pages
 * update in place when Settings is saved on another device — without
 * continuous `onSnapshot` listeners. Returns an unsubscribe function.
 * Safe to call while offline — the pull simply stays quiet until
 * connectivity returns.
 */
export function subscribePublicBranding(
  onBranding?: (settings: Partial<LiveSchoolSettings>) => void,
  onQuote?: (quote: Partial<LiveQuoteSettings>) => void,
): () => void {
  if (typeof window === 'undefined') return () => {};

  const schoolId = getActiveSchoolId();
  const unsubscribers: Array<() => void> = [];

  const watchDoc = (
    ref: ReturnType<typeof doc>,
    kind: 'branding' | 'quote',
  ) => {
    try {
      // Shared single-document hub: ONE underlying listener per doc no
      // matter how many Cover/Login hooks subscribe (see
      // sharedFirestoreListeners). The apply/repair logic below still
      // runs per snapshot delivery.
      const unsubscribe = subscribeSharedDoc(
        ref,
        (data) => {
          if (!data) return;
          if (kind === 'quote') {
            const quote = extractLiveQuoteSettings(data);
            if (Object.keys(quote).length > 0) {
              applyLiveQuoteSettings(quote);
              onQuote?.(quote);
            }
          } else {
            const branding = extractLiveSchoolSettings(data);
            if (Object.keys(branding).length > 0) {
              applyLiveSchoolSettings(branding);
              onBranding?.(branding);
              // Auto-repair a malformed remote doc in place.
              if (isMalformedBrandingDocument(data)) {
                console.warn(
                  '[SettingsRepair] Malformed Firestore branding doc detected at',
                  ref.path,
                  '— overwriting with normalized flat fields.',
                );
                void pushPublicBrandingToFirestore(branding);
              }
            }
          }
        },
        (err) => {
          if (isPermissionDenied(err)) {
            logPublicBrandingPermissionDenied(
              `governed pull ${ref.path}`,
            );
          } else {
            console.warn('[PublicBranding] Snapshot listener warning:', err);
          }
        },
      );
      unsubscribers.push(unsubscribe);
    } catch (err) {
      console.warn('[PublicBranding] Failed to subscribe:', err);
    }
  };

  watchDoc(doc(db, 'schools', schoolId, 'settings', PUBLIC_QUOTE_DOC_ID), 'quote');
  watchDoc(doc(db, 'schools', schoolId, 'settings', PUBLIC_PROFILE_DOC_ID), 'branding');
  // Live mirror watch: quote saves also merge the quote fields into the
  // canonical whole-settings blob, so an open Login page picks up a new
  // quote from another device even if the standalone `login_quote` doc
  // write was rejected. `extractLiveQuoteSettings` reads ONLY the
  // explicit quote keys, and the timestamp guard in
  // `applyLiveQuoteSettings` ignores stale blob values.
  watchDoc(doc(db, 'schools', schoolId, 'settings', 'munyaka_system_settings'), 'quote');

  return () => {
    for (const unsubscribe of unsubscribers) {
      try {
        unsubscribe();
      } catch {
        /* ignore */
      }
    }
  };
}

/**
 * Push the current institutional branding to Firestore immediately.
 * Writes the sanitized profile document to the canonical path
 * `schools/{schoolId}/settings/school_profile` — the exact document the
 * Cover/Login hooks read. Logs `[SettingsSync] Saved public branding to
 * Firestore:` on success and `[SettingsSync] Save failed:` (code +
 * message) on failure so a blocked write is visible immediately.
 * Resolves `false` when offline — the localStorage copy remains and the
 * universal sync queue flushes it on the next login/`online` event.
 */
export async function pushPublicBrandingToFirestore(
  partial?: Partial<LiveSchoolSettings> | Record<string, any>,
): Promise<boolean> {
  if (typeof window === 'undefined' || !isOnline()) return false;

  const schoolId = getActiveSchoolId();
  const path = publicProfileDocPath(schoolId);
  // Flat primitive payload only — every field unwrapped via
  // normalizeSettings() so nested wrapper objects (the
  // `[object Object]` corruption shape) can never reach Firestore.
  const flat = buildFlatBrandingPayload(partial ?? {});
  const payload = sanitizeDocument(
    {
      ...flat,
      updatedAt: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    },
    path,
  );

  try {
    await setDoc(
      doc(db, 'schools', schoolId, 'settings', PUBLIC_PROFILE_DOC_ID),
      payload,
      { merge: true },
    );
    console.log('[SettingsSync] Saved public branding to Firestore:', path, payload);
    return true;
  } catch (err: any) {
    console.error('[SettingsSync] Save failed:', err?.code, err?.message);
    if (isPermissionDenied(err)) {
      logPublicBrandingPermissionDenied(`setDoc ${path}`);
    }
    return false;
  }
}

/**
 * Push the current login quote to Firestore immediately to the canonical
 * path `schools/{schoolId}/settings/login_quote` — the exact document
 * the Login/Cover hooks read. The payload is sanitized and carries both
 * the `quote`/`text` and `accentColor`/`colorId` aliases so every reader
 * shape works. Logs `[SettingsSync] Saved public branding to Firestore:`
 * on success and `[SettingsSync] Save failed:` (code + message) on
 * failure. Resolves `false` when offline.
 */
export async function pushPublicQuoteToFirestore(
  partial?: Partial<LiveQuoteSettings>,
): Promise<boolean> {
  if (typeof window === 'undefined' || !isOnline()) return false;

  const schoolId = getActiveSchoolId();
  const path = publicQuoteDocPath(schoolId);
  // `mergeLiveQuoteSettings` already rejects postal addresses and bare
  // year-only values ("2026"), so `quote.text` here is always the exact
  // canonical `loginQuote` string the Quote Manager saved (or the
  // default quote when nothing valid is stored).
  const quote = mergeLiveQuoteSettings(readLiveQuoteSettings(), partial ?? {});
  const payload = sanitizeDocument(
    {
      loginQuote: quote.text,
      activeLoginQuote: quote.text,
      quote: quote.text,
      text: quote.text,
      accentColor: quote.colorId,
      colorId: quote.colorId,
      theme: quote.colorId,
      textTransform: quote.textTransform,
      textStyle: quote.textTransform,
      isUppercase: quote.isUppercase,
      isFlashing: quote.isFlashing,
      author: quote.author,
      updatedAt: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    },
    path,
  );

  let canonicalSaved = false;
  try {
    await setDoc(
      doc(db, 'schools', schoolId, 'settings', PUBLIC_QUOTE_DOC_ID),
      payload,
      { merge: true },
    );
    console.log('[SettingsSync] Saved public branding to Firestore:', path, payload);
    canonicalSaved = true;
  } catch (err: any) {
    console.error('[SettingsSync] Save failed:', err?.code, err?.message);
    if (isPermissionDenied(err)) {
      logPublicBrandingPermissionDenied(`setDoc ${path}`);
    }
  }

  // Mirror into the actively-used settings documents (merge:true,
  // quote fields only) so the quote is captured in Firestore even if
  // the standalone `login_quote` doc write above was rejected. The
  // mirror carries the SAME payload/timestamps as the canonical write.
  const mirrored = await mirrorQuoteToActiveSettingsDocs(payload, schoolId);
  return canonicalSaved || mirrored;
}

/**
 * React hook for the public Cover/Login pages: hydrates branding + quote
 * from Firestore on mount (when online), keeps governed subscriptions
 * while mounted, and re-hydrates when connectivity returns. localStorage
 * is the instant fallback, so first paint is never blocked.
 */
export function usePublicBrandingHydration(): void {
  useEffect(() => {
    let cancelled = false;

    // Repair any corrupted localStorage settings blobs before hydrating
    // so the Cover/Login pages never render `[object Object]`.
    repairCorruptedSettingsStorage();
    void hydratePublicBranding();
    const unsubscribe = subscribePublicBranding();

    // Auth-timing guard: the app signs in anonymously on startup so
    // Firestore rules that require `request.auth != null` pass. If the
    // first hydration raced that sign-in (read fired before a token
    // existed → permission-denied → stale local/default quote), force a
    // fresh hydration as soon as a user becomes available.
    let authHydrated = false;
    const unsubscribeAuth = onAuthStateChanged(auth, (user) => {
      if (cancelled || !user || authHydrated) return;
      authHydrated = true;
      void hydratePublicBranding({ force: true });
    });

    const handleOnline = () => {
      if (!cancelled) void hydratePublicBranding({ force: true });
    };
    window.addEventListener('online', handleOnline);

    // Focus / tab-visible re-hydration: returning to the Login/Cover tab
    // (or the Dyad window regaining focus) refreshes the branding and
    // quote from Firestore immediately, without waiting for the SDK
    // stream — which can stall silently in Electron.
    const handleFocus = () => {
      if (!cancelled) void hydratePublicBranding({ force: true });
    };
    window.addEventListener('focus', handleFocus);
    const handleVisibility = () => {
      if (!cancelled && document.visibilityState === 'visible') {
        void hydratePublicBranding({ force: true });
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      cancelled = true;
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('focus', handleFocus);
      document.removeEventListener('visibilitychange', handleVisibility);
      unsubscribe();
      unsubscribeAuth();
    };
  }, []);
}

/**
 * React hook returning the live login-quote settings, hydrated from
 * Firestore on mount. Combines the localStorage-backed
 * `useLiveQuoteSettings` behaviour with the public Firestore read so the
 * Login banner always shows the latest institutional quote.
 */
export function useLiveQuoteSettingsFromCloud(): LiveQuoteSettings {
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

    repairCorruptedSettingsStorage();
    void hydratePublicBranding();
    const unsubscribe = subscribePublicBranding(undefined, () => update());

    // Auth-timing guard (see usePublicBrandingHydration): re-hydrate and
    // refresh the banner state once anonymous auth lands, in case the
    // mount-time read raced sign-in and was denied.
    let authHydrated = false;
    const unsubscribeAuth = onAuthStateChanged(auth, (user) => {
      if (!user || authHydrated) return;
      authHydrated = true;
      void hydratePublicBranding({ force: true }).then(() => update());
    });

    // Focus / online re-hydration so the banner refreshes the moment the
    // tab regains focus or connectivity returns (SDK-stall-proof).
    const handleFocus = () => {
      void hydratePublicBranding({ force: true }).then(() => update());
    };
    window.addEventListener('focus', handleFocus);
    window.addEventListener('online', handleFocus);

    return () => {
      events.forEach((eventName) => window.removeEventListener(eventName, update));
      window.removeEventListener('focus', handleFocus);
      window.removeEventListener('online', handleFocus);
      unsubscribe();
      unsubscribeAuth();
    };
  }, []);

  return settings;
}
