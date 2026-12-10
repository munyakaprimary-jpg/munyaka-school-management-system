import { initializeApp, getApps, getApp } from 'firebase/app';
import { getAuth, signInAnonymously, onAuthStateChanged } from 'firebase/auth';
import { initializeFirestore, persistentLocalCache, persistentMultipleTabManager, getFirestore } from 'firebase/firestore';

const firebaseConfig = {
  apiKey: "AIzaSyAEBVxqYzzBA191xqb74TzAYqo9-ud9f0s",
  authDomain: "munyaka-school-portal.firebaseapp.com",
  projectId: "munyaka-school-portal",
  storageBucket: "munyaka-school-portal.firebasestorage.app",
  messagingSenderId: "440190897416",
  appId: "1:440190897416:web:bf1145daa13aa1d268f0bd",
  measurementId: "G-JN0CH8HD8X"
};

// Initialize Firebase app safely
const app = !getApps().length ? initializeApp(firebaseConfig) : getApp();
export const auth = getAuth(app);

// Initialize Firestore with offline persistence enabled
// Uses IndexedDB for local cache and supports multi-tab synchronization.
// `ignoreUndefinedProperties` is a second layer of protection: any
// `undefined` that slips past the deep sanitizer (src/utils/firestoreSanitize.ts)
// is dropped instead of rejecting the whole write with `invalid-argument`.
//
// TRANSPORT: `experimentalForceLongPolling: true` forces the long-polling
// transport instead of WebChannel. On unstable networks (and in some
// corporate/school proxies) the WebChannel stream can hang indefinitely —
// every commit then stalls until the 120s module watchdog fires, even for
// tiny modules. Long polling trades a little latency for commits that
// actually complete. (The SDK rejects enabling both force + auto-detect,
// so only force is set.) This is the SINGLE Firestore instance for the
// whole app — src/lib/firebaseClient.ts re-exports it.
export const db = initializeFirestore(app, {
  ignoreUndefinedProperties: true,
  experimentalForceLongPolling: true,
  localCache: persistentLocalCache({
    tabManager: persistentMultipleTabManager()
  })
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