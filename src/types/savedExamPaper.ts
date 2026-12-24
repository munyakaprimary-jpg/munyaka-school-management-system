// ─────────────────────────────────────────────────────────────────────────────
// Saved Exam Papers Store (Tenant-scoped with robust normalization & legacy fallback)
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

export const DEFAULT_TENANT = "default";

export const normalizeTenantId = (id: string): string => {
  const s = String(id || DEFAULT_TENANT).trim().toLowerCase();
  return s || DEFAULT_TENANT;
};

export const getSavedPapersKey = (tenantId: string) => `munyaka_saved_exam_papers:${normalizeTenantId(tenantId)}`;

export const getSavedExamPapersKey = (tenantId: string) => getSavedPapersKey(tenantId);

export const loadSavedExamPapers = (tenantId: string): SavedExamPaper[] => loadSavedPapers(tenantId);

export const exportTenantSavedPapersJSON = (tenantId: string): void => {
  if (typeof window === "undefined") return;
  const canonicalId = normalizeTenantId(tenantId);
  const papers = loadSavedPapers(canonicalId);
  const data = {
    tenantId: canonicalId,
    exportedAt: new Date().toISOString(),
    savedExamPapers: papers,
  };
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `saved-exam-papers-${canonicalId}-${new Date().toISOString().slice(0, 10)}.json`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
};

export const importTenantSavedPapersJSON = (tenantId: string, jsonString: string): { success: boolean; count: number; error?: string } => {
  if (typeof window === "undefined") return { success: false, count: 0, error: "Window undefined" };
  try {
    const canonicalId = normalizeTenantId(tenantId);
    const parsed = JSON.parse(jsonString);
    const incoming = Array.isArray(parsed.savedExamPapers)
      ? parsed.savedExamPapers
      : Array.isArray(parsed)
      ? parsed
      : [];
    const valid = incoming.filter((p: any) => p && p.id && typeof p.title === "string" && Array.isArray(p.questions));
    if (valid.length === 0) {
      return { success: false, count: 0, error: "No valid saved exam papers found in file." };
    }
    const existing = loadSavedPapers(canonicalId);
    const existingIds = new Set(existing.map((e) => e.id));
    const merged = [...existing];
    let addedCount = 0;
    for (const paper of valid) {
      if (!existingIds.has(paper.id)) {
        merged.push(paper);
        existingIds.add(paper.id);
        addedCount++;
      }
    }
    saveSavedPapers(canonicalId, merged);
    return { success: true, count: addedCount };
  } catch (err) {
    return { success: false, count: 0, error: err instanceof Error ? err.message : String(err) };
  }
};

// Normalize term / academicYear casing on load so hydration never drops
// saved papers due to casing mismatches (e.g. "Term 1" vs "term-1").
const normalizePaperScope = (scope: ExamScope): ExamScope => ({
  ...scope,
  term: scope.term ? normalizeTerm(scope.term) : scope.term,
  academicYear: scope.academicYear ? String(scope.academicYear).trim() : scope.academicYear,
});

export const loadSavedPapers = (tenantId: string): SavedExamPaper[] => {
  if (typeof window === "undefined") return [];
  const canonicalId = normalizeTenantId(tenantId);
  const canonicalKey = getSavedPapersKey(canonicalId);

  // Fallback / legacy candidate keys to check and migrate from
  const candidateKeys = [
    canonicalKey,
    `munyaka_saved_exam_papers:${String(tenantId || "").trim()}`,
    `munyaka_saved_exam_papers:${canonicalId.toUpperCase()}`,
    `munyaka_saved_exam_papers:${DEFAULT_TENANT}`,
    `saved_exam_papers`,
  ];

  let collected: SavedExamPaper[] = [];
  const seenIds = new Set<string>();

  for (const key of candidateKeys) {
    try {
      const raw = localStorage.getItem(key);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          for (const p of parsed) {
            if (p && p.id && !seenIds.has(p.id)) {
              seenIds.add(p.id);
              collected.push({
                ...p,
                scope: p.scope ? normalizePaperScope(p.scope) : p.scope,
              });
            }
          }
        }
      }
    } catch (err) {
      console.error(`Failed to load saved exam papers from key ${key}:`, err);
    }
  }

  // If we collected papers from legacy/alternative keys and canonical key was empty,
  // persist them to the canonical key so future reads are instantaneous and clean.
  if (collected.length > 0) {
    try {
      const canonicalRaw = localStorage.getItem(canonicalKey);
      if (!canonicalRaw || JSON.parse(canonicalRaw).length === 0) {
        localStorage.setItem(canonicalKey, JSON.stringify(collected));
      }
    } catch {
      // ignore write error on migration
    }
  }

  return collected;
};

export const saveSavedPapers = (tenantId: string, papers: SavedExamPaper[]): void => {
  if (typeof window === "undefined") return;
  try {
    const canonicalId = normalizeTenantId(tenantId);
    const key = getSavedPapersKey(canonicalId);
    localStorage.setItem(key, JSON.stringify(papers));
    // Also mirror to legacy uppercase key just in case other components read uppercase
    localStorage.setItem(`munyaka_saved_exam_papers:${canonicalId.toUpperCase()}`, JSON.stringify(papers));
  } catch (err) {
    console.error("Failed to save exam papers:", err);
  }
};
