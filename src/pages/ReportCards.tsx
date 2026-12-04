import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { getStudents } from '@/services/persistentStore';
import { mergeStoredLearners } from '@/utils/learnerStorageMerge';
import { Search, UserCheck, Eye, Download, MessageSquare, Calendar, Layers } from 'lucide-react';
import { showSuccess, showError } from '@/utils/toast';
import { db } from "@/config/firebase";
import { collection, query, orderBy, onSnapshot } from "firebase/firestore";
import { readGradesAndStreams, getStreamsForGrade } from "@/services/gradesStreamsConfig";

const FALLBACK_GRADES = ['PP1', 'PP2', 'Grade 1', 'Grade 2', 'Grade 3', 'Grade 4', 'Grade 5', 'Grade 6', 'Grade 7', 'Grade 8'];
const ACADEMIC_YEARS = ['2026', '2025', '2024'];
const TERMS = ['Term 1', 'Term 2', 'Term 3'];
const EXAM_TYPES = ['End Term Assessment', 'Mid Term Assessment', 'Opener Assessment'];

const SUBJECTS_BY_CATEGORY: Record<string, string[]> = {
  'PP': ['Language Activities', 'Mathematical Activities', 'Environmental Activities', 'Psychomotor & Creative', 'Religious Education'],
  'Lower': ['Literacy', 'English', 'Kiswahili', 'Mathematical Activities', 'Environmental Activities', 'Creative Arts', 'Religious Education'],
  'Upper': ['English', 'Kiswahili', 'Mathematics', 'Science & Tech', 'Social Studies', 'Agriculture & Nutrition', 'Creative Arts', 'Religious Education'],
  'Junior': ['English', 'Kiswahili', 'Mathematics', 'Integrated Science', 'Pre-Technical Studies', 'Social Studies', 'Agriculture & Nutrition', 'Creative Arts & Sports', 'Religious Education']
};

/** ─── Shared Mark Lookup (used by both preview and download) ─── */

/**
 * Normalizes a subject name for flexible matching:
 * - trims whitespace
 * - lowercases
 * - maps common aliases (Science & Tech / Science and Technology, Agriculture & Nutrition / Agriculture)
 */
const normalizeSubjectName = (name: string): string => {
  if (!name) return '';
  let n = String(name).trim().toLowerCase();
  // Common aliases
  const aliases: Record<string, string> = {
    'science & tech': 'science & tech',
    'science and technology': 'science & tech',
    'integrated science': 'integrated science',
    'agriculture & nutrition': 'agriculture & nutrition',
    'agriculture': 'agriculture & nutrition',
    'creative arts & sports': 'creative arts & sports',
    'creative arts': 'creative arts & sports',
    'pre-technical studies': 'pre-technical studies',
    'social studies': 'social studies',
    'religious education': 'religious education',
    'english': 'english',
    'kiswahili': 'kiswahili',
    'mathematics': 'mathematics',
    'mathematical activities': 'mathematical activities',
    'literacy': 'literacy',
    'language activities': 'language activities',
    'environmental activities': 'environmental activities',
    'psychomotor & creative': 'psychomotor & creative',
  };
  return aliases[n] || n;
};

/**
 * Normalizes an exam type label for flexible matching:
 * - trims whitespace
 * - lowercases
 * - maps common variants (Mid Term / Mid term, End Term / End Term Assessment)
 */
const normalizeExamType = (label: string): string => {
  if (!label) return '';
  let n = String(label).trim().toLowerCase();
  const aliases: Record<string, string> = {
    'mid term': 'mid term',
    'mid term assessment': 'mid term',
    'midterm': 'mid term',
    'end term': 'end term',
    'end term assessment': 'end term',
    'endterm': 'end term',
    'opener': 'opener',
    'opener assessment': 'opener',
  };
  return aliases[n] || n;
};

/**
 * Fetches the marks matrix for a specific targetKey from localStorage.
 * Reads from munyaka_assessment_scores master object first, falls back to individual targetKey key.
 * Returns: { [studentId]: { [subject]: score } }
 */
const getMarksMatrixForTargetKey = (targetKey: string): Record<string, Record<string, string>> => {
  try {
    // 1. Try master object first (munyaka_assessment_scores)
    const masterStr = localStorage.getItem('munyaka_assessment_scores');
    if (masterStr) {
      const master = JSON.parse(masterStr);
      if (master && typeof master === 'object' && master[targetKey]) {
        return master[targetKey] || {};
      }
    }
    // 2. Fallback to individual targetKey localStorage entry
    const directStr = localStorage.getItem(targetKey);
    if (directStr) {
      const direct = JSON.parse(directStr);
      if (direct && typeof direct === 'object') {
        return direct;
      }
    }
  } catch (e) {
    console.error('Error loading marks for targetKey:', targetKey, e);
  }
  return {};
};

/**
 * Finds a learner's marks from a marks matrix using flexible ID matching.
 * Matches against learner.id, admissionNumber, admissionNo, assessmentNumber, assessmentNo.
 */
const findLearnerMarks = (
  marksMatrix: Record<string, Record<string, string>>,
  learner: Learner
): Record<string, string> | null => {
  if (!marksMatrix || !learner) return null;

  // Collect all possible ID variants for this learner
  const idVariants = new Set<string>();
  if (learner.id) idVariants.add(String(learner.id));
  if (learner.admissionNumber) idVariants.add(String(learner.admissionNumber));
  if (learner.admissionNo) idVariants.add(String(learner.admissionNo));
  if (learner.assessmentNumber) idVariants.add(String(learner.assessmentNumber));
  if (learner.assessmentNo) idVariants.add(String(learner.assessmentNo));

  // Try exact match first
  for (const variant of idVariants) {
    if (marksMatrix[variant]) return marksMatrix[variant];
  }

  // Try case-insensitive match
  for (const [key, value] of Object.entries(marksMatrix)) {
    for (const variant of idVariants) {
      if (key.toLowerCase() === variant.toLowerCase()) return value;
    }
  }

  return null;
};

