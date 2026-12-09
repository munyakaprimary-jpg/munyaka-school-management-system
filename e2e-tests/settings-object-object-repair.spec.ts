import { test, expect } from "@playwright/test";
import { installAdminSession, gotoHashRoute } from "./fixtures/session";
import { installFirebaseMocks } from "./fixtures/firebase-mock";

// ── Settings [object Object] Repair Spec ────────────────────────────────────
// The universal sync engine merges per-field Firestore docs
// (`{ id, key, value }`) back into localStorage as nested objects
// (`{ schoolName: { id, key, value } }`). Spreading those into the
// Settings inputs rendered `[object Object]`. The fix unwraps every
// field via `normalizeSettings()` on read, writes only flat primitive
// strings on save, and auto-repairs corrupted localStorage blobs +
// malformed Firestore docs.

const CORRUPTED_PROFILE = {
  schoolName: { id: "schoolName", key: "schoolName", value: "Munyaka Primary and Junior School" },
  schoolCode: { id: "schoolCode", key: "schoolCode", value: "26534178" },
  postalAddress: { id: "postalAddress", key: "postalAddress", value: "P.O. Box 5239-30100, Eldoret" },
  phone: { id: "phone", key: "phone", value: "+254 738 873 359" },
  emailDomain: { id: "emailDomain", key: "emailDomain", value: "@munyaka.sc.ke" },
  yearEstablished: { id: "yearEstablished", key: "yearEstablished", value: "1991" },
  email: { id: "email", key: "email", value: "info@munyaka.ac.ke" },
  motto: { id: "motto", key: "motto", value: "Knowledge is Power" },
  logoUrl: { id: "logoUrl", key: "logoUrl", value: "" },
};

test.describe("Settings [object Object] repair", () => {
  test("settings inputs show unwrapped strings, never [object Object]", async ({ page }) => {
    await installFirebaseMocks(page);
    await installAdminSession(page);

    await page.addInitScript((corrupted) => {
      localStorage.setItem("school_profile", JSON.stringify(corrupted));
      localStorage.setItem("munyaka_system_settings", JSON.stringify(corrupted));
      localStorage.setItem("munyaka_system_settings_v3", JSON.stringify(corrupted));
    }, CORRUPTED_PROFILE);

    await gotoHashRoute(page, "/settings");

    // Every profile input renders its real string value.
    await expect(page.getByLabel(/School Name/i)).toHaveValue(
      "Munyaka Primary and Junior School",
    );
    await expect(page.getByLabel(/School Code/i)).toHaveValue("26534178");
    await expect(page.getByLabel(/Postal Address/i)).toHaveValue(
      "P.O. Box 5239-30100, Eldoret",
    );
    await expect(page.getByLabel(/Phone Contact/i)).toHaveValue("+254 738 873 359");
    await expect(page.getByLabel(/Email Domain/i)).toHaveValue("@munyaka.sc.ke");
    await expect(page.getByLabel(/Year Established/i)).toHaveValue("1991");
    await expect(page.getByLabel(/Official Email/i)).toHaveValue("info@munyaka.ac.ke");
    await expect(page.getByLabel(/School Motto/i)).toHaveValue("Knowledge is Power");

    // No input anywhere on the page shows the corruption string.
    const bodyText = await page.locator("body").innerText();
    expect(bodyText).not.toContain("[object Object]");

    // The corrupted localStorage blobs were auto-repaired in place.
    const repaired = await page.evaluate(() => {
      const raw = localStorage.getItem("school_profile");
      return raw ? JSON.parse(raw) : null;
    });
    expect(repaired).not.toBeNull();
    expect(typeof repaired.schoolName).toBe("string");
    expect(repaired.schoolName).toBe("Munyaka Primary and Junior School");
    expect(repaired.schoolCode).toBe("26534178");
  });

  test("saving settings writes flat primitive fields to Firestore", async ({ page }) => {
    await installFirebaseMocks(page);
    await installAdminSession(page);

    await page.addInitScript((corrupted) => {
      localStorage.setItem("school_profile", JSON.stringify(corrupted));
      localStorage.setItem("munyaka_system_settings", JSON.stringify(corrupted));
    }, CORRUPTED_PROFILE);

    await gotoHashRoute(page, "/settings");

    await page.getByLabel(/School Name/i).fill("Sunrise Academy & Junior School");
    await page.getByRole("button", { name: /Save All Changes/i }).click();
    await expect(page.getByText(/saved securely/i)).toBeVisible();

    // The canonical Firestore doc carries flat strings only.
    const cloudDoc = await page.evaluate(() => {
      const store = (window as any).__mockFirestoreStore as Map<
        string,
        Record<string, unknown>
      >;
      return store.get("schools/munyaka-primary-js/settings/school_profile") ?? null;
    });
    expect(cloudDoc).not.toBeNull();
    expect(cloudDoc!.schoolName).toBe("Sunrise Academy & Junior School");
    expect(typeof cloudDoc!.schoolName).toBe("string");
    expect(cloudDoc!.schoolCode).toBe("26534178");
    expect(typeof cloudDoc!.motto).toBe("string");
    expect(cloudDoc!.motto).toBe("Knowledge is Power");
    expect(JSON.stringify(cloudDoc)).not.toContain("[object Object]");
  });

  test("malformed Firestore branding doc is overwritten with flat fields on load", async ({ page }) => {
    await installFirebaseMocks(page);

    await page.addInitScript((corrupted) => {
      const store = (window as any).__mockFirestoreStore as Map<
        string,
        Record<string, unknown>
      >;
      store.set("schools/munyaka-primary-js/settings/school_profile", corrupted);
    }, CORRUPTED_PROFILE);

    await page.goto("/#/login");

    // Cover page shows the unwrapped school name, not [object Object].
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(
      /Munyaka Primary and Junior School/i,
    );
    const bodyText = await page.locator("body").innerText();
    expect(bodyText).not.toContain("[object Object]");

    // The malformed cloud doc was auto-repaired with flat primitives.
    await expect
      .poll(async () =>
        page.evaluate(() => {
          const store = (window as any).__mockFirestoreStore as Map<
            string,
            Record<string, unknown>
          >;
          const doc = store.get(
            "schools/munyaka-primary-js/settings/school_profile",
          );
          return doc ? typeof doc.schoolName : "missing";
        }),
      )
      .toBe("string");
  });
});
