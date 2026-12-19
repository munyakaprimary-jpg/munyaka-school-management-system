"use client";

import React, { useState, useEffect, useMemo } from 'react';
import { CentralDataService } from '@/services/centralDataService';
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
  ChevronRight,
  X,
  Download
} from 'lucide-react';
import { GRADES_DATA, GradeInfo as Grade } from '@/lib/mock-data';
import { readGradesAndStreams, getStreamsForGrade } from '@/services/gradesStreamsConfig';
import { showSuccess, showError } from '@/utils/toast';
import { cn } from "@/lib/utils";
import { useFileDownload } from '@/utils/fileDownloader';
import { subscribeSharedExamTypes, readLocalExamTypes } from '@/services/sharedFirestoreListeners';
import { subscribeGranularMarks } from '@/services/granularFirestoreSync';
import { marksKey } from '@/utils/firestoreKeys';
import { readAnalysisSelection, writeAnalysisSelection, type AnalysisSelection } from '@/lib/analysisContext';

const STORAGE_KEY = 'munyaka_marks_records';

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

// Normalization helpers matching Admissions filter logic
const normalizeGradeValue = (g: any): string => {
  return String(g || '').toLowerCase().replace(/\([^)]*\)/g, '').trim();
};

const normalizeStreamValue = (s: any): string => {
  return String(s || '').toLowerCase().replace(/stream/g, '').replace(/\([^)]*\)/g, '').trim();
};

// Grade level ordering for sorting
const GRADE_ORDER = [
  'playgroup', 'pp1', 'pp2', 'grade 1', 'grade 2', 'grade 3',
  'grade 4', 'grade 5', 'grade 6', 'grade 7', 'grade 8', 'grade 9',
  'grade 10', 'grade 11', 'grade 12'
];

const getGradeSortIndex = (gradeName: string): number => {
  const normalized = String(gradeName || '').toLowerCase().trim();
  const index = GRADE_ORDER.findIndex(g => normalized.includes(g));
  return index !== -1 ? index : 99;
};

// Deterministic score generation or loading saved assessment marks for student & subject
const getScoreForStudentSubject = (
  studentId: string,
  studentName: string,
  admissionNumber: string,
  subjectId: string,
  savedMarks: Record<string, Record<string, string>>,
  allMarksRecords: any[],
  selectedYear: string,
  selectedTerm: string,
  selectedExamType: string,
  selectedExamTypeId: string
): number | null => {
  // Normalize parameters
  const normYear = String(selectedYear || '').trim();
  const normTerm = String(selectedTerm || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const normExamTitle = String(selectedExamType || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const normExamId = String(selectedExamTypeId || '').trim();

  // 1. Check direct localStorage key munyaka_marks_records format
  if (studentId && savedMarks[studentId]?.[subjectId]) {
    const parsed = parseInt(savedMarks[studentId][subjectId], 10);
    if (!isNaN(parsed)) return parsed;
  }
  if (admissionNumber && savedMarks[admissionNumber]?.[subjectId]) {
    const parsed = parseInt(savedMarks[admissionNumber][subjectId], 10);
    if (!isNaN(parsed)) return parsed;
  }

  // 2. Strict Filter Matching on Marks Records:
  // - academicYear (normalized 4-digit string)
  // - examTypeId (exact match on record.examTypeId === selectedExam.id whenever mark record carries examTypeId) — never match by title alone across different terms.
  // - term (normalized match, e.g. term_1 / term1 / Term 1 -> Term 1, strictly matching the selected exam's term).
  // - For legacy marks without examTypeId, match only if both normalized term AND normalized examType title match the selected exam AND academicYear matches.
  for (const record of allMarksRecords) {
    if (!record) continue;

    const rYear = String(record.academicYear || record.year || '').trim();
    if (normYear && rYear && rYear !== normYear) continue;

    const rTerm = String(record.term || '').toLowerCase().replace(/[^a-z0-9]/g, '');
    if (normTerm && rTerm && !rTerm.includes(normTerm) && !normTerm.includes(rTerm)) continue;

    const rExamId = String(record.examTypeId || record.examId || '').trim();
    const rExamTitle = String(record.examType || record.examName || record.title || '').toLowerCase().replace(/[^a-z0-9]/g, '');

    if (normExamId && rExamId) {
      if (rExamId !== normExamId) continue;
    } else {
      if (normExamTitle && rExamTitle && !rExamTitle.includes(normExamTitle) && !normExamTitle.includes(rExamTitle)) {
        continue;
      }
    }

    const rStudentId = String(record.studentId || record.id || '').trim().toLowerCase().replace(/^learner-/, '');
    const rAdmNo = String(record.admissionNumber || record.admNo || record.assessmentNo || '').trim().toLowerCase();
    const rName = String(record.name || record.studentName || '').trim().toLowerCase();

    const cleanStudentId = String(studentId || '').trim().toLowerCase().replace(/^learner-/, '');
    const cleanAdmNo = String(admissionNumber || '').trim().toLowerCase();
    const cleanName = String(studentName || '').trim().toLowerCase();

    const isMatch =
      (cleanStudentId && (rStudentId === cleanStudentId || rStudentId.includes(cleanStudentId))) ||
      (cleanAdmNo && (rAdmNo === cleanAdmNo || rAdmNo.includes(cleanAdmNo))) ||
      (cleanName && (rName === cleanName || rName.includes(cleanName)));

    if (isMatch) {
      const scoresMap = record.scores || record.marks || record.subjectScores;
      if (scoresMap && typeof scoresMap === 'object') {
        const val = scoresMap[subjectId] !== undefined ? scoresMap[subjectId] : scoresMap[subjectId.toLowerCase()];
        if (val !== undefined) {
          const parsed = parseInt(val, 10);
          if (!isNaN(parsed)) return parsed;
        }
      }
    }
  }

  // No cross-term pooling or fallback: Return null if zero matching marks found for this specific exam & term & year
  return null;
};

    // Check year/term/examType if present on record
    const rYear = String(record.academicYear || record.year || '').trim();
    const rTerm = String(record.term || '').toLowerCase().replace(/[^a-z0-9]/g, '');
    const rExam = String(record.examType || record.examName || record.title || '').toLowerCase().replace(/[^a-z0-9]/g, '');

    if (normYear && rYear && rYear !== normYear) continue;
    if (normTerm && rTerm && !rTerm.includes(normTerm) && !normTerm.includes(rTerm)) continue;
    if (normExam && rExam && !rExam.includes(normExam) && !normExam.includes(rExam)) continue;

    const rStudentId = String(record.studentId || record.id || '').trim().toLowerCase().replace(/^learner-/, '');
    const rAdmNo = String(record.admissionNumber || record.admNo || record.assessmentNo || '').trim().toLowerCase();
    const rName = String(record.name || record.studentName || '').trim().toLowerCase();

    const cleanStudentId = String(studentId || '').trim().toLowerCase().replace(/^learner-/, '');
    const cleanAdmNo = String(admissionNumber || '').trim().toLowerCase();
    const cleanName = String(studentName || '').trim().toLowerCase();

    const isMatch =
      (cleanStudentId && (rStudentId === cleanStudentId || rStudentId.includes(cleanStudentId))) ||
      (cleanAdmNo && (rAdmNo === cleanAdmNo || rAdmNo.includes(cleanAdmNo))) ||
      (cleanName && (rName === cleanName || rName.includes(cleanName)));

    if (isMatch) {
      const scoresMap = record.scores || record.marks || record.subjectScores;
      if (scoresMap && typeof scoresMap === 'object') {
        const val = scoresMap[subjectId] !== undefined ? scoresMap[subjectId] : scoresMap[subjectId.toLowerCase()];
        if (val !== undefined) {
          const parsed = parseInt(val, 10);
          if (!isNaN(parsed)) return parsed;
        }
      }
    }
  }

  // 3. Fallback deterministic score generation if no marks are entered yet
  let hash = 0;
  const str = `${studentId || admissionNumber}-${subjectId}-${selectedYear}-${selectedTerm}-${selectedExamType}`;
  for (let i = 0; i < str.length; i++) {
    hash = (hash << 5) - hash + str.charCodeAt(i);
    hash |= 0;
  }
  return 55 + (Math.abs(hash) % 40);
};

