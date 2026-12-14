import { test, expect } from '@playwright/test';

// ── Cover Page Title Spec ───────────────────────────────────────────────────
// The cover page must show the institution name exactly once as a visible
// heading (a single bold heading bound to the configured school name), above
// the EST. 1991 pill. The circular crest also carries the school name as
// curved SVG ring lettering — that is part of the emblem artwork, not a
// duplicated heading, so it is asserted separately via the crest test id.

test('cover page shows the school name once above the EST. 1991 pill', async ({ page }) => {
  await page.goto('/login');
  await page.evaluate(() => localStorage.removeItem('munyaka_session'));

  // Single primary heading with the configured school name (fallback value).
  const heading = page.getByRole('heading', { level: 1 });
  await expect(heading).toBeVisible();
  await expect(heading).toHaveText(/Munyaka Primary & Junior School/i);

  // The visible heading must not be duplicated anywhere else on the cover
  // (the crest's curved SVG ring text is excluded — it lives inside the
  // crest element, not in the page copy).
  await expect(
    page.locator('body').filter({ hasNot: page.getByTestId('school-crest-clock') }).getByText(/Munyaka Primary/i),
  ).toHaveCount(1);

  // Circular crest emblem with curved ring lettering is present.
  const crest = page.getByTestId('school-crest-clock');
  await expect(crest).toBeVisible();
  await expect(crest).toContainText(/MUNYAKA PRIMARY & JUNIOR SCHOOL/i);
  await expect(crest).toContainText(/P\.O\. BOX 5239-30100, ELDORET/i);
  // The motto ribbon was removed from the crest — no motto text inside it.
  await expect(crest).not.toContainText(/KNOWLEDGE IS POWER/i);

  // EST. 1991 pill sits below the title.
  await expect(page.getByText(/Est\. 1991/i)).toBeVisible();

  // Cover still leads into the portal sign-in.
  await expect(
    page.getByRole('button', { name: /Proceed to Portal Sign In/i })
  ).toBeVisible();
});
