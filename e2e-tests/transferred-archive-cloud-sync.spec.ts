import { test, expect } from "@playwright/test";
import { installAdminSession, gotoHashRoute } from "./fixtures/session";
import { installFirebaseMocks } from "./fixtures/firebase-mock";

test.describe("Transferred Archive Cloud Sync Card", () => {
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

    const card = page.getByTestId("transferred-archive-cloud-sync-card");
    await expect(card).toBeVisible();
    await expect(card.getByRole("heading", { name: "Transferred Archive Cloud Sync" })).toBeVisible();
    await expect(card.getByText(/Cloud Records:/)).toBeVisible();
    await expect(
      card.getByText("Sync transferred learner & clearance records to Firebase Firestore.")
    ).toBeVisible();
    await expect(card.getByRole("button", { name: /Sync Transferred Archive to Cloud/i })).toBeVisible();
    await expect(card.getByRole("button", { name: /Clear Cloud Archive/i })).toBeVisible();

    // Matching status tile in the Firestore Cloud Collections Status grid
    await expect(page.getByTestId("transferred-archive-status-card")).toBeVisible();
    await expect(page.getByTestId("transferred-archive-status-card").getByText("Transferred Archive")).toBeVisible();
    await expect(page.getByTestId("transferred-archive-status-card").getByText(/Cloud:/)).toBeVisible();
  });

  test("syncs local transferred archive records to Firestore and shows them in the preview", async ({ page }) => {
    await installFirebaseMocks(page);
    await installAdminSession(page);

    // Seed the local archive the way a transfer from the Learners page would
    await page.goto("/");
    await page.evaluate(() => {
      const records = [
        {
          id: "learner-mun-qu8p-2021",
          admNo: "MUN-QU8P-2021",
          name: "BETH WAIRIMU MWENDIA",
          grade: "Grade 6",
          stream: "A",
          gender: "Female",
          guardian: "MWENDIA",
          phone: "0700000000",
          transferDate: "2024-01-15",
          transferYear: 2024,
          destinationSchool: "St. Mary's Primary",
          reason: "Parent Relocation",
          headteacherRemarks: "Good conduct.",
          certificateNumber: "MUN-QU8P-2021",
          feeBalanceAtExit: 0,
          isFeeCleared: true,
          audit: { executedBy: "Admin", executedAt: "2024-01-15T08:00:00.000Z", authorizedVia: "admin_password" },
        },
        {
          id: "learner-mun-5u8z-2019",
          admNo: "MUN-5U8Z-2019",
          name: "TABITHA WANJIKU MWENDIA",
          grade: "Grade 5",
          stream: "B",
          gender: "Female",
          guardian: "MWENDIA",
          phone: "0700000001",
          transferDate: "2023-11-02",
          transferYear: 2023,
          destinationSchool: "Hillcrest Academy",
          reason: "Transfer to Another School",
          headteacherRemarks: "Good conduct.",
          certificateNumber: "MUN-5U8Z-2019",
          feeBalanceAtExit: 0,
          isFeeCleared: true,
          audit: { executedBy: "Admin", executedAt: "2023-11-02T08:00:00.000Z", authorizedVia: "admin_password" },
        },
      ];
      localStorage.setItem("munyaka_transferred_archive", JSON.stringify(records));
    });

    await gotoHashRoute(page, "/settings");

    const cloudTab = page.getByRole("tab", { name: /Cloud DB|Firestore/i }).or(
      page.getByText(/Cloud DB \(Firestore\)/i)
    );
    if (await cloudTab.isVisible()) {
      await cloudTab.click();
    }

    const card = page.getByTestId("transferred-archive-cloud-sync-card");
    await expect(card).toBeVisible();
    await card.getByRole("button", { name: /Sync Transferred Archive to Cloud/i }).click();

    // Synced records appear in the card preview and the badge count updates
    await expect(card.getByText("BETH WAIRIMU MWENDIA")).toBeVisible();
    await expect(card.getByText("TABITHA WANJIKU MWENDIA")).toBeVisible();
    await expect(card.getByText(/Cloud Records:\s*2/)).toBeVisible();
  });
});
