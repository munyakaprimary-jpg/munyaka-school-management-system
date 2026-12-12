import { test, expect } from '@playwright/test';

const ADMIN_PASSWORD = 'munyaka2026';

const signInAsAdmin = async (page: import('@playwright/test').Page) => {
  await page.goto('/login');
  await page.evaluate(() => localStorage.removeItem('munyaka_session'));

  await page.getByLabel(/School Email Address/i).fill('sysadmin@munyaka.sc.ke');
  await page.getByLabel(/Access Code/i).fill('munyaka2026');
  await page.getByRole('button', { name: /Sign In as Staff/i }).click();

  await page.waitForURL('**/dashboard', { timeout: 10_000 });
};

const seedStaffMember = async (page: import('@playwright/test').Page) => {
  await page.evaluate(() => {
    const staff = [
      {
        id: 'MUN-DELETE-TEST-001',
        staffId: 'MUN-DELETE-TEST-001',
        name: 'Delete Test User',
        email: 'deletetest@munyaka.sc.ke',
        phone: '+254 700 000 001',
        tscNumber: 'DELETE001',
        category: 'Subject Teacher',
        rbacRole: 'subject_teacher',
        status: 'Active',
        subjects: ['Mathematics'],
        assignedClasses: ['Grade 4'],
        assignedStreams: ['Green'],
        accessCode: 'MUN-DELETE001',
        password: 'temp1234',
        createdAt: new Date().toISOString(),
      },
    ];
    localStorage.setItem('munyaka_staff', JSON.stringify(staff));
    localStorage.setItem('munyaka_staff_v2', JSON.stringify(staff));
    localStorage.setItem('munyaka_staff_directory', JSON.stringify(staff));
    localStorage.setItem('munyaka_staff_db', JSON.stringify(staff));
    localStorage.setItem('munyaka_staff_registry', JSON.stringify(staff));
    window.dispatchEvent(new Event('munyaka_staff_updated'));
  });
};

test('Staff member can be deleted from Staff Registry and is purged everywhere', async ({ page }) => {
  await signInAsAdmin(page);

  // Seed a staff member to delete
  await seedStaffMember(page);

  // Navigate to Staff Registry
  const staffRegNav = page.getByRole('link', { name: /Staff Registry/i });
  await expect(staffRegNav).toBeVisible();
  await staffRegNav.click();

  await page.waitForURL('**/staff-registry', { timeout: 10_000 });

  // Verify the seeded staff member appears in the table
  await expect(page.getByText('Delete Test User')).toBeVisible();

  // Click the Delete button (Trash2 icon) in the Actions column
  const deleteButton = page.getByTestId('staff-delete-button');
  await expect(deleteButton).toBeVisible();
  await deleteButton.click();

  // Admin password confirmation modal should open
  await expect(page.getByRole('heading', { name: /Authorize Staff Deletion/i })).toBeVisible();
  await expect(page.getByText('Delete Test User')).toBeVisible();

  // Enter admin password and confirm
  await page.getByPlaceholder(/Enter admin password\.\.\./i).fill(ADMIN_PASSWORD);
  await page.getByRole('button', { name: /Confirm Remove & Revoke/i }).click();

  // Modal should close and staff member should be gone
  await expect(page.getByRole('heading', { name: /Authorize Staff Deletion/i })).not.toBeVisible();
  await expect(page.getByText('Delete Test User')).not.toBeVisible();

  // Verify the empty state appears
  await expect(page.getByText(/No staff members found matching criteria/i)).toBeVisible();
});

test('Delete button is hidden for the currently signed-in staff member', async ({ page }) => {
  await signInAsAdmin(page);

  // Seed staff including the signed-in user
  await page.evaluate(() => {
    const staff = [
      {
        id: 'MUN-SELF-001',
        staffId: 'MUN-SELF-001',
        name: 'Sys Admin',
        email: 'sysadmin@munyaka.sc.ke',
        phone: '+254 700 000 000',
        tscNumber: 'SELF001',
        category: 'HOI',
        rbacRole: 'hoi',
        status: 'Active',
        subjects: [],
        assignedClasses: [],
        assignedStreams: [],
        accessCode: 'MUN-SELF001',
        password: 'temp1234',
        createdAt: new Date().toISOString(),
      },
      {
        id: 'MUN-OTHER-001',
        staffId: 'MUN-OTHER-001',
        name: 'Other Staff',
        email: 'other@munyaka.sc.ke',
        phone: '+254 700 000 002',
        tscNumber: 'OTHER001',
        category: 'Class Teacher',
        rbacRole: 'class_teacher',
        status: 'Active',
        subjects: ['Mathematics'],
        assignedClasses: ['Grade 4'],
        assignedStreams: ['Green'],
        accessCode: 'MUN-OTHER001',
        password: 'temp1234',
        createdAt: new Date().toISOString(),
      },
    ];
    localStorage.setItem('munyaka_staff', JSON.stringify(staff));
    localStorage.setItem('munyaka_staff_v2', JSON.stringify(staff));
    localStorage.setItem('munyaka_staff_directory', JSON.stringify(staff));
    localStorage.setItem('munyaka_staff_db', JSON.stringify(staff));
    localStorage.setItem('munyaka_staff_registry', JSON.stringify(staff));
    window.dispatchEvent(new Event('munyaka_staff_updated'));
  });

  // Navigate to Staff Registry
  const staffRegNav = page.getByRole('link', { name: /Staff Registry/i });
  await expect(staffRegNav).toBeVisible();
  await staffRegNav.click();

  await page.waitForURL('**/staff-registry', { timeout: 10_000 });

  // The signed-in user (Sys Admin) should NOT have a delete button
  const sysAdminRow = page.locator('tr', { hasText: 'Sys Admin' });
  await expect(sysAdminRow.getByTestId('staff-delete-button')).not.toBeVisible();

  // Other staff should have a delete button
  const otherRow = page.locator('tr', { hasText: 'Other Staff' });
  await expect(otherRow.getByTestId('staff-delete-button')).toBeVisible();
});
