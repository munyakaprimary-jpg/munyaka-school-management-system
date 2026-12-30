import React, { useState, useMemo, useEffect, useRef } from 'react';
import { Award, BarChart3, FileText, Download, Printer, Filter, Search, CheckCircle2, AlertCircle, TrendingUp, Users, BookOpen, GraduationCap, Calendar, ChevronDown, ExternalLink, Sparkles, ArrowUpDown, Layers } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Progress } from '@/components/ui/progress';
import { readGradesAndStreams, getStreamsForGrade } from '@/services/gradesStreamsConfig';
import { normalizeTermValue } from '@/utils/schoolSettings';
import { readAnalysisSelection } from '@/lib/analysisContext';
import { showSuccess, showError } from '@/utils/toast';

const resolveSubjectMarkWithFallback = (scoresObj: Record<string, any>, subjectId: string, depth = 0): number | null => {
  if (depth > 8) return null; // cycle protection against re-entrant alias resolution
  if (!scoresObj || typeof scoresObj !== 'object') return null;
  const normSubject = subjectId.toLowerCase().replace(/[^a-z0-9]/g, '');

  // Aliases map for exact matching
  const aliases: Record<string, string[]> = {
    mathematics: ['mathematics', 'maths', 'math', 'mathematical activities', 'maths activities'],
    englishlanguage: ['englishlanguage', 'english_language', 'english', 'eng', 'composition', 'grammar', 'english language', 'literacy'],
    kiswahili: ['kiswahili', 'swahili', 'kisw', 'insha', 'lugha', 'kiswahili language'],
    sciencetechnology: ['sciencetechnology', 'science_technology', 'science', 'sci', 'integratescience', 'science & technology', 'science and technology', 'environmental activities'],
    socialstudies: ['socialstudies', 'social_studies', 'social', 'sst'],
    creativearts: ['creativearts', 'creative_arts', 'creative', 'art', 'craft', 'creative arts', 'creative arts & sports'],
    religiouseducation: [
      'religiouseducation', 'religious_education', 'religious',
      'cre', 'c.r.e', 'c r e',
      'christian_religious_education', 'christianreligiouseducation',
      'christian_religious_education_(cre)', 'cre_activities',
      'ire', 'islamic_religious_education', 'islamicreligiouseducation', 'hre',
      'religious (cre)', 'religious education'
    ]
  };

  const targetAliases = aliases[normSubject] || [normSubject];

  for (const [k, v] of Object.entries(scoresObj)) {
    const kNorm = k.toLowerCase().replace(/[^a-z0-9]/g, '');
    let isMatch = targetAliases.includes(kNorm);
    if (!isMatch && normSubject === 'religiouseducation') {
      if (kNorm.includes('cre') || kNorm.includes('religious') || kNorm.includes('ire') || kNorm.includes('hre')) {
        isMatch = true;
      }
    }
    if (isMatch) {
      if (v !== undefined && v !== null && v !== '') {
        if (typeof v === 'object' && v !== null) {
          const innerVal = v.marks !== undefined ? v.marks : (v.score !== undefined ? v.score : null);
          if (innerVal !== null) {
            const parsed = parseInt(innerVal, 10);
            if (!isNaN(parsed)) return parsed;
          }
        } else {
          const parsed = parseInt(v, 10);
          if (!isNaN(parsed)) return parsed;
        }
      }
    }
  }
  return null;
};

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
  selectedExamTypeId: string,
  configuredExamTypes: any[] = [],
  depth = 0
): number | null => {
  if (depth > 8) return null; // cycle protection against re-entrant score resolution
  const normYear = String(selectedYear || '').trim();
  const rawTermClean = String(selectedTerm || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const termNumberMatch = rawTermClean.match(/term\s*([1-3])|t([1-3])/);
  const termDigit = termNumberMatch ? (termNumberMatch[1] || termNumberMatch[2]) : '';
  const normTerm = normalizeTermValue(selectedTerm).toLowerCase().replace(/[^a-z0-9]/g, '');

  const normExamId = String(selectedExamTypeId || '').trim();
  const rawExamInput = String(selectedExamType || '').trim();
  const normExamInput = rawExamInput.toLowerCase().replace(/[^a-z0-9]/g, '');

  // Build robust alias set for exam matching (ID, title, normalized, and config aliases)
  const examAliasSet = new Set<string>();
  if (normExamId) {
    examAliasSet.add(normExamId);
    examAliasSet.add(normExamId.toLowerCase());
  }
  if (rawExamInput) {
    examAliasSet.add(rawExamInput);
    examAliasSet.add(rawExamInput.toLowerCase());
    examAliasSet.add(normExamInput);
  }

  // Find matching configured exam type record(s) if any
  const matchedConfigExams = configuredExamTypes.filter((ex: any) => {
    const exId = String(ex.id || '').trim();
    const exTitle = String(ex.title || ex.name || '').trim();
    const exNormId = exId.toLowerCase();
    const exNormTitle = exTitle.toLowerCase().replace(/[^a-z0-9]/g, '');
    return (
      (normExamId && (exId === normExamId || exNormId === normExamId.toLowerCase())) ||
      (normExamInput && (exNormId === normExamInput || exNormTitle === normExamInput || exNormTitle.includes(normExamInput) || normExamInput.includes(exNormTitle))) ||
      (normExamId && exId.includes(normExamId))
    );
  });

  matchedConfigExams.forEach((ex: any) => {
    const exId = String(ex.id || '').trim();
    const exTitle = String(ex.title || ex.name || '').trim();
    const exTerm = String(ex.term || '').trim();
    if (exId) {
      examAliasSet.add(exId);
      examAliasSet.add(exId.toLowerCase());
    }
    if (exTitle) {
      examAliasSet.add(exTitle);
      examAliasSet.add(exTitle.toLowerCase());
      const cleanTitle = exTitle.toLowerCase().replace(/[^a-z0-9]/g, '');
      examAliasSet.add(cleanTitle);
      if (exTerm) {
        const cleanTerm = exTerm.toLowerCase().replace(/[^a-z0-9]/g, '');
        examAliasSet.add(`${cleanTitle}${cleanTerm}`);
        examAliasSet.add(`${cleanTitle}term${cleanTerm}`);
      }
    }
  });

  // Strict isolation between Mid Term and End Term buckets:
  const isMidTermSelection = normExamInput.includes('mid') || normExamInput.includes('term2') || normExamInput.includes('assessment') || normExamInput.includes('cat');
  const isEndTermSelection = normExamInput.includes('end') || normExamInput.includes('term3') || normExamInput.includes('final') || normExamInput.includes('exam_1797');

  if (isMidTermSelection) {
    examAliasSet.add('midterm');
    examAliasSet.add('mid term');
    examAliasSet.add('term2midterm');
    examAliasSet.add('cat');
  }
  if (isEndTermSelection) {
    examAliasSet.add('endterm');
    examAliasSet.add('end term');
    examAliasSet.add('endterm3');
    examAliasSet.add('term3endterm');
    examAliasSet.add('exam_1797741756872');
  }

  // 1. Check direct munyaka_marks records or direct student-id object in savedMarks
  // Only use savedMarks if the record matches the requested academicYear, term, and examType context.
  if (studentId && savedMarks[studentId]?.[subjectId]) {
    // savedMarks global map doesn't store term/exam metadata directly per entry; verify via allMarksRecords
  }
  if (admissionNumber && savedMarks[admissionNumber]?.[subjectId]) {
    // verified via allMarksRecords
  }

  // 2. Strict Filter Matching on Marks Records (allMarksRecords synchronized with Enter Marks)
  for (let i = 0; i < allMarksRecords.length; i++) {
    const record = allMarksRecords[i];
    if (!record) continue;

    const rYear = String(record.academicYear || record.year || '').trim();
    if (normYear && rYear && rYear !== normYear) {
      continue;
    }

    const rTermStr = String(record.term || '').toLowerCase();
    const rTermClean = rTermStr.replace(/[^a-z0-9]/g, '');
    const rTermNumMatch = rTermClean.match(/term\s*([1-3])|t([1-3])/);
    const rTermDigit = rTermNumMatch ? (rTermNumMatch[1] || rTermNumMatch[2]) : '';

    let termMatch = false;
    if (termDigit && rTermDigit) {
      termMatch = (termDigit === rTermDigit);
    } else if (normTerm && rTermClean) {
      termMatch = rTermClean.includes(normTerm) || normTerm.includes(rTermClean);
    } else {
      termMatch = true;
    }

    if (!termMatch) continue;

    const rExamId = String(record.examTypeId || record.examId || '').trim();
    const rExamTitleRaw = String(record.examType || record.examName || record.title || '');
    const rExamTitleClean = rExamTitleRaw.toLowerCase().replace(/[^a-z0-9]/g, '');

    let examMatch = false;
    if (examAliasSet.size > 0) {
      if (rExamId && (examAliasSet.has(rExamId) || examAliasSet.has(rExamId.toLowerCase()))) examMatch = true;
      if (rExamTitleRaw && examAliasSet.has(rExamTitleRaw)) examMatch = true;
      if (rExamTitleRaw && examAliasSet.has(rExamTitleRaw.trim())) examMatch = true;
      if (rExamTitleClean && examAliasSet.has(rExamTitleClean)) examMatch = true;

      // Check strict category isolation (never cross-match mid term records into end term or vice-versa)
      const rIsMid = rExamTitleClean.includes('mid') || rExamTitleClean.includes('cat') || rExamId.includes('mid');
      const rIsEnd = rExamTitleClean.includes('end') || rExamTitleClean.includes('term3') || rExamTitleClean.includes('final') || rExamId.includes('end');

      if (isMidTermSelection && rIsEnd) examMatch = false;
      if (isEndTermSelection && rIsMid) examMatch = false;

      // Check fuzzy inclusion against alias set if not yet matched
      if (!examMatch && !((isMidTermSelection && rIsEnd) || (isEndTermSelection && rIsMid))) {
        for (const alias of examAliasSet) {
          if (alias.length > 1 && (
            rExamTitleClean.includes(alias) ||
            alias.includes(rExamTitleClean) ||
            (rExamId && rExamId.toLowerCase().includes(alias)) ||
            (alias.includes(rExamId.toLowerCase()) && rExamId.length > 2)
          )) {
            examMatch = true;
            break;
          }
        }
      }
    } else {
      examMatch = true;
    }

    if (!examMatch) continue;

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

  return null;
};

/**
 * Parse an Enter Marks composite localStorage key back into its components.
 * Key format: YEAR_TERM_GRADE[STREAM]_AllSubjects_EXAMTYPE
 *            or: YEAR_TERM_GRADE[STREAM]_SUBJECT_EXAMTYPE
 * Values use spaces (not underscores), so splitting on '_' is safe.
 */
const parseCompositeKey = (key: string): {
  year: string;
  term: string;
  grade: string;
  stream: string;
  examType: string;
  subject: string | null;
  isAllSubjects: boolean;
} | null => {
  const parts = key.split('_');
  if (parts.length < 5) return null;

  const year = parts[0];
  const term = parts[1];
  const grade = parts[2];

  // No stream: YEAR_TERM_GRADE_AllSubjects_EXAMTYPE
  if (parts[3] === 'AllSubjects') {
    return {
      year,
      term,
      grade,
      stream: '',
      examType: parts.slice(4).join('_'),
      subject: null,
      isAllSubjects: true,
    };
  }

  // With stream: YEAR_TERM_GRADE_STREAM_AllSubjects_EXAMTYPE
  if (parts[4] === 'AllSubjects') {
    return {
      year,
      term,
      grade,
      stream: parts[3],
      examType: parts.slice(5).join('_'),
      subject: null,
      isAllSubjects: true,
    };
  }

  // Subject-specific without stream: YEAR_TERM_GRADE_SUBJECT_EXAMTYPE
  if (parts.length === 5) {
    return {
      year,
      term,
      grade,
      stream: '',
      examType: parts[4],
      subject: parts[3],
      isAllSubjects: false,
    };
  }

  // Subject-specific with stream: YEAR_TERM_GRADE_STREAM_SUBJECT_EXAMTYPE
  if (parts.length === 6) {
    return {
      year,
      term,
      grade,
      stream: parts[3],
      examType: parts[5],
      subject: parts[4],
      isAllSubjects: false,
    };
  }

  // Fallback for longer keys
  return {
    year,
    term,
    grade,
    stream: parts[3],
    examType: parts.slice(5).join('_'),
    subject: parts[4],
    isAllSubjects: false,
  };
};

/** Normalize a grade value for comparison: "Grade 4 (Primary)" -> "Grade 4", "grade_4" -> "Grade 4". */
const normalizeGradeForAnalysis = (grade: string): string => {
  if (!grade) return '';
  let g = String(grade).trim();
  g = g.replace(/\s*\([^)]*\)\s*$/, '').trim();
  const snakeMatch = g.match(/^grade[_\s-]?(\d+)$/i);
  if (snakeMatch) return `Grade ${snakeMatch[1]}`;
  return g;
};

/** Resolve a subject mark from a record/student object supporting aliases and flattened keys */
const resolveSubjectMark = (record: any, subjectKey: string, depth = 0): any => {
  if (depth > 8) return undefined; // cycle protection against re-entrant alias resolution
  if (!record) return undefined;
  const keyNorm = String(subjectKey || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  
  // Define aliases for standard subjects
  const aliases: Record<string, string[]> = {
    english: ['english', 'eng', 'englishlanguage', 'english_language', 'composition', 'grammar', 'english language'],
    englishlanguage: ['english', 'eng', 'englishlanguage', 'english_language', 'composition', 'grammar', 'english language'],
    religious: ['religious', 'cre', 'christianreligiouseducation', 'christian_religious_education', 'ire', 'islamicreligiouseducation', 'hre', 'religious education', 'religious (cre)'],
    religiouseducation: ['religious', 'cre', 'christianreligiouseducation', 'christian_religious_education', 'ire', 'islamicreligiouseducation', 'hre', 'religious education', 'religious (cre)'],
    cre: ['religious', 'cre', 'christianreligiouseducation', 'christian_religious_education', 'ire', 'islamicreligiouseducation', 'hre', 'religious education', 'religious (cre)'],
    kiswahili: ['kiswahili', 'swahili', 'kisw', 'insha', 'lugha'],
    mathematics: ['mathematics', 'maths', 'math'],
    science: ['science', 'sci', 'integratescience', 'sciencetechnology', 'science_technology', 'science & technology', 'science and technology'],
    sciencetechnology: ['science', 'sci', 'integratescience', 'sciencetechnology', 'science_technology', 'science & technology', 'science and technology'],
    social: ['social', 'socialstudies', 'sst', 'social studies'],
    socialstudies: ['social', 'socialstudies', 'sst', 'social studies'],
    creative: ['creative', 'creativearts', 'art', 'craft', 'creative_arts', 'creative arts'],
    creativearts: ['creative', 'creativearts', 'art', 'craft', 'creative_arts', 'creative arts']
  };

  const targetAliases = aliases[keyNorm] || [keyNorm];

  // 1. Check direct fields on record (case-insensitive & stripped)
  for (const [k, val] of Object.entries(record)) {
    const kNorm = k.toLowerCase().replace(/[^a-z0-9]/g, '');
    let isMatch = targetAliases.includes(kNorm);
    if (!isMatch && (keyNorm.includes('english') || keyNorm.includes('eng'))) {
      if (kNorm.includes('english') || kNorm.includes('eng') || kNorm.includes('composition') || kNorm.includes('grammar')) isMatch = true;
    }
    if (!isMatch && (keyNorm.includes('religious') || keyNorm.includes('cre') || keyNorm.includes('ire') || keyNorm.includes('hre'))) {
      if (kNorm.includes('religious') || kNorm.includes('cre') || kNorm.includes('ire') || kNorm.includes('hre')) isMatch = true;
    }
    if (isMatch) {
      if (val !== undefined && val !== null && val !== '') {
        if (typeof val === 'object' && val !== null) {
          const vObj = val as any;
          const innerVal = vObj.marks !== undefined ? vObj.marks : (vObj.score !== undefined ? vObj.score : null);
          if (innerVal !== null && innerVal !== '') {
            const parsed = parseInt(String(innerVal), 10);
            if (!isNaN(parsed)) return parsed;
          }
        } else {
          const parsed = parseInt(String(val), 10);
          if (!isNaN(parsed)) return parsed;
          return val;
        }
      }
    }
  }

  // 2. Check record.marks dictionary if present
  if (record.marks && typeof record.marks === 'object') {
    for (const [k, val] of Object.entries(record.marks)) {
      const kNorm = k.toLowerCase().replace(/[^a-z0-9]/g, '');
      let isMatch = targetAliases.includes(kNorm);
      if (!isMatch && (keyNorm.includes('english') || keyNorm.includes('eng'))) {
        if (kNorm.includes('english') || kNorm.includes('eng') || kNorm.includes('composition') || kNorm.includes('grammar')) isMatch = true;
      }
      if (!isMatch && (keyNorm.includes('religious') || keyNorm.includes('cre') || keyNorm.includes('ire') || keyNorm.includes('hre'))) {
        if (kNorm.includes('religious') || kNorm.includes('cre') || kNorm.includes('ire') || kNorm.includes('hre')) isMatch = true;
      }
      if (isMatch) {
        if (val !== undefined && val !== null && val !== '') {
          if (typeof val === 'object' && val !== null) {
            const innerVal = val.marks !== undefined ? val.marks : (val.score !== undefined ? val.score : null);
            if (innerVal !== null && innerVal !== '') {
              const parsed = parseInt(innerVal, 10);
              if (!isNaN(parsed)) return parsed;
            }
          } else {
            const parsed = parseInt(val, 10);
            if (!isNaN(parsed)) return parsed;
            return val;
          }
        }
      }
    }
  }

  // 3. Check record.subjects dictionary if present
  if (record.subjects && typeof record.subjects === 'object') {
    for (const [k, val] of Object.entries(record.subjects)) {
      const kNorm = k.toLowerCase().replace(/[^a-z0-9]/g, '');
      let isMatch = targetAliases.includes(kNorm);
      if (!isMatch && (keyNorm.includes('english') || keyNorm.includes('eng'))) {
        if (kNorm.includes('english') || kNorm.includes('eng') || kNorm.includes('composition') || kNorm.includes('grammar')) isMatch = true;
      }
      if (!isMatch && (keyNorm.includes('religious') || keyNorm.includes('cre') || keyNorm.includes('ire') || keyNorm.includes('hre'))) {
        if (kNorm.includes('religious') || kNorm.includes('cre') || kNorm.includes('ire') || kNorm.includes('hre')) isMatch = true;
      }
      if (isMatch) {
        if (val !== undefined && val !== null && val !== '') {
          if (typeof val === 'object' && val !== null) {
            const innerVal = val.marks !== undefined ? val.marks : (val.score !== undefined ? val.score : null);
            if (innerVal !== null && innerVal !== '') {
              const parsed = parseInt(innerVal, 10);
              if (!isNaN(parsed)) return parsed;
            }
          } else {
            const parsed = parseInt(val, 10);
            if (!isNaN(parsed)) return parsed;
            return val;
          }
        }
      }
    }
  }

  return undefined;
};

/** Normalize examType string for robust matching across dashes, spaces, and term suffixes (e.g. "END TERM — Term 3" vs "END TERM"). */
const normalizeExamType = (examTypeStr: string): string => {
  if (!examTypeStr) return '';
  let s = String(examTypeStr).trim().toLowerCase();
  // Strip em-dash, en-dash, hyphens with surrounding spaces
  s = s.replace(/\s*[\u2013\u2014-]\s*/g, ' ');
  // Strip trailing "term 1", "term 2", "term 3" if attached
  s = s.replace(/\bterm\s*[1-3]\b/g, '');
  // Normalize extra whitespace
  s = s.replace(/\s+/g, ' ').trim();
  return s;
};

/** Check whether a student id is present in the deletion tombstone registry. */
const isStudentTombstoned = (studentId: string): boolean => {
  if (!studentId) return false;
  try {
    const raw = localStorage.getItem('munyaka_deleted_tombstones_v1');
    if (!raw) return false;
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const learnersBucket = parsed.learners;
      if (learnersBucket && typeof learnersBucket === 'object' && !Array.isArray(learnersBucket)) {
        if (learnersBucket[studentId] !== undefined) return true;
        if (learnersBucket[`learner-${studentId}`] !== undefined) return true;
      }
    }
  } catch {}
  return false;
};

/** localStorage key scoping the user's last-selected exam type to tenant-001. */
const EXAM_TYPE_STORAGE_KEY = 'munyaka_selected_exam_type_tenant-001';

/** Read the persisted exam type id for tenant-001. Returns '' when nothing is stored. */
const loadPersistedExamType = (): string => {
  try {
    const raw = localStorage.getItem(EXAM_TYPE_STORAGE_KEY);
    if (raw && String(raw).trim()) return String(raw).trim();
  } catch {}
  return '';
};

/** Resolve the selected exam from the tenant-001 exam registry (munyaka_exam_types)
 * so the selected exam id maps to its exact paired identifiers: id, name/label
 * (title), code, and type. Lookup is by exact id only — never cross-matching
 * MID TERM and END TERM buckets. Returns null when the id is not in the registry.
 */
const resolveSelectedExam = (examTypeId: string): {
  id: string;
  title: string;
  code: string;
  type: string;
  term: string;
  academicYear: string;
} | null => {
  if (!examTypeId) return null;
  try {
    let parsed: any[] = [];
    for (const k of ['munyaka_exam_types', 'exam_types', 'examTypes']) {
      const raw = localStorage.getItem(k);
      if (raw) {
        try {
          const p = JSON.parse(raw);
          if (Array.isArray(p) && p.length > 0) {
            parsed = p;
            break;
          }
        } catch {}
      }
    }
    const entry = parsed.find((e: any) => String(e.id || '').trim() === String(examTypeId).trim());
    if (!entry) return null;
    return {
      id: String(entry.id || '').trim(),
      title: String(entry.title || entry.name || entry.code || entry.id || '').trim(),
      code: String(entry.code || entry.id || '').trim(),
      type: String(entry.type || entry.assessmentType || entry.status || 'exam').trim(),
      term: String(entry.term || '').trim(),
      academicYear: String(entry.academicYear || entry.year || '').trim(),
    };
  } catch {
    return null;
  }
};

export const ResultsAnalysis: React.FC = () => {
  // Hydration fallback: when navigating from Assessments / Exam Types, the
  // shared analysis selection (munyaka_active_analysis) pre-populates the
  // filters so Results Analysis opens linked to the same exam/term/grade.
  const analysisSelection = readAnalysisSelection();

  const [academicYear, setAcademicYear] = useState(() => analysisSelection?.year || '2025');
  const [term, setTerm] = useState(() => analysisSelection?.term || 'Term 1');
  const [examType, setExamType] = useState(() => analysisSelection?.examTypeId || loadPersistedExamType());
  const [grade, setGrade] = useState(() => analysisSelection?.grade || 'Grade 4');
  const [stream, setStream] = useState(() => analysisSelection?.stream || 'all');
  const [searchTerm, setSearchTerm] = useState('');

  const [students, setStudents] = useState<any[]>([]);
  const [activeExamTypes, setActiveExamTypes] = useState<any[]>([]);
  const [savedMarks, setSavedMarks] = useState<Record<string, Record<string, string>>>({});
  const [allMarksRecords, setAllMarksRecords] = useState<any[]>([]);
  const [gradesConfig, setGradesConfig] = useState(() => readGradesAndStreams());

  // Re-entrancy guard: prevents loadAllMarksAndData from re-entering itself
  // via storage/custom events while a prior run is still setting state.
  const loadRef = useRef(false);
  // Coercion guard: stops the exam-type sync effect from re-entering itself
  // on mount or filter changes (state-update feedback loop).
  const coercingRef = useRef(false);

  const availableTerms = useMemo(() => {
    return ['Term 1', 'Term 2', 'Term 3'];
  }, []);

  const loadAllMarksAndData = () => {
    if (loadRef.current) return; // prevent re-entrant hydration loops
    loadRef.current = true;
    try {
      const storedStudents = localStorage.getItem('munyaka_students');
      if (storedStudents) setStudents(JSON.parse(storedStudents));

      setGradesConfig(readGradesAndStreams());

      const keys = ['munyaka_exam_types', 'exam_types', 'examTypes'];
      let parsedExams: any[] = [];
      for (const k of keys) {
        const storedExams = localStorage.getItem(k);
        if (storedExams) {
          try {
            const parsed = JSON.parse(storedExams);
            if (Array.isArray(parsed) && parsed.length > 0) {
              parsedExams = parsed;
              break;
            }
          } catch (e) {}
        }
      }
      if (parsedExams.length > 0) {
        setActiveExamTypes(parsedExams.map((et: any) => typeof et === 'string' ? { id: et, title: et, name: et } : et));
      } else if (!activeExamTypes || activeExamTypes.length === 0) {
        setActiveExamTypes([
          { id: 'Mid Term Exam', title: 'Mid Term Exam', name: 'Mid Term Exam' },
          { id: 'End Term Exam', title: 'End Term Exam', name: 'End Term Exam' },
          { id: 'Opening Exam', title: 'Opening Exam', name: 'Opening Exam' },
          { id: 'CAT 1', title: 'CAT 1', name: 'CAT 1' },
          { id: 'CAT 2', title: 'CAT 2', name: 'CAT 2' },
          { id: 'Formative Assessment', title: 'Formative Assessment', name: 'Formative Assessment' }
        ]);
      }

      const storedMarksData = localStorage.getItem('munyaka_marks');
      if (storedMarksData) setSavedMarks(JSON.parse(storedMarksData));

      // Gather marks records from all relevant Enter Marks stores & granular keys
      const recordsMap = new Map<string, any>();

      const storedRecords = localStorage.getItem('munyaka_marks_records');
      if (storedRecords) {
        try {
          const parsed = JSON.parse(storedRecords);
          if (Array.isArray(parsed)) {
            parsed.forEach((r: any) => {
              if (r) {
                const k = `${r.academicYear || r.year || ''}_${r.term || ''}_${r.examTypeId || r.examType || ''}_${r.studentId || r.admissionNumber || ''}`;
                recordsMap.set(k, r);
              }
            });
          }
        } catch (e) {}
      }

      // Also read munyaka_assessment_scores — the master object Enter Marks writes to
      // (keys are composite: YEAR_TERM_GRADE[STREAM]_AllSubjects_EXAMTYPE or ..._SUBJECT_EXAMTYPE)
      const storedAssessmentScores = localStorage.getItem('munyaka_assessment_scores');
      if (storedAssessmentScores) {
        try {
          const parsedScores = JSON.parse(storedAssessmentScores);
          if (parsedScores && typeof parsedScores === 'object' && !Array.isArray(parsedScores)) {
            Object.entries(parsedScores).forEach(([compositeKey, value]: [string, any]) => {
              // 1. Direct record entry check (e.g. compositeKey is a marks record or object map)
              const parsed = parseCompositeKey(compositeKey);
              if (parsed) {
                if (parsed.isAllSubjects && value && typeof value === 'object' && !Array.isArray(value)) {
                  Object.entries(value).forEach(([studentId, subjectScores]: [string, any]) => {
                    if (isStudentTombstoned(studentId)) return;
                    if (subjectScores && typeof subjectScores === 'object' && !Array.isArray(subjectScores)) {
                      const k = `${parsed.year}_${parsed.term}_${parsed.grade}_${parsed.stream}_${parsed.examType}_${studentId}`;
                      if (!recordsMap.has(k)) {
                        recordsMap.set(k, {
                          academicYear: parsed.year,
                          term: parsed.term,
                          grade: parsed.grade,
                          stream: parsed.stream,
                          examType: parsed.examType,
                          studentId,
                          scores: subjectScores,
                        });
                      }
                    }
                  });
                } else if (!parsed.isAllSubjects && parsed.subject && value && typeof value === 'object' && !Array.isArray(value)) {
                  Object.entries(value).forEach(([studentId, score]: [string, any]) => {
                    if (isStudentTombstoned(studentId)) return;
                    const k = `${parsed.year}_${parsed.term}_${parsed.grade}_${parsed.stream}_${parsed.examType}_${studentId}`;
                    const existing = recordsMap.get(k);
                    if (existing) {
                      if (!existing.scores) existing.scores = {};
                      existing.scores[parsed.subject] = score;
                    } else {
                      recordsMap.set(k, {
                        academicYear: parsed.year,
                        term: parsed.term,
                        grade: parsed.grade,
                        stream: parsed.stream,
                        examType: parsed.examType,
                        studentId,
                        scores: { [parsed.subject]: score },
                      });
                    }
                  });
                }
              }

              // 2. Also handle when compositeKey itself acts as a targetKey containing studentId -> scores map
              if (value && typeof value === 'object' && !Array.isArray(value)) {
                const parts = compositeKey.split('_');
                const tkYear = parts[0] || '';
                const tkTerm = parts[1] || '';
                const tkGrade = parts[2] || '';
                const tkStream = parts.length >= 6 ? parts[3] : '';
                const tkExam = parts.length >= 5 ? parts[parts.length - 1] : '';
                const tkSubject = parts.length >= 6 && parts[3] !== 'AllSubjects' && parts[4] !== 'AllSubjects' ? parts[3] : null;

                Object.entries(value).forEach(([studentId, studentScores]: [string, any]) => {
                  if (isStudentTombstoned(studentId)) return;
                  const k = `targetKey_${compositeKey}_${studentId}`;
                  if (!recordsMap.has(k)) {
                    if (studentScores && typeof studentScores === 'object' && !Array.isArray(studentScores)) {
                      recordsMap.set(k, {
                        academicYear: tkYear,
                        term: tkTerm,
                        grade: tkGrade,
                        stream: tkStream,
                        examType: tkExam,
                        studentId,
                        scores: studentScores
                      });
                    } else if (studentScores !== undefined && studentScores !== null && tkSubject) {
                      recordsMap.set(k, {
                        academicYear: tkYear,
                        term: tkTerm,
                        grade: tkGrade,
                        stream: tkStream,
                        examType: tkExam,
                        studentId,
                        scores: { [tkSubject]: studentScores }
                      });
                    }
                  }
                });
              }
            });
          }
        } catch (e) {}
      }

      // Also scan munyaka_marks_<docKey> and marked_student_submissions keys generated by Enter Marks
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (key && (key.startsWith('munyaka_marks_') || key === 'marked_student_submissions' || key === 'marks')) {
          try {
            const val = JSON.parse(localStorage.getItem(key) || '[]');
            if (Array.isArray(val)) {
              val.forEach((r: any) => {
                if (r) {
                  const k = `${r.academicYear || r.year || ''}_${r.term || ''}_${r.examTypeId || r.examType || ''}_${r.studentId || r.admissionNumber || ''}`;
                  recordsMap.set(k, r);
                }
              });
            } else if (val && typeof val === 'object') {
              // Direct map object like munyaka_marks
              Object.entries(val).forEach(([studentId, scores]: [string, any]) => {
                recordsMap.set(`${academicYear}_${term}_${examType}_${studentId}`, {
                  studentId,
                  academicYear,
                  term,
                  examType,
                  scores
                });
              });
            }
          } catch (e) {}
        }
      }

      setAllMarksRecords(Array.from(recordsMap.values()));
    } catch (e) {
      console.error(e);
    } finally {
      loadRef.current = false;
    }
  };

  useEffect(() => {
    loadAllMarksAndData();

    // Listen to storage changes and custom events emitted when Enter Marks saves scores
    const handleStorageChange = (e: StorageEvent) => {
      if (e.key && (e.key.includes('munyaka_marks') || e.key.includes('assessment'))) {
        loadAllMarksAndData();
      }
    };

    const handleCustomMarksUpdate = () => {
      loadAllMarksAndData();
    };

    window.addEventListener('storage', handleStorageChange);
    window.addEventListener('munyaka_marks_updated', handleCustomMarksUpdate);
    window.addEventListener('munyaka:data-changed', handleCustomMarksUpdate);
    window.addEventListener('munyaka:assessments-updated', handleCustomMarksUpdate);

    return () => {
      window.removeEventListener('storage', handleStorageChange);
      window.removeEventListener('munyaka_marks_updated', handleCustomMarksUpdate);
      window.removeEventListener('munyaka:data-changed', handleCustomMarksUpdate);
      window.removeEventListener('munyaka:assessments-updated', handleCustomMarksUpdate);
    };
  }, []);

  const availableGrades = useMemo(() => {
    if (gradesConfig && gradesConfig.grades && gradesConfig.grades.length > 0) {
      return gradesConfig.grades.map((g: any) => typeof g === 'string' ? g : (g.name || g.grade || ''));
    }
    return ['Grade 4', 'Grade 5', 'Grade 6', 'Grade 7', 'Grade 8', 'PP1', 'PP2', 'Grade 1', 'Grade 2', 'Grade 3'];
  }, [gradesConfig]);

  const availableStreamsForGrade = useMemo(() => {
    const streamsList = getStreamsForGrade(grade, gradesConfig);
    if (streamsList && streamsList.length > 0) {
      return streamsList.map((s: any) => typeof s === 'string' ? s : (s.name || s.stream || ''));
    }
    if (gradesConfig && gradesConfig.streams && gradesConfig.streams.length > 0) {
      return gradesConfig.streams.map((s: any) => typeof s === 'string' ? s : (s.name || s.stream || ''));
    }
    return ['North', 'South', 'East', 'West'];
  }, [grade, gradesConfig]);

  const availableAcademicYears = useMemo(() => {
    const yearsSet = new Set<string>(['2025', '2024', '2023', '2026', '2027']);
    activeExamTypes.forEach((ex: any) => {
      if (ex.academicYear) yearsSet.add(String(ex.academicYear).trim());
      if (ex.year) yearsSet.add(String(ex.year).trim());
    });
    allMarksRecords.forEach((rec: any) => {
      if (rec.academicYear) yearsSet.add(String(rec.academicYear).trim());
      if (rec.year) yearsSet.add(String(rec.year).trim());
    });
    try {
      const storedSettings = localStorage.getItem('munyaka_school_settings');
      if (storedSettings) {
        const parsed = JSON.parse(storedSettings);
        if (parsed.currentAcademicYear) yearsSet.add(String(parsed.currentAcademicYear).trim());
      }
    } catch (e) {}
    return Array.from(yearsSet).filter(Boolean).sort().reverse();
  }, [activeExamTypes, allMarksRecords]);

  const dynamicExamTypes = useMemo(() => {
    if (!activeExamTypes || activeExamTypes.length === 0) {
      return [];
    }
    const normYear = String(academicYear || '').trim();
    const normTerm = normalizeTermValue(term || '').toLowerCase().replace(/[^a-z0-9]/g, '');

    // Pull configured exam types for tenant-001, filtered by the active
    // academicYear and term (normalized), deduplicated by id (never by bare
    // name, and never concatenating labels into "MID TERMMID TERM").
    const seenIds = new Set<string>();
    const filtered: any[] = [];
    for (const ex of activeExamTypes) {
      const exYear = String(ex.academicYear || ex.year || '').trim();
      const exTerm = normalizeTermValue(ex.term || '').toLowerCase().replace(/[^a-z0-9]/g, '');
      if (normYear && exYear && exYear !== normYear) continue;
      if (normTerm && exTerm && exTerm !== normTerm) continue;
      if (seenIds.has(String(ex.id || ''))) continue;
      seenIds.add(String(ex.id || ''));
      filtered.push(ex);
    }
    return filtered;
  }, [activeExamTypes, academicYear, term]);

  // Persist the user's exam type choice for tenant-001 and keep it in sync
  // with the Select trigger.
  const persistExamType = (value: string) => {
    try {
      localStorage.setItem(EXAM_TYPE_STORAGE_KEY, value);
    } catch {}
    setExamType(value);
  };

  // Coerce the selected exam type id to a valid option from the filtered
  // tenant-001 exam types for the active year/term. On mount, on
  // academicYear/term change, and on localStorage hydration, a stale value
  // (empty, doubled like "MID TERMMID TERM", or not present in the filtered
  // list) is forced to the first available id and persisted.
  // The coercingRef guard stops any state-update feedback loop on mount or
  // filter changes: once coercion begins, re-entry is blocked until it settles.
  useEffect(() => {
    if (coercingRef.current) return;
    coercingRef.current = true;
    try {
      const validIds = dynamicExamTypes.map((ex: any) => String(ex.id || ''));
      let next = examType;

      if (!next || !validIds.includes(next)) {
        // Try to resolve a stored title to its id (migration from older values)
        if (next) {
          const match = dynamicExamTypes.find(
            (ex: any) =>
              String(ex.title || ex.name || '').toLowerCase() === String(next).toLowerCase()
          );
          if (match) next = String(match.id || '');
        }
        // Fall back to the first available id
        if (!next || !validIds.includes(next)) {
          next = validIds[0] || '';
        }
      }

      if (next !== examType) {
        setExamType(next);
        try {
          localStorage.setItem(EXAM_TYPE_STORAGE_KEY, next);
        } catch {}
      }
    } finally {
      coercingRef.current = false;
    }
  }, [academicYear, term, dynamicExamTypes]);

  const learningAreas = useMemo(() => {
    return [
      'Mathematics',
      'English',
      'Kiswahili',
      'Science & Technology',
      'Social Studies',
      'Creative Arts',
      'Religious Education'
    ];
  }, []);

  const defensiveFiltered = useMemo(() => {
    return students.filter((s: any) => {
      const sGrade = normalizeGradeForAnalysis(String(s.grade || s.class || '')).toLowerCase();
      const targetGrade = normalizeGradeForAnalysis(String(grade || '')).toLowerCase();
      if (sGrade && targetGrade && !sGrade.includes(targetGrade) && !targetGrade.includes(sGrade)) {
        return false;
      }
      if (stream && stream !== 'all' && stream !== 'All Streams') {
        const sStream = String(s.stream || '').toLowerCase();
        if (sStream && !sStream.includes(stream.toLowerCase())) return false;
      }
      return true;
    });
  }, [students, grade, stream]);

  const studentResults = useMemo(() => {
    if (!examType) {
      return [];
    }

    const selectedExamObj = dynamicExamTypes.find((t: any) => t.id === examType);
    const selectedExamTitle = String(selectedExamObj?.title || selectedExamObj?.name || examType).trim();
    const selectedExamId = String(selectedExamObj?.id || examType).trim();

    // Resolve the selected exam from the tenant-001 exam registry so the
    // selected exam id maps to its exact paired identifiers (id, name/label,
    // code, type). Lookup is by exact id only — never cross-matching MID TERM
    // and END TERM buckets.
    const resolvedExam = resolveSelectedExam(selectedExamId);
    const resolvedExamId = String(resolvedExam?.id || selectedExamId).trim();
    const resolvedExamTitle = String(resolvedExam?.title || selectedExamTitle).trim();
    const resolvedExamCode = String(resolvedExam?.code || '').trim();
    const resolvedExamTitleLower = resolvedExamTitle.toLowerCase();
    const resolvedExamIdLower = resolvedExamId.toLowerCase();
    const resolvedExamCodeLower = resolvedExamCode.toLowerCase();

    // Exact-match identifier set for the resolved exam (case-insensitive).
    const resolvedExamIds = new Set<string>();
    [resolvedExamIdLower, resolvedExamCodeLower, resolvedExamTitleLower].forEach((v) => {
      if (v) resolvedExamIds.add(v);
    });

    // Strict mid/end bucket isolation derived from the resolved exam only.
    const isSelectedMid = resolvedExamTitleLower.includes('mid') || resolvedExamTitleLower.includes('cat') || resolvedExamIdLower.includes('mid');
    const isSelectedEnd = resolvedExamTitleLower.includes('end') || resolvedExamTitleLower.includes('term3') || resolvedExamTitleLower.includes('final') || resolvedExamIdLower.includes('end');

    const normYear = String(academicYear || '').trim();
    const normTerm = normalizeTermValue(term || '').toLowerCase().replace(/[^a-z0-9]/g, '');
    const targetGradeNorm = normalizeGradeForAnalysis(String(grade || '')).toLowerCase();

    const rawResults = defensiveFiltered.map((student: any) => {
      // Strict student grade check
      const sGrade = normalizeGradeForAnalysis(String(student.grade || student.class || '')).toLowerCase();
      if (sGrade && targetGradeNorm && sGrade !== targetGradeNorm) {
        return null;
      }
      // Strict stream check if not 'all'
      if (stream && stream !== 'all' && stream !== 'All Streams') {
        const sStream = String(student.stream || '').toLowerCase();
        if (sStream && sStream !== String(stream).toLowerCase()) return null;
      }

      const scores: Record<string, number> = {};
      let total = 0;
      let validScoresCount = 0;
      
      learningAreas.forEach((area: string) => {
        let score: number | null = null;

        // Strict record search matching tenant-001 + year + term + exam + student
        for (let rIdx = 0; rIdx < allMarksRecords.length; rIdx++) {
          const rec = allMarksRecords[rIdx];
          if (!rec) continue;

          // 1. Academic Year Match
          const rYear = String(rec.academicYear || rec.year || '').trim();
          if (normYear && rYear && rYear !== normYear) continue;

          // 2. Term Match
          const rTermStr = String(rec.term || '').toLowerCase().replace(/[^a-z0-9]/g, '');
          const rTermNum = rTermStr.match(/([1-3])/)?.[1] || '';
          const targetTermNum = normTerm.match(/([1-3])/)?.[1] || '';
          if (targetTermNum && rTermNum && targetTermNum !== rTermNum) continue;
          if (!rTermStr.includes(normTerm) && !normTerm.includes(rTermStr)) {
            if (targetTermNum && rTermNum && targetTermNum !== rTermNum) continue;
          }

          // Grade match (strict, normalized) — part of the 5-tuple
          const rGrade = normalizeGradeForAnalysis(String(rec.grade || rec.class || '')).toLowerCase();
          if (targetGradeNorm && rGrade && rGrade !== targetGradeNorm) continue;

          // Stream match (strict) — 'all' / 'Combined (All Streams)' includes
          // every stream for this grade + year + term + exam; a specific
          // stream matches only that stream.
          const rStream = String(rec.stream || '').trim();
          if (stream && stream !== 'all' && stream !== 'All Streams') {
            if (!rStream || rStream.toLowerCase() !== String(stream).toLowerCase()) continue;
          }

          // 3. Exam Type / ID Match — strict exact match against the resolved
          //    exam's exact paired identifiers (id, code, title). No fuzzy
          //    inclusion and no cross-matching between MID TERM and END TERM.
          const rExamId = String(rec.examTypeId || rec.examId || '').trim();
          const rExamTitle = String(rec.examType || rec.examName || rec.title || '').trim();
          const rExamIdLower = rExamId.toLowerCase();
          const rExamTitleLower = rExamTitle.toLowerCase();

          const isRecMid = rExamTitleLower.includes('mid') || rExamTitleLower.includes('cat') || rExamIdLower.includes('mid');
          const isRecEnd = rExamTitleLower.includes('end') || rExamTitleLower.includes('term3') || rExamTitleLower.includes('final') || rExamIdLower.includes('end');

          if (isSelectedMid && isRecEnd) continue;
          if (isSelectedEnd && isRecMid) continue;

          const examMatches =
            (rExamId && resolvedExamIds.has(rExamIdLower)) ||
            (rExamTitle && resolvedExamIds.has(rExamTitleLower));

          if (!examMatches) continue;

          // 4. Student Match
          const rStudentId = String(rec.studentId || rec.id || '').trim().toLowerCase().replace(/^learner-/, '');
          const rAdmNo = String(rec.admissionNumber || rec.admNo || rec.assessmentNo || '').trim().toLowerCase();
          const rName = String(rec.name || rec.studentName || '').trim().toLowerCase();

          const cleanStudentId = String(student.id || '').trim().toLowerCase().replace(/^learner-/, '');
          const cleanAdmNo = String(student.admissionNumber || student.admNo || '').trim().toLowerCase();
          const cleanName = String(student.name || '').trim().toLowerCase();

          const isStudentMatch =
            (cleanStudentId && (rStudentId === cleanStudentId || rStudentId.includes(cleanStudentId))) ||
            (cleanAdmNo && (rAdmNo === cleanAdmNo || rAdmNo.includes(cleanAdmNo))) ||
            (cleanName && (rName === cleanName || rName.includes(cleanName)));

          if (!isStudentMatch) continue;

          // Extract score for area
          const directResolved = resolveSubjectMark(rec, area);
          if (directResolved !== undefined && directResolved !== null && !isNaN(Number(directResolved))) {
            score = Number(directResolved);
            break;
          }
          if (rec.scores && typeof rec.scores === 'object') {
            const innerResolved = resolveSubjectMark(rec.scores, area);
            if (innerResolved !== undefined && innerResolved !== null && !isNaN(Number(innerResolved))) {
              score = Number(innerResolved);
              break;
            }
          }
        }

        if (score !== null && !isNaN(score)) {
          scores[area] = score;
          total += score;
          validScoresCount++;
        }
      });

      if (validScoresCount === 0) return null;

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
        assessmentNo: String(student.admissionNumber || student.admNo || student.id),
        stream: student.stream,
        scores,
        totalMarks: total,
        meanScore: mean,
        level,
        rank: 0,
        hasMarks: validScoresCount > 0
      };
    }).filter(Boolean);

    rawResults.sort((a: any, b: any) => b.meanScore - a.meanScore);
    return rawResults.map((res: any, idx: number) => ({ ...res, rank: idx + 1 }));
  }, [defensiveFiltered, learningAreas, allMarksRecords, academicYear, term, examType, dynamicExamTypes, grade, stream]);

  // Log diagnostic shape information for troubleshooting blank score keys
  useEffect(() => {
    try {
      console.log("[ResultsAnalysis Tenant-001 Debug] activeAcademicYear:", academicYear, "term:", term, "examType:", examType, "grade:", grade, "stream:", stream);
      console.log("[ResultsAnalysis Tenant-001 Debug] allMarksRecords count:", allMarksRecords?.length || 0);
      if (allMarksRecords && allMarksRecords.length > 0) {
        console.log("[ResultsAnalysis Tenant-001 Debug] Sample marks record keys/shape:", Object.keys(allMarksRecords[0] || {}), allMarksRecords[0]);
      }
      const sampleStudent = studentResults?.[0];
      if (sampleStudent) {
        console.log("[ResultsAnalysis Tenant-001 Debug] Sample student resolved scores:", sampleStudent.name, sampleStudent.scores);
      }
    } catch (e) {
      console.error("[ResultsAnalysis Tenant-001 Debug] Error during debug inspection:", e);
    }
  }, [academicYear, term, examType, grade, stream, allMarksRecords, studentResults]);

  const subjectRankings = useMemo(() => {
    return learningAreas.map((subject: string) => {
      const subjectScoresList = studentResults.map((res: any) => ({
        name: res.name,
        admissionNumber: res.assessmentNo,
        stream: res.stream,
        score: res.scores[subject] !== undefined ? res.scores[subject] : 0
      })).filter((item: any) => item.score > 0).sort((a, b) => b.score - a.score);

      const topStudent = subjectScoresList[0] || { name: 'N/A', score: 0 };
      const totalScore = subjectScoresList.reduce((acc: number, curr: any) => acc + curr.score, 0);
      const meanScore = subjectScoresList.length > 0 ? Math.round((totalScore / subjectScoresList.length) * 10) / 10 : 0;

      let gradeLetter = 'E';
      if (subjectScoresList.length > 0) {
        if (meanScore >= 80) gradeLetter = 'EE';
        else if (meanScore >= 65) gradeLetter = 'ME';
        else if (meanScore >= 50) gradeLetter = 'AE';
        else if (meanScore >= 40) gradeLetter = 'BE';
      }

      return {
        subject,
        topStudent: subjectScoresList.length > 0 ? topStudent.name : 'N/A',
        topScore: subjectScoresList.length > 0 ? topStudent.score : 0,
        meanScore: subjectScoresList.length > 0 ? meanScore : 0,
        grade: subjectScoresList.length > 0 ? gradeLetter : 'N/A',
        studentsCount: subjectScoresList.length
      };
    }).sort((a, b) => b.meanScore - a.meanScore);
  }, [learningAreas, studentResults, academicYear, term, examType, grade, stream]);

  const filteredStudentResults = useMemo(() => {
    if (!searchTerm) return studentResults;
    const termLower = searchTerm.toLowerCase();
    return studentResults.filter((s: any) => 
      s.name.toLowerCase().includes(termLower) || 
      s.assessmentNo.toLowerCase().includes(termLower)
    );
  }, [studentResults, searchTerm]);

  return (
    <div className="p-6 space-y-6 max-w-7xl mx-auto">
      <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4 bg-white dark:bg-slate-800 p-6 rounded-2xl shadow-sm border border-slate-200 dark:border-slate-700">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white flex items-center gap-2">
            <BarChart3 className="h-7 w-7 text-indigo-600" /> Results &amp; Performance Analysis
          </h1>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
            Strict assessment analysis filtered by academic year, term, exam type, grade, and stream.
          </p>
        </div>
        <div className="flex items-center gap-3">
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              try {
                if (studentResults.length === 0) {
                  showError("No results to export for the current filter.");
                  return;
                }
                const csvRows: string[] = [];
                const overallStats = (() => {
                  if (studentResults.length === 0) return { meanScore: '0', meanGrade: 'N/A' };
                  const totalSum = studentResults.reduce((acc: number, r: any) => acc + (r.meanScore || 0), 0);
                  const mean = Math.round((totalSum / studentResults.length) * 10) / 10;
                  let meanGrade = 'BE';
                  if (mean >= 80) meanGrade = 'EE';
                  else if (mean >= 65) meanGrade = 'ME';
                  else if (mean >= 50) meanGrade = 'AE';
                  return { meanScore: mean, meanGrade };
                })();

                const subjectsList = learningAreas;

                csvRows.push(`"School","Munyaka Primary and Junior School"`);
                csvRows.push(`"Academic Year","${academicYear || 'All'}"`);
                csvRows.push(`"Term","${term || 'All'}"`);
                csvRows.push(`"Exam Type","${examType || 'All'}"`);
                csvRows.push(`"Grade","${grade || 'All'}"`);
                csvRows.push(`"Stream","${stream || 'All'}"`);
                csvRows.push(`"Students Ranked","${studentResults.length}"`);
                csvRows.push(`"Class Mean Score","${overallStats?.meanScore || '0'}"`);
                csvRows.push(`"Class Mean Grade","${overallStats?.meanGrade || 'N/A'}"`);
                csvRows.push(`"Top Student","${studentResults.length > 0 ? studentResults[0].name : 'N/A'}"`);
                csvRows.push('');

                csvRows.push('"--- SUBJECT RANKINGS ---"');
                csvRows.push('"Subject","Mean Score","Mean Grade","Total Entries"');
                (subjectRankings || []).forEach((s: any) => {
                  const rawSub = s.subjectName || s.name || s.subject || s.label || 'Unknown Subject';
                  const subName = (rawSub.toLowerCase().includes('english') || rawSub.toLowerCase().includes('eng')) ? 'English' : (rawSub.toLowerCase().includes('cre') || rawSub.toLowerCase().includes('religious') || rawSub.toLowerCase().includes('ire') || rawSub.toLowerCase().includes('hre')) ? 'Religious (CRE)' : rawSub;
                  csvRows.push(`"${subName}","${s.meanScore ?? ''}","${s.grade ?? ''}","${s.studentsCount ?? ''}"`);
                });
                csvRows.push('');

                csvRows.push('"--- CLASS RESULTS BREAKDOWN ---"');
                const subHeaders = (subjectsList || []).map((sub: any) => {
                  const rawSub = typeof sub === 'string' ? sub : (sub.subjectName || sub.name || sub.subject || sub.label || '');
                  const name = (rawSub.toLowerCase().includes('english') || rawSub.toLowerCase().includes('eng')) ? 'English' : (rawSub.toLowerCase().includes('cre') || rawSub.toLowerCase().includes('religious') || rawSub.toLowerCase().includes('ire') || rawSub.toLowerCase().includes('hre')) ? 'Religious (CRE)' : rawSub;
                  return name;
                });
                csvRows.push(`"Rank","Assessment No","Student Name","Grade","Stream",${subHeaders.map(h => `"${h}"`).join(',')},"Total Marks","Mean Score","Mean Grade"`);

                filteredStudentResults.forEach((st: any) => {
                  const subMarks = (subjectsList || []).map((sub: any) => {
                    const val = st.scores?.[sub] ?? '';
                    return `"${val}"`;
                  });
                  csvRows.push(`"${st.rank || ''}","${st.assessmentNo || ''}","${st.name || ''}","${grade || ''}","${st.stream || ''}",${subMarks.join(',')},"${st.totalMarks || ''}","${st.meanScore || ''}","${st.level || ''}"`);
                });

                const bom = '\uFEFF';
                const blob = new Blob([bom + csvRows.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
                const url = URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = url;
                const cleanYear = (academicYear || '2026').replace(/[^a-zA-Z0-9]/g, '_');
                const cleanTerm = (term || 'Term_3').replace(/[^a-zA-Z0-9]/g, '_');
                const cleanGrade = (grade || 'Grade_4').replace(/[^a-zA-Z0-9]/g, '_');
                const cleanExam = (examType || 'End_Term_Exam').replace(/[^a-zA-Z0-9]/g, '_');
                a.download = `munyaka-results-${cleanYear}-${cleanTerm}-${cleanGrade}-${cleanExam}.csv`;
                document.body.appendChild(a);
                a.click();
                document.body.removeChild(a);
                URL.revokeObjectURL(url);
                showSuccess("Results exported successfully as CSV.");
              } catch (err: any) {
                console.error('Failed to export CSV results:', err);
                showError(`Failed to export results: ${err?.message || 'Unknown error'}`);
              }
            }}
            disabled={studentResults.length === 0}
            className="gap-2"
          >
            <Download className="h-4 w-4" /> Download Results
          </Button>
          <Button variant="outline" onClick={() => window.print()} className="gap-2">
            <Printer className="h-4 w-4" /> Print Report
          </Button>
        </div>
      </div>

      {/* Filter Bar */}
      <div className="bg-white dark:bg-slate-800 p-4 rounded-xl shadow-sm border border-slate-200 dark:border-slate-700 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
        <div>
          <label className="text-xs font-semibold text-slate-500 mb-1 block">Academic Year</label>
          <Select value={academicYear} onValueChange={setAcademicYear}>
            <SelectTrigger>
              <SelectValue placeholder="Academic Year" />
            </SelectTrigger>
            <SelectContent>
              {availableAcademicYears.map((yr: string) => (
                <SelectItem key={yr} value={yr}>
                  {yr}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div>
          <label className="text-xs font-semibold text-slate-500 mb-1 block">Term / Period</label>
          <Select value={term} onValueChange={setTerm}>
            <SelectTrigger>
              <SelectValue placeholder="Term" />
            </SelectTrigger>
            <SelectContent>
              {availableTerms.map((t: string) => (
                <SelectItem key={t} value={t}>
                  {t}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div>
          <label className="text-xs font-semibold text-slate-500 mb-1 block">Exam Type</label>
          <Select value={examType} onValueChange={persistExamType}>
            <SelectTrigger>
              <SelectValue placeholder="Exam Type" />
            </SelectTrigger>
            <SelectContent>
              {dynamicExamTypes.map((ex: any) => (
                <SelectItem key={ex.id} value={ex.id}>
                  {ex.title || ex.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div>
          <label className="text-xs font-semibold text-slate-500 mb-1 block">Grade</label>
          <Select value={grade} onValueChange={(val) => { setGrade(val); setStream('all'); }}>
            <SelectTrigger>
              <SelectValue placeholder="Grade" />
            </SelectTrigger>
            <SelectContent>
              {availableGrades.map((g: string) => (
                <SelectItem key={g} value={g}>
                  {g}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div>
          <label className="text-xs font-semibold text-slate-500 mb-1 block">Stream</label>
          <Select value={stream} onValueChange={setStream}>
            <SelectTrigger>
              <SelectValue placeholder="Stream" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">Combined (All Streams)</SelectItem>
              {availableStreamsForGrade.filter(Boolean).map((st: string) => (
                <SelectItem key={st} value={st}>
                  {st}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      {studentResults.length === 0 && (
        <div className="bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 rounded-xl p-6 text-center text-amber-800 dark:text-amber-200">
          <p className="font-semibold text-base">No marks recorded for this academic year ({academicYear}), term ({term}), and exam type ({examType}).</p>
          <p className="text-sm mt-1 text-amber-600 dark:text-amber-400">Please enter marks in the Mark Entry section or select an academic year and exam type that has recorded assessments.</p>
        </div>
      )}

      {/* Summary Metrics */}
      <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
        <div className="bg-white dark:bg-slate-800 p-4 rounded-xl border border-slate-200 dark:border-slate-700 shadow-sm">
          <p className="text-sm font-medium text-slate-500 dark:text-slate-400">Students Ranked</p>
          <h4 className="text-2xl font-bold text-slate-800 dark:text-slate-100 mt-1">{studentResults.length}</h4>
        </div>
        <div className="bg-white dark:bg-slate-800 p-4 rounded-xl border border-slate-200 dark:border-slate-700 shadow-sm">
          <p className="text-sm font-medium text-slate-500 dark:text-slate-400">Class Mean Score</p>
          <h4 className="text-2xl font-bold text-indigo-600 dark:text-indigo-400 mt-1">
            {studentResults.length > 0 ? (Math.round((studentResults.reduce((acc: number, curr: any) => acc + curr.meanScore, 0) / studentResults.length) * 10) / 10) : 0}%
          </h4>
        </div>
        <div className="bg-white dark:bg-slate-800 p-4 rounded-xl border border-slate-200 dark:border-slate-700 shadow-sm">
          <p className="text-sm font-medium text-slate-500 dark:text-slate-400">Class Mean Grade</p>
          <h4 className="text-2xl font-bold text-emerald-600 dark:text-emerald-400 mt-1">
            {(() => {
              if (studentResults.length === 0) return 'N/A';
              const overallMean = studentResults.reduce((acc: number, curr: any) => acc + curr.meanScore, 0) / studentResults.length;
              if (overallMean >= 80) return 'EE (Exceeding)';
              if (overallMean >= 65) return 'ME (Meeting)';
              if (overallMean >= 50) return 'AE (Approaching)';
              return 'BE (Below)';
            })()}
          </h4>
        </div>
        <div className="bg-white dark:bg-slate-800 p-4 rounded-xl border border-slate-200 dark:border-slate-700 shadow-sm">
          <p className="text-sm font-medium text-slate-500 dark:text-slate-400">Top Student</p>
          <h4 className="text-xl font-bold text-slate-800 dark:text-slate-100 mt-1 truncate">
            {studentResults.length > 0 ? studentResults[0].name : 'N/A'}
          </h4>
        </div>
      </div>

      <Tabs defaultValue="rankings" className="space-y-6">
        <TabsList className="bg-white dark:bg-slate-800 p-1 border border-slate-200 dark:border-slate-700 rounded-xl">
          <TabsTrigger value="rankings">Subject Rankings</TabsTrigger>
          <TabsTrigger value="breakdown">Class Results Breakdown</TabsTrigger>
        </TabsList>

        <TabsContent value="rankings" className="space-y-6">
          <div className="bg-white dark:bg-slate-800 rounded-xl border border-slate-200 dark:border-slate-700 shadow-sm overflow-hidden">
            <div className="p-4 border-b border-slate-200 dark:border-slate-700 flex justify-between items-center">
              <h3 className="font-bold text-slate-800 dark:text-white">Subject Performance Rankings</h3>
            </div>
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Subject / Learning Area</TableHead>
                    <TableHead>Students Count</TableHead>
                    <TableHead>Top Student</TableHead>
                    <TableHead>Top Score</TableHead>
                    <TableHead>Mean Score</TableHead>
                    <TableHead>Grade</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {(subjectRankings || []).map((sr: any) => {
                    const rawSub = sr.subjectName || sr.name || sr.subject || sr.label || '';
                    const dispSub = (rawSub.toLowerCase().includes('english') || rawSub.toLowerCase().includes('eng')) ? 'English' : (rawSub.toLowerCase().includes('cre') || rawSub.toLowerCase().includes('religious') || rawSub.toLowerCase().includes('ire') || rawSub.toLowerCase().includes('hre')) ? 'Religious (CRE)' : rawSub;
                    return (
                      <TableRow key={sr.subject}>
                        <TableCell className="font-semibold text-slate-800 dark:text-white">{dispSub}</TableCell>
                        <TableCell>{sr.studentsCount}</TableCell>
                        <TableCell>{sr.topStudent}</TableCell>
                        <TableCell className="font-medium text-indigo-600 dark:text-indigo-400">{sr.topScore}%</TableCell>
                        <TableCell className="font-bold">{sr.meanScore}%</TableCell>
                        <TableCell>
                          <Badge variant={sr.grade === 'EE' ? 'default' : 'secondary'}>{sr.grade}</Badge>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          </div>
        </TabsContent>

        <TabsContent value="breakdown" className="space-y-6">
          <div className="bg-white dark:bg-slate-800 rounded-xl border border-slate-200 dark:border-slate-700 shadow-sm overflow-hidden">
            <div className="p-4 border-b border-slate-200 dark:border-slate-700 flex flex-col sm:flex-row justify-between items-center gap-4">
              <h3 className="font-bold text-slate-800 dark:text-white">Class Results Breakdown</h3>
              <div className="relative w-full sm:w-72">
                <Search className="absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
                <Input 
                  placeholder="Search student or admission no..." 
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  className="pl-9"
                />
              </div>
            </div>
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="w-16">Rank</TableHead>
                    <TableHead>Student Name</TableHead>
                    <TableHead>Adm No</TableHead>
                    {learningAreas.map((subject: string) => {
                      const dispSub = (subject.toLowerCase().includes('english') || subject.toLowerCase().includes('eng')) ? 'English' : (subject.toLowerCase().includes('cre') || subject.toLowerCase().includes('religious') || subject.toLowerCase().includes('ire') || subject.toLowerCase().includes('hre')) ? 'Religious (CRE)' : subject;
                      return (
                        <TableHead key={subject} className="text-center">{dispSub.split(' ')[0]}</TableHead>
                      );
                    })}
                    <TableHead className="text-center font-bold">Total</TableHead>
                    <TableHead className="text-center font-bold">Mean</TableHead>
                    <TableHead className="text-center">Level</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {filteredStudentResults.length === 0 ? (
                    <TableRow>
                      <TableCell colSpan={learningAreas.length + 6} className="text-center py-8 text-slate-500">
                        No student marks found matching the selected filters.
                      </TableCell>
                    </TableRow>
                  ) : (
                    filteredStudentResults.map((result: any, index: number) => (
                      <TableRow key={result.studentId}>
                        <TableCell className="font-bold text-center">#{result.rank}</TableCell>
                        <TableCell className="font-medium text-slate-900 dark:text-white">{result.name}</TableCell>
                        <TableCell className="text-slate-500 text-xs">{result.assessmentNo}</TableCell>
                        {learningAreas.map((subject: string) => (
                          <TableCell key={subject} className="text-center">
                            {result.scores[subject] !== undefined ? result.scores[subject] : '-'}
                          </TableCell>
                        ))}
                        <TableCell className="text-center font-bold">{result.totalMarks}</TableCell>
                        <TableCell className="text-center font-bold text-indigo-600 dark:text-indigo-400">{result.meanScore}%</TableCell>
                        <TableCell className="text-center">
                          <Badge variant={result.level === 'EE' ? 'default' : 'outline'}>{result.level}</Badge>
                        </TableCell>
                      </TableRow>
                    ))
                  )}
                </TableBody>
              </Table>
            </div>
          </div>
        </TabsContent>
      </Tabs>
    </div>
  );
};

export default ResultsAnalysis;
