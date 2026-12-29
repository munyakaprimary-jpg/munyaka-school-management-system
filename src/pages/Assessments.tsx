"use client";

import React, { useState, useEffect, useMemo, useCallback, useRef } from "react";
import { CentralDataService } from "@/services/centralDataService";
import { showSuccess, showError } from "@/utils/toast";
import { notifyDataChanged } from "@/utils/storage";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Modal } from "@/components/ui/Modal";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { FileDown, FileText, Save, Loader2, Search, CheckCircle2, ClipboardCheck, ArrowLeft, BarChart3, AlertCircle, Trash2, Lock, Eye, EyeOff } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { subscribeSharedExamTypes, readLocalExamTypes } from "@/services/sharedFirestoreListeners";
import { useFileDownload, MUNYAKA_HEADERS } from "@/utils/fileDownloader";
import { saveTeacherInputResult } from "@/utils/assessmentResults";
import { cn } from "@/lib/utils";
import { writeAnalysisSelection } from "@/lib/analysisContext";
import { useBackToAssessmentsMenu } from "@/hooks/useBackToAssessmentsMenu";
import { mergeStoredLearners } from "@/utils/learnerStorageMerge";
import { idbStore } from "@/services/idbStore";
import { addTombstones } from "@/utils/deletedTombstones";
import { isAllKey, normalizeKey, dedupeCaseInsensitive } from "@/utils/caseNormalize";
import { normalizeTermValue } from "@/utils/schoolSettings";
import { useAuth } from "@/context/AuthContext";
import { getStaffAllocationPairs } from "@/utils/classLockUtils";
import { subscribeGranularMarks, saveGranularMarks } from "@/services/granularFirestoreSync";
import { verifyActiveAdminPassword } from "@/services/adminCredentials";

// Strict deterministic save helper for tenant-001 marks ensuring no fallback or bleed across years, terms, or exam buckets
const persistStudentMarksForTenant001 = (
  student: any,
  scores: Record<string, any>,
  academicYear: string,
  term: string,
  examTypeId: string,
  examTitle: string,
  grade: string,
  stream: string
) => {
  try {
    const studentId = String(student.id || student.admissionNumber || student.admNo || '').trim();
    const admissionNumber = String(student.admissionNumber || student.admNo || student.assessmentNo || '').trim();
    const name = String(student.name || '').trim();
    const cleanTerm = normalizeTermValue(term);

    // 1. Read existing canonical records
    let existingRecords: any[] = [];
    try {
      const stored = localStorage.getItem('munyaka_marks_records') || localStorage.getItem('munyaka_marks') || '[]';
      const parsed = JSON.parse(stored);
      if (Array.isArray(parsed)) existingRecords = parsed;
    } catch {}

    // Build unique record identifier for this specific tenant-001 assessment instance
    const recordKey = `tenant-001_${academicYear}_${cleanTerm}_${examTypeId}_${studentId || admissionNumber}`;

    // Filter out previous entry for this exact student+exam+term+year combination to prevent duplicates, then insert updated record
    const filteredRecords = existingRecords.filter((r: any) => {
      const rId = String(r.studentId || r.id || '').trim();
      const rAdm = String(r.admissionNumber || r.admNo || r.assessmentNo || '').trim();
      const rYear = String(r.academicYear || r.year || '').trim();
      const rTerm = normalizeTermValue(r.term || '');
      const rExam = String(r.examTypeId || r.examId || r.examType || '').trim();

      const isSameStudent = (studentId && rId === studentId) || (admissionNumber && rAdm === admissionNumber);
      const isSameContext = rYear === academicYear && rTerm === cleanTerm && (rExam === examTypeId || rExam === examTitle);

      return !(isSameStudent && isSameContext);
    });

    const newRecord = {
      id: recordKey,
      tenantId: 'tenant-001',
      studentId: studentId || admissionNumber,
      admissionNumber,
      name,
      grade,
      stream,
      academicYear,
      term: cleanTerm,
      examTypeId,
      examType: examTitle,
      examTitle,
      scores,
      marks: scores,
      updatedAt: new Date().toISOString()
    };

    filteredRecords.push(newRecord);
    localStorage.setItem('munyaka_marks_records', JSON.stringify(filteredRecords));
    localStorage.setItem('munyaka_marks', JSON.stringify(filteredRecords));

    // Also persist granular backup keyed strictly by tenant-001 + exam + student
    try {
      const granularKey = `munyaka_marks_tenant-001_${academicYear}_${cleanTerm}_${examTypeId}_${studentId || admissionNumber}`;
      localStorage.setItem(granularKey, JSON.stringify(newRecord));
      saveGranularMarks(`tenant-001_${academicYear}_${cleanTerm}_${examTypeId}`, {
        [studentId || admissionNumber]: scores
      });
    } catch {}

    notifyDataChanged('munyaka_marks_records');
    notifyDataChanged('munyaka_marks');
  } catch (err) {
    console.error("Failed to persist tenant-001 assessment marks:", err);
  }
};
const TIER_SUBJECTS: Record<string, string[]> = {
  "pre-primary": [
    "Language Activities",
    "Mathematical Activities",
    "Environmental Activities",
    "Psychomotor & Creative Activities",
    "Religious Education"
  ],
  "lower-primary": [
    "Literacy",
    "Kiswahili/Indigenous Language",
    "English Language",
    "Mathematical Activities",
    "Environmental Activities",
    "Hygiene & Nutrition Activities",
    "Religious Education",
    "Movement & Creative Activities"
  ],
  "upper-primary": [
    "English",
    "Kiswahili",
    "Mathematics",
    "Science & Technology",
    "Agriculture & Nutrition",
    "Social Studies",
    "Religious Education (CRE/IRE/HRE)",
    "Creative Arts"
  ],
  "junior-secondary": [
    "English",
    "Kiswahili",
    "Mathematics",
    "Integrated Science",
    "Health Education",
    "Agriculture & Nutrition",
    "Social Studies",
    "Religious Education",
    "Pre-Technical Studies",
    "Computer Science",
    "Creative Arts & Sports"
  ]
};

const getTierKey = (gradeName: string): string => {
  const g = String(gradeName || "").toLowerCase();
  if (g.includes("pp1") || g.includes("pp2") || g.includes("pre-primary")) return "pre-primary";
  if (g.includes("grade 1") || g.includes("grade 2") || g.includes("grade 3")) return "lower-primary";
  if (g.includes("grade 4") || g.includes("grade 5") || g.includes("grade 6")) return "upper-primary";
  if (g.includes("grade 7") || g.includes("grade 8") || g.includes("grade 9") || g.includes("junior")) return "junior-secondary";
  return "lower-primary";
};

const getLevelNameForGrade = (gradeName: string): string => {
  const g = String(gradeName || "").toLowerCase();
  if (g.includes("pp1") || g.includes("pp2") || g.includes("pre-primary")) return "Pre-Primary";
  if (g.includes("grade 1") || g.includes("grade 2") || g.includes("grade 3")) return "Lower Primary";
  if (g.includes("grade 4") || g.includes("grade 5") || g.includes("grade 6")) return "Upper Primary";
  if (g.includes("grade 7") || g.includes("grade 8") || g.includes("grade 9") || g.includes("junior")) return "Junior Secondary";
  return "Lower Primary";
};

interface Student {
  id?: string;
  admissionNumber?: string;
  assessment?: string;
  grade?: string;
  gradeLevel?: string;
  class?: string;
  stream?: string;
  classStream?: string;
  section?: string;
  name?: string;
}

// Map any stored learner record (from any storage key) into the Student shape
// used by this page, tolerating the many field-name variants in the codebase.
const mapToStudent = (l: any): Student => ({
  id: l.id || l._id || l.learnerId || l.documentId || l.admissionNo || l.admissionNumber || l.admNo || '',
  admissionNumber: l.admissionNumber || l.admissionNo || l.admNo || l.admission_number || '',
  assessment: l.assessment || l.assessmentNo || l.assessmentNumber || l.upi || '',
  grade: l.grade || l.gradeLevel || l.class || l.classLevel || '',
  stream: l.stream || l.classStream || l.section || l.streamName || '',
  name: l.name || l.fullName || l.studentName || l.learnerName || '',
});

const loadStudentsFromUnifiedStorage = (): Student[] => {
  try {
    return mergeStoredLearners().map(mapToStudent).filter((s: Student) => s.name || s.admissionNumber || s.id);
  } catch (e) {
    console.error("Error loading learners from unified storage:", e);
    return [];
  }
};

