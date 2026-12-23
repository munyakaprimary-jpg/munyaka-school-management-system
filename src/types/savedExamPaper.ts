// ─────────────────────────────────────────────────────────────────────────────
// Saved Exam Papers Store (Tenant-scoped)
// ─────────────────────────────────────────────────────────────────────────────

import type { ExamQuestion, ExamScope } from "@/pages/ExamQuestionsGenerator";

export interface SavedExamPaper {
  id: string;
  title: string;
  createdAt: string;
  scope: ExamScope;
  questions: ExamQuestion[];
}

export const getSavedPapersKey = (tenantId: string) => `munyaka_saved_exam_papers:${tenantId || "default"}`;

export const loadSavedPapers = (tenantId: string): SavedExamPaper[] => {
  if (typeof window === "undefined") return [];
  try {
    const raw = localStorage.getItem(getSavedPapersKey(tenantId));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch (err) {
    console.error("Failed to load saved exam papers:", err);
    return [];
  }
};

export const saveSavedPapers = (tenantId: string, papers: SavedExamPaper[]): void => {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(getSavedPapersKey(tenantId), JSON.stringify(papers));
  } catch (err) {
    console.error("Failed to save exam papers:", err);
  }
};
