/**
 * analysisContext.ts — shared bridge for the active Results Analysis selection.
 *
 * Single localStorage key + custom DOM event used by both entry points
 * (Enter Marks /assessments and Assessments & Exams /exam-types) so that
 * Results Analysis (/analysis) opens pre-populated with a consistent,
 * linked analysis state instead of a blank GRADE and "Select exam type".
 *
 * Shape: { examTypeId, examTypeTitle, term, year, grade, stream, source, timestamp }
 */

export const MUNYAKA_ACTIVE_ANALYSIS_KEY = 'munyaka_active_analysis';

export const ANALYSIS_CHANGED_EVENT = 'munyaka:analysis-changed';

export interface AnalysisSelection {
  examTypeId: string;
  examTypeTitle: string;
  term: string;
  year: string;
  grade: string;
  stream: string;
  source: 'enter-marks' | 'assessments-exams';
  timestamp?: number;
}

/** Write the active analysis selection to localStorage and dispatch a custom event. */
export function writeAnalysisSelection(selection: AnalysisSelection): void {
  if (typeof window === 'undefined') return;
  try {
    const payload = { ...selection, timestamp: Date.now() };
    localStorage.setItem(MUNYAKA_ACTIVE_ANALYSIS_KEY, JSON.stringify(payload));
    window.dispatchEvent(
      new CustomEvent(ANALYSIS_CHANGED_EVENT, { detail: payload })
    );
  } catch {
    /* localStorage unavailable — non-fatal */
  }
}

/** Read the persisted active analysis selection, or null when absent/corrupt. */
export function readAnalysisSelection(): AnalysisSelection | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = localStorage.getItem(MUNYAKA_ACTIVE_ANALYSIS_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    return parsed as AnalysisSelection;
  } catch {
    return null;
  }
}

/** Clear the persisted active analysis selection. */
export function clearAnalysisSelection(): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.removeItem(MUNYAKA_ACTIVE_ANALYSIS_KEY);
    window.dispatchEvent(new CustomEvent(ANALYSIS_CHANGED_EVENT, { detail: null }));
  } catch {
    /* no-op */
  }
}
