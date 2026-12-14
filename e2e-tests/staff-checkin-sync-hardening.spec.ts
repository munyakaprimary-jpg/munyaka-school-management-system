import { test, expect } from "@playwright/test";

/**
 * Staff check-in sync hardening regression spec.
 *
 * Audit findings this spec guards:
 *   • Admin marking in the Staff Attendance Register previously wrote
 *     ONLY the local master register — the mark never reached Firestore
 *     or other devices. It now also mirrors into the granular check-in
 *     store (`munyaka_checkin_<date>_<slug>`) + Firestore via
 *     `saveStaffCheckIn` (hash-deduped, single-flight, tombstone-guarded).
 *   • The granular offline queue (`jamlyan_granular_firestore_sync_queue_v3`)
 *     had NO flush trigger — offline check-ins queued forever. It now
 *     flushes on online/focus/visible + at boot, coalesced per document.
 *   • The check-in slug rule is unified in `firestoreKeys.normalizeStaffSlug`
 *     (punctuation collapses to '-'), so the local mirror key and the
 *     Firestore doc id can never diverge for names like "O'Brien".
 *
 * This spec seeds a staff directory, admin-marks a staff member absent
 * (a status with NO times — only the granular mirror can carry it to
 * other devices), and verifies:
 *   • the Register counts the mark immediately (local-first)
 *   • the granular mirror key exists with the unified slug + status
 *   • the master register row carries the absent session
 *   • a pre-seeded offline-queue entry is coalesced (latest per doc)
 *     and flushed on the `online` event without erroring the page
 */

const ADMIN_PASSWORD = "ownerpass2026";

/** EAT (Africa/Nairobi) today as YYYY-MM-DD, computed in the browser. */
const eatToday = async (page: import("@playwright/test").Page): Promise<string> =>
  page.evaluate(() => {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Africa/Nairobi",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(new Date());
    const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
    return `${get("year")}-${get("month")}-${get("day")}`;
  });

const signInAsAdmin = async (page: import("@playwright/test").Page) => {
  await page.goto("/login");
  await page.evaluate(() => localStorage.removeItem("munyaka_session"));
  await page.goto("/login");

  const adminTab = page.getByRole("tab", { name: /School Administrator/i });
  await expect(adminTab).toBeVisible();
  await adminTab.click();

  const adminCard = page.getByRole("button", { name: /School Administrator/i });
  await adminCard.click();

  await page.getByPlaceholder(/Enter your password/i).fill(ADMIN_PASSWORD);
  await page.getByRole("button", { name: /^Sign In$/i }).click();
  await page.waitForURL("**/dashboard", { timeout: 10_000 });
};

test("admin marking mirrors to the granular check-in store with the unified slug", async ({ page }) => {
  await signInAsAdmin(page);
  const today = await eatToday(page);

  await page.evaluate(
    ({ today }) => {
      const staff = [
        { id: "t-obrien", name: "Sean O'Brien", role: "Class Teacher", systemRole: "class_teacher", department: "Grade 4", status: "Active", tscNumber: "TSC-101", email: "sean@munyaka.sc.ke" },
        { id: "t-other", name: "Olivia Other", role: "Subject Teacher", systemRole: "subject_teacher", department: "Science", status: "Active", tscNumber: "TSC-102", email: "olivia@munyaka.sc.ke" },
      ];
      localStorage.setItem("munyaka_staff_directory", JSON.stringify(staff));
      localStorage.setItem("munyaka_staff", JSON.stringify(staff));

      // Pre-seed the granular offline queue with TWO snapshots of the
      // same check-in document (older + newer) — the flush must
      // coalesce to the latest payload per document.
      const docKey = `${today.replace(/-/g, "")}_sean-o-brien`;
      localStorage.setItem(
        "jamlyan_granular_firestore_sync_queue_v3",
        JSON.stringify([
          {
            type: "checkin",
            docKey,
            timestamp: Date.now() - 60_000,
            payload: { schoolId: "munyaka-primary-js", date: today, staffId: "t-obrien", staffName: "Sean O'Brien", checkInTime: "07:40 AM", checkOutTime: "", updatedAt: new Date(Date.now() - 60_000).toISOString() },
          },
          {
            type: "checkin",
            docKey,
            timestamp: Date.now(),
            payload: { schoolId: "munyaka-primary-js", date: today, staffId: "t-obrien", staffName: "Sean O'Brien", checkInTime: "07:40 AM", checkOutTime: "01:00 PM", isEarlyDeparture: true, departureStatus: "early_departure", earlyDepartureReason: "Dentist appointment", earlyDepartureTime: "01:00 PM", departureTime: "01:00 PM", updatedAt: new Date().toISOString() },
          },
        ]),
      );
    },
    { today },
  );

  await page.goto("/staff/attendance");
  await expect(page.getByRole("heading", { name: /Staff Attendance Register/i })).toBeVisible();
  await expect(page.getByText("Sean O'Brien")).toBeVisible();

  // Admin-mark Sean absent (morning session, no times). Local-first:
  // the Register must reflect it immediately.
  await page.getByTestId("staff-register-mark-absent-t-obrien").click();
  await expect(page.getByTestId("staff-register-not-checked-in-count")).toHaveText("2", { timeout: 10_000 });

  // The granular mirror must exist under the UNIFIED slug key
  // (punctuation collapsed: "Sean O'Brien" -> "sean-o-brien") and carry
  // the explicit status so other devices can classify the mark.
  const mirror = await page.evaluate((today) => {
    const key = `munyaka_checkin_${today.replace(/-/g, "")}_sean-o-brien`;
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  }, today);
  expect(mirror).not.toBeNull();
  expect(mirror.staffId).toBe("t-obrien");
  expect(mirror.status).toBe("absent");
  expect(mirror.date).toBe(today);

  // The master register row carries the absent morning session.
  const masterRow = await page.evaluate((today) => {
    const raw = localStorage.getItem(`munyaka_master_staff_register_${today}`);
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed["t-obrien"] ?? null;
  }, today);
  expect(masterRow).not.toBeNull();
  expect(masterRow.morning?.status).toBe("absent");

  // Firing `online` triggers the granular queue flush (coalesced to the
  // latest payload per document). The page must stay healthy and the
  // queue must not grow duplicate entries for the same document.
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await page.waitForTimeout(1500);
  const queueAfter = await page.evaluate(() => {
    const raw = localStorage.getItem("jamlyan_granular_firestore_sync_queue_v3");
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  });
  const seanEntries = queueAfter.filter((q: any) => String(q.docKey || "").includes("sean-o-brien"));
  // At most ONE queued entry per document after coalescing (0 once the
  // flush confirms the write; 1 while a retry is still pending).
  expect(seanEntries.length).toBeLessThanOrEqual(1);

  // Register still renders the directory after the flush round.
  await expect(page.getByText("Sean O'Brien")).toBeVisible();
  await expect(page.getByText("Olivia Other")).toBeVisible();
});
