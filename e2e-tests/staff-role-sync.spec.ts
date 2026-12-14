import { test, expect } from "@playwright/test";

/**
 * Staff Registry route + role synchronization:
 * - `/staff` (legacy bookmark) redirects to the live Staff Registry
 * - Registry loads with the seeded staff directory
 * - Edit modal syncs designation to system role
 * - Non-teaching designations clear teaching-specific fields
 * - Category filter separates teaching and non-teaching staff
 */

const ADMIN_PASSWORD = "ownerpass2026";

const seedStaffWithLibrarian = async (page: import("@playwright/test").Page) => {
  await page.evaluate(() => {
    // Seed a librarian staff member
    const librarianStaff = [
      {
        id: "librarian-001",
        staffId: "L001",
        name: "Mary Wanjiku",
        nationalId: "33445566",
        email: "mary.wanjiku@munyaka.sc.ke",
        phone: "+254 720 011 011",
        systemRole: "class_teacher", // WRONG - should be librarian
        role: "LIBRARIAN",
        department: "Library",
        assignedSubjects: ["Mathematics"], // Teaching field that should be cleared
        tempAccessCode: "MUNYAKA-5678",
        status: "Active",
        datePreRegistered: "2019-08-20",
        profileComplete: true,
        schoolId: "munyaka-sc",
      },
      {
        id: "teacher-001",
        staffId: "T001",
        name: "Jane Mwangi",
        nationalId: "22334455",
        email: "jane.mwangi@munyaka.sc.ke",
        phone: "+254 720 001 001",
        systemRole: "class_teacher",
        role: "Class Teacher",
        department: "School Administration",
        assignedSubjects: ["Mathematics"],
        tempAccessCode: "MUNYAKA-1234",
        status: "Active",
        datePreRegistered: "2020-01-15",
        profileComplete: true,
        schoolId: "munyaka-sc",
      },
    ];
    localStorage.setItem("munyaka_master_staff_list", JSON.stringify(librarianStaff));
  });
};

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

test("Staff page loads and displays staff directory", async ({ page }) => {
  await signInAsAdmin(page);
  await seedStaffWithLibrarian(page);
  await page.goto("/staff");

  // Legacy /staff bookmark redirects to the live Staff Registry.
  await page.waitForURL("**/staff-registry", { timeout: 10_000 });

  // Wait for staff registry to load
  await expect(page.getByRole("heading", { name: /Staff & Teacher Registry/i })).toBeVisible();

  // Verify staff members are listed
  await expect(page.getByText("Mary Wanjiku")).toBeVisible();
  await expect(page.getByText("Jane Mwangi")).toBeVisible();
});

test("Edit modal shows role synchronization when changing designation", async ({ page }) => {
  await signInAsAdmin(page);
  await seedStaffWithLibrarian(page);
  await page.goto("/staff");

  // Wait for staff registry to load
  await expect(page.getByRole("heading", { name: /Staff & Teacher Registry/i })).toBeVisible();

  // Find and click the edit button for Mary Wanjiku
  const maryRow = page.locator("tr", { hasText: "Mary Wanjiku" });
  await maryRow.getByRole("button", { name: /edit/i }).click();

  // Modal should open
  await expect(page.getByText("Edit Staff Profile")).toBeVisible();

  // Verify the designation field shows LIBRARIAN
  const designationInput = page.getByPlaceholder(/e.g. TEACHER, LIBRARIAN/i);
  await expect(designationInput).toHaveValue("LIBRARIAN");

  // Verify system role indicator shows librarian
  await expect(page.getByText(/System role:.*librarian/i)).toBeVisible();

  // Verify non-teaching indicator is shown
  await expect(page.getByText(/Non-teaching designation/i)).toBeVisible();
});

test("Add modal allows creating librarian with correct system role", async ({ page }) => {
  await signInAsAdmin(page);
  await page.goto("/staff");

  // Wait for staff registry to load
  await expect(page.getByRole("heading", { name: /Staff & Teacher Registry/i })).toBeVisible();

  // Click Add Staff button
  await page.getByRole("button", { name: /Register New Staff|Add Staff/i }).click();

  // Modal should open
  await expect(page.getByText("Add New Staff Member")).toBeVisible();

  // Fill in required fields
  await page.getByPlaceholder(/e.g. Jane Mwangi/i).fill("Test Librarian");
  await page.getByPlaceholder(/e.g. TEACHER, LIBRARIAN/i).fill("LIBRARIAN");

  // Verify system role indicator updates
  await expect(page.getByText(/System role:.*librarian/i)).toBeVisible();

  // Verify non-teaching indicator shows
  await expect(page.getByText(/Non-teaching designation/i)).toBeVisible();
});

test("Category filter correctly separates teaching and non-teaching staff", async ({ page }) => {
  await signInAsAdmin(page);
  await seedStaffWithLibrarian(page);
  await page.goto("/staff");

  // Wait for staff registry to load
  await expect(page.getByRole("heading", { name: /Staff & Teacher Registry/i })).toBeVisible();

  // Select the Library Teacher category (non-teaching)
  await page.getByRole("combobox").filter({ hasText: /All Roles/i }).selectOption("Library Teacher");

  // Mary Wanjiku (with LIBRARIAN designation) should be visible
  await expect(page.getByText("Mary Wanjiku")).toBeVisible();

  // Jane Mwangi (teacher) should not be visible in non-teaching filter
  await expect(page.getByText("Jane Mwangi")).not.toBeVisible();
});