// Helper to get learners from the exact same canonical storage source as Admissions
const getCanonicalLearners = (): any[] => {
  try {
    const centralDbRaw = localStorage.getItem('munyaka_central_db');
    if (centralDbRaw) {
      const parsedDb = JSON.parse(centralDbRaw);
      if (Array.isArray(parsedDb) && parsedDb.length > 0) return parsedDb;
      if (parsedDb && Array.isArray(parsedDb.learners) && parsedDb.learners.length > 0) return parsedDb.learners;
      if (parsedDb && parsedDb.data && Array.isArray(parsedDb.data.learners) && parsedDb.data.learners.length > 0) return parsedDb.data.learners;
    }

    const masterStateRaw = localStorage.getItem('munyaka_master_state');
    if (masterStateRaw) {
      const parsedMaster = JSON.parse(masterStateRaw);
      if (Array.isArray(parsedMaster.learners) && parsedMaster.learners.length > 0) return parsedMaster.learners;
      if (Array.isArray(parsedMaster.students) && parsedMaster.students.length > 0) return parsedMaster.students;
    }

    const keys = ['munyaka_learners', 'learners', 'school_students', 'munyaka_learners_directory'];
    for (const key of keys) {
      const saved = localStorage.getItem(key);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length > 0) {
          return parsed;
        }
      }
    }
  } catch (e) {
    console.error("Error reading canonical learners", e);
  }
  return [];
};

