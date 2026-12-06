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

  // Read current teacher assigned class from localStorage or user context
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

  // Keep selectedGrade and selectedStream synchronized if props change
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

  // Helper to normalize grade & stream strings case-insensitively and strip suffixes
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

  const matchesDate = (recDateStr: any, targetDate: string) => {
    if (!targetDate) return true;
    if (!recDateStr) return true;
    const dOnly = String(recDateStr).split('T')[0].trim();
    if (dOnly === targetDate) return true;
    if (dOnly.replace(/-/g, '') === targetDate.replace(/-/g, '')) return true;
    return false;
  };

  const isValidAttendanceMatch = (record: any, targetDate: string, targetGrade: string, targetStream: string) => {
    if (!record || typeof record !== 'object') return false;

    const recDate = record.date || record.updatedAt || record.timestamp || record.created_at || '';
    const recGrade = record.grade || record.classLevel || record.assignedGrade || record.className || '';
    const recStream = record.stream || record.departmentOrStream || record.assignedStream || '';
    
    const normRecGrade = normalizeGradeStr(recGrade);
    const normTargetGrade = normalizeGradeStr(targetGrade);
    const normRecStream = normalizeStreamStr(recStream);
    const normTargetStream = normalizeStreamStr(targetStream);

    if (normTargetGrade && normRecGrade && normRecGrade !== normTargetGrade) return false;
    if (normTargetStream && normRecStream && normRecStream !== normTargetStream) return false;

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

  const isValidMarksMatch = (record: any, targetDate: string, targetGrade: string, targetStream: string) => {
    if (!record || typeof record !== 'object') return false;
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

  const isValidCheckInMatch = (record: any, targetDate: string, targetGrade: string, targetStream: string) => {
    if (!record || typeof record !== 'object') return false;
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

  const attendanceCount = useMemo(() => {
    try {
      const rawRollCalls = localStorage.getItem('roll_call_records') || localStorage.getItem('munyaka_attendance_records') || '[]';
      const parsed = JSON.parse(rawRollCalls);
      const list = Array.isArray(parsed) ? parsed : Object.values(parsed);
      let filtered = list.filter((r: any) => isValidAttendanceMatch(r, exportDate, selectedGrade, selectedStream));
      if (filtered.length === 0 && list.length > 0) {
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
          {/* Record count summaries */}
          <div className="grid grid-cols-3 gap-2 py-3 border-y border-slate-100 text-center">
            <div className="bg-white p-2.5 rounded-2xl border border-slate-100 shadow-sm">
              <span className="block text-lg font-black text-indigo-700">{attendanceCount}</span>
              <span className="text-[10px] font-bold text-slate-400 uppercase">Roll Call</span>
            </div>
            <div className="bg-white p-2.5 rounded-2xl border border-slate-100 shadow-sm">
              <span className="block text-lg font-black text-purple-700">{marksCount}</span>
              <span className="text-[10px] font-bold text-slate-400 uppercase">Marks</span>
            </div>
            <div className="bg-white p-2.5 rounded-2xl border border-slate-100 shadow-sm">
              <span className="block text-lg font-black text-emerald-700">{checkInsCount}</span>
              <span className="text-[10px] font-bold text-slate-400 uppercase">Check-Ins</span>
            </div>
          </div>

          {/* Locked Assigned Class & Export Date Display Box */}
          <div className="bg-slate-50/80 p-4 rounded-2xl border border-slate-100 space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex flex-col">
                <span className="text-xs font-bold text-slate-700">Teacher: {user?.name || 'Class Teacher'}</span>
                <Badge className="bg-indigo-50 text-indigo-700 border-indigo-200 text-[10px] font-mono mt-0.5 w-fit">
                  ID: {(user as any)?.staffId || user?.staff_id || user?.id || 'TCH-001'}
                </Badge>
              </div>
              {isLocked && (
                <span className="text-[10px] bg-emerald-100 text-emerald-800 px-2.5 py-0.5 rounded-full font-bold">
                  Locked to Assigned Homeroom
                </span>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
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
                    <Select value={selectedGrade} onValueChange={(val) => {
                      setSelectedGrade(val);
                      const streamsForG = getStreamsForGrade(val, config);
                      if (streamsForG.length > 0 && !streamsForG.includes(selectedStream)) {
                        setSelectedStream(streamsForG[0]);
                      }
                    }}>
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
                        {getStreamsForGrade(selectedGrade, config).map((s: string) => (
                          <SelectItem key={s} value={s} className="font-bold focus:bg-teal-800 focus:text-white">
                            {s}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                </>
              )}
            </div>

            {/* Export Date Selector */}
            <div className="space-y-1 pt-1">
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

          <div className="pt-2 flex flex-col gap-2.5">
            <Button
              onClick={handleDownloadJsonFallback}
              className="w-full h-12 bg-gradient-to-r from-indigo-600 to-purple-600 hover:from-indigo-700 hover:to-purple-700 text-white font-bold rounded-2xl shadow-md flex items-center justify-center gap-2 text-sm"
            >
              <Download size={16} />
              Export Sync Package (.json)
            </Button>

            <div className="pt-2">
              <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block mb-2 text-center">
                Or Generate QR Code for Mobile Offline Sync
              </span>
              <TeacherSyncQrGenerator
                payload={buildFilteredPayload()}
                grade={selectedGrade}
                stream={selectedStream}
                date={exportDate}
              />
            </div>
          </div>
        </CardContent>
      </Card>
    </>
  );
};

export default TeacherExportModule;
