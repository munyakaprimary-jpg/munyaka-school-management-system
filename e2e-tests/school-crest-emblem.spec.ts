import { test, expect } from '@playwright/test';

// ── Circular School Crest Emblem Spec ───────────────────────────────────────
// The portal crest is a circular emblem: royal-blue ring with gold trim,
// curved "MUNYAKA PRIMARY AND JUNIOR SCHOOL" lettering flanked by gold
// stars, green shield with live clock, and curved "P.O. BOX 5239-30100,
// ELDORET" along the bottom arc reading upright left-to-right. A gold-nibbed
// fountain pen frames the lower-left side (nib up beside the ring, barrel
// crossing behind the ribbon) and a sharpened gold/amber pencil frames the
// lower-right side (eraser up beside the ring, graphite point crossing
// behind the ribbon), symmetrically tucked into the ribbon/laurel base.
// Two curved gold wheat/laurel branches sweep from the lower sides of the
// ring down into the ribbon ends, and the gently curved royal-blue
// "KNOWLEDGE IS POWER" motto scroll (layered highlight/shade bands, soft
// fold shading, notched swallowtail ends — no vertical box seams) sits
// directly on the bottom of the circular ring with ZERO GAP, never covering
// the shield or the postal address. It must render on the landing/login
// screen and scale crisply (280×300 aspect, no clipping) at every size.

test('landing screen shows the circular crest emblem with curved ring lettering', async ({ page }) => {
  await page.goto('/login');
  await page.evaluate(() => localStorage.removeItem('munyaka_session'));

  const crest = page.getByTestId('school-crest-clock');
  await expect(crest).toBeVisible();

  // Curved top-arc school name, motto ribbon, and bottom-arc postal address.
  await expect(crest).toContainText(/MUNYAKA PRIMARY AND JUNIOR SCHOOL/i);
  await expect(crest).toContainText(/KNOWLEDGE IS POWER/i);
  await expect(crest).toContainText(/P\.O\. BOX 5239-30100, ELDORET/i);

  // Emblem box follows the 280×300 viewBox (ring + pen/pencil + ribbon
  // below it) — the ribbon must not be letterboxed away or clipped at
  // landing size.
  const box = await crest.boundingBox();
  expect(box).not.toBeNull();
  if (box) {
    expect(Math.abs(box.width / box.height - 280 / 300)).toBeLessThan(0.03);
    expect(box.width).toBeGreaterThan(100);
  }

  // The motto ribbon sits directly below the ring (zero gap): its text
  // renders lower than the bottom-arc postal address text inside the crest,
  // and the ribbon top edge touches the ring's bottom edge — the motto text
  // top stays within the lower portion of the emblem, close under the ring.
  const mottoBox = await crest.getByText(/KNOWLEDGE IS POWER/i).boundingBox();
  const addressBox = await crest.getByText(/P\.O\. BOX 5239-30100, ELDORET/i).boundingBox();
  expect(mottoBox).not.toBeNull();
  expect(addressBox).not.toBeNull();
  if (mottoBox && addressBox && box) {
    expect(mottoBox.y).toBeGreaterThan(addressBox.y);
    // Zero-gap: the motto text begins within ~18% of the emblem height
    // below the postal address baseline (no visible gap band between the
    // ring bottom and the ribbon).
    expect(mottoBox.y - addressBox.y).toBeLessThan(box.height * 0.18);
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

  // Fountain pen (left) and sharpened pencil (right) frame the lower sides
  // of the emblem symmetrically, crossing behind the ribbon with their ends
  // emerging below it, and stay fully inside the emblem box (no clipping at
  // any size).
  await expect(crest.locator('[data-crest-pen="left"]')).toHaveCount(1);
  await expect(crest.locator('[data-crest-pencil="right"]')).toHaveCount(1);
  const penBox = await crest.locator('[data-crest-pen="left"]').boundingBox();
  const pencilBox = await crest.locator('[data-crest-pencil="right"]').boundingBox();
  expect(penBox).not.toBeNull();
  expect(pencilBox).not.toBeNull();
  if (penBox && pencilBox && box) {
    // Both instruments are substantial and span the lower-side framing zone.
    expect(penBox.height).toBeGreaterThan(box.height * 0.2);
    expect(pencilBox.height).toBeGreaterThan(box.height * 0.2);
    // Symmetric placement: pen on the left, pencil on the right, at
    // roughly mirrored horizontal positions.
    expect(penBox.x).toBeLessThan(box.x + box.width * 0.25);
    expect(pencilBox.x + pencilBox.width).toBeGreaterThan(box.x + box.width * 0.75);
    // Crossed behind the ribbon: both instruments reach into the lower
    // portion of the emblem (their ends emerge below the scroll).
    expect(penBox.y + penBox.height).toBeGreaterThan(box.y + box.height * 0.85);
    expect(pencilBox.y + pencilBox.height).toBeGreaterThan(box.y + box.height * 0.85);
    // Fully inside the emblem box — the full viewBox renders without
    // clipping at landing size.
    expect(penBox.x).toBeGreaterThanOrEqual(box.x - 1);
    expect(penBox.y + penBox.height).toBeLessThanOrEqual(box.y + box.height + 1);
    expect(pencilBox.x + pencilBox.width).toBeLessThanOrEqual(box.x + box.width + 1);
    expect(pencilBox.y + pencilBox.height).toBeLessThanOrEqual(box.y + box.height + 1);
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
  await expect(crest).toContainText(/MUNYAKA PRIMARY AND JUNIOR SCHOOL/i);
  await expect(crest).toContainText(/P\.O\. BOX 5239-30100, ELDORET/i);
});
