import { test, expect } from "@playwright/test";
import { installAdminSession, gotoHashRoute } from "./fixtures/session";
import { installFirebaseMocks } from "./fixtures/firebase-mock";

// ── TERM selector escape repair ─────────────────────────────────────────────
// The TERM selector on the Assessments (Marks Entry) view rendered a
// repeatedly JSON/backslash-escaped term label
// (`"\"\\\"\"\\\\\"Term 3\\\\\\\"\\\"\"\""`) because the stored active term had
// been escaped on every state → storage → sync → backup cycle.
// `normalizeTermValue` must repair the value at hydration/render time so the
// selector shows the canonical `Term 3`, and a subsequent save must persist
// the clean label (never re-escaped).

// The exact corrupted string from the bug report, as it would be stored in
// localStorage (a plain string value, not JSON-encoded).
const ESCAPED_TERM_3 = '"\\"\\\\\\"\\\\\\\\\\"Term 3\\\\\\\\\\\\\\"\\\\\\"\\""';

test.describe("TERM selector escape repair", () => {
  test("Assessments TERM selector renders the canonical label for an escaped stored term", async ({ page }) => {
    await installFirebaseMocks(page);
    await installAdminSession(page);

    await page.addInitScript((escaped) => {
      localStorage.setItem("munyaka_active_term", escaped);
      localStorage.setItem("activeTerm", escaped);
      localStorage.setItem(
        "munyaka_system_settings_v3",
        JSON.stringify({
          schoolName: "Munyaka Primary and Junior School",
          currentTerm: escaped,
          academic: { activeTerm: escaped, activeYear: "2026" },
          academicYear: "2026",
        }),
      );
    }, ESCAPED_TERM_3);

    await gotoHashRoute(page, "/assessments");

    // The disabled TERM selector shows the repaired canonical label…
    await expect(page.getByText("Term 3", { exact: true }).first()).toBeVisible();
    // …and the raw escaped corruption never reaches the DOM.
    await expect(page.locator("body")).not.toContainText("\\\\");
    await expect(page.locator("body")).not.toContainText('\\"');
  });

  test("Settings Academic Setup selector shows the canonical term for an escaped stored value", async ({ page }) => {
    await installFirebaseMocks(page);
    await installAdminSession(page);

    await page.addInitScript((escaped) => {
      localStorage.setItem("munyaka_active_term", escaped);
      localStorage.setItem("activeTerm", escaped);
      localStorage.setItem(
        "munyaka_system_settings",
        JSON.stringify({
          schoolName: "Munyaka Primary and Junior School",
          schoolCode: "26534178",
          address: "P.O. Box 5239-30100, Eldoret",
          phone: "+254 712 345 678",
          email: "info@munyaka.ac.ke",
          motto: "Knowledge is Power",
          currentTerm: escaped,
          academicYear: "2026",
          gradingSystem: "CBC 4-Point (EE, ME, AE, BE)",
          maxUploadSize: "50 MB",
          authSessionTimeout: "30 minutes",
          idleAutoLogoutMinutes: 15,
        }),
      );
    }, ESCAPED_TERM_3);

    await gotoHashRoute(page, "/settings");

    // Academic Setup tab → Current Active Term selector shows "Term 3".
    await page.getByRole("tab", { name: /Academic Setup/i }).click();
    await expect(page.getByText("Term 3", { exact: true }).first()).toBeVisible();
    await expect(page.locator("body")).not.toContainText("\\\\");

    // Saving persists the clean label — never re-escaped.
    await page.getByRole("button", { name: /Save All Changes/i }).click();
    await expect(page.getByText(/saved securely/i)).toBeVisible();

    const stored = await page.evaluate(() => ({
      primary: localStorage.getItem("munyaka_active_term"),
      alias: localStorage.getItem("activeTerm"),
    }));
    expect(stored.primary).toBe("Term 3");
    expect(stored.alias).toBe("Term 3");
  });
});
