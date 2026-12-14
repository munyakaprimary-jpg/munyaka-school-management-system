import { test, expect } from "@playwright/test";
import { installFirebaseMocks } from "./fixtures/firebase-mock";

// ── Teacher Dashboard auto-bind to staff allocations ────────────────────────
// A SUBJECT_TEACHER whose staff record carries grades/streams/subjects
// (allocationRules / assignedGrades / assignedStreams / subjects) must
// auto-bind on the dashboard: "Locked Class: Grade 5 Blue" (never
// "No Class Assigned"), the homeroom lock badge reads LOCKED (never
// UNBOUND), and Mark Attendance / Enter Exam Marks are enabled for the
// allocated class. The teacher may switch between their OWN allocated
// classes; unassigned grades never appear in the lock dropdown.

const RAEL_SESSION = {
  id: "staff-rael-musau",
  staffId: "MUN-RAEL-001",
  name: "RAEL MUSAU",
  email: "rael.musau@munyaka.sc.ke",
  role: "SUBJECT_TEACHER",
  rbacRole: "subject_teacher",
  title: "Subject Teacher",
  permissions: ["teacher"],
  // Session carries NO legacy homeroom/lock fields — allocations live
  // only on the staff record (the reported bug scenario).
  assignedClass: "",
  assignedStream: "",
  grade: "",
  stream: "",
};

const RAEL_STAFF_RECORD = {
  id: "staff-rael-musau",
  staffId: "MUN-RAEL-001",
  name: "RAEL MUSAU",
  email: "rael.musau@munyaka.sc.ke",
  role: "SUBJECT_TEACHER",
  systemRole: "subject_teacher",
  department: "Academics",
  allocationRules: [
    { id: "rule-1", grade: "Grade 5", streams: ["Blue"], subjects: ["Mathematics", "English"] },
    { id: "rule-2", grade: "Grade 6", streams: ["*"], subjects: ["Science"] },
  ],
  assignedGrades: ["Grade 5", "Grade 6"],
  assignedStreams: ["Blue"],
  subjects: ["Mathematics", "English", "Science"],
  learningAreas: ["Mathematics", "English", "Science"],
};

const installRaelSession = async (page: import("@playwright/test").Page) => {
  await page.addInitScript((args) => {
    const { session: rawSession, staffRecord } = args as any;
    const now = Date.now();
    const session = { ...rawSession, issuedAt: now, lastActiveAt: now, expiresAt: now + 15 * 60 * 1000 };
    localStorage.setItem("munyaka_current_auth_role", JSON.stringify(session.role));
    localStorage.setItem("munyaka_session", JSON.stringify(session));
    localStorage.setItem("munyaka_auth_state", JSON.stringify({ isAuthenticated: true, user: session }));
    localStorage.setItem("munyaka_current_user", JSON.stringify(session));
    // Staff-master registry carries the allocations (canonical directory).
    localStorage.setItem("munyaka_staff_master_v2", JSON.stringify([staffRecord]));
    // Central DB copy intentionally has NO allocation fields — the
    // dashboard must merge the master record, not just read central-db.
    localStorage.setItem(
      "munyaka_central_db",
      JSON.stringify({
        staff: [
          {
            id: staffRecord.id,
            staffId: staffRecord.staffId,
            name: staffRecord.name,
            email: staffRecord.email,
            role: staffRecord.role,
          },
        ],
        learners: [
          { id: "L1", name: "Learner One", grade: "Grade 5", stream: "Blue" },
          { id: "L2", name: "Learner Two", grade: "Grade 6", stream: "Green" },
          { id: "L3", name: "Learner Three", grade: "Grade 7", stream: "Blue" },
        ],
        marks: [],
        notices: [],
        settings: {},
      }),
    );
    // Grades/streams config: Grade 6 has Blue/Green so the All-Streams
    // rule expands to concrete classes the teacher can switch between.
    localStorage.setItem(
      "munyaka_grades",
      JSON.stringify([
        { name: "Grade 5", streams: ["Blue", "Green"] },
        { name: "Grade 6", streams: ["Blue", "Green"] },
        { name: "Grade 7", streams: ["Blue", "Green"] },
      ]),
    );
  }, { session: RAEL_SESSION, staffRecord: RAEL_STAFF_RECORD });
};

test("SUBJECT_TEACHER with staff allocations auto-binds the dashboard lock", async ({ page }) => {
  await installFirebaseMocks(page);
  await installRaelSession(page);
  await page.goto("/#/dashboard");

  // Auto-bound to the first allocated class — never "No Class Assigned".
  const lockedBadge = page.getByTestId("teacher-locked-class-badge");
  await expect(lockedBadge).toBeVisible({ timeout: 15_000 });
  await expect(lockedBadge).toContainText(/Locked Class: Grade 5 Blue/i);
  await expect(lockedBadge).not.toContainText(/No Class Assigned/i);

  // Homeroom lock card reads LOCKED, never UNBOUND.
  const lockBadge = page.getByTestId("teacher-homeroom-lock-badge");
  await expect(lockBadge).toContainText(/LOCKED/i);
  await expect(lockBadge).not.toContainText(/UNBOUND/i);

  // Mark Attendance / Enter Exam Marks unlock for the allocated class.
  const attendanceBtn = page.getByTestId("teacher-mark-attendance-button");
  const marksBtn = page.getByTestId("teacher-enter-marks-button");
  await expect(attendanceBtn).toBeEnabled();
  await expect(marksBtn).toBeEnabled();
  await expect(attendanceBtn).toContainText(/Mark Attendance \(Grade 5 Blue\)/i);
  await expect(marksBtn).toContainText(/Enter Exam Marks \(Grade 5 Blue\)/i);

  // Allocated subjects surface on the dashboard.
  await expect(page.getByText(/Mathematics/)).toBeVisible();

  // The teacher can switch between their OWN allocated classes…
  const select = page.getByTestId("teacher-class-lock-select");
  await expect(select).toBeEnabled();
  await select.click();
  await expect(page.getByRole("option", { name: /Grade 6 Green/i })).toBeVisible();
  await page.getByRole("option", { name: /Grade 6 Green/i }).click();

  await expect(page.getByTestId("teacher-locked-class-badge")).toContainText(/Locked Class: Grade 6 Green/i);
  await expect(page.getByTestId("teacher-mark-attendance-button")).toContainText(/Mark Attendance \(Grade 6 Green\)/i);

  // …while unassigned grades stay locked out of the dropdown entirely.
  await select.click();
  await expect(page.getByRole("option", { name: /Grade 7/i })).toHaveCount(0);
  await page.keyboard.press("Escape");
});
