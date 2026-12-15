import { test, expect } from '@playwright/test';

// ── Cover Page Live Settings Spec ───────────────────────────────────────────
// Any Institutional Profile change saved in Settings must appear on the
// Cover Page immediately (no reload), including after a cloud pull that
// writes the shared settings keys and dispatches the settings-updated event.

const SETTINGS_KEYS = [
  'munyaka_system_settings_v3',
  'munyaka_settings',
  'system_settings',
  'munyaka_school_profile',
  'munyaka_system_settings',
  'school_profile',
];

test('cover page reflects saved settings instantly without reload', async ({ page }) => {
  await page.goto('/login');
  await page.evaluate(() => localStorage.removeItem('munyaka_session'));

  // Baseline fallbacks
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(
    /Munyaka Primary and Junior School/i,
  );
  await expect(page.getByText(/Est\. 1991/i)).toBeVisible();
  await expect(page.getByText(/"Knowledge is Power"/)).toBeVisible();

  // Simulate a Settings save: write every shared settings key, then
  // dispatch the same events the Settings page dispatches on save.
  await page.evaluate((keys) => {
    const profile = {
      schoolName: 'Sunrise Academy & Junior School',
      school_name: 'Sunrise Academy & Junior School',
      yearEstablished: '2005',
      year_established: '2005',
      motto: 'Shine Bright Always',
      schoolMotto: 'Shine Bright Always',
      school_motto: 'Shine Bright Always',
      address: 'P.O. Box 999-30100, Nakuru, Kenya',
      postalAddress: 'P.O. Box 999-30100, Nakuru, Kenya',
      postal_address: 'P.O. Box 999-30100, Nakuru, Kenya',
      phone: '+254 700 111 222',
      email: 'office@sunrise.ac.ke',
      emailDomain: '@sunrise.ac.ke',
      email_domain: '@sunrise.ac.ke',
    };
    for (const key of keys) {
      localStorage.setItem(key, JSON.stringify(profile));
    }
    window.dispatchEvent(
      new CustomEvent('munyaka:school-settings-updated', { detail: profile }),
    );
    window.dispatchEvent(new CustomEvent('munyaka:data-changed'));
    window.dispatchEvent(new CustomEvent('storage-updated'));
  }, SETTINGS_KEYS);

  // Cover updates in place — no page reload.
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(
    /Sunrise Academy & Junior School/i,
  );
  await expect(page.getByText(/Est\. 2005/i)).toBeVisible();
  await expect(page.getByText(/"Shine Bright Always"/)).toBeVisible();
  await expect(page.getByText(/\+254 700 111 222/)).toBeVisible();
  await expect(page.getByText(/office@sunrise\.ac\.ke/)).toBeVisible();
});

test('cover page renders a custom logo when one is saved in settings', async ({ page }) => {
  await page.goto('/login');
  await page.evaluate(() => localStorage.removeItem('munyaka_session'));

  const logoUrl =
    'data:image/svg+xml;utf8,' +
    encodeURIComponent(
      '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="120"><circle cx="60" cy="60" r="56" fill="#1A237E"/><text x="60" y="68" text-anchor="middle" fill="#fff" font-size="28" font-family="Georgia">SA</text></svg>',
    );

  await page.evaluate(
    ({ keys, logo }) => {
      const profile = {
        schoolName: 'Sunrise Academy & Junior School',
        school_name: 'Sunrise Academy & Junior School',
        yearEstablished: '2005',
        year_established: '2005',
        motto: 'Shine Bright Always',
        logoUrl: logo,
        logo_url: logo,
      };
      for (const key of keys) {
        localStorage.setItem(key, JSON.stringify(profile));
      }
      window.dispatchEvent(
        new CustomEvent('munyaka:school-settings-updated', { detail: profile }),
      );
      window.dispatchEvent(new CustomEvent('munyaka:data-changed'));
    },
    { keys: SETTINGS_KEYS, logo: logoUrl },
  );

  await expect(page.getByTestId('school-logo')).toBeVisible();
  await expect(page.getByTestId('school-logo')).toHaveAttribute('src', logoUrl);
});
