// ─────────────────────────────────────────────────────────────────────────────
// Saved Exam Papers Store (Tenant-scoped)
// ─────────────────────────────────────────────────────────────────────────────

import type { ExamQuestion, ExamScope } from "@/pages/ExamQuestionsGenerator";
import { normalizeTerm } from "@/utils/firestoreKeys";

export interface SavedExamPaper {
  id: string;
  title: string;
  createdAt: string;
  scope: ExamScope;
  questions: ExamQuestion[];
}

export const getSavedPapersKey = (tenantId: string) => `munyaka_saved_exam_papers:${tenantId || "default"}`;

// Normalize term / academicYear casing on load so hydration never drops
// saved papers due to casing mismatches (e.g. "Term 1" vs "term-1").
const normalizePaperScope = (scope: ExamScope): ExamScope => ({
  ...scope,
  term: scope.term ? normalizeTerm(scope.term) : scope.term,
  academicYear: scope.academicYear ? String(scope.academicYear).trim() : scope.academicYear,
});

export const loadSavedPapers = (tenantId: string): SavedExamPaper[] => {
  if (typeof window === "undefined") return [];
  try {
    const raw = localStorage.getItem(getSavedPapersKey(tenantId));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.map((p: any) => ({
      ...p,
      scope: p.scope ? normalizePaperScope(p.scope) : p.scope,
    }));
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
