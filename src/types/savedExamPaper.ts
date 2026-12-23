// ─────────────────────────────────────────────────────────────────────────────
// Saved Exam Papers Store (Tenant-scoped)
// ─────────────────────────────────────────────────────────────────────────────

export interface SavedExamPaper {
  id: string;
  title: string;
  schoolId: string;
  academicYear: string;
  term: string;
  grade: string;
  learningArea: string;
  topic?: string;
  createdAt: string;
  updatedAt: string;
  questions: ExamQuestion[];
  totalMarks: number;
}

const SAVED_PAPERS_KEY_PREFIX = "munyaka_saved_exam_papers_";

const savedPapersKey = (tenantId: string) => `${SAVED_PAPERS_KEY_PREFIX}${tenantId}`;

export const loadSavedPapers = (tenantId: string): SavedExamPaper[] => {
  if (typeof window === "undefined") return [];
  try {
    const raw = localStorage.getItem(savedPapersKey(tenantId));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
};

export const saveSavedPapers = (tenantId: string, papers: SavedExamPaper[]): void => {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(savedPapersKey(tenantId), JSON.stringify(papers));
    window.dispatchEvent(new Event("munyaka:saved-exams-changed"));
  } catch (err) {
    console.error("[ExamQuestionsGenerator] Failed to persist saved exams:", err);
  }
};
