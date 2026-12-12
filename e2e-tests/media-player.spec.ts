import { test, expect } from "@playwright/test";
import { installAdminSession, gotoHashRoute } from "./fixtures/session";
import { installFirebaseMocks } from "./fixtures/firebase-mock";

test.describe("Media & Player", () => {
  test.beforeEach(async ({ page }) => {
    await installFirebaseMocks(page);
    await installAdminSession(page);
    await gotoHashRoute(page, "/media-player");
  });

  test("loads the Media & Player workspace with an empty queue", async ({ page }) => {
    await expect(page.getByRole("heading", { name: "Media & Player" })).toBeVisible();
    await expect(page.getByText("No media loaded")).toBeVisible();
    await expect(page.getByText(/Your queue is empty/i)).toBeVisible();
    await expect(page.getByTestId("media-file-input")).toBeAttached();
    await expect(page.getByTestId("media-url-input")).toBeVisible();
  });

  test("adds a YouTube link to the queue and shows the floating mini-player", async ({ page }) => {
    await page.getByTestId("media-url-input").fill("https://www.youtube.com/watch?v=dQw4w9WgXcQ");
    await page.getByTestId("media-add-url").click();

    // Track appears in the queue with its YouTube title
    await expect(page.getByTestId("media-queue")).toContainText("YouTube: dQw4w9WgXcQ");

    // Floating mini-player appears (bottom-right, z-40) with the track title
    const mini = page.getByTestId("mini-player");
    await expect(mini).toBeVisible();
    await expect(mini).toContainText("YouTube: dQw4w9WgXcQ");
  });

  test("adds a youtu.be short link and a direct stream URL", async ({ page }) => {
    await page.getByTestId("media-url-input").fill("https://youtu.be/abc123XYZ");
    await page.getByTestId("media-add-url").click();
    await expect(page.getByTestId("media-queue")).toContainText("YouTube: abc123XYZ");

    await page.getByTestId("media-url-input").fill("https://example.com/radio/stream.mp3");
    await page.getByTestId("media-add-url").click();
    await expect(page.getByTestId("media-queue")).toContainText("Stream.mp3");
  });

  test("playback persists when navigating away and back", async ({ page }) => {
    await page.getByTestId("media-url-input").fill("https://www.youtube.com/watch?v=dQw4w9WgXcQ");
    await page.getByTestId("media-add-url").click();
    await expect(page.getByTestId("mini-player")).toBeVisible();

    // Navigate to another module — the mini-player must stay mounted
    await gotoHashRoute(page, "/dashboard");
    await expect(page.getByTestId("mini-player")).toBeVisible();
    await expect(page.getByTestId("mini-player")).toContainText("YouTube: dQw4w9WgXcQ");

    // Return to the Media & Player workspace — queue is intact
    await gotoHashRoute(page, "/media-player");
    await expect(page.getByTestId("media-queue")).toContainText("YouTube: dQw4w9WgXcQ");
  });

  test("saves a stream preset to localStorage and lists it in the Library", async ({ page }) => {
    await page.getByRole("tab", { name: /Library/i }).click();

    await page.getByTestId("preset-url-input").fill("https://youtu.be/jfKfPfyJRdk");
    await page.getByTestId("preset-title-input").fill("Lofi Beats Radio");
    await page.getByTestId("preset-save-button").click();

    await expect(page.getByTestId("media-presets")).toContainText("Lofi Beats Radio");

    const stored = await page.evaluate(() =>
      localStorage.getItem("munyaka_media_presets")
    );
    expect(stored).toContain("Lofi Beats Radio");
    expect(stored).toContain("youtube-nocookie.com/embed/jfKfPfyJRdk");
  });

  test("loads a local audio file via object URL", async ({ page }) => {
    await page.getByTestId("media-file-input").setInputFiles({
      name: "morning-bell.mp3",
      mimeType: "audio/mpeg",
      buffer: Buffer.from("fake-mp3-bytes"),
    });

    await expect(page.getByTestId("media-queue")).toContainText("morning-bell");
    await expect(page.getByTestId("mini-player")).toBeVisible();
  });
});
