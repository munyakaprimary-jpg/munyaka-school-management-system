import { test, expect } from "@playwright/test";
import { gotoHashRoute } from "./fixtures/session";
import { installFirebaseMocks } from "./fixtures/firebase-mock";

// The "ICT Lab Management" sidebar item is ICT-portal-only, so this spec
// signs in as an ICT teacher (not admin) — mirroring the session shape
// used by the ICT teacher login flow.
async function installIctTeacherSession(page: any) {
  await page.addInitScript(() => {
    const now = Date.now();
    const stamped = {
      role: "ict_teacher",
      email: "ict@munyaka.edu",
      name: "ICT Teacher",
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

test.describe("ICT Lab Management sidebar item (ICT portal only)", () => {
  test.beforeEach(async ({ page }) => {
    await installFirebaseMocks(page);
    await installIctTeacherSession(page);
    // Seed ICT assets locally — the view must hydrate from localStorage
    // instantly (zero spinner, zero extra Firestore reads).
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

  test("sidebar item opens ICT Lab Management directly with all controls and local counts", async ({ page }) => {
    await gotoHashRoute(page, "/dashboard");

    const labNav = page.getByRole("link", { name: /ICT Lab Management/i });
    await expect(labNav).toBeVisible();
    await labNav.click();

    await expect(page).toHaveURL(/#\/ict-lab$/);
    await expect(page.getByRole("heading", { name: "ICT Lab Management" })).toBeVisible();

    // All controls from the screenshot are present.
    await expect(page.getByRole("button", { name: /Add New Asset/i })).toBeVisible();
    await expect(page.getByRole("tab", { name: /Asset Inventory/i })).toBeVisible();
    await expect(page.getByRole("tab", { name: /Issues & Returns/i })).toBeVisible();

    // Summary cards render immediately from local data (3 total / 2 operational / 1 repair / 1 assigned).
    await expect(page.getByText("Total Devices")).toBeVisible();
    await expect(page.getByText("Operational")).toBeVisible();
    await expect(page.getByText("Needs Repair")).toBeVisible();
    await expect(page.getByText("Assigned")).toBeVisible();
    await expect(page.getByText("HP ProBook 450")).toBeVisible();

    // Active sidebar highlighting on the ICT Lab Management view.
    await expect(labNav).toHaveClass(/bg-indigo-600/);
  });

  test("Lab Timetable & Schedules item remains in the ICT portal sidebar", async ({ page }) => {
    await gotoHashRoute(page, "/dashboard");

    const timetableNav = page.getByRole("link", { name: /Lab Timetable & Schedules/i });
    await expect(timetableNav).toBeVisible();
    await timetableNav.click();

    await expect(page).toHaveURL(/#\/lab-timetable$/);
    await expect(page.getByRole("heading", { name: "Lab Timetable & Schedules" })).toBeVisible();
    await expect(timetableNav).toHaveClass(/bg-indigo-600/);
  });
});
