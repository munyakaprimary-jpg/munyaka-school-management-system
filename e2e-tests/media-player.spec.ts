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

  test("adds a YouTube link to the queue; mini-player stays hidden on this route", async ({ page }) => {
    await page.getByTestId("media-url-input").fill("https://www.youtube.com/watch?v=dQw4w9WgXcQ");
    await page.getByTestId("media-add-url").click();

    // Track appears in the queue with its YouTube title
    await expect(page.getByTestId("media-queue")).toContainText("YouTube: dQw4w9WgXcQ");

    // The floating mini-player must NOT render while on the Media & Player
    // route — only the main stage player is visible/active here.
    await expect(page.getByTestId("mini-player")).toHaveCount(0);
  });

  test("adds a youtu.be short link and a direct stream URL", async ({ page }) => {
    await page.getByTestId("media-url-input").fill("https://youtu.be/abc123XYZ");
    await page.getByTestId("media-add-url").click();
    await expect(page.getByTestId("media-queue")).toContainText("YouTube: abc123XYZ");

    await page.getByTestId("media-url-input").fill("https://example.com/radio/stream.mp3");
    await page.getByTestId("media-add-url").click();
    await expect(page.getByTestId("media-queue")).toContainText("Stream.mp3");
  });

  test("playback persists when navigating away and back; mini-player docks off-route", async ({ page }) => {
    await page.getByTestId("media-url-input").fill("https://www.youtube.com/watch?v=dQw4w9WgXcQ");
    await page.getByTestId("media-add-url").click();
    await expect(page.getByTestId("media-queue")).toContainText("YouTube: dQw4w9WgXcQ");

    // Navigate to another module — the floating mini-player docks back
    // automatically without interrupting playback.
    await gotoHashRoute(page, "/dashboard");
    await expect(page.getByTestId("mini-player")).toBeVisible();
    await expect(page.getByTestId("mini-player")).toContainText("YouTube: dQw4w9WgXcQ");

    // Return to the Media & Player workspace — queue intact, mini-player hidden again.
    await gotoHashRoute(page, "/media-player");
    await expect(page.getByTestId("media-queue")).toContainText("YouTube: dQw4w9WgXcQ");
    await expect(page.getByTestId("mini-player")).toHaveCount(0);
  });

  test("floating mini-player is a compact 320px corner widget with a 56px pill mode", async ({ page }) => {
    await page.getByTestId("media-url-input").fill("https://www.youtube.com/watch?v=dQw4w9WgXcQ");
    await page.getByTestId("media-add-url").click();
    await expect(page.getByTestId("media-queue")).toContainText("YouTube: dQw4w9WgXcQ");

    // Off-route the mini-player docks as a compact corner widget.
    await gotoHashRoute(page, "/dashboard");
    const mini = page.getByTestId("mini-player");
    await expect(mini).toBeVisible();

    const box = await mini.boundingBox();
    expect(box).not.toBeNull();
    // 320px max width (allow 1px rounding) — never stretches across the page.
    expect(box!.width).toBeLessThanOrEqual(321);

    // Minimize to pill: slim 56px-tall audio-only bar.
    await mini.getByRole("button", { name: "Minimize player" }).click();
    const pill = page.getByTestId("mini-player-pill");
    await expect(pill).toBeVisible();
    const pillBox = await pill.boundingBox();
    expect(pillBox).not.toBeNull();
    expect(pillBox!.height).toBeLessThanOrEqual(57);
    await expect(pill).toContainText("YouTube: dQw4w9WgXcQ");

    // "Show Video" expands back out of pill mode.
    await pill.getByRole("button", { name: "Show video" }).click();
    await expect(page.getByTestId("mini-player-pill")).toHaveCount(0);
    await expect(mini).toBeVisible();
  });

  test("exactly one <video> element exists and it moves between stage and mini-player hosts", async ({ page }) => {
    // Load a local video file (object URL, fully offline).
    await page.getByTestId("media-file-input").setInputFiles({
      name: "lesson-clip.mp4",
      mimeType: "video/mp4",
      buffer: Buffer.from("fake-mp4-bytes"),
    });
    await expect(page.getByTestId("media-queue")).toContainText("lesson-clip");

    // Expand the stage preview — the single shared <video> portals into it.
    await page.getByRole("button", { name: "Toggle video preview" }).click();
    await expect(page.getByTestId("media-stage")).toBeVisible();
    await expect(page.locator("video")).toHaveCount(1);
    await expect(page.getByTestId("media-stage").locator("video")).toHaveCount(1);

    // Navigate away — the SAME single <video> must now live in the
    // mini-player host (never two competing elements, never a frozen 0:00).
    await gotoHashRoute(page, "/dashboard");
    await expect(page.getByTestId("mini-player")).toBeVisible();
    await expect(page.locator("video")).toHaveCount(1);
    await expect(page.getByTestId("mini-video-host").locator("video")).toHaveCount(1);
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
    // Still on the Media & Player route — mini-player remains hidden.
    await expect(page.getByTestId("mini-player")).toHaveCount(0);
  });
});
