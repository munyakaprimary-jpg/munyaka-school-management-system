import { test, expect } from "@playwright/test";
import { installAdminSession, gotoHashRoute } from "./fixtures/session";
import { installFirebaseMocks } from "./fixtures/firebase-mock";

/**
 * Regression test for the persistent banner:
 *   "Cloud sync issue: 12 records failed to sync (invalid-argument).
 *    First: Push learners/learner-MUN-001-2023."
 *
 * Root cause: `pushMutation` built the document reference from the
 * COLLECTION path only (`schools/munyaka-primary-js/learners` — 3
 * segments) and never appended the `docId`. Firestore `doc()` requires
 * an even number of segments, so EVERY push threw `invalid-argument`
 * before `setDoc` was reached — no payload sanitization could save it.
 * The mock's `doc()` accepted any segment count, which is why earlier
 * specs never caught it; the mock now enforces real path rules.
 *
 * Also covered: the hardened sanitizer (reserved `__name__` keys,
 * lone-surrogate strings, RegExp/Error values, oversized nested
 * strings), quarantine of a legacy item with an unusable path, and the
 * summary toast surfacing the real Firebase `err.message`.
 */
test.describe("RealtimeSync doc path & invalid-argument quarantine", () => {
  test("learner-MUN-001-2023 pushes to the full document path with a poisoned payload", async ({ page }) => {
    await installFirebaseMocks(page);
    await installAdminSession(page);
    await gotoHashRoute(page, "/dashboard");
    await expect(page.getByText(/Munyaka SMS Active/i)).toBeVisible({ timeout: 15000 });

    const result = await page.evaluate(async () => {
      const store = (window as any).__mockFirestoreStore as Map<string, any>;
      const learner: any = {
        id: "learner-MUN-001-2023",
        admissionNumber: "MUN-001-2023",
        name: "Path Bug Learner",
        fullName: "Path Bug Learner",
        grade: "Grade 5",
        stream: "Blue",
        // Hardened-sanitizer cases:
        __name__: "reserved-key-value",
        note: "lone surrogate: \uD800 end",
        pattern: /abc/gi,
        failure: new Error("boom"),
        nested: { blob: "y".repeat(950 * 1024) }, // oversized at depth
        matrix: [[1, 2], [3]],
        average: NaN,
      };
      localStorage.setItem(
        "munyaka_learners_directory",
        JSON.stringify([learner]),
      );
      await new Promise((r) => setTimeout(r, 2500));

      // The document must land at the FULL path including the docId —
      // not at the bare collection path (the old bug).
      const exactKey = "schools/munyaka-primary-js/learners/learner-MUN-001-2023";
      const collectionKey = "schools/munyaka-primary-js/learners";
      const queueRaw = localStorage.getItem("jamlyan_universal_sync_queue_v1");
      const queue = queueRaw ? JSON.parse(queueRaw) : [];
      return {
        pushedAtExactPath: store.has(exactKey),
        pushedAtCollectionPath: store.has(collectionKey),
        doc: store.get(exactKey) || null,
        queueLength: queue.length,
      };
    });

    expect(result.pushedAtExactPath).toBe(true);
    expect(result.pushedAtCollectionPath).toBe(false);
    // Reserved key neutralized, lone surrogate stripped, RegExp/Error
    // dropped, nested oversized string truncated, nested array wrapped.
    expect(result.doc.__name__).toBeUndefined(); // "__name__" → "field___name__"
    expect(result.doc.field___name__).toBe("reserved-key-value");
    expect(result.doc.note).toBe("lone surrogate:  end");
    expect(result.doc.pattern).toBeUndefined();
    expect(result.doc.failure).toBeUndefined();
    expect(result.doc.nested.blob.length).toBeLessThanOrEqual(900 * 1024);
    expect(result.doc.matrix).toEqual([{ items: [1, 2] }, { items: [3] }]);
    expect(result.doc.average).toBeNull();
    expect(result.queueLength).toBe(0);
    await expect(page.getByText(/Cloud sync issue/i)).toHaveCount(0);
  });

  test("legacy queue item with an unusable path is quarantined, not retried forever", async ({ page }) => {
    await installFirebaseMocks(page);
    await installAdminSession(page);
    await gotoHashRoute(page, "/dashboard");
    await expect(page.getByText(/Munyaka SMS Active/i)).toBeVisible({ timeout: 15000 });

    const result = await page.evaluate(async () => {
      // Empty docId segment — the path can never be valid. The engine
      // must dead-letter it immediately (invalid-argument is
      // non-transient) instead of retrying on every flush.
      const bad = {
        id: "badpath_1",
        moduleKey: "learners",
        collectionPath: "schools/munyaka-primary-js/learners",
        docId: "",
        action: "set",
        data: { id: "", name: "No Id Learner", fullName: "No Id Learner" },
        queuedAt: Date.now(),
      };
      localStorage.setItem(
        "jamlyan_universal_sync_queue_v1",
        JSON.stringify([bad]),
      );
      window.dispatchEvent(new Event("online"));
      await new Promise((r) => setTimeout(r, 2500));

      const queueRaw = localStorage.getItem("jamlyan_universal_sync_queue_v1");
      const queue = queueRaw ? JSON.parse(queueRaw) : [];
      const deadRaw = localStorage.getItem("jamlyan_universal_sync_dead_letter_v1");
      const dead = deadRaw ? JSON.parse(deadRaw) : [];
      const lastErrRaw = localStorage.getItem("jamlyan_universal_sync_last_error_v1");
      const lastErr = lastErrRaw ? JSON.parse(lastErrRaw) : null;
      return { queueLength: queue.length, dead, lastErr };
    });

    // Quarantined: out of the retry queue, into the dead-letter store…
    expect(result.queueLength).toBe(0);
    expect(result.dead.length).toBe(1);
    expect(result.dead[0].code).toBe("invalid-argument");
    // …with the REAL error message recorded (not just the code)…
    expect(result.dead[0].message).toMatch(/Invalid Firestore document path/i);
    // …and the diagnostic last-error carries the message too.
    expect(result.lastErr.message).toMatch(/Invalid Firestore document path/i);

    // The banner/toast surfaces the actual message for diagnosis.
    const toasts = page.getByText(/Cloud sync issue/i);
    await expect(toasts).toHaveCount(1);
    await expect(toasts.first()).toContainText(/Invalid Firestore document path/i);
  });
});
