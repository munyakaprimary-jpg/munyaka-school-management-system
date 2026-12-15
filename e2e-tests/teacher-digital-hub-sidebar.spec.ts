import { test, expect } from "@playwright/test";
import { gotoHashRoute } from "./fixtures/session";
import { installFirebaseMocks } from "./fixtures/firebase-mock";

// The standard Teachers Portal (non-ICT teacher) must carry the same
// "Digital Hub" sidebar entry as the ICT Teacher Portal, while the
// ICT-only items ("ICT Lab Management", "Lab Timetable & Schedules")
// stay strictly scoped to the ICT portal. This spec signs in as a
// standard class teacher — mirroring the session shape used by the
// ICT teacher sidebar spec.
async function installStandardTeacherSession(page: any) {
  await page.addInitScript(() => {
    const now = Date.now();
    const stamped = {
      role: "class_teacher",
      email: "teacher@munyaka.edu",
      name: "Standard Teacher",
      permissions: ["all"],
      issuedAt: now,
      lastActiveAt: now,
      expiresAt: now + 15 * 60 * 1000,
    };
    localStorage.setItem("munyaka_current_auth_role", JSON.stringify(stamped.role));
    localStorage.setItem("munyaka_session", JSON.stringify(stamped));
    localStorage.setItem("munyaka_auth_state", JSON.stringify({ isAuthenticated: true, user: stamped }));
  });
}

test.describe("Digital Hub sidebar item (standard Teachers Portal)", () => {
  test.beforeEach(async ({ page }) => {
    await installFirebaseMocks(page);
    await installStandardTeacherSession(page);
    // Seed ICT assets locally — the Digital Hub view must hydrate from
    // localStorage instantly (zero spinner, zero extra Firestore reads).
    await page.addInitScript(() => {
      localStorage.setItem(
        "munyaka_ict_assets",
        JSON.stringify([
          { id: "a1", assetTag: "ICT-LP-01", name: "HP ProBook 450", category: "Laptops", serialNumber: "CND12345XYZ", status: "Active", location: "Computer Lab 1", assignedTo: "Jane Mwangi" },
          { id: "a2", assetTag: "ICT-PJ-01", name: "Epson EB-X41", category: "Projectors", serialNumber: "V11H843040", status: "In Maintenance", location: "Staff Room" },
          { id: "a3", assetTag: "ICT-TB-05", name: "Samsung Galaxy Tab A8", category: "Tablets", serialNumber: "RF8S123456", status: "Active", location: "Mobile Cart A" },
        ]),
      );
      localStorage.setItem("munyaka_ict_logs", JSON.stringify([]));
    });
  });

  test("Digital Hub item opens the Digital Hub view with local counts and active highlighting", async ({ page }) => {
    await gotoHashRoute(page, "/dashboard");

    const digitalHubNav = page.getByRole("link", { name: /Digital Hub/i });
    await expect(digitalHubNav).toBeVisible();
    await digitalHubNav.click();

    await expect(page).toHaveURL(/#\/digital-hub$/);
    await expect(page.getByRole("heading", { name: "Digital Hub" })).toBeVisible();

    // Local-first hydration: counts derive immediately from the seeded
    // local ICT assets (3 registered / 2 operational / 3 labs) with no
    // blocking spinner and no 404.
    await expect(page.getByText("2 Units")).toBeVisible();
    await expect(page.getByText("3 Units")).toBeVisible();
    await expect(page.getByText("3 Labs")).toBeVisible();

    // Active sidebar highlighting on the Digital Hub view.
    await expect(digitalHubNav).toHaveClass(/bg-indigo-600/);
  });

  test("ICT-only items stay out of the standard Teachers Portal while Assessments & Exams remains", async ({ page }) => {
    await gotoHashRoute(page, "/dashboard");

    // ICT-only menus are strictly scoped to the ICT Teacher Portal.
    await expect(page.getByRole("link", { name: /ICT Lab Management/i })).toHaveCount(0);
    await expect(page.getByRole("link", { name: /Lab Timetable & Schedules/i })).toHaveCount(0);

    // Assessments & Exams stays accessible to standard teachers.
    await expect(page.getByText("ASSESSMENTS & EXAMS")).toBeVisible();
    await expect(page.getByRole("link", { name: /Enter Marks/i })).toBeVisible();
  });
});
