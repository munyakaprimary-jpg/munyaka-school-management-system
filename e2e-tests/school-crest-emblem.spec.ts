import { test, expect } from '@playwright/test';

// ── Circular School Crest Emblem Spec ───────────────────────────────────────
// The portal crest is a circular emblem: widened royal-blue ring with gold
// trim, curved "MUNYAKA PRIMARY & JUNIOR SCHOOL" lettering flanked by gold
// stars, green shield with live clock, and curved "P.O. BOX 5239-30100,
// ELDORET" along the bottom arc reading upright left-to-right. Two curved
// gold wheat/laurel branches — fuller plumper overlapping grain kernels and
// laurel leaves in paired clusters along stronger stems, tapering toward
// the upper tips — sweep from the lower sides of the ring down into the
// ribbon ends, and the cohesive royal-blue "KNOWLEDGE IS POWER" motto scroll
// (single body, soft fold shading, notched swallowtail ends — no vertical
// box seams) hangs BELOW the ring, connected with no gap and never covering
// the shield or the postal address. It must render on the landing/login
// screen and scale crisply (260×292 aspect, no clipping) at every size.

test('landing screen shows the circular crest emblem with curved ring lettering', async ({ page }) => {
  await page.goto('/login');
  await page.evaluate(() => localStorage.removeItem('munyaka_session'));

  const crest = page.getByTestId('school-crest-clock');
  await expect(crest).toBeVisible();

  // Curved top-arc school name, motto ribbon, and bottom-arc postal address.
  await expect(crest).toContainText(/MUNYAKA PRIMARY & JUNIOR SCHOOL/i);
  await expect(crest).toContainText(/KNOWLEDGE IS POWER/i);
  await expect(crest).toContainText(/P\.O\. BOX 5239-30100, ELDORET/i);

  // Emblem box follows the 260×292 viewBox (ring + laurel branches + ribbon
  // below it) — the ribbon must not be letterboxed away or clipped at
  // landing size.
  const box = await crest.boundingBox();
  expect(box).not.toBeNull();
  if (box) {
    expect(Math.abs(box.width / box.height - 260 / 292)).toBeLessThan(0.03);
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

  // Symmetric gold wheat/laurel branches connect the ring to the ribbon
  // ends, each carrying fuller paired grain/laurel clusters (11 kernels /
  // leaves per branch: terminal tip + 5 overlapping pairs) instead of a
  // thin twig — lush enough to read at landing size.
  await expect(crest.locator('[data-laurel-branch="left"]')).toHaveCount(1);
  await expect(crest.locator('[data-laurel-branch="right"]')).toHaveCount(1);
  const leftBranchBox = await crest.locator('[data-laurel-branch="left"]').boundingBox();
  const rightBranchBox = await crest.locator('[data-laurel-branch="right"]').boundingBox();
  expect(leftBranchBox).not.toBeNull();
  expect(rightBranchBox).not.toBeNull();
  if (leftBranchBox && rightBranchBox && box) {
    // Clusters are substantial (not a hairline twig) and stay inside the
    // emblem box — no clipping at the viewBox edges.
    expect(leftBranchBox.width).toBeGreaterThan(box.width * 0.08);
    expect(leftBranchBox.height).toBeGreaterThan(box.height * 0.15);
    expect(leftBranchBox.x).toBeGreaterThanOrEqual(box.x - 1);
    expect(rightBranchBox.x + rightBranchBox.width).toBeLessThanOrEqual(box.x + box.width + 1);
  }

  // The motto sits centred inside the ribbon with comfortable margin: its
  // rendered box stays well within the crest box (never touching the edges).
  if (box && mottoBox) {
    expect(mottoBox.x).toBeGreaterThan(box.x + box.width * 0.12);
    expect(mottoBox.x + mottoBox.width).toBeLessThan(box.x + box.width * 0.88);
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
