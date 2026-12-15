import { test, expect } from "@playwright/test";
import { installAdminSession, gotoHashRoute } from "./fixtures/session";
import { installFirebaseMocks } from "./fixtures/firebase-mock";

/**
 * Regression test for the fee-row download icon doing nothing.
 *
 * Bug: clicking the download icon on a fee/invoice row only fired
 * `showSuccess("Downloading...")` — no file was ever generated or saved.
 *
 * Fix: the row action now builds a formatted HTML fee statement
 * (learner details, billed amount, amount paid, balance, status and
 * ledger entries) and saves it through the shared download helper,
 * wrapped in try/catch/finally so the loading toast always clears.
 *
 * This spec seeds one learner + one payment, clicks the row download
 * button, and asserts a real download event fires with the expected
 * filename and statement contents.
 */
test.describe("fee row download generates a statement file", () => {
  test("clicking the download icon downloads a fee statement for the learner", async ({ page }) => {
    await installFirebaseMocks(page);
    await installAdminSession(page);

    // Seed one learner and one payment BEFORE the app boots so the Fees
    // page renders a fee row for them.
    await page.addInitScript(() => {
      const learners = [
        {
          id: "s1",
          admissionNo: "A001",
          admNo: "A001",
          fullName: "ALICE WAITHAKA",
          name: "ALICE WAITHAKA",
          grade: "Grade 1",
          stream: "Blue",
          status: "Active",
          gender: "Female",
        },
      ];
      localStorage.setItem("munyaka_learners_directory", JSON.stringify(learners));
      localStorage.setItem("munyaka_learners", JSON.stringify(learners));
      localStorage.setItem("school_learners_data", JSON.stringify(learners));

      const transactions = [
        {
          id: "TX-TEST-1",
          date: "2026-01-15",
          amount: 5000,
          method: "mpesa",
          ref: "QK123ABC",
          category: "Payment",
          studentId: "s1",
          grade: "Grade 1",
          stream: "Blue",
        },
      ];
      localStorage.setItem("munyaka_transactions", JSON.stringify(transactions));
    });

    await gotoHashRoute(page, "/fees");

    await expect(page.getByRole("heading", { name: /Finance & Fees/i })).toBeVisible({ timeout: 15000 });
    await expect(page.getByText(/ALICE WAITHAKA/i)).toBeVisible({ timeout: 15000 });

    const downloadButton = page.getByTestId("fee-row-download").first();
    await expect(downloadButton).toBeVisible();

    // Clicking must trigger an actual browser download (previously it
    // only showed a "Downloading..." toast and saved nothing).
    const downloadPromise = page.waitForEvent("download", { timeout: 15000 });
    await downloadButton.click();
    const download = await downloadPromise;

    const suggested = download.suggestedFilename();
    expect(suggested).toMatch(/fee_statement/i);
    expect(suggested).toMatch(/\.html$/i);

    // The downloaded statement must carry the learner's fee details.
    const path = await download.path();
    expect(path).toBeTruthy();
    const fs = await import("node:fs");
    const html = fs.readFileSync(path!, "utf-8");
    expect(html).toContain("ALICE WAITHAKA");
    expect(html).toContain("A001");
    expect(html).toContain("Billed Amount");
    expect(html).toContain("Amount Paid");
    expect(html).toContain("Balance");
    expect(html).toContain("5,000");

    // The loading state must complete cleanly: the button is enabled
    // again and no stuck "Downloading..." toast remains.
    await expect(downloadButton).toBeEnabled();
    await expect(page.getByText("Downloading...", { exact: true })).toHaveCount(0);
  });
});
