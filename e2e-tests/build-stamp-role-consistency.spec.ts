import { test, expect } from "@playwright/test";

/**
 * Build metadata & role/session consistency across environments.
 *
 * 1. The build stamp is injected at compile time via Vite `define`
 *    (`__BUILD_TIME__`) and formatted in local time — it must always render
 *    as `Build: DD Mon YYYY, hh:mm am/pm` (never a hardcoded date, never
 *    the raw ISO string, never "dev" in a production build).
 * 2. OWNER and ADMIN are the same administrative privilege level: signing
 *    in via either card must resolve to the single canonical session role
 *    `admin`, and the identity must survive a reload unchanged (no
 *    environment-dependent flips between "School Owner / OWNER" and
 *    "School Administrator / ADMIN").
 */

const ADMIN_PASSWORD = "munyaka2026";

const dismissCoverIfPresent = async (page: import("@playwright/test").Page) => {
  const proceed = page.getByRole("button", { name: /Proceed to Portal Sign In/i });
  await proceed.click({ timeout: 3_000 }).catch(() => {});
};

const signInViaCard = async (
  page: import("@playwright/test").Page,
  card: "admin" | "owner",
) => {
  await page.goto("/login");
  await page.evaluate(() => {
    localStorage.removeItem("munyaka_session");
    localStorage.removeItem("munyaka_current_user");
    localStorage.removeItem("munyaka_admin_session");
    localStorage.removeItem("isAuthenticated");
  });
  await page.goto("/login");
  await dismissCoverIfPresent(page);

  const label = card === "owner" ? /School Owner/i : /School Administrator/i;
  const tab = page.getByRole("tab", { name: label });
  await expect(tab).toBeVisible();
  await tab.click();

  const cardButton = page.getByRole("button", { name: label });
  await cardButton.click();

  await page.getByPlaceholder(/Enter your password/i).fill(ADMIN_PASSWORD);
  await page.getByRole("button", { name: /^Sign In$/i }).click();
  await page.waitForURL("**/dashboard", { timeout: 10_000 });
};

const readSession = async (page: import("@playwright/test").Page) =>
  page.evaluate(() => {
    const raw = localStorage.getItem("munyaka_session");
    return raw ? JSON.parse(raw) : null;
  });

test("build stamp shows a clean local-time build timestamp", async ({ page }) => {
  await page.goto("/login");
  await dismissCoverIfPresent(page);

  const stamp = page.getByTestId("app-build-version");
  await expect(stamp).toBeVisible();
  await expect(stamp).toContainText(/Build: \d{2} [A-Z][a-z]{2} \d{4}, \d{2}:\d{2} (am|pm)/i);
  // Never the raw ISO string or the dev fallback in a built bundle.
  await expect(stamp).not.toContainText("T00:");
  await expect(stamp).not.toContainText("dev");
});

test("OWNER and ADMIN sign-ins resolve to the same canonical admin role", async ({ page }) => {
  // ── Owner card ──────────────────────────────────────────────────────────
  // The legacy "School Owner" placeholder must normalize to the single
  // canonical admin identity — identical to the Admin card, in every
  // environment (Dyad / Vercel / APK).
  await signInViaCard(page, "owner");
  const ownerSession = await readSession(page);
  expect(ownerSession).not.toBeNull();
  expect(ownerSession.role).toBe("admin");
  expect(ownerSession.name).toBe("School Administrator");

  // Sidebar footer shows the canonical identity.
  await expect(page.locator("aside").getByText("School Administrator", { exact: true })).toBeVisible();
  await expect(page.locator("aside").getByText("ADMIN", { exact: true }).first()).toBeVisible();
  await expect(page.getByTestId("app-build-version")).toContainText(/Build:/);

  // Identity is stable across reload (session restore uses the same resolver).
  await page.reload();
  await page.waitForURL("**/dashboard", { timeout: 10_000 });
  const ownerAfterReload = await readSession(page);
  expect(ownerAfterReload.role).toBe("admin");
  expect(ownerAfterReload.name).toBe("School Administrator");

  // ── Admin card ──────────────────────────────────────────────────────────
  await signInViaCard(page, "admin");
  const adminSession = await readSession(page);
  expect(adminSession).not.toBeNull();
  expect(adminSession.role).toBe("admin");
  expect(adminSession.name).toBe("School Administrator");

  await expect(page.locator("aside").getByText("School Administrator", { exact: true })).toBeVisible();
  await expect(page.locator("aside").getByText("ADMIN", { exact: true }).first()).toBeVisible();

  await page.reload();
  await page.waitForURL("**/dashboard", { timeout: 10_000 });
  const adminAfterReload = await readSession(page);
  expect(adminAfterReload.role).toBe("admin");
  expect(adminAfterReload.name).toBe("School Administrator");

  // The canonical role AND name are identical for both cards — OWNER ≡ ADMIN.
  expect(ownerSession.role).toBe(adminSession.role);
  expect(ownerSession.name).toBe(adminSession.name);
});

test("legacy persisted 'School Owner' session self-heals to School Administrator on load", async ({ page }) => {
  // Simulate a browser that still holds a pre-fix persisted session.
  await page.goto("/login");
  await page.evaluate(() => {
    const now = Date.now();
    const legacy = {
      id: "admin-001",
      name: "School Owner",
      email: "jamesndiki@gmail.com",
      phone: "+254 700 000 000",
      role: "admin",
      avatar: "OW",
      // Valid (non-expired) timing metadata — the strict auth gate
      // expires metadata-less legacy sessions, so this fixture carries
      // fresh stamps to exercise the name self-heal path.
      issuedAt: now,
      lastActiveAt: now,
      expiresAt: now + 15 * 60 * 1000,
    };
    localStorage.setItem("munyaka_session", JSON.stringify(legacy));
    localStorage.setItem("munyaka_current_user", JSON.stringify(legacy));
    localStorage.setItem("munyaka_auth_user", JSON.stringify(legacy));
  });

  await page.goto("/dashboard");
  await page.waitForURL("**/dashboard", { timeout: 10_000 });

  // Hydration rewrites storage with the canonical identity…
  const healed = await readSession(page);
  expect(healed).not.toBeNull();
  expect(healed.name).toBe("School Administrator");
  expect(healed.role).toBe("admin");

  // …and the sidebar badge renders the canonical name, never the placeholder.
  await expect(page.locator("aside").getByText("School Administrator", { exact: true })).toBeVisible();
  await expect(page.locator("aside").getByText("School Owner", { exact: true })).toHaveCount(0);
});
