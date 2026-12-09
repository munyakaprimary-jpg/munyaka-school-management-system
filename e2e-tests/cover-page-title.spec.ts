import { test, expect } from '@playwright/test';

// ── Cover Page Title Spec ───────────────────────────────────────────────────
// The cover page must show the institution name exactly once (a single bold
// heading bound to the configured school name), above the EST. 1991 pill.

test('cover page shows the school name once above the EST. 1991 pill', async ({ page }) => {
  await page.goto('/login');
  await page.evaluate(() => localStorage.removeItem('munyaka_session'));

  // Single primary heading with the configured school name (fallback value).
  const heading = page.getByRole('heading', { level: 1 });
  await expect(heading).toBeVisible();
  await expect(heading).toHaveText(/Munyaka Primary & Junior School/i);

  // The name must not be duplicated anywhere else on the cover.
  await expect(page.getByText(/Munyaka Primary/i)).toHaveCount(1);

  // EST. 1991 pill sits below the title.
  await expect(page.getByText(/Est\. 1991/i)).toBeVisible();

  // Cover still leads into the portal sign-in.
  await expect(
    page.getByRole('button', { name: /Proceed to Portal Sign In/i })
  ).toBeVisible();
});
