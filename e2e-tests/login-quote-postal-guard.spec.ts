import { test, expect } from "@playwright/test";
import { installFirebaseMocks } from "./fixtures/firebase-mock";

// ── Login Quote / Postal Address Field Mix-up Regression ────────────────────
// Bug: the Login quote banner below the clock displayed
// "P.O. BOX 5239-30100, ELDORET" (the school's `postalAddress`) instead of
// the configured `loginQuote`. Root causes fixed:
//  1. universalFirestoreSync scalar pull fell back to `docs[0]` — the first
//     settings doc (often the postalAddress per-field doc) — and wrote it
//     into `munyaka_login_quote`.
//  2. `extractLiveQuoteSettings` accepted a generic `value` key on whole
//     settings blobs, so any neighbouring field could become the quote.
//  3. No guard rejected a quote candidate matching `postalAddress`.
//
// The fix enforces explicit keys (`loginQuote` / `activeLoginQuote` /
// `quote` / `text`) everywhere and drops postal-like candidates.

const POSTAL = "P.O. BOX 5239-30100, ELDORET";
const REAL_QUOTE =
  "Great minds discuss ideas, average minds discuss events, and growing minds learn from everything.";

test.describe("Login quote postal-address guard", () => {
  test("banner never shows the postal address when localStorage quote is contaminated", async ({
    page,
  }) => {
    await installFirebaseMocks(page);

    await page.addInitScript(
      ({ postal, quote }) => {
        // Contaminated scalar + config: quote keys hold the postal address.
        localStorage.setItem("munyaka_login_quote", postal);
        localStorage.setItem(
          "munyaka_login_quote_config",
          JSON.stringify({
            loginQuote: postal,
            activeLoginQuote: postal,
            text: postal,
            quote: postal,
            colorId: "indigo",
            accentColor: "indigo",
            textTransform: "standard",
            isUppercase: false,
            isFlashing: false,
          }),
        );
        localStorage.setItem(
          "munyaka_login_quote_settings",
          JSON.stringify({ loginQuote: postal, text: postal, quote: postal }),
        );
        // School profile carries the same postal address under its own key.
        localStorage.setItem(
          "school_profile",
          JSON.stringify({
            schoolName: "Munyaka Primary and Junior School",
            postalAddress: postal,
            address: postal,
            motto: "Knowledge is Power",
          }),
        );
        void quote;
      },
      { postal: POSTAL, quote: REAL_QUOTE },
    );

    await page.goto("/#/login?screen=signin");

    const banner = page.getByTestId("login-quote-banner");
    await expect(banner).toBeVisible();
    await expect(banner).not.toContainText(POSTAL);
    await expect(banner).not.toContainText(/P\.O\. BOX/i);
    // Falls back to the default quote (no valid configured quote exists).
    await expect(banner).toContainText(/Great minds discuss ideas/i);
  });

  test("banner shows the configured loginQuote, not the postal address, when both exist", async ({
    page,
  }) => {
    await installFirebaseMocks(page);

    await page.addInitScript(
      ({ postal, quote }) => {
        localStorage.setItem("munyaka_login_quote", quote);
        localStorage.setItem(
          "munyaka_login_quote_config",
          JSON.stringify({
            loginQuote: quote,
            activeLoginQuote: quote,
            text: quote,
            quote: quote,
            colorId: "indigo",
            accentColor: "indigo",
            textTransform: "standard",
            isUppercase: false,
            isFlashing: false,
          }),
        );
        localStorage.setItem(
          "school_profile",
          JSON.stringify({
            schoolName: "Munyaka Primary and Junior School",
            postalAddress: postal,
            address: postal,
            motto: "Knowledge is Power",
          }),
        );
        // Firestore: settings collection holds a postalAddress per-field
        // doc FIRST (the old docs[0] trap) plus the real login_quote doc.
        const store = (window as any).__mockFirestoreStore as Map<
          string,
          Record<string, unknown>
        >;
        store.set("schools/munyaka-primary-js/settings/postalAddress", {
          id: "postalAddress",
          key: "postalAddress",
          value: postal,
        });
        store.set("schools/munyaka-primary-js/settings/login_quote", {
          loginQuote: quote,
          activeLoginQuote: quote,
          quote: quote,
          text: quote,
          accentColor: "indigo",
          colorId: "indigo",
          textTransform: "standard",
          isUppercase: false,
          isFlashing: false,
        });
      },
      { postal: POSTAL, quote: REAL_QUOTE },
    );

    await page.goto("/#/login?screen=signin");

    const banner = page.getByTestId("login-quote-banner");
    await expect(banner).toBeVisible();
    await expect(banner).toContainText(/Great minds discuss ideas/i);
    await expect(banner).not.toContainText(POSTAL);

    // The exact configured string is persisted under the quote keys.
    const stored = await page.evaluate(() =>
      localStorage.getItem("munyaka_login_quote"),
    );
    expect(stored).toBe(REAL_QUOTE);
  });
});
