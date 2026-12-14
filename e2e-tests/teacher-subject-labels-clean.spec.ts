import { test, expect } from "@playwright/test";
import { installFirebaseMocks } from "./fixtures/firebase-mock";

// ── Assigned Homeroom Lock: clean subject labels (no [object Object]) ──────
// A SUBJECT_TEACHER whose staff record carries object-shaped subject
// entries ({ name } / { subject } / { learningArea }) plus a stored
// literal "[object Object]" string must see ONLY clean subject names in
// the Assigned Homeroom Lock subtitle and the Allocated Subjects /
// Learning Areas pills — never "[object Object]".

const SESSION = {
  id: "staff-jane-wanjiru",
  staffId: "MUN-JANE-001",
  name: "JANE WANJIRU",
  email: "jane.wanjiru@munyaka.sc.ke",
  role: "SUBJECT_TEACHER",
  rbacRole: "subject_teacher",
  title: "Subject Teacher",
  permissions: ["teacher"],
  assignedClass: "",
  assignedStream: "",
  grade: "",
  stream: "",
};

// The reported bug shape: one allocation rule carries an object-shaped
// subject entry and a polluted "[object Object]" string alongside the
// real subjects (Kiswahili, Social Studies).
const STAFF_RECORD = {
  id: "staff-jane-wanjiru",
  staffId: "MUN-JANE-001",
  name: "JANE WANJIRU",
  email: "jane.wanjiru@munyaka.sc.ke",
  role: "SUBJECT_TEACHER",
  systemRole: "subject_teacher",
  department: "Academics",
  allocationRules: [
    {
      id: "rule-1",
      grade: "Grade 6",
      streams: ["Blue"],
      subjects: [
        "Kiswahili",
        { name: "Social Studies" },
        "[object Object]",
        { subject: "Mathematics" },
        { learningArea: "English" },
        "  ",
      ],
    },
  ],
  assignedGrades: ["Grade 6"],
  assignedStreams: ["Blue"],
  subjects: ["Kiswahili", { name: "Social Studies" }, "[object Object]"],
  learningAreas: ["Kiswahili", { learningArea: "Social Studies" }, "[object Object]"],
};

const installSession = async (page: import("@playwright/test").Page) => {
  await page.addInitScript((args) => {
    const { session: rawSession, staffRecord } = args as any;
    const now = Date.now();
    const session = { ...rawSession, issuedAt: now, lastActiveAt: now, expiresAt: now + 15 * 60 * 1000 };
    localStorage.setItem("munyaka_current_auth_role", JSON.stringify(session.role));
    localStorage.setItem("munyaka_session", JSON.stringify(session));
    localStorage.setItem("munyaka_auth_state", JSON.stringify({ isAuthenticated: true, user: session }));
    localStorage.setItem("munyaka_current_user", JSON.stringify(session));
    localStorage.setItem("munyaka_staff_master_v2", JSON.stringify([staffRecord]));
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
        learners: [{ id: "L1", name: "Learner One", grade: "Grade 6", stream: "Blue" }],
        marks: [],
        notices: [],
        settings: {},
      }),
    );
    localStorage.setItem(
      "munyaka_grades",
      JSON.stringify([{ name: "Grade 6", streams: ["Blue", "Green"] }]),
    );
  }, { session: SESSION, staffRecord: STAFF_RECORD });
};

test("Assigned Homeroom Lock shows clean subject labels only", async ({ page }) => {
  await installFirebaseMocks(page);
  await installSession(page);
  await page.goto("/#/dashboard");

  // Dashboard binds to the allocated class.
  const lockedBadge = page.getByTestId("teacher-locked-class-badge");
  await expect(lockedBadge).toBeVisible({ timeout: 15_000 });
  await expect(lockedBadge).toContainText(/Locked Class: Grade 6 Blue/i);

  // The lock card subtitle lists clean subject names…
  await expect(page.getByText(/Subjects: Kiswahili, Social Studies/i)).toBeVisible();

  // …and the Allocated Subjects pills show text labels extracted from
  // object-shaped entries, with no "[object Object]" anywhere on the page.
  await expect(page.getByText("Allocated Subjects / Learning Areas")).toBeVisible();
  await expect(page.getByText("Kiswahili", { exact: true }).first()).toBeVisible();
  await expect(page.getByText("Social Studies", { exact: true }).first()).toBeVisible();
  await expect(page.getByText("Mathematics", { exact: true }).first()).toBeVisible();
  await expect(page.getByText("English", { exact: true }).first()).toBeVisible();
  await expect(page.getByText(/\[object Object\]/i)).toHaveCount(0);
});
