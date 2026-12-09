import { test, expect } from "@playwright/test";
import { installAdminSession, gotoHashRoute } from "./fixtures/session";
import { installFirebaseMocks } from "./fixtures/firebase-mock";

/**
 * Regression test for `Error: feeStructures.find is not a function`
 * (src/pages/Fees.tsx).
 *
 * Root cause: the universal sync engine declared the `feeStructures`
 * module as `shape: 'object'` and included `munyaka_fee_structures`
 * (an ARRAY of {year, term, gradeId, amount} records) alongside the
 * `munyaka_fee_structures_db` object map. Remote merges therefore wrote
 * a plain object into `munyaka_fee_structures`, and every `.find` /
 * `.filter` caller (Fees page, LearnerProfile) crashed.
 *
 * Fix: the module is now array-shaped (with a separate object module
 * for the `_db` map), and the Fees page guards all reads with
 * `Array.isArray` so a poisoned stored value can never crash it again.
 */
test.describe("feeStructures array guard (Fees page crash)", () => {
  test("Fees page renders when munyaka_fee_structures holds an object, not an array", async ({ page }) => {
    await installFirebaseMocks(page);
    await installAdminSession(page);

    // Seed the poisoned shape BEFORE the app boots: an object map where
    // the Fees page expects an array of fee-structure records.
    await page.addInitScript(() => {
      localStorage.setItem(
        "munyaka_fee_structures",
        JSON.stringify({
          "2026_term1_Grade 4": 15000,
          "2026_term1_ALL": 15000,
        }),
      );
    });

    await gotoHashRoute(page, "/fees");

    // The page must render (previously: blank screen + console error
    // "feeStructures.find is not a function").
    await expect(page.getByRole("heading", { name: /Finance & Fees/i })).toBeVisible({ timeout: 15000 });
    await expect(page.getByRole("button", { name: /Set Term Fees/i })).toBeVisible();
    await expect(page.getByRole("button", { name: /Record Payment/i })).toBeVisible();

    // The poisoned value is normalized back to an array on mount
    // (the persistence effect rewrites it), so later reads are safe.
    await expect
      .poll(
        async () =>
          page.evaluate(() => {
            const raw = localStorage.getItem("munyaka_fee_structures");
            if (!raw) return "missing";
            try {
              return Array.isArray(JSON.parse(raw)) ? "array" : "object";
            } catch {
              return "unparseable";
            }
          }),
        { timeout: 10000 },
      )
      .toBe("array");
  });

  test("fee structure records sync as array-module documents", async ({ page }) => {
    await installFirebaseMocks(page);
    await installAdminSession(page);
    await gotoHashRoute(page, "/dashboard");
    await expect(page.getByText(/Munyaka SMS Active/i)).toBeVisible({ timeout: 15000 });

    const result = await page.evaluate(async () => {
      const store = (window as any).__mockFirestoreStore as Map<string, any>;
      localStorage.setItem(
        "munyaka_fee_structures",
        JSON.stringify([
          { year: "2026", term: "term1", gradeId: "Grade 4", amount: 15000 },
          { year: "2026", term: "term1", gradeId: "ALL", amount: 15000 },
        ]),
      );
      await new Promise((r) => setTimeout(r, 2000));

      const keys = Array.from(store.keys()).filter((k) => k.includes("fee_structures"));
      return {
        keys,
        docs: keys.map((k) => store.get(k)),
      };
    });

    // Records are pushed as individual documents keyed by the composite
    // year_term_gradeId id — not as one object blob.
    expect(result.keys.length).toBeGreaterThan(0);
    const grade4Key = result.keys.find((k) => k.includes("2026_term1_Grade_4"));
    expect(grade4Key).toBeTruthy();
    const grade4Doc = result.docs[result.keys.indexOf(grade4Key!)];
    expect(grade4Doc.amount).toBe(15000);
    expect(grade4Doc.gradeId).toBe("Grade 4");
  });
});
