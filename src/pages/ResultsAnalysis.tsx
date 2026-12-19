import React, { useState, useMemo, useEffect } from 'react';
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
  const normYear = String(selectedYear || '').trim();
  const normTerm = normalizeTermValue(selectedTerm).toLowerCase().replace(/[^a-z0-9]/g, '');
  const normExamTitle = String(selectedExamType || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const normExamId = String(selectedExamTypeId || '').trim();

  if (studentId && savedMarks[studentId]?.[subjectId]) {
    const parsed = parseInt(savedMarks[studentId][subjectId], 10);
    if (!isNaN(parsed)) return parsed;
  }
  if (admissionNumber && savedMarks[admissionNumber]?.[subjectId]) {
    const parsed = parseInt(savedMarks[admissionNumber][subjectId], 10);
    if (!isNaN(parsed)) return parsed;
  }

  for (let i = 0; i < allMarksRecords.length; i++) {
    const record = allMarksRecords[i];
    if (!record) continue;

    const rYear = String(record.academicYear || record.year || '').trim();
    if (normYear && rYear && rYear !== normYear) {
      continue;
    }

    const rTermClean = normalizeTermValue(record.term || '').toLowerCase().replace(/[^a-z0-9]/g, '');
    if (normTerm && rTermClean && !rTermClean.includes(normTerm) && !normTerm.includes(rTermClean)) {
      continue;
    }

    const rExamId = String(record.examTypeId || record.examId || '').trim();
    const rExamTitle = String(record.examType || record.examName || record.title || '').toLowerCase().replace(/[^a-z0-9]/g, '');

    if (normExamId && rExamId) {
      if (rExamId !== normExamId) {
        continue;
      }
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

  return null;
};

export const ResultsAnalysis: React.FC = () => {
  const [academicYear, setAcademicYear] = useState('2025');
  const [term, setTerm] = useState('Term 1');
  const [examType, setExamType] = useState('Mid Term Exam');
  const [grade, setGrade] = useState('Grade 4');
  const [stream, setStream] = useState('all');
  const [searchTerm, setSearchTerm] = useState('');

  const [students, setStudents] = useState<any[]>([]);
  const [activeExamTypes, setActiveExamTypes] = useState<any[]>([]);
  const [savedMarks, setSavedMarks] = useState<Record<string, Record<string, string>>>({});
  const [allMarksRecords, setAllMarksRecords] = useState<any[]>([]);
  const [gradesConfig, setGradesConfig] = useState(() => readGradesAndStreams());

  // FULLY DYNAMIC TERMS EXTRACTED FROM CONFIGURED SETTINGS OR EXAMS
  const availableTerms = useMemo(() => {
    const termsSet = new Set<string>();
    
    try {
      const storedSettings = localStorage.getItem('munyaka_school_settings');
      if (storedSettings) {
        const parsed = JSON.parse(storedSettings);
        if (parsed.currentTerm) termsSet.add(normalizeTermValue(parsed.currentTerm));
        if (parsed.activeTerm) termsSet.add(normalizeTermValue(parsed.activeTerm));
        if (Array.isArray(parsed.terms)) {
          parsed.terms.forEach((t: any) => termsSet.add(normalizeTermValue(typeof t === 'string' ? t : (t.name || t.term || ''))));
        }
      }
    } catch (e) {}

    const storedActiveTerm = localStorage.getItem('munyaka_active_term') || localStorage.getItem('activeTerm');
    if (storedActiveTerm) termsSet.add(normalizeTermValue(storedActiveTerm));

    activeExamTypes.forEach((ex: any) => {
      if (ex.term) termsSet.add(normalizeTermValue(ex.term));
    });

    allMarksRecords.forEach((rec: any) => {
      if (rec.term) termsSet.add(normalizeTermValue(rec.term));
    });

    // Also check munyaka_exam_types in localStorage directly
    try {
      const storedExams = localStorage.getItem('munyaka_exam_types');
      if (storedExams) {
        const parsedExams = JSON.parse(storedExams);
        if (Array.isArray(parsedExams)) {
          parsedExams.forEach((ex: any) => {
            if (ex.term) termsSet.add(normalizeTermValue(ex.term));
          });
        }
      }
    } catch (e) {}

    if (termsSet.size === 0) {
      termsSet.add('Term 1');
      termsSet.add('Term 2');
      termsSet.add('Term 3');
    }

    return Array.from(termsSet).filter(Boolean);
  }, [activeExamTypes, allMarksRecords]);

  useEffect(() => {
    try {
      const storedStudents = localStorage.getItem('munyaka_students');
      if (storedStudents) setStudents(JSON.parse(storedStudents));

      setGradesConfig(readGradesAndStreams());

      const storedExams = localStorage.getItem('munyaka_exam_types');
      if (storedExams) {
        try {
          const parsedExams = JSON.parse(storedExams);
          if (Array.isArray(parsedExams) && parsedExams.length > 0) {
            setActiveExamTypes(parsedExams);
          }
        } catch (e) {}
      }
      if (!activeExamTypes || activeExamTypes.length === 0) {
        setActiveExamTypes([
          { id: 'exam-1', title: 'Mid Term Exam', term: 'Term 1' },
          { id: 'exam-2', title: 'End Term Exam', term: 'Term 1' }
        ]);
      }

      const storedMarksData = localStorage.getItem('munyaka_marks');
      if (storedMarksData) setSavedMarks(JSON.parse(storedMarksData));

      const storedRecords = localStorage.getItem('munyaka_marks_records');
      if (storedRecords) {
        setAllMarksRecords(JSON.parse(storedRecords));
      } else {
        const legacyRecords = [];
        for (let i = 0; i < localStorage.length; i++) {
          const key = localStorage.key(i);
          if (key && key.startsWith('munyaka_marks_')) {
            try {
              const val = JSON.parse(localStorage.getItem(key) || '{}');
              legacyRecords.push(val);
            } catch (e) {}
          }
        }
        setAllMarksRecords(legacyRecords);
      }

      // Initialize default term to the first available dynamic term if current is not in list
      const termsList = Array.from(availableTerms);
      if (termsList.length > 0 && !termsList.includes(term)) {
        setTerm(termsList[0]);
      }
    } catch (e) {
      console.error(e);
    }
  }, [availableTerms]);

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
      return [
        { id: 'exam-1', title: 'Mid Term Exam', term: term },
        { id: 'exam-2', title: 'End Term Exam', term: term },
        { id: 'exam-3', title: 'Opening Assessment', term: term },
        { id: 'exam-4', title: 'Continuous Assessment Test (CAT)', term: term }
      ];
    }
    return activeExamTypes;
  }, [activeExamTypes, term]);

  const learningAreas = useMemo(() => {
    return [
      'Mathematics',
      'English Language',
      'Kiswahili',
      'Science & Technology',
      'Social Studies',
      'Creative Arts',
      'Religious Education'
    ];
  }, []);

  const defensiveFiltered = useMemo(() => {
    return students.filter((s: any) => {
      const sGrade = String(s.grade || s.class || '').toLowerCase();
      const targetGrade = String(grade || '').toLowerCase();
      if (sGrade && targetGrade && !sGrade.includes(targetGrade) && !targetGrade.includes(sGrade)) {
        return false;
      }
      if (stream && stream !== 'all') {
        const sStream = String(s.stream || '').toLowerCase();
        if (sStream && !sStream.includes(stream.toLowerCase())) return false;
      }
      return true;
    });
  }, [students, grade, stream]);

  const studentResults = useMemo(() => {
    const selectedExamObj = dynamicExamTypes.find((t: any) => t.title === examType || t.id === examType || t.name === examType);
    const selectedExamId = selectedExamObj?.id || examType;

    const rawResults = defensiveFiltered.map((student: any) => {
      const scores: Record<string, number> = {};
      let total = 0;
      let validScoresCount = 0;
      
      learningAreas.forEach((area: string) => {
        const score = getScoreForStudentSubject(
          student.id,
          student.name,
          String(student.admissionNumber || student.admNo || ''),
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
    }).filter((res: any) => res.hasMarks);

    rawResults.sort((a, b) => b.meanScore - a.meanScore);
    return rawResults.map((res, idx) => ({ ...res, rank: idx + 1 }));
  }, [defensiveFiltered, learningAreas, savedMarks, allMarksRecords, academicYear, term, examType, dynamicExamTypes]);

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
  }, [learningAreas, studentResults]);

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
            Strict assessment analysis filtered by flexible academic years, terms, exam types, grades, and streams.
          </p>
        </div>
        <div className="flex items-center gap-3">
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
          <Select value={examType} onValueChange={setExamType}>
            <SelectTrigger>
              <SelectValue placeholder="Exam Type" />
            </SelectTrigger>
            <SelectContent>
              {dynamicExamTypes.map((ex: any) => (
                <SelectItem key={ex.id || ex.title} value={ex.title || ex.id}>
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
                  {subjectRankings.map((sr: any) => (
                    <TableRow key={sr.subject}>
                      <TableCell className="font-semibold text-slate-800 dark:text-white">{sr.subject}</TableCell>
                      <TableCell>{sr.studentsCount}</TableCell>
                      <TableCell>{sr.topStudent}</TableCell>
                      <TableCell className="font-medium text-indigo-600 dark:text-indigo-400">{sr.topScore}%</TableCell>
                      <TableCell className="font-bold">{sr.meanScore}%</TableCell>
                      <TableCell>
                        <Badge variant={sr.grade === 'EE' ? 'default' : 'secondary'}>{sr.grade}</Badge>
                      </TableCell>
                    </TableRow>
                  ))}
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
                    {learningAreas.map((subject: string) => (
                      <TableHead key={subject} className="text-center">{subject.split(' ')[0]}</TableHead>
                    ))}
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
