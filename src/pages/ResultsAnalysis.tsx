"use client";

import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { useLocation } from 'react-router-dom';
import { useAuth } from '@/context/AuthContext';
import { useGradesAndStreams } from '@/hooks/useGradesStreams';
import { readLocalExamTypes, subscribeSharedExamTypes } from '@/services/sharedFirestoreListeners';
import { filterTombstoned } from '@/utils/deletedTombstones';
import { normalizeKey, keysEqual, isAllKey } from '@/utils/caseNormalize';
import { normalizeTermValue } from '@/utils/schoolSettings';
import { checkGradePermission } from '@/utils/gradePermissionGuard';
import { getStaffAllocationPairs } from '@/utils/classLockUtils';
import { mergeStoredLearners } from '@/utils/learnerStorageMerge';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Progress } from "@/components/ui/progress";
import BackButton from '@/components/ui/BackButton';
import {
  BarChart3,
  Printer,
  FileSpreadsheet,
  Award,
  TrendingUp,
  Users,
  BookOpen,
  Search,
  CheckCircle2,
  ArrowUpRight,
  School,
  Trophy,
  Loader2,
  Calendar,
  Layers,
  GraduationCap,
  FileText,
  ChevronDown,
  X,
  Download,
} from 'lucide-react';
import { showSuccess, showError } from '@/utils/toast';
import { cn } from "@/lib/utils";
import { useFileDownload } from '@/utils/fileDownloader';

// ─── Types ─────────────────────────────────────────────────────────────────

interface ExamTypeOption {
  id: string;
  title: string;
  term: string;
  academicYear: number | string;
  status: string;
}

interface StudentResult {
  studentId: string;
  name: string;
  assessmentNo: string;
  stream: string;
  scores: Record<string, number>;
  totalMarks: number;
  meanScore: number;
  level: 'EE' | 'ME' | 'AE' | 'BE';
  rank: number;
}

interface SubjectSummary {
  id: string;
  name: string;
  mean: number;
  highest: number;
  lowest: number;
  passRate: number;
}

// ─── Safe helpers ──────────────────────────────────────────────────────────

const safeStr = (val: unknown): string => String(val ?? '').trim();

const safeNum = (val: unknown, fallback = 0): number => {
  if (val === null || val === undefined) return fallback;
  if (typeof val === 'number') return Number.isFinite(val) ? val : fallback;
  const n = Number(String(val).trim());
  return Number.isFinite(n) ? n : fallback;
};

// ─── Normalization ─────────────────────────────────────────────────────────

const normalizeGradeValue = (g: any): string => {
  return String(g || '')
    .toLowerCase()
    .replace(/\([^)]*\)/g, '')
    .replace(/\s+/g, ' ')
    .trim();
};

const normalizeStreamValue = (s: any): string => {
  return String(s || '')
    .toLowerCase()
    .replace(/\bstream\b/g, '')
    .replace(/\([^)]*\)/g, '')
    .replace(/\s+/g, ' ')
    .trim();
};

const normalizeExamKey = (val: string): string => {
  return String(val || '').toLowerCase().replace(/[^a-z0-9]/g, '');
};

// ─── Component ─────────────────────────────────────────────────────────────