const Assessments = () => {
  const { user } = useAuth();
  const isTeacher = user && ['teacher', 'class_teacher', 'subject_teacher', 'head_teacher', 'senior_teacher'].includes(user.role);
  const allocatedPairs = useMemo(() => {
    if (!isTeacher) return [];
    return getStaffAllocationPairs(user);
  }, [isTeacher, user]);
  const allocatedGrades = useMemo(() => {
    return Array.from(new Set(allocatedPairs.map(p => p.grade).filter(Boolean)));
  }, [allocatedPairs]);

  // Control States bound to localStorage / defaults
  const [academicYear, setAcademicYear] = useState<string>(() => new Date().getFullYear().toString());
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
  
  const [grade, setGrade] = useState<string>(() => (isTeacher && allocatedGrades.length > 0 ? allocatedGrades[0] : "Grade 4"));
  const [stream, setStream] = useState<string>(() => (isTeacher && allocatedPairs.length > 0 && allocatedPairs[0].stream ? allocatedPairs[0].stream : "All Streams"));
  const [examType, setExamType] = useState<string>(() => {
    try {
      const stored = readLocalExamTypes();
      if (Array.isArray(stored) && stored.length > 0) {
        return stored[0].id || "";
      }
      for (const k of ["munyaka_exam_types", "exam_types", "examTypes"]) {
        const raw = localStorage.getItem(k);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed) && parsed.length > 0) {
            return parsed[0].id || parsed[0].title || parsed[0].name || "";
          }
        }
      }
    } catch {}
    return "";
  });

  const [maxMarks, setMaxMarks] = useState<number>(100);
  const [examTypesList, setExamTypesList] = useState<any[]>(() => {
    try {
      const stored = readLocalExamTypes();
      if (Array.isArray(stored) && stored.length > 0) {
        return stored.map((et: any) => ({
          id: et.id || et.code || et.name || et.title,
          code: et.code || et.id || et.name,
          name: et.name || et.code || et.id || et.title,
          title: et.title || et.name || et.code || et.id,
          term: et.term,
          academicYear: et.academicYear || et.year,
          maxMarks: et.maxMarks || et.totalMarks,
          ...et
        }));
      }
      for (const k of ["munyaka_exam_types", "exam_types", "examTypes"]) {
        const raw = localStorage.getItem(k);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed) && parsed.length > 0) {
            return parsed.map((et: any) => ({
              id: et.id || et.code || et.name || et.title,
              code: et.code || et.id || et.name,
              name: et.name || et.code || et.id || et.title,
              title: et.title || et.name || et.code || et.id,
              term: et.term,
              academicYear: et.academicYear || et.year,
              maxMarks: et.maxMarks || et.totalMarks,
              ...et
            }));
          }
        }
      }
    } catch {}
    return [];
  });

  // State for View Marks History / Academic Archive tab
  const [historyMode, setHistoryMode] = useState<boolean>(false);
  const [historyYear, setHistoryYear] = useState<string>(() => new Date().getFullYear().toString());
  const [historyTerm, setHistoryTerm] = useState<string>("Term 1");
  const [historyGrade, setHistoryGrade] = useState<string>(() => "Grade 4");
  const [historyExamType, setHistoryExamType] = useState<string>(() => {
    try {
      const stored = localStorage.getItem("munyaka_exam_types");
      if (stored) {
        const parsed = JSON.parse(stored);
        if (Array.isArray(parsed) && parsed.length > 0) {
          const first = parsed[0];
          return first.id || first.name || first.code || first.title || "";
        }
      }
    } catch {}
    return "";
  });

  // Ensure historyExamType defaults correctly if empty
  useEffect(() => {
    if (!historyExamType && Array.isArray(examTypesList) && examTypesList.length > 0) {
      const first = examTypesList[0];
      setHistoryExamType(first.id || first.name || first.code || first.title || "");
    }
  }, [examTypesList, historyExamType]);

  // Helper function to ensure consistent string formatting.
  // Delegates to `normalizeTermValue` so repeatedly JSON/backslash-escaped
  // stored terms (e.g. `"\"\\\"\"\\\\\"Term 3\\\\\\\"\\\"\"\""`) are repaired
  // to the canonical `Term 1` / `Term 2` / `Term 3` label at hydration.
    const formatTerm = (val: any): string => {
      const cleaned = normalizeTermValue(val);
      if (!cleaned) return 'Term 3'; // Safety fallback
      return cleaned.toLowerCase().includes('term') ? cleaned : `Term ${cleaned}`;
    };
  
    // Subscribe to the shared exam_types hub (ONE underlying listener
    // for every page — see sharedFirestoreListeners) and sync active
    // exam type selection from Exam Types menu.
    useEffect(() => {
      let unsubscribe: (() => void) | undefined;
      try {
        unsubscribe = subscribeSharedExamTypes((firestoreExamTypes) => {
          if (firestoreExamTypes.length > 0) {
            // Filter for active or all
            const activeList = firestoreExamTypes.filter(et => !et.status || et.status === "Active" || et.status === "Published");
            const finalList = (activeList.length > 0 ? activeList : firestoreExamTypes).map((et: any) => ({
              id: et.id || et.code || et.name || et.title,
              code: et.code || et.id || et.name,
              name: et.name || et.code || et.id || et.title,
              title: et.title || et.name || et.code || et.id,
              term: et.term,
              academicYear: et.academicYear || et.year,
              maxMarks: et.maxMarks || et.totalMarks,
              status: et.status
            }));
            setExamTypesList(finalList);

            // Update localStorage cache as well
            try {
              localStorage.setItem("munyaka_exam_types", JSON.stringify(finalList));
            } catch { /* ignore */ }
          }
        }, (err) => {
          console.error("Error listening to exam_types collection:", err);
        });
      } catch (e) {
        console.error("Failed to setup exam_types snapshot listener:", e);
      }
  
      // Check if a teacher clicked "Select for Marks Entry" on an exam card in the Exam Types menu (stored in munyaka_active_exam_type)
      try {
        const activeExamRaw = localStorage.getItem("munyaka_active_exam_type");
        if (activeExamRaw) {
          const activeExam = JSON.parse(activeExamRaw);
          if (activeExam && (activeExam.id || activeExam.title || activeExam.name)) {
            const examVal = activeExam.id || activeExam.title || activeExam.name;
            setExamType(examVal);
            if (activeExam.term) {
              setTerm(formatTerm(activeExam.term));
            }
            if (activeExam.academicYear) {
              setAcademicYear(activeExam.academicYear.toString());
            }
            if (activeExam.maxMarks) {
              setMaxMarks(Number(activeExam.maxMarks) || 100);
            }
            localStorage.removeItem("munyaka_active_exam_type");
          }
        }
      } catch (e) {
        console.error("Error reading munyaka_active_exam_type:", e);
      }
  
      return () => {
        if (unsubscribe) {
          unsubscribe();
        }
      };
    }, []);

  const getActiveTermFromStorage = (): string => {
    try {
      localStorage.removeItem("munyaka_term_filter_stale");
      localStorage.removeItem("selectedTerm");
      const settingsRaw = localStorage.getItem("munyaka_system_settings_v3") || localStorage.getItem("munyaka_system_settings");
      if (settingsRaw) {
        const settings = JSON.parse(settingsRaw);
        const activeT = settings.academic?.activeTerm || settings.term || settings.currentTerm;
        if (activeT) return formatTerm(activeT);
      }
      const rawTerm = localStorage.getItem('activeTerm');
      if (rawTerm) return formatTerm(rawTerm);
    } catch {
      // ignore
    }
    return 'Term 3';
  };

  const [term, setTerm] = useState<string>(() => getActiveTermFromStorage());
  const [subject, setSubject] = useState<string>("All Subjects");
  const [searchTerm, setSearchTerm] = useState<string>("");

  const [marksMatrix, setMarksMatrix] = useState<Record<string, Record<string, string>>>({});
  const [isSaving, setIsSaving] = useState(false);
  const [showSavedBadge, setShowSavedBadge] = useState(false);
  const [isEditingMarks, setIsEditingMarks] = useState<boolean>(false);

  // Clear All Marks confirmation modal + admin password gate state
  const [showClearModal, setShowClearModal] = useState(false);
  const [adminPassword, setAdminPassword] = useState("");
  const [clearError, setClearError] = useState("");
  const [isClearing, setIsClearing] = useState(false);
  const [showPass, setShowPass] = useState(false);

  // Load system settings for default academic year and active term on mount and setup sync effect
  useEffect(() => {
    const syncSettings = () => {
      try {
        const settingsRaw = localStorage.getItem("munyaka_system_settings_v3") || localStorage.getItem("munyaka_system_settings");
        if (settingsRaw) {
          const settings = JSON.parse(settingsRaw);
          const activeY = settings.academic?.activeYear || settings.academicYear;
          if (activeY) setAcademicYear(activeY);
          const activeT = settings.academic?.activeTerm || settings.term || settings.currentTerm;
          if (activeT) {
            setTerm(formatTerm(activeT));
          }
        }
        const rawTerm = localStorage.getItem('activeTerm');
        if (rawTerm) {
          setTerm(formatTerm(rawTerm));
        }
      } catch {
        // ignore
      }
    };

    syncSettings();

    // Listen for storage changes or custom settings update events
    const handleStorage = (e: StorageEvent) => {
      if (e.key === "munyaka_system_settings_v3" || e.key === "munyaka_system_settings" || e.key === "activeTerm") {
        syncSettings();
      }
    };
    window.addEventListener("storage", handleStorage);
    return () => window.removeEventListener("storage", handleStorage);
  }, []);
  const [lockedTermsMap, setLockedTermsMap] = useState<Record<string, boolean>>({});

  useEffect(() => {
    try {
      const stored = localStorage.getItem('munyaka_term_locks');
      if (stored) {
        setLockedTermsMap(JSON.parse(stored));
      }
    } catch { /* ignore */ }

    const onStorage = (e: StorageEvent) => {
      if (e.key === 'munyaka_term_locks' && e.newValue) {
        try { setLockedTermsMap(JSON.parse(e.newValue)); } catch { /* ignore */ }
      }
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  const isLocked = useMemo(() => {
    try {
      // 1. Check munyaka_academic_calendar
      const cal = JSON.parse(localStorage.getItem('munyaka_academic_calendar') || '{}');
      if (cal.terms && Array.isArray(cal.terms)) {
        const currentTermObj = cal.terms.find((t: any) => t.isCurrent || t.active || t.name === term || t.name?.toLowerCase() === term.toLowerCase());
        if (currentTermObj && (currentTermObj.isLocked || currentTermObj.locked)) {
          return true;
        }
      }
      // 2. Check munyaka_system_settings
      const settings = JSON.parse(localStorage.getItem('munyaka_system_settings') || localStorage.getItem('munyaka_system_settings_v3') || '{}');
      if (settings.academic?.termLocked && (settings.academic?.activeTerm === term || !settings.academic?.activeTerm)) {
        return true;
      }
      // 3. Check munyaka_term_locks map
      const locksMap = JSON.parse(localStorage.getItem('munyaka_term_locks') || '{}');
      const termKey = `${term} ${academicYear}`;
      if (locksMap[termKey] || locksMap[term] || locksMap[term.toLowerCase()]) {
        return true;
      }
    } catch { /* ignore */ }

    return false;
  }, [term, academicYear]);

  const inputDisabled = isLocked;

  // ====== Navigation ======
  const navigate = useNavigate();

  // Returns the user to the parent Assessments menu. Local selection state
  // is reset so re-entry starts clean, but persisted marks remain intact.
  const handleBackToParent = useBackToAssessmentsMenu(
    {}, // no module-style setters in this route — falls back to navigate()
    { resets: [() => setSearchTerm("")] }
  );

  // Writes the active Enter Marks selection into the shared analysis context
  // before navigating to Results Analysis so it opens pre-populated.
  const handleViewResultsAnalysis = () => {
    const matchedExam = examTypesList.find(
      (et: any) => et.id === examType || (et.name || et.code || et.title) === examType
    );
    writeAnalysisSelection({
      examTypeId: matchedExam?.id || examType,
      examTypeTitle: matchedExam?.title || matchedExam?.name || matchedExam?.code || examType,
      term: normalizeTermValue(term) || term,
      year: academicYear,
      grade,
      stream: stream === "All Streams" ? "" : stream,
      source: "enter-marks",
    });
    navigate("/analysis");
  };

  // ====== Unified file-download state for CSV & PDF ======
  const csvExport = useFileDownload();
  const pdfExport = useFileDownload();

  // Null-safe grade getter
  const currentGrade = grade || "Grade 1";
  const tierKey = useMemo(() => getTierKey(currentGrade), [currentGrade]);
  const defaultTierSubjects = useMemo(() => TIER_SUBJECTS[tierKey] || TIER_SUBJECTS["lower-primary"], [tierKey]);

  // 1. Retrieve Students Directory dynamically from the unified learner storage
  // merge utility (covers munyaka_learners_directory, munyaka_learners,
  // munyaka_learners_v2, school_learners_data, munyaka_central_db, munyaka_students, etc.)
  // Cold start: returns [] when localStorage is empty — no mock data.
  const [studentsList, setStudentsList] = useState<Student[]>(() => loadStudentsFromUnifiedStorage());

  // State listener for dynamic updates to student profiles / localStorage changes
  useEffect(() => {
    const loadLearners = () => {
      const merged = loadStudentsFromUnifiedStorage();
      if (merged.length > 0) {
        setStudentsList(merged);
      }
    };

    window.addEventListener("storage", loadLearners);
    window.addEventListener("munyaka:data-changed" as any, loadLearners);
    window.addEventListener("munyaka_learners_updated" as any, loadLearners);
    window.addEventListener("online", loadLearners);
    return () => {
      window.removeEventListener("storage", loadLearners);
      window.removeEventListener("munyaka:data-changed" as any, loadLearners);
      window.removeEventListener("munyaka_learners_updated" as any, loadLearners);
      window.removeEventListener("online", loadLearners);
    };
  }, []);

  // 2. Grades & Streams from munyaka_grades with fallback protection
  const gradesListFromStorage = useMemo(() => {
    try {
      const stored = localStorage.getItem("munyaka_grades");
      if (stored) {
        const parsed = JSON.parse(stored);
        if (Array.isArray(parsed) && parsed.length > 0) return parsed;
      }
    } catch (e) {
      console.error("Error loading munyaka_grades:", e);
    }
    return [];
  }, []);

  const availableGrades = useMemo(() => {
    const cbcOrder = [
      "pp1", "pp2", "playgroup", "pp1/pp2",
      "grade 1", "grade 2", "grade 3",
      "grade 4", "grade 5", "grade 6",
      "grade 7", "grade 8", "grade 9"
    ];

    let rawGrades: any[] = [];
    if (gradesListFromStorage.length > 0) {
      rawGrades = gradesListFromStorage.map((g: any) => g.name || g.grade || String(g));
    } else {
      // Case-insensitive dedupe: "Grade 1" / "GRADE 1" collapse to one
      // dropdown entry (first-seen display casing kept).
      const rawGradeNames: string[] = [];
      studentsList.forEach(s => {
        const gName = s.grade || s.gradeLevel || s.class;
        if (gName) rawGradeNames.push(String(gName));
      });
      rawGrades = dedupeCaseInsensitive(rawGradeNames);
      if (rawGrades.length === 0) {
        rawGrades = ["Grade 1", "Grade 2", "Grade 3", "Grade 4", "Grade 5", "Grade 6", "Grade 7", "Grade 8", "Grade 9"];
      }
    }

    // Sort according to cbcOrder with normalization
        const sorted = [...rawGrades].sort((a, b) => {
          const itemA = typeof a === 'object' && a !== null ? a.name : a;
          const itemB = typeof b === 'object' && b !== null ? b.name : b;
    
          const nameA = String(itemA ?? '').trim();
          const nameB = String(itemB ?? '').trim();
    
          const indexA = cbcOrder.indexOf(nameA);
          const indexB = cbcOrder.indexOf(nameB);
    
          if (indexA !== -1 && indexB !== -1) return indexA - indexB;
          if (indexA !== -1) return -1;
          if (indexB !== -1) return 1;
          return nameA.localeCompare(nameB);
        });

    // Display Standardization: Format nicely (e.g. capitalize "grade 5" -> "Grade 5")
    return sorted.map((g: any) => {
      const str = String(g.name || g || '').trim();
      // If it starts with grade in lowercase, capitalize Grade
      if (str.toLowerCase().startsWith("grade ")) {
        const numPart = str.substring(6);
        return `Grade ${numPart}`;
      }
      if (str.toLowerCase() === "pp1") return "PP1";
      if (str.toLowerCase() === "pp2") return "PP2";
      if (str.toLowerCase() === "playgroup") return "Playgroup";
      if (str.toLowerCase() === "pp1/pp2") return "PP1/PP2";
      return str.charAt(0).toUpperCase() + str.slice(1);
    });
  }, [gradesListFromStorage, studentsList]);

  // Set initial grade if availableGrades has items
  useEffect(() => {
    if (availableGrades.length > 0 && (!grade || !availableGrades.includes(grade))) {
      setGrade(availableGrades[0]);
    }
  }, [availableGrades, grade]);

  // Extract streams per grade from munyaka_grades or studentsList with fallback
  const streamsByGrade = useMemo(() => {
    const map: Record<string, string[]> = {};
    if (gradesListFromStorage.length > 0) {
      gradesListFromStorage.forEach((g: any) => {
        const gName = g.name || g.grade;
        if (gName) {
          if (Array.isArray(g.streams)) {
            map[gName] = g.streams.map((st: any) =>
              typeof st === 'string' ? st : (st.name || st.label || st.streamName)
            );
          } else if (Array.isArray(g.classes)) {
            map[gName] = g.classes.map((c: any) =>
              typeof c === 'string' ? c : (c.name || c.label)
            );
          }
        }
      });
    }
    studentsList.forEach(s => {
      if (s.grade && s.stream) {
        if (!map[s.grade]) map[s.grade] = [];
        if (!map[s.grade].includes(s.stream)) map[s.grade].push(s.stream);
      }
    });
    return map;
  }, [gradesListFromStorage, studentsList]);

  // Available streams for selected grade with fallback
  const currentGradeStreams = useMemo(() => {
    const streams = streamsByGrade[currentGrade] || ["Green", "Yellow", "Blue", "Red", "Neptune", "Jupiter", "Mercury", "Venus"];
    return streams;
  }, [streamsByGrade, currentGrade]);

  // 3. Exam Types from state loaded via Firestore & localStorage
  // examTypesList is now maintained via state with Firestore onSnapshot & local cache fallback.

  // Set initial exam type if available
    useEffect(() => {
      if (examTypesList.length > 0 && (!examType || examType === "Formative Assessment" || !examTypesList.some((et: any) => et.id === examType || et.name === examType || et.code === examType || et.title === examType))) {
        const first = examTypesList[0];
        setExamType(first?.id || first?.name || first?.code || first?.title || "");
      }
    }, [examTypesList, examType]);
  
    // Sync Max Marks when the selected exam type changes
    useEffect(() => {
      const match = examTypesList.find((et: any) => et.id === examType || et.name === examType || et.code === examType || et.title === examType);
      if (match && match.maxMarks) {
        setMaxMarks(Number(match.maxMarks) || 100);
      }
    }, [examType, examTypesList]);

  // 4. Learning Areas / Subjects from munyaka_learning_areas with robust nested parsing logic
  const learningAreasFromStorage = useMemo(() => {
    try {
      const stored = localStorage.getItem("munyaka_learning_areas");
      if (stored) {
        const parsed = JSON.parse(stored);
        if (Array.isArray(parsed) && parsed.length > 0) return parsed;
      }
    } catch (e) {
      console.error("Error loading munyaka_learning_areas:", e);
    }
    return [];
  }, []);

  const allTierSubjects = useMemo(() => {
    let subjects = defaultTierSubjects;
    if (!currentGrade) subjects = defaultTierSubjects;
    else if (learningAreasFromStorage.length > 0) {
      const targetLevelName = getLevelNameForGrade(currentGrade).toLowerCase();
      
      for (const item of learningAreasFromStorage) {
        if (item && typeof item === 'object') {
          const catName = (item.category || item.name || item.title || "").toString().toLowerCase();
          if (catName.includes(targetLevelName) || catName === targetLevelName || (targetLevelName.includes("junior") && catName.includes("junior"))) {
            const nestedList = item.subjects || item.learningAreas || item.items || item.subcategories;
            if (Array.isArray(nestedList) && nestedList.length > 0) {
              const extracted = nestedList
                .map((sub: any) => typeof sub === 'string' ? sub : (sub.name || sub.title || sub.subjectName))
                .filter(Boolean);
              if (extracted.length > 0) subjects = extracted;
            }
          }
        }
      }

      const flatExtracted = learningAreasFromStorage
        .map((la: any) => typeof la === 'string' ? la : (la.name || la.title || la.subjectName))
        .filter(Boolean);
      if (flatExtracted.length > 0 && !learningAreasFromStorage.some((item: any) => item?.subjects || item?.learningAreas || item?.items || item?.category)) {
        subjects = flatExtracted;
      }
    }
    return subjects.filter((subj: string) => !subj.toLowerCase().includes('ppi') && !subj.toLowerCase().includes('pastoral'));
  }, [learningAreasFromStorage, currentGrade, defaultTierSubjects]);

  // Active subjects list based on Subject filter ("All Subjects" vs specific subject)
  const activeSubjects = useMemo(() => {
    const base = subject === "All Subjects" ? allTierSubjects : [subject];
    return base.filter((subj: string) => !subj.toLowerCase().includes('ppi') && !subj.toLowerCase().includes('pastoral'));
  }, [subject, allTierSubjects]);

  const activeTerm = historyMode ? historyTerm : term;
  const activeYear = historyMode ? historyYear : academicYear;
  const activeExamType = historyMode ? historyExamType : examType;
  const activeGrade = historyMode ? historyGrade : grade;

  const targetKey = useMemo(() => {
    const streamPart = stream && !isAllKey(stream) && normalizeKey(stream) !== 'all streams'
      ? `_${normalizeKey(stream)}`
      : '';
    return `${activeYear}_${activeTerm}_${activeGrade}${streamPart}_AllSubjects_${activeExamType}`;
  }, [activeYear, activeTerm, activeGrade, activeExamType, stream]);

  // ============================================
  // FILTERED STUDENTS - ROBUST GRADE & STREAM MATCHER
  // ============================================
  const filteredStudents = useMemo(() => {
    return studentsList.filter((learner: any) => {
      // Grade matching with robust normalization — case-insensitive so
      // "GRADE 1" / "Grade 1" / "grade 1" all match the same learners.
      if (!grade || isAllKey(grade) || normalizeKey(grade) === 'all grades') {
        // match all
      } else {
        const cleanSelected = grade.toString().toLowerCase().replace(/[^a-z0-9]/g, '');
        const cleanLearnerGrade = (learner.grade || learner.gradeLevel || learner.class || '').toString().toLowerCase().replace(/[^a-z0-9]/g, '');
        const matchesGrade = cleanLearnerGrade === cleanSelected || cleanLearnerGrade.includes(cleanSelected) || cleanSelected.includes(cleanLearnerGrade);
        if (!matchesGrade) return false;
      }

      // Stream matching — case-insensitive via normalizeKey.
      if (!stream || isAllKey(stream) || normalizeKey(stream) === 'all streams') {
        // match all streams
      } else {
        const cleanSelectedStream = normalizeKey(stream);
        const cleanLearnerStream = normalizeKey(learner.stream || learner.classStream || learner.section || '');
        if (cleanLearnerStream && cleanSelectedStream && cleanLearnerStream !== cleanSelectedStream) {
          return false;
        }
      }

      // Search term matching
      const matchesSearch = !String(searchTerm || '').trim() ||
              (learner.name && learner.name.toLowerCase().includes(String(searchTerm || '').toLowerCase().trim())) ||
              (learner.admissionNumber && learner.admissionNumber.toLowerCase().includes(String(searchTerm || '').toLowerCase().trim())) ||
              (learner.assessment && learner.assessment.toLowerCase().includes(String(searchTerm || '').toLowerCase().trim())) ||
              (learner.id && learner.id.toLowerCase().includes(String(searchTerm || '').toLowerCase().trim()));

      return matchesSearch;
    });
  }, [studentsList, grade, stream, searchTerm]);

  // ============================================
  // RE-TRIGGER LOAD ON TERM / YEAR / EXAM TYPE / GRADE SWITCH
  // ============================================
  useEffect(() => {
    // 1. Immediately clear marks when any key filter changes
    setMarksMatrix({});

    try {
      let loadedData: Record<string, Record<string, string>> = {};

      // 2. Strict composite key matching - NO FALLBACKS to other terms or years
      const storedScores = localStorage.getItem("munyaka_assessment_scores");
      if (storedScores) {
        const parsedMaster = JSON.parse(storedScores);
        if (parsedMaster && typeof parsedMaster === "object" && parsedMaster[targetKey]) {
          loadedData = parsedMaster[targetKey];
        }
      }

      // Also check direct key storage
      const directStored = localStorage.getItem(targetKey);
      if (directStored) {
        const parsedDirect = JSON.parse(directStored);
        if (parsedDirect && typeof parsedDirect === "object") {
          loadedData = { ...loadedData, ...parsedDirect };
        }
      }

          // Also check direct key stored with specific subject
          const streamPart = stream && !isAllKey(stream) && normalizeKey(stream) !== 'all streams'
            ? `_${normalizeKey(stream)}`
            : '';
          const specificTargetKey = `${activeYear}_${activeTerm}_${activeGrade}${streamPart}_${subject}_${activeExamType}`;
          const directStoredSpecific = localStorage.getItem(specificTargetKey);
          if (directStoredSpecific) {
            try {
              const parsedSpecific = JSON.parse(directStoredSpecific);
              if (parsedSpecific && typeof parsedSpecific === "object") {
                Object.entries(parsedSpecific).forEach(([sId, sMarks]) => {
                  loadedData[sId] = { ...(loadedData[sId] || {}), ...(sMarks as any) };
                });
              }
            } catch (e) {}
          }

      // 3. Ensure ALL filtered students have entries (blank if no saved marks)
      const completeData: Record<string, Record<string, string>> = {};
      let hasAnyMarks = false;

      filteredStudents.forEach(student => {
        const studentId = student.id || student.admissionNumber;
        // Start with blank entries for all subjects
        const blankEntries: Record<string, string> = {};
        allTierSubjects.forEach(subj => {
          blankEntries[subj] = "";
        });
        const studentLoaded = loadedData[studentId] || {};
        // Check if any mark is non-empty
        Object.values(studentLoaded).forEach(v => {
          if (v !== undefined && String(v).trim() !== "") {
            hasAnyMarks = true;
          }
        });
        completeData[studentId] = { ...blankEntries, ...studentLoaded };
      });

      setMarksMatrix(completeData);
    } catch (e) {
      console.error("Error loading marks for targetKey:", e);
      setMarksMatrix({});
    }
  }, [targetKey, filteredStudents, allTierSubjects]);

  // ============================================
  // CLOUD SYNC PULL / HYDRATION — auto-pull marks from Firestore
  // when the view mounts or when academicYear, grade, stream, examType,
  // or term changes. Granular marks are scoped per subject via
  // subscribeGranularMarks (term_exam_grade_stream_subject doc key).
  // ============================================
  const marksSubscriptionsRef = useRef<(() => void)[]>([]);
  const filteredStudentsRef = useRef(filteredStudents);
  filteredStudentsRef.current = filteredStudents;

  useEffect(() => {
    // Clean up existing subscriptions before creating new ones
    marksSubscriptionsRef.current.forEach(unsub => { try { unsub(); } catch { /* ignore */ } });
    marksSubscriptionsRef.current = [];

    // History / archive mode is read-only — no cloud pull needed.
    if (historyMode) return;

    // Only subscribe when a specific stream is selected (not "All Streams"),
    // since granular marks docs are keyed by a concrete stream.
    if (!stream || isAllKey(stream) || normalizeKey(stream) === 'all streams') return;

    activeSubjects.forEach(subj => {
      const unsub = subscribeGranularMarks(
        activeTerm,
        activeExamType,
        activeGrade,
        stream,
        subj,
        (scores) => {
          if (!scores || typeof scores !== 'object') return;

          const updates: Record<string, Record<string, string>> = {};
          Object.entries(scores).forEach(([admissionNo, scoreData]) => {
            if (!admissionNo || !scoreData) return;
            const scoreStr = String((scoreData as any)?.score || '');
            if (scoreStr === '') return;

            // Match student by admission number (normalized, case-insensitive)
            const student = filteredStudentsRef.current.find(s => {
              const adm = String(s.admissionNumber || s.id || '').trim();
              return adm.toLowerCase() === String(admissionNo).trim().toLowerCase();
            });
            if (!student) return;

            const studentId = student.id || student.admissionNumber;
            if (!studentId) return;
            if (!updates[studentId]) updates[studentId] = {};
            updates[studentId][subj] = scoreStr;
          });

          if (Object.keys(updates).length > 0) {
            setMarksMatrix(prev => ({
              ...prev,
              ...updates
            }));
          }
        }
      );
      marksSubscriptionsRef.current.push(unsub);
    });

    return () => {
      marksSubscriptionsRef.current.forEach(unsub => { try { unsub(); } catch { /* ignore */ } });
      marksSubscriptionsRef.current = [];
    };
  }, [activeTerm, activeExamType, activeGrade, stream, activeSubjects, historyMode]);

  // ============================================
  // IMMEDIATE LOCALSTORAGE AUTOSAVE & HISTORY PRESERVATION
  // Uses strict 5-part targetKey for isolation
  // Also persists an AssessmentResult record linked to student/class/subject/term.
  // ============================================
  const handleMarkChange = useCallback((studentId: string, subj: string, value: string) => {
    if (historyMode) return; // Strict lock against editing in Academic Archive Mode
    let clean = value.replace(/[^0-9]/g, "");
    if (clean !== "" && parseInt(clean, 10) > 100) clean = "100";

      // Update local state immediately without blocking heavy sync on every single keystroke
      setMarksMatrix(prev => ({
        ...prev,
        [studentId]: {
          ...(prev[studentId] || {}),
          [subj]: clean
        }
      }));

      // Persist immediately to localStorage so marks survive reloads / tab switches
      try {
        const updated: Record<string, Record<string, string>> = {};
        // Read current matrix from state via functional update is not possible here;
        // instead write the single cell to the existing localStorage entry.
        const existingRaw = localStorage.getItem(targetKey);
        let existing: Record<string, Record<string, string>> = {};
        if (existingRaw) {
          try { existing = JSON.parse(existingRaw); } catch { existing = {}; }
        }
        if (!existing[studentId]) existing[studentId] = {};
        existing[studentId][subj] = clean;
        localStorage.setItem(targetKey, JSON.stringify(existing));
        notifyDataChanged(targetKey);

        const streamPart = stream && !isAllKey(stream) && normalizeKey(stream) !== 'all streams'
          ? `_${normalizeKey(stream)}`
          : '';
        const specificTargetKey = `${activeYear}_${activeTerm}_${activeGrade}${streamPart}_${subj}_${activeExamType}`;
        const specRaw = localStorage.getItem(specificTargetKey);
        let specObj: Record<string, Record<string, string>> = {};
        if (specRaw) {
          try { specObj = JSON.parse(specRaw); } catch { specObj = {}; }
        }
        if (!specObj[studentId]) specObj[studentId] = {};
        specObj[studentId][subj] = clean;
        localStorage.setItem(specificTargetKey, JSON.stringify(specObj));
        notifyDataChanged(specificTargetKey);

        const masterRaw = localStorage.getItem("munyaka_assessment_scores");
        let masterObj: Record<string, any> = {};
        if (masterRaw) {
          try { masterObj = JSON.parse(masterRaw); } catch { masterObj = {}; }
        }
        masterObj[targetKey] = existing;
        masterObj[specificTargetKey] = specObj;
        localStorage.setItem("munyaka_assessment_scores", JSON.stringify(masterObj));
        notifyDataChanged("munyaka_assessment_scores");
      } catch (e) {
        console.error("Immediate marks persist error:", e);
      }

      setShowSavedBadge(true);
      setTimeout(() => setShowSavedBadge(false), 2000);
    }, [targetKey, activeYear, activeTerm, activeGrade, activeExamType, stream]);

    // Debounced or onBlur sync for heavy localStorage and result saves
    const handleMarkBlur = useCallback((studentId: string, subj: string, value: string) => {
      if (historyMode) return; // Strict lock against editing in Academic Archive Mode
      let clean = value.replace(/[^0-9]/g, "");
      if (clean !== "" && parseInt(clean, 10) > 100) clean = "100";

      try {
        setMarksMatrix(prev => {
          const updated = {
            ...prev,
            [studentId]: {
              ...(prev[studentId] || {}),
              [subj]: clean
            }
          };

          localStorage.setItem(targetKey, JSON.stringify(updated));
          notifyDataChanged(targetKey);

          const streamPart = stream && !isAllKey(stream) && normalizeKey(stream) !== 'all streams'
            ? `_${normalizeKey(stream)}`
            : '';
          const specificTargetKey = `${activeYear}_${activeTerm}_${activeGrade}${streamPart}_${subj}_${activeExamType}`;
          localStorage.setItem(specificTargetKey, JSON.stringify(updated));
          notifyDataChanged(specificTargetKey);

          const existingMasterStr = localStorage.getItem("munyaka_assessment_scores");
          let masterObj: Record<string, any> = {};
          if (existingMasterStr) {
            try {
              masterObj = JSON.parse(existingMasterStr);
            } catch (err) {
              masterObj = {};
            }
          }
          masterObj[targetKey] = updated;
          masterObj[specificTargetKey] = updated;
          localStorage.setItem("munyaka_assessment_scores", JSON.stringify(masterObj));
          notifyDataChanged("munyaka_assessment_scores");

          if (clean !== "") {
            const score = parseInt(clean, 10);
            if (!isNaN(score)) {
              const student = filteredStudents.find(
                (s) => (s.id || s.admissionNumber) === studentId
              );
              if (student) {
                saveTeacherInputResult(score, {
                  studentId,
                  studentName: student.name,
                  classId: student.grade || student.gradeLevel || currentGrade,
                  className: student.grade || student.gradeLevel || currentGrade,
                  stream: student.stream || student.classStream,
                }, {
                  academicYear: activeYear,
                  term: activeTerm,
                  examType: activeExamType,
                  subjectId: subj,
                  subjectName: subj,
                  assessmentTitle: `${subj} – ${activeExamType}`,
                  maxScore: maxMarks,
                });
              }
            }
          }
          return updated;
        });
      } catch (e) {
        console.error("Autosave/History preservation error:", e);
      }
    }, [targetKey, filteredStudents, academicYear, term, examType, currentGrade, maxMarks]);

  // Calculations for Totals, Subject Totals, Subject MSS, Class Average
  const studentTotals = useMemo(() => {
    const totals: Record<string, number> = {};
    filteredStudents.forEach(student => {
      const studentMarks = marksMatrix[student.id || student.admissionNumber] || {};
      let sum = 0;
      let hasMarks = false;
      allTierSubjects.forEach(subj => {
        const val = studentMarks[subj];
        if (val !== undefined && val !== "") {
          const num = parseInt(String(val), 10);
          if (!isNaN(num)) {
            sum += num;
            hasMarks = true;
          }
        }
      });
      totals[student.id || student.admissionNumber] = hasMarks ? sum : 0;
    });
    return totals;
  }, [filteredStudents, marksMatrix, allTierSubjects]);

  const subjectTotals = useMemo(() => {
    const totals: Record<string, number> = {};
    allTierSubjects.forEach(subj => {
      let sum = 0;
      filteredStudents.forEach(student => {
        const studentMarks = marksMatrix[student.id || student.admissionNumber] || {};
        const val = studentMarks[subj];
        if (val !== undefined && val !== "") {
          const num = parseInt(String(val), 10);
          if (!isNaN(num)) sum += num;
        }
      });
      totals[subj] = sum;
    });
    return totals;
  }, [allTierSubjects, filteredStudents, marksMatrix]);

  const subjectMSS = useMemo(() => {
    const mss: Record<string, number> = {};
    allTierSubjects.forEach(subj => {
      let sum = 0;
      let count = 0;
      filteredStudents.forEach(student => {
        const studentMarks = marksMatrix[student.id || student.admissionNumber] || {};
        const val = studentMarks[subj];
        if (val !== undefined && val !== "") {
          const num = parseInt(String(val), 10);
          if (!isNaN(num)) {
            sum += num;
            count++;
          }
        }
      });
      mss[subj] = count > 0 ? parseFloat((sum / count).toFixed(2)) : 0;
    });
    return mss;
  }, [allTierSubjects, filteredStudents, marksMatrix]);

  const grandTotalSum = useMemo(() => {
    return Object.values(subjectTotals).reduce((a, b) => a + b, 0);
  }, [subjectTotals]);

  const grandTotalMSS = useMemo(() => {
    const vals = Object.values(subjectMSS).filter(v => v > 0);
    if (vals.length === 0) return 0;
    return parseFloat((vals.reduce((a, b) => a + b, 0) / vals.length).toFixed(2));
  }, [subjectMSS]);

  // Class Average & Completion Progress Calculation
  const classStats = useMemo(() => {
    let totalScoreSum = 0;
    let entriesCount = 0;
    const maxPossibleEntries = filteredStudents.length * allTierSubjects.length;

    filteredStudents.forEach(student => {
      const studentMarks = marksMatrix[student.id || student.admissionNumber] || {};
      allTierSubjects.forEach(subj => {
        const val = studentMarks[subj];
        if (val !== undefined && val !== "") {
          const num = parseInt(String(val), 10);
          if (!isNaN(num)) {
            totalScoreSum += num;
            entriesCount++;
          }
        }
      });
    });

    const meanPercentage = entriesCount > 0 ? (totalScoreSum / (entriesCount * 100)) * 100 : 0;
    return {
      meanFormatted: `${meanPercentage.toFixed(1)}%`,
      completionText: `${entriesCount}/${maxPossibleEntries} entered`
    };
  }, [filteredStudents, marksMatrix, allTierSubjects]);

  // Save All Marks explicitly commits to localStorage under targetKey
  // Also writes AssessmentResult records for every entered mark
  // Non-blocking & asynchronous Firestore queue without blocking UI thread
  const handleSaveAll = async () => {
    if (historyMode) return; // Strict lock against saving in Academic Archive Mode
    setIsSaving(true);
      try {
        localStorage.setItem(targetKey, JSON.stringify(marksMatrix));
        notifyDataChanged(targetKey);

        const existingMasterStr = localStorage.getItem("munyaka_assessment_scores");
        let masterObj: Record<string, any> = {};
        if (existingMasterStr) {
          try {
            masterObj = JSON.parse(existingMasterStr);
          } catch (err) {
            masterObj = {};
          }
        }
        masterObj[targetKey] = marksMatrix;
        localStorage.setItem("munyaka_assessment_scores", JSON.stringify(masterObj));
        notifyDataChanged("munyaka_assessment_scores");

        // Bulk write AssessmentResult records for every entered mark without synchronous thread lock
        setTimeout(() => {
          try {
            filteredStudents.forEach((student) => {
              const studentId = student.id || student.admissionNumber;
              const studentMarks = marksMatrix[studentId] || {};
              Object.entries(studentMarks).forEach(([subj, rawScore]) => {
                const scoreStr = String(rawScore || "").trim();
                if (scoreStr !== "") {
                  const score = parseInt(scoreStr, 10);
                  if (!isNaN(score)) {
                    saveTeacherInputResult(score, {
                      studentId,
                      studentName: student.name,
                      classId: student.grade || student.gradeLevel || currentGrade,
                      className: student.grade || student.gradeLevel || currentGrade,
                      stream: student.stream || student.classStream,
                    }, {
                      academicYear: activeYear,
                      term: activeTerm,
                      examType: activeExamType,
                      subjectId: subj,
                      subjectName: subj,
                      assessmentTitle: `${subj} – ${activeExamType}`,
                      maxScore: maxMarks,
                    });
                  }
                }
              });
            });
          } catch (err) {
            console.error("Background assessment result sync error:", err);
          }
        }, 0);

        // Push granular marks to Firestore (per subject, scoped by grade/stream/term/exam)
        setTimeout(() => {
          try {
            const streamSlug = stream && !isAllKey(stream) && normalizeKey(stream) !== 'all streams'
              ? normalizeKey(stream)
              : '';
            if (!streamSlug) return; // "All Streams" — no single granular doc to write

            activeSubjects.forEach(subj => {
              const scores: any[] = [];
              filteredStudents.forEach((student) => {
                const studentId = student.id || student.admissionNumber;
                const score = marksMatrix[studentId]?.[subj];
                const scoreStr = String(score || "").trim();
                if (scoreStr !== "") {
                  const num = parseInt(scoreStr, 10);
                  if (!isNaN(num)) {
                    scores.push({
                      admissionNumber: student.admissionNumber || studentId,
                      learnerId: studentId,
                      studentId,
                      marks: num,
                      score: num,
                      grade: activeGrade,
                      stream,
                      subject: subj,
                      term: activeTerm,
                      exam: activeExamType,
                      year: activeYear,
                    });
                  }
                }
              });
              if (scores.length > 0) {
                void saveGranularMarks({
                  term: activeTerm,
                  exam: activeExamType,
                  grade: activeGrade,
                  stream,
                  subject: subj,
                  scores,
                }).catch(err => {
                  console.error(`Granular marks push failed for ${subj}:`, err);
                });
              }
            });
          } catch (err) {
            console.error("Background granular marks sync error:", err);
          }
        }, 0);

        setIsSaving(false);
        setIsEditingMarks(false);
        try {
          showSuccess("All marks successfully saved & locked in Read-Only mode!");
        } catch (toastErr) {
          console.error("Toast notification error:", toastErr);
        }
      } catch (e) {
        setIsSaving(false);
        showError("Error saving marks: " + (e instanceof Error ? e.message : String(e)));
      }
    };

  // ====== UNIFIED DOWNLOAD HANDLER: CSV export ======
  // Builds the CSV with EXACTLY these first rows in order:
  //   1. MUNYAKA PRIMARY AND JUNIOR SCHOOL
  //   2. P.O BOX 5239-30100 ELDORET
  //   3. MOTTO: KNOWLEDGE IS POWER
  //   4. Grade: <active grade>
  //   5. Exam Type: <active exam type>
  //   6. Term: <normalized active term>
  //   7. Stream: <selected stream>
  //   8. Academic Year: <active year>
  //   9. [blank]
  //  10. Column headers
  //  11. Data rows
  const handleDownloadCSV = async () => {
    if (filteredStudents.length === 0) {
      showError("No students found to export.");
      return;
    }

    // RFC 4180 / Excel-safe cell escaping: wrap fields containing a
    // comma, double quote, or newline in "..." and double any internal
    // quotes. Applied to EVERY cell (header, metadata, data, summary)
    // so columns always align cleanly in Excel.
    const escapeCsvCell = (value: unknown): string => {
      const text = value === null || value === undefined ? "" : String(value);
      return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
    };
    const csvRow = (cells: unknown[]): string => cells.map(escapeCsvCell).join(",");

    // Active filter metadata — history/archive mode uses the history
    // selections, live mode uses the current filters. Term is run
    // through normalizeTermValue so any stored JSON/backslash escaping
    // (e.g. "\"Term 2\"") is cleaned to the plain `Term 2` label.
    const cleanTerm = normalizeTermValue(activeTerm) || activeTerm;
    const cleanGrade = (activeGrade || "").trim();
    const cleanExamType = (activeExamType || "").trim();
    const cleanStream = (stream || "").trim() || "All Streams";
    const cleanYear = (activeYear || "").trim();

    // ============================================
    // STEP 1: Build the institutional header rows
    // These are pushed to the array FIRST so they appear as the
    // topmost rows in the exported CSV file.
    // ============================================
    const headerRows: string[] = [
      MUNYAKA_HEADERS.schoolLine1,         // "MUNYAKA PRIMARY AND JUNIOR SCHOOL"
      MUNYAKA_HEADERS.schoolLine2,         // "P.O. BOX 5239-30100, ELDORET"
      MUNYAKA_HEADERS.schoolLine3,         // "MOTTO: Knowledge Is Power"
    ];

    // ============================================
    // STEP 2: Selected-filter metadata rows (label in col A, value in col B)
    // ============================================
    const metadataRows: string[] = [
      csvRow(["Grade", cleanGrade]),
      csvRow(["Exam Type", cleanExamType]),
      csvRow(["Term", cleanTerm]),
      csvRow(["Stream", cleanStream]),
      csvRow(["Academic Year", cleanYear]),
      "",                                  // Blank separator row
    ];

    // ============================================
    // STEP 3: Build the column headers row
    // ============================================
    const columnHeaders = ["Learner Name", "Admission/ID", "Stream", ...allTierSubjects, "Total"];

    // ============================================
    // STEP 4: Build the per-student data rows
    // ============================================
    const dataRows: string[] = filteredStudents.map(student => {
      const id = student.id || student.admissionNumber;
      const studentMarks = marksMatrix[id] || {};
      const scores = allTierSubjects.map(subj => studentMarks[subj] !== undefined ? studentMarks[subj] : "");
      const total = studentTotals[id] || 0;
      return csvRow([
        student.name || "",
        student.admissionNumber || student.id || "",
        student.stream || "",
        ...scores,
        total
      ]);
    });

    // ============================================
    // STEP 5: Build the optional summary rows
    // (Subject Totals + Subject MSS) — these go AFTER the data.
    // ============================================
    const summaryRows: string[] = [
      csvRow(["SUBJECT TOTALS", "", "", ...allTierSubjects.map(subj => subjectTotals[subj] || 0), grandTotalSum]),
      csvRow(["SUBJECT MSS", "", "", ...allTierSubjects.map(subj => subjectMSS[subj] || 0), grandTotalMSS]),
    ];

    // ============================================
    // STEP 6: Concatenate every section in the EXACT order required:
    //   institutional header (3 rows) -> filter metadata (5 rows + blank)
    //   -> column headers (1 row) -> data rows -> summary rows
    // Every cell passes through RFC 4180 escaping so columns align in Excel.
    // ============================================
    const csvContent = [
      ...headerRows.map(row => escapeCsvCell(row)),
      ...metadataRows,
      csvRow(columnHeaders),
      ...dataRows,
      ...summaryRows,
    ].join("\n");

    // Sanitized filename: Grade, Exam Type, Term, Stream and Academic Year
    // (active/history-aware values, filesystem-safe characters only).
    const sanitizeFilePart = (value: string): string =>
      value.replace(/[^a-zA-Z0-9]+/g, "_").replace(/^_+|_+$/g, "");
    const filenameParts = [
      "Marks_Entry",
      sanitizeFilePart(cleanGrade),
      sanitizeFilePart(cleanExamType),
      sanitizeFilePart(cleanTerm),
      sanitizeFilePart(cleanStream),
      sanitizeFilePart(cleanYear),
    ].filter(Boolean);

    await csvExport.download({
      filename: `${filenameParts.join("_")}.csv`,
      data: csvContent,
      mimeType: 'text/csv;charset=utf-8;',
      fileType: 'csv',
    });
  };

  // ====== UNIFIED DOWNLOAD HANDLER: PDF export (uses browser print) ======
  const handleDownloadPDF = async () => {
    // Build a simple text-based "PDF" data payload that we'll write via
    // the unified file downloader (which uses Capacitor's Filesystem on
    // native and a blob anchor on web). For the actual visual PDF, we fall
    // back to the browser's native print dialog on web, which produces
    // a real PDF when the user selects "Save as PDF" in the dialog.
    if (typeof window !== 'undefined') {
      // On web, trigger the browser's native "Save as PDF" path
      const isNative = (await import('@capacitor/core')).Capacitor.isNativePlatform();
      if (!isNative) {
        try {
          window.print();
          return;
        } catch (err) {
          console.error('window.print() failed:', err);
        }
      }
    }

    // On native, write a plain-text summary to Documents so the user can share
    // it through the OS share sheet.
    const summary = `Marks Entry Export
=====================
Grade: ${grade}
Stream: ${stream}
Academic Year: ${academicYear}
Term: ${historyMode ? historyTerm : term}
Exam Type: ${examType}
Generated: ${new Date().toLocaleString()}

Class Mean: ${classStats.meanFormatted}
Completion: ${classStats.completionText}

${filteredStudents.length} learner(s) included.
`;
    await pdfExport.download({
      filename: `Marks_Entry_${grade.replace(/\s+/g, "_")}_${academicYear}.txt`,
      data: summary,
      mimeType: 'text/plain;charset=utf-8;',
      fileType: 'txt',
      pendingMessage: 'Preparing PDF report...',
      successMessage: 'PDF report downloaded successfully.',
      errorMessage: 'Download failed. Please check app permissions.',
    });
  };

  // ============================================
  // CLEAR ALL MARKS — destructive wipe of marks + marks-history
  // for the active school/tenant only. Students, Grades & Streams,
  // Exam Types, and Subjects are left intact.
  // ============================================
  const handleClearAllMarks = async () => {
    // 1. Admin password gate — verify against the app's active admin
    //    credentials (never a hardcoded plaintext fallback).
    if (!verifyActiveAdminPassword(adminPassword)) {
      setClearError("Incorrect admin password");
      return;
    }

    setIsClearing(true);
    setClearError("");

    try {
      // 2. Wipe marks + marks-history from localStorage (marks keys only).
      const keysToRemove: string[] = [
        "munyaka_assessment_scores",
        "munyaka_marks",
        "munyaka_marks_records",
        targetKey,
      ];

      // Subject-specific granular key (same shape used by handleMarkChange).
      const streamPart =
        stream && !isAllKey(stream) && normalizeKey(stream) !== "all streams"
          ? `_${normalizeKey(stream)}`
          : "";
      const specificTargetKey = `${activeYear}_${activeTerm}_${activeGrade}${streamPart}_${subject}_${activeExamType}`;
      keysToRemove.push(specificTargetKey);

      // Also remove any munyaka_marks_* granular keys.
      try {
        for (let i = 0; i < localStorage.length; i++) {
          const key = localStorage.key(i);
          if (key && key.startsWith("munyaka_marks_")) {
            keysToRemove.push(key);
          }
        }
      } catch {
        /* ignore */
      }

      for (const key of keysToRemove) {
        try {
          localStorage.removeItem(key);
        } catch {
          /* ignore individual key failures */
        }
      }

      // 3. Wipe marks from IndexedDB (assessment_scores + marks_records stores).
      try {
        await idbStore.clearStore("assessment_scores");
        await idbStore.clearStore("marks_records");
      } catch {
        /* IDB unavailable — localStorage purge already applied */
      }

      // 4. Tombstone the marks collection so wiped rows don't resurrect
      //    on reload / re-hydration / sync merge.
      try {
        const markIds: string[] = [];
        filteredStudents.forEach((s) => {
          const id = s.id || s.admissionNumber;
          if (id) markIds.push(id);
        });
        if (markIds.length > 0) {
          addTombstones("marks", markIds, new Date().toISOString());
        }
      } catch {
        /* ignore */
      }

      // 5. Reset local marks state so the UI reflects the wipe immediately.
      setMarksMatrix({});
      setIsEditingMarks(false);

      // 6. Emit existing marks refresh event + storage event so Results
      //    Analysis and other open tabs update to 0 Students Ranked.
      notifyDataChanged("munyaka_assessment_scores");
      notifyDataChanged("munyaka_marks");
      notifyDataChanged("munyaka_marks_records");
      try {
        window.dispatchEvent(new Event("storage"));
      } catch {
        /* ignore */
      }

      setShowClearModal(false);
      setAdminPassword("");
      setClearError("");

      try {
        showSuccess("All marks cleared for this school/tenant.");
      } catch {
        /* ignore toast errors */
      }
    } catch (e) {
      setClearError("Failed to clear marks: " + (e instanceof Error ? e.message : String(e)));
    } finally {
      setIsClearing(false);
    }
  };

  return (
    <div className="w-full min-w-0 max-w-full overflow-x-hidden px-4 sm:px-6 py-3 space-y-6 animate-in fade-in slide-in-from-bottom-4 duration-500 pb-20">
      {/* Term Locked Warning Banner */}
      {isLocked && (
        <div className="bg-amber-500/10 border border-amber-500/30 text-amber-700 dark:text-amber-400 px-4 py-3 rounded-xl flex items-center gap-3 shadow-sm">
          <span className="w-2.5 h-2.5 rounded-full bg-amber-500 animate-pulse shrink-0" />
          <div className="text-sm font-medium">
            <strong>Term Locked:</strong> {term} {academicYear} is currently locked. All score entries and submissions are in read-only mode.
          </div>
        </div>
      )}

      {/* 1. Header & Quick Actions Layout - stacks on mobile, row on sm+ */}
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 bg-white p-6 rounded-[2rem] shadow-sm border border-slate-100 w-full max-w-full overflow-hidden">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-3 flex-wrap">
            <button
              type="button"
              aria-label="Go back"
              onClick={handleBackToParent}
              className="p-2.5 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl transition flex items-center justify-center shrink-0 z-10 relative cursor-pointer"
              title="Back to Assessments Menu"
            >
              <ArrowLeft className="w-5 h-5" />
            </button>
            <h1 className="text-2xl lg:text-3xl font-black tracking-tight text-slate-900 whitespace-normal break-words">Marks Entry & CBC Assessment</h1>
            {showSavedBadge && (
              <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold bg-emerald-50 text-emerald-700 border border-emerald-200 animate-pulse">
                <CheckCircle2 size={12} /> Saved to LocalStorage
              </span>
            )}
          </div>
          <p className="text-sm text-slate-500 mt-1 break-words hyphens-auto">
            {historyMode ? "Academic Archive & Marks History Review (Read-Only Mode)." : "Enter class marks for one subject or switch to All Subjects to fill a full matrix. Valid scores autosave to localStorage; use Save All for bulk commit."}
          </p>
        </div>
        <div className="grid grid-cols-2 gap-2 my-4 w-full sm:w-auto">
          <Button
            variant={historyMode ? "default" : "outline"}
            className={cn(
              "flex items-center justify-center gap-2 px-3 py-2 bg-white border border-gray-200 text-gray-700 text-xs font-medium rounded-lg shadow-sm hover:bg-gray-50 transition-colors h-11",
              historyMode
                ? "bg-slate-900 hover:bg-slate-800 text-white shadow-md border-transparent"
                : ""
            )}
            onClick={() => setHistoryMode(!historyMode)}
          >
            <ClipboardCheck size={16} /> {historyMode ? "Back to Live" : "View Marks History"}
          </Button>

          <Button
            variant="outline"
            className="flex items-center justify-center gap-2 px-3 py-2 bg-white border border-gray-200 text-gray-700 text-xs font-medium rounded-lg shadow-sm hover:bg-gray-50 transition-colors h-11"
            onClick={handleViewResultsAnalysis}
            disabled={isLocked || historyMode}
          >
            <BarChart3 size={16} /> View Results Analysis
          </Button>

          <Button
            variant={isEditingMarks ? "default" : "secondary"}
            className={cn(
              "flex items-center justify-center gap-2 px-3 py-2 text-xs font-bold rounded-lg shadow-sm transition-colors h-11",
              isEditingMarks ? "bg-amber-600 hover:bg-amber-700 text-white" : "bg-slate-100 hover:bg-slate-200 text-slate-800 border border-slate-200"
            )}
            onClick={() => {
              if (historyMode) return; // Prevent unlocking archive mode
              setIsEditingMarks(!isEditingMarks);
            }}
            disabled={isLocked || historyMode}
          >
            {isEditingMarks ? <CheckCircle2 size={16} /> : <Save size={16} />}
            {historyMode ? "Archive (Read-Only)" : (isEditingMarks ? "Lock (Read-Only)" : "Edit Marks")}
            {!historyMode && !isEditingMarks && <span className="ml-1 text-[9px] px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 font-bold">Locked</span>}
            {historyMode && <span className="ml-1 text-[9px] px-1.5 py-0.5 rounded bg-indigo-100 text-indigo-800 font-bold">Audit</span>}
          </Button>

          <Button
            variant="outline"
            className="flex items-center justify-center gap-2 px-3 py-2 bg-white border border-gray-200 text-gray-700 text-xs font-medium rounded-lg shadow-sm hover:bg-gray-50 transition-colors h-11"
            onClick={handleDownloadCSV}
            disabled={csvExport.isDownloading}
          >
            {csvExport.isDownloading ? <Loader2 className="animate-spin" size={16} /> : <FileDown size={16} />} Download CSV
          </Button>
          <Button
            variant="outline"
            className="flex items-center justify-center gap-2 px-3 py-2 bg-white border border-gray-200 text-gray-700 text-xs font-medium rounded-lg shadow-sm hover:bg-gray-50 transition-colors h-11"
            onClick={handleDownloadPDF}
            disabled={pdfExport.isDownloading}
          >
            {pdfExport.isDownloading ? <Loader2 className="animate-spin" size={16} /> : <FileText size={16} />} Download PDF
          </Button>
          <Button
            className="flex items-center justify-center gap-2 col-span-2 px-3 py-2 bg-green-600 hover:bg-green-700 text-white text-xs font-medium rounded-lg shadow-sm transition-colors h-11 disabled:opacity-50"
            onClick={handleSaveAll}
            disabled={isSaving || isLocked || historyMode}
          >
            {isSaving ? <Loader2 className="animate-spin" size={16} /> : <Save size={16} />} {historyMode ? "Archive Mode (Read-Only)" : "Save All Marks & Lock"}
          </Button>

          {/* TEMP: remove before production launch */}
          <Button
            variant="destructive"
            onClick={() => setShowClearModal(true)}
            disabled={isClearing || isLocked || historyMode}
            className="flex items-center justify-center gap-2 col-span-2 px-3 py-2 bg-rose-600 hover:bg-rose-700 text-white text-xs font-medium rounded-lg shadow-sm transition-colors h-11 disabled:opacity-50"
          >
            <Trash2 size={16} /> Clear All Marks
          </Button>
        </div>
      </div>

      {/* History Mode Active Banner */}
      {historyMode && (
        <div className="bg-indigo-500/10 border border-indigo-500/30 text-indigo-900 dark:text-indigo-300 px-5 py-3.5 rounded-2xl flex items-center justify-between gap-3 shadow-sm">
          <div className="flex items-center gap-3">
            <span className="w-2.5 h-2.5 rounded-full bg-indigo-600 animate-pulse shrink-0" />
            <div className="text-sm font-semibold">
              <strong>Academic Archive Mode:</strong> Reviewing historical marks for <strong>{normalizeTermValue(historyTerm) || historyTerm} {historyYear}</strong> ({historyGrade}, {historyExamType}). All filters below are fully enabled in read-only mode for audit and reporting.
            </div>
          </div>
          <Button
            variant="ghost"
            size="sm"
            className="text-xs font-bold text-indigo-700 hover:bg-indigo-100/50 rounded-lg h-8"
            onClick={() => setHistoryMode(false)}
          >
            Exit Archive
          </Button>
        </div>
      )}

      {/* 3. Dynamic Filter Bar & Controls (Responsive Grid Card Container) */}
      <Card className="border-none shadow-sm rounded-[2rem] bg-white p-6 w-full max-w-full overflow-hidden">
        <div className="grid grid-cols-2 md:grid-cols-3 gap-2 my-3">
          
          {/* 1. Academic Year */}
          <div className="flex flex-col">
            <label className="text-[10px] font-bold text-gray-700 uppercase tracking-wider mb-1">Academic Year</label>
            <Select
              value={historyMode ? historyYear : academicYear}
              onValueChange={historyMode ? setHistoryYear : setAcademicYear}
            >
              <SelectTrigger className="w-full px-2.5 py-1.5 text-xs bg-white border border-gray-200 rounded-lg shadow-sm h-9">
                <SelectValue placeholder="Year" />
              </SelectTrigger>
              <SelectContent>
                {academicYearOptions.map(yr => (
                  <SelectItem key={yr} value={yr}>{yr}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {/* 2. Grade */}
          <div className="flex flex-col">
            <label className="text-[10px] font-bold text-gray-700 uppercase tracking-wider mb-1">Grade</label>
            <Select
              value={historyMode ? historyGrade : grade}
              onValueChange={historyMode ? setHistoryGrade : setGrade}
            >
              <SelectTrigger className="w-full px-2.5 py-1.5 text-xs bg-white border border-gray-200 rounded-lg shadow-sm h-9">
                <SelectValue placeholder="Grade" />
              </SelectTrigger>
              <SelectContent>
                {availableGrades.map(g => (
                  <SelectItem key={g} value={g}>{g}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {/* 3. Stream */}
          <div className="flex flex-col">
            <label className="text-[10px] font-bold text-gray-700 uppercase tracking-wider mb-1">Stream</label>
            <Select value={stream} onValueChange={setStream}>
              <SelectTrigger className="w-full px-2.5 py-1.5 text-xs bg-white border border-gray-200 rounded-lg shadow-sm h-9">
                <SelectValue placeholder="All Streams" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="All Streams">All Streams</SelectItem>
                {currentGradeStreams.map(s => (
                  <SelectItem key={s} value={s}>{s}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {/* 4. Exam Type */}
                    <div className="flex flex-col">
                      <label className="text-[10px] font-bold text-gray-700 uppercase tracking-wider mb-1">Exam Type</label>
                      <Select
                        value={historyMode ? historyExamType : examType}
                        onValueChange={(val) => {
                          if (historyMode) {
                            setHistoryExamType(val);
                          } else {
                            // val is strictly exam.id
                            setExamType(val);
                            const matched = examTypesList.find((et: any) => et.id === val);
                            if (matched) {
                              if (matched.maxMarks) setMaxMarks(Number(matched.maxMarks));
                              const resolvedTerm = normalizeTermValue(matched.term) || matched.term;
                              if (resolvedTerm) {
                                setTerm(resolvedTerm.toLowerCase().includes('term') ? resolvedTerm : `Term ${resolvedTerm}`);
                              }
                              if (matched.academicYear || matched.year) {
                                setAcademicYear(String(matched.academicYear || matched.year));
                              }
                              // Publish updated selection to shared analysis context
                              writeAnalysisSelection({
                                examTypeId: matched.id,
                                examTypeTitle: String(matched.title || matched.name || matched.code || matched.id).trim(),
                                term: resolvedTerm ? (resolvedTerm.toLowerCase().includes('term') ? resolvedTerm : `Term ${resolvedTerm}`) : term,
                                year: String(matched.academicYear || matched.year || academicYear),
                                grade,
                                stream: stream === "All Streams" ? "" : stream,
                                source: "enter-marks",
                              });
                            }
                          }
                        }}
                      >
                        <SelectTrigger className="w-full px-2.5 py-1.5 text-xs bg-white border border-gray-200 rounded-lg shadow-sm h-9">
                          <SelectValue placeholder="Exam Type">
                            {(() => {
                              const currentVal = historyMode ? historyExamType : examType;
                              const found = examTypesList.find((et: any) => et.id === currentVal || (et.name || et.code || et.title) === currentVal);
                              if (found) {
                                const titleStr = String(found.title ?? found.name ?? found.code ?? found.id ?? currentVal).trim();
                                const rawTerm = found.term;
                                const normTerm = rawTerm ? (String(rawTerm).toLowerCase().includes('term') ? String(rawTerm) : `Term ${rawTerm}`) : 'Unspecified Term';
                                return `${titleStr} — ${normTerm}`;
                              }
                              return currentVal;
                            })()}
                          </SelectValue>
                        </SelectTrigger>
                        <SelectContent>
                          {examTypesList.length === 0 ? (
                            <SelectItem value="__empty__" disabled>No exam types configured</SelectItem>
                          ) : (
                            examTypesList.map((et: any) => {
                              const titleStr = String(et.title ?? et.name ?? et.code ?? et.id ?? 'Exam').trim();
                              const rawTerm = et.term;
                              const normTerm = rawTerm ? (String(rawTerm).toLowerCase().includes('term') ? String(rawTerm) : `Term ${rawTerm}`) : 'Unspecified Term';
                              const label = `${titleStr} — ${normTerm}`;
                              const valId = et.id || et.code || et.name || titleStr;
                              return (
                                <SelectItem key={et.id || et.code || valId} value={valId}>
                                  {label}
                                </SelectItem>
                              );
                            })
                          )}
                        </SelectContent>
                      </Select>
                    </div>
          
                    {/* 4b. Max Marks (synced from selected exam type) */}
                    <div className="flex flex-col">
                      <label className="text-[10px] font-bold text-gray-700 uppercase tracking-wider mb-1">Max Marks</label>
                      <Input
                        type="number"
                        min={1}
                        max={1000}
                        value={maxMarks}
                        onChange={(e) => {
                          if (historyMode) return;
                          setMaxMarks(parseInt(e.target.value) || 100);
                        }}
                        disabled={historyMode}
                        className="w-full px-2.5 py-1.5 text-xs bg-white border border-gray-200 rounded-lg shadow-sm h-9"
                      />
                    </div>

          {/* 5. Term */}
          <div className="flex flex-col">
            <label className="text-[10px] font-bold text-gray-700 uppercase tracking-wider mb-1">Term</label>
            {historyMode ? (
              <Select value={normalizeTermValue(historyTerm) || historyTerm} onValueChange={setHistoryTerm}>
                <SelectTrigger className="w-full px-2.5 py-1.5 text-xs bg-white border border-gray-200 rounded-lg shadow-sm h-9">
                  <SelectValue placeholder="Term" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="Term 1">Term 1</SelectItem>
                  <SelectItem value="Term 2">Term 2</SelectItem>
                  <SelectItem value="Term 3">Term 3</SelectItem>
                </SelectContent>
              </Select>
            ) : (
              <div className="relative pointer-events-none select-none">
                <Select value={normalizeTermValue(term) || term} onValueChange={() => {}}>
                  <SelectTrigger
                    disabled={true}
                    className="w-full px-2.5 py-1.5 text-xs bg-gray-100 border border-gray-200 rounded-lg shadow-sm h-9 opacity-90 pointer-events-none focus:ring-0"
                    tabIndex={-1}
                  >
                    <SelectValue placeholder={normalizeTermValue(term) || term} />
                  </SelectTrigger>
                  <SelectContent className="hidden">
                    <SelectItem value={normalizeTermValue(term) || term}>{normalizeTermValue(term) || term}</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            )}
          </div>

          {/* 6. Subject */}
          <div className="flex flex-col">
            <label className="text-[10px] font-bold text-gray-700 uppercase tracking-wider mb-1">Subject</label>
            <Select value={subject} onValueChange={setSubject}>
              <SelectTrigger className="w-full px-2.5 py-1.5 text-xs bg-white border border-gray-200 rounded-lg shadow-sm h-9">
                <SelectValue placeholder="Subject" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="All Subjects">All Subjects</SelectItem>
                {allTierSubjects.map(subj => (
                  <SelectItem key={subj} value={subj}>{subj}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {/* 7. Find Learner */}
          <div className="flex flex-col">
            <label className="text-[10px] font-bold text-gray-700 uppercase tracking-wider mb-1">Find Learner</label>
            <div className="relative">
              <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 text-gray-400" size={13} />
              <Input
                value={searchTerm}
                onChange={e => setSearchTerm(e.target.value)}
                placeholder="Name/ID..."
                className="w-full pl-8 pr-2.5 py-1.5 text-xs bg-white border border-gray-200 rounded-lg shadow-sm h-9"
              />
            </div>
          </div>

          {/* 8. Class Average Card */}
          <div className="flex flex-col justify-end">
            <label className="text-[10px] font-bold text-gray-700 uppercase tracking-wider mb-1">Class Average</label>
            <div className="w-full px-2.5 py-1.5 text-xs bg-indigo-50 border border-indigo-100 rounded-lg shadow-sm h-9 flex items-center justify-between">
              <span className="font-bold text-indigo-700">{classStats.meanFormatted}</span>
              <span className="text-[10px] font-semibold text-indigo-500">{classStats.completionText}</span>
            </div>
          </div>

        </div>
      </Card>

      {/* 4. Educational Tier-Based Mark Sheet Table Matrix — horizontal
          scrolling stays strictly inside this card so the page itself
          never widens past the viewport. */}
      <Card className="w-full min-w-0 max-w-full border-none shadow-sm rounded-[2rem] bg-white overflow-hidden">
        <div className="w-full overflow-x-auto scrollbar-thin">
          <table className="w-full text-sm text-left border-collapse min-w-max">
            <thead className="bg-slate-50 border-b border-slate-200">
              <tr>
                <th className="px-4 py-3 font-semibold text-[11px] uppercase tracking-normal text-slate-600 border-r w-64 min-w-[220px]">
                  Learner Details ({filteredStudents.length})
                </th>
                {activeSubjects.map(subj => {
                  // Abbreviate or split long subject titles for clean presentation
                  let mainSubj = subj;
                  let subLabel = "";
                  if (subj.includes("(") && subj.includes(")")) {
                    const match = subj.match(/^(.*?)\s*\((.*?)\)$/);
                    if (match) {
                      mainSubj = match[1].trim();
                      subLabel = match[2].trim();
                    }
                  }
                  return (
                    <th key={subj} className="py-2 px-2 text-[11px] font-semibold tracking-normal text-slate-600 uppercase text-center border-r min-w-[90px] max-w-[110px] leading-tight">
                      <div className="truncate" title={subj}>{mainSubj}</div>
                      {subLabel && <div className="text-[9px] text-slate-400 font-normal truncate">({subLabel})</div>}
                    </th>
                  );
                })}
                <th className="bg-indigo-50 py-2 px-3 text-[11px] font-semibold tracking-normal text-indigo-700 uppercase text-center min-w-[90px] max-w-[100px] border-l">
                  TOTAL
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filteredStudents.length > 0 ? (
                <>
                  {filteredStudents.map(student => {
                    const studentId = student.id || student.admissionNumber;
                    const studentMarks = marksMatrix[studentId] || {};
                    const totalMarks = studentTotals[studentId] || 0;
                    const hasMarks = totalMarks > 0;

                    return (
                      <tr key={studentId} className="hover:bg-slate-50/80 transition-colors">
                        <td className="px-6 py-4 border-r min-w-[240px]">
                          <p className="font-bold text-slate-900 truncate">{student.name || "Unknown Student"}</p>
                          <p className="text-[10px] font-black text-slate-400 uppercase tracking-tighter">
                            ID: {student.admissionNumber || student.assessment || studentId} • Stream: {student.stream || "Main"}
                          </p>
                        </td>

                        {activeSubjects.map(subj => {
                          const val = studentMarks[subj];
                          const hasVal = val !== undefined && String(val).trim() !== "";
                          return (
                            <td key={subj} className="px-2 py-3 border-r text-center min-w-[100px] max-w-[140px]">
                              {isEditingMarks && !inputDisabled ? (
                                <Input
                                  type="number"
                                  min="0"
                                  max="100"
                                  value={val !== undefined ? val : ""}
                                  onChange={e => handleMarkChange(studentId, subj, e.target.value)}
                                  onBlur={e => handleMarkBlur(studentId, subj, e.target.value)}
                                  onWheel={(e) => e.currentTarget.blur()}
                                  placeholder="—"
                                  className="w-16 sm:w-20 h-10 mx-auto text-center font-black text-sm rounded-lg bg-slate-50 border-none focus:bg-white focus:ring-2 ring-indigo-100 transition-all"
                                />
                              ) : (
                                <div className={cn(
                                  "w-16 sm:w-20 h-10 mx-auto flex items-center justify-center font-black text-sm rounded-lg",
                                  hasVal ? "bg-indigo-50/70 text-indigo-900 border border-indigo-100/60" : "bg-slate-50 text-slate-400"
                                )}>
                                  {hasVal ? val : "—"}
                                </div>
                              )}
                            </td>
                          );
                        })}

                        <td className="bg-indigo-50/60 px-4 py-3 text-center font-black text-sm text-indigo-600 min-w-[100px] border-l">
                          {hasMarks ? totalMarks : "—"}
                        </td>
                      </tr>
                    );
                  })}

                  {/* Summary Row 1: SUBJECT TOTALS */}
                  <tr className="bg-slate-50 border-t-2 border-slate-200">
                    <td className="px-6 py-4 border-r font-black text-slate-900 min-w-[240px]">
                      SUBJECT TOTALS
                    </td>
                    {activeSubjects.map(subj => (
                      <td key={`tot-${subj}`} className="px-2 py-3 border-r text-center font-bold text-slate-800 min-w-[120px] max-w-[160px] bg-slate-50">
                        {subjectTotals[subj] || 0}
                      </td>
                    ))}
                    <td className="bg-indigo-100/60 px-4 py-3 text-center font-black text-indigo-700 min-w-[100px] border-l">
                      {grandTotalSum}
                    </td>
                  </tr>

                  {/* Summary Row 2: SUBJECT MSS */}
                  <tr className="bg-slate-50 border-t border-slate-200">
                    <td className="px-6 py-4 border-r font-black text-slate-900 min-w-[240px]">
                      SUBJECT MSS
                    </td>
                    {activeSubjects.map(subj => (
                      <td key={`mss-${subj}`} className="px-2 py-3 border-r text-center font-bold text-slate-800 min-w-[120px] max-w-[160px] bg-slate-50">
                        {subjectMSS[subj] !== undefined ? subjectMSS[subj].toFixed(2) : "0.00"}
                      </td>
                    ))}
                    <td className="bg-indigo-100/60 px-4 py-3 text-center font-black text-indigo-700 min-w-[100px] border-l">
                      {grandTotalMSS.toFixed(2)}
                    </td>
                  </tr>
                </>
              ) : (
                <tr>
                  <td colSpan={activeSubjects.length + 2} className="px-8 py-20 text-center">
                    <div className="flex flex-col items-center gap-3">
                      <div className="p-4 bg-slate-50 rounded-full text-slate-300">
                        <Search size={32} />
                      </div>
                      <p className="text-slate-800 font-bold text-base">No learners found for {grade} / {stream}.</p>
                      <p className="text-xs text-slate-400 font-medium max-w-sm">
                        Please check your student directory or select another grade and stream from the controls above.
                      </p>
                    </div>
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </Card>

      {/* Clear All Marks confirmation modal (overlay/portal — zero pixels when closed) */}
      <Modal
        isOpen={showClearModal}
        onClose={() => {
          setShowClearModal(false);
          setAdminPassword("");
          setClearError("");
          setShowPass(false);
        }}
        title="Clear All Marks"
        description="This will permanently delete all marks and marks-history records for the current school/tenant. Students, Grades & Streams, Exam Types, and Subjects will NOT be affected. This action cannot be undone."
      >
        <div className="space-y-4">
          <div className="p-3 bg-rose-50 border border-rose-100 rounded-2xl flex items-start gap-2 text-rose-700 text-sm font-medium">
            <AlertCircle size={18} className="text-rose-600 shrink-0 mt-0.5" />
            <span>Enter your admin password to confirm this destructive action.</span>
          </div>
          {clearError && (
            <div className="p-3 bg-rose-50 border border-rose-100 rounded-2xl flex items-center gap-2 text-rose-600 text-xs font-bold animate-in slide-in-from-top-2">
              <AlertCircle size={16} className="text-rose-600 shrink-0" />
              <span>{clearError}</span>
            </div>
          )}
          <div className="space-y-2">
            <Label className="text-xs font-black uppercase text-slate-400 tracking-widest">Admin Password</Label>
            <div className="relative">
              <Lock className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" size={18} />
              <Input
                type={showPass ? "text" : "password"}
                value={adminPassword}
                onChange={(e) => { setAdminPassword(e.target.value); setClearError(""); }}
                placeholder="••••••••"
                className="pl-11 pr-10 rounded-xl h-12 bg-slate-50 border-none font-bold text-lg"
                autoFocus
              />
              <button
                type="button"
                onClick={() => setShowPass(!showPass)}
                className="absolute right-3.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 focus:outline-none"
              >
                {showPass ? <EyeOff className="w-5 h-5 text-slate-400" /> : <Eye className="w-5 h-5 text-slate-400" />}
              </button>
            </div>
          </div>
        </div>
        <footer>
          <div className="flex gap-2 justify-end w-full">
            <Button variant="ghost" onClick={() => {
              setShowClearModal(false);
              setAdminPassword("");
              setClearError("");
              setShowPass(false);
            }} className="rounded-xl font-bold h-11 px-6">
              Cancel
            </Button>
            <Button
              onClick={handleClearAllMarks}
              disabled={isClearing}
              className="rounded-xl bg-rose-600 hover:bg-rose-700 text-white font-bold h-11 px-8 shadow-lg shadow-rose-100 gap-2"
            >
              {isClearing ? <Loader2 className="animate-spin" size={16} /> : <Trash2 size={16} />}
              Clear All Marks
            </Button>
          </div>
        </footer>
      </Modal>
    </div>
  );
};

export default Assessments;