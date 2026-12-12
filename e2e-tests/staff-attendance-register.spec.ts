import { test, expect } from "@playwright/test";

/**
 * Staff Attendance Register unification regression spec.
 *
 * Bug: the Register read only the isolated `munyaka_master_staff_register`
 * bucket (via useStaffAttendance) with a device-local date key, so it
 * showed PRESENT: 0 / DEPARTED: 0 / EARLY DEPARTURE: 0 / NOT CHECKED IN: 18
 * even though real check-ins existed in the unified store that the
 * Attendance Monitor reads.
 *
 * This spec seeds check-ins in the shapes the app actually writes
 * (personal check-in history, teacher check-in array matched by
 * tscNumber, unified `munyaka_staff_attendance` matched by email,
 * granular check-in matched by case-insensitive fullName) and verifies:
 *   • the Register counts PRESENT / DEPARTED / EARLY DEPARTURE from the
 *     merged store and decrements NOT CHECKED IN accordingly
 *   • the Register and the Attendance Monitor agree on the same date
 *   • the EAT date selector + live sync indicator are present
 *   • admin marking in the Register updates counts immediately (no reload)
 *   • a past date with no records shows NOT CHECKED IN = full directory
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

const seedRegisterData = async (page: import("@playwright/test").Page, today: string) => {
  await page.evaluate(
    ({ today }) => {
      // Full staff directory (teaching + non-teaching) — the Register
      // covers everyone; the Monitor shows the teaching subset.
      const staff = [
        { id: "t-present", name: "Peter Present", role: "Class Teacher", systemRole: "class_teacher", department: "Grade 4", status: "Active", tscNumber: "TSC-001", email: "peter@munyaka.sc.ke" },
        { id: "t-departed", name: "Diana Departed", role: "Subject Teacher", systemRole: "subject_teacher", department: "Mathematics", status: "Active", tscNumber: "TSC-002", email: "diana@munyaka.sc.ke" },
        { id: "t-early", name: "Eve Early", role: "Class Teacher", systemRole: "class_teacher", department: "Grade 5", status: "Active", tscNumber: "TSC-003", email: "eve@munyaka.sc.ke" },
        { id: "t-absent", name: "Adam Absent", role: "ICT Teacher", systemRole: "ict_teacher", department: "ICT", status: "Active", tscNumber: "TSC-004", email: "adam@munyaka.sc.ke" },
        { id: "t-unmarked", name: "Uma Unmarked", role: "Subject Teacher", systemRole: "subject_teacher", department: "Science", status: "Active", tscNumber: "TSC-005", email: "uma@munyaka.sc.ke" },
        { id: "t-bursar", name: "Brian Bursar", role: "Bursar", systemRole: "bursar", department: "Finance", status: "Active", tscNumber: "TSC-006", email: "brian@munyaka.sc.ke" },
      ];
      localStorage.setItem("munyaka_staff_directory", JSON.stringify(staff));
      localStorage.setItem("munyaka_staff", JSON.stringify(staff));

      // Configured rules: shift end 17:00. No early-departure buffer —
      // ANY checkout strictly before 17:00 is an Early Departure, so
      // Diana's 4:45 PM checkout is Early Departure.
      localStorage.setItem(
        "munyaka_system_settings",
        JSON.stringify({
          schoolName: "Munyaka Primary",
          attendanceRules: {
            expectedArrivalTime: "07:30",
            lateThresholdMinutes: 15,
            shiftEndTime: "17:00",
          },
        }),
      );

      // 1) Personal check-in history: Peter checked in (Present).
      localStorage.setItem(
        "munyaka_staff_attendance_t-present",
        JSON.stringify({
          [today]: { morning: { status: "present", time: "07:45 AM" } },
        }),
      );

      // 2) Teacher check-in array matched by tscNumber (no id): Diana
      //    checked out 4:45 PM → Early Departure under configured rules.
      localStorage.setItem(
        "munyaka_teacher_checkins",
        JSON.stringify([
          {
            tscNumber: "TSC-002",
            staffName: "Diana Departed",
            date: today,
            checkInTime: "07:50 AM",
            checkOutTime: "04:45 PM",
          },
        ]),
      );

      // 3) Unified staff-attendance array matched by email: Brian
      //    (non-teaching) checked in → Present in the Register.
      localStorage.setItem(
        "munyaka_staff_attendance",
        JSON.stringify([
          {
            email: "brian@munyaka.sc.ke",
            fullName: "Brian Bursar",
            date: today,
            checkInTime: "08:00 AM",
          },
        ]),
      );

      // 4) Granular check-in matched by case-insensitive fullName:
      //    Eve left 1:15 PM with a reason → Early Departure.
      localStorage.setItem(
        `munyaka_checkin_${today.replace(/-/g, "")}_eve-early`,
        JSON.stringify({
          date: today,
          staffName: "eve early",
          checkInTime: "08:05 AM",
          checkOutTime: "01:15 PM",
          earlyDepartureReason: "Family emergency at home",
        }),
      );

      // 5) Adam explicitly absent (teacher attendance).
      localStorage.setItem(
        "munyaka_teacher_attendance",
        JSON.stringify([
          { id: `t-absent-${today}`, teacherId: "t-absent", date: today, status: "absent" },
        ]),
      );
    },
    { today },
  );
};

test("Staff Attendance Register reflects the unified live check-in store", async ({ page }) => {
  await signInAsAdmin(page);
  const today = await eatToday(page);
  await seedRegisterData(page, today);

  await page.goto("/staff/attendance");
  await expect(page.getByRole("heading", { name: /Staff Attendance Register/i })).toBeVisible();

  // Live sync indicator + EAT date selector (default today).
  await expect(page.getByTestId("staff-register-sync-status")).toBeVisible();
  await expect(page.getByTestId("staff-register-date")).toContainText(today);

  // Unified counts: Present = Peter + Brian (2), Early = Diana + Eve (2),
  // Departed = 0, Not Checked In = Adam (absent) + Uma (unmarked) = 2.
  await expect(page.getByTestId("staff-register-present-count")).toHaveText("2");
  await expect(page.getByTestId("staff-register-departed-count")).toHaveText("0");
  await expect(page.getByTestId("staff-register-early-count")).toHaveText("2");
  await expect(page.getByTestId("staff-register-not-checked-in-count")).toHaveText("2");

  // Rows show the derived statuses from every source.
  await expect(page.getByText("Peter Present")).toBeVisible();
  await expect(page.getByText("Diana Departed")).toBeVisible();
  await expect(page.getByText("Eve Early")).toBeVisible();
  await expect(page.getByText("Brian Bursar")).toBeVisible();
  await expect(page.getByText("Family emergency at home")).toBeVisible();

  // The Attendance Monitor agrees on the same date (teaching subset:
  // Present = Peter 1, Early = Diana + Eve 2, Absent = Adam 1).
  await page.goto("/staff/attendance-monitor");
  await expect(page.getByTestId("attendance-monitor-present-count")).toHaveText("1");
  await expect(page.getByTestId("attendance-monitor-early-count")).toHaveText("2");
  await expect(page.getByTestId("attendance-monitor-absent-count")).toHaveText("1");

  // Back on the Register, admin-marking Uma present updates the counts
  // immediately (no reload) via the shared store broadcast.
  await page.goto("/staff/attendance");
  await expect(page.getByTestId("staff-register-present-count")).toHaveText("2");
  await page.getByTestId("staff-register-mark-present-t-unmarked").click();
  await expect(page.getByTestId("staff-register-present-count")).toHaveText("3", { timeout: 10_000 });
  await expect(page.getByTestId("staff-register-not-checked-in-count")).toHaveText("1");

  // A past date with no records: everyone is NOT CHECKED IN (6 staff).
  await page.getByTestId("staff-register-date").click();
  await expect(page.getByTestId("staff-register-calendar")).toBeVisible();
  for (let i = 0; i < 80; i++) {
    await page.getByTestId("staff-register-calendar-prev").click();
  }
  await page.getByTestId("staff-register-calendar-day-2020-01-06").click();
  await expect(page.getByTestId("staff-register-calendar")).toBeHidden();
  await expect(page.getByTestId("staff-register-present-count")).toHaveText("0");
  await expect(page.getByTestId("staff-register-not-checked-in-count")).toHaveText("6");

  // Today chip brings the live register back.
  await page.getByTestId(`staff-register-recent-${today}`).click();
  await expect(page.getByTestId("staff-register-present-count")).toHaveText("3");
});
