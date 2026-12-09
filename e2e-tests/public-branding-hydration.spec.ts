import { test, expect } from "@playwright/test";
import { installAdminSession, gotoHashRoute } from "./fixtures/session";
import { installFirebaseMocks } from "./fixtures/firebase-mock";

// ── Public Branding Hydration Spec ──────────────────────────────────────────
// The Cover Page and Login screen (`/#/login`) must show the latest
// institutional branding + login quote from Firestore BEFORE login — a
// quote updated in Settings on one device must appear on another
// browser's Login/Cover screen without logging in or manually syncing.
// localStorage remains the instant offline fallback.

const NEW_QUOTE =
  "SI KILA MTU ALIYEKO GEREZANI NI MHALIFU,SI KILA MTU ALIYE KANISANI NI MUUMINI";
const OLD_QUOTE =
  "Even if we lack every thing in life, i pray we never lack the favour of God";

test.describe("Public branding hydration (pre-login)", () => {
  test("login screen shows the Firestore quote instead of the stale localStorage quote", async ({
    page,
  }) => {
    await installFirebaseMocks(page);

    // Seed a STALE quote in localStorage (what another browser would have)
    // and the NEW quote in the mock Firestore store (what Settings saved).
    await page.addInitScript(
      ({ newQuote, oldQuote }) => {
        localStorage.setItem("munyaka_login_quote", oldQuote);
        localStorage.setItem(
          "munyaka_login_quote_config",
          JSON.stringify({
            text: oldQuote,
            quote: oldQuote,
            colorId: "indigo",
            accentColor: "indigo",
            textTransform: "standard",
            isUppercase: false,
            isFlashing: false,
          }),
        );
        const store = (window as any).__mockFirestoreStore as Map<
          string,
          Record<string, unknown>
        >;
        store.set("schools/munyaka-primary-js/settings/login_quote", {
          quote: newQuote,
          text: newQuote,
          accentColor: "indigo",
          colorId: "indigo",
          textTransform: "standard",
          isUppercase: false,
          isFlashing: false,
        });
      },
      { newQuote: NEW_QUOTE, oldQuote: OLD_QUOTE },
    );

    await page.goto("/#/login?screen=signin");

    // The banner hydrates from Firestore and shows the NEW quote.
    const banner = page.getByTestId("login-quote-banner");
    await expect(banner).toBeVisible();
    await expect(banner).toContainText(NEW_QUOTE);
    await expect(banner).not.toContainText(OLD_QUOTE);

    // Hydration also merged the quote back into localStorage.
    const stored = await page.evaluate(() =>
      localStorage.getItem("munyaka_login_quote"),
    );
    expect(stored).toBe(NEW_QUOTE);
  });

  test("cover page shows the Firestore school name and motto before login", async ({
    page,
  }) => {
    await installFirebaseMocks(page);

    await page.addInitScript(() => {
      const store = (window as any).__mockFirestoreStore as Map<
        string,
        Record<string, unknown>
      >;
      store.set("schools/munyaka-primary-js/settings/school_profile", {
        schoolName: "Sunrise Academy & Junior School",
        school_name: "Sunrise Academy & Junior School",
        yearEstablished: "2005",
        year_established: "2005",
        motto: "Shine Bright Always",
        schoolMotto: "Shine Bright Always",
        school_motto: "Shine Bright Always",
      });
    });

    await page.goto("/#/login");

    await expect(page.getByRole("heading", { level: 1 })).toHaveText(
      /Sunrise Academy & Junior School/i,
    );
    await expect(page.getByText(/Est\. 2005/i)).toBeVisible();
    await expect(page.getByText(/"Shine Bright Always"/)).toBeVisible();
  });

  test("saving the login quote in Settings pushes it to Firestore immediately", async ({
    page,
  }) => {
    await installFirebaseMocks(page);
    await installAdminSession(page);
    await gotoHashRoute(page, "/settings");

    // Open the Login Quote tab.
    const quoteTab = page.getByRole("tab", { name: /Login Quote/i });
    await expect(quoteTab).toBeVisible();
    await quoteTab.click();

    // Replace the quote text and save.
    const textarea = page.locator("textarea").first();
    await expect(textarea).toBeVisible();
    await textarea.fill(NEW_QUOTE);
    await page
      .getByRole("button", { name: /Update Login Quote & Style/i })
      .click();

    await expect(page.getByText(/Quote & styles updated/i)).toBeVisible();

    // The sanitized quote document was written straight to Firestore.
    const cloudQuote = await page.evaluate(() => {
      const store = (window as any).__mockFirestoreStore as Map<
        string,
        Record<string, unknown>
      >;
      const doc = store.get(
        "schools/munyaka-primary-js/settings/login_quote",
      );
      return doc ? String(doc.quote ?? doc.text ?? "") : "";
    });
    expect(cloudQuote).toBe(NEW_QUOTE);
  });
});
