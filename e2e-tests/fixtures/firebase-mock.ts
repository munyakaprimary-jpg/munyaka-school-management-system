import { Page } from "@playwright/test";

export const FIREBASE_MOCK_SCRIPT = `
(() => {
  if (window.__firebaseMockInstalled) return;
  window.__firebaseMockInstalled = true;

  const mockApp = { name: "[DEFAULT]", options: {} };
  const mockAuth = { currentUser: { uid: "test-admin-uid", email: "admin@munyaka.edu" } };

  const memoryStore = new Map();

  class MockDocumentReference {
    constructor(db, path) {
      this.db = db;
      this.path = path;
    }
    get id() {
      const parts = this.path.split("/");
      return parts[parts.length - 1];
    }
  }

  class MockCollectionReference {
    constructor(db, path) {
      this.db = db;
      this.path = path;
    }
    doc(id) {
      const docId = id || "doc_" + Math.random().toString(36).substring(2, 9);
      return new MockDocumentReference(this.db, this.path + "/" + docId);
    }
  }

  class MockQuerySnapshot {
    constructor(docs) {
      this.docs = docs;
      this.size = docs.length;
      this.empty = docs.length === 0;
    }
    forEach(callback) {
      this.docs.forEach(callback);
    }
  }

  class MockDocumentSnapshot {
    constructor(id, dataVal) {
      this.id = id;
      this._data = dataVal;
      this.exists = dataVal !== undefined && dataVal !== null;
    }
    data() {
      return this._data;
    }
  }

  const mockFirestore = {
    _store: memoryStore
  };

  window.__mockFirestoreStore = memoryStore;
})();
`;

