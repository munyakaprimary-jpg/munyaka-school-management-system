import { test, expect } from '@playwright/test';

// ── Idle Auto-Logout Spec ───────────────────────────────────────────────────
// Covers the configurable idle timeout in System Settings (Security & Auth
// tab) and the inactivity tracker that logs a signed-in user out and
// returns them to the Cover page.

const dismissCover = async (page: import('@playwright/test').Page) => {
  await page.getByRole('button', { name: /Proceed to Portal Sign In/i }).click();
};

const signInAsStaff = async (page: import('@playwright/test').Page) => {
  await page.goto('/login');
  await page.evaluate(() => localStorage.removeItem('munyaka_session'));
  await dismissCover(page);
  await page.getByLabel(/School Email Address/i).fill('teacher1@munyaka.sc.ke');
  await page.getByLabel(/Access Code/i).fill('MUN-9632');
  await page.getByRole('button', { name: /Sign In as Staff/i }).click();
  await page.waitForURL('**/dashboard', { timeout: 10_000 });
};

test('idle auto-logout setting is configurable and persists on save', async ({ page }) => {
  await signInAsStaff(page);

  await page.goto('/settings');
  await page.getByRole('tab', { name: /Security & Auth/i }).click();

  // The Idle Auto-Logout control is present with the preset options.
  const timeoutSelect = page.getByLabel(/Idle Auto-Logout Timeout/i);
  await expect(timeoutSelect).toBeVisible();
  await expect(page.getByRole('option', { name: /Disabled \/ Off/i })).toHaveCount(1);
  await expect(page.getByRole('option', { name: /^5 minutes$/i })).toHaveCount(1);
  await expect(page.getByRole('option', { name: /^15 minutes$/i })).toHaveCount(1);
  await expect(page.getByRole('option', { name: /^30 minutes$/i })).toHaveCount(1);
  await expect(page.getByRole('option', { name: /^60 minutes$/i })).toHaveCount(1);

  // Pick a custom value, save, and confirm it persisted to localStorage.
  await timeoutSelect.selectOption('custom');
  await page.getByLabel(/Custom Timeout \(minutes\)/i).fill('7');
  await page.getByRole('button', { name: /Save All Changes/i }).click();

  await expect
    .poll(() => page.evaluate(() => localStorage.getItem('munyaka_idle_auto_logout_minutes')))
    .toBe('7');
  await expect
    .poll(() =>
      page.evaluate(() => {
        const raw = localStorage.getItem('munyaka_system_settings');
        return raw ? JSON.parse(raw).idleAutoLogoutMinutes : null;
      })
    )
    .toBe(7);
});

test('inactivity logs the user out and returns to the Cover page', async ({ page }) => {
  // Configure a 1-minute idle timeout before signing in.
  await page.goto('/login');
  await page.evaluate(() => {
    localStorage.removeItem('munyaka_session');
    localStorage.setItem('munyaka_idle_auto_logout_minutes', '1');
  });

  await signInAsStaff(page);

  // Stay idle past the timeout — the tracker should clear the session
  // and land back on the Cover page with an inactivity notice.
  await expect(page.getByText(/logged out due to 1 minute of inactivity/i)).toBeVisible({
    timeout: 75_000,
  });
  await expect(
    page.getByRole('button', { name: /Proceed to Portal Sign In/i })
  ).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem('munyaka_session')))
    .toBeNull();
});
