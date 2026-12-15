import { test, expect } from '@playwright/test';

const dismissCover = async (page: import('@playwright/test').Page) => {
  await page.getByRole('button', { name: /Proceed to Portal Sign In/i }).click();
};

test('Janet Gathoni Kungu logs in with correct library teacher session role and sees Librarian Portal', async ({ page }) => {
  await page.goto('/login');
  await page.evaluate(() => localStorage.removeItem('munyaka_session'));

  await dismissCover(page);

  // Sign in as Janet Gathoni Kungu (Library Teacher)
  await page.getByLabel(/School Email Address/i).fill('janetkungu@munyaka.sc.ke');
  // Access code for staff
  await page.getByLabel(/Access Code/i).fill('MUN-7849');
  await page.getByRole('button', { name: /Sign In as Staff/i }).click();

  await page.waitForURL('**/dashboard', { timeout: 10_000 });

  // Dedicated Library Teacher Dashboard must render (not the homeroom
  // Teacher Dashboard), even though Janet may be linked to a class. The
  // green hero banner card is removed, so the overview content renders
  // directly at the top of the workspace.
  await expect(page.getByText(/LIBRARIAN DASHBOARD & WORKSTATION/i)).toHaveCount(0);
  await expect(page.getByText(/Library & Learning Resource Center/i)).toHaveCount(0);
  await expect(page.getByText(/Total Catalog Books/i)).toBeVisible();

  // Homeroom-only UI must never appear for a library teacher.
  await expect(page.getByText(/Assigned Homeroom Lock/i)).toBeHidden();
  await expect(page.getByText(/Locked Class:/i)).toBeHidden();
  await expect(page.getByRole('button', { name: /Mark Attendance \(/i })).toBeHidden();
  await expect(page.getByRole('button', { name: /Enter Exam Marks \(/i })).toBeHidden();

  // Navigate to Librarian / Library portal via the collapsible Library
  // sidebar group (librarian roles only): expand the parent, then open
  // the Inventory submenu, which deep-links to the workstation.
  const libraryParent = page.getByTestId('library-sidebar-parent');
  await expect(libraryParent).toBeVisible();
  await libraryParent.click();

  const inventorySubmenu = page.getByTestId('library-submenu-inventory');
  await expect(inventorySubmenu).toBeVisible();
  await inventorySubmenu.click();

  await page.waitForURL('**/library?tab=inventory', { timeout: 10_000 });
  expect(page.url()).toContain('/library?tab=inventory');

  // Verify the workstation opens directly on the Inventory section with
  // the librarian control buttons in the section header (no hero banner).
  await expect(page.getByText(/Librarian & Asset Portal/i)).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Register New Book/i })).toBeVisible();
  await expect(page.getByRole("button", { name: /Issue Book Loan/i })).toBeVisible();
});
