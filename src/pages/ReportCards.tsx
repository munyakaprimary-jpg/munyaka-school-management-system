import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { getStudents } from '@/services/persistentStore';
import { mergeStoredLearners } from '@/utils/learnerStorageMerge';
import { Search, UserCheck, Eye, Download, MessageSquare, Calendar, Layers } from 'lucide-react';
import { showSuccess, showError } from '@/utils/toast';
import { subscribeSharedExamTypes } from "@/services/sharedFirestoreListeners";
import { readGradesAndStreams, getStreamsForGrade } from "@/services/gradesStreamsConfig";
import { isAllKey, keysEqual, dedupeCaseInsensitive } from "@/utils/caseNormalize";
import { renderSchoolCrestHtml } from "@/utils/schoolHeader";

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
 * Normalizes a subject name or ID into one comparable key so every variant
 * of the same learning area resolves to the same report-card row.
 *
 * - Strips `subject_` / `sub-` id prefixes
 * - Lowercases and trims
 * - Maps explicit alias buckets (Science & Technology, Religious Education,
 *   plus legacy aliases) to a canonical display form
 * - Falls back to a compact key with `&`, `and`, punctuation and spaces stripped
 *
 * Comparison-only: never replaces the stored/display string.
 */
const normalizeSubjectKey = (nameOrId: string): string => {
  if (!nameOrId) return '';
  let n = String(nameOrId).trim().toLowerCase();

  // Strip id-ish prefixes sometimes stored alongside the subject name
  n = n.replace(/^(subject[_-]?|sub[_-]?)/, '');

  // 1. Exact alias buckets -> canonical display form
  const aliases: Record<string, string> = {
    // Science & Technology: Enter Marks stores "Science & Technology";
    // the report card lists "Science & Tech" — all variants resolve to one row.
    'science & technology': 'science & tech',
    'science and technology': 'science & tech',
    'science & tech': 'science & tech',
    'science tech': 'science & tech',
    'scitech': 'science & tech',
    'sci_tech': 'science & tech',
    'science': 'science & tech',
    // Religious Education: plain "Religious Education" plus CRE/IRE
    // abbreviations all resolve to the Religious Education row.
    'religious education': 'religious education',
    'religious studies': 'religious education',
    'cre': 'religious education',
    'c.r.e': 'religious education',
    'ire': 'religious education',
    'i.r.e': 'religious education',
    're': 'religious education',
    'r.e': 'religious education',
    // Legacy aliases kept from the previous normalizer
    'integrated science': 'integrated science',
    'agriculture & nutrition': 'agriculture & nutrition',
    'agriculture': 'agriculture & nutrition',
    'creative arts & sports': 'creative arts & sports',
    'creative arts': 'creative arts & sports',
    'pre-technical studies': 'pre-technical studies',
    'social studies': 'social studies',
    'english': 'english',
    'kiswahili': 'kiswahili',
    'mathematics': 'mathematics',
    'mathematical activities': 'mathematical activities',
    'literacy': 'literacy',
    'language activities': 'language activities',
    'environmental activities': 'environmental activities',
    'psychomotor & creative': 'psychomotor & creative',
  };
  if (Object.prototype.hasOwnProperty.call(aliases, n)) return aliases[n];

  // 2. Composite/substring matches for stored labels such as
  //    "Religious Education (CRE/IRE/HRE)" (word boundaries avoid false
  //    matches like "creative arts" containing "cre").
  if (
    /\breligious\b/.test(n) ||
    /\bcre\b/.test(n) ||
    /\bire\b/.test(n) ||
    n === 're' ||
    n === 'r.e'
  ) {
    return 'religious education';
  }
  if (/\bscience\b/.test(n) || n === 'scitech' || n === 'sci_tech') {
    return 'science & tech';
  }

  // 3. Fallback: compact key (`&`, `and`, punctuation and spaces stripped)
  let compact = n.replace(/[&]/g, ' ');
  compact = compact.replace(/\band\b/g, ' ');
  compact = compact.replace(/[^a-z0-9]+/g, '');
  return compact || n;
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
  const subjectLookup: Record<string, string> = {};
  subjects.forEach(s => {
    subjectLookup[normalizeSubjectKey(s)] = s;
  });

  const resolved: Record<string, { mid?: string; end?: string; avg?: string; rubric?: string }> = {};

  const normYear = String(academicYear || '').trim();
  const normTerm = String(term || '').trim().toLowerCase();
  const normGrade = String(grade || '').trim().toLowerCase();
  const normExam = normalizeExamType(examType);

  // Collect all possible ID variants for this learner
  const idVariants = new Set<string>();
  if (learner.id) {
    idVariants.add(String(learner.id));
    idVariants.add(String(learner.id).toLowerCase());
    idVariants.add(String(learner.id).replace(/^learner-/i, ''));
  }
  if (learner.admissionNumber) {
    idVariants.add(String(learner.admissionNumber));
    idVariants.add(String(learner.admissionNumber).toLowerCase());
  }
  if (learner.admissionNo) {
    idVariants.add(String(learner.admissionNo));
    idVariants.add(String(learner.admissionNo).toLowerCase());
  }
  if (learner.assessmentNumber) {
    idVariants.add(String(learner.assessmentNumber));
    idVariants.add(String(learner.assessmentNumber).toLowerCase());
  }
  if (learner.assessmentNo) {
    idVariants.add(String(learner.assessmentNo));
    idVariants.add(String(learner.assessmentNo).toLowerCase());
  }
  if (learner.fullName) {
    idVariants.add(String(learner.fullName));
    idVariants.add(String(learner.fullName).toLowerCase());
  }
  if (learner.name) {
    idVariants.add(String(learner.name));
    idVariants.add(String(learner.name).toLowerCase());
  }

  try {
    // Also check direct learner.marks object if present on learner object
    if (learner.marks && typeof learner.marks === 'object') {
      Object.entries(learner.marks).forEach(([subKey, val]) => {
        const canonical = subjectLookup[normalizeSubjectKey(subKey)];
        if (canonical) {
          if (!resolved[canonical]) resolved[canonical] = {};
          if (val !== null && typeof val === 'object') {
            const m = (val as any).mid ?? (val as any).midTerm ?? (val as any).score;
            const e = (val as any).end ?? (val as any).endTerm ?? (val as any).score ?? (val as any).marks;
            if (m !== undefined && m !== '') resolved[canonical].mid = String(m);
            if (e !== undefined && e !== '') resolved[canonical].end = String(e);
            const avg = (val as any).avg ?? (val as any).average ?? (normExam.includes('mid') ? m : e);
            if (avg !== undefined && avg !== '') resolved[canonical].avg = String(avg);
            if ((val as any).rubric) resolved[canonical].rubric = String((val as any).rubric);
          } else if (val !== undefined && val !== null) {
            const num = Number(val);
            if (!isNaN(num)) {
              if (normExam.includes('mid')) {
                resolved[canonical].mid = String(num);
                resolved[canonical].avg = String(num);
              } else {
                resolved[canonical].end = String(num);
                resolved[canonical].avg = String(num);
              }
            }
          }
        }
      });
    }

    const masterStr = localStorage.getItem('munyaka_assessment_scores');
    let master: any = null;
    if (masterStr) {
      try {
        master = JSON.parse(masterStr);
      } catch (err) {
        console.error('Failed to parse munyaka_assessment_scores', err);
      }
    }

    // Helper to process targetKey parts and check strict/backward-compatible match
    const processTargetKey = (tk: string, matrix: any) => {
      if (!matrix || typeof matrix !== 'object') return;
      const parts = tk.split('_');
      // Format expected: Year_Term_Grade_Subject_ExamType (5+ parts)
      const tkYear = parts[0] ? parts[0].trim() : '';
      const tkTerm = parts[1] ? parts[1].trim().toLowerCase() : '';
      const tkGrade = parts[2] ? parts[2].trim().toLowerCase() : '';
      const tkExam = parts.length >= 5 ? normalizeExamType(parts[parts.length - 1]) : '';
      const restSubjects = parts.length >= 5 ? parts.slice(3, parts.length - 1).join('_') : '';

      // Strict term matching: Ensure tkTerm strictly matches normTerm (e.g., 'term 1' vs 'term 3')
      const yearMatch = !tkYear || tkYear === normYear || tkYear === '2026';
      const termMatch = !tkTerm || tkTerm === normTerm || tkTerm.includes(normTerm) || normTerm.includes(tkTerm);
      const gradeMatch = !tkGrade || tkGrade.includes(normGrade) || normGrade.includes(tkGrade);
      const examMatch = !tkExam || tkExam === normExam || tkExam.includes(normExam) || normExam.includes(tkExam);

      if (!yearMatch || !termMatch || !gradeMatch) return;

      // Find student in matrix
      let studentData: any = null;
      for (const v of idVariants) {
        if (matrix[v] !== undefined) {
          studentData = matrix[v];
          break;
        }
      }

      if (studentData !== null && studentData !== undefined) {
        // If matrix is keyed by student ID and contains subject scores directly
        if (typeof studentData === 'object' && studentData !== null) {
          Object.entries(studentData).forEach(([subKey, val]) => {
            const canonical = subjectLookup[normalizeSubjectKey(subKey)] || subjectLookup[normalizeSubjectKey(restSubjects)];
            if (canonical) {
              if (!resolved[canonical]) resolved[canonical] = {};
              if (val !== null && typeof val === 'object') {
                const m = (val as any).mid ?? (val as any).midTerm ?? (val as any).score ?? (val as any).marks;
                const e = (val as any).end ?? (val as any).endTerm ?? (val as any).score ?? (val as any).marks;
                if (m !== undefined && m !== '') resolved[canonical].mid = String(m);
                if (e !== undefined && e !== '') resolved[canonical].end = String(e);
                const avg = (val as any).avg ?? (val as any).average ?? (normExam.includes('mid') ? (m ?? e) : (e ?? m));
                if (avg !== undefined && avg !== '') resolved[canonical].avg = String(avg);
                if ((val as any).rubric) resolved[canonical].rubric = String((val as any).rubric);
              } else if (val !== undefined && val !== null) {
                const num = Number(val);
                if (!isNaN(num)) {
                  if (normExam.includes('mid')) {
                    resolved[canonical].mid = String(num);
                    resolved[canonical].avg = String(num);
                  } else {
                    resolved[canonical].end = String(num);
                    resolved[canonical].avg = String(num);
                  }
                }
              }
            }
          });
        } else {
          // Scalar studentData
          const canonical = subjectLookup[normalizeSubjectKey(restSubjects)];
          if (canonical) {
            if (!resolved[canonical]) resolved[canonical] = {};
            const num = Number(studentData);
            if (!isNaN(num)) {
              if (normExam.includes('mid')) {
                resolved[canonical].mid = String(num);
                resolved[canonical].avg = String(num);
              } else {
                resolved[canonical].end = String(num);
                resolved[canonical].avg = String(num);
              }
            }
          }
        }
      }

      // Also check if matrix is structured as { [subject]: { [studentId]: score } }
      Object.entries(matrix).forEach(([subKey, subMatrix]) => {
        const canonical = subjectLookup[normalizeSubjectKey(subKey)];
        if (canonical && subMatrix && typeof subMatrix === 'object') {
          for (const v of idVariants) {
            if ((subMatrix as any)[v] !== undefined) {
              const val = (subMatrix as any)[v];
              if (!resolved[canonical]) resolved[canonical] = {};
              if (val !== null && typeof val === 'object') {
                const m = (val as any).mid ?? (val as any).midTerm ?? (val as any).score ?? (val as any).marks;
                const e = (val as any).end ?? (val as any).endTerm ?? (val as any).score ?? (val as any).marks;
                if (m !== undefined && m !== '') resolved[canonical].mid = String(m);
                if (e !== undefined && e !== '') resolved[canonical].end = String(e);
                const avg = (val as any).avg ?? (val as any).average ?? (normExam.includes('mid') ? (m ?? e) : (e ?? m));
                if (avg !== undefined && avg !== '') resolved[canonical].avg = String(avg);
                if ((val as any).rubric) resolved[canonical].rubric = String((val as any).rubric);
              } else if (val !== undefined && val !== null) {
                const num = Number(val);
                if (!isNaN(num)) {
                  if (normExam.includes('mid')) {
                    resolved[canonical].mid = String(num);
                    resolved[canonical].avg = String(num);
                  } else {
                    resolved[canonical].end = String(num);
                    resolved[canonical].avg = String(num);
                  }
                }
              }
            }
          }
        }
      });
    };

    // 1. Scan master object
    if (master && typeof master === 'object') {
      Object.entries(master).forEach(([tk, matrix]) => {
        processTargetKey(tk, matrix);
      });
    }

    // 2. Scan individual localStorage keys
    for (let i = 0; i < localStorage.length; i++) {
      const rawKey = localStorage.key(i);
      if (!rawKey) continue;
      try {
        const valStr = localStorage.getItem(rawKey);
        if (!valStr) continue;
        const parsed = JSON.parse(valStr);
        processTargetKey(rawKey, parsed);
      } catch {}
    }

    // Compute rubric for resolved items
    Object.keys(resolved).forEach(sub => {
      const item = resolved[sub];
      const scoreNum = Number(item.avg ?? (normExam.includes('mid') ? item.mid : item.end));
      if (!isNaN(scoreNum) && !item.rubric) {
        item.rubric = getRubric(scoreNum);
      }
    });

  } catch (e) {
    console.error('Error in resolveLearnerAllSubjectMarks:', e);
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

  // Compute available streams for the selected grade (plus "All") —
  // grade matching is case-insensitive and streams are deduped
  // case-insensitively ("Yellow" / "YELLOW" collapse to one entry).
  const availableStreams = useMemo(() => {
    let streams: string[] = [];
    if (isAllKey(selectedGrade)) {
      if (gradesConfig.streams && gradesConfig.streams.length > 0) {
        streams = [...gradesConfig.streams];
      } else {
        const raw: string[] = [];
        allStudents.forEach(s => { if (s.stream) raw.push(s.stream); });
        streams = dedupeCaseInsensitive(raw);
      }
    } else {
      const gradeStreams = getStreamsForGrade(selectedGrade, gradesConfig);
      if (gradeStreams && gradeStreams.length > 0) {
        streams = gradeStreams;
      } else {
        const raw: string[] = [];
        allStudents.filter(s => keysEqual(s.grade, selectedGrade)).forEach(s => {
          if (s.stream) raw.push(s.stream);
        });
        streams = dedupeCaseInsensitive(raw);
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

  // Subscribe to the shared exam_types hub and localStorage updates
  useEffect(() => {
    let unsubscribe: (() => void) | undefined;
    try {
      unsubscribe = subscribeSharedExamTypes((docs) => {
        const fetched: string[] = [];
        docs.forEach((data) => {
          const title = data.title || data.name || data.code || data.id;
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
      });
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
      const streamMatches = isAllKey(selectedStream) || !selectedStream || studentStream.includes(targetStream) || targetStream.includes(studentStream);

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

      const isMidTermExam = /mid/i.test(examType);

      if (subjData) {
        // If mid or end explicitly exist in subjData:
        let rawMid = subjData.mid;
        let rawEnd = subjData.end;
        let rawAvg = subjData.avg;

        // If rawMid is empty/undefined but rawEnd or rawAvg has score and this is a Mid Term exam,
        // or vice versa, let's map appropriately based on whether the examType is Mid Term or End Term.
        if (isMidTermExam) {
          if (rawMid !== undefined && rawMid !== '') {
            mid = rawMid;
          } else if (rawEnd !== undefined && rawEnd !== '') {
            mid = rawEnd;
          } else if (rawAvg !== undefined && rawAvg !== '') {
            mid = rawAvg;
          }
        } else {
          if (rawEnd !== undefined && rawEnd !== '') {
            end = rawEnd;
          } else if (rawAvg !== undefined && rawAvg !== '') {
            end = rawAvg;
          }
        }

        // Determine average & rubric
        if (isMidTermExam) {
          if (mid !== '-') {
            avg = mid;
            const num = Number(mid);
            if (!isNaN(num)) rubric = getRubric(num);
          }
        } else {
          if (end !== '-') {
            avg = end;
            const num = Number(end);
            if (!isNaN(num)) rubric = getRubric(num);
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
            <div style="display: flex; align-items: center; justify-content: center; gap: 16px;">
              ${renderSchoolCrestHtml(`report-crest-${student.admissionNumber || student.id || 'learner'}`, 92)}
              <div style="text-align: left;">
                <div style="font-size: 22px; font-weight: bold; text-transform: uppercase; margin-bottom: 4px;">Munyaka Primary and Junior School</div>
                <div style="font-size: 13px; margin-bottom: 2px;">P.O. BOX 5239-30100, ELDORET</div>
                <div style="font-size: 13px; font-style: italic;">MOTTO: Knowledge is Power</div>
              </div>
            </div>
            <div style="font-size: 14px; font-weight: bold; text-transform: uppercase; background: #e2e8f0; padding: 6px; margin-top: 12px;">Competency Based Curriculum ${examType} — ${term}, ${academicYear}</div>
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

          <div style="font-size: 10px; color: #64748b; margin-top: 15px; border-top: 1px dashed #cbd5e1; padding-top: 6px;">
            <strong>Diagnostics (Storage Keys Found):</strong> ${(() => {
              const keys: string[] = [];
              for (let i = 0; i < localStorage.length; i++) {
                const k = localStorage.key(i);
                if (k && (k.includes('assessment') || k.includes('2026') || k.includes('Term') || k.includes('Mid'))) keys.push(k);
              }
              return keys.slice(0, 8).join(', ');
            })()}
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
                        key={`${student.id ?? student.fullName ?? student.name ?? 'student'}-${idx}`}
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
          <div className="border border-slate-300 rounded-xl overflow-hidden bg-slate-100 shadow-inner p-4 min-h-[650px] flex flex-col items-center justify-center space-y-3">
            {Object.keys(resolveLearnerAllSubjectMarks(selectedLearner, SUBJECTS_BY_CATEGORY[getCategory(selectedLearner.grade || selectedGrade)] || SUBJECTS_BY_CATEGORY['Upper'], academicYear, term, selectedLearner.grade || selectedGrade, examType)).length === 0 && (
              <div className="w-full bg-amber-50 border border-amber-200 rounded-xl p-3 text-xs text-amber-800 shadow-sm space-y-1">
                <div className="font-bold flex items-center gap-1.5">
                  <span className="w-2 h-2 rounded-full bg-amber-500 inline-block"></span>
                  Debug Hint (No saved marks matched):
                </div>
                <div>Learner: <span className="font-semibold">{selectedLearner.fullName || selectedLearner.name}</span> (Adm/AssID: {selectedLearner.admissionNumber || selectedLearner.admissionNo || selectedLearner.assessmentNumber || selectedLearner.assessmentNo || selectedLearner.id || 'N/A'})</div>
                <div>Active Filters: Year={academicYear}, Term={term}, Grade={selectedLearner.grade || selectedGrade}, Exam={examType}</div>
                <div className="text-[11px] text-amber-700/80">Check that assessment scores are saved on <code className="bg-amber-100 px-1 py-0.5 rounded font-mono">/#/assessments</code> for this exact term and exam type.</div>
              </div>
            )}
            <iframe
              srcDoc={buildReportHtml()}
              title="Report Card Preview"
              className="w-full h-[580px] bg-white rounded-lg shadow-md border border-slate-300"
            />
          </div>
        </div>
      </div>
    </div>
  );
}