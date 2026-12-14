import { test, expect } from '@playwright/test';

// ── Circular School Crest Emblem Spec ───────────────────────────────────────
// The portal crest is a circular emblem: widened royal-blue ring with gold
// trim, curved "MUNYAKA PRIMARY & JUNIOR SCHOOL" lettering flanked by gold
// stars, green shield with live clock, and curved "P.O. BOX 5239-30100,
// ELDORET" along the bottom arc reading upright left-to-right. The
// royal-blue "KNOWLEDGE IS POWER" motto ribbon hangs BELOW the bottom of
// the circular ring (never covering the shield) with notched/folded ends.
// It must render on the landing/login screen and scale crisply (240×282
// aspect, no clipping) at every size.

test('landing screen shows the circular crest emblem with curved ring lettering', async ({ page }) => {
  await page.goto('/login');
  await page.evaluate(() => localStorage.removeItem('munyaka_session'));

  const crest = page.getByTestId('school-crest-clock');
  await expect(crest).toBeVisible();

  // Curved top-arc school name, motto ribbon, and bottom-arc postal address.
  await expect(crest).toContainText(/MUNYAKA PRIMARY & JUNIOR SCHOOL/i);
  await expect(crest).toContainText(/KNOWLEDGE IS POWER/i);
  await expect(crest).toContainText(/P\.O\. BOX 5239-30100, ELDORET/i);

  // Emblem box follows the 240×282 viewBox (ring + ribbon below it) — the
  // ribbon must not be letterboxed away or clipped at landing size.
  const box = await crest.boundingBox();
  expect(box).not.toBeNull();
  if (box) {
    expect(Math.abs(box.width / box.height - 240 / 282)).toBeLessThan(0.03);
    expect(box.width).toBeGreaterThan(100);
  }

  // The motto ribbon sits below the ring: its text renders lower than the
  // bottom-arc postal address text inside the crest.
  const mottoBox = await crest.getByText(/KNOWLEDGE IS POWER/i).boundingBox();
  const addressBox = await crest.getByText(/P\.O\. BOX 5239-30100, ELDORET/i).boundingBox();
  expect(mottoBox).not.toBeNull();
  expect(addressBox).not.toBeNull();
  if (mottoBox && addressBox) {
    expect(mottoBox.y).toBeGreaterThan(addressBox.y);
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
