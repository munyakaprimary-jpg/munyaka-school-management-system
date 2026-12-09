import { test, expect } from "@playwright/test";
import { installAdminSession, gotoHashRoute } from "./fixtures/session";
import { installFirebaseMocks } from "./fixtures/firebase-mock";

test.describe("Settings Cloud Sync Card", () => {
  test("renders the card with badge, description, and sync/clear buttons", async ({ page }) => {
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

    const card = page.getByTestId("settings-cloud-sync-card");
    await expect(card).toBeVisible();
    await expect(card).toHaveCount(1);
    await expect(card.getByRole("heading", { name: "Settings Cloud Sync" })).toBeVisible();
    await expect(card.getByText(/Cloud Records:/)).toBeVisible();
    await expect(
      card.getByText(
        "Sync school system settings, preferences, and profile configuration to Firebase Firestore."
      )
    ).toBeVisible();
    await expect(card.getByRole("button", { name: /Sync Settings to Cloud/i })).toBeVisible();
    await expect(card.getByRole("button", { name: /Clear Cloud Settings/i })).toBeVisible();
    await expect(card.getByRole("button", { name: /Clear Cloud Settings/i })).toHaveCount(1);

    // Matching status tile in the Firestore Cloud Collections Status grid,
    // right alongside Promote Learners
    await expect(page.getByTestId("settings-status-card")).toBeVisible();
    await expect(page.getByTestId("settings-status-card")).toHaveCount(1);
    await expect(page.getByTestId("settings-status-card").getByText("Settings")).toBeVisible();
    await expect(page.getByTestId("settings-status-card").getByText(/Cloud:/)).toBeVisible();
    await expect(page.getByTestId("promote-status-card")).toBeVisible();
  });
});
