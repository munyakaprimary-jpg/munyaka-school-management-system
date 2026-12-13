import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";

/**
 * Marks CSV export must carry the active filter metadata (Grade, Exam Type,
 * Term, Stream, Academic Year) directly below the school header/motto and
 * above the "Learner Name" table header, with RFC 4180 escaping, and the
 * downloaded filename must include the sanitized Grade / Exam Type / Term.
 */
test("marks CSV export includes Grade, Exam Type, Term, Stream and Year metadata", async ({ page }) => {
  await page.goto("/assessments");

  await expect(page.getByRole("heading", { name: /Marks Entry/ })).toBeVisible();

  const downloadButton = page.getByRole("button", { name: /Download CSV/ });
  await expect(downloadButton).toBeVisible();

  const downloadPromise = page.waitForEvent("download");
  await downloadButton.click();
  const download = await downloadPromise;

  const suggestedFilename = download.suggestedFilename();
  expect(suggestedFilename).toMatch(/^Marks_Entry_.+\.csv$/);
  // Sanitized Grade / Exam Type / Term are part of the filename.
  expect(suggestedFilename).toContain("Grade_4");
  expect(suggestedFilename).toContain("Term_");
  expect(suggestedFilename).not.toMatch(/[\s"\\]/);

  const filePath = await download.path();
  expect(filePath).toBeTruthy();
  const csv = readFileSync(filePath!, "utf-8").replace(/^\uFEFF/, "");
  const lines = csv.split(/\r?\n/);

  // School header / motto first.
  expect(lines[0]).toContain("MUNYAKA PRIMARY AND JUNIOR SCHOOL");
  expect(lines[1]).toContain("P.O. BOX 5239-30100, ELDORET");
  expect(lines[2]).toContain("MOTTO: Knowledge Is Power");

  // Metadata block immediately below the motto.
  expect(lines[3]).toBe("Grade,Grade 4");
  expect(lines[4]).toMatch(/^Exam Type,.+/);
  expect(lines[5]).toMatch(/^Term,Term [123]$/);
  expect(lines[6]).toMatch(/^Stream,.+/);
  expect(lines[7]).toMatch(/^Academic Year,\d{4}$/);
  expect(lines[8]).toBe("");

  // Learner table header follows the metadata.
  expect(lines[9]).toContain("Learner Name");
  expect(lines[9]).toContain("Admission/ID");
  expect(lines[9]).toContain("Stream");
  expect(lines[9]).toContain("Total");

  // Term must be normalized — no stray quotes or backslashes.
  expect(lines[5]).not.toContain("\\");
  expect(lines[5]).not.toContain('"');
});
