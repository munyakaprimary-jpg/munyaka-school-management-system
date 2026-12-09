import { test, expect } from '@playwright/test';

// ── Login Live Digital Clock Spec ───────────────────────────────────────────
// The login / role-selection page shows a live Nairobi (EAT) clock badge
// that ticks every second, with tabular-nums digits and a pulsing dot.

test('login page shows a live ticking clock with date', async ({ page }) => {
  await page.goto('/login');
  await page.evaluate(() => localStorage.removeItem('munyaka_session'));

  const clock = page.getByTestId('live-digital-clock');
  await expect(clock).toBeVisible();

  // Time in HH:MM:SS AM/PM format
  await expect(clock).toContainText(/\d{1,2}:\d{2}:\d{2}\s?(AM|PM)/i);
  // EAT zone label
  await expect(clock).toContainText(/EAT/i);
  // Full date, e.g. "Wednesday, Dec 9, 2026"
  await expect(clock).toContainText(
    /(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday),/,
  );

  // The clock ticks: the displayed second changes within ~2.5s.
  const firstText = await clock.innerText();
  await page.waitForTimeout(2500);
  const secondText = await clock.innerText();
  expect(secondText).not.toEqual(firstText);

  // Clock sits in the header area — above the role tabs, below the subtitle.
  const clockBox = await clock.boundingBox();
  const staffTab = page.getByRole('tab', { name: /staff/i }).first();
  const tabBox = await staffTab.boundingBox();
  expect(clockBox).not.toBeNull();
  expect(tabBox).not.toBeNull();
  if (clockBox && tabBox) {
    expect(clockBox.y).toBeLessThan(tabBox.y);
  }
});
