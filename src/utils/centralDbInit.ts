import { pullCollectionGoverned } from '@/services/centralizedPull';

/**
 * Ensures LocalStorage has default state initialized on first boot and hydrates from Firestore root collections if empty.
 *
 * READ BUDGET: the universal sync engine's session-once startup pull
 * already hydrates learners/staff (school-scoped paths, tombstone-
 * first) on every boot, so this legacy root-collection hydration is
 * now a no-op fallback kept only for its synchronous local seeding.
 * Running both re-read the same collections twice per boot.
 */
export const initializeCentralStorage = () => {
  initializeCentralDb();
  // Intentionally NOT calling hydrateFromFirestoreIfEmpty() — the
  // universal sync startup pull owns Firestore hydration (once per
  // session, tombstone-first, anti-wipe merge).
};

let legacyHydrationDone = false;

export const hydrateFromFirestoreIfEmpty = async () => {
  if (typeof window === 'undefined') return;
  // Session-once guard: at most one legacy hydration per app session.
  if (legacyHydrationDone) return;
  legacyHydrationDone = true;
  try {
    const learnersRaw = localStorage.getItem('munyaka_learners');
    const staffRaw = localStorage.getItem('munyaka_staff');

    const needsLearners = !learnersRaw || learnersRaw === '[]';
    const needsStaff = !staffRaw || staffRaw === '[]';

    if (needsLearners) {
      try {
        // Governed pull (5-minute cooldown) — never re-reads within the
        // window; quota errors fail silently to the local copy.
        const docs = await pullCollectionGoverned('learners');
        if (docs && docs.length > 0) {
          const cloudLearners = docs.map(d => ({ id: d.id, ...d.data }));
          localStorage.setItem('munyaka_learners', JSON.stringify(cloudLearners));
          localStorage.setItem('munyaka_learners_v2', JSON.stringify(cloudLearners));
        }
      } catch (err) {
        console.warn('Could not hydrate learners from Firestore:', err);
      }
    }

    if (needsStaff) {
      try {
        const docs = await pullCollectionGoverned('staff');
        if (docs && docs.length > 0) {
          const cloudStaff = docs.map(d => ({ id: d.id, ...d.data }));
          localStorage.setItem('munyaka_staff', JSON.stringify(cloudStaff));
        }
      } catch (err) {
        console.warn('Could not hydrate staff from Firestore:', err);
      }
    }
  } catch (err) {
    console.warn('Hydration from Firestore failed:', err);
  }
};

export const initializeCentralDb = () => {
  try {
    const existingDb = localStorage.getItem('munyaka_central_db');
    if (!existingDb) {
      const defaultDb = {
        learners: [],
        staff: [],
        settings: {},
        updatedAt: new Date().toISOString()
      };
      localStorage.setItem('munyaka_central_db', JSON.stringify(defaultDb));
    }

    const existingLearners = localStorage.getItem('munyaka_learners_v2');
    if (!existingLearners) {
      localStorage.setItem('munyaka_learners_v2', JSON.stringify([]));
    }

    const existingLegacy = localStorage.getItem('munyaka_learners');
    if (!existingLegacy) {
      localStorage.setItem('munyaka_learners', JSON.stringify([]));
    }
  } catch (e) {
    console.warn('[initializeCentralDb] Error initializing storage:', e);
  }
};