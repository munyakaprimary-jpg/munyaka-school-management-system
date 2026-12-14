import { test, expect } from "@playwright/test";
import { installAdminSession, gotoHashRoute } from "./fixtures/session";
import { installFirebaseMocks } from "./fixtures/firebase-mock";

/**
 * REST cloud pull (SDK-stall-proof live sync):
 *  1. A cloud-only learner (written by "another device" straight into
 *     the mock Firestore store, with NO listener notification) is
 *     pulled into localStorage by the background REST poll / focus
 *     pull — no manual Universal Sync run, no reload.
 *  2. An empty cloud collection NEVER wipes local records (anti-wipe
 *     guard): after the pull, the locally-known learner survives.
 *  3. A newer cloud version of an existing record wins by `updatedAt`.
 *
 * The mock's `getDocsFromServer` is not stubbed, so the engine's SDK
 * read fails fast and the REST fallback path is exercised — the same
 * path that rescues Dyad/Electron when the SDK stream stalls. The
 * REST `fetch` is intercepted and answered from the mock store.
 */
test.describe("REST cloud pull merges online entries automatically", () => {
  test("cloud-only learner appears locally without manual sync; empty cloud never wipes", async ({ page }) => {
    await installFirebaseMocks(page);
    await installAdminSession(page);
    await gotoHashRoute(page, "/dashboard");
    await expect(page.getByText(/Munyaka SMS Active/i)).toBeVisible({ timeout: 15000 });

    // Seed a local learner (as if entered on this device earlier).
    await page.evaluate(() => {
      localStorage.setItem(
        "munyaka_learners_directory",
        JSON.stringify([
          {
            id: "learner-local-1",
            admissionNumber: "MUN-LOCAL-001",
            name: "Local Learner",
            fullName: "Local Learner",
            grade: "Grade 4",
            stream: "Blue",
            updatedAt: "2026-01-01T00:00:00.000Z",
          },
        ]),
      );
    });

    // Intercept the Firestore REST list call and answer from the mock
    // store — simulating the live browser/Vercel app's cloud state.
    await page.route("**/firestore.googleapis.com/**", async (route) => {
      const url = route.request().url();
      const match = url.match(/\/documents\/(.+?)\?key=/);
      const collectionPath = match ? decodeURIComponent(match[1]) : "";
      const body = await route.request().postDataJSON().catch(() => null);
      void body;
      const docs = await page.evaluate((path) => {
        const store = (window as any).__mockFirestoreStore as Map<string, any>;
        const out: any[] = [];
        if (!store) return out;
        for (const [key, val] of store.entries()) {
          if (!key.startsWith(path + "/")) continue;
          const rest = key.slice(path.length + 1);
          if (rest.includes("/")) continue;
          const fields: Record<string, any> = {};
          for (const [k, v] of Object.entries(val || {})) {
            if (typeof v === "string") fields[k] = { stringValue: v };
            else if (typeof v === "number") fields[k] = Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
            else if (typeof v === "boolean") fields[k] = { booleanValue: v };
            else if (v === null) fields[k] = { nullValue: null };
            else fields[k] = { stringValue: String(v) };
          }
          out.push({ name: `projects/munyaka-school-portal/databases/(default)/documents/${key}`, fields });
        }
        return out;
      }, collectionPath);
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ documents: docs }),
      });
    });

    // "Another device" (live browser) writes a NEW learner + a NEWER
    // version of the local one directly to the cloud store — no
    // listener notification, exactly like a stalled SDK stream.
    await page.evaluate(() => {
      const store = (window as any).__mockFirestoreStore as Map<string, any>;
      store.set("schools/munyaka-primary-js/learners/learner-cloud-9", {
        id: "learner-cloud-9",
        admissionNumber: "MUN-CLOUD-009",
        name: "Cloud Entered Learner",
        fullName: "Cloud Entered Learner",
        grade: "Grade 6",
        stream: "Green",
        updatedAt: new Date().toISOString(),
      });
      store.set("schools/munyaka-primary-js/learners/learner-local-1", {
        id: "learner-local-1",
        admissionNumber: "MUN-LOCAL-001",
        name: "Local Learner Renamed Online",
        fullName: "Local Learner Renamed Online",
        grade: "Grade 4",
        stream: "Blue",
        updatedAt: new Date().toISOString(),
      });
    });

    // Trigger the focus pull (the same path the background safety poll
    // uses). Automatic pulls are debounced/throttled for the read
    // budget, so allow time for the debounce + pull to complete.
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));

    await expect
      .poll(
        async () =>
          page.evaluate(() => {
            const raw = localStorage.getItem("munyaka_learners_directory") || "[]";
            const list = JSON.parse(raw);
            return list.map((l: any) => l.admissionNumber || l.id);
          }),
        { timeout: 15000 },
      )
      .toContain("MUN-CLOUD-009");

    const after = await page.evaluate(() => {
      const raw = localStorage.getItem("munyaka_learners_directory") || "[]";
      const list = JSON.parse(raw);
      const renamed = list.find((l: any) => l.id === "learner-local-1");
      return { count: list.length, renamedName: renamed?.name || renamed?.fullName || null };
    });
    // Newer cloud version won by updatedAt…
    expect(after.renamedName).toBe("Local Learner Renamed Online");
    // …and nothing was wiped (merge, not replace).
    expect(after.count).toBeGreaterThanOrEqual(2);

    // Anti-wipe: clear the cloud learners collection entirely and pull
    // again — local records must survive untouched. Automatic pulls are
    // throttled (60s gap) for the read budget, so drive the second pull
    // through the manual header Pull button, which always bypasses the
    // throttle.
    await page.evaluate(() => {
      const store = (window as any).__mockFirestoreStore as Map<string, any>;
      for (const key of Array.from(store.keys())) {
        if (key.startsWith("schools/munyaka-primary-js/learners/")) store.delete(key);
      }
    });
    await page.getByTestId("header-pull-button").click();
    await expect(page.getByText("Pulled latest school data from cloud")).toBeVisible({ timeout: 15_000 });

    const survived = await page.evaluate(() => {
      const raw = localStorage.getItem("munyaka_learners_directory") || "[]";
      const list = JSON.parse(raw);
      return list.map((l: any) => l.admissionNumber || l.id);
    });
    expect(survived).toContain("MUN-CLOUD-009");
    expect(survived).toContain("MUN-LOCAL-001");
  });
});
