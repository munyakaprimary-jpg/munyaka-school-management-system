import { test, expect } from "@playwright/test";
import { installAdminSession, gotoHashRoute } from "./fixtures/session";
import { installFirebaseMocks } from "./fixtures/firebase-mock";

test.describe("Firestore Cloud DB Universal Sync Card", () => {
  test("shows updated subtitle, both batch buttons, and all module status tiles", async ({ page }) => {
    await installFirebaseMocks(page);
    await installAdminSession(page);
    await gotoHashRoute(page, "/settings");

    // Open the Cloud DB (Firestore) tab if needed
    const cloudTab = page.getByRole("tab", { name: /Cloud DB|Firestore/i }).or(
      page.getByText(/Cloud DB \(Firestore\)/i)
    );
    if (await cloudTab.isVisible()) {
      await cloudTab.click();
    }

    // Universal Sync card heading + both batch buttons
    await expect(
      page.getByRole("heading", { name: /Firestore Cloud DB Universal Sync/i })
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: /Sync All Modules to Firestore/i })
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: /Clear All Cloud Modules/i })
    ).toBeVisible();

    // Subtitle reflects that ALL local workstation modules are synced,
    // including Promotions and Settings
    await expect(page.getByText(/all local workstation data/i)).toBeVisible();
    await expect(page.getByText(/Promote Learners \(Promotions\)/i)).toBeVisible();
    await expect(page.getByText(/Settings/i).first()).toBeVisible();

    // Every module card present in the tab has a matching status tile in the
    // Firestore Cloud Collections Status grid (21 tiles)
    const grid = page.getByTestId("firestore-status-grid");
    await expect(grid).toBeVisible();
    await expect(grid.locator("> div")).toHaveCount(21);
    await expect(page.getByTestId("promote-status-card")).toBeVisible();
    await expect(page.getByTestId("settings-status-card")).toBeVisible();
    await expect(page.getByTestId("timetable-status-card")).toBeVisible();
    await expect(page.getByTestId("transferred-archive-status-card")).toBeVisible();
  });

  test("Clear All Cloud Modules resets badges and shows the dynamic step counter", async ({ page }) => {
    await installFirebaseMocks(page);
    await installAdminSession(page);
    await gotoHashRoute(page, "/settings");

    const cloudTab = page.getByRole("tab", { name: /Cloud DB|Firestore/i }).or(
      page.getByText(/Cloud DB \(Firestore\)/i)
    );
    if (await cloudTab.isVisible()) {
      await cloudTab.click();
    }

    // Accept the universal-clear confirmation dialog
    page.on("dialog", async (dialog) => {
      await dialog.accept();
    });

    await page.getByRole("button", { name: /Clear All Cloud Modules/i }).click();

    // Progress shows the dynamic "Module X of <registry total>" counter
    const counter = page.getByTestId("universal-sync-step-counter");
    await expect(counter).toBeVisible();
    await expect(counter).toHaveText(/Module \d+ of \d+/);

    // After clearing, module Cloud Records badges reset to 0 immediately
    const promoteCard = page.getByTestId("promote-cloud-sync-card");
    await expect(promoteCard.getByText(/Cloud Records:\s*0/)).toBeVisible();
    const settingsCard = page.getByTestId("settings-cloud-sync-card");
    await expect(settingsCard.getByText(/Cloud Records:/)).toBeVisible();
    const archiveCard = page.getByTestId("transferred-archive-cloud-sync-card");
    await expect(archiveCard.getByText(/Cloud Records:\s*0/)).toBeVisible();
  });
});
