import { test, expect } from "@playwright/test";
import { installAdminSession, gotoHashRoute } from "./fixtures/session";
import { installFirebaseMocks } from "./fixtures/firebase-mock";

/**
 * Settings must sync as ONE document (`schools/{schoolId}/settings/general`),
 * never as per-field queue items. Regression coverage for the stuck
 * `settings/updated_at` / `settings/logoUrl` entries in the Sync Queue
 * modal:
 *  1. Legacy per-field queue items are purged on startup.
 *  2. A settings write queues exactly one `general` mutation.
 *  3. A timestamp-only refresh (`updated_at` change) queues nothing.
 *  4. The pushed document carries the whole blob (incl. logoUrl).
 */

const SCHOOL_ID = "munyaka-primary-js";

test.describe("Settings single-document sync", () => {
  test("legacy per-field items are purged and settings sync as one general doc", async ({ page }) => {
    await installFirebaseMocks(page);
    await installAdminSession(page);

    // Seed the legacy poison: stuck per-field settings items in the
    // universal queue + dead-letter store, exactly as seen in the wild.
    await page.addInitScript(() => {
      const legacyQueue = [
        {
          id: "legacy-1",
          moduleKey: "settings",
          collectionPath: "schools/munyaka-primary-js/settings",
          docId: "updated_at",
          action: "set",
          data: { id: "updated_at", key: "updated_at", value: "2026-12-12T10:00:00.000Z" },
          queuedAt: Date.now() - 60000,
          attempts: 3,
        },
        {
          id: "legacy-2",
          moduleKey: "settings",
          collectionPath: "schools/munyaka-primary-js/settings",
          docId: "logoUrl",
          action: "set",
          data: { id: "logoUrl", key: "logoUrl", value: "data:image/png;base64,AAAA" },
          queuedAt: Date.now() - 60000,
          attempts: 3,
        },
      ];
      localStorage.setItem("jamlyan_universal_sync_queue_v1", JSON.stringify(legacyQueue));
      localStorage.setItem(
        "jamlyan_universal_sync_dead_letter_v1",
        JSON.stringify([
          {
            moduleKey: "settings",
            collectionPath: "schools/munyaka-primary-js/settings",
            docId: "logoUrl",
            action: "set",
            code: "aborted",
            message: "signal is aborted without reason",
            attempts: 3,
            deadLetteredAt: new Date().toISOString(),
          },
        ]),
      );
      localStorage.setItem(
        "munyaka_system_settings",
        JSON.stringify({
          schoolName: "Munyaka Primary and Junior School",
          motto: "Knowledge is Power",
          logoUrl: "data:image/png;base64,iVBORw0KGgo=",
          updated_at: "2026-12-12T10:00:00.000Z",
        }),
      );
    });

    await gotoHashRoute(page, "/dashboard");
    await expect(page.getByText(/Munyaka SMS Active/i)).toBeVisible({ timeout: 15000 });

    // 1. Startup purge: no legacy per-field settings items remain queued
    //    or dead-lettered.
    const afterPurge = await page.evaluate(() => {
      const queue = JSON.parse(localStorage.getItem("jamlyan_universal_sync_queue_v1") || "[]");
      const dead = JSON.parse(localStorage.getItem("jamlyan_universal_sync_dead_letter_v1") || "[]");
      const isLegacy = (i: any) =>
        i.moduleKey === "settings" && i.docId !== "general" && String(i.collectionPath || "").endsWith("/settings");
      return {
        queuedLegacy: queue.filter(isLegacy).length,
        deadLegacy: dead.filter(isLegacy).length,
      };
    });
    expect(afterPurge.queuedLegacy).toBe(0);
    expect(afterPurge.deadLegacy).toBe(0);

    // 2. A real settings change queues exactly ONE `general` mutation
    //    (and flushes it to the single document).
    await page.evaluate(async () => {
      const raw = JSON.parse(localStorage.getItem("munyaka_system_settings") || "{}");
      raw.motto = "Knowledge is Power — Updated";
      localStorage.setItem("munyaka_system_settings", JSON.stringify(raw));
      await new Promise((r) => setTimeout(r, 1500));
    });

    const pushed = await page.evaluate((schoolId) => {
      const store = (window as any).__mockFirestoreStore as Map<string, any>;
      const general = store.get(`schools/${schoolId}/settings/general`) ?? null;
      const perField = Array.from(store.keys()).filter(
        (k) =>
          k.startsWith(`schools/${schoolId}/settings/`) &&
          !k.endsWith("/general") &&
          !k.endsWith("/munyaka_system_settings") &&
          !k.endsWith("/school_profile") &&
          !k.endsWith("/login_quote") &&
          !k.endsWith("/munyaka_rbac_matrix") &&
          !k.endsWith("/munyaka_security_settings") &&
          !k.endsWith("/munyaka_app_theme") &&
          !k.endsWith("/munyaka_idle_auto_logout_minutes") &&
          !k.endsWith("/munyaka_active_term") &&
          !k.endsWith("/munyaka_term_locked"),
      );
      return { general, perField };
    }, SCHOOL_ID);

    expect(pushed.general).not.toBeNull();
    expect(pushed.general.motto).toBe("Knowledge is Power — Updated");
    expect(pushed.general.logoUrl).toContain("data:image/png");
    expect(pushed.perField).toEqual([]);

    // 3. Timestamp-only refresh queues nothing new.
    const queueAfterPush = await page.evaluate(async () => {
      const raw = JSON.parse(localStorage.getItem("munyaka_system_settings") || "{}");
      raw.updated_at = new Date().toISOString();
      raw.updatedAt = new Date().toISOString();
      localStorage.setItem("munyaka_system_settings", JSON.stringify(raw));
      await new Promise((r) => setTimeout(r, 1200));
      const queue = JSON.parse(localStorage.getItem("jamlyan_universal_sync_queue_v1") || "[]");
      return queue.filter((q: any) => q.moduleKey === "settings").length;
    });
    expect(queueAfterPush).toBe(0);
  });
});
