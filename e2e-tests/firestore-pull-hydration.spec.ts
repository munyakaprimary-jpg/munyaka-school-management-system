import { test, expect } from "@playwright/test";
import { installFirebaseMocks } from "./fixtures/firebase-mock";

// ── Firestore auto-pull hydration (fresh install / cleared storage) ─────────
// On a fresh APK install (or after local storage is cleared) the local
// stores start EMPTY. The app must pull from Firestore on startup /
// login BEFORE any local-to-cloud push runs, so the device hydrates
// from the cloud instead of starting empty — and an empty local store
// must never wipe non-empty cloud data. This spec seeds the mock
// Firestore store with a staff record + a learner + a tombstone, boots
// with EMPTY localStorage, signs in as that staff member, and asserts
// the pulled data landed locally while the tombstoned record did not.

const STAFF_DOC = {
  id: "staff_tsc_12345",
  name: "Jane Teacher",
  email: "jane@munyaka.sc.ke",
  tscNumber: "12345",
  staffId: "MUN-1001",
  accessCode: "MUN-ABCD",
  role: "Class Teacher",
  systemRole: "class_teacher",
  status: "Active",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

const LEARNER_DOC = {
  id: "learner-MUN-001-2026",
  name: "Cloud Learner",
  admissionNumber: "MUN-001-2026",
  grade: "Grade 4",
  stream: "Blue",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

const TOMBSTONED_LEARNER_DOC = {
  id: "learner-MUN-999-2026",
  name: "Deleted Learner",
  admissionNumber: "MUN-999-2026",
  grade: "Grade 4",
  stream: "Blue",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

test("fresh install hydrates staff + learners from Firestore and strips tombstoned records", async ({ page }) => {
  await installFirebaseMocks(page);

  // Seed the mock Firestore store BEFORE the app boots: one staff
  // record (canonical school-scoped path), two learners, and a
  // tombstone registry deleting the second learner. The mock's
  // FIREBASE_MOCK_SCRIPT runs first (addInitScript order) and creates
  // `window.__mockFirestoreStore`; this script then seeds it. The
  // firebase_firestore stub reads the same Map reference.
  await page.addInitScript(
    ({ staffDoc, learnerDoc, deletedDoc }) => {
      const w = window as any;
      const store = w.__mockFirestoreStore || (w.__mockFirestoreStore = new Map());
      store.set("schools/munyaka-primary-js/staff/staff_tsc_12345", staffDoc);
      store.set("schools/munyaka-primary-js/learners/learner-MUN-001-2026", learnerDoc);
      store.set("schools/munyaka-primary-js/learners/learner-MUN-999-2026", deletedDoc);
      store.set("schools/munyaka-primary-js/deletedTombstones/general", {
        id: "general",
        learners: { "mun-999-2026": "2026-01-02T00:00:00.000Z" },
      });
      // Fresh install: NO session, NO local data stores.
      localStorage.clear();
    },
    { staffDoc: STAFF_DOC, learnerDoc: LEARNER_DOC, deletedDoc: TOMBSTONED_LEARNER_DOC },
  );

  await page.goto("/#/login?screen=signin");

  // Staff login must succeed against the CLOUD staff directory even
  // though localStorage started empty (pre-login pull hydrates it).
  await page.getByLabel(/Email Address/i).fill("jane@munyaka.sc.ke");
  await page.getByLabel(/Access Code/i).fill("MUN-ABCD");
  await page.getByRole("button", { name: /Sign In as Staff/i }).click();

  // Post-login: the dashboard (or learners page) renders.
  await expect(page).toHaveURL(/#\/(dashboard|learners)/, { timeout: 15_000 });

  // The pulled staff + learner records are now in localStorage, and
  // the tombstoned learner was stripped by the tombstone-first pull.
  await expect
    .poll(
      () =>
        page.evaluate(() => {
          const staffRaw = localStorage.getItem("munyaka_staff_registry") || localStorage.getItem("munyaka_staff") || "";
          const learnersRaw =
            localStorage.getItem("munyaka_learners_directory") || localStorage.getItem("munyaka_learners") || "";
          return { staffRaw, learnersRaw };
        }),
      { timeout: 15_000 },
    )
    .toSatisfy(({ staffRaw, learnersRaw }) => {
      const staffOk = staffRaw.includes("jane@munyaka.sc.ke");
      const learnerOk = learnersRaw.includes("MUN-001-2026");
      const tombstoneOk = !learnersRaw.includes("MUN-999-2026");
      return staffOk && learnerOk && tombstoneOk;
    });

  // The universal top-bar Sync button is visible for the teacher role.
  await expect(page.getByTestId("header-sync-button")).toBeVisible({ timeout: 15_000 });
});
