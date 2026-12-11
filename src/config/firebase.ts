import { initializeApp, getApps, getApp } from 'firebase/app';
import { getAuth, signInAnonymously, onAuthStateChanged } from 'firebase/auth';
import { initializeFirestore, memoryLocalCache } from 'firebase/firestore';

// Firebase web config. These values are public identifiers (not secrets) —
// the Firestore security rules are the real access control. They are
// hardcoded (no .env in this project) and validated below so a missing /
// empty value fails loudly at startup instead of surfacing later as a
// mysterious "transport stalled" timeout in Universal Sync.
export const firebaseConfig = {
  apiKey: "AIzaSyAEBVxqYzzBA191xqb74TzAYqo9-ud9f0s",
  authDomain: "munyaka-school-portal.firebaseapp.com",
  projectId: "munyaka-school-portal",
  storageBucket: "munyaka-school-portal.firebasestorage.app",
  messagingSenderId: "440190897416",
  appId: "1:440190897416:web:bf1145daa13aa1d268f0bd",
  measurementId: "G-JN0CH8HD8X"
};

// Fail fast with an exact message if the config is ever broken (e.g. a
// bad edit empties projectId/apiKey/appId) — otherwise every Firestore
// call hangs in the offline queue and Universal Sync can only report a
// generic timeout.
for (const requiredKey of ['apiKey', 'projectId', 'appId'] as const) {
  const value = firebaseConfig[requiredKey];
  if (!value || typeof value !== 'string' || value.trim() === '') {
    console.error(
      `[Firebase] Missing or empty "${requiredKey}" in firebaseConfig — Firestore calls will fail. ` +
      `Check src/config/firebase.ts (projectId/apiKey/appId must be set).`,
    );
  }
}

// Initialize Firebase app safely
const app = !getApps().length ? initializeApp(firebaseConfig) : getApp();
export const auth = getAuth(app);

// Initialize Firestore with an in-memory (non-persistent) local cache.
// `memoryLocalCache()` keeps the write queue and document cache in RAM
// only — no IndexedDB, no locked persistence files, no poisoned offline
// mutations that survive a reload and re-queue forever.
// `ignoreUndefinedProperties` is a second layer of protection: any
// `undefined` that slips past the deep sanitizer (src/utils/firestoreSanitize.ts)
// is dropped instead of rejecting the whole write with `invalid-argument`.
//
// TRANSPORT: `experimentalForceLongPolling: true` forces the long-polling
// transport instead of WebChannel, and `useFetchStreams: false` keeps
// long-polling on plain XHR (the fetch-stream variant can hang behind
// some proxies / older browsers). On unstable networks (and in some
// corporate/school proxies) the WebChannel stream can hang indefinitely —
// every commit then stalls until the 120s module watchdog fires, even for
// tiny modules. Long polling trades a little latency for commits that
// actually complete. (The SDK rejects enabling both force + auto-detect,
// so only force is set.) This is the SINGLE Firestore instance for the
// whole app — src/lib/firebaseClient.ts re-exports it, and nothing may
// call `getFirestore(app)` before this runs (that would initialize
// Firestore with default settings and make this call throw).
export const db = initializeFirestore(app, {
  ignoreUndefinedProperties: true,
  experimentalForceLongPolling: true,
  // `useFetchStreams` is a valid runtime setting in newer SDKs but is
  // missing from this version's `FirestoreSettings` type — cast through
  // `unknown` so the runtime behavior is preserved without a TS error.
  ...( { useFetchStreams: false } as unknown as Record<string, unknown> ),
  localCache: memoryLocalCache()
});

// Automatically sign in anonymously on startup so request.auth != null is satisfied for Firestore rules
if (typeof window !== 'undefined') {
  onAuthStateChanged(auth, (user) => {
    if (!user) {
      signInAnonymously(auth).catch((err) => {
        console.warn('Anonymous sign-in warning:', err);
      });
    }
  });
}

export default app;