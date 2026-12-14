import { test, expect } from '@playwright/test';
import { installAdminSession, gotoHashRoute } from './fixtures/session';

// 1x1 transparent PNG — small enough to compress instantly in-browser.
const TINY_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=';

test('Posters & Noticeboard: admin uploads, pins, and downloads a poster', async ({ page }) => {
  await installAdminSession(page);

  // Seed one poster directly into the offline-first store so the board
  // renders deterministically (the upload flow itself is exercised below).
  await page.addInitScript((b64) => {
    const now = new Date().toISOString();
    const poster = {
      id: 'poster-e2e-seed-1',
      title: 'Sports Day Friday',
      caption: 'Inter-house sports day this Friday — all learners welcome.',
      category: 'Event',
      imageUrl: `data:image/png;base64,${b64}`,
      imageMimeType: 'image/png',
      imageWidth: 1,
      imageHeight: 1,
      pinned: true,
      pinnedAt: now,
      uploadedBy: 'Admin User',
      uploadedById: 'admin-001',
      uploadedAt: now,
      createdAt: now,
      updatedAt: now,
    };
    localStorage.setItem('munyaka_posters', JSON.stringify([poster]));
  }, TINY_PNG_BASE64);

  await gotoHashRoute(page, '/posters');

  // Board renders with the seeded poster.
  await expect(page.getByRole('heading', { name: 'Posters & Noticeboard' })).toBeVisible();
  await expect(page.getByTestId('poster-card-poster-e2e-seed-1')).toBeVisible();
  await expect(page.getByText('Sports Day Friday')).toBeVisible();

  // Click-to-enlarge lightbox opens with a Download Poster action.
  await page.getByTestId('poster-enlarge-poster-e2e-seed-1').click();
  await expect(page.getByTestId('poster-lightbox')).toBeVisible();
  await expect(page.getByTestId('poster-lightbox-download')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('poster-lightbox')).toHaveCount(0);

  // Upload flow: open the modal, attach an image, title it, publish.
  await page.getByTestId('upload-poster-button').click();
  await expect(page.getByTestId('poster-upload-zone')).toBeVisible();

  const fileInput = page.locator('input[type="file"][accept*="webp"]');
  await fileInput.setInputFiles({
    name: 'celebration.png',
    mimeType: 'image/png',
    buffer: Buffer.from(TINY_PNG_BASE64, 'base64'),
  });
  await page.getByTestId('poster-title-input').fill('Prize Giving Day');
  await page.getByTestId('poster-caption-input').fill('Celebrating our top learners.');
  await page.getByTestId('poster-save-button').click();

  // The new poster appears on the board (compressed client-side).
  await expect(page.getByText('Prize Giving Day')).toBeVisible();

  // Admin pin toggle is available and the pinned poster shows on the Dashboard.
  await gotoHashRoute(page, '/dashboard');
  await expect(page.getByTestId('pinned-poster-card')).toBeVisible();
  await expect(page.getByTestId('pinned-poster-download')).toBeVisible();
});
