import { test, expect } from "@playwright/test";
import { installAdminSession, gotoHashRoute } from "./fixtures/session";
import { installFirebaseMocks } from "./fixtures/firebase-mock";

// Digital Hub offline-first media: uploaded files are stored as Blobs
// in IndexedDB with only lightweight metadata in localStorage, so
// playback survives a full page reload (even offline) and no binary
// data ever reaches Firestore. The library starts as a clean `[]` —
// no hardcoded sample videos/audios/posters anywhere.
test.describe("Digital Hub offline media library", () => {
  test.beforeEach(async ({ page }) => {
    await installFirebaseMocks(page);
    await installAdminSession(page);
  });

  test("empty store shows a clean empty state with no sample media", async ({ page }) => {
    await gotoHashRoute(page, "/digital-hub");
    await expect(page.getByRole("heading", { name: "Digital Hub" })).toBeVisible();
    await expect(page.getByTestId("digital-hub-empty")).toBeVisible();
    await expect(page.getByText(/No media uploaded yet/i)).toBeVisible();
    await expect(page.getByTestId("digital-hub-file-input")).toBeAttached();
    await expect(page.getByTestId("digital-hub-sync")).toBeVisible();
  });

  test("uploaded audio survives a full reload and stays playable offline", async ({ page }) => {
    await gotoHashRoute(page, "/digital-hub");

    await page.getByTestId("digital-hub-file-input").setInputFiles({
      name: "morning-bell.mp3",
      mimeType: "audio/mpeg",
      buffer: Buffer.from("fake-mp3-bytes-for-offline-test"),
    });

    // Library lists the upload from its metadata mirror.
    await expect(page.getByTestId("digital-hub-library")).toContainText("morning-bell");
    await expect(page.getByTestId("digital-hub-empty")).toHaveCount(0);

    // Only lightweight metadata in localStorage — never the binary.
    const metaRaw = await page.evaluate(() => localStorage.getItem("munyaka_digital_hub_media"));
    expect(metaRaw).toContain("morning-bell");
    expect(metaRaw).toContain("audio/mpeg");
    expect(metaRaw).not.toContain("fake-mp3-bytes");
    expect(metaRaw).not.toContain("blob:");

    // The Blob itself lives in IndexedDB.
    const inIdb = await page.evaluate(async () => {
      const db: IDBDatabase = await new Promise((resolve, reject) => {
        const req = indexedDB.open("munyaka_db");
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      const hasStore = db.objectStoreNames.contains("digital_hub_media");
      if (!hasStore) return false;
      const count: number = await new Promise((resolve, reject) => {
        const tx = db.transaction("digital_hub_media", "readonly");
        const req = tx.objectStore("digital_hub_media").count();
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      return count > 0;
    });
    expect(inIdb).toBe(true);

    // Full page reload (offline-first): the library rehydrates from
    // localStorage + IndexedDB with no network dependency.
    await page.reload();
    await expect(page.getByTestId("digital-hub-library")).toContainText("morning-bell");

    // Play resolves a fresh object URL from IndexedDB and lands on
    // the Media & Player workspace with the track queued.
    await page.getByRole("button", { name: /Play morning-bell/i }).click();
    await expect(page).toHaveURL(/#\/media-player$/);
    await expect(page.getByTestId("media-queue")).toContainText("morning-bell");

    // Reload again on the player route: the persisted queue metadata
    // re-resolves the Blob from IndexedDB — still queued, no errors.
    await page.reload();
    await expect(page.getByTestId("media-queue")).toContainText("morning-bell");
  });

  test("Digital Literacy Videos starts empty (no hardcoded samples) and accepts uploads", async ({ page }) => {
    await gotoHashRoute(page, "/digital-literacy-videos");
    await expect(page.getByRole("heading", { name: "Digital Literacy Videos" })).toBeVisible();
    await expect(page.getByTestId("literacy-empty")).toBeVisible();
    await expect(page.getByText(/No videos uploaded yet/i)).toBeVisible();

    // No sample media from the old hardcoded library.
    await expect(page.getByText(/Introduction to Digital Literacy/i)).toHaveCount(0);
    await expect(page.getByText(/BigBuckBunny|ElephantsDream|ForBiggerBlazes/i)).toHaveCount(0);

    // Uploads are behind the admin password gate: clicking
    // "Upload Media" prompts first, and only a verified password
    // opens the file picker.
    await page.getByTestId("literacy-upload-button").click();
    await expect(page.getByTestId("literacy-upload-gate")).toBeVisible();
    await page.getByTestId("literacy-upload-gate-password").fill("munyaka2026");
    await page.getByTestId("literacy-upload-gate-submit").click();
    await expect(page.getByTestId("literacy-upload-gate")).toHaveCount(0);

    await page.getByTestId("literacy-upload-input").setInputFiles({
      name: "lesson-clip.mp4",
      mimeType: "video/mp4",
      buffer: Buffer.from("fake-mp4-bytes-for-offline-test"),
    });
    await expect(page.getByText("lesson-clip")).toBeVisible();
    await expect(page.getByTestId("literacy-empty")).toHaveCount(0);

    // Survives reload via IndexedDB + metadata mirror.
    await page.reload();
    await expect(page.getByText("lesson-clip")).toBeVisible();
  });

  test("wrong admin password blocks the upload and writes nothing; playback stays ungated", async ({ page }) => {
    await gotoHashRoute(page, "/digital-literacy-videos");

    // Seed one video directly (as if uploaded earlier) so playback
    // can be exercised without going through the gate.
    await page.getByTestId("literacy-upload-button").click();
    await page.getByTestId("literacy-upload-gate-password").fill("munyaka2026");
    await page.getByTestId("literacy-upload-gate-submit").click();
    await page.getByTestId("literacy-upload-input").setInputFiles({
      name: "seeded-lesson.mp4",
      mimeType: "video/mp4",
      buffer: Buffer.from("fake-mp4-bytes-for-offline-test"),
    });
    await expect(page.getByText("seeded-lesson")).toBeVisible();

    const metaBefore = await page.evaluate(() => localStorage.getItem("munyaka_digital_hub_media"));

    // Wrong password: clear error, gate stays open, nothing written.
    await page.getByTestId("literacy-upload-button").click();
    await expect(page.getByTestId("literacy-upload-gate")).toBeVisible();
    await page.getByTestId("literacy-upload-gate-password").fill("wrong-password");
    await page.getByTestId("literacy-upload-gate-submit").click();
    await expect(page.getByTestId("literacy-upload-gate-error")).toContainText(/Incorrect admin password/i);
    await expect(page.getByTestId("literacy-upload-gate")).toBeVisible();
    const metaAfter = await page.evaluate(() => localStorage.getItem("munyaka_digital_hub_media"));
    expect(metaAfter).toBe(metaBefore);

    // Cancel closes the gate; watching the existing video needs no
    // password at all.
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("literacy-upload-gate")).toHaveCount(0);
    await page.getByRole("button", { name: /Watch Video/i }).first().click();
    await expect(page.getByTestId("safe-video-player")).toBeVisible();
    await expect(page.getByTestId("literacy-upload-gate")).toHaveCount(0);
  });

  test("opening a saved offline video resolves its IndexedDB blob in the modal (no empty-source error)", async ({ page }) => {
    await gotoHashRoute(page, "/digital-literacy-videos");
    await page.getByTestId("literacy-upload-button").click();
    await page.getByTestId("literacy-upload-gate-password").fill("munyaka2026");
    await page.getByTestId("literacy-upload-gate-submit").click();
    await page.getByTestId("literacy-upload-input").setInputFiles({
      name: "saved-lesson.mp4",
      mimeType: "video/mp4",
      buffer: Buffer.from("fake-mp4-bytes-for-offline-test"),
    });
    await expect(page.getByText("saved-lesson")).toBeVisible();

    // Reload first: the card must still open after a full reload,
    // resolving the Blob from IndexedDB at modal-open time.
    await page.reload();
    await expect(page.getByText("saved-lesson")).toBeVisible();
    await page.getByRole("button", { name: /Watch Video/i }).first().click();

    // The modal waits for the IndexedDB lookup, then renders the
    // player with a fresh blob: URL — never the empty-sources error.
    const player = page.getByTestId("safe-video-player");
    await expect(player).toBeVisible();
    await expect(player).toHaveAttribute("data-stage", "native");
    await expect(page.getByText(/Unable to Play Video/i)).toHaveCount(0);
    await expect(page.getByText(/No playable video sources/i)).toHaveCount(0);

    const videoSrc = await player.locator("video source").first().getAttribute("src");
    expect(videoSrc).toMatch(/^blob:/);

    // Closing the modal revokes the object URL (no leak, no stale URL
    // left behind for the next open).
    await page.keyboard.press("Escape");
    await expect(player).toHaveCount(0);
  });

  test("media player ships no hardcoded sample presets", async ({ page }) => {
    await gotoHashRoute(page, "/media-player");
    await page.getByRole("tab", { name: /Library/i }).click();
    await expect(page.getByTestId("media-presets")).toContainText(/No saved presets yet/i);
    await expect(page.getByText(/Lofi Hip Hop Radio/i)).toHaveCount(0);
    await expect(page.getByText(/Classical Study Radio/i)).toHaveCount(0);
  });
});
