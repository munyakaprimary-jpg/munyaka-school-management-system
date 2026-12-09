import { test, expect } from "@playwright/test";
import { installAdminSession, gotoHashRoute } from "./fixtures/session";
import { installFirebaseMocks } from "./fixtures/firebase-mock";

/**
 * Regression tests for the remaining `invalid-argument` on
 * `learners/learner-MUN-001-2023` and the pre-login Cover Page spam:
 *
 *  1. Deserialized Firestore sentinels (Timestamp / serverTimestamp
 *     shapes that round-tripped through localStorage JSON) and invalid
 *     field keys (empty, `.` `/` `[` `]` `*` `~`) must be sanitized
 *     immediately before `setDoc` so the push succeeds.
 *  2. Before sign-in (public Cover Page) background sync must NOT run:
 *     no queue flush, no Firestore writes, no sync error toasts — even
 *     when a poisoned queue already exists. After sign-in (restored
 *     session) sync activates and the queue flushes.
 */
test.describe("Firestore sentinels, invalid keys & pre-login sync gate", () => {
  test("deserialized sentinels and invalid keys are sanitized before setDoc", async ({ page }) => {
    await installFirebaseMocks(page);
    await installAdminSession(page);
    await gotoHashRoute(page, "/dashboard");
    await expect(page.getByText(/Munyaka SMS Active/i)).toBeVisible({ timeout: 15000 });

    const result = await page.evaluate(async () => {
      const store = (window as any).__mockFirestoreStore as Map<string, any>;
      const learner: any = {
        id: "learner-MUN-001-2023",
        admissionNumber: "MUN-001-2023",
        name: "Sentinel Learner",
        fullName: "Sentinel Learner",
        grade: "Grade 5",
        stream: "Blue",
        // Deserialized Firestore sentinels (localStorage JSON round-trip):
        createdAt: { seconds: 1700000000, nanoseconds: 500000000 },
        updatedAt: { _methodName: "serverTimestamp" },
        legacyTs: { _serverTimestampBehavior: { type: "estimate" } },
        // Invalid Firestore field keys (distinct prefixes so the
        // sanitized keys don't collide):
        "": "empty-key-value",
        "dot.key": "dot-key",
        "slash/key": "slash-key",
        "bracket[key]": "bracket-key",
        "star*key": "star-key",
        "tilde~key": "tilde-key",
        // Nested arrays must be wrapped, not flattened:
        scoresMatrix: [[90, 85], [70]],
      };
      localStorage.setItem(
        "munyaka_learners_directory",
        JSON.stringify([learner]),
      );
      await new Promise((r) => setTimeout(r, 2000));

      const key = Array.from(store.keys()).find(
        (k) => k.includes("learners") && k.includes("learner-MUN-001-2023"),
      );
      const queueRaw = localStorage.getItem("jamlyan_universal_sync_queue_v1");
      const queue = queueRaw ? JSON.parse(queueRaw) : [];
      return { pushed: !!key, doc: key ? store.get(key) : null, queueLength: queue.length };
    });

    expect(result.pushed).toBe(true);
    // Sentinels converted cleanly to ISO strings.
    expect(result.doc.createdAt).toBe(new Date(1700000000 * 1000 + 500).toISOString());
    expect(typeof result.doc.updatedAt).toBe("string");
    expect(typeof result.doc.legacyTs).toBe("string");
    // Invalid keys sanitized (empty → "_", forbidden chars → "_").
    expect(result.doc["_"]).toBe("empty-key-value");
    expect(result.doc["dot_key"]).toBe("dot-key");
    expect(result.doc["slash_key"]).toBe("slash-key");
    expect(result.doc["bracket_key_"]).toBe("bracket-key");
    expect(result.doc["star_key"]).toBe("star-key");
    expect(result.doc["tilde_key"]).toBe("tilde-key");
    // No raw invalid keys survive.
    expect(result.doc["dot.key"]).toBeUndefined();
    expect(result.doc["slash/key"]).toBeUndefined();
    // Nested arrays wrapped as { items: [...] }.
    expect(result.doc.scoresMatrix).toEqual([{ items: [90, 85] }, { items: [70] }]);
    expect(result.queueLength).toBe(0);
    await expect(page.getByText(/Cloud sync issue/i)).toHaveCount(0);
  });

  test("no background sync or error toasts before sign-in (Cover Page)", async ({ page }) => {
    await installFirebaseMocks(page);
    // NO admin session installed — this is the public Cover Page state.
    await page.goto("/");

    // Seed a poisoned queue item + a learner write BEFORE any sign-in.
    const seeded = await page.evaluate(async () => {
      const store = (window as any).__mockFirestoreStore as Map<string, any>;
      localStorage.setItem(
        "jamlyan_universal_sync_queue_v1",
        JSON.stringify([
          {
            id: "prelogin_1",
            moduleKey: "learners",
            collectionPath: "schools/munyaka-primary-js/learners",
            docId: "learner-PRELOGIN-1",
            action: "set",
            data: {
              id: "learner-PRELOGIN-1",
              admissionNumber: "MUN-PRELOGIN-1",
              name: "Prelogin Learner",
              fullName: "Prelogin Learner",
              average: NaN,
            },
            queuedAt: Date.now(),
          },
        ]),
      );
      localStorage.setItem(
        "munyaka_learners_directory",
        JSON.stringify([
          {
            id: "learner-PRELOGIN-2",
            admissionNumber: "MUN-PRELOGIN-2",
            name: "Queued Learner",
            fullName: "Queued Learner",
          },
        ]),
      );
      // Give reconnect handlers / debounced flush every chance to fire.
      window.dispatchEvent(new Event("online"));
      window.dispatchEvent(new Event("focus"));
      await new Promise((r) => setTimeout(r, 2500));

      const queueRaw = localStorage.getItem("jamlyan_universal_sync_queue_v1");
      const queue = queueRaw ? JSON.parse(queueRaw) : [];
      const pushedKeys = Array.from(store.keys()).filter((k) => k.includes("PRELOGIN"));
      return { queueLength: queue.length, pushedKeys };
    });

    // Nothing flushed, nothing written to Firestore before sign-in…
    expect(seeded.queueLength).toBeGreaterThan(0);
    expect(seeded.pushedKeys).toEqual([]);
    // …and no sync error toast on the Cover Page.
    await expect(page.getByText(/Cloud sync issue/i)).toHaveCount(0);

    // Now sign in (restored session) — sync activates and flushes.
    await installAdminSession(page);
    await page.reload();
    await expect(page.getByText(/Munyaka SMS Active/i)).toBeVisible({ timeout: 15000 });

    await expect
      .poll(
        async () =>
          page.evaluate(() => {
            const raw = localStorage.getItem("jamlyan_universal_sync_queue_v1");
            return raw ? JSON.parse(raw).length : 0;
          }),
        { timeout: 10000 },
      )
      .toBe(0);

    const pushed = await page.evaluate(() => {
      const store = (window as any).__mockFirestoreStore as Map<string, any>;
      return Array.from(store.keys()).filter((k) => k.includes("PRELOGIN"));
    });
    expect(pushed.length).toBeGreaterThan(0);
  });
});
