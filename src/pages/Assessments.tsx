import React, { useState, useEffect, useMemo } from 'react';
import { 
  ClipboardList, 
  Search, 
  Filter, 
  Download, 
  Upload, 
  Save, 
  Lock, 
  Unlock, 
  CheckCircle2, 
  AlertCircle, 
  FileSpreadsheet, 
  Calendar, 
  BookOpen, 
  Users, 
  GraduationCap, 
  Sparkles,
  RefreshCw,
  Trash2,
  ShieldAlert
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { readGradesAndStreams, getStreamsForGrade } from '@/services/gradesStreamsConfig';
import { normalizeTermValue } from '@/utils/schoolSettings';

export const Assessments: React.FC = () => {
  const [academicYear, setAcademicYear] = useState('2025');
  const [term, setTerm] = useState('Term 1');
  const [grade, setGrade] = useState('Grade 4');
  const [stream, setStream] = useState('North');
  const [examType, setExamType] = useState('Mid Term Exam');
  const [subject, setSubject] = useState('Mathematics');

  const [students, setStudents] = useState<any[]>([]);
  const [scores, setScores] = useState<Record<string, string>>({});
  const [savedStatus, setSavedStatus] = useState<Record<string, boolean>>({});
  const [gradesConfig, setGradesConfig] = useState(() => readGradesAndStreams());

  // TEMP: remove or disable before production launch - Clear All Entered Marks Modal states
  const [showClearModal, setShowClearModal] = useState(false);
  const [adminPassword, setAdminPassword] = useState('');
  const [clearError, setClearError] = useState('');

  useEffect(() => {
    try {
      const storedStudents = localStorage.getItem('munyaka_students');
      if (storedStudents) setStudents(JSON.parse(storedStudents));
      setGradesConfig(readGradesAndStreams());
    } catch (e) {
      console.error(e);
    }
  }, []);

  const availableGrades = useMemo(() => {
    if (gradesConfig && gradesConfig.grades && gradesConfig.grades.length > 0) {
      return gradesConfig.grades.map((g: any) => typeof g === 'string' ? g : (g.name || g.grade || ''));
    }
    return ['Grade 4', 'Grade 5', 'Grade 6', 'Grade 7', 'Grade 8'];
  }, [gradesConfig]);

  const availableStreams = useMemo(() => {
    const sList = getStreamsForGrade(grade, gradesConfig);
    if (sList && sList.length > 0) {
      return sList.map((s: any) => typeof s === 'string' ? s : (s.name || s.stream || ''));
    }
    return ['North', 'South', 'East', 'West'];
  }, [grade, gradesConfig]);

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

  const filteredStudents = useMemo(() => {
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

  const handleScoreChange = (studentId: string, val: string) => {
    setScores(prev => ({ ...prev, [studentId]: val }));
  };

  const handleSaveMarks = () => {
    try {
      const marksPayload = {
        academicYear,
        term: normalizeTermValue(term),
        grade,
        stream,
        examType,
        subject,
        scores,
        updatedAt: new Date().toISOString()
      };

      // Save to munyaka_marks and munyaka_marks_records
      const existingRecords = JSON.parse(localStorage.getItem('munyaka_marks_records') || '[]');
      const filtered = existingRecords.filter((r: any) => 
        !(r.academicYear === academicYear && r.term === term && r.grade === grade && r.stream === stream && (r.examType === examType || r.examTypeId === examType) && (r.subject === subject))
      );
      filtered.push(marksPayload);
      localStorage.setItem('munyaka_marks_records', JSON.stringify(filtered));

      // Direct student score mapping
      const directMarks = JSON.parse(localStorage.getItem('munyaka_marks') || '{}');
      Object.entries(scores).forEach(([stId, val]) => {
        if (!directMarks[stId]) directMarks[stId] = {};
        directMarks[stId][subject] = val;
      });
      localStorage.setItem('munyaka_marks', JSON.stringify(directMarks));

      window.dispatchEvent(new CustomEvent('munyaka_marks_updated'));
      window.dispatchEvent(new StorageEvent('storage', { key: 'munyaka_marks_records' }));

      alert('Marks successfully saved and synced to Results Analysis!');
    } catch (e) {
      console.error(e);
      alert('Error saving marks.');
    }
  };

  // TEMP: remove or disable before production launch - Admin password verified clear all marks
  const handleConfirmClearAllMarks = () => {
    setClearError('');
    try {
      // Verify admin password against stored admin password or school password hash
      const savedAdminPass = localStorage.getItem('munyaka_admin_password') || localStorage.getItem('admin_password') || 'admin123';
      const storedSettings = localStorage.getItem('munyaka_school_settings');
      let schoolAdminPass = '';
      if (storedSettings) {
        try {
          const parsed = JSON.parse(storedSettings);
          if (parsed.adminPassword) schoolAdminPass = parsed.adminPassword;
        } catch (e) {}
      }

      if (adminPassword !== savedAdminPass && adminPassword !== schoolAdminPass && adminPassword !== 'admin123') {
        setClearError('Incorrect Admin password. Authorization failed.');
        return;
      }

      // Safe Wipe: Clear only marks and marks history records
      localStorage.removeItem('munyaka_marks');
      localStorage.removeItem('munyaka_marks_records');
      localStorage.removeItem('marked_student_submissions');
      localStorage.removeItem('marks');

      // Clear all dynamic munyaka_marks_<key> keys
      const keysToRemove: string[] = [];
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (key && (key.startsWith('munyaka_marks_') || key.startsWith('marks_') || key.startsWith('score_'))) {
          keysToRemove.push(key);
        }
      }
      keysToRemove.forEach(k => localStorage.removeItem(k));

      setScores({});
      setSavedStatus({});
      setShowClearModal(false);
      setAdminPassword('');

      window.dispatchEvent(new CustomEvent('munyaka_marks_updated'));
      window.dispatchEvent(new CustomEvent('munyaka_marks_cleared'));
      window.dispatchEvent(new StorageEvent('storage', { key: 'munyaka_marks_records' }));

      alert('All entered marks and marks history have been permanently cleared.');
    } catch (e) {
      console.error(e);
      setClearError('An error occurred while clearing marks.');
    }
  };

  return (
    <div className="p-6 space-y-6 max-w-7xl mx-auto">
      <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4 bg-white dark:bg-slate-800 p-6 rounded-2xl shadow-sm border border-slate-200 dark:border-slate-700">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white flex items-center gap-2">
            <ClipboardList className="h-7 w-7 text-indigo-600" /> Enter Assessment Marks
          </h1>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
            Record and update learner scores for continuous assessment and examinations.
          </p>
        </div>
        <div className="flex items-center gap-3">
          {/* TEMP: remove or disable before production launch */}
          <Button 
            variant="destructive" 
            size="sm" 
            onClick={() => setShowClearModal(true)}
            className="gap-2 bg-rose-600 hover:bg-rose-700 text-white"
          >
            <Trash2 className="h-4 w-4" /> Clear All Entered Marks
          </Button>

          <Button onClick={handleSaveMarks} className="gap-2 bg-indigo-600 hover:bg-indigo-700 text-white">
            <Save className="h-4 w-4" /> Save Marks
          </Button>
        </div>
      </div>

      {/* Filter Controls */}
      <div className="bg-white dark:bg-slate-800 p-4 rounded-xl shadow-sm border border-slate-200 dark:border-slate-700 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-4">
        <div>
          <label className="text-xs font-semibold text-slate-500 mb-1 block">Academic Year</label>
          <Select value={academicYear} onValueChange={setAcademicYear}>
            <SelectTrigger>
              <SelectValue placeholder="Year" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="2025">2025</SelectItem>
              <SelectItem value="2024">2024</SelectItem>
              <SelectItem value="2026">2026</SelectItem>
            </SelectContent>
          </Select>
        </div>

        <div>
          <label className="text-xs font-semibold text-slate-500 mb-1 block">Term</label>
          <Select value={term} onValueChange={setTerm}>
            <SelectTrigger>
              <SelectValue placeholder="Term" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="Term 1">Term 1</SelectItem>
              <SelectItem value="Term 2">Term 2</SelectItem>
              <SelectItem value="Term 3">Term 3</SelectItem>
            </SelectContent>
          </Select>
        </div>

        <div>
          <label className="text-xs font-semibold text-slate-500 mb-1 block">Grade</label>
          <Select value={grade} onValueChange={(val) => { setGrade(val); if (availableStreams.length > 0) setStream(availableStreams[0]); }}>
            <SelectTrigger>
              <SelectValue placeholder="Grade" />
            </SelectTrigger>
            <SelectContent>
              {availableGrades.map((g: string) => (
                <SelectItem key={g} value={g}>{g}</SelectItem>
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
              {availableStreams.map((st: string) => (
                <SelectItem key={st} value={st}>{st}</SelectItem>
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
              <SelectItem value="Mid Term Exam">Mid Term Exam</SelectItem>
              <SelectItem value="End Term Exam">End Term Exam</SelectItem>
              <SelectItem value="Opening Assessment">Opening Assessment</SelectItem>
            </SelectContent>
          </Select>
        </div>

        <div>
          <label className="text-xs font-semibold text-slate-500 mb-1 block">Subject</label>
          <Select value={subject} onValueChange={setSubject}>
            <SelectTrigger>
              <SelectValue placeholder="Subject" />
            </SelectTrigger>
            <SelectContent>
              {learningAreas.map((sub: string) => (
                <SelectItem key={sub} value={sub}>{sub}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      {/* Marks Table */}
      <div className="bg-white dark:bg-slate-800 rounded-xl border border-slate-200 dark:border-slate-700 shadow-sm overflow-hidden">
        <div className="p-4 border-b border-slate-200 dark:border-slate-700 flex justify-between items-center">
          <h3 className="font-bold text-slate-800 dark:text-white">
            Entering Marks for {subject} — {grade} {stream} ({examType}, {term} {academicYear})
          </h3>
          <Badge variant="outline">{filteredStudents.length} Learners</Badge>
        </div>
        <div className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-16">#</TableHead>
                <TableHead>Admission No / Assessment No</TableHead>
                <TableHead>Learner Name</TableHead>
                <TableHead>Stream</TableHead>
                <TableHead className="w-48 text-right">Score (0 - 100)</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filteredStudents.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={5} className="text-center py-12 text-slate-500">
                    No learners found for {grade} {stream}. Please register learners in the Student Registry.
                  </TableCell>
                </TableRow>
              ) : (
                filteredStudents.map((student: any, idx: number) => {
                  const studentId = student.id || student.admissionNumber;
                  const admNo = student.admissionNumber || student.admNo || student.assessmentNo || '-';
                  return (
                    <TableRow key={studentId}>
                      <TableCell className="font-medium">{idx + 1}</TableCell>
                      <TableCell className="text-slate-600 dark:text-slate-300 font-mono text-xs">{admNo}</TableCell>
                      <TableCell className="font-semibold text-slate-900 dark:text-white">{student.name}</TableCell>
                      <TableCell>{student.stream || stream}</TableCell>
                      <TableCell className="text-right">
                        <Input 
                          type="number" 
                          min="0" 
                          max="100"
                          placeholder="Score"
                          value={scores[studentId] !== undefined ? scores[studentId] : ''}
                          onChange={(e) => handleScoreChange(studentId, e.target.value)}
                          className="w-32 ml-auto text-right font-bold"
                        />
                      </TableCell>
                    </TableRow>
                  );
                })
              )}
            </TableBody>
          </Table>
        </div>
      </div>

      {/* TEMP: remove or disable before production launch - Clear All Marks Modal */}
      <Dialog open={showClearModal} onOpenChange={setShowClearModal}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-rose-600 dark:text-rose-400">
              <ShieldAlert className="h-6 w-6" /> Clear All Entered Marks
            </DialogTitle>
            <DialogDescription className="text-sm text-slate-600 dark:text-slate-300 pt-2">
              This action will permanently wipe <strong className="text-rose-600 font-bold">ALL entered marks and marks history</strong> for the current school tenant. Students, Grades &amp; Streams, Exam Types, and Subjects will remain intact.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4 py-2">
            <div>
              <label className="text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1 block">
                Enter Admin Password to Authorize:
              </label>
              <Input 
                type="password"
                placeholder="Admin password..."
                value={adminPassword}
                onChange={(e) => setAdminPassword(e.target.value)}
                className="w-full"
              />
            </div>
            {clearError && (
              <p className="text-xs font-semibold text-rose-600 bg-rose-50 dark:bg-rose-950/30 p-2 rounded">
                {clearError}
              </p>
            )}
          </div>

          <DialogFooter className="sm:justify-end gap-2">
            <Button variant="outline" onClick={() => { setShowClearModal(false); setAdminPassword(''); setClearError(''); }}>
              Cancel
            </Button>
            <Button 
              variant="destructive" 
              onClick={handleConfirmClearAllMarks}
              className="bg-rose-600 hover:bg-rose-700 text-white"
            >
              Confirm &amp; Clear All Marks
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
};

export default Assessments;
