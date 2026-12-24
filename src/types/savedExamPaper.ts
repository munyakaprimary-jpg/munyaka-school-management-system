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
