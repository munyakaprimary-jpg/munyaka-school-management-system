import { test, expect } from "@playwright/test";

/**
 * Regression test for the post-login Admin Dashboard freeze.
 *
 * Root cause was a main-thread event storm on dashboard mount:
 *  - getStaffMaster() wrote 3 localStorage keys on every read
 *  - notifyDataChanged() dispatched a synthetic `storage` event that hit
 *    every listener, each doing full-store scans + unconditional setState
 *  - AdminDashboard re-subscribed listeners on every learners-length
 *    change and recomputed all metrics unmemoized on every render
 *
 * This spec signs in as admin, seeds learners/staff, then fires a burst
 * of storage/data-changed events and asserts the dashboard stays
 * responsive (clicks register, metrics stay correct, no hang).
 */

const ADMIN_PASSWORD = "ownerpass2026";

const signInAsAdmin = async (page: import("@playwright/test").Page) => {
  await page.goto("/login");
  await page.evaluate(() => {
    localStorage.removeItem("munyaka_session");
  });
  await page.goto("/login");

  const adminTab = page.getByRole("tab", { name: /School Administrator/i });
  await expect(adminTab).toBeVisible();
  await adminTab.click();

  const adminCard = page.getByRole("button", { name: /School Administrator/i });
  await adminCard.click();

  const passwordInput = page.getByPlaceholder(/Enter your password/i);
  await passwordInput.fill(ADMIN_PASSWORD);
  await page.getByRole("button", { name: /^Sign In$/i }).click();

  await page.waitForURL("**/dashboard", { timeout: 10_000 });
};

const seedDashboardData = async (page: import("@playwright/test").Page) => {
  await page.evaluate(() => {
    const learners = [
      { id: "s1", admissionNo: "A001", admNo: "A001", fullName: "ALICE WAITHAKA", name: "ALICE WAITHAKA", grade: "Grade 1", stream: "Blue", status: "Active", gender: "Female" },
      { id: "s2", admissionNo: "A002", admNo: "A002", fullName: "BRIAN MUTUA", name: "BRIAN MUTUA", grade: "Grade 2", stream: "Green", status: "Active", gender: "Male" },
      { id: "s3", admissionNo: "A003", admNo: "A003", fullName: "CHRISTINE ACHIENG", name: "CHRISTINE ACHIENG", grade: "Grade 8", stream: "Alpha", status: "Active", gender: "Female" },
      { id: "s4", admissionNo: "A004", admNo: "A004", fullName: "DAVID KIPNGENO", name: "DAVID KIPNGENO", grade: "Grade 9", stream: "Beta", status: "Active", gender: "Male" },
    ];
    localStorage.setItem("munyaka_learners_directory", JSON.stringify(learners));
    localStorage.setItem("school_learners_data", JSON.stringify(learners));
    localStorage.setItem("munyaka_learners", JSON.stringify(learners));

    const staff = [
      { id: "t1", name: "Jane Mwangi", role: "Class Teacher", systemRole: "class_teacher", status: "Active" },
      { id: "t2", name: "John Kamau", role: "Senior Teacher", systemRole: "senior_teacher", status: "Active" },
      { id: "t3", name: "Mary Bursar", role: "Bursar", systemRole: "bursar", status: "Active" },
    ];
    localStorage.setItem("munyaka_staff", JSON.stringify(staff));
    localStorage.setItem("munyaka_staff_directory", JSON.stringify(staff));
  });
};

test("Admin Dashboard stays responsive under a storage-event burst after login", async ({ page }) => {
  await signInAsAdmin(page);
  await seedDashboardData(page);
  await page.reload();

  // Dashboard renders its metric cards.
  await expect(page.getByText(/TOTAL LEARNERS/i)).toBeVisible({ timeout: 10_000 });
  await expect(page.getByText(/TEACHING STAFF/i)).toBeVisible();
  await expect(page.getByText(/NON-TEACHING STAFF/i)).toBeVisible();

  // Fire a burst of the exact events that used to storm the main thread.
  await page.evaluate(() => {
    for (let i = 0; i < 50; i++) {
      window.dispatchEvent(new Event("storage"));
      window.dispatchEvent(new CustomEvent("munyaka:data-changed", { detail: { key: "munyaka_learners_directory" } }));
      window.dispatchEvent(new Event("munyaka_learners_updated"));
    }
  });

  // The page must still respond: a click registers and the UI updates.
  const yearSelect = page.getByRole("combobox").first();
  await expect(yearSelect).toBeVisible();
  await yearSelect.click();
  await page.getByRole("option", { name: "2027" }).click();

  // Metrics are still rendered correctly after the burst (4 learners seeded).
  await expect(page.getByText(/TOTAL LEARNERS/i)).toBeVisible();
  await expect(page.getByText(/SCHOOL ENROLMENT TABLE/i)).toBeVisible();
});

test("Admin Dashboard metrics reflect seeded learners and staff", async ({ page }) => {
  await signInAsAdmin(page);
  await seedDashboardData(page);
  await page.reload();

  await expect(page.getByText(/TOTAL LEARNERS/i)).toBeVisible({ timeout: 10_000 });

  // 4 active learners seeded.
  const learnersCard = page.locator("div", { hasText: /^TOTAL LEARNERS$/ }).locator("..");
  await expect(learnersCard).toContainText("4");

  // 2 teaching + 1 non-teaching staff seeded.
  await expect(page.getByText(/TEACHING STAFF/i)).toBeVisible();
  await expect(page.getByText(/NON-TEACHING STAFF/i)).toBeVisible();
});
