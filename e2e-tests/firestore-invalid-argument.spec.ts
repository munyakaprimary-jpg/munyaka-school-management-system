import { test, expect } from "@playwright/test";
import { installAdminSession, gotoHashRoute } from "./fixtures/session";
import { installFirebaseMocks } from "./fixtures/firebase-mock";

/**
 * Regression test for the Firestore `invalid-argument` toast flood:
 *
 *  1. A learner record containing values Firestore rejects (undefined
 *     fields, NaN/Infinity, nested arrays, oversized base64) must be
 *     deep-sanitized before pushing — the push SUCCEEDS and no
 *     "Cloud sync issue" toast appears.
 *  2. A legacy poisoned item already sitting in the retry queue (queued
 *     before the sanitizer existed) must be sanitized on flush and
 *     pushed successfully — not retried forever.
 *  3. A genuinely non-transient failure (permission-denied) must NOT
 *     loop: the item leaves the queue (dead-lettered) and at most ONE
 *     summary toast is shown for the whole batch.
 */
test.describe("Firestore invalid-argument sanitization & retry caps", () => {
  test("poisoned learner payload is deep-sanitized and pushes without error toasts", async ({ page }) => {
    await installFirebaseMocks(page);
    await installAdminSession(page);
    await gotoHashRoute(page, "/dashboard");
    await expect(page.getByText(/Munyaka SMS Active/i)).toBeVisible({ timeout: 15000 });

    const result = await page.evaluate(async () => {
      const store = (window as any).__mockFirestoreStore as Map<string, any>;
      const learner: any = {
        id: "learner-MUN-V27Q-2022",
        admissionNumber: "MUN-V27Q-2022",
        name: "Poison Payload Learner",
        fullName: "Poison Payload Learner",
        grade: "Grade 4",
        stream: "Blue",
        // Values Firestore rejects with invalid-argument:
        middleName: undefined,
        score: NaN,
        balance: Infinity,
        debt: -Infinity,
        tags: [["nested", "array"], ["another"]],
        photoBase64: "x".repeat(950 * 1024), // > ~900 KB field guard
        callback: () => "not serializable",
      };
      localStorage.setItem(
        "munyaka_learners_directory",
        JSON.stringify([learner]),
      );
      // Debounced flush (400ms) + push.
      await new Promise((r) => setTimeout(r, 2000));

      const key = Array.from(store.keys()).find(
        (k) => k.includes("learners") && k.includes("learner-MUN-V27Q-2022"),
      );
      const doc = key ? store.get(key) : null;
      const queueRaw = localStorage.getItem("jamlyan_universal_sync_queue_v1");
      const queue = queueRaw ? JSON.parse(queueRaw) : [];
      return { pushed: !!doc, doc, queueLength: queue.length };
    });

    // The sanitized document reached Firestore…
    expect(result.pushed).toBe(true);
    // …with undefined stripped, non-finite numbers nulled, nested arrays
    // wrapped as { items: [...] }, functions dropped, oversized truncated.
    expect(result.doc.middleName).toBeUndefined();
    expect(result.doc.score).toBeNull();
    expect(result.doc.balance).toBeNull();
    expect(result.doc.debt).toBeNull();
    expect(result.doc.tags).toEqual([
      { items: ["nested", "array"] },
      { items: ["another"] },
    ]);
    expect(result.doc.callback).toBeUndefined();
    expect(result.doc.photoBase64.length).toBeLessThanOrEqual(900 * 1024);
    // …and nothing is stuck retrying.
    expect(result.queueLength).toBe(0);

    // No error toast flood.
    await expect(page.getByText(/Cloud sync issue/i)).toHaveCount(0);
  });

  test("legacy poisoned queue item is sanitized on flush instead of retrying forever", async ({ page }) => {
    await installFirebaseMocks(page);
    await installAdminSession(page);
    await gotoHashRoute(page, "/dashboard");
    await expect(page.getByText(/Munyaka SMS Active/i)).toBeVisible({ timeout: 15000 });

    const result = await page.evaluate(async () => {
      const store = (window as any).__mockFirestoreStore as Map<string, any>;
      // Seed a poisoned item exactly as the pre-fix engine would have
      // queued it (raw, unsanitized, no attempt tracking).
      const poisoned = {
        id: "legacy_1",
        moduleKey: "learners",
        collectionPath: "schools/munyaka-primary-js/learners",
        docId: "learner-MUN-WGY3-2022",
        action: "set",
        data: {
          id: "learner-MUN-WGY3-2022",
          admissionNumber: "MUN-WGY3-2022",
          name: "Legacy Poison Learner",
          fullName: "Legacy Poison Learner",
          grade: "Grade 6",
          stream: "Green",
          average: NaN,
          matrix: [[1, 2], [3]],
        },
        queuedAt: Date.now() - 3600_000,
      };
      localStorage.setItem(
        "jamlyan_universal_sync_queue_v1",
        JSON.stringify([poisoned]),
      );
      // Trigger a flush the same way reconnect handlers do.
      window.dispatchEvent(new Event("online"));
      await new Promise((r) => setTimeout(r, 2000));

      const key = Array.from(store.keys()).find(
        (k) => k.includes("learners") && k.includes("learner-MUN-WGY3-2022"),
      );
      const queueRaw = localStorage.getItem("jamlyan_universal_sync_queue_v1");
      const queue = queueRaw ? JSON.parse(queueRaw) : [];
      return { pushed: !!key, doc: key ? store.get(key) : null, queueLength: queue.length };
    });

    expect(result.pushed).toBe(true);
    expect(result.doc.average).toBeNull();
    expect(result.doc.matrix).toEqual([{ items: [1, 2] }, { items: [3] }]);
    expect(result.queueLength).toBe(0);
    await expect(page.getByText(/Cloud sync issue/i)).toHaveCount(0);
  });

  test("non-transient failures dead-letter with a single summary toast, no retry loop", async ({ page }) => {
    await installFirebaseMocks(page);
    await installAdminSession(page);
    await gotoHashRoute(page, "/dashboard");
    await expect(page.getByText(/Munyaka SMS Active/i)).toBeVisible({ timeout: 15000 });

    // Make every Firestore write fail with permission-denied (non-transient).
    await page.evaluate(() => {
      const w = window as any;
      w.__mockDenyWrites = true;
    });

    const result = await page.evaluate(async () => {
      // Seed three poisoned-by-permission items directly in the queue.
      const items = ["learner-DENY-1", "learner-DENY-2", "learner-DENY-3"].map((id, i) => ({
        id: `deny_${i}`,
        moduleKey: "learners",
        collectionPath: "schools/munyaka-primary-js/learners",
        docId: id,
        action: "set",
        data: { id, admissionNumber: id, name: `Denied ${i}`, fullName: `Denied ${i}` },
        queuedAt: Date.now(),
      }));
      localStorage.setItem("jamlyan_universal_sync_queue_v1", JSON.stringify(items));
      window.dispatchEvent(new Event("online"));
      await new Promise((r) => setTimeout(r, 2500));

      const queueRaw = localStorage.getItem("jamlyan_universal_sync_queue_v1");
      const queue = queueRaw ? JSON.parse(queueRaw) : [];
      const deadRaw = localStorage.getItem("jamlyan_universal_sync_dead_letter_v1");
      const dead = deadRaw ? JSON.parse(deadRaw) : [];
      return { queueLength: queue.length, deadCount: dead.length, deadCodes: dead.map((d: any) => d.code) };
    });

    // All three items left the retry queue immediately (non-transient)…
    expect(result.queueLength).toBe(0);
    // …and were dead-lettered with the error code recorded.
    expect(result.deadCount).toBe(3);
    expect(result.deadCodes).toEqual(["permission-denied", "permission-denied", "permission-denied"]);

    // Exactly ONE consolidated summary toast — not one per record.
    const toasts = page.getByText(/Cloud sync issue/i);
    await expect(toasts).toHaveCount(1);
    await expect(toasts.first()).toContainText(/3 records failed/i);
  });
});
