import { test, expect } from "@playwright/test";
import { installFirebaseMocks } from "./fixtures/firebase-mock";

/**
 * Strict auth gate — session expiry on every load / link visit.
 *
 * Opening or reopening the app via a link/URL must never land directly
 * on a previously visited protected page. A session is only honoured
 * while it is active and non-expired (valid issuedAt / lastActiveAt /
 * expiresAt). Missing, legacy (metadata-less), or expired sessions are
 * cleared and the user is returned to the login screen — while offline
 * school data collections are preserved untouched.
 */

const seedOfflineData = async (page: import("@playwright/test").Page) => {
  await page.evaluate(() => {
    localStorage.setItem(
      "munyaka_learners_directory",
      JSON.stringify([
        { id: "learner-keep-1", name: "Keep Me Learner", admissionNumber: "MUN-KEEP-1", grade: "Grade 4", stream: "Blue" },
      ]),
    );
    localStorage.setItem(
      "munyaka_staff",
      JSON.stringify([{ id: "staff-keep-1", name: "Keep Me Staff", email: "keep@munyaka.sc.ke" }]),
    );
    localStorage.setItem("munyaka_posters", JSON.stringify([{ id: "poster-keep-1", title: "Keep Poster" }]));
    localStorage.setItem("munyaka_deleted_tombstones", JSON.stringify([{ id: "tomb-keep-1" }]));
    localStorage.setItem("munyaka_last_synced_hashes", JSON.stringify({ "learners/learner-keep-1": "abc123" }));
  });
};

const expectOfflineDataIntact = async (page: import("@playwright/test").Page) => {
  const intact = await page.evaluate(() => ({
    learners: localStorage.getItem("munyaka_learners_directory") || "",
    staff: localStorage.getItem("munyaka_staff") || "",
    posters: localStorage.getItem("munyaka_posters") || "",
    tombstones: localStorage.getItem("munyaka_deleted_tombstones") || "",
    hashes: localStorage.getItem("munyaka_last_synced_hashes") || "",
  }));
  expect(intact.learners).toContain("MUN-KEEP-1");
  expect(intact.staff).toContain("keep@munyaka.sc.ke");
  expect(intact.posters).toContain("poster-keep-1");
  expect(intact.tombstones).toContain("tomb-keep-1");
  expect(intact.hashes).toContain("abc123");
};

test("expired session on a deep link lands on login and clears only session keys", async ({ page }) => {
  await installFirebaseMocks(page);
  await page.goto("/login");
  await seedOfflineData(page);

  // Seed an EXPIRED session (issued long ago, expiresAt in the past),
  // then open a protected deep link as if arriving from a shared URL.
  await page.evaluate(() => {
    const past = Date.now() - 60 * 60 * 1000;
    const expired = {
      id: "admin-001",
      name: "Admin User",
      email: "admin@munyaka.edu",
      role: "admin",
      issuedAt: past,
      lastActiveAt: past,
      expiresAt: past + 15 * 60 * 1000,
    };
    localStorage.setItem("munyaka_session", JSON.stringify(expired));
    localStorage.setItem("munyaka_current_user", JSON.stringify(expired));
    localStorage.setItem("isAuthenticated", "true");
  });

  await page.goto("/#/learners");

  // Redirected to the login screen (Cover first), never the learners page.
  await expect(page).toHaveURL(/#\/login/);
  await expect(page.getByRole("button", { name: /Proceed to Portal Sign In/i })).toBeVisible({ timeout: 15_000 });

  // Stale session keys cleared…
  await expect.poll(() => page.evaluate(() => localStorage.getItem("munyaka_session"))).toBeNull();
  await expect.poll(() => page.evaluate(() => localStorage.getItem("munyaka_current_user"))).toBeNull();
  await expect.poll(() => page.evaluate(() => localStorage.getItem("isAuthenticated"))).toBeNull();

  // …while offline school data survives untouched.
  await expectOfflineDataIntact(page);
});

test("legacy metadata-less session and isAuthenticated flag alone never grant access", async ({ page }) => {
  await installFirebaseMocks(page);
  await page.goto("/login");
  await seedOfflineData(page);

  // Pre-fix style session: role only, no timing metadata, plus the
  // legacy flag that used to bypass the gate on its own.
  await page.evaluate(() => {
    const legacy = { id: "admin-001", name: "Admin User", email: "admin@munyaka.edu", role: "admin" };
    localStorage.setItem("munyaka_session", JSON.stringify(legacy));
    localStorage.setItem("munyaka_current_user", JSON.stringify(legacy));
    localStorage.setItem("isAuthenticated", "true");
  });

  await page.goto("/#/dashboard");

  await expect(page).toHaveURL(/#\/login/);
  await expect(page.getByRole("button", { name: /Proceed to Portal Sign In/i })).toBeVisible({ timeout: 15_000 });
  await expect.poll(() => page.evaluate(() => localStorage.getItem("munyaka_session"))).toBeNull();
  await expectOfflineDataIntact(page);
});

test("idle-expired session (lastActiveAt past the timeout) is rejected on reload", async ({ page }) => {
  await installFirebaseMocks(page);
  await page.goto("/login");
  await seedOfflineData(page);

  // Session issued recently but idle far beyond the 15-minute default:
  // expiresAt still in the future, yet lastActiveAt is stale.
  await page.evaluate(() => {
    const now = Date.now();
    const idle = {
      id: "teacher-001",
      name: "Teacher One",
      email: "teacher1@munyaka.sc.ke",
      role: "teacher",
      issuedAt: now - 60 * 60 * 1000,
      lastActiveAt: now - 60 * 60 * 1000,
      expiresAt: now + 60 * 60 * 1000,
    };
    localStorage.setItem("munyaka_session", JSON.stringify(idle));
    localStorage.setItem("munyaka_current_user", JSON.stringify(idle));
  });

  await page.goto("/#/attendance");

  await expect(page).toHaveURL(/#\/login/);
  await expect(page.getByRole("button", { name: /Proceed to Portal Sign In/i })).toBeVisible({ timeout: 15_000 });
  await expect.poll(() => page.evaluate(() => localStorage.getItem("munyaka_session"))).toBeNull();
  await expectOfflineDataIntact(page);
});

test("valid non-expired session still restores on reload (no forced logout)", async ({ page }) => {
  await installFirebaseMocks(page);
  await page.goto("/login");
  await seedOfflineData(page);

  await page.evaluate(() => {
    const now = Date.now();
    const valid = {
      id: "admin-001",
      name: "Admin User",
      email: "admin@munyaka.edu",
      role: "admin",
      issuedAt: now,
      lastActiveAt: now,
      expiresAt: now + 15 * 60 * 1000,
    };
    localStorage.setItem("munyaka_session", JSON.stringify(valid));
    localStorage.setItem("munyaka_current_user", JSON.stringify(valid));
  });

  await page.goto("/#/dashboard");
  await expect(page.getByText(/Munyaka SMS Active/i)).toBeVisible({ timeout: 15_000 });
  await expect(page).toHaveURL(/#\/dashboard/);
});
