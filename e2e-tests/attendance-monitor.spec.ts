import { test, expect } from "@playwright/test";

/**
 * Attendance Monitor aggregation regression spec.
 *
 * Bug: the monitor built rows from the staff directory with a hardcoded
 * "Not Marked" status, so PRESENT / DEPARTED / EARLY DEPARTURE always
 * showed 0 even when attendance records existed.
 *
 * This spec seeds real attendance records in the shapes the app actually
 * writes (master staff register, teacher attendance clock-in/out with a
 * DD/MM/YYYY date, granular check-in, learner roll-call) and verifies:
 *   • PRESENT counts checked-in staff without checkout
 *   • DEPARTED counts staff checked out at/after the configured shift end
 *   • EARLY DEPARTURE counts staff who left strictly before the shift end
 *     (no buffer window — any pre-shift-end checkout is early)
 *   • date formats are normalized (DD/MM/YYYY matches the YYYY-MM-DD query)
 *   • the diagnostics panel shows the active query date + per-source counts
 *   • the active staff rules (settings.attendanceRules) are displayed and
 *     drive the classification (custom shift end)
 *   • the staff/learner view toggle + active-date indicator are shown
 *   • Refresh re-reads local state and runs a sync check
 *   • an empty date shows clear fallback guidance instead of silent zeros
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

const seedMonitorData = async (page: import("@playwright/test").Page, today: string) => {
  await page.evaluate(
    ({ today }) => {
      const [y, m, d] = today.split("-");
      const dmy = `${d}/${m}/${y}`; // DD/MM/YYYY variant of today

      // Teaching staff directory (monitor rows are built from this).
      const staff = [
        { id: "t-present", name: "Peter Present", role: "Class Teacher", systemRole: "class_teacher", department: "Grade 4", status: "Active" },
        { id: "t-departed", name: "Diana Departed", role: "Subject Teacher", systemRole: "subject_teacher", department: "Mathematics", status: "Active" },
        { id: "t-early", name: "Eve Early", role: "Class Teacher", systemRole: "class_teacher", department: "Grade 5", status: "Active" },
        { id: "t-absent", name: "Adam Absent", role: "ICT Teacher", systemRole: "ict_teacher", department: "ICT", status: "Active" },
        { id: "t-unmarked", name: "Uma Unmarked", role: "Subject Teacher", systemRole: "subject_teacher", department: "Science", status: "Active" },
      ];
      localStorage.setItem("munyaka_staff_directory", JSON.stringify(staff));
      localStorage.setItem("munyaka_staff", JSON.stringify(staff));

      // 1) Master staff register: Peter checked in (present, no checkout).
      localStorage.setItem(
        `munyaka_master_staff_register_${today}`,
        JSON.stringify({
          "t-present": {
            staffId: "t-present",
            staffName: "Peter Present",
            role: "Class Teacher",
            date: today,
            morning: { status: "present", time: "07:45 AM" },
          },
        }),
      );

      // 1b) Configured staff rules (settings.attendanceRules): shift end
      //     17:00. There is NO early-departure buffer — ANY checkout
      //     strictly before 17:00 is an Early Departure. Diana's 4:45 PM
      //     checkout is AFTER the legacy 15:30 cutoff but BEFORE 17:00,
      //     so she must classify as Early Departure under the configured
      //     rules — proving the monitor reads them.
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

      // 2) Teacher attendance: Diana checked out at 4:45 PM — before the
      //    configured 17:00 shift end (Early Departure) — date stored
      //    as DD/MM/YYYY.
      localStorage.setItem(
        "munyaka_teacher_attendance",
        JSON.stringify([
          {
            id: `t-departed-${today}`,
            teacherId: "t-departed",
            date: dmy,
            status: "present",
            arrivalTime: "07:50 AM",
            departureTime: "04:45 PM",
          },
          // Adam explicitly absent.
          {
            id: `t-absent-${today}`,
            teacherId: "t-absent",
            date: today,
            status: "absent",
          },
        ]),
      );

      // 3) Granular check-in: Eve left at 1:15 PM (before shift end) with
      //    an early-departure reason.
      localStorage.setItem(
        `munyaka_checkin_${today.replace(/-/g, "")}_eve-early`,
        JSON.stringify({
          date: today,
          staffId: "t-early",
          staffName: "Eve Early",
          checkInTime: "08:05 AM",
          checkOutTime: "01:15 PM",
          earlyDepartureReason: "Family emergency at home",
        }),
      );

      // 4) Learner roll-call for the same date (separate diagnostic bucket).
      localStorage.setItem(
        "roll_call_records",
        JSON.stringify({
          [`${today}_Grade 4_Yellow`]: {
            date: today,
            grade: "Grade 4",
            stream: "Yellow",
            students: {
              s1: { morning: "P", afternoon: "P" },
              s2: { morning: "P", afternoon: "A" },
              s3: { morning: "L", afternoon: "P" },
            },
          },
        }),
      );
    },
    { today },
  );
};

test("Attendance Monitor aggregates real records into PRESENT / DEPARTED / EARLY DEPARTURE", async ({ page }) => {
  await signInAsAdmin(page);
  const today = await eatToday(page);
  await seedMonitorData(page, today);
  await page.goto("/staff/attendance-monitor");

  await expect(page.getByRole("heading", { name: /Attendance Monitor/i })).toBeVisible();

  // Diagnostics show the active query date (EAT today) and matched counts.
  const diagnostics = page.getByTestId("attendance-monitor-diagnostics");
  await expect(diagnostics).toBeVisible();
  await expect(diagnostics).toContainText(`Active query date:`);
  await expect(diagnostics).toContainText(today);
  await expect(diagnostics).toContainText(/Staff records matched:/);
  await expect(diagnostics).toContainText(/Master staff register: 1 matched/);
  await expect(diagnostics).toContainText(/Teacher attendance: 2 matched/);
  await expect(diagnostics).toContainText(/Granular check-ins \(local\): 1 matched/);
  // Learner bucket is reported separately, not mixed into staff counts.
  await expect(diagnostics).toContainText(/Learner roll-call/);
  await expect(diagnostics).toContainText(/Marked learners/);

  // Active rules panel shows the configured determinants.
  const rulesPanel = page.getByTestId("attendance-monitor-rules");
  await expect(rulesPanel).toBeVisible();
  await expect(rulesPanel).toContainText("17:00");
  await expect(rulesPanel).toContainText("07:30");

  // Active-date indicator + matching-records count (staff view).
  const activeDate = page.getByTestId("attendance-monitor-active-date");
  await expect(activeDate).toContainText(today);
  await expect(activeDate).toContainText(/4 matching records/);

  // Stat cards reflect the seeded records (previously all stuck at 0).
  // Diana (4:45 PM) is EARLY under the configured 17:00 shift end (any
  // checkout before shift end = Early Departure), so
  // Early Departure = 2 (Diana + Eve) and Departed = 0.
  await expect(page.getByTestId("attendance-monitor-present-count")).toHaveText("1");
  await expect(page.getByTestId("attendance-monitor-departed-count")).toHaveText("0");
  await expect(page.getByTestId("attendance-monitor-early-count")).toHaveText("2");
  await expect(page.getByTestId("attendance-monitor-absent-count")).toHaveText("1");

  // Learner view toggle shows the separate roll-call bucket.
  await page.getByTestId("attendance-monitor-view-learners").click();
  const learnersPanel = page.getByTestId("attendance-monitor-learners");
  await expect(learnersPanel).toBeVisible();
  await expect(learnersPanel).toContainText("3");
  await page.getByTestId("attendance-monitor-view-staff").click();
  await expect(page.getByTestId("attendance-monitor-learners")).toBeHidden();

  // Rows show the derived statuses and times.
  await expect(page.getByText("Peter Present")).toBeVisible();
  await expect(page.getByText("Diana Departed")).toBeVisible();
  await expect(page.getByText("Eve Early")).toBeVisible();
  await expect(page.getByText("Family emergency at home")).toBeVisible();
  await expect(page.getByText("Not Marked").first()).toBeVisible();

  // Refresh re-reads local state and runs a sync check; counts stay correct.
  await page.getByRole("button", { name: /^Refresh$/i }).click();
  await expect(page.getByTestId("attendance-monitor-sync-note")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId("attendance-monitor-present-count")).toHaveText("1");
  await expect(page.getByTestId("attendance-monitor-departed-count")).toHaveText("0");
  await expect(page.getByTestId("attendance-monitor-early-count")).toHaveText("2");
});

test("Attendance Monitor shows clear fallback guidance for a date with no records", async ({ page }) => {
  await signInAsAdmin(page);
  const today = await eatToday(page);
  await seedMonitorData(page, today);
  await page.goto("/staff/attendance-monitor");
  await expect(page.getByTestId("attendance-monitor-present-count")).toHaveText("1");

  // Jump to a far-past date with no records via the instant React
  // calendar popover (the native <input type="date"> popup was slow/blank
  // in the preview WebView, so QUERY DATE is now a button + popover).
  await page.getByTestId("attendance-monitor-date").click();
  await expect(page.getByTestId("attendance-monitor-calendar")).toBeVisible();
  // Navigate back to January 2020, then pick the 6th.
  for (let i = 0; i < 80; i++) {
    await page.getByTestId("attendance-monitor-calendar-prev").click();
  }
  await page.getByTestId("attendance-monitor-calendar-day-2020-01-06").click();
  await expect(page.getByTestId("attendance-monitor-calendar")).toBeHidden();

  const diagnostics = page.getByTestId("attendance-monitor-diagnostics");
  await expect(diagnostics).toContainText("2020-01-06");
  await expect(diagnostics).toContainText(/No attendance records found for 2020-01-06/);
  await expect(page.getByText(/No attendance records for/)).toBeVisible();
  await expect(page.getByTestId("attendance-monitor-present-count")).toHaveText("0");

  // The recent-date chip for today brings the records back.
  await page.getByTestId(`attendance-monitor-recent-${today}`).click();
  await expect(page.getByTestId("attendance-monitor-present-count")).toHaveText("1");
  await expect(page.getByTestId("attendance-monitor-early-count")).toHaveText("2");
});
