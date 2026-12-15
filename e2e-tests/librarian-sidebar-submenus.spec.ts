import { test, expect } from "@playwright/test";
import { gotoHashRoute } from "./fixtures/session";
import { installFirebaseMocks } from "./fixtures/firebase-mock";

// The collapsible "Library & E-Resources" sidebar group is librarian-only
// (LIBRARY_TEACHER / LIBRARIAN roles, never a specific staff name). Its six
// submenus — Overview, Inventory, Circulation, Borrower Records,
// E-Resources, Reports — deep-link to the Library Workstation / Librarian
// Dashboard with a ?tab= param that activates the matching section and
// highlights the active submenu. Standard Teacher and ICT Teacher portals
// must never see the group.
async function installLibrarianSession(page: any) {
  await page.addInitScript(() => {
    const now = Date.now();
    const stamped = {
      role: "library_teacher",
      email: "librarian@munyaka.edu",
      name: "Library Teacher",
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

test.describe("Librarian collapsible Library sidebar submenus", () => {
  test.beforeEach(async ({ page }) => {
    await installFirebaseMocks(page);
    await installLibrarianSession(page);
  });

  test("parent toggles the six submenus and each submenu activates its workstation section", async ({ page }) => {
    await gotoHashRoute(page, "/dashboard");

    const parent = page.getByTestId("library-sidebar-parent");
    await expect(parent).toBeVisible();
    await expect(parent).toHaveAttribute("aria-expanded", "true");

    // All six exact submenus are visible by default.
    for (const label of ["Overview", "Inventory", "Circulation", "Borrower Records", "E-Resources", "Reports"]) {
      await expect(page.getByRole("link", { name: label, exact: true })).toBeVisible();
    }

    // Collapsing the parent hides the submenus; expanding restores them.
    await parent.click();
    await expect(parent).toHaveAttribute("aria-expanded", "false");
    await expect(page.getByTestId("library-submenu-inventory")).toHaveCount(0);
    await parent.click();
    await expect(parent).toHaveAttribute("aria-expanded", "true");
    await expect(page.getByTestId("library-submenu-inventory")).toBeVisible();

    // Inventory submenu → workstation inventory section, highlighted.
    await page.getByTestId("library-submenu-inventory").click();
    await expect(page).toHaveURL(/#\/library\?tab=inventory$/);
    await expect(page.getByText(/Textbook Inventory/i).first()).toBeVisible();
    await expect(page.getByTestId("library-submenu-inventory")).toHaveClass(/bg-indigo-600/);

    // Circulation submenu → workstation circulation section (Process Return
    // opens directly to active loans/returns there).
    await page.getByTestId("library-submenu-circulation").click();
    await expect(page).toHaveURL(/#\/library\?tab=circulation$/);
    await expect(page.getByText(/Active Textbook Loans & Circulation/i)).toBeVisible();
    await expect(page.getByRole("button", { name: /Process Return/i })).toBeVisible();
    await expect(page.getByTestId("library-submenu-circulation")).toHaveClass(/bg-indigo-600/);

    // Borrower Records submenu → borrower records section.
    await page.getByTestId("library-submenu-borrowers").click();
    await expect(page).toHaveURL(/#\/library\?tab=borrowers$/);
    await expect(page.getByRole("heading", { name: "Borrower Records" })).toBeVisible();
    await expect(page.getByTestId("library-submenu-borrowers")).toHaveClass(/bg-indigo-600/);

    // E-Resources submenu → digital e-resources section.
    await page.getByTestId("library-submenu-eresources").click();
    await expect(page).toHaveURL(/#\/library\?tab=eresources$/);
    await expect(page.getByText(/No digital e-resources uploaded yet/i)).toBeVisible();
    await expect(page.getByTestId("library-submenu-eresources")).toHaveClass(/bg-indigo-600/);

    // Reports submenu → reports section.
    await page.getByTestId("library-submenu-reports").click();
    await expect(page).toHaveURL(/#\/library\?tab=reports$/);
    await expect(page.getByRole("heading", { name: "Library Reports" })).toBeVisible();
    await expect(page.getByTestId("library-submenu-reports")).toHaveClass(/bg-indigo-600/);

    // Overview submenu → Librarian Dashboard overview section, rendered
    // directly at the top of the workspace (no hero banner card).
    await page.getByTestId("library-submenu-overview").click();
    await expect(page).toHaveURL(/#\/dashboard\?tab=overview$/);
    await expect(page.getByText(/LIBRARIAN DASHBOARD & WORKSTATION/i)).toHaveCount(0);
    await expect(page.getByText(/Library & Learning Resource Center/i)).toHaveCount(0);
    await expect(page.getByText(/Total Catalog Books/i)).toBeVisible();
    await expect(page.getByTestId("library-submenu-overview")).toHaveClass(/bg-indigo-600/);
  });

  test("Digital Hub remains in the librarian sidebar", async ({ page }) => {
    await gotoHashRoute(page, "/dashboard");
    await expect(page.getByRole("link", { name: /Digital Hub/i })).toBeVisible();
  });
});

test.describe("Library sidebar group never leaks into other portals", () => {
  test("standard Teachers Portal has no collapsible Library group", async ({ page }) => {
    await installFirebaseMocks(page);
    await installStandardTeacherSession(page);
    await gotoHashRoute(page, "/dashboard");

    await expect(page.getByTestId("library-sidebar-group")).toHaveCount(0);
    await expect(page.getByTestId("library-submenu-inventory")).toHaveCount(0);
    // Digital Hub + Assessments & Exams stay available to teachers.
    await expect(page.getByRole("link", { name: /Digital Hub/i })).toBeVisible();
    await expect(page.getByText("ASSESSMENTS & EXAMS")).toBeVisible();
  });

  test("ICT Teacher Portal has no collapsible Library group", async ({ page }) => {
    await installFirebaseMocks(page);
    await installIctTeacherSession(page);
    await gotoHashRoute(page, "/dashboard");

    await expect(page.getByTestId("library-sidebar-group")).toHaveCount(0);
    await expect(page.getByTestId("library-submenu-inventory")).toHaveCount(0);
    // ICT-only items + Digital Hub stay scoped to the ICT portal.
    await expect(page.getByRole("link", { name: /ICT Lab Management/i })).toBeVisible();
    await expect(page.getByRole("link", { name: /Lab Timetable & Schedules/i })).toBeVisible();
    await expect(page.getByRole("link", { name: /Digital Hub/i })).toBeVisible();
    await expect(page.getByRole("link", { name: /Tools & Inventory/i })).toHaveCount(0);
  });
});
