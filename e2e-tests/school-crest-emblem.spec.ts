import { test, expect } from '@playwright/test';

// ── Circular School Crest Emblem Spec ───────────────────────────────────────
// The portal crest is a circular emblem: widened royal-blue ring with gold
// trim, curved "MUNYAKA PRIMARY & JUNIOR SCHOOL" lettering flanked by gold
// stars, green shield with live clock (lower shield unobstructed — no motto
// ribbon), and curved "P.O. BOX 5239-30100, ELDORET" along the lower arc,
// reading upright left-to-right. It must render on the landing/login screen
// and scale crisply (square aspect, no clipping) at every size.

test('landing screen shows the circular crest emblem with curved ring lettering', async ({ page }) => {
  await page.goto('/login');
  await page.evaluate(() => localStorage.removeItem('munyaka_session'));

  const crest = page.getByTestId('school-crest-clock');
  await expect(crest).toBeVisible();

  // Curved top-arc school name and bottom-arc postal address; the motto
  // ribbon has been removed, so the crest carries no motto text at all.
  await expect(crest).toContainText(/MUNYAKA PRIMARY & JUNIOR SCHOOL/i);
  await expect(crest).toContainText(/P\.O\. BOX 5239-30100, ELDORET/i);
  await expect(crest).not.toContainText(/KNOWLEDGE IS POWER/i);

  // Square emblem box (240×240 viewBox) — no clipping at landing size.
  const box = await crest.boundingBox();
  expect(box).not.toBeNull();
  if (box) {
    expect(Math.abs(box.width - box.height)).toBeLessThan(4);
    expect(box.width).toBeGreaterThan(100);
  }
});

test('sign-in screen header shows the circular crest emblem', async ({ page }) => {
  await page.goto('/login');
  await page.evaluate(() => localStorage.removeItem('munyaka_session'));

  await page.getByRole('button', { name: /Proceed to Portal Sign In/i }).click();

  const crest = page.getByTestId('school-crest-clock');
  await expect(crest).toBeVisible();
  await expect(crest).toContainText(/MUNYAKA PRIMARY & JUNIOR SCHOOL/i);
  await expect(crest).toContainText(/P\.O\. BOX 5239-30100, ELDORET/i);
});
