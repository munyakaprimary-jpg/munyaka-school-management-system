import { Page } from "@playwright/test";

export const ADMIN_SESSION = {
  role: "admin",
  email: "admin@munyaka.edu",
  name: "Admin User",
  permissions: ["all"],
};

export async function installAdminSession(page: Page) {
  await page.addInitScript((session) => {
    // Sessions must carry fresh timing metadata (issuedAt / lastActiveAt /
    // expiresAt) — the strict auth gate treats metadata-less legacy
    // sessions as expired and requires a fresh access-code login.
    const now = Date.now();
    const stamped = {
      ...session,
      issuedAt: now,
      lastActiveAt: now,
      expiresAt: now + 15 * 60 * 1000,
    };
    localStorage.setItem("munyaka_current_auth_role", JSON.stringify(stamped.role));
    localStorage.setItem("munyaka_session", JSON.stringify(stamped));
    localStorage.setItem("munyaka_auth_state", JSON.stringify({ isAuthenticated: true, user: stamped }));
  }, ADMIN_SESSION);
}

export async function gotoHashRoute(page: Page, path: string) {
  // Ensure path starts with /
  const cleanPath = path.startsWith("/") ? path : "/" + path;
  await page.goto("/#" + cleanPath);
}
