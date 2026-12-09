import { test, expect } from "@playwright/test";
import { installAdminSession, gotoHashRoute } from "./fixtures/session";
import { installFirebaseMocks } from "./fixtures/firebase-mock";

test.describe("Promote Learners Cloud Sync Card", () => {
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

    const card = page.getByTestId("promote-cloud-sync-card");
    await expect(card).toBeVisible();
    await expect(card.getByRole("heading", { name: "Promote Learners Cloud Sync" })).toBeVisible();
    await expect(card.getByText(/Cloud Records:/)).toBeVisible();
    await expect(
      card.getByText(
        "Sync learner promotion logs, class transition history, and promoted/graduated records to Firebase Firestore."
      )
    ).toBeVisible();
    await expect(card.getByRole("button", { name: /Sync Promote Learners to Cloud/i })).toBeVisible();
    await expect(card.getByRole("button", { name: /Clear Cloud Promotions/i })).toBeVisible();

    // Matching status tile in the Firestore Cloud Collections Status grid
    await expect(page.getByTestId("promote-status-card")).toBeVisible();
    await expect(page.getByTestId("promote-status-card").getByText("Promote Learners")).toBeVisible();
  });
});
