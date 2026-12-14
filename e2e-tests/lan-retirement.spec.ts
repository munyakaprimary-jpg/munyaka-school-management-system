import { test, expect } from "@playwright/test";

/**
 * Legacy LAN retirement regression coverage.
 *
 * The local LAN server (IP/port forms, `/api/devices/heartbeat`
 * polling, LAN presence fetches) has been removed across Admin,
 * Staff, and Jamlyan Analytics. Firestore (`Pull` / `Sync (N)`) plus
 * Teacher QR / `.json` Sync Packages are the official sync and
 * zero-internet offline backup paths.
 *
 * These tests assert the retired surfaces are gone and the official
 * offline backup path stays prominent. They run without auth where
 * possible (redirects are route-level) and never depend on seeded
 * school data.
 */

test.describe("Legacy LAN retirement", () => {
  test("legacy LAN config routes redirect away from LAN forms", async ({ page }) => {
    // /lan-config and /lan-server-config → Firestore sync settings
    await page.goto("/#/lan-config");
    await expect(page).not.toHaveURL(/#\/lan-config$/);
    await expect(page.getByText(/LAN Server Address/i)).toHaveCount(0);
    await expect(page.getByText(/Save & Test Connection/i)).toHaveCount(0);

    await page.goto("/#/lan-server-config");
    await expect(page).not.toHaveURL(/#\/lan-server-config$/);
    await expect(page.getByText(/LAN Server/i)).toHaveCount(0);

    // /teacher-lan-config → Teacher Sync Package export (QR/.json)
    await page.goto("/#/teacher-lan-config");
    await expect(page).not.toHaveURL(/#\/teacher-lan-config$/);
    await expect(page.getByText(/LAN Server Address/i)).toHaveCount(0);
  });

  test("no LAN heartbeat polling is attempted on load", async ({ page }) => {
    const lanRequests: string[] = [];
    page.on("request", (req) => {
      const url = req.url();
      if (
        url.includes("/api/devices/heartbeat") ||
        url.includes("/api/presence/heartbeat") ||
        url.includes("10.53.221.196") ||
        url.includes(":5000/api/")
      ) {
        lanRequests.push(url);
      }
    });

    await page.goto("/");
    // Give any boot-time polling a chance to fire (it must not).
    await page.waitForTimeout(3000);

    expect(lanRequests).toEqual([]);
  });

  test("leftover LAN keys in localStorage are cleared on boot", async ({ page }) => {
    await page.goto("/");
    await page.evaluate(() => {
      localStorage.setItem("lan_server_url", "http://192.168.1.100:5000");
      localStorage.setItem("munyaka_lan_server_url", "http://192.168.1.100:3001");
      localStorage.setItem("server_ip", "192.168.1.100");
    });

    await page.reload();
    await page.waitForTimeout(1000);

    const remaining = await page.evaluate(() => ({
      lan: localStorage.getItem("lan_server_url"),
      munyakaLan: localStorage.getItem("munyaka_lan_server_url"),
      serverIp: localStorage.getItem("server_ip"),
    }));
    expect(remaining.lan).toBeNull();
    expect(remaining.munyakaLan).toBeNull();
    expect(remaining.serverIp).toBeNull();
  });

  test("Jamlyan Analytics has no LAN server form", async ({ page }) => {
    await page.goto("/#/jamlyan-analytics");
    await expect(page.getByText(/LAN Server Base URL/i)).toHaveCount(0);
    await expect(page.getByText(/Save LAN URL/i)).toHaveCount(0);
    await expect(page.getByText(/Standalone LAN Wi-Fi Server/i)).toHaveCount(0);
  });

  test("Mobile settings promotes Teacher Sync Packages instead of a LAN IP form", async ({ page }) => {
    await page.goto("/#/mobile/settings");
    // LAN IP form must be gone.
    await expect(page.getByText(/Server IP Address/i)).toHaveCount(0);
    await expect(page.getByText(/Test Connection/i)).toHaveCount(0);
    // Official zero-internet backup path stays prominent.
    await expect(page.getByText(/Teacher Sync Package/i).first()).toBeVisible();
    await expect(page.getByText(/Generate Sync QR/i).first()).toBeVisible();
  });
});
