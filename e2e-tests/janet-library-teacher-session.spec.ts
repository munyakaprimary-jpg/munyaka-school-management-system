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

  // Navigate to the Library & E-Resources page via the plain sidebar
  // link (librarian roles only): it opens the page directly on Overview,
  // with sections switched by the page's own tabs (no sidebar accordion).
  const libraryLink = page.getByRole('link', { name: 'Library & E-Resources', exact: true });
  await expect(libraryLink).toBeVisible();
  await expect(page.getByTestId('library-sidebar-group')).toHaveCount(0);
  await libraryLink.click();

  await page.waitForURL('**/library?tab=overview', { timeout: 10_000 });
  expect(page.url()).toContain('/library?tab=overview');

  // Page opens on Overview with on-page section tabs (no hero banner).
  await expect(page.getByText(/Librarian & Asset Portal/i)).toHaveCount(0);
  await expect(page.getByTestId('library-section-overview')).toHaveAttribute('aria-pressed', 'true');

  // Switch to Inventory via the on-page section tab; librarian control
  // buttons live in the section header.
  await page.getByTestId('library-section-inventory').click();
  await expect(page.getByTestId('library-section-inventory')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole("button", { name: /Register New Book/i })).toBeVisible();
  await expect(page.getByRole("button", { name: /Issue Book Loan/i })).toBeVisible();
});