/**
 * Resolves all subject marks for a learner across all subjects.
 * Scans all targetKeys from munyaka_assessment_scores, filters by academicYear/term/grade/examType,
 * extracts the subject from each targetKey, normalizes it, and matches to canonical subjects.
 * Returns an object keyed by canonical subject name from SUBJECTS_BY_CATEGORY.
 */
const resolveLearnerAllSubjectMarks = (
  learner: Learner,
  subjects: string[],
  academicYear: string,
  term: string,
  grade: string,
  examType: string
): Record<string, { mid?: string; end?: string; avg?: string; rubric?: string }> => {
  // Build a lookup from normalized subject name -> canonical subject name
  const subjectLookup: Record<string, string> = {};
  subjects.forEach(s => {
    subjectLookup[normalizeSubjectName(s)] = s;
  });

  const resolved: Record<string, { mid?: string; end?: string; avg?: string; rubric?: string }> = {};

  try {
    // Collect all targetKeys from the master object (munyaka_assessment_scores)
    const targetKeys = new Set<string>();
    const masterStr = localStorage.getItem('munyaka_assessment_scores');
    if (masterStr) {
      const master = JSON.parse(masterStr);
      if (master && typeof master === 'object') {
        Object.keys(master).forEach(k => targetKeys.add(k));
      }
    }

    // Also scan localStorage for individual targetKey entries
    // Keys matching the pattern: ${academicYear}_${term}_${grade}_${subject}_${examType}
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key && key.includes('_') && !targetKeys.has(key)) {
        targetKeys.add(key);
      }
    }

    // Normalize the filter values for comparison
    const normAcademicYear = String(academicYear).trim();
    const normTerm = String(term).trim().toLowerCase();
    const normGrade = String(grade).trim().toLowerCase();
    const normExamType = normalizeExamType(examType);

    // Iterate over all targetKeys
    targetKeys.forEach(targetKey => {
      // Parse targetKey: ${academicYear}_${term}_${grade}_${subject}_${examType}
      const parts = targetKey.split('_');
      if (parts.length < 5) return; // Invalid format

      const [tkYear, tkTerm, tkGrade, ...rest] = parts;
      // The subject is everything between grade and examType
      // examType is the last part, subject is the rest joined by '_'
      const tkExamType = rest.pop() || '';
      const tkSubject = rest.join('_');

      // Filter by academicYear, term, grade, examType (flexible matching)
      if (String(tkYear).trim() !== normAcademicYear) return;
      if (String(tkTerm).trim().toLowerCase() !== normTerm) return;
      if (String(tkGrade).trim().toLowerCase() !== normGrade) return;
      if (normalizeExamType(tkExamType) !== normExamType) return;

      // Get the marks matrix for this targetKey (from master object or individual key)
      let marksMatrix: Record<string, Record<string, string>> | undefined;
      if (masterStr) {
        const master = JSON.parse(masterStr);
        if (master && typeof master === 'object' && master[targetKey]) {
          marksMatrix = master[targetKey] || {};
        }
      }
      if (!marksMatrix) {
        const directStr = localStorage.getItem(targetKey);
        if (directStr) {
          const direct = JSON.parse(directStr);
          if (direct && typeof direct === 'object') {
            marksMatrix = direct;
          }
        }
      }
      if (!marksMatrix) return;

      // Match subject to canonical subject
      const normalizedSubject = normalizeSubjectName(tkSubject);
      const canonicalSubject = subjectLookup[normalizedSubject];
      if (!canonicalSubject) return;

      // Get learner's marks from this targetKey's matrix
      const learnerMarks = findLearnerMarks(marksMatrix, learner);
      if (!learnerMarks) return;

      // The marks matrix for a subject targetKey can be structured in a few ways:
      // 1. { [studentId]: { [subject]: score } } or { [studentId]: { score: value } }
      // 2. { [studentId]: score } directly (if targetKey was subject-specific)
      // Let's inspect learnerMarks values:
      // If learnerMarks is a record where keys are subjects or score values.
      // Let's support both:
      // Case A: learnerMarks[tkSubject] or learnerMarks[canonicalSubject] or learnerMarks['score'] or learnerMarks['marks']
      // Case B: If learnerMarks has keys matching subjects or if learnerMarks itself is just a score or an object containing scores.
      
      // Let's check if learnerMarks has the subject as a key, or if canonicalSubject / tkSubject is a key in learnerMarks
      let scoreVal: any = undefined;
      if (learnerMarks[tkSubject] !== undefined) scoreVal = learnerMarks[tkSubject];
      else if (learnerMarks[canonicalSubject] !== undefined) scoreVal = learnerMarks[canonicalSubject];
      else if (learnerMarks['score'] !== undefined) scoreVal = learnerMarks['score'];
      else if (typeof learnerMarks === 'object' && Object.keys(learnerMarks).length === 1) {
        // Single key-value pair where key might be subject or score
        const val = Object.values(learnerMarks)[0];
        scoreVal = val;
      } else {
        // Search keys case-insensitively in learnerMarks
        for (const [k, v] of Object.entries(learnerMarks)) {
          if (normalizeSubjectName(k) === normalizedSubject || normalizeSubjectName(k) === normalizeSubjectName(canonicalSubject)) {
            scoreVal = v;
            break;
          }
        }
      }

      // If scoreVal is an object (e.g. { mid: 70, end: 55 } or { score: 70 })
      if (scoreVal !== undefined && scoreVal !== null) {
        if (!resolved[canonicalSubject]) resolved[canonicalSubject] = {};

        if (typeof scoreVal === 'object') {
          const m = scoreVal.mid ?? scoreVal.midTerm ?? scoreVal.opener;
          const e = scoreVal.end ?? scoreVal.endTerm ?? scoreVal.score ?? scoreVal.marks;
          if (m !== undefined && m !== '') resolved[canonicalSubject].mid = String(m);
          if (e !== undefined && e !== '') resolved[canonicalSubject].end = String(e);
          const avgVal = scoreVal.avg ?? scoreVal.average ?? e;
          if (avgVal !== undefined && avgVal !== '') resolved[canonicalSubject].avg = String(avgVal);
          if (scoreVal.rubric) resolved[canonicalSubject].rubric = String(scoreVal.rubric);
        } else {
          const scoreNum = Number(scoreVal);
          if (!isNaN(scoreNum)) {
            resolved[canonicalSubject].end = String(scoreNum);
            resolved[canonicalSubject].avg = String(scoreNum);
          }
        }
      }

      // Also check if learnerMarks has individual subject keys (in case marksMatrix was keyed by studentId -> { English: '70', Kiswahili: '55' })
      Object.entries(learnerMarks).forEach(([subKey, subVal]) => {
        const normSub = normalizeSubjectName(subKey);
        if (normSub === normalizedSubject || normSub === normalizeSubjectName(canonicalSubject)) {
          if (!resolved[canonicalSubject]) resolved[canonicalSubject] = {};
          if (subVal !== null && typeof subVal === 'object') {
            const m = (subVal as any).mid ?? (subVal as any).score;
            const e = (subVal as any).end ?? (subVal as any).score ?? (subVal as any).marks;
            if (m !== undefined && m !== '') resolved[canonicalSubject].mid = String(m);
            if (e !== undefined && e !== '') resolved[canonicalSubject].end = String(e);
            const avgVal = (subVal as any).avg ?? (subVal as any).average ?? e;
            if (avgVal !== undefined && avgVal !== '') resolved[canonicalSubject].avg = String(avgVal);
          } else {
            const num = Number(subVal);
            if (!isNaN(num)) {
              resolved[canonicalSubject].end = String(num);
              resolved[canonicalSubject].avg = String(num);
            }
          }
        }
      });
    });
  // Also check direct student marks stored inside student object or top-level assessment scores master object
  // If master object has student ID -> marks or assessmentNumber -> marks
  try {
    const masterStr = localStorage.getItem('munyaka_assessment_scores');
    if (masterStr) {
      const master = JSON.parse(masterStr);
      if (master && typeof master === 'object') {
        // Master might be structured as { [targetKey]: { [studentId]: { [subject]: score } } }
        // Or also check if master has student ID directly
        const idVariants = new Set<string>();
        if (learner.id) idVariants.add(String(learner.id));
        if (learner.admissionNumber) idVariants.add(String(learner.admissionNumber));
        if (learner.admissionNo) idVariants.add(String(learner.admissionNo));
        if (learner.assessmentNumber) idVariants.add(String(learner.assessmentNumber));
        if (learner.assessmentNo) idVariants.add(String(learner.assessmentNo));
        if (learner.fullName) idVariants.add(String(learner.fullName));
        if (learner.name) idVariants.add(String(learner.name));

        Object.entries(master).forEach(([tk, matrix]) => {
          if (!matrix || typeof matrix !== 'object') return;
          // Check if matrix has learner key
          for (const variant of idVariants) {
            const studentScores = (matrix as any)[variant] || (matrix as any)[variant.toLowerCase()];
            if (studentScores && typeof studentScores === 'object') {
              // Parse targetKey parts if matching academicYear/term/grade
              const parts = tk.split('_');
              if (parts.length >= 5) {
                const [tkYear, tkTerm, tkGrade, ...rest] = parts;
                const tkExam = normalizeExamType(rest.pop() || '');
                const tkSub = rest.join('_');
                const normAcademicYear = String(academicYear).trim();
                const normTerm = String(term).trim().toLowerCase();
                const normGrade = String(grade).trim().toLowerCase();
                const normExamType = normalizeExamType(examType);

                if (String(tkYear).trim() === normAcademicYear &&
                    String(tkTerm).trim().toLowerCase() === normTerm &&
                    String(tkGrade).trim().toLowerCase() === normGrade &&
                    tkExam === normExamType) {
                  const normalizedSubject = normalizeSubjectName(tkSub);
                  const canonicalSubject = subjectLookup[normalizedSubject];
                  if (canonicalSubject) {
                    if (!resolved[canonicalSubject]) resolved[canonicalSubject] = {};
                    const scoreVal = Object.values(studentScores)[0];
                    const num = Number(scoreVal);
                    if (!isNaN(num)) {
                      resolved[canonicalSubject].end = String(num);
                      resolved[canonicalSubject].avg = String(num);
                    }
                  }
                }
              }
            }
          }
        });
      }
    }
  } catch (e) {
    console.error('Error in secondary master scan:', e);
  }

  return resolved;
};

