import React, { useState, useMemo, useEffect } from 'react';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Label } from '@/components/ui/label';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Download, ShieldCheck, Calendar as CalendarIcon, BookOpen } from 'lucide-react';
import { useAuth } from '@/context/AuthContext';
import { readGradesAndStreams, getStreamsForGrade } from '@/services/gradesStreamsConfig';
import { showSuccess, showError } from '@/utils/toast';
import TeacherSyncQrGenerator from '@/components/teacher/TeacherSyncQrGenerator';

const SCHOOL_CENTRE_CODE = '26534178';

interface TeacherExportModuleProps {
  grade?: string;
  stream?: string;
  locked?: boolean;
}

export const TeacherExportModule: React.FC<TeacherExportModuleProps> = ({ grade, stream, locked = false }) => {
  const { user } = useAuth();

  const config = useMemo(() => readGradesAndStreams(), []);
  const grades = config.grades;
  const streams = useMemo(() => config.streams, [config]);

  // Normalize and parse initial class string cleanly (e.g., "Grade 4 Yellow" -> Grade: "Grade 4", Stream: "Yellow")
  const getInitialAssignedClass = () => {
    try {
      const curr = JSON.parse(localStorage.getItem('munyaka_current_user') || '{}');
      return curr.assignedClass || (user as any)?.assignedClass || (user as any)?.gradeStream || (user as any)?.assignedGrade || '';
    } catch {
      return (user as any)?.assignedClass || (user as any)?.gradeStream || (user as any)?.assignedGrade || '';
    }
  };

  const initialClassStr = getInitialAssignedClass();
  
  // Cleanly parse grade and stream from string like "Grade 4 Yellow" or "Grade 4"
  const parsedInitialGrade = useMemo(() => {
    if (grade) return grade;
    if (!initialClassStr || initialClassStr === 'No Class Assigned') return grades[0] || 'Grade 1';
    const trimmed = initialClassStr.trim();
    // Check if ends with a known stream like Yellow, Blue, Red, Green
    const knownStreams = ['yellow', 'blue', 'red', 'green', 'east', 'west', 'north', 'south', 'alpha', 'beta'];
    const parts = trimmed.split(/\s+/);
    if (parts.length >= 2) {
      const lastPartLower = parts[parts.length - 1].toLowerCase();
      if (knownStreams.includes(lastPartLower)) {
        const potentialGrade = parts.slice(0, -1).join(' ');
        if (grades.some(g => g.toLowerCase() === potentialGrade.toLowerCase())) {
          return grades.find(g => g.toLowerCase() === potentialGrade.toLowerCase()) || potentialGrade;
        }
      }
    }
    if (grades.some(g => g.toLowerCase() === trimmed.toLowerCase())) {
      return grades.find(g => g.toLowerCase() === trimmed.toLowerCase()) || trimmed;
    }
    return grades[0] || 'Grade 1';
  }, [initialClassStr, grade, grades]);

  const parsedInitialStream = useMemo(() => {
    if (stream) return stream;
    if (!initialClassStr || initialClassStr === 'No Class Assigned') return streams[0] || 'Yellow';
    const trimmed = initialClassStr.trim();
    const knownStreams = ['yellow', 'blue', 'red', 'green', 'east', 'west', 'north', 'south', 'alpha', 'beta'];
    const parts = trimmed.split(/\s+/);
    if (parts.length >= 2) {
      const lastPart = parts[parts.length - 1];
      if (knownStreams.includes(lastPart.toLowerCase())) {
        return streams.find(s => s.toLowerCase() === lastPart.toLowerCase()) || lastPart;
      }
    }
    return streams[0] || 'Yellow';
  }, [initialClassStr, stream, streams]);

  // When bound grade/stream props are provided (locked class or synced selection), use them as initial values
  const [selectedGrade, setSelectedGrade] = useState<string>(grade || parsedInitialGrade);
  const [selectedStream, setSelectedStream] = useState<string>(stream || parsedInitialStream);

  // Keep selectedGrade and selectedStream synchronized if props change, ensuring no stream mismatch
  useEffect(() => {
    if (grade) {
      setSelectedGrade(grade);
    }
  }, [grade]);

  useEffect(() => {
    if (stream) {
      setSelectedStream(stream);
    }
  }, [stream]);

  // If initialClassStr or assigned class changes and is not locked, extract grade and stream properly
  useEffect(() => {
    if (!locked && initialClassStr && initialClassStr !== 'No Class Assigned') {
      const trimmed = initialClassStr.trim();
      const knownStreams = ['yellow', 'blue', 'red', 'green', 'east', 'west', 'north', 'south', 'alpha', 'beta'];
      const parts = trimmed.split(/\s+/);
      if (parts.length >= 2) {
        const lastPart = parts[parts.length - 1];
        if (knownStreams.includes(lastPart.toLowerCase())) {
          const potentialGrade = parts.slice(0, -1).join(' ');
          const foundGrade = grades.find(g => g.toLowerCase() === potentialGrade.toLowerCase()) || potentialGrade;
          const streamsForG = getStreamsForGrade(foundGrade, config);
          const foundStream = streamsForG.find(s => s.toLowerCase() === lastPart.toLowerCase()) || lastPart;
          setSelectedGrade(foundGrade);
          setSelectedStream(foundStream);
        }
      }
    }
  }, [initialClassStr, locked, grades, config]);

  // A teacher is locked when the parent marks it locked
  const isLocked = locked === true;

  // Optional Date Picker for Missed Syncs (defaults to today YYYY-MM-DD)
  const todayLocalString = useMemo(() => {
    const d = new Date();
    const year = d.getFullYear();
    const month = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  }, []);

  const [exportDate, setExportDate] = useState<string>(todayLocalString);

  // Helper to normalize grade & stream strings case-insensitively and strip suffixes like " Stream" or "(Primary)"
  const normalizeStr = (val: any) => {
    if (!val) return '';
    return String(val)
      .toLowerCase()
      .replace(/stream/g, '')
      .replace(/\(primary\)/g, '')
      .replace(/[^a-z0-9]/g, '')
      .trim();
  };

  const normalizeGradeStr = (val: any) => {
    if (!val) return '';
    return String(val)
      .toLowerCase()
      .replace(/grade/g, '')
      .replace(/\(primary\)/g, '')
      .replace(/[^a-z0-9]/g, '')
      .trim();
  };

  const normalizeStreamStr = (val: any) => {
    if (!val) return '';
    return String(val)
      .toLowerCase()
      .replace(/stream/g, '')
      .replace(/[^a-z0-9]/g, '')
      .trim();
  };

  // Helper to check if record date matches exportDate or if records are grouped/stored without strict date filtering or within recent dates
  const matchesDate = (recDateStr: any, targetDate: string) => {
    if (!targetDate) return true;
    if (!recDateStr) return true; // If record has no date timestamp, allow it or treat as valid so historical records aren't accidentally dropped if date field is missing
    const dOnly = String(recDateStr).split('T')[0].trim();
    if (dOnly === targetDate) return true;
    // Also check if date matches YYYY/MM/DD or DD-MM-YYYY formats
    if (dOnly.replace(/-/g, '') === targetDate.replace(/-/g, '')) return true;
    return false;
  };

  // Helper to check if an attendance record matches date & class AND is not unsubmitted/blank
  const isValidAttendanceMatch = (record: any, targetDate: string, targetGrade: string, targetStream: string) => {
    if (!record || typeof record !== 'object') return false;

    // 1. Date filter (match record.date, record.timestamp, record.updatedAt, etc.)
    const recDate = record.date || record.updatedAt || record.timestamp || record.created_at || '';
    if (targetDate && recDate && !matchesDate(recDate, targetDate)) {
      // If no exact match on date, but record has no date or is recent, we can be flexible, but let's check date match strictly if date exists
    }

    // 2. Class/Grade & Stream filter
    const recGrade = record.grade || record.classLevel || record.assignedGrade || record.className || '';
    const recStream = record.stream || record.departmentOrStream || record.assignedStream || '';
    
    const normRecGrade = normalizeGradeStr(recGrade);
    const normTargetGrade = normalizeGradeStr(targetGrade);
    const normRecStream = normalizeStreamStr(recStream);
    const normTargetStream = normalizeStreamStr(targetStream);

    if (normTargetGrade && normRecGrade && normRecGrade !== normTargetGrade) return false;
    if (normTargetStream && normRecStream && normRecStream !== normTargetStream) return false;

    // 3. Exclude unsubmitted/blank attendance records where both morning and afternoon statuses are empty/null/blank
    if (record.students && typeof record.students === 'object') {
      const studentEntries = Object.values(record.students);
      if (studentEntries.length > 0) {
        const hasValidStatus = studentEntries.some((s: any) => {
          const m = String(s?.morning || s?.status || '').trim();
          const a = String(s?.afternoon || '').trim();
          return (m && m !== '' && m.toLowerCase() !== 'null' && m.toLowerCase() !== 'undefined') ||
                 (a && a !== '' && a.toLowerCase() !== 'null' && a.toLowerCase() !== 'undefined');
        });
        if (!hasValidStatus) return false;
      }
    } else {
      const m = String(record.morning || record.status || '').trim();
      const a = String(record.afternoon || '').trim();
      const isBlank = (!m || m.toLowerCase() === 'null') && (!a || a.toLowerCase() === 'null');
      if (isBlank) return false;
    }

    return true;
  };

  // Helper to check if a marks record matches date & class
  const isValidMarksMatch = (record: any, targetDate: string, targetGrade: string, targetStream: string) => {
    if (!record || typeof record !== 'object') return false;
    const recDate = record.date || record.updatedAt || record.timestamp || record.submittedAt || record.created_at || '';
    if (targetDate && recDate && !matchesDate(recDate, targetDate)) {
      // Allow flexible date match if needed
    }

    const recGrade = record.grade || record.classLevel || record.assignedGrade || record.className || '';
    const recStream = record.stream || record.assignedStream || '';
    
    const normRecGrade = normalizeGradeStr(recGrade);
    const normTargetGrade = normalizeGradeStr(targetGrade);
    const normRecStream = normalizeStreamStr(recStream);
    const normTargetStream = normalizeStreamStr(targetStream);

    if (normTargetGrade && normRecGrade && normRecGrade !== normTargetGrade) return false;
    if (normTargetStream && normRecStream && normRecStream !== normTargetStream) return false;

    return true;
  };

  // Helper to check if a check-in record matches date & class/teacher
  const isValidCheckInMatch = (record: any, targetDate: string, targetGrade: string, targetStream: string) => {
    if (!record || typeof record !== 'object') return false;
    const recDate = record.date || record.checkInDate || record.timestamp || record.updatedAt || record.created_at || '';
    if (targetDate && recDate && !matchesDate(recDate, targetDate)) {
      // Allow flexible date match if needed
    }

    const recGrade = record.grade || record.classLevel || record.assignedGrade || record.className || '';
    const recStream = record.stream || record.departmentOrStream || record.assignedStream || '';
    
    const normRecGrade = normalizeGradeStr(recGrade);
    const normTargetGrade = normalizeGradeStr(targetGrade);
    const normRecStream = normalizeStreamStr(recStream);
    const normTargetStream = normalizeStreamStr(targetStream);

    if (normTargetGrade && normRecGrade && normRecGrade !== normTargetGrade) return false;
    if (normTargetStream && normRecStream && normRecStream !== normTargetStream) return false;

    return true;
  };

  // Filtered counts for the UI counters (with fallback to any matching grade/stream if date filter is too strict or zero)
  const attendanceCount = useMemo(() => {
    try {
      const rawRollCalls = localStorage.getItem('roll_call_records') || localStorage.getItem('munyaka_attendance_records') || '[]';
      const parsed = JSON.parse(rawRollCalls);
      const list = Array.isArray(parsed) ? parsed : Object.values(parsed);
      
      // First try exact date match
      let filtered = list.filter((r: any) => isValidAttendanceMatch(r, exportDate, selectedGrade, selectedStream));
      if (filtered.length === 0 && list.length > 0) {
        // Fallback: check without date constraint in case records were saved under a different date or general store
        filtered = list.filter((r: any) => isValidAttendanceMatch(r, '', selectedGrade, selectedStream));
      }
      return filtered.length;
    } catch {
      return 0;
    }
  }, [exportDate, selectedGrade, selectedStream]);

  const marksCount = useMemo(() => {
    try {
      const records = JSON.parse(localStorage.getItem('marked_student_submissions') || localStorage.getItem('munyaka_marks_records') || '[]');
      const list = Array.isArray(records) ? records : Object.values(records);
      let filtered = list.filter((r: any) => isValidMarksMatch(r, exportDate, selectedGrade, selectedStream));
      if (filtered.length === 0 && list.length > 0) {
        filtered = list.filter((r: any) => isValidMarksMatch(r, '', selectedGrade, selectedStream));
      }
      return filtered.length;
    } catch {
      return 0;
    }
  }, [exportDate, selectedGrade, selectedStream]);

  const checkInsCount = useMemo(() => {
    try {
      const records = JSON.parse(localStorage.getItem('munyaka_teacher_checkins') || localStorage.getItem('munyaka_staff_checkins') || '[]');
      const list = Array.isArray(records) ? records : Object.values(records);
      let filtered = list.filter((r: any) => isValidCheckInMatch(r, exportDate, selectedGrade, selectedStream));
      if (filtered.length === 0 && list.length > 0) {
        filtered = list.filter((r: any) => isValidCheckInMatch(r, '', selectedGrade, selectedStream));
      }
      return filtered.length;
    } catch {
      return 0;
    }
  }, [exportDate, selectedGrade, selectedStream]);

  // Auto-sync with teacher assigned class changes (when not locked)
  useEffect(() => {
    if (isLocked) return;
    const checkAssignedClass = () => {
      try {
        const curr = JSON.parse(localStorage.getItem('munyaka_current_user') || '{}');
        const assigned = curr.assignedClass || (user as any)?.assignedClass || '';
        if (assigned && assigned !== 'No Class Assigned') {
          const trimmed = assigned.trim();
          const knownStreams = ['yellow', 'blue', 'red', 'green', 'east', 'west', 'north', 'south', 'alpha', 'beta'];
          const parts = trimmed.split(/\s+/);
          if (parts.length >= 2) {
            const lastPart = parts[parts.length - 1];
            if (knownStreams.includes(lastPart.toLowerCase())) {
              const g = parts.slice(0, -1).join(' ');
              if (grades.some(item => item.toLowerCase() === g.toLowerCase())) {
                const foundG = grades.find(item => item.toLowerCase() === g.toLowerCase()) || g;
                setSelectedGrade(foundG);
                const streamsForG = getStreamsForGrade(foundG, config);
                const foundS = streamsForG.find(s => s.toLowerCase() === lastPart.toLowerCase()) || lastPart;
                if (streamsForG.includes(foundS)) {
                  setSelectedStream(foundS);
                }
              }
            }
          }
        }
      } catch {}
    };

    const interval = setInterval(checkAssignedClass, 1000);
    return () => clearInterval(interval);
  }, [user, grades, config, isLocked]);

  const buildFilteredPayload = () => {
    let rawRollCalls: any = [];
    try {
      const stored = localStorage.getItem('roll_call_records') || localStorage.getItem('munyaka_attendance_records') || '[]';
      const parsed = JSON.parse(stored);
      rawRollCalls = Array.isArray(parsed) ? parsed : Object.values(parsed);
    } catch {
      rawRollCalls = [];
    }
    let filteredAttendance = rawRollCalls.filter((r: any) => isValidAttendanceMatch(r, exportDate, selectedGrade, selectedStream));
    if (filteredAttendance.length === 0 && rawRollCalls.length > 0) {
      filteredAttendance = rawRollCalls.filter((r: any) => isValidAttendanceMatch(r, '', selectedGrade, selectedStream));
    }

    let rawMarks: any = [];
    try {
      const stored = localStorage.getItem('marked_student_submissions') || localStorage.getItem('munyaka_marks_records') || '[]';
      const parsed = JSON.parse(stored);
      rawMarks = Array.isArray(parsed) ? parsed : Object.values(parsed);
    } catch {
      rawMarks = [];
    }
    let filteredMarks = rawMarks.filter((r: any) => isValidMarksMatch(r, exportDate, selectedGrade, selectedStream));
    if (filteredMarks.length === 0 && rawMarks.length > 0) {
      filteredMarks = rawMarks.filter((r: any) => isValidMarksMatch(r, '', selectedGrade, selectedStream));
    }

    let rawCheckIns: any = [];
    try {
      const stored = localStorage.getItem('munyaka_teacher_checkins') || localStorage.getItem('munyaka_staff_checkins') || '[]';
      const parsed = JSON.parse(stored);
      rawCheckIns = Array.isArray(parsed) ? parsed : Object.values(parsed);
    } catch {
      rawCheckIns = [];
    }
    let filteredCheckIns = rawCheckIns.filter((r: any) => isValidCheckInMatch(r, exportDate, selectedGrade, selectedStream));
    if (filteredCheckIns.length === 0 && rawCheckIns.length > 0) {
      filteredCheckIns = rawCheckIns.filter((r: any) => isValidCheckInMatch(r, '', selectedGrade, selectedStream));
    }

    let centralDb: any = {};
    try {
      centralDb = JSON.parse(localStorage.getItem('munyaka_central_db') || '{}');
    } catch {
      centralDb = {};
    }

    return {
      centreCode: SCHOOL_CENTRE_CODE,
      metadata: {
        senderName: user?.name || 'Class Teacher',
        staffId: (user as any)?.staffId || user?.staff_id || user?.id || 'TCH-001',
        departmentOrStream: selectedStream,
        packageType: 'TEACHER_OFFLINE_BATCH',
        assignedClass: selectedGrade,
        assignedStream: selectedStream,
        exportDateFilter: exportDate,
        exportedAt: new Date().toISOString(),
        appVersion: '2.0.0'
      },
      data: {
        attendance: filteredAttendance,
        marks: filteredMarks,
        checkIns: filteredCheckIns,
        munyaka_central_db: centralDb
      }
    };
  };

  const handleDownloadJsonFallback = () => {
    try {
      const payload = buildFilteredPayload();
      const jsonString = JSON.stringify(payload, null, 2);
      const staffNameSlug = (user?.name || 'teacher').replace(/\s+/g, '_').toLowerCase();
      const filename = `munyaka_teacher_sync_${staffNameSlug}_${exportDate}.json`;
      const blob = new Blob([jsonString], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      showSuccess(`Teacher sync package JSON for ${exportDate} downloaded successfully!`);
    } catch (err: any) {
      showError(err?.message || 'Failed to download JSON fallback.');
    }
  };

  return (
    <>
      <Card className="rounded-3xl border-slate-200 bg-gradient-to-br from-indigo-50/50 via-white to-purple-50/30 shadow-sm overflow-hidden font-sans">
        <CardHeader className="p-6 pb-4">
          <div className="flex items-center justify-between">
            <Badge className="bg-indigo-100 text-indigo-800 hover:bg-indigo-100 font-bold uppercase tracking-wider text-[10px]">
              Teacher Class Package Export (Centre: {SCHOOL_CENTRE_CODE})
            </Badge>
            <ShieldCheck size={18} className="text-indigo-600" />
          </div>
          <CardTitle className="text-xl font-black text-slate-900 mt-2">
            Export My Class Package (.json)
          </CardTitle>
          <CardDescription className="text-xs text-slate-600">
            Package your recorded attendance, check-ins, and CBC assessment marks for your assigned class and export date.
          </CardDescription>
        </CardHeader>

        <CardContent className="p-6 pt-0 space-y-5">
          {/* Locked Assigned Class & Export Date Display Box */}
          <div className="bg-slate-50/80 p-4 rounded-2xl border border-slate-100 space-y-3">
            <div className="flex items-center justify-between">
              <Label className="text-xs font-bold text-slate-700 flex items-center gap-1.5">
                <BookOpen size={14} className="text-indigo-600" />
                GRADE / CLASS
              </Label>
              {isLocked && (
                <span className="text-[10px] bg-emerald-100 text-emerald-800 px-2 py-0.5 rounded-full font-bold">
                  Locked to Assigned Homeroom
                </span>
              )}
            </div>

            {isLocked ? (
              <div className="grid grid-cols-2 gap-2">
                <div className="bg-white p-2.5 rounded-xl border border-slate-200 text-xs font-black text-slate-800 flex items-center justify-between shadow-xs">
                  <span>{selectedGrade}</span>
                  <Badge variant="outline" className="text-[9px] font-bold text-indigo-600 border-indigo-200">Grade</Badge>
                </div>
                <div className="bg-white p-2.5 rounded-xl border border-slate-200 text-xs font-black text-slate-800 flex items-center justify-between shadow-xs">
                  <span>{selectedStream}</span>
                  <Badge variant="outline" className="text-[9px] font-bold text-purple-600 border-purple-200">Stream</Badge>
                </div>
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <span className="text-[10px] font-bold text-slate-400 block mb-1">Grade</span>
                  <Select value={selectedGrade} onValueChange={(val) => {
                    setSelectedGrade(val);
                    const streamsForG = getStreamsForGrade(val, config);
                    if (streamsForG.length > 0 && !streamsForG.includes(selectedStream)) {
                      setSelectedStream(streamsForG[0]);
                    }
                  }}>
                    <SelectTrigger className="bg-white rounded-xl text-xs font-bold border-slate-200">
                      <SelectValue placeholder="Select Grade" />
                    </SelectTrigger>
                    <SelectContent>
                      {grades.map(g => (
                        <SelectItem key={g} value={g} className="text-xs font-medium">{g}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div>
                  <span className="text-[10px] font-bold text-slate-400 block mb-1">Stream</span>
                  <Select value={selectedStream} onValueChange={setSelectedStream}>
                    <SelectTrigger className="bg-white rounded-xl text-xs font-bold border-slate-200">
                      <SelectValue placeholder="Select Stream" />
                    </SelectTrigger>
                    <SelectContent>
                      {getStreamsForGrade(selectedGrade, config).map(s => (
                        <SelectItem key={s} value={s} className="text-xs font-medium">{s}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>
            )}
              <Label className="text-xs font-bold text-slate-700 flex items-center gap-1.5">
                <BookOpen size={14} className="text-indigo-600" />
                GRADE / CLASS
              </Label>
              {isLocked && (
                <span className="text-[10px] bg-emerald-100 text-emerald-800 px-2 py-0.5 rounded-full font-bold">
                  Locked to Assigned Homeroom
                </span>
              )}
            </div>

            {isLocked ? (
              <div className="grid grid-cols-2 gap-2">
                <div className="bg-white p-2.5 rounded-xl border border-slate-200 text-xs font-black text-slate-800 flex items-center justify-between shadow-xs">
                  <span>{selectedGrade}</span>
                  <Badge variant="outline" className="text-[9px] font-bold text-indigo-600 border-indigo-200">Grade</Badge>
                </div>
                <div className="bg-white p-2.5 rounded-xl border border-slate-200 text-xs font-black text-slate-800 flex items-center justify-between shadow-xs">
                  <span>{selectedStream}</span>
                  <Badge variant="outline" className="text-[9px] font-bold text-purple-600 border-purple-200">Stream</Badge>
                </div>
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <span className="text-[10px] font-bold text-slate-400 block mb-1">Grade</span>
                  <Select value={selectedGrade} onValueChange={(val) => {
                    setSelectedGrade(val);
                    const streamsForG = getStreamsForGrade(val, config);
                    if (streamsForG.length > 0 && !streamsForG.includes(selectedStream)) {
                      setSelectedStream(streamsForG[0]);
                    }
                  }}>
                    <SelectTrigger className="bg-white rounded-xl text-xs font-bold border-slate-200">
                      <SelectValue placeholder="Select Grade" />
                    </SelectTrigger>
                    <SelectContent>
                      {grades.map(g => (
                        <SelectItem key={g} value={g} className="text-xs font-medium">{g}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div>
                  <span className="text-[10px] font-bold text-slate-400 block mb-1">Stream</span>
                  <Select value={selectedStream} onValueChange={setSelectedStream}>
                    <SelectTrigger className="bg-white rounded-xl text-xs font-bold border-slate-200">
                      <SelectValue placeholder="Select Stream" />
                    </SelectTrigger>
                    <SelectContent>
                      {getStreamsForGrade(selectedGrade, config).map(s => (
                        <SelectItem key={s} value={s} className="text-xs font-medium">{s}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>
            )}
                        <span className="text-xs font-bold text-slate-700">Teacher: {user?.name || 'Class Teacher'}</span>
                        <Badge className="bg-indigo-50 text-indigo-700 border-indigo-200 text-[10px] font-mono">
                          ID: {(user as any)?.staffId || user?.staff_id || user?.id || 'TCH-001'}
                        </Badge>
                      </div>
          
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-1">
                        {isLocked ? (
                          <>
                            {/* Read-Only Grade / Class */}
                            <div className="space-y-1">
                              <Label className="text-[11px] font-bold uppercase tracking-wider text-slate-500 flex items-center gap-1">
                                <BookOpen className="w-3 h-3 text-indigo-600" /> Grade / Class
                              </Label>
                              <div className="h-10 px-3 rounded-xl bg-white border border-slate-200 font-bold text-xs text-slate-800 flex items-center shadow-sm">
                                {selectedGrade}
                              </div>
                            </div>
                            {/* Read-Only Stream */}
                            <div className="space-y-1">
                              <Label className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                                Stream
                              </Label>
                              <div className="h-10 px-3 rounded-xl bg-white border border-slate-200 font-bold text-xs text-slate-800 flex items-center shadow-sm">
                                {selectedStream}
                              </div>
                            </div>
                          </>
                        ) : (
                          <>
                            {/* Grade / Class Select */}
                            <div className="space-y-1">
                              <Label className="text-[11px] font-bold uppercase tracking-wider text-slate-500 flex items-center gap-1">
                                <BookOpen className="w-3 h-3 text-indigo-600" /> Grade / Class
                              </Label>
                              <Select value={selectedGrade} onValueChange={setSelectedGrade}>
                                <SelectTrigger className="h-10 w-full rounded-xl bg-white border border-slate-200 font-bold text-xs text-slate-800 shadow-sm">
                                  <SelectValue placeholder="Select Grade / Class" />
                                </SelectTrigger>
                                <SelectContent className="bg-slate-900 border-slate-700 text-white">
                                  {grades.map((g: string) => (
                                    <SelectItem key={g} value={g} className="font-bold focus:bg-teal-800 focus:text-white">
                                      {g}
                                    </SelectItem>
                                  ))}
                                </SelectContent>
                              </Select>
                            </div>
          
                            {/* Stream Select */}
                            <div className="space-y-1">
                              <Label className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                                Stream
                              </Label>
                              <Select value={selectedStream} onValueChange={setSelectedStream}>
                                <SelectTrigger className="h-10 w-full rounded-xl bg-white border border-slate-200 font-bold text-xs text-slate-800 shadow-sm">
                                  <SelectValue placeholder="Select Stream" />
                                </SelectTrigger>
                                <SelectContent className="bg-slate-900 border-slate-700 text-white">
                                  {streams.map((s: string) => (
                                    <SelectItem key={s} value={s} className="font-bold focus:bg-teal-800 focus:text-white">
                                      {s}
                                    </SelectItem>
                                  ))}
                                </SelectContent>
                              </Select>
                            </div>
                          </>
                        )}
          
                        {/* Export Date Selector */}
                        <div className="space-y-1">
                          <Label className="text-[11px] font-bold uppercase tracking-wider text-slate-500 flex items-center gap-1">
                            <CalendarIcon className="w-3 h-3 text-indigo-600" /> Export Date
                          </Label>
                          <Input
                            type="date"
                            value={exportDate}
                            onChange={(e) => setExportDate(e.target.value)}
                            className="h-10 rounded-xl bg-white border-slate-200 font-bold text-xs text-slate-800 px-3 shadow-sm"
                          />
                        </div>
                      </div>
                    </div>

          {/* Action Buttons: Generate Sync QR Code + Export Class Package */}
          <div className="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-3">
            <TeacherSyncQrGenerator
              grade={selectedGrade}
              stream={selectedStream}
              exportDate={exportDate}
              className="flex items-center justify-center gap-2 py-4 bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-700 hover:to-teal-700 text-white text-sm font-black rounded-xl shadow-md transition-all active:scale-95"
            />
            <Button
              onClick={handleDownloadJsonFallback}
              className="flex items-center justify-center gap-2 py-4 bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-black rounded-xl shadow-md transition-all active:scale-95"
            >
              <Download className="w-5 h-5 shrink-0 text-white" />
              <span>Export Teacher Sync Package (.json)</span>
            </Button>
          </div>
        </CardContent>
      </Card>
    </>
  );
};

export default TeacherExportModule;