export async function installFirebaseMocks(page: Page) {
  // Intercept any requests to firebase chunks or CDNs / firestore APIs
  await page.route("**/firebase_*.js", async (route) => {
    const url = route.request().url();
    // Return self-contained ESM stubs for Firebase modules
    if (url.includes("firebase_app")) {
      await route.fulfill({
        status: 200,
        contentType: "application/javascript",
        body: `
          export function initializeApp(options, name) { return { name: name || "[DEFAULT]", options: options || {} }; }
          export function getApps() { return [{ name: "[DEFAULT]", options: {} }]; }
          export function getApp(name) { return { name: name || "[DEFAULT]", options: {} }; }
        `
      });
    } else if (url.includes("firebase_auth")) {
      await route.fulfill({
        status: 200,
        contentType: "application/javascript",
        body: `
          export function getAuth(app) { return { currentUser: { uid: "test-admin-uid", email: "admin@munyaka.edu" } }; }
          export function sendPasswordResetEmail(auth, email) { return Promise.resolve(); }
          export function signOut(auth) { return Promise.resolve(); }
          export function signInAnonymously(auth) { return Promise.resolve({ user: { uid: "anon" } }); }
        `
      });
    } else if (url.includes("firebase_firestore")) {
      await route.fulfill({
        status: 200,
        contentType: "application/javascript",
        body: `
          const store = window.__mockFirestoreStore || new Map();

          // ── Firestore-faithful validation ──────────────────────────────
          // Real Firestore rejects documents containing undefined values,
          // non-finite numbers, functions/symbols, arrays nested directly
          // inside arrays, or documents over ~1 MiB with
          // "invalid-argument". The mock enforces the same rules so tests
          // can prove the app's deep sanitizer prevents the rejection.
          function findInvalid(value, path, seen) {
            if (value === undefined) return path || "(root)";
            const t = typeof value;
            if (t === "number" && !Number.isFinite(value)) return path || "(root)";
            if (t === "function" || t === "symbol") return path || "(root)";
            if (t === "string") {
              // Lone surrogates are rejected by Firestore.
              if (/[\\uD800-\\uDBFF](?![\\uDC00-\\uDFFF])|(?<![\\uD800-\\uDBFF])[\\uDC00-\\uDFFF]/.test(value)) return path || "(root)";
              return null;
            }
            if (value === null || t !== "object") return null;
            if (value instanceof Date) return null;
            if (value instanceof RegExp || value instanceof Error) return path || "(root)";
            if (value && typeof value.toMillis === "function") return null; // Timestamp sentinel
            // Deserialized sentinels (plain objects that used to be a
            // Timestamp/serverTimestamp) are rejected by real Firestore.
            if (!Array.isArray(value)) {
              if (value._methodName === "serverTimestamp" || "_serverTimestampBehavior" in value) return path || "(root)";
              if (typeof value.seconds === "number" && typeof value.nanoseconds === "number") return path || "(root)";
            }
            if (seen.has(value)) return null;
            seen.add(value);
            if (Array.isArray(value)) {
              for (let i = 0; i < value.length; i++) {
                const p = path + "[" + i + "]";
                if (Array.isArray(value[i])) return p;
                const bad = findInvalid(value[i], p, seen);
                if (bad) return bad;
              }
              return null;
            }
            for (const k of Object.keys(value)) {
              const childPath = path ? path + "." + k : k;
              // Firestore forbids empty keys, keys containing . / [ ] * ~,
              // reserved __name__-style keys, and keys over 1500 bytes.
              if (k === "" || /[.\\/\\[\\]*~]/.test(k) || /^__.*__$/.test(k) || k.length > 1500) return childPath;
              const bad = findInvalid(value[k], childPath, seen);
              if (bad) return bad;
            }
            return null;
          }

          function invalidArgument(path, field) {
            const err = new Error(
              "Function setDoc() called with invalid data. Unsupported field value: " + (field || "undefined") + " (found in document " + path + ")"
            );
            err.code = "invalid-argument";
            return err;
          }

          function validateDoc(docRef, data) {
            const bad = findInvalid(data, "", new WeakSet());
            if (bad) throw invalidArgument(docRef.path, bad);
            let json = "";
            try { json = JSON.stringify(data); } catch (e) { throw invalidArgument(docRef.path, "(unserializable)"); }
            if (json.length > 1024 * 1024) throw invalidArgument(docRef.path, "(document exceeds 1 MiB)");
          }

          export function getFirestore(app) { return { _store: store }; }

          export function initializeFirestore(app, settings) {
            return { _store: store, _settings: settings || {} };
          }

          export function persistentLocalCache(options) { return { _type: "persistentLocalCache", options: options || {} }; }
          export function persistentMultipleTabManager() { return { _type: "persistentMultipleTabManager" }; }
          export function memoryLocalCache() { return { _type: "memoryLocalCache" }; }
          export function enableIndexedDbPersistence(db) { return Promise.resolve(); }
          export function disableNetwork(db) { return Promise.resolve(); }
          export function enableNetwork(db) { return Promise.resolve(); }
          export function terminate(db) { return Promise.resolve(); }

          export class Timestamp {
            constructor(seconds, nanoseconds) {
              this.seconds = seconds;
              this.nanoseconds = nanoseconds || 0;
            }
            static now() { return Timestamp.fromMillis(Date.now()); }
            static fromMillis(ms) { return new Timestamp(Math.floor(ms / 1000), (ms % 1000) * 1e6); }
            static fromDate(date) { return Timestamp.fromMillis(date.getTime()); }
            toMillis() { return this.seconds * 1000 + Math.floor(this.nanoseconds / 1e6); }
            toDate() { return new Date(this.toMillis()); }
          }

          export function serverTimestamp() { return { _mockServerTimestamp: true, toMillis: () => Date.now(), toDate: () => new Date() }; }

          export function collection(db, ...pathSegments) {
            const path = pathSegments.join("/");
            return {
              path,
              doc(id) {
                const docId = id || "doc_" + Math.random().toString(36).substring(2, 9);
                return { id: docId, path: path + "/" + docId };
              }
            };
          }

          export function doc(db, ...pathSegments) {
            // Enforce real Firestore path rules so tests catch path bugs
            // (e.g. a missing docId segment): every segment must be a
            // non-empty string and a document path needs an EVEN number
            // of segments. The real SDK throws invalid-argument here.
            for (const seg of pathSegments) {
              if (typeof seg !== "string" || seg.trim() === "" || seg === "." || seg === "..") {
                const err = new Error(
                  "Invalid document reference. Path segments must be non-empty strings."
                );
                err.code = "invalid-argument";
                throw err;
              }
            }
            if (pathSegments.length % 2 !== 0) {
              const err = new Error(
                "Invalid document reference. Document references must have an even number of segments, but got " +
                  pathSegments.length + ": " + pathSegments.join("/")
              );
              err.code = "invalid-argument";
              throw err;
            }
            const path = pathSegments.join("/");
            const parts = path.split("/");
            return { id: parts[parts.length - 1], path };
          }

          export function query(ref, ...constraints) {
            return { path: ref.path, _constraints: constraints };
          }

          export function orderBy(field, direction) { return { _orderBy: field, _direction: direction }; }
          export function where(field, op, value) { return { _where: field, _op: op, _value: value }; }
          export function limit(n) { return { _limit: n }; }

          function snapshotFor(path) {
            const prefix = path + "/";
            const docs = [];
            for (const [key, val] of store.entries()) {
              if (key.startsWith(prefix)) {
                const parts = key.split("/");
                if (parts.length === path.split("/").length + 1) {
                  docs.push({
                    id: parts[parts.length - 1],
                    exists: () => true,
                    data: () => val,
                  });
                }
              }
            }
            return {
              docs,
              size: docs.length,
              empty: docs.length === 0,
              forEach(cb) { docs.forEach(cb); },
            };
          }

          export function onSnapshot(refOrQuery, onNext, onError) {
            const path = refOrQuery.path;
            const isDoc = path.split("/").length % 2 === 0;
            const emit = () => {
              try {
                if (isDoc) {
                  const val = store.get(path);
                  onNext({
                    id: path.split("/").pop(),
                    exists: () => val !== undefined,
                    data: () => val,
                  });
                } else {
                  onNext(snapshotFor(path));
                }
              } catch (e) { /* listener errors are swallowed like the real SDK would surface them */ }
            };
            emit();
            const listeners = window.__mockFirestoreListeners || (window.__mockFirestoreListeners = new Set());
            const entry = { path, emit };
            listeners.add(entry);
            return () => { listeners.delete(entry); };
          }

          // Test helper: notify all mock listeners (simulates a remote write).
          window.__mockNotifyFirestore = function () {
            const listeners = window.__mockFirestoreListeners || new Set();
            listeners.forEach((l) => l.emit());
          };

          export function setDoc(docRef, data, options) {
            // Test hook: simulate a non-transient permission-denied failure.
            if (window.__mockDenyWrites) {
              const err = new Error("Missing or insufficient permissions.");
              err.code = "permission-denied";
              return Promise.reject(err);
            }
            try {
              validateDoc(docRef, data);
            } catch (e) {
              return Promise.reject(e);
            }
            store.set(docRef.path, { ...data, updatedAt: new Date().toISOString() });
            if (window.__mockNotifyFirestore) window.__mockNotifyFirestore();
            return Promise.resolve();
          }

          export function addDoc(collectionRef, data) {
            const id = "doc_" + Math.random().toString(36).substring(2, 9);
            const ref = { id, path: collectionRef.path + "/" + id };
            return setDoc(ref, data).then(() => ref);
          }

          export function updateDoc(docRef, data) {
            try {
              validateDoc(docRef, data);
            } catch (e) {
              return Promise.reject(e);
            }
            const existing = store.get(docRef.path) || {};
            store.set(docRef.path, { ...existing, ...data, updatedAt: new Date().toISOString() });
            if (window.__mockNotifyFirestore) window.__mockNotifyFirestore();
            return Promise.resolve();
          }

          export function deleteDoc(docRef) {
            store.delete(docRef.path);
            if (window.__mockNotifyFirestore) window.__mockNotifyFirestore();
            return Promise.resolve();
          }

          export function getDoc(docRef) {
            const val = store.get(docRef.path);
            return Promise.resolve({
              id: docRef.id,
              exists: () => val !== undefined,
              data: () => val
            });
          }

          export function getDocs(queryOrColl) {
            return Promise.resolve(snapshotFor(queryOrColl.path));
          }

          // Server-fresh read used by the universal sync pull engine.
          // Mirrors getDocs against the same in-memory store so tests
          // exercise the real pull path (SDK first, REST fallback).
          export function getDocsFromServer(queryOrColl) {
            return Promise.resolve(snapshotFor(queryOrColl.path));
          }

          export function writeBatch(db) {
            const ops = [];
            return {
              set(docRef, data, options) {
                ops.push(() => {
                  validateDoc(docRef, data);
                  store.set(docRef.path, { ...data, updatedAt: new Date().toISOString() });
                });
                return this;
              },
              update(docRef, data) {
                ops.push(() => {
                  validateDoc(docRef, data);
                  const existing = store.get(docRef.path) || {};
                  store.set(docRef.path, { ...existing, ...data, updatedAt: new Date().toISOString() });
                });
                return this;
              },
              delete(docRef) {
                ops.push(() => store.delete(docRef.path));
                return this;
              },
              commit() {
                try {
                  ops.forEach(op => op());
                } catch (e) {
                  return Promise.reject(e);
                }
                if (window.__mockNotifyFirestore) window.__mockNotifyFirestore();
                return Promise.resolve();
              }
            };
          }
        `
      });
    } else {
      await route.continue();
    }
  });

  // Also block real firestore network requests if any slip through
  await page.route("**/firestore.googleapis.com/**", route => route.abort());
}
