import { test, expect } from "@playwright/test";
import { gotoHashRoute } from "./fixtures/session";
import { installFirebaseMocks } from "./fixtures/firebase-mock";

// "Process Return" in Active Textbook Loans & Circulation must be fully
// functional (offline-first): the header button opens a Process Return
// modal with an active-loan picker (borrower, class/stream, book title,
// due date), return condition and return date; each active loan row also
// has a compact Return button that opens the modal preselected. Confirming
// flips the loan to RETURNED with returnedAt recorded, restocks the
// inventory item (capped at total copies), and refreshes counts without a
// page reload. Librarian access is role-based (LIBRARY_TEACHER/LIBRARIAN).
async function installLibrarianSession(page: any) {
  await page.addInitScript(() => {
    const now = Date.now();
    const stamped = {
      role: "library_teacher",
      email: "librarian@munyaka.edu",
      name: "Library Teacher",
      permissions: ["all"],
      issuedAt: now,
      lastActiveAt: now,
      expiresAt: now + 15 * 60 * 1000,
    };
    localStorage.setItem("munyaka_current_auth_role", JSON.stringify(stamped.role));
    localStorage.setItem("munyaka_session", JSON.stringify(stamped));
    localStorage.setItem("munyaka_auth_state", JSON.stringify({ isAuthenticated: true, user: stamped }));
    localStorage.setItem(
      "munyaka_library_inventory",
      JSON.stringify([
        { id: "book_algebra", title: "Grade 5 Algebra Basics", author: "CBC Curriculum", category: "Textbook", isbn: "978-1", stock: 10, quantity: 9, copies: 9 },
      ])
    );
    localStorage.setItem(
      "munyaka_library_circulation",
      JSON.stringify([
        {
          id: "circ_1",
          bookId: "book_algebra",
          bookTitle: "Grade 5 Algebra Basics",
          borrowerName: "HELLEN MUHONJA",
          borrowerType: "Student",
          grade: "Grade 5",
          stream: "East",
          quantity: 1,
          status: "ISSUED",
          issuedDate: "2026-01-05",
          dueDate: "2026-01-19",
        },
      ])
    );
  });
}

test.describe("Librarian Process Return check-in", () => {
  test.beforeEach(async ({ page }) => {
    await installFirebaseMocks(page);
    await installLibrarianSession(page);
  });

  test("header Process Return opens the modal with an active-loan picker and confirms a return", async ({ page }) => {
    await gotoHashRoute(page, "/library?tab=circulation");

    await expect(page.getByText(/Active Textbook Loans & Circulation/i)).toBeVisible();
    await expect(page.getByText(/HELLEN MUHONJA/i)).toBeVisible();

    // Header button opens the modal (previously static / rendered nothing).
    await page.getByTestId("process-return-button").click();
    await expect(page.getByTestId("process-return-modal")).toBeVisible();
    await expect(page.getByTestId("process-return-loan-select")).toBeVisible();
    await expect(page.getByTestId("process-return-loan-select")).toContainText(/HELLEN MUHONJA/);
    await expect(page.getByTestId("process-return-loan-select")).toContainText(/Grade 5 Algebra Basics/);
    await expect(page.getByTestId("process-return-condition")).toBeVisible();
    await expect(page.getByTestId("process-return-date")).toBeVisible();

    await page.getByTestId("process-return-condition").selectOption("Good");
    await page.getByTestId("process-return-confirm").click();

    // Modal closes; loan flips to RETURNED with returnedAt shown.
    await expect(page.getByTestId("process-return-modal")).toHaveCount(0);
    await expect(page.getByText("RETURNED")).toBeVisible();
    await expect(page.getByText(/Returned:/i)).toBeVisible();

    // Persisted offline-first: loan RETURNED + returnedAt in localStorage,
    // inventory restocked 9 -> 10 (capped at total copies).
    const circ = await page.evaluate(() => JSON.parse(localStorage.getItem("munyaka_library_circulation") || "[]"));
    expect(circ[0].status).toBe("RETURNED");
    expect(circ[0].returnedAt).toBeTruthy();
    expect(circ[0].condition).toBe("Good");

    const inv = await page.evaluate(() => JSON.parse(localStorage.getItem("munyaka_library_inventory") || "[]"));
    expect(Number(inv[0].quantity)).toBe(10);
  });

  test("per-loan Return button opens the modal preselected for that loan", async ({ page }) => {
    await gotoHashRoute(page, "/library?tab=circulation");

    await page.getByTestId("loan-return-circ_1").click();
    await expect(page.getByTestId("process-return-modal")).toBeVisible();
    // Preselected: no picker needed, loan details shown directly.
    await expect(page.getByTestId("process-return-loan-select")).toHaveCount(0);
    await expect(page.getByText(/Grade 5 Algebra Basics/)).toBeVisible();
    await expect(page.getByText(/HELLEN MUHONJA/)).toBeVisible();

    await page.getByTestId("process-return-confirm").click();
    await expect(page.getByText("RETURNED")).toBeVisible();
    // Returned loan no longer offers a Return action.
    await expect(page.getByTestId("loan-return-circ_1")).toHaveCount(0);
  });
});
