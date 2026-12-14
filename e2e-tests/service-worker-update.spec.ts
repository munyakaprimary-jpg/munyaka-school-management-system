import { test, expect } from "@playwright/test";
import { installAdminSession } from "./fixtures/session";

test.describe("PWA Service Worker & Build Version Update Flow", () => {
  test("admin can see build version and check for updates", async ({ page }) => {
    // Authenticate as admin using the standard test fixture
    await installAdminSession(page);
    await page.goto("/");

    // Verify the build version stamp is visible in the sidebar footer.
    // The timestamp is injected at compile time (Vite `define`) and must
    // render in clean local-time format — never a hardcoded date or raw ISO.
    const buildStamp = page.getByTestId("app-build-stamp");
    await expect(buildStamp).toBeVisible();
    await expect(page.getByTestId("app-build-version")).toContainText(
      /Build: \d{2} [A-Z][a-z]{2} \d{4}, \d{2}:\d{2} (am|pm)/i,
    );

    // Click the "Check for App Update / Reload" button
    const checkUpdatesBtn = page.getByTestId("check-for-app-update");
    await expect(checkUpdatesBtn).toBeVisible();
    await checkUpdatesBtn.click();

    // Verify confirmation toast appears (new build found, or caches cleared)
    const toast = page.getByText(/latest build|New version found/i);
    await expect(toast).toBeVisible();
  });

  test("login footer shows build stamp and update button", async ({ page }) => {
    await page.goto("/#/login");

    await expect(page.getByTestId("app-build-version")).toContainText(
      /Build: \d{2} [A-Z][a-z]{2} \d{4}, \d{2}:\d{2} (am|pm)/i,
    );
    await expect(
      page.getByRole("button", { name: "Check for App Update / Reload" }),
    ).toBeVisible();
  });
});
