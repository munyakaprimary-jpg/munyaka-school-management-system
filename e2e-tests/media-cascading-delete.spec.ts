import { test, expect } from "@playwright/test";
import { installAdminSession, gotoHashRoute } from "./fixtures/session";
import { installFirebaseMocks } from "./fixtures/firebase-mock";

// Unified cascading delete: clicking the trash icon in EITHER the
// Media Library (Digital Hub) or Digital Literacy Videos must remove
// the item from ALL stores in one flow — IndexedDB Blob, the
// localStorage metadata mirror, React state (counts update with no
// refresh) — and record a Firestore tombstone + queued remote delete
// so a later manual "Sync Now" can never resurrect it.
test.describe("Unified cascading media delete", () => {
  test.beforeEach(async ({ page }) => {
    await installFirebaseMocks(page);
    await installAdminSession(page);
  });

  async function uploadVideo(page: any, name: string) {
    await gotoHashRoute(page, "/digital-literacy-videos");
    await page.getByTestId("literacy-upload-button").click();
    await page.getByTestId("literacy-upload-gate-password").fill("munyaka2026");
    await page.getByTestId("literacy-upload-gate-submit").click();
    await page.getByTestId("literacy-upload-input").setInputFiles({
      name,
      mimeType: "video/mp4",
      buffer: Buffer.from("fake-mp4-bytes-for-delete-test"),
    });
    await expect(page.getByText(name.replace(/\.mp4$/, ""))).toBeVisible();
  }

  test("deleting in Digital Literacy Videos removes it from the Media Library everywhere", async ({ page }) => {
    await uploadVideo(page, "parade-clip.mp4");

    // Sanity: the Media Library shows the file before deletion.
    await gotoHashRoute(page, "/digital-hub");
    await expect(page.getByTestId("digital-hub-library")).toContainText("parade-clip");
    await expect(page.getByText(/1 File Saved/i)).toBeVisible();

    // Delete from Digital Literacy Videos (the reported bug path).
    await gotoHashRoute(page, "/digital-literacy-videos");
    await expect(page.getByText("parade-clip")).toBeVisible();
    await page.getByTestId("literacy-delete-video").first().click();

    // Grid updates immediately — no refresh, empty state returns.
    await expect(page.getByTestId("literacy-empty")).toBeVisible();
    await expect(page.getByText("parade-clip")).toHaveCount(0);

    // localStorage mirror no longer carries the item.
    const metaRaw = await page.evaluate(() => localStorage.getItem("munyaka_digital_hub_media"));
    expect(metaRaw ?? "").not.toContain("parade-clip");

    // IndexedDB Blob is gone.
    const idbCount = await page.evaluate(async () => {
      const db: IDBDatabase = await new Promise((resolve, reject) => {
        const req = indexedDB.open("munyaka_db");
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      if (!db.objectStoreNames.contains("digital_hub_media")) return 0;
      return await new Promise<number>((resolve, reject) => {
        const tx = db.transaction("digital_hub_media", "readonly");
        const req = tx.objectStore("digital_hub_media").count();
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
    });
    expect(idbCount).toBe(0);

    // Tombstone recorded + remote delete queued for the next sync.
    const tombstones = await page.evaluate(() => localStorage.getItem("munyaka_deleted_tombstones_v1"));
    expect(tombstones ?? "").toContain("digital_hub_media");
    const queue = await page.evaluate(() => localStorage.getItem("jamlyan_universal_sync_queue_v1"));
    expect(queue ?? "").toContain("digital_hub_media");
    expect(queue ?? "").toContain('"delete"');

    // Media Library now shows 0 Files Saved — the exact reported bug.
    await gotoHashRoute(page, "/digital-hub");
    await expect(page.getByTestId("digital-hub-empty")).toBeVisible();
    await expect(page.getByText(/0 Files Saved/i)).toBeVisible();
    await expect(page.getByText("parade-clip")).toHaveCount(0);

    // Survives a full reload (no resurrection from any store).
    await page.reload();
    await expect(page.getByTestId("digital-hub-empty")).toBeVisible();
    await expect(page.getByText(/0 Files Saved/i)).toBeVisible();
  });

  test("deleting in the Media Library removes it from Digital Literacy Videos too", async ({ page }) => {
    await uploadVideo(page, "hub-clip.mp4");

    await gotoHashRoute(page, "/digital-hub");
    await expect(page.getByTestId("digital-hub-library")).toContainText("hub-clip");
    await page.getByRole("button", { name: /Delete hub-clip/i }).click();

    // Count drops to 0 immediately, no refresh.
    await expect(page.getByTestId("digital-hub-empty")).toBeVisible();
    await expect(page.getByText(/0 Files Saved/i)).toBeVisible();

    // And the video is gone from Digital Literacy Videos as well.
    await gotoHashRoute(page, "/digital-literacy-videos");
    await expect(page.getByTestId("literacy-empty")).toBeVisible();
    await expect(page.getByText("hub-clip")).toHaveCount(0);
  });

  test("duplicate metadata entries for the same id render only once", async ({ page }) => {
    await gotoHashRoute(page, "/digital-hub");
    // Seed a duplicated mirror (same id twice) as a stale sync could.
    await page.evaluate(() => {
      const item = {
        id: "dhmedia-dup-test",
        title: "dup-clip",
        type: "video",
        mimeType: "video/mp4",
        size: 1024,
        createdAt: new Date().toISOString(),
      };
      localStorage.setItem("munyaka_digital_hub_media", JSON.stringify([item, item]));
      window.dispatchEvent(new Event("munyaka:digital-hub-media-updated"));
    });
    await expect(page.getByTestId("digital-hub-library")).toContainText("dup-clip");
    await expect(page.getByText(/1 File Saved/i)).toBeVisible();
    await expect(page.getByRole("button", { name: /Delete dup-clip/i })).toHaveCount(1);
  });
});
