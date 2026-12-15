import { test, expect } from "@playwright/test";
import { gotoHashRoute } from "./fixtures/session";
import { installFirebaseMocks } from "./fixtures/firebase-mock";

// "Library & E-Resources" is a plain sidebar link for librarian roles
// (LIBRARY_TEACHER / LIBRARIAN, never a specific staff name) — no
// collapsible accordion and no nested sidebar submenus. Clicking it opens
// the Library & E-Resources page directly on Overview, and the page's own
// section tabs (Overview, Inventory, Circulation, Borrower Records,
// E-Resources, Reports) switch the active view. Standard Teacher and ICT
// Teacher portals must never see the librarian Library link/group.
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

test.describe("Librarian Library & E-Resources page navigation", () => {
  test.beforeEach(async ({ page }) => {
    await installFirebaseMocks(page);
    await installLibrarianSession(page);
  });

  test("sidebar link opens the Library page on Overview and page tabs switch sections", async ({ page }) => {
    await gotoHashRoute(page, "/dashboard");

    // Plain sidebar link — no accordion parent, no nested submenus.
    const sidebarLink = page.getByRole("link", { name: "Library & E-Resources", exact: true });
    await expect(sidebarLink).toBeVisible();
    await expect(page.getByTestId("library-sidebar-group")).toHaveCount(0);
    await expect(page.getByTestId("library-sidebar-parent")).toHaveCount(0);
    await expect(page.getByTestId("library-submenu-inventory")).toHaveCount(0);

    await sidebarLink.click();
    await expect(page).toHaveURL(/#\/library\?tab=overview$/);

    // Page opens directly on Overview (no hero banner card).
    await expect(page.getByText(/Librarian & Asset Portal/i)).toHaveCount(0);
    await expect(page.getByText(/Catalog Titles/i)).toBeVisible();

    // On-page section tabs are present; Overview is active.
    await expect(page.getByTestId("library-page-sections")).toBeVisible();
    await expect(page.getByTestId("library-section-overview")).toHaveAttribute("aria-pressed", "true");

    // Inventory tab → inventory section with librarian actions in header.
    await page.getByTestId("library-section-inventory").click();
    await expect(page.getByText(/Textbook Inventory/i).first()).toBeVisible();
    await expect(page.getByTestId("library-section-inventory")).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByRole("button", { name: /Register New Book/i })).toBeVisible();
    await expect(page.getByRole("button", { name: /Issue Book Loan/i })).toBeVisible();

    // Circulation tab → circulation section (Process Return opens directly
    // to active loans/returns there).
    await page.getByTestId("library-section-circulation").click();
    await expect(page.getByText(/Active Textbook Loans & Circulation/i)).toBeVisible();
    await expect(page.getByRole("button", { name: /Process Return/i })).toBeVisible();
    await expect(page.getByTestId("library-section-circulation")).toHaveAttribute("aria-pressed", "true");

    // Borrower Records tab → borrower records section.
    await page.getByTestId("library-section-borrowers").click();
    await expect(page.getByRole("heading", { name: "Borrower Records" })).toBeVisible();
    await expect(page.getByTestId("library-section-borrowers")).toHaveAttribute("aria-pressed", "true");

    // E-Resources tab → digital e-resources section.
    await page.getByTestId("library-section-eresources").click();
    await expect(page.getByText(/No digital e-resources uploaded yet/i)).toBeVisible();
    await expect(page.getByTestId("library-section-eresources")).toHaveAttribute("aria-pressed", "true");

    // Reports tab → reports section.
    await page.getByTestId("library-section-reports").click();
    await expect(page.getByRole("heading", { name: "Library Reports" })).toBeVisible();
    await expect(page.getByTestId("library-section-reports")).toHaveAttribute("aria-pressed", "true");

    // Back to Overview via the page tab.
    await page.getByTestId("library-section-overview").click();
    await expect(page.getByText(/Catalog Titles/i)).toBeVisible();
    await expect(page.getByTestId("library-section-overview")).toHaveAttribute("aria-pressed", "true");
  });

  test("Digital Hub remains in the librarian sidebar", async ({ page }) => {
    await gotoHashRoute(page, "/dashboard");
    await expect(page.getByRole("link", { name: /Digital Hub/i })).toBeVisible();
  });
});

test.describe("Library sidebar group never leaks into other portals", () => {
  test("standard Teachers Portal has no Library sidebar group/submenus", async ({ page }) => {
    await installFirebaseMocks(page);
    await installStandardTeacherSession(page);
    await gotoHashRoute(page, "/dashboard");

    await expect(page.getByTestId("library-sidebar-group")).toHaveCount(0);
    await expect(page.getByTestId("library-submenu-inventory")).toHaveCount(0);
    // Digital Hub + Assessments & Exams stay available to teachers.
    await expect(page.getByRole("link", { name: /Digital Hub/i })).toBeVisible();
    await expect(page.getByText("ASSESSMENTS & EXAMS")).toBeVisible();
  });

  test("ICT Teacher Portal has no Library sidebar group/submenus", async ({ page }) => {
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