/**
 * Computes the CBC rubric level from a numeric score.
 * Default levels: EE (>=80), ME (>=65), AE (>=50), BE (<50).
 */
const getRubric = (score: number): string => {
  if (score >= 80) return 'EE';
  if (score >= 65) return 'ME';
  if (score >= 50) return 'AE';
  return 'BE';
};

const getCategory = (grade: string) => {
  const g = grade.toUpperCase();
  if (g.includes('PP') || g.includes('PLAYGROUP')) return 'PP';
  const num = parseInt(g.replace(/[^0-9]/g, '')) || 4;
  if (num <= 3) return 'Lower';
  if (num <= 6) return 'Upper';
  return 'Junior';
};

interface Learner {
  id?: string;
  name?: string;
  fullName?: string;
  admissionNumber?: string;
  admissionNo?: string;
  assessmentNumber?: string;
  assessmentNo?: string;
  grade?: string;
  stream?: string;
  marks?: Record<string, { mid?: number | string; end?: number | string; avg?: number | string; rubric?: string } | number>;
}

export default function ReportCards() {
  const [students, setStudents] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedGrade, setSelectedGrade] = useState('All');
  const [selectedStream, setSelectedStream] = useState('All');
  const [academicYear, setAcademicYear] = useState('2026');
  const [term, setTerm] = useState('Term 3');

  // Stored students from persistentStore
  const [allStudents, setAllStudents] = useState<Learner[]>([]);

  // Read grades & streams configuration (synchronous localStorage read + fallback)
  const gradesConfig = useMemo(() => {
    try {
      return readGradesAndStreams();
    } catch {
      return { grades: [], streams: [], gradeStreamMap: {} };
    }
  }, []);

  // Compute available grades from config and students
  const availableGrades = useMemo(() => {
    const gradeSet = new Set<string>();
    if (gradesConfig.grades && gradesConfig.grades.length > 0) {
      gradesConfig.grades.forEach((g: any) => {
        const name = typeof g === 'string' ? g : g.name;
        if (name) gradeSet.add(name);
      });
    }
    allStudents.forEach(s => {
      if (s.grade) gradeSet.add(s.grade);
    });
    const list = Array.from(gradeSet);
    return list.length > 0 ? list : FALLBACK_GRADES;
  }, [gradesConfig, allStudents]);

  // Compute available streams for the selected grade (plus "All")
  const availableStreams = useMemo(() => {
    let streams: string[] = [];
    if (selectedGrade === 'All') {
      if (gradesConfig.streams && gradesConfig.streams.length > 0) {
        streams = [...gradesConfig.streams];
      } else {
        const sSet = new Set<string>();
        allStudents.forEach(s => { if (s.stream) sSet.add(s.stream); });
        streams = Array.from(sSet);
      }
    } else {
      const gradeStreams = getStreamsForGrade(selectedGrade, gradesConfig);
      if (gradeStreams && gradeStreams.length > 0) {
        streams = gradeStreams;
      } else {
        const sSet = new Set<string>();
        allStudents.filter(s => s.grade === selectedGrade).forEach(s => {
          if (s.stream) sSet.add(s.stream);
        });
        streams = Array.from(sSet);
      }
    }
    return ['All', ...(streams.length > 0 ? streams : ['Green', 'Blue', 'Red'])];
  }, [selectedGrade, gradesConfig, allStudents]);

  // Auto-select first valid stream when grade changes so dropdown never gets stuck
  useEffect(() => {
    if (availableStreams.length > 0 && !availableStreams.includes(selectedStream)) {
      setSelectedStream('All');
    }
  }, [selectedGrade, availableStreams]);

  const [examTypesList, setExamTypesList] = useState<string[]>(() => {
    try {
      const stored = localStorage.getItem("munyaka_exam_types");
      if (stored) {
        const parsed = JSON.parse(stored);
        if (Array.isArray(parsed) && parsed.length > 0) {
          return parsed.map((et: any) => et.title || et.name || et.code || String(et));
        }
      }
    } catch (e) {
      console.error("Error loading munyaka_exam_types in ReportCards:", e);
    }
    return EXAM_TYPES;
  });

  // Subscribe to Firestore exam_types and localStorage updates
  useEffect(() => {
    let unsubscribe: (() => void) | undefined;
    try {
      const q = query(collection(db, "exam_types"), orderBy("createdAt", "desc"));
      unsubscribe = onSnapshot(q, (snapshot) => {
        const fetched: string[] = [];
        snapshot.forEach((docSnap) => {
          const data = docSnap.data();
          const title = data.title || data.name || data.code || docSnap.id;
          if (title && !fetched.includes(title)) {
            fetched.push(title);
          }
        });
        if (fetched.length > 0) {
          setExamTypesList(fetched);
          try {
            localStorage.setItem("munyaka_exam_types", JSON.stringify(fetched.map(t => ({ title: t, name: t }))));
          } catch {}
        }
      }, () => {});
    } catch {}

    const handleStorage = () => {
      try {
        const stored = localStorage.getItem("munyaka_exam_types");
        if (stored) {
          const parsed = JSON.parse(stored);
          if (Array.isArray(parsed) && parsed.length > 0) {
            const mapped = parsed.map((et: any) => et.title || et.name || et.code || String(et));
            setExamTypesList(mapped);
          }
        }
      } catch {}
    };
    window.addEventListener("storage", handleStorage);
    window.addEventListener("munyaka:data-changed", handleStorage);
    return () => {
      if (unsubscribe) unsubscribe();
      window.removeEventListener("storage", handleStorage);
      window.removeEventListener("munyaka:data-changed", handleStorage);
    };
  }, []);

  const [examType, setExamType] = useState<string>(() => examTypesList[0] || 'End Term Assessment');
  
  // Search & Selected Student State
  const [searchTerm, setSearchTerm] = useState('');
  const [showSuggestions, setShowSuggestions] = useState(false);
  const searchRef = useRef<HTMLDivElement>(null);

  const [selectedLearner, setSelectedLearner] = useState<Learner>({
    fullName: 'NICOLE WAITHIRA MUHORO',
    admissionNumber: 'ADM/2026/001',
    assessmentNumber: 'B004991382',
    grade: 'Grade 6',
    stream: 'Green'
  });

  // Remarks & Dates state
  const [teacherRemarks, setTeacherRemarks] = useState('Excellent performance and strong grasp of core concepts. Very disciplined learner. Maintain the same effort in the next term.');
  const [hoiRemarks, setHoiRemarks] = useState('A commendable term! Keep aiming higher.');
  const [closingDate, setClosingDate] = useState('2026-04-10');
  const [openingDate, setOpeningDate] = useState('2026-05-04');
  const [isExporting, setIsExporting] = useState(false);
  const [isExportingAll, setIsExportingAll] = useState(false);

  // Load students on mount using unified mergeStoredLearners
  useEffect(() => {
    const loadStudents = () => {
      try {
        const loaded = mergeStoredLearners();
        if (loaded && loaded.length > 0) {
          setAllStudents(loaded);
          const firstMatch = loaded.find(s => {
            const gMatch = !selectedGrade || String(s.grade || s.gradeLevel || '').toLowerCase().includes(selectedGrade.toLowerCase().replace('grade ', ''));
            return gMatch;
          }) || loaded[0];

          setSelectedLearner(firstMatch);
          if (firstMatch.grade || firstMatch.gradeLevel) setSelectedGrade(firstMatch.grade || firstMatch.gradeLevel);
          if (firstMatch.stream) setSelectedStream(firstMatch.stream);
        }
      } catch (err) {
        console.error("Failed to load students:", err);
      }
    };
    loadStudents();
    window.addEventListener('storage', loadStudents);
    window.addEventListener('munyaka_learners_updated', loadStudents);
    window.addEventListener('munyaka:data-changed', loadStudents);
    return () => {
      window.removeEventListener('storage', loadStudents);
      window.removeEventListener('munyaka_learners_updated', loadStudents);
      window.removeEventListener('munyaka:data-changed', loadStudents);
    };
  }, []);

  // Close suggestions on outside click
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (searchRef.current && !searchRef.current.contains(e.target as Node)) {
        setShowSuggestions(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  // Filter students strictly by Grade and Stream
  const filteredStudents = useMemo(() => {
    return allStudents.filter(s => {
      const studentGrade = String(s.grade || '').toLowerCase().trim();
      const targetGrade = selectedGrade.toLowerCase().trim();
      const gradeMatches = !selectedGrade || studentGrade.includes(targetGrade) || targetGrade.includes(studentGrade);

      const studentStream = String(s.stream || '').toLowerCase().trim();
      const targetStream = selectedStream.toLowerCase().trim();
      const streamMatches = selectedStream === 'All' || !selectedStream || studentStream.includes(targetStream) || targetStream.includes(studentStream);

      return gradeMatches && streamMatches;
    });
  }, [allStudents, selectedGrade, selectedStream]);

  // Search filtered suggestions within the grade/stream filtered list
  const searchFilteredStudents = useMemo(() => {
    if (!searchTerm.trim()) return filteredStudents.slice(0, 10);
    const termStr = searchTerm.toLowerCase().trim();
    return filteredStudents.filter(s => {
      const name = (s.fullName || s.name || '').toLowerCase();
      const adm = (s.admissionNumber || '').toLowerCase();
      const asm = (s.assessmentNumber || s.assessmentNo || '').toLowerCase();
      return name.includes(termStr) || adm.includes(termStr) || asm.includes(termStr);
    }).slice(0, 10);
  }, [filteredStudents, searchTerm]);

  // When Grade or Stream changes, verify if current active learner belongs to the new class
  useEffect(() => {
    if (filteredStudents.length > 0) {
      const isCurrentValid = filteredStudents.some(s => 
        (s.admissionNumber && s.admissionNumber === selectedLearner.admissionNumber) ||
        (s.fullName && s.fullName === selectedLearner.fullName) ||
        (s.id && s.id === selectedLearner.admissionNumber)
      );
      if (!isCurrentValid) {
        setSelectedLearner(filteredStudents[0]);
      }
    } else {
      setSelectedLearner({
        fullName: 'No student in this class',
        admissionNumber: 'N/A',
        assessmentNumber: 'N/A',
        grade: selectedGrade,
        stream: selectedStream,
        marks: {}
      });
    }
  }, [selectedGrade, selectedStream, filteredStudents]);

  const handleSelectLearner = (student: Learner) => {
    setSelectedLearner(student);
    setSearchTerm('');
    setShowSuggestions(false);
  };

  const formatDateDisplay = (dateStr: string) => {
    if (!dateStr) return '—';
    const parts = dateStr.split('-');
    if (parts.length === 3) {
      const [y, m, d] = parts;
      return `${d}/${m}/${y}`;
    }
    return dateStr;
  };

  const buildSingleReportHtml = (student: Learner, totalClassCount: number) => {
    const studentName = student.fullName || student.name || 'Learner';
    const admNo = student.admissionNumber || student.id || 'N/A';
    const asmNo = student.assessmentNumber || student.assessmentNo || 'N/A';
    const grade = student.grade || selectedGrade;
    const stream = student.stream || selectedStream;

    const cat = getCategory(grade);
    const subjects = SUBJECTS_BY_CATEGORY[cat] || SUBJECTS_BY_CATEGORY['Upper'];

    // Resolve marks for all subjects using the correct storage (munyaka_assessment_scores / targetKey)
    const resolvedMarks = resolveLearnerAllSubjectMarks(
      student,
      subjects,
      academicYear,
      term,
      grade,
      examType
    );

    const rowsHtml = subjects.map(subj => {
      const subjData = resolvedMarks[subj];
      let mid = '-';
      let end = '-';
      let avg = '-';
      let rubric = '-';

      if (subjData) {
        if (subjData.mid !== undefined && subjData.mid !== '') {
          mid = subjData.mid;
        }
        if (subjData.end !== undefined && subjData.end !== '') {
          end = subjData.end;
        }
        if (subjData.avg !== undefined && subjData.avg !== '') {
          avg = subjData.avg;
          const avgNum = Number(avg);
          if (!isNaN(avgNum)) {
            rubric = getRubric(avgNum);
          }
        } else if (subjData.end !== undefined && subjData.end !== '') {
          const endNum = Number(subjData.end);
          if (!isNaN(endNum)) {
            avg = subjData.end;
            rubric = getRubric(endNum);
          }
        }
        if (subjData.rubric) {
          rubric = subjData.rubric;
        }
      }

      return `
        <tr>
          <td>${subj}</td>
          <td style="text-align: center;">${mid}</td>
          <td style="text-align: center;">${end}</td>
          <td style="text-align: center;">${avg}</td>
          <td style="text-align: center; font-weight: bold;">${rubric}</td>
        </tr>
      `;
    }).join('');

    const formattedClosing = formatDateDisplay(closingDate);
    const formattedOpening = formatDateDisplay(openingDate);

    return `
      <div class="report-page" style="page-break-after: always; min-height: 95vh; display: flex; flex-direction: column; justify-content: space-between; padding-bottom: 30px;">
        <div>
          <div class="header" style="text-align: center; border-bottom: 3px solid #111; padding-bottom: 15px; margin-bottom: 25px;">
            <div style="font-size: 22px; font-weight: bold; text-transform: uppercase; margin-bottom: 4px;">Munyaka Primary and Junior School</div>
            <div style="font-size: 13px; margin-bottom: 2px;">P.O. BOX 5239-30100, ELDORET</div>
            <div style="font-size: 13px; font-style: italic; margin-bottom: 10px;">MOTTO: Knowledge is Power</div>
            <div style="font-size: 14px; font-weight: bold; text-transform: uppercase; background: #e2e8f0; padding: 6px; margin-top: 10px;">Competency Based Curriculum ${examType} — ${term}, ${academicYear}</div>
          </div>

          <table style="width: 100%; border-collapse: collapse; margin-bottom: 25px;">
            <tr>
              <td style="padding: 8px 12px; border: 1px solid #94a3b8; font-size: 13px; width: 50%;"><strong>Learner Name:</strong> ${studentName}</td>
              <td style="padding: 8px 12px; border: 1px solid #94a3b8; font-size: 13px; width: 50%;"><strong>Assessment No / Adm:</strong> ${asmNo} (${admNo})</td>
            </tr>
            <tr>
              <td style="padding: 8px 12px; border: 1px solid #94a3b8; font-size: 13px; width: 50%;"><strong>Grade / Stream:</strong> ${grade} — ${stream}</td>
              <td style="padding: 8px 12px; border: 1px solid #94a3b8; font-size: 13px; width: 50%;"><strong>Class Rank:</strong> 1 of ${totalClassCount}</td>
            </tr>
          </table>

          <table style="width: 100%; border-collapse: collapse; margin-bottom: 25px;">
            <thead>
              <tr>
                <th style="border: 1px solid #94a3b8; padding: 8px 12px; text-align: left; font-size: 13px; background-color: #f1f5f9;">Subject / Learning Area</th>
                <th style="border: 1px solid #94a3b8; padding: 8px 12px; text-align: center; font-size: 13px; background-color: #f1f5f9;">Mid Term</th>
                <th style="border: 1px solid #94a3b8; padding: 8px 12px; text-align: center; font-size: 13px; background-color: #f1f5f9;">End Term</th>
                <th style="border: 1px solid #94a3b8; padding: 8px 12px; text-align: center; font-size: 13px; background-color: #f1f5f9;">Average</th>
                <th style="border: 1px solid #94a3b8; padding: 8px 12px; text-align: center; font-size: 13px; background-color: #f1f5f9;">Rubric</th>
              </tr>
            </thead>
            <tbody>
              ${rowsHtml}
            </tbody>
          </table>

          <div style="border: 1px solid #94a3b8; padding: 12px; margin-bottom: 20px; font-size: 13px; background: #f8fafc;">
            <div style="font-weight: bold; margin-bottom: 4px; color: #1e3a8a;">Class Teacher Remarks:</div>
            <div>${teacherRemarks}</div>
          </div>

          <div style="border: 1px solid #94a3b8; padding: 12px; margin-bottom: 20px; font-size: 13px; background: #f8fafc;">
            <div style="font-weight: bold; margin-bottom: 4px; color: #1e3a8a;">Head Teacher Remarks:</div>
            <div>${hoiRemarks}</div>
          </div>

          <div style="background: #f1f5f9; border: 1px solid #cbd5e1; padding: 10px 14px; margin-bottom: 25px; font-size: 13px; font-weight: bold; text-align: center;">
            Term Closing Date: ${formattedClosing} &nbsp;&nbsp;|&nbsp;&nbsp; Term Opening Date: ${formattedOpening}
          </div>
        </div>

        <div>
          <div style="display: flex; justify-content: space-between; font-weight: bold; font-size: 13px; margin-top: 35px;">
            <div>Class Teacher Sign: .......................................</div>
            <div>Headteacher Sign & Stamp: .......................................</div>
          </div>

          <div style="font-size: 12px; text-align: center; color: #555; margin-top: 25px; border-top: 1px solid #cbd5e1; padding-top: 10px;">
            System Powered by Jamlyan Analytics — Munyaka Primary and Junior School
          </div>
        </div>
      </div>
    `;
  };

  const buildReportHtml = () => {
    return `
      <!DOCTYPE html>
      <html>
        <head>
          <meta charset="utf-8">
          <title>CBC Report Card - ${selectedLearner.fullName || selectedLearner.name || 'Learner'}</title>
          <style>
            body { font-family: Arial, sans-serif; padding: 30px; color: #111; max-width: 800px; margin: auto; line-height: 1.5; background: #fff; }
          </style>
        </head>
        <body>
          ${buildSingleReportHtml(selectedLearner, filteredStudents.length)}
        </body>
      </html>
    `;
  };

  const handleDownloadReport = () => {
    setIsExporting(true);
    try {
      const studentName = selectedLearner.fullName || selectedLearner.name || 'Learner';
      const htmlContent = buildReportHtml();

      const blob = new Blob([htmlContent], { type: 'text/html;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `CBC_Report_${studentName.replace(/\s+/g, '_')}_${academicYear}.html`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);

      setIsExporting(false);
      showSuccess("Report card file downloaded successfully.");
    } catch (err) {
      setIsExporting(false);
      showError("Failed to download report card file.");
    }
  };

  const handleDownloadAll = () => {
    if (filteredStudents.length === 0) {
      showError(`No learners found in ${selectedGrade} ${selectedStream === 'All' ? '' : selectedStream}.`);
      return;
    }
    setIsExportingAll(true);
    try {
      const pagesHtml = filteredStudents.map(student => buildSingleReportHtml(student, filteredStudents.length)).join('');
      const fullHtml = `
        <!DOCTYPE html>
        <html>
          <head>
            <meta charset="utf-8">
            <title>CBC Report Cards - ${selectedGrade} ${selectedStream} (${academicYear})</title>
            <style>
              body { font-family: Arial, sans-serif; padding: 30px; color: #111; max-width: 800px; margin: auto; line-height: 1.5; background: #fff; }
            </style>
          </head>
          <body>
            ${pagesHtml}
          </body>
        </html>
      `;

      const blob = new Blob([fullHtml], { type: 'text/html;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `CBC_Reports_${selectedGrade.replace(/\s+/g, '_')}_${selectedStream}_${academicYear}.html`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);

      setIsExportingAll(false);
      showSuccess(`Successfully compiled and downloaded report cards for all ${filteredStudents.length} learners in ${selectedGrade}!`);
    } catch (err) {
      setIsExportingAll(false);
      showError("Failed to generate bulk report cards.");
    }
  };

  return (
    <div className="p-4 md:p-6 max-w-7xl mx-auto space-y-6">
      <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4 bg-white p-6 rounded-2xl shadow-sm border border-slate-200">
        <div>
          <h2 className="text-2xl font-black text-slate-900 tracking-tight">CBC Report Card Generator</h2>
          <p className="text-sm text-slate-600 mt-0.5">Filter learners by grade & stream, customize remarks and term dates, and download single or bulk report cards.</p>
        </div>
        <div className="flex flex-wrap gap-3">
          <button 
            onClick={handleDownloadReport}
            disabled={isExporting}
            className="bg-[#112A56] hover:bg-[#0d1f42] text-[#CCFF00] font-bold px-5 py-3 rounded-xl shadow-md transition flex items-center justify-center gap-2 text-sm disabled:opacity-50"
          >
            <Download className="h-4 w-4" /> {isExporting ? 'Downloading...' : 'Download Current Report'}
          </button>
          <button 
            onClick={handleDownloadAll}
            disabled={isExportingAll || filteredStudents.length === 0}
            className="bg-emerald-600 hover:bg-emerald-700 text-white font-bold px-5 py-3 rounded-xl shadow-md transition flex items-center justify-center gap-2 text-sm disabled:opacity-50"
          >
            <Layers className="h-4 w-4" /> {isExportingAll ? 'Compiling All...' : `Download All for ${selectedGrade} (${filteredStudents.length})`}
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left Column: Controls & Search */}
        <div className="lg:col-span-5 bg-white p-6 rounded-2xl shadow-sm border border-slate-200 space-y-5">
          <h3 className="font-bold text-slate-800 text-base flex items-center gap-2">
            <Calendar className="h-4 w-4 text-blue-600" /> Exam & Academic Period
          </h3>

          <div className="grid grid-cols-3 gap-2">
            <div>
              <label className="block text-[11px] font-semibold uppercase text-slate-500 mb-1">Year</label>
              <select 
                value={academicYear} 
                onChange={(e) => setAcademicYear(e.target.value)} 
                className="w-full p-2 border rounded-xl bg-white text-slate-800 font-medium text-xs outline-none focus:ring-2 focus:ring-blue-500"
              >
                {ACADEMIC_YEARS.map(y => (
                  <option key={y} value={y}>{y}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[11px] font-semibold uppercase text-slate-500 mb-1">Term</label>
              <select 
                value={term} 
                onChange={(e) => setTerm(e.target.value)} 
                className="w-full p-2 border rounded-xl bg-white text-slate-800 font-medium text-xs outline-none focus:ring-2 focus:ring-blue-500"
              >
                {TERMS.map(t => (
                  <option key={t} value={t}>{t}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[11px] font-semibold uppercase text-slate-500 mb-1">Exam Type</label>
              <select 
                value={examType} 
                onChange={(e) => setExamType(e.target.value)} 
                className="w-full p-2 border rounded-xl bg-white text-slate-800 font-medium text-xs outline-none focus:ring-2 focus:ring-blue-500"
              >
                {examTypesList.map(et => (
                  <option key={et} value={et}>{et}</option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3 pt-1">
            <div>
              <label className="block text-xs font-semibold uppercase text-slate-500 mb-1">Grade</label>
              <select
                value={selectedGrade}
                onChange={(e) => setSelectedGrade(e.target.value)}
                className="w-full p-2.5 border rounded-xl bg-white text-slate-800 font-medium text-sm outline-none focus:ring-2 focus:ring-blue-500"
              >
                <option value="All">All Grades</option>
                {availableGrades.map(g => (
                  <option key={g} value={g}>{g}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold uppercase text-slate-500 mb-1">Stream</label>
              <select
                value={selectedStream}
                onChange={(e) => setSelectedStream(e.target.value)}
                className="w-full p-2.5 border rounded-xl bg-white text-slate-800 font-medium text-sm outline-none focus:ring-2 focus:ring-blue-500"
              >
                {availableStreams.map(s => (
                  <option key={s} value={s}>{s === 'All' ? 'All Streams' : s}</option>
                ))}
              </select>
            </div>
          </div>
          
          {/* Live Learner Search Box (Restricted to selected Grade & Stream) */}
          <div className="relative" ref={searchRef}>
            <div className="flex items-center justify-between mb-1">
              <label className="text-xs font-semibold uppercase text-slate-500">
                Search Learner in {selectedGrade} ({filteredStudents.length} available)
              </label>
            </div>
            <div className="relative">
              <Search className="absolute left-3 top-3 h-4 w-4 text-slate-400" />
              <input 
                type="text"
                value={searchTerm}
                onChange={(e) => {
                  setSearchTerm(e.target.value);
                  setShowSuggestions(true);
                }}
                onFocus={() => setShowSuggestions(true)}
                placeholder="Type name or admission number..."
                className="w-full pl-9 pr-4 py-2.5 border rounded-xl text-slate-800 text-sm font-medium focus:ring-2 focus:ring-blue-500 outline-none"
              />
            </div>

            {showSuggestions && (
              <div className="absolute z-50 left-0 right-0 mt-1 bg-white border border-slate-200 rounded-xl shadow-xl max-h-60 overflow-y-auto">
                {searchFilteredStudents.length > 0 ? (
                  searchFilteredStudents.map((student, idx) => {
                    const name = student.fullName || student.name || 'Unnamed Learner';
                    const adm = student.admissionNumber || student.id || 'N/A';
                    const asm = student.assessmentNumber || student.assessmentNo || 'N/A';
                    return (
                      <div
                        key={student.id || idx}
                        onClick={() => handleSelectLearner(student)}
                        className="px-4 py-2.5 hover:bg-slate-50 cursor-pointer border-b border-slate-100 last:border-b-0 flex items-center justify-between transition"
                      >
                        <div>
                          <div className="font-semibold text-slate-800 text-sm">{name}</div>
                          <div className="text-xs text-slate-500">Adm: {adm} | Assessment: {asm}</div>
                        </div>
                        <span className="text-xs px-2 py-0.5 bg-blue-50 text-blue-700 rounded-md font-semibold">
                          {student.stream || selectedStream}
                        </span>
                      </div>
                    );
                  })
                ) : (
                  <div className="px-4 py-3 text-xs text-slate-500 text-center">
                    No matching learners found in {selectedGrade}.
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 space-y-1">
            <div className="text-xs font-bold uppercase tracking-wider text-blue-600 flex items-center gap-1.5">
              <UserCheck className="h-3.5 w-3.5" /> Active Learner
            </div>
            <div className="font-bold text-slate-900 text-base">{selectedLearner.fullName || selectedLearner.name || '—'}</div>
            <div className="text-xs text-slate-600">
              Adm: <span className="font-medium">{selectedLearner.admissionNumber || selectedLearner.id || 'N/A'}</span> | 
              Grade: <span className="font-medium">{selectedLearner.grade || selectedGrade} {selectedLearner.stream || selectedStream}</span>
            </div>
          </div>

          {/* Remarks & Dates Customization */}
          <div className="space-y-4 pt-2 border-t border-slate-200">
            <h4 className="font-bold text-slate-800 text-sm flex items-center gap-2">
              <MessageSquare className="h-4 w-4 text-blue-600" /> Remarks & Term Calendar
            </h4>

            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">Class Teacher Remarks</label>
              <textarea 
                value={teacherRemarks}
                onChange={(e) => setTeacherRemarks(e.target.value)}
                rows={2}
                className="w-full p-2.5 border rounded-xl text-sm text-slate-800 outline-none focus:ring-2 focus:ring-blue-500 resize-none"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">Head Teacher Remarks</label>
              <textarea 
                value={hoiRemarks}
                onChange={(e) => setHoiRemarks(e.target.value)}
                rows={2}
                className="w-full p-2.5 border rounded-xl text-sm text-slate-800 outline-none focus:ring-2 focus:ring-blue-500 resize-none"
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">Closing Date</label>
                <input 
                  type="date"
                  value={closingDate}
                  onChange={(e) => setClosingDate(e.target.value)}
                  className="w-full p-2 border rounded-xl text-xs text-slate-800 font-medium"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">Opening Date</label>
                <input 
                  type="date"
                  value={openingDate}
                  onChange={(e) => setOpeningDate(e.target.value)}
                  className="w-full p-2 border rounded-xl text-xs text-slate-800 font-medium"
                />
              </div>
            </div>
          </div>
        </div>

        {/* Right Column: Live Preview Window */}
        <div className="lg:col-span-7 bg-white p-6 rounded-2xl shadow-sm border border-slate-200 space-y-4">
          <div className="flex items-center justify-between pb-2 border-b border-slate-100">
            <h3 className="font-bold text-slate-800 text-base flex items-center gap-2">
              <Eye className="h-4 w-4 text-blue-600" /> Live Report Card Preview
            </h3>
            <span className="text-xs px-2.5 py-1 bg-emerald-50 text-emerald-700 rounded-full font-semibold">
              Live Updates Enabled
            </span>
          </div>

          {/* Preview Container / Iframe */}
          <div className="border border-slate-300 rounded-xl overflow-hidden bg-slate-100 shadow-inner p-4 min-h-[650px] flex items-center justify-center">
            <iframe 
              srcDoc={buildReportHtml()}
              title="Report Card Preview"
              className="w-full h-[620px] bg-white rounded-lg shadow-md border border-slate-300"
            />
          </div>
        </div>
      </div>
    </div>
  );
}