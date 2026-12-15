import { test, expect } from "@playwright/test";
import { installAdminSession, gotoHashRoute } from "./fixtures/session";
import { installFirebaseMocks } from "./fixtures/firebase-mock";

test.describe("Lab Timetable & Schedules (dedicated ICT view)", () => {
  test.beforeEach(async ({ page }) => {
    await installFirebaseMocks(page);
    await installAdminSession(page);
    // Seed a dedicated lab slot locally — the view must hydrate from
    // localStorage instantly, with no cloud reads.
    await page.addInitScript(() => {
      localStorage.setItem(
        "munyaka_ict_lab_schedule",
        JSON.stringify([
          {
            id: "lab-seed-1",
            day: "Monday",
            time: "09:00 - 09:40",
            classLabel: "Grade 4 Green",
            topic: "Typing Basics",
            createdAt: new Date().toISOString(),
          },
        ]),
      );
    });
  });

  test("sidebar menu item opens the dedicated lab view with all controls", async ({ page }) => {
    await gotoHashRoute(page, "/dashboard");

    // Dedicated sidebar menu item with calendar icon (admin menu carries it
    // right after "ICT Lab & Devices").
    const labNav = page.getByRole("link", { name: /Lab Timetable & Schedules/i });
    await expect(labNav).toBeVisible();
    await labNav.click();

    // Dedicated view — NOT the general Class Timetable grid.
    await expect(page).toHaveURL(/#\/lab-timetable$/);
    await expect(page.getByRole("heading", { name: "Lab Timetable & Schedules" })).toBeVisible();
    await expect(page.getByText("Weekly ICT Lab Schedule")).toHaveCount(0);

    // All four controls from the dashboard section are present.
    await expect(page.getByRole("button", { name: /Add Lab Slot/i }).first()).toBeVisible();
    await expect(page.getByRole("button", { name: /Open Full Schedule/i })).toBeVisible();
    await expect(page.getByText("Grade 4 Green")).toBeVisible();
    await expect(page.getByText("Typing Basics")).toBeVisible();

    // Active sidebar highlighting on the dedicated view.
    await expect(labNav).toHaveClass(/bg-indigo-600/);
  });

  test("quick-add form saves a slot locally and lists it immediately", async ({ page }) => {
    await gotoHashRoute(page, "/lab-timetable");

    await page.getByRole("button", { name: /Add Lab Slot/i }).first().click();
    await page.locator("#ict-lab-slot-time").fill("10:00 - 10:40");
    await page.locator("#ict-lab-slot-class").fill("Grade 5 Blue");
    await page.locator("#ict-lab-slot-topic").fill("Coding Basics");
    await page.getByRole("button", { name: /Save Lab Slot/i }).click();

    await expect(page.getByText("Grade 5 Blue")).toBeVisible();
    await expect(page.getByText("Coding Basics")).toBeVisible();
  });

  test("Open Full Schedule opens the weekly lab schedule view", async ({ page }) => {
    await gotoHashRoute(page, "/lab-timetable");

    await page.getByRole("button", { name: /Open Full Schedule/i }).click();

    await expect(page).toHaveURL(/#\/timetable\?view=ict-lab$/);
    await expect(page.getByRole("heading", { name: "ICT Lab Timetable & Schedules" })).toBeVisible();
    await expect(page.getByText("Weekly ICT Lab Schedule")).toBeVisible();

    // The lab sidebar item stays highlighted on the full-schedule view.
    const labNav = page.getByRole("link", { name: /Lab Timetable & Schedules/i });
    await expect(labNav).toHaveClass(/bg-indigo-600/);
  });
});
