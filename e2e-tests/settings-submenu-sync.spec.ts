import { test, expect } from "@playwright/test";
import { installAdminSession, gotoHashRoute } from "./fixtures/session";
import { installFirebaseMocks } from "./fixtures/firebase-mock";

// ── System Settings submenu sync spec ───────────────────────────────────────
// Every submenu of System Settings & Preferences (School Profile, Theme &
// Appearance, Academic Setup, RBAC Roles, Security & Auth, Login Quote)
// must be normalized, persisted locally, and pushed to Firestore by
// "Save All Changes" — and remote Firestore updates must hydrate the page
// without overwriting fields the user is mid-typing.

const SCHOOL_ID = "munyaka-primary-js";

test.describe("System Settings submenu sync", () => {
  test("Save All Changes pushes every submenu to Firestore with flat primitives", async ({ page }) => {
    await installFirebaseMocks(page);
    await installAdminSession(page);

    await page.addInitScript(() => {
      localStorage.setItem(
        "munyaka_security_settings",
        JSON.stringify({
          enforceGeofence: true,
          latitude: -0.5143,
          longitude: 35.2698,
          geofenceRadiusMeters: 100,
          localhostBypass: true,
        }),
      );
      localStorage.setItem(
        "munyaka_login_quote_config",
        JSON.stringify({
          loginQuote: "Education is the most powerful weapon",
          activeLoginQuote: "Education is the most powerful weapon",
          text: "Education is the most powerful weapon",
          quote: "Education is the most powerful weapon",
          colorId: "indigo",
          textTransform: "standard",
        }),
      );
      localStorage.setItem("munyaka_login_quote", "Education is the most powerful weapon");
    });

    await gotoHashRoute(page, "/settings");

    // Edit a profile field, toggle an RBAC permission, pick a theme.
    await page.getByLabel(/School Name/i).fill("Sunrise Academy & Junior School");
    await page.getByRole("tab", { name: /RBAC Roles/i }).click();
    await page.getByText(/System Settings & RBAC/i).first().click();
    await page.getByRole("tab", { name: /Theme & Appearance/i }).click();
    await page.getByRole("button", { name: /Emerald Forest/i }).click();

    await page.getByRole("button", { name: /Save All Changes/i }).click();
    await expect(page.getByText(/saved securely/i)).toBeVisible();

    const docs = await page.evaluate((schoolId) => {
      const store = (window as any).__mockFirestoreStore as Map<string, Record<string, unknown>>;
      const get = (docId: string) => store.get(`schools/${schoolId}/settings/${docId}`) ?? null;
      return {
        blob: get("munyaka_system_settings"),
        rbac: get("munyaka_rbac_matrix"),
        theme: get("munyaka_app_theme"),
        security: get("munyaka_security_settings"),
        idle: get("munyaka_idle_auto_logout_minutes"),
        term: get("munyaka_active_term"),
        lock: get("munyaka_term_locked"),
        profile: get("school_profile"),
        quote: get("login_quote"),
      };
    }, SCHOOL_ID);

    // System settings blob — flat primitives only.
    expect(docs.blob).not.toBeNull();
    expect(docs.blob!.schoolName).toBe("Sunrise Academy & Junior School");
    expect(typeof docs.blob!.schoolName).toBe("string");
    expect(JSON.stringify(docs.blob)).not.toContain("[object Object]");
    expect(JSON.stringify(docs.blob)).not.toContain("undefined");

    // RBAC matrix doc — nested boolean map, no wrappers.
    expect(docs.rbac).not.toBeNull();
    expect(typeof docs.rbac!.HOI).toBe("object");
    expect((docs.rbac!.HOI as Record<string, unknown>).dashboard).toBe(true);
    expect(JSON.stringify(docs.rbac)).not.toContain("[object Object]");

    // Theme scalar doc.
    expect(docs.theme).not.toBeNull();
    expect(docs.theme!.value).toBe("emerald");

    // Security geofence doc — normalized numbers/booleans.
    expect(docs.security).not.toBeNull();
    expect(docs.security!.latitude).toBe(-0.5143);
    expect(docs.security!.geofenceRadiusMeters).toBe(100);
    expect(docs.security!.enforceGeofence).toBe(true);

    // Idle logout + Academic Setup scalars.
    expect(docs.idle).not.toBeNull();
    expect(docs.term).not.toBeNull();
    expect(docs.lock).not.toBeNull();

    // Public branding + quote docs (pre-login hydration targets).
    expect(docs.profile).not.toBeNull();
    expect(docs.profile!.schoolName).toBe("Sunrise Academy & Junior School");
    expect(docs.quote).not.toBeNull();
    expect(docs.quote!.loginQuote).toBe("Education is the most powerful weapon");
  });

  test("remote Firestore update hydrates settings without overwriting mid-typing edits", async ({ page }) => {
    await installFirebaseMocks(page);
    await installAdminSession(page);

    await page.addInitScript(() => {
      localStorage.setItem(
        "munyaka_system_settings",
        JSON.stringify({
          schoolName: "Munyaka Primary and Junior School",
          schoolCode: "26534178",
          address: "P.O. Box 5239-30100, Eldoret",
          phone: "+254 712 345 678",
          email: "info@munyaka.ac.ke",
          motto: "Knowledge is Power",
          currentTerm: "Term 3",
          academicYear: "2026",
          gradingSystem: "CBC 4-Point (EE, ME, AE, BE)",
          maxUploadSize: "50 MB",
          authSessionTimeout: "30 minutes",
          idleAutoLogoutMinutes: 15,
        }),
      );
    });

    await gotoHashRoute(page, "/settings");

    // Start typing a new school name (marks the field dirty).
    const nameInput = page.getByLabel(/School Name/i);
    await nameInput.fill("Typed By User Academy");

    // Simulate a remote device saving different settings: write the
    // canonical Firestore docs directly, then notify mock listeners so
    // the realtime engine's onSnapshot merge runs.
    await page.evaluate((schoolId) => {
      const store = (window as any).__mockFirestoreStore as Map<string, Record<string, unknown>>;
      store.set(`schools/${schoolId}/settings/munyaka_system_settings`, {
        id: "munyaka_system_settings",
        schoolName: "Remote Device School",
        motto: "Remote Motto",
        phone: "+254 700 000 000",
      });
      (window as any).__mockNotifyFirestore?.();
      window.dispatchEvent(new Event("munyaka:school-settings-updated"));
    }, SCHOOL_ID);

    // The field being typed keeps the user's value…
    await expect(nameInput).toHaveValue("Typed By User Academy");
    // …while untouched fields hydrate from the remote update.
    await expect(page.getByLabel(/School Motto/i)).toHaveValue("Remote Motto");
  });
});
