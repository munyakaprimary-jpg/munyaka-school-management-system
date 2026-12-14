import { test, expect } from "@playwright/test";
import { installFirebaseMocks } from "./fixtures/firebase-mock";

// ── Persistent Sync Status Banner ─────────────────────────────────────────────
// A compact, non-blocking status bar sits directly below the main top
// header in the app shell (Layout) so it stays visible across every
// screen/route and for every authenticated role (ADMIN, Teachers, Staff).
// It is driven by the centralized sync controller state plus the universal
// engine's live phase emitter and the real pending counts from every queue.
//
// States covered here:
//   • Synced / Up to Date — "Cloud Synced • All data up to date" + last
//     synced time, visible on the dashboard for a teacher session.
//   • Offline with Pending Changes — "Offline mode — N change(s) saved
//     locally" with a Sync Now action (staff roles only).
//   • Pulling — "Pulling latest school data from Firestore..." with the
//     current collection/progress while a manual pull runs.
//   • Sync Warning — quota/network notice reassuring that local data is
//     safe (driven by the persisted sync-state error message).
//
// The banner must never overflow horizontally on mobile (min-w-0/truncate).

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

test("teacher sees the persistent sync banner below the header on the dashboard", async ({ page }) => {
  await installFirebaseMocks(page);
  await installTeacherSession(page);
  await page.goto("/#/dashboard");

  const banner = page.getByTestId("sync-status-banner");
  await expect(banner).toBeVisible();

  // Directly below the top header: the banner's top edge is at or below
  // the header's bottom edge (never overlapping, never above it).
  const header = page.locator("header").first();
  const headerBox = await header.boundingBox();
  const bannerBox = await banner.boundingBox();
  expect(headerBox).not.toBeNull();
  expect(bannerBox).not.toBeNull();
  expect(bannerBox!.y).toBeGreaterThanOrEqual(headerBox!.y + headerBox!.height - 1);

  // After the startup pull settles the banner confirms the synced state.
  await expect(banner).toContainText(/Cloud Synced • All data up to date/, { timeout: 15_000 });
  await expect(banner).toHaveAttribute("data-variant", "synced");
});

test("banner stays visible across routes (dashboard → learners → attendance)", async ({ page }) => {
  await installFirebaseMocks(page);
  await installTeacherSession(page);
  await page.goto("/#/dashboard");

  const banner = page.getByTestId("sync-status-banner");
  await expect(banner).toBeVisible();

  await page.goto("/#/learners");
  await expect(banner).toBeVisible();

  await page.goto("/#/attendance");
  await expect(banner).toBeVisible();
});

test("offline with pending changes shows the offline state and a Sync Now action", async ({ page }) => {
  await installFirebaseMocks(page);
  await installTeacherSession(page);

  // Seed a pending universal-queue change so the banner has something to
  // report while offline.
  await page.addInitScript(() => {
    localStorage.setItem(
      "jamlyan_universal_sync_queue_v1",
      JSON.stringify([
        {
          id: "q-banner-offline-1",
          moduleKey: "learners",
          collectionPath: "schools/munyaka-primary-js/learners",
          docId: "learner-MUN-888-2026",
          action: "set",
          data: {
            id: "learner-MUN-888-2026",
            name: "Offline Learner",
            admissionNumber: "MUN-888-2026",
            grade: "Grade 3",
            stream: "Red",
          },
          queuedAt: Date.now(),
          attempts: 0,
        },
      ]),
    );
  });

  await page.goto("/#/dashboard");
  const banner = page.getByTestId("sync-status-banner");
  await expect(banner).toBeVisible();

  await page.context().setOffline(true);

  await expect(banner).toContainText(/Offline mode — \d+ change\(s\) saved locally/, { timeout: 10_000 });
  await expect(banner).toHaveAttribute("data-variant", "offline");
  await expect(page.getByTestId("sync-status-banner-sync-now")).toBeVisible();

  await page.context().setOffline(false);
});

test("manual pull shows the Pulling state with collection progress", async ({ page }) => {
  await installFirebaseMocks(page);
  await installTeacherSession(page);
  await page.goto("/#/dashboard");

  const banner = page.getByTestId("sync-status-banner");
  await expect(banner).toBeVisible();
  // Wait for the startup pull to settle into the synced state first.
  await expect(banner).toContainText(/Cloud Synced/, { timeout: 15_000 });

  await page.getByTestId("header-pull-button").click();

  // While the pull runs the banner announces it (with progress detail
  // when the engine reports the current collection).
  await expect(banner).toContainText(/Pulling latest school data from Firestore/, { timeout: 10_000 });
  await expect(banner).toHaveAttribute("data-variant", "pulling");

  // …and it settles back to the synced confirmation afterwards.
  await expect(banner).toContainText(/Cloud Synced • All data up to date/, { timeout: 15_000 });
});

test("quota warning state reassures that local data remains safe", async ({ page }) => {
  await installFirebaseMocks(page);
  await installTeacherSession(page);

  // Persist a quota sync-state error exactly as the sync controller
  // stores it (state + "Context — code: message" errorMessage).
  await page.addInitScript(() => {
    localStorage.setItem(
      "munyaka_sync_state_v1",
      JSON.stringify({
        state: "error",
        queuedCount: 2,
        errorMessage: "Push learners/learner-MUN-1 — resource-exhausted: Quota exceeded.",
        lastSync: new Date().toISOString(),
      }),
    );
  });

  await page.goto("/#/dashboard");
  const banner = page.getByTestId("sync-status-banner");
  await expect(banner).toBeVisible();
  await expect(banner).toContainText(/quota/i, { timeout: 10_000 });
  await expect(banner).toContainText(/local data is safe/i);
  await expect(banner).toHaveAttribute("data-variant", "warning");
});

test("banner never overflows horizontally on a mobile viewport", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await installFirebaseMocks(page);
  await installTeacherSession(page);
  await page.goto("/#/dashboard");

  const banner = page.getByTestId("sync-status-banner");
  await expect(banner).toBeVisible();

  const overflow = await page.evaluate(() => {
    const el = document.querySelector('[data-testid="sync-status-banner"]');
    if (!el) return -1;
    const rect = el.getBoundingClientRect();
    return rect.right - document.documentElement.clientWidth;
  });
  expect(overflow).toBeLessThanOrEqual(1);
});