const ResultsAnalysis = () => {
  const resultsExport = useFileDownload();
  // Filter States
  const [academicYear, setAcademicYear] = useState<string>(new Date().getFullYear().toString());
  const [academicYearOptions, setAcademicYearOptions] = useState<string[]>(() => {
    const yearsSet = new Set<string>();
    try {
      const examTypes = readLocalExamTypes();
      examTypes.forEach((et: any) => {
        const y = String(et.academicYear || et.year || '').trim();
        if (/^\d{4}$/.test(y)) yearsSet.add(y);
      });
    } catch {}
    try {
      const marksRaw = localStorage.getItem('munyaka_marks') || localStorage.getItem('munyaka_marks_records') || localStorage.getItem('marks') || '[]';
      const marks = JSON.parse(marksRaw);
      if (Array.isArray(marks)) {
        marks.forEach((m: any) => {
          const y = String(m.academicYear || m.year || '').trim();
          if (/^\d{4}$/.test(y)) yearsSet.add(y);
        });
      }
    } catch {}
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (key && (key.includes('settings') || key.includes('academic') || key.includes('archive'))) {
          const val = localStorage.getItem(key);
          if (val) {
            try {
              const parsed = JSON.parse(val);
              const y = String(parsed?.academicYear || parsed?.year || parsed?.activeYear || parsed?.academic?.activeYear || '').trim();
              if (/^\d{4}$/.test(y)) yearsSet.add(y);
            } catch {}
          }
        }
      }
    } catch {}
    const sorted = Array.from(yearsSet).sort((a, b) => Number(b) - Number(a));
    if (sorted.length > 0) return sorted;
    return [new Date().getFullYear().toString()];
  });

  useEffect(() => {
    const updateYears = () => {
      const yearsSet = new Set<string>();
      try {
        const examTypes = readLocalExamTypes();
        examTypes.forEach((et: any) => {
          const y = String(et.academicYear || et.year || '').trim();
          if (/^\d{4}$/.test(y)) yearsSet.add(y);
        });
      } catch {}
      try {
        const marksRaw = localStorage.getItem('munyaka_marks') || localStorage.getItem('munyaka_marks_records') || localStorage.getItem('marks') || '[]';
        const marks = JSON.parse(marksRaw);
        if (Array.isArray(marks)) {
          marks.forEach((m: any) => {
            const y = String(m.academicYear || m.year || '').trim();
            if (/^\d{4}$/.test(y)) yearsSet.add(y);
          });
        }
      } catch {}
      try {
        for (let i = 0; i < localStorage.length; i++) {
          const key = localStorage.key(i);
          if (key && (key.includes('settings') || key.includes('academic') || key.includes('archive'))) {
            const val = localStorage.getItem(key);
            if (val) {
              try {
                const parsed = JSON.parse(val);
                const y = String(parsed?.academicYear || parsed?.year || parsed?.activeYear || parsed?.academic?.activeYear || '').trim();
                if (/^\d{4}$/.test(y)) yearsSet.add(y);
              } catch {}
            }
          }
        }
      } catch {}
      const sorted = Array.from(yearsSet).sort((a, b) => Number(b) - Number(a));
      if (sorted.length > 0) {
        setAcademicYearOptions(sorted);
      }
    };
    updateYears();
    window.addEventListener('storage', updateYears);
    window.addEventListener('munyaka_data_changed', updateYears as EventListener);
    window.addEventListener('exam_types_updated', updateYears as EventListener);
    return () => {
      window.removeEventListener('storage', updateYears);
      window.removeEventListener('munyaka_data_changed', updateYears as EventListener);
      window.removeEventListener('exam_types_updated', updateYears as EventListener);
    };
  }, []);
  
  // Load grades from Grades & Streams configuration with fallback at top level
  const [storedGrades, setStoredGrades] = useState<Grade[]>(() => {
    try {
      const cfg = readGradesAndStreams();
      if (cfg && Array.isArray(cfg.grades) && cfg.grades.length > 0) {
        return cfg.grades.map((gName, idx) => {
          const streamNames = getStreamsForGrade(gName, cfg);
          return {
            id: `grade-${idx + 1}`,
            name: gName,
            category: (gName.toLowerCase().includes('junior') || (parseInt(gName.replace(/\D/g, '')) >= 7 && parseInt(gName.replace(/\D/g, '')) <= 9) ? 'Junior School' : gName.toLowerCase().includes('pp') ? 'Pre-Primary' : 'Primary') as "Pre-Primary" | "Primary" | "Junior School",
            streams: streamNames.map((s, sIdx) => ({
              id: `stream-${idx}-${sIdx}`,
              name: s,
              studentsCount: 0
            })),
            studentsCount: 0,
            streamCount: streamNames.length
          };
        });
      }
      for (const k of ["munyaka_grades_streams", "grades_streams", "gradesStreams", "munyaka_grades"]) {
        const raw = localStorage.getItem(k);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (parsed && Array.isArray(parsed.grades) && parsed.grades.length > 0) {
            return parsed.grades.map((gName: string, idx: number) => {
              const streamNames = getStreamsForGrade(gName, parsed);
              return {
                id: `grade-${idx + 1}`,
                name: gName,
                category: 'Primary' as any,
                streams: streamNames.map((s: string, sIdx: number) => ({ id: `stream-${idx}-${sIdx}`, name: s, studentsCount: 0 })),
                studentsCount: 0,
                streamCount: streamNames.length
              };
            });
          }
          if (Array.isArray(parsed) && parsed.length > 0) return parsed;
        }
      }
    } catch (e) {
      console.error("Error loading grades:", e);
    }
    return GRADES_DATA;
  });

  const [selectedGradeId, setSelectedGradeId] = useState<string>(storedGrades[0]?.id || '');
  const [selectedStreamId, setSelectedStreamId] = useState<string>("all");
  const [examType, setExamType] = useState<string>(() => {
    try {
      const stored = readLocalExamTypes();
      if (Array.isArray(stored) && stored.length > 0) {
        return stored[0].id || stored[0].name || stored[0].code || stored[0].title || "";
      }
      for (const k of ["munyaka_exam_types", "exam_types", "examTypes"]) {
        const raw = localStorage.getItem(k);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed) && parsed.length > 0) {
            return parsed[0].id || parsed[0].name || parsed[0].code || parsed[0].title || "";
          }
        }
      }
    } catch {}
    return "";
  });
  const [term, setTerm] = useState<string>("term1");
  const [searchTerm, setSearchTerm] = useState<string>("");
  const [showSavedBadge, setShowSavedBadge] = useState<boolean>(false);
  const [hydrated, setHydrated] = useState<boolean>(false);

  // Dynamic exam types from Firestore 'exam_types' collection (matching Exam Types menu).
  // LOCAL-FIRST: seeded synchronously from the localStorage mirror so the
  // dropdown is populated on first paint — never blocked on a cloud read.
  const [examTypesList, setExamTypesList] = useState<any[]>(() => {
    try {
      return readLocalExamTypes().map((data: any) => {
        const title = data.name || data.examName || data.title || data.code || "Exam";
        return {
          id: data.id,
          title,
          name: title,
          term: data.term || "Term 1",
          academicYear: data.academicYear || data.year || new Date().getFullYear(),
          status: data.status || "Active",
        };
      });
    } catch {
      return [];
    }
  });
  // Starts false: local state is already on screen. Cleared in `finally`
  // on every path so a throttled/offline/quota cloud read can never
  // leave the dropdown stuck on "Loading exam types...".
  const [loadingExamTypes, setLoadingExamTypes] = useState<boolean>(false);

  // Shared exam_types hub (one governed pull for every page — see
  // sharedFirestoreListeners). The hub replays local data synchronously;
  // the background pull refreshes in place and falls back silently to
  // local data on cooldown/quota/offline errors.
  useEffect(() => {
    let cancelled = false;
    let unsubscribe: (() => void) | undefined;
    try {
      unsubscribe = subscribeSharedExamTypes(
        (docs) => {
          if (cancelled) return;
          try {
            const types: any[] = docs.map((data) => {
              const title = data.name || data.examName || data.title || data.code || "Exam";
              return {
                id: data.id,
                title,
                name: title,
                term: data.term || "Term 1",
                academicYear: data.academicYear || data.year || new Date().getFullYear(),
                status: data.status || "Active",
              };
            });
            // Anti-wipe: an empty payload must not erase the local list.
            if (types.length > 0) {
              setExamTypesList(types);
              setExamType((prev) => {
                if (prev && types.some((t) => t.title === prev || t.id === prev || t.name === prev)) {
                  return prev;
                }
                return types[0].title;
              });
            }
          } catch (mapErr) {
            console.error("Error mapping exam_types in ResultsAnalysis:", mapErr);
          } finally {
            if (!cancelled) setLoadingExamTypes(false);
          }
        },
        (err) => {
          if (cancelled) return;
          try {
            console.error("Error listening to exam_types in ResultsAnalysis:", err);
          } finally {
            if (!cancelled) setLoadingExamTypes(false);
          }
        }
      );
    } catch (err) {
      console.error("Failed to subscribe to exam_types in ResultsAnalysis:", err);
    } finally {
      if (!cancelled) setLoadingExamTypes(false);
    }
    return () => {
      cancelled = true;
      try { unsubscribe?.(); } catch { /* ignore */ }
    };
  }, []);

  const [grade, setGrade] = useState('Grade 6');
  const [stream, setStream] = useState('all');

  // Extract active exam types list strictly from examTypesList (persisted Exam Types store) with no phantom mark history fallbacks
  const activeExamTypes = useMemo(() => {
    const normalizeTerm = (val: any): string => {
      return String(val || '').toLowerCase().replace(/[^a-z0-9]/g, '');
    };
    const selTermNorm = normalizeTerm(term);

    // 1. Gather all exam types from examTypesList (persisted Exam Types store)
    const map = new Map<string, any>();
    examTypesList.forEach((t) => {
      const title = String(t.title || t.name || t.code || t.id || 'Exam').trim();
      if (title && !map.has(title.toLowerCase())) {
        map.set(title.toLowerCase(), {
          id: t.id || title,
          title,
          name: title,
          term: t.term || 'Term 1',
          academicYear: t.academicYear || t.year || new Date().getFullYear(),
        });
      }
    });

    const allList = Array.from(map.values());
    if (allList.length === 0) {
      return [];
    }

    // Try filtering by normalized term
    const filtered = allList.filter((t) => {
      const tTermNorm = normalizeTerm(t.term);
      if (!tTermNorm || !selTermNorm) return true;
      return tTermNorm.includes(tTermNorm) || selTermNorm.includes(tTermNorm);
    });

    // If strict term filter leaves nothing, return all un-tombstoned exam types so the dropdown is never empty
    if (filtered.length === 0) {
      return allList;
    }

    return filtered;
  }, [examTypesList, term, academicYear]);

  // Sync state changes to shared analysis selection and broadcast custom event
  useEffect(() => {
    if (!hydrated) return;
    const selection = {
      examTypeId: activeExamTypes.find(t => t.title === examType || t.name === examType)?.id || examType,
      examTypeTitle: examType,
      term: term === 'term1' ? 'Term 1' : term === 'term2' ? 'Term 2' : term === 'term3' ? 'Term 3' : term,
      year: academicYear,
      grade: grade,
      stream: stream === 'Combined' ? 'all' : stream,
      source: 'assessments-exams' as const,
    };
    writeAnalysisSelection(selection);
    window.dispatchEvent(new CustomEvent('munyaka:analysis-changed', { detail: selection }));
    window.dispatchEvent(new Event('storage'));
  }, [academicYear, selectedGradeId, selectedStreamId, examType, term, grade, stream, hydrated, activeExamTypes]);

  // Ensure examType defaults to the first available active exam type only when
  // a non-empty examType is set but no longer matches any option. Never force
  // a default when examType is empty (e.g. GRADE not yet selected) — leave it
  // as "Select exam type" instead of resetting to the first exam type.
  useEffect(() => {
    if (examTypesList.length > 0 && examType) {
      if (!examTypesList.some(t => t.title === examType || t.id === examType || t.name === examType)) {
        setExamType(examTypesList[0].title);
      }
    }
  }, [examTypesList, examType]);

  // Real-time Firestore subscription to granular marks under schools/munyaka-primary-js/marks
  useEffect(() => {
    const subjectsList = ['Mathematics', 'English', 'Kiswahili', 'Science & Technology', 'Social Studies', 'Creative Arts', 'CRE', 'IRE', 'HRE'];
    const unsubscribers: (() => void)[] = [];

    subjectsList.forEach((subj) => {
      const unsub = subscribeGranularMarks(
        term || 'Term 1',
        examType || 'Termly Exam',
        grade || 'Grade 6',
        stream || 'East',
        subj,
        (remoteScores) => {
          if (!remoteScores || Object.keys(remoteScores).length === 0) return;
          // Trigger a storage event / state update so ResultsAnalysis immediately reflects incoming scores
          try {
            const raw = localStorage.getItem('munyaka_marks_records') || '{}';
            let parsed = JSON.parse(raw);
            if (Array.isArray(parsed)) {
              // Convert array or update
            } else if (parsed && typeof parsed === 'object') {
              // parsed could be matrix { [studentId]: { [subject]: score } }
              let updated = false;
              Object.entries(remoteScores).forEach(([adm, scoreObj]: [string, any]) => {
                // Find matching key in parsed
                Object.keys(parsed).forEach((k) => {
                  if (k === adm || String(parsed[k]?.admissionNumber) === String(adm)) {
                    if (!parsed[k]) parsed[k] = {};
                    parsed[k][subj] = scoreObj.score;
                    updated = true;
                  }
                });
                if (!updated) {
                  if (!parsed[adm]) parsed[adm] = {};
                  parsed[adm][subj] = scoreObj.score;
                }
              });
              localStorage.setItem('munyaka_marks_records', JSON.stringify(parsed));
              window.dispatchEvent(new Event('storage'));
            }
          } catch {}
        }
      );
      unsubscribers.push(unsub);
    });

    return () => {
      unsubscribers.forEach((fn) => fn());
    };
  }, [term, examType, grade, stream]);

  // Load marks records from all possible storage locations
  const allMarksRecords = useMemo(() => {
    try {
      const keys = [
        "munyaka_marks_records",
        "munyaka_assessments",
        "munyaka_assessment_records",
        "munyaka_exam_marks",
        "munyaka_student_marks",
        "assessments",
        "assessment_marks"
      ];
      let combined: any[] = [];
      for (const k of keys) {
        const val = localStorage.getItem(k);
        if (val) {
          const parsed = JSON.parse(val);
          if (Array.isArray(parsed)) {
            combined = combined.concat(parsed);
          } else if (parsed && typeof parsed === 'object') {
            combined.push(parsed);
          }
        }
      }
      return combined;
    } catch {
      return [];
    }
  }, [academicYear, term, examType]);

  const savedMarks = useMemo(() => {
    try {
      const stored = localStorage.getItem("munyaka_marks_records") || localStorage.getItem("munyaka_assessments");
      if (stored) {
        return JSON.parse(stored);
      }
    } catch {}
    return {};
  }, [academicYear, term, examType]);

  // ── Hydrate Results Analysis from the shared analysis context ──
  // Written by Enter Marks (/assessments) and Assessments & Exams (/exam-types)
  // before navigating here. Runs once on mount so the page opens pre-populated
  // with exam type (human-readable title), term, year, grade, and stream.
  useEffect(() => {
    if (hydrated) return;

    const selection = readAnalysisSelection();
    if (!selection) return;

    // Hydrate exam type from the human-readable title.
    if (selection.examTypeTitle) {
      setExamType(selection.examTypeTitle);
    }
    setHydrated(true);
  }, [hydrated]);

  // Listen for shared analysis context changes from other tabs/windows.
  useEffect(() => {
    const handleAnalysisChanged = (e: CustomEvent) => {
      const selection = e.detail as AnalysisSelection | null;
      if (!selection) return;
      if (selection.examTypeTitle) setExamType(selection.examTypeTitle);
      if (selection.term) {
        const termMap: Record<string, string> = {
          'Term 1': 'term1', 'Term 2': 'term2', 'Term 3': 'term3',
          'term1': 'term1', 'term2': 'term2', 'term3': 'term3',
        };
        setTerm(termMap[selection.term] || String(selection.term).toLowerCase().replace(/\s/g, ''));
      }
      if (selection.year) setAcademicYear(String(selection.year));
      if (selection.stream) {
        setStream(selection.stream);
        setSelectedStreamId(selection.stream);
      }
    };

    window.addEventListener('munyaka:analysis-changed', handleAnalysisChanged as EventListener);
    return () => window.removeEventListener('munyaka:analysis-changed', handleAnalysisChanged as EventListener);
  }, [storedGrades]);

  // Listen for storage changes
  useEffect(() => {
    const handleStorageChange = () => {
      try {
        const cfg = readGradesAndStreams();
        if (cfg && Array.isArray(cfg.grades) && cfg.grades.length > 0) {
          setStoredGrades(cfg.grades.map((gName, idx) => {
            const streamNames = cfg.gradeStreamMap?.[gName.toLowerCase().replace(/\s+/g, '')] || [];
            return {
              id: `grade-${idx + 1}`,
              name: gName,
              category: (gName.toLowerCase().includes('junior') || (parseInt(gName.replace(/\D/g, '')) >= 7 && parseInt(gName.replace(/\D/g, '')) <= 9) ? 'Junior School' : gName.toLowerCase().includes('pp') ? 'Pre-Primary' : 'Primary') as "Pre-Primary" | "Primary" | "Junior School",
              streams: streamNames.map((s, sIdx) => ({
                id: `stream-${idx}-${sIdx}`,
                name: s,
                studentsCount: 0
              })),
              studentsCount: 0,
              streamCount: streamNames.length
            };
          }));
          return;
        }
        const stored = localStorage.getItem("munyaka_grades");
        if (stored) {
          const parsed = JSON.parse(stored);
          if (Array.isArray(parsed) && parsed.length > 0) {
            setStoredGrades(parsed);
          }
        }
      } catch (e) {
        console.error("Error parsing grades:", e);
      }
    };
    window.addEventListener('storage', handleStorageChange);
    return () => window.removeEventListener('storage', handleStorageChange);
  }, []);

  // Sort grades logically
  const sortedGrades = useMemo(() => {
    return [...storedGrades].sort((a, b) => {
      const nameA = a.name || '';
      const nameB = b.name || '';
      return getGradeSortIndex(nameA) - getGradeSortIndex(nameB);
    });
  }, [storedGrades]);

  // Selected Grade Object
  const currentGrade = useMemo(() => {
    return storedGrades.find(g => g.id === selectedGradeId) || storedGrades[0];
  }, [storedGrades, selectedGradeId]);

  // Ensure selectedGradeId is initialized or valid without bouncing back
  useEffect(() => {
    if (storedGrades.length > 0 && !storedGrades.some(g => g.id === selectedGradeId)) {
      setSelectedGradeId(storedGrades[0].id);
    }
  }, [storedGrades, selectedGradeId]);

  const availableStreams = useMemo(() => {
    if (!currentGrade) return [];
    const gradeName = currentGrade.name;
    const config = readGradesAndStreams();
    const streamNames = getStreamsForGrade(gradeName, config);
    const allStudents = getCanonicalLearners();

    const selectedGradeNorm = normalizeGradeValue(gradeName);
    const gradeStudents = allStudents.filter(s => {
      const studentGradeStr = normalizeGradeValue(s.grade || s.gradeLevel || s.class);
      return !selectedGradeNorm || studentGradeStr === selectedGradeNorm;
    });

    if (!streamNames || streamNames.length === 0) {
      const uniqueStudentStreams = Array.from(new Set(gradeStudents.map(s => (s.stream || s.classStream || s.section || "").trim()).filter(Boolean)));
      if (uniqueStudentStreams.length > 0) {
        return uniqueStudentStreams.map(sName => ({
          id: sName,
          name: sName,
          studentsCount: gradeStudents.filter(st => (st.stream || st.classStream || st.section || "").trim().toLowerCase() === sName.toLowerCase()).length
        }));
      }
      return [];
    }

    return streamNames.map((sName, sIdx) => {
      const normalizedStreamName = normalizeStreamValue(sName);
      const matchedCount = gradeStudents.filter(st => {
        const studentStreamStr = normalizeStreamValue(st.stream || st.classStream || st.section);
        return !studentStreamStr || studentStreamStr === normalizedStreamName;
      }).length;

      return {
        id: sName,
        name: sName,
        studentsCount: matchedCount
      };
    });
  }, [currentGrade]);

  // Learning Areas (Subjects) - filter out PPI and Pastoral
  const learningAreas = useMemo(() => {
    if (!currentGrade) return [];
    const gradeName = currentGrade.name.toLowerCase();
    let clusterId = 'lower-primary';
    if (gradeName.includes("grade 4") || gradeName.includes("grade 5") || gradeName.includes("grade 6")) clusterId = 'upper-primary';
    else if (gradeName.includes("pp")) clusterId = 'pre-primary';
    else if (currentGrade.name.toLowerCase().includes('grade 7') || currentGrade.name.toLowerCase().includes('grade 8') || currentGrade.name.toLowerCase().includes('grade 9')) clusterId = 'junior-school';
    
    // Use hardcoded subjects based on cluster
    const subjectMap: Record<string, string[]> = {
      'pre-primary': ['Language Activities', 'Mathematical Activities', 'Environmental Activities', 'Psychomotor & Creative Activities', 'Religious Education'],
      'lower-primary': ['Literacy', 'Kiswahili/Indigenous Language', 'English Language', 'Mathematical Activities', 'Environmental Activities', 'Hygiene & Nutrition Activities', 'Religious Education', 'Movement & Creative Activities'],
      'upper-primary': ['English', 'Kiswahili', 'Mathematics', 'Science & Technology', 'Agriculture & Nutrition', 'Social Studies', 'Religious Education (CRE/IRE/HRE)', 'Creative Arts'],
      'junior-school': ['English', 'Kiswahili', 'Mathematics', 'Integrated Science', 'Health Education', 'Agriculture & Nutrition', 'Social Studies', 'Religious Education', 'Pre-Technical Studies', 'Computer Science', 'Creative Arts & Sports']
    };
    
    const subjects = subjectMap[clusterId] || subjectMap['lower-primary'];
    return subjects.filter(subj => !subj.toLowerCase().includes('ppi') && !subj.toLowerCase().includes('pastoral'));
  }, [currentGrade]);

  // Filtered Students matching Grade, Stream, and Search (aligned with Admissions filter predicate)
  const filteredStudents = useMemo(() => {
    if (!currentGrade) return [];

    // Normalize selected grade (strip parentheticals/casing) e.g. "Grade 4 (Primary)" -> "grade 4"
    const selectedGradeNorm = normalizeGradeValue(currentGrade.name);

    // Resolve selected stream name (if a specific stream is chosen)
    let selectedStreamNorm: string | null = null;
    if (selectedStreamId !== "all") {
      const streamObj = availableStreams.find((sItem: any) => (sItem.id || sItem.name) === selectedStreamId || sItem.name === selectedStreamId);
      const targetStreamName = streamObj ? (typeof streamObj === 'string' ? streamObj : streamObj.name) : selectedStreamId;
      selectedStreamNorm = normalizeStreamValue(targetStreamName);
    }

    const students = getCanonicalLearners();

    const matched = students.filter(s => {
      const studentGradeStr = normalizeGradeValue(s.grade || s.gradeLevel || s.class);
      const studentStreamStr = normalizeStreamValue(s.stream || s.classStream || s.section);

      // Grade must match the selected grade (normalized)
      const matchesGrade = !selectedGradeNorm || studentGradeStr === selectedGradeNorm;

      // Stream must match when a specific stream is selected
      let matchesStream = true;
      if (selectedStreamId !== "all") {
        matchesStream = !studentStreamStr || studentStreamStr === selectedStreamNorm;
      }

      const matchesSearch =
        !String(searchTerm || '').trim() ||
        (s.name && String(s.name).toLowerCase().includes(String(searchTerm || '').toLowerCase().trim())) ||
        (s.admNo && String(s.admNo).toLowerCase().includes(String(searchTerm || '').toLowerCase().trim())) ||
        (s.id && String(s.id).toLowerCase().includes(String(searchTerm || '').toLowerCase().trim()));

      return matchesGrade && matchesStream && matchesSearch;
    });

    return matched;
  }, [currentGrade, selectedStreamId, availableStreams, searchTerm]);

  // Calculate Student Results & Overall Rank
  const studentResults: StudentResult[] = useMemo(() => {
    const savedMarksRaw = localStorage.getItem(STORAGE_KEY);
    let savedMarks: Record<string, Record<string, string>> = {};
    if (savedMarksRaw) {
      try { savedMarks = JSON.parse(savedMarksRaw); } catch (e) {}
    }

    // Defensive filter: verify each row's normalized grade/stream matches the selected grade/stream
    const selectedGradeNorm = currentGrade ? normalizeGradeValue(currentGrade.name) : '';
    let selectedStreamNorm: string | null = null;
    if (selectedStreamId !== "all") {
      const streamObj = availableStreams.find((sItem: any) => (sItem.id || sItem.name) === selectedStreamId || sItem.name === selectedStreamId);
      const targetStreamName = streamObj ? (typeof streamObj === 'string' ? streamObj : streamObj.name) : selectedStreamId;
      selectedStreamNorm = normalizeStreamValue(targetStreamName);
    }

    const defensiveFiltered = filteredStudents.filter(s => {
      const studentGradeStr = normalizeGradeValue(s.grade || s.gradeLevel || s.class);
      const studentStreamStr = normalizeStreamValue(s.stream || s.classStream || s.section);
      if (selectedGradeNorm && studentGradeStr !== selectedGradeNorm) return false;
      if (selectedStreamNorm !== null && studentStreamStr !== selectedStreamNorm) return false;
      return true;
    });

    const rawResults = defensiveFiltered.map(student => {
      const scores: Record<string, number> = {};
      let total = 0;
      let validScoresCount = 0;

      const selectedExamObj = activeExamTypes.find(t => t.title === examType || t.id === examType || t.name === examType);
      const selectedExamId = selectedExamObj?.id || examType;
      
      learningAreas.forEach(area => {
        const score = getScoreForStudentSubject(
          student.id,
          student.name,
          String((student as any).admissionNumber || (student as any).admNo || ''),
          area,
          savedMarks,
          allMarksRecords,
          academicYear,
          term,
          examType,
          selectedExamId
        );
        if (score !== null && !isNaN(score)) {
          scores[area] = score;
          total += score;
          validScoresCount++;
        }
      });

      // Strict isolation & zero fallback: If student has 0 marks recorded for this exact exam/term/year, skip or show 0
      const mean = validScoresCount > 0 ? Math.round((total / validScoresCount) * 10) / 10 : 0;
      
      let level: 'EE' | 'ME' | 'AE' | 'BE' = 'BE';
      if (validScoresCount > 0) {
        if (mean >= 80) level = 'EE';
        else if (mean >= 65) level = 'ME';
        else if (mean >= 50) level = 'AE';
      }

      return {
        studentId: student.id,
        name: student.name,
        assessmentNo: String((student as any).admissionNumber || (student as any).admNo || student.id),
        stream: student.stream,
        scores,
        totalMarks: total,
        meanScore: mean,
        level,
        rank: 0,
        hasMarks: validScoresCount > 0
      };
    }).filter(res => res.hasMarks);

    // Sort descending by Total Marks to establish Rank (handle ties)
    rawResults.sort((a, b) => b.totalMarks - a.totalMarks);

    // Assign ranks with tie handling
    let currentRank = 1;
    let previousScore = -1;
    return rawResults.map((item, index) => {
      if (item.totalMarks !== previousScore) {
        currentRank = index + 1;
        previousScore = item.totalMarks;
      }
      return { ...item, rank: currentRank };
    });
  }, [filteredStudents, currentGrade, selectedStreamId, availableStreams, learningAreas, savedMarks, allMarksRecords, academicYear, term, examType, activeExamTypes]);

  // Overall Class Mean Score
  const classMeanScore = useMemo(() => {
    if (studentResults.length === 0) return 0;
    const sum = studentResults.reduce((acc, s) => acc + s.meanScore, 0);
    return Math.round((sum / studentResults.length) * 10) / 10;
  }, [studentResults]);

  // Top 3 Performing Students
  const topPerformers = useMemo(() => {
    return studentResults.slice(0, 3);
  }, [studentResults]);

  // Grade Distribution Matrix
  const gradeDistribution = useMemo(() => {
    const counts = { EE: 0, ME: 0, AE: 0, BE: 0 };
    studentResults.forEach(s => {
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

  // Subject Performance Ranking (sorted by Subject Mean descending)
  const subjectSummaries: SubjectSummary[] = useMemo(() => {
    if (studentResults.length === 0 || learningAreas.length === 0) return [];

    const summaries = learningAreas.map(area => {
      const allScores = studentResults.map(s => s.scores[area] || 0);
      const sum = allScores.reduce((a, b) => a + b, 0);
      const mean = Math.round((sum / allScores.length) * 10) / 10;
      const highest = Math.max(...allScores);
      const lowest = Math.min(...allScores);
      const passing = allScores.filter(sc => sc >= 50).length;
      const passRate = Math.round((passing / allScores.length) * 100);

      return {
        id: area,
        name: area,
        mean,
        highest,
        lowest,
        passRate
      };
    });

    summaries.sort((a, b) => b.mean - a.mean);
    return summaries;
  }, [studentResults, learningAreas]);

  // Selected Stream Name for Labels
  const selectedStreamName = useMemo(() => {
    if (selectedStreamId === "all") return "Combined (All Streams)";
    const strObj = availableStreams.find((s: any) => (s.id || s.name) === selectedStreamId || s.name === selectedStreamId);
    const sName = typeof strObj === 'string' ? strObj : (strObj?.name || '');
    return sName ? `${sName} Stream` : "Selected Stream";
  }, [selectedStreamId, availableStreams]);

  // ====== UNIFIED DOWNLOAD HANDLER: CSV export ======
  const handleDownloadCSV = async () => {
    if (studentResults.length === 0) {
      showSuccess("No result records available to export.");
      return;
    }

    const line1 = "MUNYAKA PRIMARY AND JUNIOR SCHOOL";
    const line2 = "P.O. BOX 5239-30100, ELDORET • TEL: +254 712 345 678";
    const line3 = "ACADEMIC RESULTS ANALYSIS REPORT";
    
    const termLabel = term === 'term1' ? 'Term 1' : term === 'term2' ? 'Term 2' : 'Term 3';

    const line4 = `YEAR: ${academicYear}, GRADE: ${currentGrade.name}, STREAM: ${selectedStreamName}, TERM: ${termLabel}, EXAM: ${examType}`;
    const line5 = `CLASS MEAN SCORE: ${classMeanScore}%, TOTAL LEARNERS: ${studentResults.length}`;

    const headers = ["Rank", "Assessment No", "Student Name", "Stream", ...learningAreas.map(a => (a as any).name), "Total Marks", "Mean Score (%)", "Grade Level"];

    const rows = studentResults.map(s => {
      const subjectScores = learningAreas.map(a => s.scores[a] || 0);
      return [
        s.rank,
        `"${s.assessmentNo}"`,
        `"${s.name.replace(/"/g, '""')}"`,
        `"${s.stream}"`,
        ...subjectScores,
        s.totalMarks,
        s.meanScore,
        `"${s.level}"`
      ];
    });

    const csvContent = [
      line1,
      line2,
      line3,
      line4,
      line5,
      "",
      headers.join(","),
      ...rows.map(r => r.join(","))
    ].join("\n");

    const filename = `results_analysis_${currentGrade.name.toLowerCase().replace(/\s+/g, '_')}_${selectedStreamName.toLowerCase().replace(/[^a-z0-9]/g, '_')}_${term}.csv`;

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

  // Print Handler
  const handlePrint = () => {
    window.print();
  };

  return (
    <div className="w-full max-w-full overflow-x-hidden px-4 py-3 space-y-8 animate-in fade-in slide-in-from-bottom-4 duration-500 pb-20">

      {/* Header & Export Action Controls - stacks on mobile */}
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 bg-white p-6 rounded-[2rem] shadow-sm border border-slate-100 w-full max-w-full overflow-hidden">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-3 flex-wrap">
            <h1 className="text-2xl lg:text-3xl font-black tracking-tight text-slate-900 whitespace-normal break-words">Results Analysis</h1>
            {showSavedBadge && (
              <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold bg-emerald-50 text-emerald-700 border border-emerald-200 animate-pulse">
                <CheckCircle2 size={12} /> Saved
              </span>
            )}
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
            disabled={resultsExport.isDownloading}
          >
            {resultsExport.isDownloading ? <Loader2 className="animate-spin" size={16} /> : <FileSpreadsheet size={16} className="text-emerald-600" />}
            Download CSV / Excel
          </Button>

          <Button
            variant="outline"
            className="rounded-xl h-11 px-4 border-slate-200 bg-white gap-2 text-sm font-bold shadow-sm hover:bg-slate-50 text-slate-700 w-full sm:w-auto"
            onClick={handlePrint}
          >
            <Printer size={16} /> Print Report / Save PDF
          </Button>
        </div>
      </div>

      {/* Official Print Header (Visible ONLY when printing) */}
      <div className="hidden print:block text-center space-y-2 border-b-2 border-slate-900 pb-6 mb-6">
        <div className="flex items-center justify-center gap-3 mb-1">
          <School size={36} className="text-slate-900" />
          <h1 className="text-2xl font-black uppercase tracking-tight text-slate-900">MUNYAKA PRIMARY AND JUNIOR SCHOOL</h1>
        </div>
        <p className="text-xs font-bold text-slate-700">P.O. Box 5239-30100 Eldoret • Tel: +254 712 345 678 • Email: info@munyaka.sc.ke</p>
        <p className="text-sm font-black uppercase tracking-widest text-indigo-900 pt-1">OFFICIAL ACADEMIC RESULTS ANALYSIS REPORT</p>
        <div className="flex justify-center flex-wrap gap-6 pt-2 text-xs font-bold text-slate-700 bg-slate-50 p-2 rounded-xl border border-slate-200">
          <span>Academic Year: {academicYear}</span>
          <span>Grade Level: {currentGrade.name}</span>
          <span>Stream: {selectedStreamName}</span>
          <span>Term: {term.toUpperCase()}</span>
          <span>Exam: {examType}</span>
        </div>
      </div>

      {/* Filter Toolbar (Hidden on Print) - responsive grid */}
      <Card className="border-none shadow-sm rounded-[2rem] bg-white p-6 print:hidden w-full max-w-full overflow-hidden">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          
          <div className="space-y-1.5">
            <label className="text-[10px] font-black uppercase tracking-widest text-slate-400">Academic Year</label>
            <Select value={academicYear} onValueChange={setAcademicYear}>
              <SelectTrigger className="rounded-xl h-11 bg-slate-50 border-none font-bold text-slate-700">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {academicYearOptions.map(yr => <SelectItem key={yr} value={yr}>{yr}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-1.5">
            <label className="text-[10px] font-black uppercase tracking-widest text-slate-400">Grade</label>
            <Select value={selectedGradeId} onValueChange={(val) => { setSelectedGradeId(val); setSelectedStreamId("all"); }}>
              <SelectTrigger className="rounded-xl h-11 bg-slate-50 border-none font-bold text-slate-700">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {sortedGrades.map((g, gIdx) => <SelectItem key={`${g.id ?? g.name ?? 'grade'}-${gIdx}`} value={g.id}>{g.name} ({g.category || 'Primary'})</SelectItem>)}
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-1.5">
            <label className="text-[10px] font-black uppercase tracking-widest text-slate-400">Stream</label>
            <Select value={selectedStreamId} onValueChange={setSelectedStreamId}>
              <SelectTrigger className="rounded-xl h-11 bg-slate-50 border-none font-bold text-slate-700">
                <SelectValue placeholder="Combined (All Streams)">
                  {selectedStreamId === "all" || !selectedStreamId ? "Combined (All Streams)" : (availableStreams.find((s: any) => (s.id || s.name) === selectedStreamId)?.name || selectedStreamId)}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">Combined (All Streams)</SelectItem>
                {availableStreams.map((s: any) => (
                  <SelectItem key={s.id || s.name} value={s.id || s.name}>{s.name} ({s.studentsCount || 0} Students)</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-1.5">
            <label className="text-[10px] font-black uppercase tracking-widest text-slate-400">Exam Type</label>
            <Select value={examType} onValueChange={setExamType} disabled={loadingExamTypes}>
              <SelectTrigger className="rounded-xl h-11 bg-slate-50 border-none font-bold text-slate-700">
                <SelectValue placeholder={loadingExamTypes ? "Loading exam types..." : "Select exam type"}>
                  {examType ? (() => {
                    const found = activeExamTypes.find((t: any) => t.id === examType || t.title === examType || t.name === examType);
                    return found ? `${found.title || found.name} — ${found.term || 'Unspecified Term'}` : examType;
                  })() : "Select Exam Type"}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                {loadingExamTypes ? (
                  <SelectItem value="__loading__" disabled>Loading exam types...</SelectItem>
                ) : activeExamTypes.length === 0 ? (
                  <SelectItem value="__empty__" disabled>No exam types configured in Exam Types menu</SelectItem>
                ) : (
                  activeExamTypes.map((type: any) => (
                    <SelectItem key={type.id || type.title} value={type.id || type.title}>
                      {type.title || type.name} {type.term ? `— ${type.term}` : '— Unspecified Term'}
                    </SelectItem>
                  ))
                )}
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-1.5">
            <label className="text-[10px] font-black uppercase tracking-widest text-slate-400">Term</label>
            <Select value={term} onValueChange={setTerm}>
              <SelectTrigger className="rounded-xl h-11 bg-slate-50 border-none font-bold text-slate-700">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="term1">Term 1</SelectItem>
                <SelectItem value="term2">Term 2</SelectItem>
                <SelectItem value="term3">Term 3</SelectItem>
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-1.5">
            <label className="text-[10px] font-black uppercase tracking-widest text-slate-400">Search Student</label>
            <div className="relative">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" size={14} />
              <Input
                value={searchTerm} 
                onChange={e => setSearchTerm(e.target.value)} 
                placeholder="Name/ID..." 
                className="pl-9 h-11 rounded-xl bg-slate-50 border-none font-bold text-sm"
              />
            </div>
          </div>

          <div className="space-y-1.5 flex flex-col justify-end">
            <label className="text-[10px] font-black uppercase tracking-widest text-slate-400">Class Average</label>
            <div className="h-11 rounded-xl bg-indigo-50 px-3 flex items-center justify-between">
              <span className="font-black text-indigo-700 text-sm">{classMeanScore}%</span>
              <span className="text-[10px] font-bold text-indigo-500">{studentResults.length} Students</span>
            </div>
          </div>

        </div>
      </Card>

      {/* Analytics Summary Stats (Cards) */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <Card className="border-none shadow-sm rounded-[2rem] bg-indigo-600 text-white p-6 relative overflow-hidden flex flex-col justify-between">
          <div className="absolute right-[-10px] top-[-10px] opacity-10 pointer-events-none">
            <BarChart3 size={96} />
          </div>
          <div>
            <p className="text-xs font-black uppercase tracking-widest text-indigo-200">Class Mean Score</p>
            <h3 className="text-4xl font-black text-white mt-1">{classMeanScore}%</h3>
          </div>
          <div className="mt-4 pt-3 border-t border-indigo-500/50 flex items-center justify-between text-xs font-bold text-indigo-100">
            <span>Overall Cohort Average</span>
            <Badge className="bg-white/20 text-white border-none">{currentGrade.name}</Badge>
          </div>
        </Card>

        <Card className="border-none shadow-sm rounded-[2rem] bg-white p-6 flex flex-col justify-between">
          <div className="flex justify-between items-start">
            <div>
              <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">Total Analyzed</p>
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
              <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">Top Performer</p>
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
              <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">Subjects Analyzed</p>
              <h3 className="text-3xl font-black text-slate-900 mt-1">{learningAreas.length}</h3>
            </div>
            <div className="p-3 bg-purple-50 text-purple-600 rounded-2xl">
              <BookOpen size={22} />
            </div>
          </div>
          <p className="text-xs font-bold text-slate-500 mt-4">CBC Curriculum Areas</p>
        </Card>
      </div>

      {/* Grade Distribution & Top Performers Section */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        
        {/* Grade Distribution Matrix */}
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
                <p className="text-[10px] font-bold text-emerald-600 uppercase mt-1">{gradeDistribution.EE.pct}% of class</p>
              </div>

              <div className="bg-blue-50/70 p-4 rounded-2xl border border-blue-100">
                <div className="flex items-center justify-between mb-1">
                  <Badge className="bg-blue-600 text-white font-black text-[10px]">ME</Badge>
                  <span className="text-xs font-bold text-blue-700">65-79%</span>
                </div>
                <p className="text-2xl font-black text-blue-900">{gradeDistribution.ME.count}</p>
                <p className="text-[10px] font-bold text-blue-600 uppercase mt-1">{gradeDistribution.ME.pct}% of class</p>
              </div>

              <div className="bg-amber-50/70 p-4 rounded-2xl border border-amber-100">
                <div className="flex items-center justify-between mb-1">
                  <Badge className="bg-amber-600 text-white font-black text-[10px]">AE</Badge>
                  <span className="text-xs font-bold text-amber-700">50-64%</span>
                </div>
                <p className="text-2xl font-black text-amber-900">{gradeDistribution.AE.count}</p>
                <p className="text-[10px] font-bold text-amber-600 uppercase mt-1">{gradeDistribution.AE.pct}% of class</p>
              </div>

              <div className="bg-rose-50/70 p-4 rounded-2xl border border-rose-100">
                <div className="flex items-center justify-between mb-1">
                  <Badge className="bg-rose-600 text-white font-black text-[10px]">BE</Badge>
                  <span className="text-xs font-bold text-rose-700">0-49%</span>
                </div>
                <p className="text-2xl font-black text-rose-900">{gradeDistribution.BE.count}</p>
                <p className="text-[10px] font-bold text-rose-600 uppercase mt-1">{gradeDistribution.BE.pct}% of class</p>
              </div>
            </div>

            <div className="space-y-2 pt-2">
              <p className="text-xs font-black uppercase tracking-widest text-slate-400">Class Performance Spread</p>
              <div className="h-4 w-full bg-slate-100 rounded-full overflow-hidden flex">
                <div style={{ width: `${gradeDistribution.EE.pct}%` }} className="bg-emerald-500 transition-all duration-500" title={`EE: ${gradeDistribution.EE.pct}%`} />
                <div style={{ width: `${gradeDistribution.ME.pct}%` }} className="bg-blue-500 transition-all duration-500" title={`ME: ${gradeDistribution.ME.pct}%`} />
                <div style={{ width: `${gradeDistribution.AE.pct}%` }} className="bg-amber-500 transition-all duration-500" title={`AE: ${gradeDistribution.AE.pct}%`} />
                <div style={{ width: `${gradeDistribution.BE.pct}%` }} className="bg-rose-500 transition-all duration-500" title={`BE: ${gradeDistribution.BE.pct}%`} />
              </div>
            </div>
          </CardContent>
        </Card>

        {/* Top 3 Performing Students Card */}
        <Card className="border-none shadow-sm rounded-[2.5rem] bg-white p-8">
          <CardHeader className="px-0 pt-0 pb-6 border-b">
            <CardTitle className="text-xl font-black text-slate-900 flex items-center gap-2">
              <Award className="text-amber-500" size={22} /> Top Performers
            </CardTitle>
            <CardDescription>Highest ranking learners in this assessment cohort.</CardDescription>
          </CardHeader>

          <CardContent className="px-0 pt-6 space-y-4">
            {topPerformers.map((student, idx) => (
              <div key={student.studentId} className="flex items-center justify-between p-4 bg-slate-50/80 rounded-2xl border border-slate-100">
                <div className="flex items-center gap-3">
                  <div className={cn(
                    "w-9 h-9 rounded-xl flex items-center justify-center font-black text-sm text-white shrink-0 shadow-sm",
                    idx === 0 ? "bg-amber-500" : idx === 1 ? "bg-slate-400" : "bg-amber-700"
                  )}>
                    #{student.rank}
                  </div>
                  <div>
                    <p className="font-bold text-slate-900 text-sm leading-tight">{student.name}</p>
                    <p className="text-[11px] text-slate-400 font-medium">Stream: {student?.stream} • ID: {student?.assessmentNo}</p>
                  </div>
                </div>
                <div className="text-right">
                  <p className="font-black text-indigo-600 text-base">{student.meanScore}%</p>
                  <p className="text-[10px] font-bold text-slate-400 uppercase">{student.totalMarks} pts</p>
                </div>
              </div>
            ))}

            {topPerformers.length === 0 && (
              <div className="py-8 text-center text-slate-400 text-sm">
                No student results found for selected cohort.
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Subject Performance Ranking Table */}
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
                      <span className="font-black text-indigo-600 bg-indigo-50 px-3 py-1 rounded-xl">
                        {subj.mean}%
                      </span>
                    </td>
                    <td className="px-8 py-5 text-center font-bold text-emerald-600">{subj.highest}%</td>
                    <td className="px-8 py-5 text-center font-bold text-rose-500">{subj.lowest}%</td>
                    <td className="px-8 py-5 text-right">
                      <Badge className={cn("font-bold", subj.passRate >= 70 ? "bg-emerald-50 text-emerald-700" : "bg-amber-50 text-amber-700")}>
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

      {/* Complete Class Breakdown Table - UNIFIED SCROLLING, NO STICKY COLUMNS */}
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
                  <th className="px-4 py-3 whitespace-nowrap font-black text-[10px] uppercase tracking-widest text-slate-400 border-r w-16 text-center">
                    Rank
                  </th>
                  <th className="px-4 py-3 whitespace-nowrap font-black text-[10px] uppercase tracking-widest text-slate-400 border-r min-w-[200px]">
                    Student Name & Admin No
                  </th>
                  {selectedStreamId === "all" && (
                    <th className="px-4 py-3 whitespace-nowrap font-black text-[10px] uppercase tracking-widest text-slate-400 text-center border-r">
                      Stream
                    </th>
                  )}
                  {learningAreas.map(area => (
                    <th key={area} className="px-4 py-3 whitespace-nowrap font-black text-[10px] uppercase tracking-widest text-slate-600 text-center border-r min-w-[90px]">
                      {area}
                    </th>
                  ))}
                  <th className="px-4 py-3 whitespace-nowrap font-black text-[10px] uppercase tracking-widest text-indigo-700 text-center bg-indigo-50/50 min-w-[90px]">
                    Total Marks
                  </th>
                  <th className="px-4 py-3 whitespace-nowrap font-black text-[10px] uppercase tracking-widest text-indigo-700 text-center bg-indigo-50/50 min-w-[90px]">
                    Mean (%)
                  </th>
                  <th className="px-4 py-3 whitespace-nowrap font-black text-[10px] uppercase tracking-widest text-slate-700 text-center min-w-[90px]">
                    Level
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {studentResults.length > 0 ? (
                  studentResults.map((student) => (
                    <tr key={student.studentId} className="hover:bg-slate-50 transition-colors">
                      <td className="px-4 py-3 whitespace-nowrap font-black text-center border-r text-slate-900">
                        #{student.rank}
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap border-r">
                        <p className="font-bold text-slate-900">{student.name}</p>
                        <p className="text-[10px] font-black text-slate-400 uppercase tracking-tight">Admin No: {student?.assessmentNo}</p>
                      </td>
                      {selectedStreamId === "all" && (
                        <td className="px-4 py-3 whitespace-nowrap text-center font-bold text-slate-600 border-r">
                          <Badge variant="outline" className="rounded-lg border-slate-200 text-xs">
                            {student.stream}
                          </Badge>
                        </td>
                      )}
                      {learningAreas.map(area => (
                        <td key={area} className="px-3 py-3 whitespace-nowrap border-r text-center font-bold text-slate-700">
                          {student.scores[area] !== undefined ? student.scores[area] : "—"}
                        </td>
                      ))}
                      <td className="px-4 py-3 whitespace-nowrap text-center bg-indigo-50/20 font-black text-indigo-900">
                        {student.totalMarks}
                      </td>
                      <td className="px-4 py-4 text-center bg-indigo-50/20 font-black text-indigo-700 text-base">
                        {student.meanScore}%
                      </td>
                      <td className="px-4 py-4 text-center">
                        <Badge variant="outline" className={cn("font-bold", student.level === 'EE' && "bg-emerald-50 text-emerald-700 border-emerald-200", student.level === 'ME' && "bg-blue-50 text-blue-700 border-blue-200", student.level === 'AE' && "bg-amber-50 text-amber-700 border-amber-200", student.level === 'BE' && "bg-rose-50 text-rose-700 border-rose-200")}>
                          {student.level}
                        </Badge>
                      </td>
                    </tr>
                  ))
                ) : (
                  <tr>
                    <td colSpan={learningAreas.length + 6} className="px-8 py-16 text-center">
                      <div className="flex flex-col items-center gap-3">
                        <div className="p-4 bg-slate-50 rounded-full text-slate-300">
                          <Search size={36} />
                        </div>
                        <p className="text-slate-500 font-bold">No student result records found for the selected Grade and Stream.</p>
                      </div>
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>

      {/* Official Footer Notice (Visible ONLY on Print) */}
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