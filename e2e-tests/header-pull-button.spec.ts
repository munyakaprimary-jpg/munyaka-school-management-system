import { test, expect } from "@playwright/test";
import { installFirebaseMocks } from "./fixtures/firebase-mock";

// ── Header Manual Pull Button — visible to ALL staff roles ──────────────────
// A dedicated compact `Pull` (cloud-download) button sits beside the
// top-header `Sync (N)` button for every authenticated role (ADMIN,
// Teachers, Staff). Clicking it runs a pull-ONLY cloud refresh through
// the single-flight `pullFromFirestore` engine: tombstones first, then
// every shared collection merged by canonical ID with `updatedAt`
// precedence — while records with a still-queued local mutation keep
// their local value (unsynced edits are never wiped). Pulled records
// are hash-recorded under the remote-suppression flag so they never
// bounce back as a push. Offline shows a clear notice instead.

const TEACHER_SESSION = {
  role: "teacher",
  email: "teacher1@munyaka.sc.ke",
  name: "Teacher One",
  permissions: ["teacher"],
};

const installTeacherSession = async (page: import("@playwright/test").Page) => {
  await page.addInitScript((session) => {
    const now = Date.now();
    const stamped = { ...session, issuedAt: now, lastActiveAt: now, expiresAt: now + 15 * 60 * 1000 };
    localStorage.setItem("munyaka_current_auth_role", JSON.stringify(stamped.role));
    localStorage.setItem("munyaka_session", JSON.stringify(stamped));
    localStorage.setItem("munyaka_auth_state", JSON.stringify({ isAuthenticated: true, user: stamped }));
    localStorage.setItem("munyaka_current_user", JSON.stringify(stamped));
  }, TEACHER_SESSION);
};

test("teacher sees the header Pull button beside Sync and can pull cloud data", async ({ page }) => {
  await installFirebaseMocks(page);
  await installTeacherSession(page);

  // Seed the mock Firestore store with a cloud learner that is NOT in
  // localStorage yet — only a manual Pull can hydrate it.
  await page.addInitScript(() => {
    const w = window as any;
    const store = w.__mockFirestoreStore || (w.__mockFirestoreStore = new Map());
    store.set("schools/munyaka-primary-js/learners/learner-MUN-777-2026", {
      id: "learner-MUN-777-2026",
      name: "Pulled Learner",
      admissionNumber: "MUN-777-2026",
      grade: "Grade 5",
      stream: "Green",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });
  });

  await page.goto("/#/dashboard");

  const pullButton = page.getByTestId("header-pull-button");
  const syncButton = page.getByTestId("header-sync-button");
  await expect(pullButton).toBeVisible();
  await expect(pullButton).toBeEnabled();
  await expect(pullButton).toContainText(/Pull/);
  await expect(syncButton).toBeVisible();

  // Pull is pull-only: it must NOT push anything to the cloud.
  await pullButton.click();

  // Completion toast + the cloud learner hydrated locally.
  await expect(page.getByText("Pulled latest school data from cloud")).toBeVisible({ timeout: 15_000 });
  await expect
    .poll(
      () =>
        page.evaluate(() => {
          const raw =
            localStorage.getItem("munyaka_learners_directory") ||
            localStorage.getItem("munyaka_learners") ||
            "";
          return raw;
        }),
      { timeout: 15_000 },
    )
    .toContain("MUN-777-2026");

  // Button is usable again after the pull (single-flight released).
  await expect(pullButton).toBeEnabled();
});

test("manual pull preserves unsynced local edits (queued mutation wins)", async ({ page }) => {
  await installFirebaseMocks(page);
  await installTeacherSession(page);

  // Local learner with an UNSYNCED edit (queued universal mutation) and
  // a NEWER local updatedAt than the cloud copy. The cloud copy carries
  // a different name — the pull must keep the local value.
  await page.addInitScript(() => {
    const localLearner = {
      id: "learner-MUN-555-2026",
      name: "Local Unsyced Name",
      admissionNumber: "MUN-555-2026",
      grade: "Grade 4",
      stream: "Blue",
      updatedAt: "2026-06-01T00:00:00.000Z",
    };
    localStorage.setItem("munyaka_learners_directory", JSON.stringify([localLearner]));
    localStorage.setItem(
      "jamlyan_universal_sync_queue_v1",
      JSON.stringify([
        {
          id: "q-pull-test-1",
          moduleKey: "learners",
          collectionPath: "schools/munyaka-primary-js/learners",
          docId: "learner-MUN-555-2026",
          action: "set",
          data: localLearner,
          queuedAt: Date.now(),
          attempts: 0,
        },
      ]),
    );

    const w = window as any;
    const store = w.__mockFirestoreStore || (w.__mockFirestoreStore = new Map());
    store.set("schools/munyaka-primary-js/learners/learner-MUN-555-2026", {
      id: "learner-MUN-555-2026",
      name: "Cloud Older Name",
      admissionNumber: "MUN-555-2026",
      grade: "Grade 4",
      stream: "Blue",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });
  });

  await page.goto("/#/dashboard");

  const pullButton = page.getByTestId("header-pull-button");
  await expect(pullButton).toBeVisible();
  await pullButton.click();
  await expect(page.getByText("Pulled latest school data from cloud")).toBeVisible({ timeout: 15_000 });

  // The unsynced local edit survived the pull untouched.
  await expect
    .poll(
      () =>
        page.evaluate(() => {
          const raw =
            localStorage.getItem("munyaka_learners_directory") ||
            localStorage.getItem("munyaka_learners") ||
            "";
          return raw;
        }),
      { timeout: 15_000 },
    )
    .toContain("Local Unsyced Name");
  const afterPull = await page.evaluate(() => {
    const raw =
      localStorage.getItem("munyaka_learners_directory") ||
      localStorage.getItem("munyaka_learners") ||
      "";
    return raw;
  });
  expect(afterPull).not.toContain("Cloud Older Name");
});

test("manual pull while offline shows a clear offline notice and keeps the button usable", async ({ page }) => {
  await installFirebaseMocks(page);
  await installTeacherSession(page);
  await page.goto("/#/dashboard");

  const pullButton = page.getByTestId("header-pull-button");
  await expect(pullButton).toBeVisible();

  await page.context().setOffline(true);
  await pullButton.click();

  await expect(page.getByText(/offline/i).first()).toBeVisible({ timeout: 10_000 });
  await expect(pullButton).toBeEnabled();

  await page.context().setOffline(false);
});
