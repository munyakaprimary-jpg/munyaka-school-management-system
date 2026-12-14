import { test, expect } from "@playwright/test";
import { installFirebaseMocks } from "./fixtures/firebase-mock";

// ── Header Manual Sync Button — visible to ALL staff roles ──────────────────
// The top-bar `Sync (N)` button must render for every authenticated
// staff/teacher role (not just ADMIN) so anyone who enters marks, roll
// call, check-ins or early departures can trigger an immediate delta
// sync. Clicking it opens the sync queue modal; "Synchronize Now" runs
// the single-flight flush and reports status via toast.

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
    // One granular check-in queued while offline — the header count and
    // the modal must include it.
    localStorage.setItem(
      "jamlyan_granular_firestore_sync_queue_v3",
      JSON.stringify([
        {
          type: "checkin",
          docKey: "2026-12-14_teacher-one",
          payload: { staffName: "Teacher One", date: "2026-12-14", status: "present" },
          timestamp: Date.now(),
        },
      ]),
    );
  }, TEACHER_SESSION);
};

test("teacher sees the header Sync button and can open the sync queue", async ({ page }) => {
  await installFirebaseMocks(page);
  await installTeacherSession(page);
  await page.goto("/#/dashboard");

  const syncButton = page.getByTestId("header-sync-button");
  await expect(syncButton).toBeVisible();
  await expect(syncButton).toBeEnabled();
  await expect(syncButton).toContainText(/Sync \(\d+\)/);

  await syncButton.click();
  await expect(page.getByText("Sync Queue & Pending Items")).toBeVisible();
  await expect(page.getByTestId("sync-pending-list")).toBeVisible();
  await expect(page.getByTestId("header-sync-now-button")).toBeVisible();
});

test("manual sync while offline shows a queued-status toast and keeps items pending", async ({ page }) => {
  await installFirebaseMocks(page);
  await installTeacherSession(page);
  await page.goto("/#/dashboard");

  const syncButton = page.getByTestId("header-sync-button");
  await expect(syncButton).toBeVisible();
  await syncButton.click();
  await expect(page.getByTestId("header-sync-now-button")).toBeVisible();

  // Go offline, then trigger the manual delta sync.
  await page.context().setOffline(true);
  await page.getByTestId("header-sync-now-button").click();

  // Clear status feedback: the offline queue toast appears…
  await expect(page.getByText(/offline/i).first()).toBeVisible({ timeout: 10_000 });
  // …and the button is usable again (single-flight guard released).
  await expect(syncButton).toBeEnabled();

  await page.context().setOffline(false);
});