const ResultsAnalysis = () => {
  // =========================================================================
  // Context & hooks (all at top level — no hooks after early returns)
  // =========================================================================
  const { user } = useAuth();
  const location = useLocation();
  const resultsExport = useFileDownload();
  const { config, grades, streams, getStreamsForGrade } = useGradesAndStreams();

  // =========================================================================
  // Filter state — unified, top-level only
  // =========================================================================
  const [academicYear, setAcademicYear] = useState<string>(new Date().getFullYear().toString());
  const [selectedGrade, setSelectedGrade] = useState<string>('');
  const [selectedStream, setSelectedStream] = useState<string>('all');
  const [examType, setExamType] = useState<string>('');        // human-readable title
  const [examTypeId, setExamTypeId] = useState<string>('');    // underlying id (for matching)
  const [term, setTerm] = useState<string>('');
  const [searchTerm, setSearchTerm] = useState<string>('');

  // =========================================================================
  // Exam Types from the persisted Exam Types store (local-first, tombstones filtered)
  // =========================================================================
  const [examTypesList, setExamTypesList] = useState<ExamTypeOption[]>(() => {
    try {
      return readLocalExamTypes().map((d) => ({
        id: d.id,
        title: d.title || d.name || d.code || 'Exam',
        term: d.term || 'Term 1',
        academicYear: d.academicYear || d.year || new Date().getFullYear(),
        status: d.status || 'Active',
      }));
    } catch {
      return [];
    }
  });
  const [loadingExamTypes, setLoadingExamTypes] = useState<boolean>(false);

  // =========================================================================
  // Teachers Portal grade/stream scope enforcement
  // =========================================================================
  const teacherScope = useMemo(() => {
    if (!user) return null;
    const role = String(user.role || '').toLowerCase();
    const isAdminUser =
      role === 'admin' || role === 'owner' || role === 'super_admin' || role === 'librarian';
    if (isAdminUser) return null;
    const pairs = getStaffAllocationPairs(user);
    return pairs.length > 0 ? pairs : null;
  }, [user]);

  const isGradeLocked = useMemo(() => {
    if (!teacherScope || teacherScope.length === 0) return false;
    const distinctGrades = new Set(teacherScope.map((p) => normalizeKey(p.grade)));
    return distinctGrades.size === 1;
  }, [teacherScope]);

  const isStreamLocked = useMemo(() => {
    if (!teacherScope || teacherScope.length === 0) return false;
    const distinctStreams = new Set(teacherScope.map((p) => normalizeKey(p.stream)));
    return distinctStreams.size === 1 && distinctStreams.has('') === false;
  }, [teacherScope]);

  // =========================================================================
  // Hydrate active EXAM TYPE / TERM / ACADEMIC YEAR from munyaka_active_exam_type
  // (set by Exam Types → "Select for Marks Entry"). Normalized id/title matching
  // so nothing ever falls back to "Select exam type".
  // =========================================================================
  const hydrateFromActiveExamType = useCallback(() => {
    try {
      const raw = localStorage.getItem('munyaka_active_exam_type');
      if (!raw) return;
      const active = JSON.parse(raw);
      if (!active || typeof active !== 'object') return;

      const activeId = safeStr(active.id);
      const activeTitle = safeStr(active.title || active.name);
      const activeTerm = normalizeTermValue(active.term) || safeStr(active.term);
      const activeYear = safeStr(active.academicYear || active.year);

      if (!activeTitle && !activeId) return;

      // Match by normalized id first, then by normalized title
      let matched: ExamTypeOption | undefined;
      if (activeId) {
        matched = examTypesList.find((t) => keysEqual(t.id, activeId));
      }
      if (!matched && activeTitle) {
        matched = examTypesList.find((t) => keysEqual(t.title, activeTitle));
      }

      if (matched) {
        setExamTypeId(matched.id);
        setExamType(matched.title);
        if (activeTerm) setTerm(activeTerm);
        if (activeYear) setAcademicYear(activeYear);
      } else {
        // No store match — still honor the title persisted by Enter Marks
        setExamTypeId(activeId);
        setExamType(activeTitle);
        if (activeTerm) setTerm(activeTerm);
        if (activeYear) setAcademicYear(activeYear);
      }
    } catch {
      // Corrupt storage — leave current values untouched
    }
  }, [examTypesList]);

  // Hydrate on mount
  useEffect(() => {
    hydrateFromActiveExamType();
  }, [hydrateFromActiveExamType]);

  // Hydrate on storage / custom selection events (cross-tab, Enter Marks)
  useEffect(() => {
    const handleStorage = (e: StorageEvent) => {
      if (e.key === 'munyaka_active_exam_type' || e.key === 'munyaka_active_term') {
        hydrateFromActiveExamType();
      }
    };
    window.addEventListener('storage', handleStorage);
    return () => window.removeEventListener('storage', handleStorage);
  }, [hydrateFromActiveExamType]);

  // Hydrate on route change
  useEffect(() => {
    hydrateFromActiveExamType();
  }, [location.pathname, hydrateFromActiveExamType]);

  // =========================================================================
  // Subscribe to the shared exam_types hub (local-first, governed cloud pull)
  // =========================================================================
  useEffect(() => {
    let cancelled = false;
    let unsubscribe: (() => void) | undefined;
    try {
      unsubscribe = subscribeSharedExamTypes(
        (docs) => {
          if (cancelled) return;
          try {
            const types: ExamTypeOption[] = docs.map((data) => ({
              id: data.id,
              title: data.title || data.name || data.code || 'Exam',
              term: data.term || 'Term 1',
              academicYear: data.academicYear || data.year || new Date().getFullYear(),
              status: data.status || 'Active',
            }));
            const live = filterTombstoned('exam_types', types);
            if (live.length > 0) {
              setExamTypesList(live);
              // Re-hydrate so the active exam type from Enter Marks is preserved
              hydrateFromActiveExamType();
            }
          } catch {
            // ignore mapping errors — local list stays on screen
          }
        },
        (err) => {
          console.error('ResultsAnalysis exam_types listener error:', err);
        }
      );
    } catch {
      // subscribe threw — local list already rendered from useState initializer
    }
    return () => {
      cancelled = true;
      try { unsubscribe?.(); } catch { /* ignore */ }
    };
  }, [hydrateFromActiveExamType]);

  // =========================================================================
  // Derived: exam type options (store + Enter Marks history entries)
  // =========================================================================
  const allExamTypeOptions = useMemo(() => {
    const titles = new Map<string, ExamTypeOption>();
    for (const t of examTypesList) {
      titles.set(normalizeExamKey(t.title), t);
    }
    // Merge exam types found in actual Enter Marks history records
    try {
      const keys = [
        'munyaka_marks_records',
        'munyaka_assessments',
        'munyaka_assessment_records',
        'munyaka_exam_marks',
        'munyaka_student_marks',
        'assessments',
        'assessment_marks',
      ];
      for (const k of keys) {
        const val = localStorage.getItem(k);
        if (!val) continue;
        const parsed = JSON.parse(val);
        const records = Array.isArray(parsed) ? parsed : [parsed];
        for (const rec of records) {
          if (!rec || typeof rec !== 'object') continue;
          const title = safeStr(rec.examType || rec.examName || rec.title || rec.exam);
          if (!title) continue;
          const key = normalizeExamKey(title);
          if (!titles.has(key)) {
            titles.set(key, {
              id: safeStr(rec.examTypeId || rec.exam_id || rec.id),
              title,
              term: safeStr(rec.term) || 'Term 1',
              academicYear: safeStr(rec.academicYear || rec.year) || new Date().getFullYear(),
              status: 'Active',
            });
          }
        }
      }
    } catch {
      // ignore — store list is the authoritative source
    }
    return Array.from(titles.values());
  }, [examTypesList]);

  // =========================================================================
  // Derived: effective grade / stream (teacher scope overrides user selection)
  // =========================================================================
  const effectiveGrade = useMemo(() => {
    if (teacherScope && teacherScope.length > 0) {
      return teacherScope[0].grade || selectedGrade;
    }
    return selectedGrade;
  }, [teacherScope, selectedGrade]);

  const effectiveStream = useMemo(() => {
    if (teacherScope && teacherScope.length > 0) {
      const first = teacherScope[0];
      if (first.stream) return first.stream;
      return 'all';
    }
    return selectedStream;
  }, [teacherScope, selectedStream]);

  // =========================================================================
  // Derived: available streams for the selected grade (from Grades & Streams store)
  // =========================================================================
  const availableStreams = useMemo(() => {
    if (!selectedGrade || isAllKey(selectedGrade)) {
      return [...streams].sort((a, b) => a.localeCompare(b));
    }
    return getStreamsForGrade(selectedGrade);
  }, [selectedGrade, streams, getStreamsForGrade]);

  // =========================================================================
  // Learners (canonical storage, tombstoned/transferred filtered)
  // =========================================================================
  const allLearners = useMemo(() => {
    try {
      return mergeStoredLearners();
    } catch {
      return [];
    }
  }, []);

  // =========================================================================
  // Filtered students (grade + stream + search + teacher scope)
  // =========================================================================
  const filteredStudents = useMemo(() => {
    const gradeNorm = normalizeGradeValue(effectiveGrade);
    const streamNorm = selectedStream !== 'all' ? normalizeStreamValue(effectiveStream) : null;
    const searchNorm = String(searchTerm || '').toLowerCase().trim();

    return allLearners.filter((s) => {
      const studentGradeStr = normalizeGradeValue(s.grade || s.gradeLevel || s.class);
      const studentStreamStr = normalizeStreamValue(s.stream || s.classStream || s.section);

      // Teacher scope enforcement — checkGradePermission semantics
      if (teacherScope && teacherScope.length > 0) {
        let authorized = false;
        for (const p of teacherScope) {
          const pGradeNorm = normalizeGradeValue(p.grade);
          const pStreamNorm = normalizeStreamValue(p.stream);
          const gradeMatch =
            !pGradeNorm ||
            studentGradeStr === pGradeNorm ||
            studentGradeStr.includes(pGradeNorm) ||
            pGradeNorm.includes(studentGradeStr);
          if (!gradeMatch) continue;
          if (!pStreamNorm || !studentStreamStr) {
            authorized = true;
            break;
          }
          if (studentStreamStr === pStreamNorm) {
            authorized = true;
            break;
          }
        }
        if (!authorized) return false;
      }

      const matchesGrade = !gradeNorm || studentGradeStr === gradeNorm;
      let matchesStream = true;
      if (streamNorm) {
        matchesStream = !studentStreamStr || studentStreamStr === streamNorm;
      }

      const matchesSearch =
        !searchNorm ||
        (s.name && String(s.name).toLowerCase().includes(searchNorm)) ||
        (s.admNo && String(s.admNo).toLowerCase().includes(searchNorm)) ||
        (s.id && String(s.id).toLowerCase().includes(searchNorm)) ||
        (s.admissionNumber && String(s.admissionNumber).toLowerCase().includes(searchNorm));

      return matchesGrade && matchesStream && matchesSearch;
    });
  }, [effectiveGrade, effectiveStream, selectedStream, searchTerm, allLearners, teacherScope]);

  // =========================================================================
  // Load all Enter Marks records from every known storage key
  // =========================================================================
  const allMarksRecords = useMemo(() => {
    const keys = [
      'munyaka_marks_records',
      'munyaka_assessments',
      'munyaka_assessment_records',
      'munyaka_exam_marks',
      'munyaka_student_marks',
      'assessments',
      'assessment_marks',
    ];
    let combined: any[] = [];
    for (const k of keys) {
      try {
        const val = localStorage.getItem(k);
        if (!val) continue;
        const parsed = JSON.parse(val);
        if (Array.isArray(parsed)) {
          combined = combined.concat(parsed);
        } else if (parsed && typeof parsed === 'object') {
          combined.push(parsed);
        }
      } catch {
        // ignore unreadable keys
      }
    }
    return combined;
  }, []);

  // =========================================================================
  // Filter marks records by year, term, grade, stream, exam type (id + title), search
  // =========================================================================
  const filteredMarks = useMemo(() => {
    const yearNorm = safeStr(academicYear);
    const termNorm = normalizeExamKey(term);
    const examTitleNorm = normalizeExamKey(examType);
    const examIdNorm = normalizeExamKey(examTypeId);
    const gradeNorm = normalizeGradeValue(effectiveGrade);
    const streamNorm = selectedStream !== 'all' ? normalizeStreamValue(effectiveStream) : null;
    const searchNorm = String(searchTerm || '').toLowerCase().trim();

    return allMarksRecords.filter((record) => {
      if (!record || typeof record !== 'object') return false;

      // Academic year
      const rYear = safeStr(record.academicYear || record.year || record.academic_year);
      if (yearNorm && rYear && rYear !== yearNorm) return false;

      // Term
      const rTerm = normalizeExamKey(record.term || '');
      if (termNorm && rTerm && !rTerm.includes(termNorm) && !termNorm.includes(rTerm)) return false;

      // Exam type — match both id and title cleanly
      const rExamId = normalizeExamKey(record.examTypeId || record.exam_id || '');
      const rExamTitle = normalizeExamKey(
        record.examType || record.examName || record.title || record.exam || ''
      );
      if (examTitleNorm && rExamTitle && !rExamTitle.includes(examTitleNorm) && !examTitleNorm.includes(rExamTitle)) return false;
      if (examIdNorm && rExamId && !rExamId.includes(examIdNorm) && !examIdNorm.includes(rExamId)) return false;

      // Grade
      const rGrade = normalizeGradeValue(record.grade || record.gradeLevel || record.class);
      if (gradeNorm && rGrade && rGrade !== gradeNorm) return false;

      // Stream
      if (streamNorm) {
        const rStream = normalizeStreamValue(record.stream || record.classStream || record.section);
        if (rStream && rStream !== streamNorm) return false;
      }

      // Search student
      if (searchNorm) {
        const rName = String(record.studentName || record.name || record.student || '').toLowerCase();
        const rId = String(record.studentId || record.id || record.admissionNumber || record.admNo || '').toLowerCase();
        if (!rName.includes(searchNorm) && !rId.includes(searchNorm)) return false;
      }

      return true;
    });
  }, [
    academicYear,
    term,
    examType,
    examTypeId,
    effectiveGrade,
    effectiveStream,
    selectedStream,
    searchTerm,
    allMarksRecords,
  ]);

  // =========================================================================
  // Compute student results from filtered marks
  // =========================================================================
  const studentResults = useMemo(() => {
    if (filteredMarks.length === 0) return [];

    const byStudent = new Map<string, { name: string; stream: string; scores: Record<string, number> }>();

    for (const record of filteredMarks) {
      const studentId = safeStr(
        record.studentId || record.id || record.admissionNumber || record.admNo || record.learnerId || ''
      );
      const name = safeStr(
        record.studentName || record.name || record.student || record.learnerName || 'Unknown Student'
      );
      const stream = safeStr(record.stream || record.classStream || record.section || '');
      const scoresMap = record.scores || record.marks || record.subjectScores || {};

      if (!byStudent.has(studentId)) {
        byStudent.set(studentId, { name, stream, scores: {} });
      }
      const student = byStudent.get(studentId)!;

      for (const [subject, val] of Object.entries(scoresMap)) {
        student.scores[subject] = safeNum(val);
      }
    }

    const results: StudentResult[] = [];
    for (const [studentId, data] of byStudent) {
      const scores = data.scores;
      const subjects = Object.keys(scores);
      if (subjects.length === 0) continue;

      let total = 0;
      for (const subj of subjects) total += scores[subj];
      const mean = Math.round((total / subjects.length) * 10) / 10;

      let level: 'EE' | 'ME' | 'AE' | 'BE' = 'BE';
      if (mean >= 80) level = 'EE';
      else if (mean >= 65) level = 'ME';
      else if (mean >= 50) level = 'AE';

      results.push({
        studentId,
        name: data.name || 'Unknown Student',
        assessmentNo: studentId,
        stream: data.stream,
        scores,
        totalMarks: total,
        meanScore: mean,
        level,
        rank: 0,
      });
    }

    // Sort descending by total marks
    results.sort((a, b) => b.totalMarks - a.totalMarks);

    // Assign ranks with tie handling
    let currentRank = 1;
    let previousScore = -1;
    return results.map((item, index) => {
      if (item.totalMarks !== previousScore) {
        currentRank = index + 1;
        previousScore = item.totalMarks;
      }
      return { ...item, rank: currentRank };
    });
  }, [filteredMarks]);

  // =========================================================================
  // Analytics
  // =========================================================================
  const classMeanScore = useMemo(() => {
    if (studentResults.length === 0) return 0;
    const sum = studentResults.reduce((acc, s) => acc + s.meanScore, 0);
    return Math.round((sum / studentResults.length) * 10) / 10;
  }, [studentResults]);

  const topPerformers = useMemo(() => studentResults.slice(0, 3), [studentResults]);

  const gradeDistribution = useMemo(() => {
    const counts = { EE: 0, ME: 0, AE: 0, BE: 0 };
    studentResults.forEach((s) => {
      counts[s.level]++;
    });
    const total = studentResults.length || 1;
    return {
      EE: { count: counts.EE, pct: Math.round((counts.EE / total) * 100) },
      ME: { count: counts.ME, pct: Math.round((counts.ME / total) * 100) },
      AE: { count: counts.AE, pct: Math.round((counts.AE / total) * 100) },
      BE: { count: counts.BE, pct: Math.round((counts.BE / total) * 100) },
    };
  }, [studentResults]);

  const subjectSummaries = useMemo((): SubjectSummary[] => {
    if (studentResults.length === 0) return [];
    const allSubjects = new Set<string>();
    studentResults.forEach((s) => Object.keys(s.scores).forEach((subj) => allSubjects.add(subj)));

    const summaries = Array.from(allSubjects).map((area) => {
      const allScores = studentResults.map((s) => s.scores[area] || 0);
      const sum = allScores.reduce((a, b) => a + b, 0);
      const mean = Math.round((sum / allScores.length) * 10) / 10;
      const highest = Math.max(...allScores);
      const lowest = Math.min(...allScores);
      const passing = allScores.filter((sc) => sc >= 50).length;
      const passRate = Math.round((passing / allScores.length) * 100);
      return { id: area, name: area, mean, highest, lowest, passRate };
    });

    summaries.sort((a, b) => b.mean - a.mean);
    return summaries;
  }, [studentResults]);

  const selectedStreamName = useMemo(() => {
    if (selectedStream === 'all') return 'Combined (All Streams)';
    return effectiveStream || 'Selected Stream';
  }, [selectedStream, effectiveStream]);

  const selectedGradeName = useMemo(() => {
    return effectiveGrade || 'All Grades';
  }, [effectiveGrade]);

  const hasResults = studentResults.length > 0;

  // =========================================================================
  // Handlers
  // =========================================================================
  const handleDownloadCSV = async () => {
    if (!hasResults) {
      showError('No result records available to export.');
      return;
    }

    const escapeCsvCell = (value: unknown): string => {
      const text = value === null || value === undefined ? '' : String(value);
      return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
    };
    const csvRow = (cells: unknown[]): string => cells.map(escapeCsvCell).join(',');

    const termLabel = normalizeTermValue(term) || term;
    const line1 = 'MUNYAKA PRIMARY AND JUNIOR SCHOOL';
    const line2 = 'P.O. BOX 5239-30100, ELDORET • TEL: +254 712 345 678';
    const line3 = 'ACADEMIC RESULTS ANALYSIS REPORT';
    const line4 = `YEAR: ${academicYear}, GRADE: ${selectedGradeName}, STREAM: ${selectedStreamName}, TERM: ${termLabel}, EXAM: ${examType || 'All Exams'}`;
    const line5 = `CLASS MEAN SCORE: ${classMeanScore}%, TOTAL LEARNERS: ${studentResults.length}`;

    // Collect all subjects across results
    const allSubjects = new Set<string>();
    studentResults.forEach((s) => Object.keys(s.scores).forEach((subj) => allSubjects.add(subj)));
    const subjectList = Array.from(allSubjects);

    const headers = [
      'Rank',
      'Assessment No',
      'Student Name',
      'Stream',
      ...subjectList,
      'Total Marks',
      'Mean Score (%)',
      'Grade Level',
    ];

    const rows = studentResults.map((s) => {
      const subjectScores = subjectList.map((a) => s.scores[a] || 0);
      return [
        s.rank,
        `"${s.assessmentNo}"`,
        `"${s.name.replace(/"/g, '""')}"`,
        `"${s.stream}"`,
        ...subjectScores,
        s.totalMarks,
        s.meanScore,
        `"${s.level}"`,
      ];
    });

    const csvContent = [
      line1,
      line2,
      line3,
      line4,
      line5,
      '',
      headers.join(','),
      ...rows.map((r) => r.join(',')),
    ].join('\n');

    const filename = `results_analysis_${String(selectedGradeName)
      .toLowerCase()
      .replace(/\s+/g, '_')}_${String(selectedStreamName)
      .toLowerCase()
      .replace(/[^a-z0-9]/g, '_')}_${String(term).toLowerCase()}.csv`;

    await resultsExport.download({
      filename,
      data: csvContent,
      mimeType: 'text/csv;charset=utf-8;',
      fileType: 'csv',
      pendingMessage: 'Downloading results analysis...',
      successMessage: `Exported results analysis for ${studentResults.length} learners!`,
      errorMessage: 'Download failed. Please check app permissions.',
    });
  };

  const handlePrint = () => {
    window.print();
  };

  // =========================================================================
  // Render
  // =========================================================================
  return (
    <div className="w-full max-w-full overflow-x-hidden px-4 py-3 space-y-8 animate-in fade-in slide-in-from-bottom-4 duration-500 pb-20">
      {/* Header & Export Actions */}
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 bg-white p-6 rounded-[2rem] shadow-sm border border-slate-100 w-full max-w-full overflow-hidden">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-3 flex-wrap">
            <h1 className="text-2xl lg:text-3xl font-black tracking-tight text-slate-900 whitespace-normal break-words">
              Results Analysis
            </h1>
          </div>
          <p className="text-sm text-slate-500 mt-1 break-words hyphens-auto">
            Performance analytics, subject rankings, and class score sheets.
          </p>
        </div>

        <div className="flex flex-col sm:flex-row flex-wrap items-stretch sm:items-center gap-3 w-full sm:w-auto">
          <Button
            variant="outline"
            className="rounded-xl h-11 px-4 border-slate-200 bg-white gap-2 text-sm font-bold shadow-sm hover:bg-slate-50 text-slate-700 w-full sm:w-auto"
            onClick={handleDownloadCSV}
            disabled={resultsExport.isDownloading || !hasResults}
          >
            {resultsExport.isDownloading ? (
              <Loader2 className="animate-spin" size={16} />
            ) : (
              <FileSpreadsheet size={16} className="text-emerald-600" />
            )}
            Download CSV / Excel
          </Button>

          <Button
            variant="outline"
            className="rounded-xl h-11 px-4 border-slate-200 bg-white gap-2 text-sm font-bold shadow-sm hover:bg-slate-50 text-slate-700 w-full sm:w-auto"
            onClick={handlePrint}
            disabled={!hasResults}
          >
            <Printer size={16} /> Print Report / Save PDF
          </Button>
        </div>
      </div>

      {/* Official Print Header (print only) */}
      <div className="hidden print:block text-center space-y-2 border-b-2 border-slate-900 pb-6 mb-6">
        <div className="flex items-center justify-center gap-3 mb-1">
          <School size={36} className="text-slate-900" />
          <h1 className="text-2xl font-black uppercase tracking-tight text-slate-900">
            MUNYAKA PRIMARY AND JUNIOR SCHOOL
          </h1>
        </div>
        <p className="text-xs font-bold text-slate-700">
          P.O. Box 5239-30100 Eldoret • Tel: +254 712 345 678 • Email: info@munyaka.sc.ke
        </p>
        <p className="text-sm font-black uppercase tracking-widest text-indigo-900 pt-1">
          OFFICIAL ACADEMIC RESULTS ANALYSIS REPORT
        </p>
        <div className="flex justify-center flex-wrap gap-6 pt-2 text-xs font-bold text-slate-700 bg-slate-50 p-2 rounded-xl border border-slate-200">
          <span>Academic Year: {academicYear}</span>
          <span>Grade Level: {selectedGradeName}</span>
          <span>Stream: {selectedStreamName}</span>
          <span>Term: {term.toUpperCase()}</span>
          <span>Exam: {examType || 'All Exams'}</span>
        </div>
      </div>

      {/* Filter Toolbar (hidden on print) */}
      <Card className="border-none shadow-sm rounded-[2rem] bg-white p-6 print:hidden w-full max-w-full overflow-hidden">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {/* Academic Year */}
          <div className="space-y-1.5">
            <label className="text-[10px] font-black uppercase tracking-widest text-slate-400">
              Academic Year
            </label>
            <Select value={academicYear} onValueChange={setAcademicYear}>
              <SelectTrigger className="rounded-xl h-11 bg-slate-50 border-none font-bold text-slate-700">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {[2024, 2025, 2026, 2027].map((yr) => (
                  <SelectItem key={yr} value={String(yr)}>
                    {yr}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {/* Grade */}
          <div className="space-y-1.5">
            <label className="text-[10px] font-black uppercase tracking-widest text-slate-400">
              Grade
            </label>
            <Select
              value={selectedGrade}
              onValueChange={setSelectedGrade}
              disabled={isGradeLocked}
            >
              <SelectTrigger className="rounded-xl h-11 bg-slate-50 border-none font-bold text-slate-700">
                <SelectValue placeholder={isGradeLocked ? `Locked: ${selectedGradeName}` : 'Select grade'} />
              </SelectTrigger>
              <SelectContent>
                {grades.length === 0 ? (
                  <div className="py-2 px-3 text-sm text-slate-400 text-center font-medium">
                    (No grades configured)
                  </div>
                ) : (
                  grades.map((g) => (
                    <SelectItem key={g} value={g}>
                      {g}
                    </SelectItem>
                  ))
                )}
              </SelectContent>
            </Select>
            {isGradeLocked && (
              <p className="text-[10px] text-indigo-600 font-bold italic">
                Locked to your assigned grade: {selectedGradeName}
              </p>
            )}
          </div>

          {/* Stream */}
          <div className="space-y-1.5">
            <label className="text-[10px] font-black uppercase tracking-widest text-slate-400">
              Stream
            </label>
            <Select
              value={selectedStream}
              onValueChange={setSelectedStream}
              disabled={isStreamLocked || !selectedGrade || isAllKey(selectedGrade)}
            >
              <SelectTrigger className="rounded-xl h-11 bg-slate-50 border-none font-bold text-slate-700">
                <SelectValue
                  placeholder={
                    isStreamLocked
                      ? `Locked: ${selectedStreamName}`
                      : !selectedGrade || isAllKey(selectedGrade)
                        ? 'Select grade first...'
                        : 'Choose stream...'
                  }
                />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">Combined (All Streams)</SelectItem>
                {availableStreams.length === 0 ? (
                  <div className="py-3 px-3 text-xs text-slate-400 text-center font-medium">
                    (No streams configured)
                  </div>
                ) : (
                  availableStreams.map((s) => (
                    <SelectItem key={s} value={s}>
                      {s} Stream
                    </SelectItem>
                  ))
                )}
              </SelectContent>
            </Select>
            {isStreamLocked && (
              <p className="text-[10px] text-indigo-600 font-bold italic">
                Locked to your assigned stream: {selectedStreamName}
              </p>
            )}
          </div>

          {/* Exam Type */}
          <div className="space-y-1.5">
            <label className="text-[10px] font-black uppercase tracking-widest text-slate-400">
              Exam Type
            </label>
            <Select
              value={examType}
              onValueChange={(val) => {
                setExamType(val);
                // Try to resolve the id from the matched option
                const matched = allExamTypeOptions.find((t) => keysEqual(t.title, val));
                if (matched) setExamTypeId(matched.id);
                else setExamTypeId('');
              }}
              disabled={loadingExamTypes}
            >
              <SelectTrigger className="rounded-xl h-11 bg-slate-50 border-none font-bold text-slate-700">
                <SelectValue
                  placeholder={
                    loadingExamTypes ? 'Loading exam types...' : examType || 'Select exam type'
                  }
                />
              </SelectTrigger>
              <SelectContent>
                {loadingExamTypes ? (
                  <SelectItem value="__loading__" disabled>
                    Loading exam types...
                  </SelectItem>
                ) : allExamTypeOptions.length === 0 ? (
                  <SelectItem value="__empty__" disabled>
                    No exam types configured
                  </SelectItem>
                ) : (
                  allExamTypeOptions.map((type) => (
                    <SelectItem key={type.id || type.title} value={type.title}>
                      {type.title}
                      {type.term ? ` ({type.term})` : ''}
                    </SelectItem>
                  ))
                )}
              </SelectContent>
            </Select>
          </div>

          {/* Term */}
          <div className="space-y-1.5">
            <label className="text-[10px] font-black uppercase tracking-widest text-slate-400">
              Term
            </label>
            <Select value={term} onValueChange={setTerm}>
              <SelectTrigger className="rounded-xl h-11 bg-slate-50 border-none font-bold text-slate-700">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="Term 1">Term 1</SelectItem>
                <SelectItem value="Term 2">Term 2</SelectItem>
                <SelectItem value="Term 3">Term 3</SelectItem>
              </SelectContent>
            </Select>
          </div>

          {/* Search Student */}
          <div className="space-y-1.5">
            <label className="text-[10px] font-black uppercase tracking-widest text-slate-400">
              Search Student
            </label>
            <div className="relative">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" size={14} />
              <Input
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder="Name/ID..."
                className="pl-9 h-11 rounded-xl bg-slate-50 border-none font-bold text-sm"
              />
            </div>
          </div>

          {/* Class Average */}
          <div className="space-y-1.5 flex flex-col justify-end">
            <label className="text-[10px] font-black uppercase tracking-widest text-slate-400">
              Class Average
            </label>
            <div className="h-11 rounded-xl bg-indigo-50 px-3 flex items-center justify-between">
              <span className="font-black text-indigo-700 text-sm">{classMeanScore}%</span>
              <span className="text-[10px] font-bold text-indigo-500">
                {studentResults.length} Students
              </span>
            </div>
          </div>
        </div>
      </Card>

      {/* Empty state — no results match the selected filters */}
      {!hasResults && (
        <Card className="border-none shadow-sm rounded-[2.5rem] bg-white p-12 text-center">
          <div className="flex flex-col items-center gap-4 max-w-md mx-auto">
            <div className="p-4 bg-slate-50 rounded-full text-slate-300">
              <Search size={36} />
            </div>
            <p className="text-slate-500 font-bold">
              No result records found for the selected filters.
            </p>
            <p className="text-sm text-slate-400 max-w-xs mx-auto">
              Try adjusting the Academic Year, Grade, Stream, Term, Exam Type, or
              clear the Search Student field.
            </p>
          </div>
        </Card>
      )}

      {/* Analytics Summary Stats */}
      {hasResults && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <Card className="border-none shadow-sm rounded-[2rem] bg-indigo-600 text-white p-6 relative overflow-hidden flex flex-col justify-between">
            <div className="absolute right-[-10px] top-[-10px] opacity-10 pointer-events-none">
              <BarChart3 size={96} />
            </div>
            <div>
              <p className="text-xs font-black uppercase tracking-widest text-indigo-200">
                Class Mean Score
              </p>
              <h3 className="text-4xl font-black text-white mt-1">{classMeanScore}%</h3>
            </div>
            <div className="mt-4 pt-3 border-t border-indigo-500/50 flex items-center justify-between text-xs font-bold text-indigo-100">
              <span>Overall Cohort Average</span>
              <Badge className="bg-white/20 text-white border-none">{selectedGradeName}</Badge>
            </div>
          </Card>

          <Card className="border-none shadow-sm rounded-[2rem] bg-white p-6 flex flex-col justify-between">
            <div className="flex justify-between items-start">
              <div>
                <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">
                  Total Analyzed
                </p>
                <h3 className="text-3xl font-black text-slate-900 mt-1">{studentResults.length}</h3>
              </div>
              <div className="p-3 bg-blue-50 text-blue-600 rounded-2xl">
                <Users size={22} />
              </div>
            </div>
            <p className="text-xs font-bold text-slate-500 mt-4">{selectedStreamName}</p>
          </Card>

          <Card className="border-none shadow-sm rounded-[2rem] bg-white p-6 flex flex-col justify-between">
            <div className="flex justify-between items-start">
              <div>
                <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">
                  Top Performer
                </p>
                <h3 className="text-3xl font-black text-emerald-600 mt-1">
                  {studentResults[0] ? `${studentResults[0].meanScore}%` : '0%'}
                </h3>
              </div>
              <div className="p-3 bg-emerald-50 text-emerald-600 rounded-2xl">
                <Trophy size={22} />
              </div>
            </div>
            <p className="text-xs font-bold text-slate-500 mt-4">
              Top Student: {studentResults[0]?.name || 'N/A'}
            </p>
          </Card>

          <Card className="border-none shadow-sm rounded-[2rem] bg-white p-6 flex flex-col justify-between">
            <div className="flex justify-between items-start">
              <div>
                <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">
                  Subjects Analyzed
                </p>
                <h3 className="text-3xl font-black text-slate-900 mt-1">
                  {subjectSummaries.length}
                </h3>
              </div>
              <div className="p-3 bg-purple-50 text-purple-600 rounded-2xl">
                <BookOpen size={22} />
              </div>
            </div>
            <p className="text-xs font-bold text-slate-500 mt-4">CBC Curriculum Areas</p>
          </Card>
        </div>
      )}

      {/* Grade Distribution & Top Performers */}
      {hasResults && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <Card className="lg:col-span-2 border-none shadow-sm rounded-[2.5rem] bg-white p-8">
            <CardHeader className="px-0 pt-0 pb-6 border-b">
              <div className="flex items-center justify-between">
                <CardTitle className="text-xl font-black text-slate-900">Grade Distribution Matrix</CardTitle>
                <Badge variant="outline" className="rounded-lg border-slate-200 font-bold">
                  {studentResults.length} Learners
                </Badge>
              </div>
            </CardHeader>
            <CardContent className="px-0 pt-6 space-y-6">
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
                <div className="bg-emerald-50/70 p-4 rounded-2xl border border-emerald-100">
                  <div className="flex items-center justify-between mb-1">
                    <Badge className="bg-emerald-600 text-white font-black text-[10px]">EE</Badge>
                    <span className="text-xs font-bold text-emerald-700">80-100%</span>
                  </div>
                  <p className="text-2xl font-black text-emerald-900">{gradeDistribution.EE.count}</p>
                  <p className="text-[10px] font-bold text-emerald-600 uppercase mt-1">
                    {gradeDistribution.EE.pct}% of class
                  </p>
                </div>
                <div className="bg-blue-50/70 p-4 rounded-2xl border border-blue-100">
                  <div className="flex items-center justify-between mb-1">
                    <Badge className="bg-blue-600 text-white font-black text-[10px]">ME</Badge>
                    <span className="text-xs font-bold text-blue-700">65-79%</span>
                  </div>
                  <p className="text-2xl font-black text-blue-900">{gradeDistribution.ME.count}</p>
                  <p className="text-[10px] font-bold text-blue-600 uppercase mt-1">
                    {gradeDistribution.ME.pct}% of class
                  </p>
                </div>
                <div className="bg-amber-50/70 p-4 rounded-2xl border border-amber-100">
                  <div className="flex items-center justify-between mb-1">
                    <Badge className="bg-amber-600 text-white font-black text-[10px]">AE</Badge>
                    <span className="text-xs font-bold text-amber-700">50-64%</span>
                  </div>
                  <p className="text-2xl font-black text-amber-900">{gradeDistribution.AE.count}</p>
                  <p className="text-[10px] font-bold text-amber-600 uppercase mt-1">
                    {gradeDistribution.AE.pct}% of class
                  </p>
                </div>
                <div className="bg-rose-50/70 p-4 rounded-2xl border border-rose-100">
                  <div className="flex items-center justify-between mb-1">
                    <Badge className="bg-rose-600 text-white font-black text-[10px]">BE</Badge>
                    <span className="text-xs font-bold text-rose-700">0-49%</span>
                  </div>
                  <p className="text-2xl font-black text-rose-900">{gradeDistribution.BE.count}</p>
                  <p className="text-[10px] font-bold text-rose-600 uppercase mt-1">
                    {gradeDistribution.BE.pct}% of class
                  </p>
                </div>
              </div>
              <div className="space-y-2 pt-2">
                <p className="text-xs font-black uppercase tracking-widest text-slate-400">
                  Class Performance Spread
                </p>
                <div className="h-4 w-full bg-slate-100 rounded-full overflow-hidden flex">
                  <div
                    style={{ width: `${gradeDistribution.EE.pct}%` }}
                    className="bg-emerald-500 transition-all duration-500"
                    title={`EE: ${gradeDistribution.EE.pct}%`}
                  />
                  <div
                    style={{ width: `${gradeDistribution.ME.pct}%` }}
                    className="bg-blue-500 transition-all duration-500"
                    title={`ME: ${gradeDistribution.ME.pct}%`}
                  />
                  <div
                    style={{ width: `${gradeDistribution.AE.pct}%` }}
                    className="bg-amber-500 transition-all duration-500"
                    title={`AE: ${gradeDistribution.AE.pct}%`}
                  />
                  <div
                    style={{ width: `${gradeDistribution.BE.pct}%` }}
                    className="bg-rose-500 transition-all duration-500"
                    title={`BE: ${gradeDistribution.BE.pct}%`}
                  />
                </div>
              </div>
            </CardContent>
          </Card>

          <Card className="border-none shadow-sm rounded-[2.5rem] bg-white p-8">
            <CardHeader className="px-0 pt-0 pb-6 border-b">
              <CardTitle className="text-xl font-black text-slate-900 flex items-center gap-2">
                <Award className="text-amber-500" size={22} /> Top Performers
              </CardTitle>
              <CardDescription>Highest ranking learners in this assessment cohort.</CardDescription>
            </CardHeader>
            <CardContent className="px-0 pt-6 space-y-4">
              {topPerformers.map((student) => (
                <div key={student.studentId} className="flex items-center justify-between p-4 bg-slate-50/80 rounded-2xl border border-slate-100">
                  <div className="flex items-center gap-3">
                    <div className="w-9 h-9 rounded-xl flex items-center justify-center font-black text-sm text-white shrink-0 shadow-sm bg-amber-500">
                      #{student.rank}
                    </div>
                    <div>
                      <p className="font-bold text-slate-900 text-sm leading-tight">{student.name}</p>
                      <p className="text-[11px] text-slate-400 font-medium">
                        Stream: {student.stream} • ID: {student.assessmentNo}
                      </p>
                    </div>
                  </div>
                  <div className="text-right">
                    <p className="font-black text-indigo-600 text-base">{student.meanScore}%</p>
                    <p className="text-[10px] font-bold text-slate-400 uppercase">{student.totalMarks} pts</p>
                  </div>
                </div>
              ))}
            </CardContent>
          </Card>
        </div>
      )}

      {/* Subject Performance Ranking */}
      {hasResults && (
        <Card className="border-none shadow-sm rounded-[2.5rem] bg-white overflow-hidden">
          <CardHeader className="p-8 border-b bg-slate-50/40">
            <CardTitle className="text-xl font-black text-slate-900">Subject Performance Ranking</CardTitle>
            <CardDescription>Learning areas ranked by average class score from highest to lowest.</CardDescription>
          </CardHeader>
          <CardContent className="p-0">
            <div className="overflow-x-auto">
              <table className="w-full text-sm text-left border-collapse">
                <thead className="bg-slate-50/80 border-b">
                  <tr>
                    <th className="px-8 py-5 font-black text-[10px] uppercase tracking-widest text-slate-400">Rank</th>
                    <th className="px-8 py-5 font-black text-[10px] uppercase tracking-widest text-slate-400">Learning Area</th>
                    <th className="px-8 py-5 font-black text-[10px] uppercase tracking-widest text-slate-400 text-center">Subject Mean</th>
                    <th className="px-8 py-5 font-black text-[10px] uppercase tracking-widest text-slate-400 text-center">Highest Score</th>
                    <th className="px-8 py-5 font-black text-[10px] uppercase tracking-widest text-slate-400 text-center">Lowest Score</th>
                    <th className="px-8 py-5 font-black text-[10px] uppercase tracking-widest text-slate-400 text-right">Pass Rate (≥50%)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {subjectSummaries.map((subj, idx) => (
                    <tr key={subj.id} className="hover:bg-slate-50/50 transition-colors">
                      <td className="px-8 py-5 font-bold text-slate-400">#{idx + 1}</td>
                      <td className="px-8 py-5 font-bold text-slate-900">{subj.name}</td>
                      <td className="px-8 py-5 text-center">
                        <span className="font-black text-indigo-600 bg-indigo-50 px-3 py-1 rounded-xl">{subj.mean}%</span>
                      </td>
                      <td className="px-8 py-5 text-center font-bold text-emerald-600">{subj.highest}%</td>
                      <td className="px-8 py-5 text-center font-bold text-rose-500">{subj.lowest}%</td>
                      <td className="px-8 py-5 text-right">
                        <Badge className={cn('font-bold', subj.passRate >= 70 ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-50 text-amber-700')}>
                          {subj.passRate}% Meeting Threshold
                        </Badge>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Class Results Breakdown Table */}
      {hasResults && (
        <Card className="border-none shadow-sm rounded-[2.5rem] bg-white overflow-hidden print:shadow-none print:rounded-none">
          <CardHeader className="p-8 border-b bg-slate-50/40 print:p-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 action-bar">
              <div>
                <CardTitle className="text-2xl font-black text-slate-900">Class Results Breakdown</CardTitle>
                <CardDescription>Official score sheet showing individual subject scores, total marks, mean score, and overall rank.</CardDescription>
              </div>
              <Badge className="bg-indigo-600 text-white font-bold px-4 py-1.5 rounded-xl print:hidden">
                {studentResults.length} Students Ranked
              </Badge>
            </div>
          </CardHeader>
          <CardContent className="p-0">
            <div className="w-full overflow-x-auto block">
              <table className="w-full text-sm text-left border-collapse min-w-[650px] table-auto">
                <thead className="bg-slate-50/80 border-b">
                  <tr>
                    <th className="px-4 py-3 whitespace-nowrap font-black text-[10px] uppercase tracking-widest text-slate-400 border-r w-16 text-center">Rank</th>
                    <th className="px-4 py-3 whitespace-nowrap font-black text-[10px] uppercase tracking-widest text-slate-400 border-r min-w-[200px]">Student Name & Admin No</th>
                    {selectedStream === 'all' && (
                      <th className="px-4 py-3 whitespace-nowrap font-black text-[10px] uppercase tracking-widest text-slate-400 text-center border-r">Stream</th>
                    )}
                    {subjectSummaries.map((subj) => (
                      <th key={subj.id} className="px-4 py-3 whitespace-nowrap font-black text-[10px] uppercase tracking-widest text-slate-600 text-center border-r min-w-[90px]">
                        {subj.name}
                      </th>
                    ))}
                    <th className="px-4 py-3 whitespace-nowrap font-black text-[10px] uppercase tracking-widest text-indigo-700 text-center bg-indigo-50/50 min-w-[90px]">Total Marks</th>
                    <th className="px-4 py-3 whitespace-nowrap font-black text-[10px] uppercase tracking-widest text-indigo-700 text-center bg-indigo-50/50 min-w-[90px]">Mean (%)</th>
                    <th className="px-4 py-3 whitespace-nowrap font-black text-[10px] uppercase tracking-widest text-slate-700 text-center min-w-[90px]">Level</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {studentResults.map((student) => {
                    const subjectList = Array.from(
                      new Set(studentResults.flatMap((s) => Object.keys(s.scores)))
                    );
                    return (
                      <tr key={student.studentId} className="hover:bg-slate-50 transition-colors">
                        <td className="px-4 py-3 whitespace-nowrap font-black text-center border-r text-slate-900">#{student.rank}</td>
                        <td className="px-4 py-3 whitespace-nowrap border-r">
                          <p className="font-bold text-slate-900">{student.name}</p>
                          <p className="text-[10px] font-black text-slate-400 uppercase tracking-tight">Admin No: {student.assessmentNo}</p>
                        </td>
                        {selectedStream === 'all' && (
                          <td className="px-4 py-3 whitespace-nowrap text-center font-bold text-slate-600 border-r">
                            <Badge variant="outline" className="rounded-lg border-slate-200 text-xs">{student.stream}</Badge>
                          </td>
                        )}
                        {subjectList.map((area) => (
                          <td key={area} className="px-3 py-3 whitespace-nowrap border-r text-center font-bold text-slate-700">
                            {student.scores[area] !== undefined ? student.scores[area] : '—'}
                          </td>
                        ))}
                        <td className="px-4 py-3 whitespace-nowrap text-center bg-indigo-50/20 font-black text-indigo-900">{student.totalMarks}</td>
                        <td className="px-4 py-4 text-center bg-indigo-50/20 font-black text-indigo-700 text-base">{student.meanScore}%</td>
                        <td className="px-4 py-4 text-center">
                          <Badge variant="outline" className={cn('font-bold', student.level === 'EE' && 'bg-emerald-50 text-emerald-700 border-emerald-200', student.level === 'ME' && 'bg-blue-50 text-blue-700 border-blue-200', student.level === 'AE' && 'bg-amber-50 text-amber-700 border-amber-200', student.level === 'BE' && 'bg-rose-50 text-rose-700 border-rose-200')}>
                            {student.level}
                          </Badge>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Official Footer Notice (print only) */}
      <div className="hidden print:block text-center pt-8 border-t border-slate-300 text-xs text-slate-500 space-y-2">
        <div className="flex justify-between px-12 pt-6 pb-12 font-bold text-slate-800">
          <div>
            <p>Class Teacher Signature: .......................................</p>
            <p className="text-[10px] text-slate-400 font-normal mt-1">Date: {new Date().toLocaleDateString()}</p>
          </div>
          <div>
            <p>Headteacher Stamp & Sign: .......................................</p>
            <p className="text-[10px] text-slate-400 font-normal mt-1">Official Seal</p>
          </div>
        </div>
        <p>This is an official computer-generated Results Analysis Report for Munyaka Primary and Junior School.</p>
      </div>
    </div>
  );
};

export default ResultsAnalysis;
