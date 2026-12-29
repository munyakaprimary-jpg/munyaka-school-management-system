import { test, expect } from "@playwright/test";

test("ResultsAnalysis download results CSV export works or shows proper toast when empty", async ({ page }) => {
  await page.goto("/#/analysis");
  const downloadBtn = page.getByRole("button", { name: /Download Results/i });
  await expect(downloadBtn).toBeVisible();
  await downloadBtn.click();
  const toast = page.locator("text=/results exported successfully|No results to export/i");
  await expect(toast.first()).toBeVisible({ timeout: 5000 });
});
