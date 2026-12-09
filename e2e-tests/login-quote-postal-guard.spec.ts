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
//
// Second bug (same family): the Login banner rendered `"2026"` — the
// `academicYear` value from the system-settings blob — while the Login
// Page Quote Manager showed the real configured quote
// ("SI KILA MTU ALIYEKO GEREZANI NI MHALIFU,..."). The fix unifies the
// canonical `loginQuote` field across the Quote Manager, localStorage /
// persistentStore, Firestore sync, and the Login banner, and rejects
// numeric/year-only candidates (`"2026"`, `"1991"`) as valid quotes.

const POSTAL = "P.O. BOX 5239-30100, ELDORET";
const REAL_QUOTE =
  "Great minds discuss ideas, average minds discuss events, and growing minds learn from everything.";
const SWAHILI_QUOTE =
  "SI KILA MTU ALIYEKO GEREZANI NI MHALIFU,SI KILA MTU ALIYE KANISANI NI MUUMINI";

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

  test("banner never shows a bare year when quote keys hold \"2026\" but a real quote exists", async ({
    page,
  }) => {
    await installFirebaseMocks(page);

    await page.addInitScript(
      ({ year, quote }) => {
        // Contaminated scalar + config: quote keys hold the academic year,
        // while the system-settings blob carries it under its own key.
        localStorage.setItem("munyaka_login_quote", year);
        localStorage.setItem(
          "munyaka_login_quote_config",
          JSON.stringify({
            loginQuote: year,
            activeLoginQuote: year,
            text: year,
            quote: year,
            colorId: "indigo",
            accentColor: "indigo",
            textTransform: "standard",
            isUppercase: false,
            isFlashing: false,
          }),
        );
        localStorage.setItem(
          "munyaka_login_quote_settings",
          JSON.stringify({ loginQuote: year, text: year, quote: year }),
        );
        localStorage.setItem(
          "munyaka_system_settings",
          JSON.stringify({
            schoolName: "Munyaka Primary and Junior School",
            academicYear: year,
            yearEstablished: "1991",
            motto: "Knowledge is Power",
          }),
        );
        // Firestore: the canonical login_quote doc holds the REAL quote
        // (what the Quote Manager saved), plus an academicYear per-field
        // doc in the same settings collection.
        const store = (window as any).__mockFirestoreStore as Map<
          string,
          Record<string, unknown>
        >;
        store.set("schools/munyaka-primary-js/settings/academicYear", {
          id: "academicYear",
          key: "academicYear",
          value: year,
        });
        store.set("schools/munyaka-primary-js/settings/login_quote", {
          loginQuote: quote,
          activeLoginQuote: quote,
          quote: quote,
          text: quote,
          accentColor: "indigo",
          colorId: "indigo",
          textTransform: "uppercase",
          isUppercase: true,
          isFlashing: false,
        });
      },
      { year: "2026", quote: SWAHILI_QUOTE },
    );

    await page.goto("/#/login?screen=signin");

    const banner = page.getByTestId("login-quote-banner");
    await expect(banner).toBeVisible();
    // The exact configured quote (uppercased by the saved transform) —
    // never the bare year.
    await expect(banner).toContainText(/SI KILA MTU ALIYEKO GEREZANI NI MHALIFU/i);
    await expect(banner).not.toContainText(/^"2026"$/);

    // Hydration persisted the exact canonical quote under the quote keys.
    const stored = await page.evaluate(() =>
      localStorage.getItem("munyaka_login_quote"),
    );
    expect(stored).toBe(SwahiliQuoteUpper);
  });
});

const SwahiliQuoteUpper =
  "SI KILA MTU ALIYEKO GEREZANI NI MHALIFU,SI KILA MTU ALIYE KANISANI NI MUUMINI";
