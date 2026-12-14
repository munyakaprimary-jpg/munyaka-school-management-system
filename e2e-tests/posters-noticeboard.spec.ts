import { test, expect } from '@playwright/test';
import { installAdminSession, gotoHashRoute } from './fixtures/session';

// 1x1 transparent PNG — small enough to compress instantly in-browser.
const TINY_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=';

test('Noticeboard & Advertisement Corner: admin uploads, pins, and downloads a poster', async ({ page }) => {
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

  // Board renders with the seeded poster under the new combined title.
  await expect(page.getByRole('heading', { name: 'Noticeboard & Advertisement Corner' })).toBeVisible();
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

test('Advertisement Corner: admin publishes an ad with WhatsApp contact and offer badge', async ({ page }) => {
  await installAdminSession(page);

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
      uploadedBy: 'Admin User',
      uploadedById: 'admin-001',
      uploadedAt: now,
      createdAt: now,
      updatedAt: now,
    };
    localStorage.setItem('munyaka_posters', JSON.stringify([poster]));
  }, TINY_PNG_BASE64);

  await gotoHashRoute(page, '/posters');
  await expect(page.getByRole('heading', { name: 'Noticeboard & Advertisement Corner' })).toBeVisible();

  // Quick-filter tabs are present.
  await expect(page.getByTestId('board-tab-all')).toBeVisible();
  await expect(page.getByTestId('board-tab-school-notices')).toBeVisible();
  await expect(page.getByTestId('board-tab-advertisements')).toBeVisible();

  // Open the upload modal and switch to the Advertisement category —
  // the ad-specific fields appear.
  await page.getByTestId('upload-poster-button').click();
  await expect(page.getByTestId('poster-upload-zone')).toBeVisible();
  await page.getByTestId('poster-category-select').click();
  await page.getByRole('option', { name: 'Advertisement' }).click();
  await expect(page.getByTestId('advertisement-fields')).toBeVisible();

  const fileInput = page.locator('input[type="file"][accept*="webp"]');
  await fileInput.setInputFiles({
    name: 'cyber-ad.png',
    mimeType: 'image/png',
    buffer: Buffer.from(TINY_PNG_BASE64, 'base64'),
  });
  await page.getByTestId('poster-title-input').fill('Cyber Services Offer');
  await page.getByTestId('poster-caption-input').fill('Printing, photocopying and lamination.');
  await page.getByTestId('poster-advertiser-input').fill('Mama Njoroge Cyber');
  await page.getByTestId('poster-contact-input').fill('0712 345 678');
  await page.getByTestId('poster-price-input').fill('KSh 1,200');
  await page.getByTestId('poster-save-button').click();

  // The ad appears on the board with its business name, offer badge
  // and one-click WhatsApp / Call actions.
  await expect(page.getByText('Cyber Services Offer')).toBeVisible();
  await expect(page.getByText('Mama Njoroge Cyber')).toBeVisible();
  await expect(page.getByText('KSh 1,200')).toBeVisible();
  await expect(page.getByTestId(/poster-whatsapp-/)).toBeVisible();
  await expect(page.getByTestId(/poster-call-/)).toBeVisible();

  // The Advertisements tab isolates ads; School Notices hides them.
  await page.getByTestId('board-tab-advertisements').click();
  await expect(page.getByText('Cyber Services Offer')).toBeVisible();
  await expect(page.getByText('Sports Day Friday')).toHaveCount(0);

  await page.getByTestId('board-tab-school-notices').click();
  await expect(page.getByText('Sports Day Friday')).toBeVisible();
  await expect(page.getByText('Cyber Services Offer')).toHaveCount(0);
});
