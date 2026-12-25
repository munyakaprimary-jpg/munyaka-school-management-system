import { test, expect } from "@playwright/test";

test("exam saved from Questions Generator appears and is previewable in All Set Exams", async ({ page }) => {
  // Auto-accept the save-title prompt dialog
  page.on("dialog", (dialog) => dialog.accept("Grade 4 Mathematics End of Term Exam"));

  // 1. Open the Exam / Quiz Questions Generator
  await page.goto("/exam-questions-generator");
  await expect(
    page.getByRole("heading", { name: /Exam \/ Quiz Questions Generator/ })
  ).toBeVisible();

  // 2. Add a structured question to the bank (simpler than MCQ — no options to fill)
  await page.getByRole("button", { name: /Add MCQ Question/ }).click();
  await page.getByRole("button", { name: "Structured / Short Answer" }).click();
  await page.getByPlaceholder("Enter the question prompt...").fill(
    "What is the capital of Kenya?"
  );
  await page
    .getByPlaceholder("The correct answer / answer key...")
    .fill("Nairobi");
  await page.getByRole("button", { name: "Add to Bank" }).click();

  // 3. Save the exam / quiz (prompt dialog auto-accepted above)
  await page.getByRole("button", { name: /Save Exam \/ Quiz/ }).click();

  // Verify success toast
  await expect(page.getByText(/saved successfully/i)).toBeVisible();

  // 4. Navigate to the All Set Exams (saved exam) page
  await page.goto("/assessments/list");
  await expect(page.getByRole("heading", { name: /All Set Exams/ })).toBeVisible();

  // 5. Verify the saved exam appears in the list
  await expect(
    page.getByText("Grade 4 Mathematics End of Term Exam")
  ).toBeVisible();

  // 6. Click View to open the preview modal
  await page.getByRole("button", { name: "View" }).first().click();

  // 7. Verify the preview modal opens with the exam
  await expect(page.getByRole("dialog")).toBeVisible();
  await expect(
    page.getByText("Grade 4 Mathematics End of Term Exam")
  ).toBeVisible();
});
