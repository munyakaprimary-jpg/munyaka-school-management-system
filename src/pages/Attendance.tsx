import React, { useState, useEffect, useMemo } from 'react';
import { getStaffAllocationPairs } from '@/utils/classLockUtils';
import {
  Users, CheckCircle2, XCircle, Clock, AlertCircle, Save, Calendar,
  Filter, Search, RefreshCw, ShieldCheck, Unlock, Lock, CheckSquare,
  FileText, Download, Award, ChevronDown, Sparkles
} from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useAuth } from '@/context/AuthContext';
import { toast } from 'sonner';
import { getStoredLearners } from '@/utils/learnersStore';
import { mergeStoredLearners } from '@/utils/learnerStorageMerge';
import { isAllKey, keysEqual, normalizeKey, dedupeCaseInsensitive } from '@/utils/caseNormalize';
import {
  saveAttendanceRecordsAndLocks,
  subscribeSchoolAttendance,
  pullOnceAttendanceAndSubmissions,
  flushOfflineQueue
} from '@/services/firestoreSync';
import { useLiveRecords } from '@/services/cascadeDelete';
import { normalizeTermValue } from '@/utils/schoolSettings';

interface Learner {
  id?: string;
  admissionNo?: string;
  admissionNumber?: string;
  name?: string;
  fullName?: string;
  learnerName?: string;
  grade?: string;
  classLevel?: string;
  stream?: string;
}

export default function Attendance() {
  // Add print styles injection
  useEffect(() => {
    const styleEl = document.createElement('style');
    styleEl.innerHTML = `
      @media print {
        body * {
          visibility: hidden;
        }
        .printable-attendance-report, .printable-attendance-report * {
          visibility: visible;
        }
        .printable-attendance-report {
          position: absolute;
          left: 0;
          top: 0;
          width: 100%;
          background: white !important;
          color: black !important;
          padding: 20px;
        }
        .no-print {
          display: none !important;
        }
      }
    `;
    document.head.appendChild(styleEl);
    return () => {
      document.head.removeChild(styleEl);
    };
  }, []);
  const [learnersRaw, setLearners] = useState<Learner[]>([]);
  // Reactive tombstone filtering: a learner deleted anywhere (Learners
  // Directory, LearnerContext, …) vanishes from the roll-call roster,
  // grade/stream selectors and counts instantly — no reload needed.
  const learners = useLiveRecords('learners', learnersRaw);
  const { user } = useAuth();
  const isTeacher = user && ['teacher', 'class_teacher', 'subject_teacher', 'head_teacher', 'senior_teacher'].includes(user.role);
  const allocatedPairs = useMemo(() => {
    if (!isTeacher) return [];
    return getStaffAllocationPairs(user);
  }, [isTeacher, user]);
  const allocatedGrades = useMemo(() => {
    return Array.from(new Set(allocatedPairs.map(p => p.grade).filter(Boolean)));
  }, [allocatedPairs]);

  const [grades, setGrades] = useState<string[]>([]);
  const [streams, setStreams] = useState<string[]>([]);
  
  const [selectedGrade, setSelectedGrade] = useState<string>(() => {
    if (isTeacher && allocatedGrades.length > 0) return allocatedGrades[0];
    return 'all';
  });
  const [selectedStream, setSelectedStream] = useState<string>(() => {
    if (isTeacher && allocatedPairs.length > 0 && allocatedPairs[0].stream) return allocatedPairs[0].stream;
    return 'all';
  });
  const [selectedDate, setSelectedDate] = useState<string>(new Date().toISOString().split('T')[0]);
  const [academicYearFilter, setAcademicYearFilter] = useState<string>('All Years');
  const [customStartDate, setCustomStartDate] = useState<string>(new Date().toISOString().split('T')[0]);
  const [customEndDate, setCustomEndDate] = useState<string>(new Date().toISOString().split('T')[0]);
  const [selectedTerm, setSelectedTerm] = useState<string>('Term 1');
  const [activeSession, setActiveSession] = useState<'morning' | 'afternoon'>('morning');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [selectedLearners, setSelectedLearners] = useState<Record<string, boolean>>({});

  const toggleSelectAll = () => {
    const filtered = getFilteredLearners();
    const allSelected = filtered.length > 0 && filtered.every((l) => selectedLearners[l.id || l.admissionNo || l.admissionNumber || '']);
    const next: Record<string, boolean> = {};
    if (!allSelected) {
      filtered.forEach((l) => {
        const id = l.id || l.admissionNo || l.admissionNumber || '';
        if (id) next[id] = true;
      });
    }
    setSelectedLearners(next);
  };

  const toggleSelectLearner = (id: string) => {
    setSelectedLearners((prev) => ({
      ...prev,
      [id]: !prev[id],
    }));
  };

  const unmarkSelectedActiveSession = () => {
    const updated = { ...attendanceMap };
    let count = 0;
    Object.keys(selectedLearners).forEach((id) => {
      if (selectedLearners[id]) {
        const cur = updated[id] || { morning: '-', afternoon: '-', remarks: '' };
        updated[id] = {
          ...cur,
          [activeSession]: '-',
        };
        count++;
      }
    });
    setAttendanceMap(updated);
    if (selectedDate && selectedGrade && selectedStream) {
      const centralRaw = localStorage.getItem('munyaka_central_db') || localStorage.getItem('school_attendance_v1');
      if (centralRaw) {
        try {
          const db = JSON.parse(centralRaw);
          if (!db.attendanceLogs) db.attendanceLogs = {};
          const dateKey = `${selectedDate}_${selectedGrade}_${selectedStream}`;
          db.attendanceLogs[dateKey] = updated;
          localStorage.setItem('munyaka_central_db', JSON.stringify(db));
          localStorage.setItem('school_attendance_v1', JSON.stringify(db));
        } catch (e) {}
      }
    }
    setSelectedLearners({});
    toast.success(`Unmarked active session (${activeSession}) for ${count} selected learners`);
  };

  const selectedCount = Object.values(selectedLearners).filter(Boolean).length;
  const [bypassCutoff, setBypassCutoff] = useState<boolean>(() => {
    const saved = localStorage.getItem('adminScheduleOverride');
    return saved ? JSON.parse(saved) : false;
  });
  
  // Independent Manual Attendance Locks
  const [manualMorningLock, setManualMorningLock] = useState<boolean>(() => {
    return localStorage.getItem('manual_morning_lock') === 'true';
  });
  const [manualAfternoonLock, setManualAfternoonLock] = useState<boolean>(() => {
    return localStorage.getItem('manual_afternoon_lock') === 'true';
  });

  // Configurable Cutoff Time Settings (From and To ranges)
  const [morningFromTime, setMorningFromTime] = useState<string>(() => {
    return localStorage.getItem('attendance_morning_from') || '08:00';
  });
  const [morningCutoffTime, setMorningCutoffTime] = useState<string>(() => {
    return localStorage.getItem('attendance_morning_cutoff') || '09:40';
  });
  const [afternoonFromTime, setAfternoonFromTime] = useState<string>(() => {
    return localStorage.getItem('attendance_afternoon_from') || '14:00';
  });
  const [afternoonCutoffTime, setAfternoonCutoffTime] = useState<string>(() => {
    return localStorage.getItem('attendance_afternoon_cutoff') || '17:00';
  });
  
  const [attendanceMap, setAttendanceMap] = useState<Record<string, { morning: string; afternoon: string; remarks: string }>>({});
  const [isSaving, setIsSaving] = useState<boolean>(false);
  const [savedSuccess, setSavedSuccess] = useState<boolean>(false);
  const [historicalRecords, setHistoricalRecords] = useState<any[]>([]);

  // Per-session submission / lock states per date & session
  const [sessionSubmittedData, setSessionSubmittedData] = useState<Record<string, { morning: boolean; afternoon: boolean }>>(() => {
    try {
      const saved = localStorage.getItem('session_submitted_data');
      return saved ? JSON.parse(saved) : {};
    } catch (e) {
      return {};
    }
  });

  useEffect(() => {
    try {
      localStorage.setItem('session_submitted_data', JSON.stringify(sessionSubmittedData));
    } catch (e) {}
  }, [sessionSubmittedData]);

  // Firestore live subscription & queue flushing on mount
  useEffect(() => {
    flushOfflineQueue();

    const unsubscribe = subscribeSchoolAttendance(selectedDate, ({ records, locks }) => {
      if (locks) {
        setSessionSubmittedData(prev => ({
          ...prev,
          [selectedDate]: locks
        }));
      }
      if (records && records.length > 0) {
        const initialMap: Record<string, { morning: string | null; afternoon: string | null; remarks: string }> = {};
        records.forEach((r: any) => {
          const id = r.learnerId || r.studentId || r.admissionNo || r.id;
          if (id) {
            initialMap[id] = {
              morning: r.morningStatus || r.morning || null,
              afternoon: r.afternoonStatus || r.afternoon || null,
              remarks: r.remarks || '',
            };
          }
        });
        setAttendanceMap(prev => ({ ...initialMap, ...prev }));
      }
    });

    return () => {
      if (unsubscribe) unsubscribe();
    };
  }, [selectedDate]);

  const currentSubmission = sessionSubmittedData[selectedDate] || { morning: false, afternoon: false };
  const isMorningSubmitted = !!currentSubmission.morning;
  const isAfternoonSubmitted = !!currentSubmission.afternoon;

  const handleUnlockSubmittedSession = (session: 'morning' | 'afternoon') => {
    if (!isAdmin && roleStr !== 'jamlyan_analytics' && !user?.email?.includes('admin')) {
      toast.error('Only administrators can unlock submitted sessions.');
      return;
    }
    setSessionSubmittedData(prev => {
      const current = prev[selectedDate] || { morning: false, afternoon: false };
      const updated = {
        ...prev,
        [selectedDate]: {
          ...current,
          [session]: false
        }
      };
      return updated;
    });
    toast.success(`${session === 'morning' ? 'Morning' : 'Afternoon'} session submission unlocked.`);
  };

  // Time Lock & Role check helper
  const roleStr = String((user as any)?.role || '');
  const isAdmin = roleStr === 'admin' || roleStr === 'head_teacher' || roleStr === 'owner' || user?.email?.includes('admin');

  // Helper function to convert "HH:MM" string to minutes from midnight
  const timeToMinutes = (timeStr: string): number => {
    const [hours, minutes] = (timeStr || '00:00').split(':').map(Number);
    return (isNaN(hours) ? 0 : hours) * 60 + (isNaN(minutes) ? 0 : minutes);
  };

  const checkSessionLockStatus = (
    morningFromStr = '08:00',
    morningCutoffStr = '09:40',
    afternoonFromStr = '14:00',
    afternoonCutoffStr = '17:00',
    isBypassed = false,
    manualMorningOverride?: 'Locked' | 'Unlocked',
    manualAfternoonOverride?: 'Locked' | 'Unlocked'
  ) => {
    if (isBypassed) {
      return { isMorningOpen: true, isAfternoonOpen: true };
    }

    const now = new Date();
    const currentMinutes = now.getHours() * 60 + now.getMinutes();

    const morningStartMinutes = timeToMinutes(morningFromStr);
    const morningCutoffMinutes = timeToMinutes(morningCutoffStr);

    const afternoonStartMinutes = timeToMinutes(afternoonFromStr);
    const afternoonCutoffMinutes = timeToMinutes(afternoonCutoffStr);

    // Evaluate Morning Status: strict between Morning From and Morning To
    let isMorningOpen = currentMinutes >= morningStartMinutes && currentMinutes <= morningCutoffMinutes;
    if (manualMorningOverride === 'Unlocked') isMorningOpen = true;
    if (manualMorningOverride === 'Locked') isMorningOpen = false;

    // Evaluate Afternoon Status: strict between Afternoon From and Afternoon To
    let isAfternoonOpen = currentMinutes >= afternoonStartMinutes && currentMinutes <= afternoonCutoffMinutes;
    if (manualAfternoonOverride === 'Unlocked') isAfternoonOpen = true;
    if (manualAfternoonOverride === 'Locked') isAfternoonOpen = false;

    return { isMorningOpen, isAfternoonOpen };
  };

  const { isMorningOpen, isAfternoonOpen } = checkSessionLockStatus(
    morningFromTime,
    morningCutoffTime,
    afternoonFromTime,
    afternoonCutoffTime,
    bypassCutoff,
    manualMorningLock ? 'Locked' : undefined,
    manualAfternoonLock ? 'Locked' : undefined
  );

  const morningLocked = !isMorningOpen || manualMorningLock;
  const afternoonLocked = !isAfternoonOpen || manualAfternoonLock;

  const isMorningLocked = morningLocked || isMorningSubmitted;
  const isAfternoonLocked = afternoonLocked || isAfternoonSubmitted;

  const handleMorningFromChange = (newVal: string) => {
    setMorningFromTime(newVal);
    localStorage.setItem('attendance_morning_from', newVal);
    toast.success(`Morning start time updated to ${newVal}`);
  };

  const handleMorningCutoffChange = (newVal: string) => {
    setMorningCutoffTime(newVal);
    localStorage.setItem('attendance_morning_cutoff', newVal);
    toast.success(`Morning cutoff time updated to ${newVal}`);
  };

  const handleAfternoonFromChange = (newVal: string) => {
    setAfternoonFromTime(newVal);
    localStorage.setItem('attendance_afternoon_from', newVal);
    toast.success(`Afternoon start time updated to ${newVal}`);
  };

  const handleAfternoonCutoffChange = (newVal: string) => {
    setAfternoonCutoffTime(newVal);
    localStorage.setItem('attendance_afternoon_cutoff', newVal);
    toast.success(`Afternoon cutoff time updated to ${newVal}`);
  };

  const toggleManualMorningLock = () => {
    const nextVal = !manualMorningLock;
    setManualMorningLock(nextVal);
    localStorage.setItem('manual_morning_lock', String(nextVal));
    toast.success(nextVal ? 'Manual Morning Attendance Lock enabled.' : 'Manual Morning Attendance Lock released.');
  };

  const toggleManualAfternoonLock = () => {
    const nextVal = !manualAfternoonLock;
    setManualAfternoonLock(nextVal);
    localStorage.setItem('manual_afternoon_lock', String(nextVal));
    toast.success(nextVal ? 'Manual Afternoon Attendance Lock enabled.' : 'Manual Afternoon Attendance Lock released.');
  };

  // Canonical tenant-001 storage keys & session hydration
  const tenantKey = (dateStr: string) => `tenant-001_attendance_${dateStr}`;
  const legacyAttendanceKey = (dateStr: string) => `roll_call_records_${dateStr}`;

  const loadMasterLearners = () => {
    try {
      let list: Learner[] = [];
      try {
        const storedFromHelper = mergeStoredLearners();
        if (Array.isArray(storedFromHelper) && storedFromHelper.length > 0) {
          list = storedFromHelper;
        }
      } catch (err) {}

      if (list.length === 0) {
        try {
          const direct = getStoredLearners();
          if (Array.isArray(direct) && direct.length > 0) {
            list = direct;
          }
        } catch (e) {}
      }

      if (list.length === 0) {
        const raw = localStorage.getItem('munyaka_learners') || localStorage.getItem('munyaka_students');
        if (raw) {
          try {
            const parsed = JSON.parse(raw);
            const items = Array.isArray(parsed) ? parsed : (parsed.learners || parsed.students || parsed.data || []);
            if (Array.isArray(items)) {
              list = items;
            }
          } catch (e) {}
        }
      }

      setLearners(list);

      const gradeSet = new Set<string>();
      const streamSet = new Set<string>();

      try {
        const savedGradesSetting = localStorage.getItem('munyaka_grades') || localStorage.getItem('configured_streams');
        if (savedGradesSetting) {
          const parsedGrades = JSON.parse(savedGradesSetting);
          if (Array.isArray(parsedGrades)) {
            parsedGrades.forEach((g: any) => {
              if (g) {
                const gName = g.name || g.id;
                if (gName) {
                  gradeSet.add(String(gName).trim().toUpperCase());
                }
                if (Array.isArray(g.streams)) {
                  g.streams.forEach((s: any) => {
                    const sName = s?.name || s?.id || s;
                    if (sName) {
                      streamSet.add(String(sName).trim());
                    }
                  });
                }
              }
            });
          }
        }
      } catch (err) {}

      list.forEach((l: any) => {
        const g = l.grade || l.classLevel || l.gradeId;
        const s = l.stream || l.streamId;
        if (g && String(g).trim()) {
          const normG = String(g).trim().toUpperCase();
          gradeSet.add(normG);
        }
        if (s && String(s).trim()) streamSet.add(String(s).trim());
      });

      const sortedGrades = Array.from(gradeSet).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
      const sortedStreams = dedupeCaseInsensitive(Array.from(streamSet)).sort((a, b) =>
        a.localeCompare(b, undefined, { sensitivity: 'base' }),
      );

      setGrades(sortedGrades);
      setStreams(sortedStreams);
    } catch (err) {
      console.error('Failed to load master learners directory:', err);
    }
  };

  useEffect(() => {
    loadMasterLearners();
    loadRollCallRecords();

    const handleStorageChange = () => {
      loadMasterLearners();
      loadRollCallRecords();
    };

    window.addEventListener('storage', handleStorageChange);
    window.addEventListener('munyaka:data-changed', handleStorageChange);
    window.addEventListener('munyaka_learners_updated', handleStorageChange);

    return () => {
      window.removeEventListener('storage', handleStorageChange);
      window.removeEventListener('munyaka:data-changed', handleStorageChange);
      window.removeEventListener('munyaka_learners_updated', handleStorageChange);
    };
  }, []);

  useEffect(() => {
    if (learnersRaw.length > 0) {
      loadRollCallRecords();
    }
  }, [selectedDate, selectedGrade, selectedStream, learnersRaw]);

  const loadRollCallRecords = () => {
    try {
      // Scrub any polluted afternoon status in munyaka_attendance_records if activeSessionSaved === 'morning'
      try {
        const rawMun = localStorage.getItem('munyaka_attendance_records');
        if (rawMun) {
          const parsedMun = JSON.parse(rawMun);
          if (Array.isArray(parsedMun)) {
            let modified = false;
            parsedMun.forEach((rec: any) => {
              if (rec && rec.activeSessionSaved === 'morning' && rec.students) {
                Object.values(rec.students).forEach((sVal: any) => {
                  if (sVal && typeof sVal === 'object') {
                    if (sVal.afternoon === 'Present' || sVal.afternoon === 'P') {
                      sVal.afternoon = '';
                      modified = true;
                    }
                  }
                });
              }
            });
            if (modified) {
              localStorage.setItem('munyaka_attendance_records', JSON.stringify(parsedMun));
            }
          }
        }
      } catch (e) {}

      // Check canonical school_attendance_v1 / tenant-001 attendance store first
      const tenantStoreRaw = localStorage.getItem(tenantKey(selectedDate)) || localStorage.getItem('tenant-001_attendance') || localStorage.getItem('school_attendance_v1');
      let loadedMap: Record<string, { morning: string | null; afternoon: string | null; remarks: string }> = {};

      if (tenantStoreRaw) {
        try {
          const parsed = JSON.parse(tenantStoreRaw);
          const recordsContainer = parsed[selectedDate]?.students || parsed.students || parsed;
          if (recordsContainer && typeof recordsContainer === 'object') {
            Object.entries(recordsContainer).forEach(([id, val]: [string, any]) => {
              if (val && typeof val === 'object') {
                if (String(id).trim().toLowerCase() === 'value') return;
                // If val has nested .value wrapper, unwrap it safely
                const actualVal = val.value && typeof val.value === 'object' ? val.value : val;
                loadedMap[id] = {
                  morning: actualVal.morning !== undefined && actualVal.morning !== null && actualVal.morning !== '' ? actualVal.morning : (actualVal.morningStatus || null),
                  afternoon: actualVal.afternoon !== undefined && actualVal.afternoon !== null && actualVal.afternoon !== '' ? actualVal.afternoon : (actualVal.afternoonStatus || null),
                  remarks: actualVal.remarks || ''
                };
              }
            });
          }
        } catch (e) {}
      }

      // Fallback / merge with roll_call_records
      const rawRollCalls = localStorage.getItem('roll_call_records') || localStorage.getItem('munyaka_attendance_records') || '{}';
      try {
        const parsedRollCalls = JSON.parse(rawRollCalls);
        if (Array.isArray(parsedRollCalls)) {
          setHistoricalRecords(parsedRollCalls);
          parsedRollCalls.forEach((rec: any) => {
            if (rec && rec.date === selectedDate && rec.students) {
              Object.entries(rec.students).forEach(([id, sVal]: [string, any]) => {
                if (sVal && typeof sVal === 'object') {
                  if (String(id).trim().toLowerCase() === 'value') return;
                  if (!loadedMap[id]) loadedMap[id] = { morning: null, afternoon: null, remarks: '' };
                  if (!loadedMap[id].morning && sVal.morning) loadedMap[id].morning = sVal.morning;
                  if (!loadedMap[id].afternoon && sVal.afternoon) loadedMap[id].afternoon = sVal.afternoon;
                  if (!loadedMap[id].remarks && sVal.remarks) loadedMap[id].remarks = sVal.remarks;
                }
              });
            }
          });
        } else if (typeof parsedRollCalls === 'object' && parsedRollCalls !== null) {
          const list = Object.entries(parsedRollCalls).map(([key, val]: [string, any]) => ({
            key,
            ...val
          }));
          setHistoricalRecords(list);

          const activeKey = `${selectedDate}_${selectedGrade}_${selectedStream}`;
          const existingRecord = parsedRollCalls[activeKey] || parsedRollCalls[`${selectedGrade}_${selectedStream}_${selectedDate}`] || parsedRollCalls[selectedDate];

          if (existingRecord?.students) {
            Object.entries(existingRecord.students).forEach(([id, sVal]: [string, any]) => {
              if (sVal && typeof sVal === 'object') {
                if (String(id).trim().toLowerCase() === 'value') return;
                if (!loadedMap[id]) loadedMap[id] = { morning: null, afternoon: null, remarks: '' };
                if (!loadedMap[id].morning && sVal.morning) loadedMap[id].morning = sVal.morning;
                if (!loadedMap[id].afternoon && sVal.afternoon) loadedMap[id].afternoon = sVal.afternoon;
                if (!loadedMap[id].remarks && sVal.remarks) loadedMap[id].remarks = sVal.remarks;
              }
            });
          }
        }
      } catch (e) {}

      // Apply to attendanceMap without overwriting existing local session marks with null/default
      setAttendanceMap(prev => {
        const merged = { ...prev };
        const targetLearners = getFilteredLearners();
        targetLearners.forEach(learner => {
          const id = learner.id || learner.admissionNo || learner.admissionNumber || '';
          if (!id) return;
          const loaded = loadedMap[id];
          if (loaded) {
            merged[id] = {
              morning: loaded.morning !== undefined && loaded.morning !== null && loaded.morning !== '' ? loaded.morning : (prev[id]?.morning || null),
              afternoon: loaded.afternoon !== undefined && loaded.afternoon !== null && loaded.afternoon !== '' ? loaded.afternoon : (prev[id]?.afternoon || null),
              remarks: loaded.remarks || prev[id]?.remarks || ''
            };
          } else if (!merged[id]) {
            merged[id] = { morning: null, afternoon: null, remarks: '' };
          }
        });
        return merged;
      });
    } catch (e) {
      console.error('Error loading roll call records:', e);
    }
  };

  // 2 & 3. Case-Insensitive String Normalization & All Grades/Streams Fallback (Displaying all learners)
  const getFilteredLearners = () => {
    if (!learners || learners.length === 0) return [];

    const filtered = learners.filter(l => {
      const g = String(l.grade || l.classLevel || '').trim().toUpperCase();
      const s = String(l.stream || '').trim().toLowerCase();
      
      const targetGrade = String(selectedGrade).trim().toUpperCase();
      const targetStream = String(selectedStream).trim().toLowerCase();

      const matchesGrade = targetGrade === 'ALL' || g === targetGrade;
      const matchesStream = targetStream === 'all' || s === targetStream;

      return matchesGrade && matchesStream;
    });

    return filtered;
  };

  const cleanAdmissionNo = (adm: string = '') => {
    if (!adm) return 'N/A';
    return adm.replace(/-G\d+-/gi, '-').replace(/\s+/g, '');
  };

  const handleStatusChange = (id: string, session: 'morning' | 'afternoon', status: string | null) => {
    if (session === 'morning' && isMorningLocked && (!isAdmin || !bypassCutoff)) {
      if (isMorningSubmitted) {
        toast.error('Morning session is submitted and locked. Only admin can unlock.');
      } else {
        toast.error('Morning attendance is locked.');
      }
      return;
    }
    if (session === 'afternoon' && isAfternoonLocked && (!isAdmin || !bypassCutoff)) {
      if (isAfternoonSubmitted) {
        toast.error('Afternoon session is submitted and locked. Only admin can unlock.');
      } else {
        toast.error('Afternoon attendance is locked.');
      }
      return;
    }
    setAttendanceMap(prev => ({
      ...prev,
      [id]: {
        ...(prev[id] || { morning: null, afternoon: null, remarks: '' }),
        [session]: prev[id]?.[session] === status ? null : status // toggle off if clicked again
      }
    }));
  };

  const handleRemarksChange = (id: string, remarks: string) => {
    if (activeSession === 'morning' && isMorningLocked && !isAdmin) {
      toast.error('Morning session is locked.');
      return;
    }
    if (activeSession === 'afternoon' && isAfternoonLocked && !isAdmin) {
      toast.error('Afternoon session is locked.');
      return;
    }
    setAttendanceMap(prev => ({
      ...prev,
      [id]: {
        ...(prev[id] || { morning: null, afternoon: null, remarks: '' }),
        remarks
      }
    }));
  };

  const markAll = (session: 'morning' | 'afternoon', status: string) => {
    if (session === 'morning' && isMorningLocked && (!isAdmin || !bypassCutoff)) {
      toast.error('Morning session is locked.');
      return;
    }
    if (session === 'afternoon' && isAfternoonLocked && (!isAdmin || !bypassCutoff)) {
      toast.error('Afternoon session is locked.');
      return;
    }
    const targetLearners = getFilteredLearners();
    setAttendanceMap(prev => {
      const next = { ...prev };
      targetLearners.forEach(l => {
        const id = l.id || l.admissionNo || l.admissionNumber || '';
        if (id) {
          next[id] = {
            ...(next[id] || { morning: null, afternoon: null, remarks: '' }),
            [session]: status
          };
        }
      });
      return next;
    });
    toast.success(`Marked all filtered learners as ${status} for ${activeSession === 'morning' ? 'Morning Roll Call' : 'Afternoon Roll Call'}`);
  };

  const handleSaveAttendance = async () => {
    setIsSaving(true);
    try {
      const targetLearners = getFilteredLearners();
      const activeKey = `${selectedDate}_${selectedGrade}_${selectedStream}`;

      const newLocks = {
        ...currentSubmission,
        [activeSession]: true
      };

      // Immediately mark current session as submitted in state and localStorage
      setSessionSubmittedData(prev => {
        const current = prev[selectedDate] || { morning: false, afternoon: false };
        const updated = {
          ...prev,
          [selectedDate]: {
            ...current,
            [activeSession]: true
          }
        };
        try {
          localStorage.setItem('session_submitted_data', JSON.stringify(updated));
        } catch (e) {}
        return updated;
      });

      const rawMaster = localStorage.getItem('roll_call_records') || '{}';
      let masterParsed: any = {};
      try {
        masterParsed = JSON.parse(rawMaster);
        if (Array.isArray(masterParsed)) {
          const mapObj: Record<string, any> = {};
          masterParsed.forEach((item, idx) => {
            mapObj[item.key || `record_${idx}`] = item;
          });
          masterParsed = mapObj;
        }
      } catch (err) {
        masterParsed = {};
      }

      const existingRecord = masterParsed[activeKey] || masterParsed[`${selectedGrade}_${selectedStream}_${selectedDate}`] || {};
      const existingStudents = existingRecord.students || existingRecord.learners || {};

      const updatedStudents = Object.fromEntries(
        targetLearners.map(l => {
          const id = l.id || l.admissionNo || l.admissionNumber || '';
          const currentData = attendanceMap[id] || { morning: '', afternoon: '', remarks: '' };
          const existingStudent = existingStudents[id] || {};
          const cleanAdm = cleanAdmissionNo(l.admissionNo || l.admissionNumber || id);

          if (activeSession === 'morning') {
            return [id, {
              id,
              admissionNo: cleanAdm,
              name: l.name || l.fullName || l.learnerName || '',
              morning: currentData.morning || '',
              afternoon: existingStudent.afternoon || '',
              status: currentData.morning || '',
              remarks: currentData.remarks || existingStudent.remarks || ''
            }];
          } else {
            return [id, {
              id,
              admissionNo: cleanAdm,
              name: l.name || l.fullName || l.learnerName || '',
              morning: existingStudent.morning || '',
              afternoon: currentData.afternoon || '',
              status: existingStudent.status || existingStudent.morning || '',
              remarks: currentData.remarks || existingStudent.remarks || ''
            }];
          }
        })
      );

      const recordPayload = {
        date: selectedDate,
        grade: selectedGrade,
        stream: selectedStream,
        updatedAt: new Date().toISOString(),
        markedBy: `Teacher Portal (${activeSession.toUpperCase()} Session)`,
        bypassCutoffUsed: bypassCutoff,
        activeSessionSaved: activeSession,
        students: updatedStudents
      };

      masterParsed[activeKey] = recordPayload;
      masterParsed[`${selectedGrade}_${selectedStream}_${selectedDate}`] = recordPayload;

      // 1. Write immediately to canonical tenant-001 attendance store (scoped key + universal key)
      const tenantStoreKey = tenantKey(selectedDate);
      let tenantStoreData: any = {};
      try {
        const existingTenantRaw = localStorage.getItem(tenantStoreKey);
        if (existingTenantRaw) tenantStoreData = JSON.parse(existingTenantRaw);
      } catch (e) {}

      tenantStoreData[selectedDate] = {
        ...(tenantStoreData[selectedDate] || {}),
        date: selectedDate,
        grade: selectedGrade,
        stream: selectedStream,
        updatedAt: new Date().toISOString(),
        students: {
          ...(tenantStoreData[selectedDate]?.students || {}),
          ...updatedStudents
        }
      };

      localStorage.setItem(tenantStoreKey, JSON.stringify(tenantStoreData));
      localStorage.setItem('tenant-001_attendance', JSON.stringify(tenantStoreData));

      localStorage.setItem('roll_call_records', JSON.stringify(masterParsed));
      localStorage.setItem('munyaka_roll_call', JSON.stringify(masterParsed));
      localStorage.setItem('school_attendance_v1', JSON.stringify(masterParsed));

      const munyakaRaw = localStorage.getItem('munyaka_attendance_records') || '[]';
      let munyakaList = [];
      try { munyakaList = JSON.parse(munyakaRaw); } catch(e) {}
      if (!Array.isArray(munyakaList)) munyakaList = [];
      
      munyakaList.push({
        date: selectedDate,
        grade: selectedGrade,
        stream: selectedStream,
        updatedAt: new Date().toISOString(),
        markedBy: `Teacher Portal (${activeSession.toUpperCase()} Session)`,
        bypassCutoffUsed: bypassCutoff,
        activeSessionSaved: activeSession,
        students: Object.fromEntries(
          Object.entries(updatedStudents).map(([id, sData]: [string, any]) => [
            id,
            {
              ...sData,
              morning: activeSession === 'morning' ? (sData.morning || '') : (sData.morning || ''),
              afternoon: activeSession === 'afternoon' ? (sData.afternoon || '') : '',
              status: activeSession === 'morning' ? (sData.morning || '') : (sData.afternoon || '')
            }
          ])
        )
      });
      localStorage.setItem('munyaka_attendance_records', JSON.stringify(munyakaList));

      // Save via firestoreSync helper
      const flatRecordsToSave = Object.entries(updatedStudents).map(([id, sData]: [string, any]) => ({
        learnerId: id,
        learnerName: sData.name,
        morningStatus: sData.morning || '',
        afternoonStatus: activeSession === 'afternoon' ? (sData.afternoon || '') : '',
        remarks: sData.remarks || '',
        date: selectedDate,
      }));

      await saveAttendanceRecordsAndLocks({
        date: selectedDate,
        records: flatRecordsToSave,
        locks: newLocks,
      });

      // Broadcast update events so Admin Dashboard and stream attendance table instantly re-aggregate live
      window.dispatchEvent(new Event('storage'));
      window.dispatchEvent(new Event('munyaka:data-changed'));
      window.dispatchEvent(new Event('roll_call_updated'));
      window.dispatchEvent(new Event('attendance_updated'));

      setSavedSuccess(true);
      setTimeout(() => setSavedSuccess(false), 3000);
      toast.success(`${activeSession === 'morning' ? 'Morning' : 'Afternoon'} roll call saved successfully!`);
      loadRollCallRecords();
    } catch (e) {
      console.error('Error saving attendance:', e);
      toast.error('Failed to save attendance records.');
    } finally {
      setIsSaving(false);
    }
  };

  const visibleLearners = getFilteredLearners ? getFilteredLearners() : learners;
  const [reportPeriod, setReportPeriod] = useState<string>('daily');

  const handleDownloadAttendanceReport = () => {
    // Normalize date helper
    const parseIsoDate = (dStr: string) => {
      if (!dStr) return null;
      const clean = dStr.slice(0, 10);
      const parsed = new Date(clean.includes('/') ? clean.split('/').reverse().join('-') : clean);
      return isNaN(parsed.getTime()) ? null : parsed;
    };

    const toIso = (d: Date) => {
      const y = d.getFullYear();
      const m = String(d.getMonth() + 1).padStart(2, '0');
      const day = String(d.getDate()).padStart(2, '0');
      return `${y}-${m}-${day}`;
    };

    let startStr = selectedDate;
    let endStr = selectedDate;

    const baseDate = parseIsoDate(selectedDate) || new Date();

    if (reportPeriod === 'daily') {
      startStr = toIso(baseDate);
      endStr = startStr;
    } else if (reportPeriod === 'weekly') {
      const dayOfWeek = baseDate.getDay();
      const diffToMon = dayOfWeek === 0 ? -6 : 1 - dayOfWeek;
      const sObj = new Date(baseDate);
      sObj.setDate(baseDate.getDate() + diffToMon);
      const eObj = new Date(sObj);
      eObj.setDate(sObj.getDate() + 4);
      startStr = toIso(sObj);
      endStr = toIso(eObj);
    } else if (reportPeriod === 'monthly') {
      const sObj = new Date(baseDate.getFullYear(), baseDate.getMonth(), 1);
      const eObj = new Date(baseDate.getFullYear(), baseDate.getMonth() + 1, 0);
      startStr = toIso(sObj);
      endStr = toIso(eObj);
    } else if (reportPeriod === 'termly') {
      const y = baseDate.getFullYear();
      if (selectedTerm === 'Term 1') {
        startStr = `${y}-01-01`;
        endStr = `${y}-04-30`;
      } else if (selectedTerm === 'Term 2') {
        startStr = `${y}-05-01`;
        endStr = `${y}-08-31`;
      } else {
        startStr = `${y}-09-01`;
        endStr = `${y}-12-31`;
      }
    } else if (reportPeriod === 'yearly') {
      const y = baseDate.getFullYear();
      startStr = `${y}-01-01`;
      endStr = `${y}-12-31`;
    } else if (reportPeriod === 'custom') {
      startStr = customStartDate || toIso(baseDate);
      endStr = customEndDate || toIso(baseDate);
    }

    const academicYear = academicYearFilter !== 'All Years' ? academicYearFilter : baseDate.getFullYear().toString();
    const term = selectedTerm || 'Term 1';

    // Gather records matching active filters
    const allRecords: any[] = [];
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const keyName = localStorage.key(i) || '';
        if (/attendance|roll_?call|marks/i.test(keyName)) {
          const rawVal = localStorage.getItem(keyName);
          if (rawVal) {
            try {
              const parsed = JSON.parse(rawVal);
              if (Array.isArray(parsed)) {
                allRecords.push(...parsed);
              } else if (typeof parsed === 'object' && parsed !== null) {
                Object.entries(parsed).forEach(([k, v]: [string, any]) => {
                  if (v && typeof v === 'object') {
                    if (v.date || v.students || v.learners) {
                      allRecords.push(v);
                    } else {
                      allRecords.push({ key: k, ...v });
                    }
                  }
                });
              }
            } catch (e) {}
          }
        }
      }
    } catch (err) {}

    if (Array.isArray(historicalRecords)) {
      allRecords.push(...historicalRecords);
    }

    const selectedGradeStream = selectedGrade !== 'all' && selectedStream !== 'all'
      ? `${selectedGrade} ${selectedStream}`
      : selectedGrade !== 'all' ? selectedGrade : 'ALL';

    type DayMark = { morning: string; afternoon: string; remarks: string };
    type LearnerSummary = {
      id: string;
      academicYear: string;
      term: string;
      admissionNo: string;
      name: string;
      grade: string;
      stream: string;
      gradeStream: string;
      byDate: Record<string, DayMark>;
    };

    const learnerMap = new Map<string, LearnerSummary>();

  // Normalize status without any 'P' fallback. Unmarked sessions remain '-'
  const normalizeStatus = (val: unknown): string => {
    if (val === undefined || val === null || val === '') return '-';
    const s = String(val).trim().toUpperCase();
    if (s === '-' || s === '—' || s === '' || s === 'NOT MARKED' || s === 'UNMARKED') return '-';
    if (s.startsWith('P') || s === 'PRESENT') return 'P';
    if (s.startsWith('A') || s === 'ABSENT') return 'A';
    if (s.startsWith('L') || s === 'LATE') return 'L';
    if (s.startsWith('E') || s === 'EXCUSED') return 'E';
    return '-';
  };

    const targetVisibleLearners = visibleLearners && visibleLearners.length > 0 ? visibleLearners : learners;

    for (const l of targetVisibleLearners || []) {
      const id = String(l.id || l.admissionNo || l.admissionNumber || l.name || '');
      const adm = l.admissionNo || l.admissionNumber || id;
      const name = l.name || l.fullName || l.learnerName || '';
      const grade = String(l.grade || l.classLevel || '');
      const stream = String(l.stream || '');
      const gradeStream = `${grade} ${stream}`.trim();

      learnerMap.set(id, {
        id,
        academicYear,
        term,
        admissionNo: cleanAdmissionNo(adm),
        name,
        grade,
        stream,
        gradeStream,
        byDate: {},
      });
    }

    // Populate from active attendanceMap if date is within range
    if (selectedDate && attendanceMap && Object.keys(attendanceMap).length > 0) {
      if (selectedDate >= startStr && selectedDate <= endStr) {
        for (const [id, markObj] of Object.entries(attendanceMap)) {
          if (!markObj || typeof markObj !== 'object') continue;
          let entry = learnerMap.get(id);
          if (!entry) {
            const found = targetVisibleLearners.find(l => String(l.id || l.admissionNo || l.admissionNumber) === id);
            if (found) {
              const foundId = String(found.id || found.admissionNo || found.admissionNumber || id);
              const grade = String(found.grade || found.classLevel || '');
              const stream = String(found.stream || '');
              entry = {
                id: foundId,
                academicYear,
                term,
                admissionNo: cleanAdmissionNo(found.admissionNo || found.admissionNumber || foundId),
                name: found.name || found.fullName || found.learnerName || '',
                grade,
                stream,
                gradeStream: `${grade} ${stream}`.trim(),
                byDate: {},
              };
              learnerMap.set(foundId, entry);
            }
          }
          if (entry) {
            // Read morning and afternoon independently — never mirror morning into afternoon or default unmarked sessions to 'P'
            const markAny = markObj as any;
            const m = normalizeStatus(markAny.morning ?? markAny.morningStatus ?? markAny.am);
            const a = normalizeStatus(markAny.afternoon ?? markAny.afternoonStatus ?? markAny.pm);
            const rem = markObj.remarks || '';
            entry.byDate[selectedDate] = { morning: m, afternoon: a, remarks: rem };
          }
        }
      }
    }

    // Process all gathered records strictly within date & year range
    for (const rec of allRecords) {
      if (!rec || typeof rec !== 'object') continue;
      // Skip stray metadata / summary / debug rows
      if (rec.type === 'summary' || rec.isSummary || rec.isMetadata || rec.debug) continue;

      const recDate = String(rec.date || rec.key || '').slice(0, 10);
      if (!recDate || recDate < startStr || recDate > endStr) continue;

      if (academicYearFilter !== 'All Years') {
        const recYear = recDate.slice(0, 4);
        if (recYear !== academicYearFilter) continue;
      }

      const studentsContainer = rec.students || rec.learners || rec.records || rec.marks || (typeof rec === 'object' && !rec.date ? rec : null);

      if (studentsContainer && typeof studentsContainer === 'object') {
        const entries = Array.isArray(studentsContainer) ? studentsContainer : Object.entries(studentsContainer);
        for (const item of entries) {
          const [sKey, sVal] = Array.isArray(item) ? item : [item.id || item.admissionNo || item.name, item];
          if (!sVal || typeof sVal !== 'object') continue;

          // Unwrap accidental { value: ... } wrapper if present
          const actualVal = (sVal as any).value && typeof (sVal as any).value === 'object' ? (sVal as any).value : sVal;
          if (!actualVal || typeof actualVal !== 'object') continue;

          // Filter strictly: skip any key equal to "value" or missing real learner identity
          if (String(sKey).trim().toLowerCase() === 'value') continue;

          const learnerId = String(actualVal.id || actualVal.learnerId || actualVal.admissionNo || actualVal.studentId || sKey || '');
          if (!learnerId || learnerId.toLowerCase() === 'value' || learnerId.toLowerCase() === 'undefined' || learnerId.toLowerCase() === 'null') continue;

          const mStatus = normalizeStatus(
            actualVal.morningStatus ?? actualVal.morning ?? actualVal.am ?? actualVal.morning_status
          );
          const aStatus = normalizeStatus(
            actualVal.afternoonStatus ?? actualVal.afternoon ?? actualVal.pm ?? actualVal.afternoon_status
          );
          const remarks = String(actualVal.remarks || actualVal.note || actualVal.comment || '');

          // Filter out debug/stray summary rows
          if (mStatus === '-' && aStatus === '-' && !remarks && String(actualVal.name || '').toLowerCase().includes('value')) continue;

          let entry = learnerMap.get(learnerId);
          if (!entry) {
            const matchName = String(actualVal.name || actualVal.studentName || '').trim().toLowerCase();
            const matchAdm = String(actualVal.admissionNo || actualVal.admissionNumber || '').trim();
            for (const [eKey, eVal] of learnerMap.entries()) {
              if (
                (matchAdm && eVal.admissionNo === matchAdm) ||
                (matchName && eVal.name.toLowerCase() === matchName)
              ) {
                entry = eVal;
                break;
              }
            }
          }

          if (!entry) {
            const grade = String(actualVal.grade || '');
            const stream = String(actualVal.stream || '');
            entry = {
              id: learnerId,
              academicYear,
              term,
              admissionNo: cleanAdmissionNo(actualVal.admissionNo || actualVal.admissionNumber || learnerId),
              name: actualVal.name || actualVal.studentName || learnerId,
              grade,
              stream,
              gradeStream: `${grade} ${stream}`.trim(),
              byDate: {},
            };
            learnerMap.set(learnerId, entry);
          }

          const existingDay = entry.byDate[recDate] || { morning: '-', afternoon: '-', remarks: '' };
          entry.byDate[recDate] = {
            morning: mStatus !== '-' ? mStatus : existingDay.morning,
            afternoon: aStatus !== '-' ? aStatus : existingDay.afternoon,
            remarks: remarks || existingDay.remarks || '',
          };
        }
      }
    }

    const rows = Array.from(learnerMap.values()).filter(r => {
      const matchesScope =
        !selectedGradeStream ||
        isAllKey(selectedGradeStream) ||
        keysEqual(r.gradeStream, selectedGradeStream) ||
        normalizeKey(r.gradeStream).includes(normalizeKey(selectedGrade));
      return matchesScope || targetVisibleLearners.length === 0;
    });

    const esc = (v: unknown) => {
      const s = String(v ?? '');
      // Format date fields cleanly with a single quote prefix if needed or standard string so Excel doesn't collapse to #######
      return `"${s.replace(/"/g, '""')}"`;
    };

    // Determine dynamically whether morning, afternoon, or both are marked across the exported records/session filter
    const hasMorningMarks = rows.some(r => Object.values(r.byDate).some(dm => dm.morning && dm.morning !== '-'));
    const hasAfternoonMarks = rows.some(r => Object.values(r.byDate).some(dm => dm.afternoon && dm.afternoon !== '-'));

    const showMorningCol = activeSession === 'morning' || ((activeSession as string) === 'all' && hasMorningMarks) || (!hasAfternoonMarks && hasMorningMarks);
    const showAfternoonCol = activeSession === 'afternoon' || ((activeSession as string) === 'all' && hasAfternoonMarks) || (!hasMorningMarks && hasAfternoonMarks);
    // If neither or both are marked in 'all' mode, show both by default
    const includeMorning = showMorningCol || (!showMorningCol && !showAfternoonCol);
    const includeAfternoon = showAfternoonCol || (!showMorningCol && !showAfternoonCol);

    const headers = [
      'Date',
      'Academic Year',
      'Term',
      'Admission/Assessment No.',
      'Learner Name',
      'Grade',
      'Stream',
      ...(includeMorning ? ['Morning Status'] : []),
      ...(includeAfternoon ? ['Afternoon Status'] : []),
      'Remarks',
    ];

    const csvRows: string[] = [headers.map(esc).join(',')];

    for (const r of rows) {
      // Filter out invalid learner summary / debug rows
      if (!r.admissionNo || !r.name || r.name.toLowerCase().includes('value') || r.admissionNo.toLowerCase().includes('value')) {
        continue;
      }
      const datesToExport = Object.keys(r.byDate).length > 0 ? Object.keys(r.byDate).sort() : [startStr];
      for (const dStr of datesToExport) {
        const dm = r.byDate[dStr] || { morning: '-', afternoon: '-', remarks: '' };
        
        // Skip row if neither session has a mark when filtered
        const hasAnyMark = (includeMorning && dm.morning !== '-') || (includeAfternoon && dm.afternoon !== '-');
        if (!hasAnyMark && (hasMorningMarks || hasAfternoonMarks)) continue;

        const sessionValues: string[] = [];
        if (includeMorning) sessionValues.push(dm.morning);
        if (includeAfternoon) sessionValues.push(dm.afternoon);

        csvRows.push(
          [
            dStr,
            academicYearFilter !== 'All Years' ? academicYearFilter : dStr.slice(0, 4),
            term,
            r.admissionNo,
            r.name,
            r.grade,
            r.stream,
            ...sessionValues,
            dm.remarks || '',
          ]
            .map(esc)
            .join(',')
        );
      }
    }

    const blob = new Blob(['\uFEFF' + csvRows.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const scopeSlug = (selectedGradeStream || 'All').replace(/[^a-zA-Z0-9_-]+/g, '_');
    a.href = url;
    a.download = reportPeriod === 'daily' || startStr === endStr
      ? `Munyaka_Attendance_${startStr}.csv`
      : `Munyaka_Attendance_${startStr}_to_${endStr}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const filteredLearners = getFilteredLearners();

  const totalLearnersCount = filteredLearners.length;
  const masterTotalCount = learners.length;
  const presentMorningCount = filteredLearners.filter(l => {
    const id = l.id || l.admissionNo || l.admissionNumber || '';
    return attendanceMap[id]?.morning === 'Present';
  }).length;
  const absentMorningCount = filteredLearners.filter(l => {
    const id = l.id || l.admissionNo || l.admissionNumber || '';
    return attendanceMap[id]?.morning === 'Absent';
  }).length;
  const presentAfternoonCount = filteredLearners.filter(l => {
    const id = l.id || l.admissionNo || l.admissionNumber || '';
    return attendanceMap[id]?.afternoon === 'Present';
  }).length;
  const absentAfternoonCount = filteredLearners.filter(l => {
    const id = l.id || l.admissionNo || l.admissionNumber || '';
    return attendanceMap[id]?.afternoon === 'Absent';
  }).length;

  const getFilterBannerDescription = () => {
    const gText = selectedGrade === 'all' ? 'All Grades' : selectedGrade;
    const sText = selectedStream === 'all' ? 'All Streams' : selectedStream;
    return `${gText}, ${sText}`;
  };

  return (
    <div className="space-y-6 pb-16 printable-attendance-report">
      {/* Printable Report Header (Visible only on print or report export) */}
      <div className="hidden print:block mb-6 text-center border-b pb-4">
        <h1 className="text-2xl font-bold tracking-tight text-slate-900">Munyaka Primary & Junior School</h1>
        <p className="text-sm font-medium text-slate-700">Official Learner Attendance & Roll Call Report</p>
        <div className="flex justify-center gap-6 text-xs text-slate-600 mt-2">
          <span>Academic Year: <b>{academicYearFilter}</b></span>
          <span>Period: <b className="capitalize">{reportPeriod}</b></span>
          <span>Date/Range: <b>{selectedDate}</b></span>
          <span>Scope: <b>{getFilterBannerDescription()}</b></span>
        </div>
      </div>

      {/* Header Banner */}
      <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4 bg-gradient-to-r from-emerald-600 via-teal-600 to-cyan-700 p-6 rounded-2xl text-white shadow-xl no-print">
        <div>
          <div className="flex flex-wrap items-center gap-2 mb-1">
            <Badge variant="outline" className="bg-white/20 text-white border-white/30 text-xs px-2.5 py-0.5 whitespace-nowrap">
              {isAdmin ? 'Admin Portal' : 'Teacher Portal'}
            </Badge>
            <Badge variant="outline" className="bg-emerald-500/30 text-emerald-100 border-emerald-400/40 text-xs flex items-center gap-1 whitespace-nowrap">
              <Sparkles className="w-3 h-3" /> Master Directory Synced
            </Badge>
          </div>
          <h1 className="text-2xl font-black tracking-tight">Learner Attendance & Roll Call</h1>
          <p className="text-emerald-100 text-sm mt-1">
            Directly synchronized with the primary master learners database and Admin Roll Call records.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {isAdmin && (
            <>
              <div className="flex items-center gap-2 bg-black/20 px-3 py-2 rounded-xl border border-white/10">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-emerald-100">
                  {bypassCutoff ? <Unlock className="w-4 h-4 text-emerald-300" /> : <Lock className="w-4 h-4 text-amber-300" />}
                  <span>Admin Schedule Override:</span>
                </div>
                <Button
                  size="sm"
                  variant={bypassCutoff ? 'default' : 'outline'}
                  className={`h-7 text-xs px-3 ${bypassCutoff ? 'bg-emerald-500 text-white hover:bg-emerald-600 border-none' : 'bg-white/10 text-white hover:bg-white/20 border-white/20'}`}
                  onClick={() => {
                    const nextVal = !bypassCutoff;
                    setBypassCutoff(nextVal);
                    localStorage.setItem('adminScheduleOverride', JSON.stringify(nextVal));
                    toast.success(nextVal ? 'Admin Schedule Override Active (bypassing time cutoffs)!' : 'Admin Schedule Override turned off (enforcing cutoff times).');
                  }}
                >
                  {bypassCutoff ? 'Active' : 'Off'}
                </Button>
              </div>

              <div className="flex items-center gap-2 bg-black/20 px-3 py-2 rounded-xl border border-white/10">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-emerald-100">
                  {morningLocked ? <Lock className="w-4 h-4 text-rose-300" /> : <Unlock className="w-4 h-4 text-emerald-300" />}
                  <span>Manual Morning:</span>
                </div>
                <Button
                  size="sm"
                  variant={morningLocked ? 'destructive' : 'outline'}
                  className={`h-7 text-xs px-3 ${morningLocked ? 'bg-rose-600 text-white hover:bg-rose-700' : 'bg-emerald-500/80 text-white hover:bg-emerald-600 border-none'}`}
                  onClick={toggleManualMorningLock}
                >
                  {morningLocked ? 'Locked' : 'Unlocked'}
                </Button>
              </div>

              <div className="flex items-center gap-2 bg-black/20 px-3 py-2 rounded-xl border border-white/10">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-emerald-100">
                  {afternoonLocked ? <Lock className="w-4 h-4 text-rose-300" /> : <Unlock className="w-4 h-4 text-emerald-300" />}
                  <span>Manual Afternoon:</span>
                </div>
                <Button
                  size="sm"
                  variant={afternoonLocked ? 'destructive' : 'outline'}
                  className={`h-7 text-xs px-3 ${afternoonLocked ? 'bg-rose-600 text-white hover:bg-rose-700' : 'bg-emerald-500/80 text-white hover:bg-emerald-600 border-none'}`}
                  onClick={toggleManualAfternoonLock}
                >
                  {afternoonLocked ? 'Locked' : 'Unlocked'}
                </Button>
              </div>
            </>
          )}

          <div className="flex flex-wrap items-center gap-2">
            {/* Academic Year Filter */}
            <select
              value={academicYearFilter}
              onChange={(e) => setAcademicYearFilter(e.target.value)}
              className="bg-white/10 text-white border border-white/20 rounded-xl px-2.5 py-1.5 text-xs font-medium focus:outline-none focus:ring-2 focus:ring-white/40 [&>option]:bg-slate-900 [&>option]:text-white"
            >
              <option value="All Years">All Years</option>
              <option value="2025">2025</option>
              <option value="2026">2026</option>
            </select>

            {/* Period / Scope Filter */}
            <select
              value={reportPeriod}
              onChange={(e) => setReportPeriod(e.target.value)}
              className="bg-white/10 text-white border border-white/20 rounded-xl px-2.5 py-1.5 text-xs font-medium focus:outline-none focus:ring-2 focus:ring-white/40 [&>option]:bg-slate-900 [&>option]:text-white"
            >
              <option value="daily">Daily</option>
              <option value="weekly">Weekly</option>
              <option value="monthly">Monthly</option>
              <option value="termly">Termly</option>
              <option value="yearly">Yearly</option>
              <option value="custom">Custom Date Range</option>
            </select>

            {reportPeriod === 'daily' && (
              <input
                type="date"
                value={selectedDate}
                onChange={(e) => setSelectedDate(e.target.value)}
                className="bg-white/10 text-white border border-white/20 rounded-xl px-2 py-1.5 text-xs font-medium focus:outline-none focus:ring-2 focus:ring-white/40"
              />
            )}

            {reportPeriod === 'termly' && (
              <select
                value={normalizeTermValue(selectedTerm) || selectedTerm}
                onChange={(e) => setSelectedTerm(normalizeTermValue(e.target.value) || e.target.value)}
                className="bg-white/10 text-white border border-white/20 rounded-xl px-2.5 py-1.5 text-xs font-medium focus:outline-none focus:ring-2 focus:ring-white/40 [&>option]:bg-slate-900 [&>option]:text-white"
              >
                <option value="Term 1">Term 1</option>
                <option value="Term 2">Term 2</option>
                <option value="Term 3">Term 3</option>
              </select>
            )}

            {reportPeriod === 'custom' && (
              <div className="flex items-center gap-1.5">
                <input
                  type="date"
                  value={customStartDate}
                  onChange={(e) => setCustomStartDate(e.target.value)}
                  className="bg-white/10 text-white border border-white/20 rounded-xl px-2 py-1.5 text-xs font-medium"
                />
                <span className="text-white text-xs">to</span>
                <input
                  type="date"
                  value={customEndDate}
                  onChange={(e) => setCustomEndDate(e.target.value)}
                  className="bg-white/10 text-white border border-white/20 rounded-xl px-2 py-1.5 text-xs font-medium"
                />
              </div>
            )}

            {/* Grade Filter */}
            <select
              value={selectedGrade}
              onChange={(e) => setSelectedGrade(e.target.value)}
              className="bg-white/10 text-white border border-white/20 rounded-xl px-2.5 py-1.5 text-xs font-medium focus:outline-none focus:ring-2 focus:ring-white/40 [&>option]:bg-slate-900 [&>option]:text-white"
            >
              <option value="all">All Grades</option>
              {grades.map(g => (
                <option key={g} value={g}>{g}</option>
              ))}
            </select>

            {/* Stream Filter */}
            <select
              value={selectedStream}
              onChange={(e) => setSelectedStream(e.target.value)}
              className="bg-white/10 text-white border border-white/20 rounded-xl px-2.5 py-1.5 text-xs font-medium focus:outline-none focus:ring-2 focus:ring-white/40 [&>option]:bg-slate-900 [&>option]:text-white"
            >
              <option value="all">All Streams</option>
              {streams.map(s => (
                <option key={s} value={s}>{s}</option>
              ))}
            </select>

            <Button
              onClick={handleDownloadAttendanceReport}
              variant="outline"
              className="bg-white/20 text-white border-white/30 hover:bg-white/30 gap-1.5 text-xs font-semibold"
            >
              <Download className="w-3.5 h-3.5" /> Download CSV Sheet
            </Button>
            <Button
              onClick={() => {
                window.print();
              }}
              variant="outline"
              className="bg-white/20 text-white border-white/30 hover:bg-white/30 gap-1.5 text-xs font-semibold"
            >
              <FileText className="w-3.5 h-3.5" /> Print / Save PDF
            </Button>
          </div>

          <Button
            onClick={() => {
              loadRollCallRecords();
              toast.success('Refreshed learners & attendance data');
            }}
            variant="outline"
            className="bg-white/10 text-white border-white/20 hover:bg-white/20 gap-2 text-xs"
          >
            <RefreshCw className="w-3.5 h-3.5" /> Refresh Data
          </Button>
        </div>
      </div>

  {/* Status Indicators & Helper Message */}
      <div className="space-y-4">
        {/* Status Indicators */}
        <div className="flex gap-3">
          <span className={`px-3 py-1 rounded-lg text-xs font-bold text-white ${isMorningOpen ? 'bg-emerald-600' : 'bg-rose-600'}`}>
            Morning Session: {isMorningOpen ? 'Unlocked (Active)' : 'Locked'}
          </span>
          <span className={`px-3 py-1 rounded-lg text-xs font-bold text-white ${isAfternoonOpen ? 'bg-emerald-600' : 'bg-rose-600'}`}>
            Afternoon Session: {isAfternoonOpen ? 'Unlocked (Active)' : 'Locked'}
          </span>
        </div>

        {/* Helper Message */}
        <p className="text-xs text-slate-500">
          * Morning marking active {morningFromTime} – {morningCutoffTime}. Afternoon marking active {afternoonFromTime} – {afternoonCutoffTime}.
        </p>
      </div>

  {/* Time Lock Status Banners */}
  {morningLocked && (!isAdmin || !bypassCutoff) && (
    <div className="bg-amber-50 border-l-4 border-amber-500 p-4 rounded-xl shadow-sm flex items-center justify-between">
      <div className="flex items-center gap-3">
        <Clock className="w-5 h-5 text-amber-600" />
        <div>
          <p className="text-sm font-bold text-amber-900">Morning attendance is locked after {morningCutoffTime}.</p>
          <p className="text-xs text-amber-700">Submissions and status updates for morning sessions are restricted. {isAdmin ? 'Administrators can bypass using the toggle above or adjust cutoff time.' : ''}</p>
        </div>
      </div>
      <Badge variant="outline" className="bg-amber-100 text-amber-800 border-amber-300">Morning Locked</Badge>
    </div>
  )}

  {afternoonLocked && (!isAdmin || !bypassCutoff) && (
    <div className="bg-amber-50 border-l-4 border-amber-500 p-4 rounded-xl shadow-sm flex items-center justify-between">
      <div className="flex items-center gap-3">
        <Clock className="w-5 h-5 text-amber-600" />
        <div>
          <p className="text-sm font-bold text-amber-900">Afternoon attendance is locked after {afternoonCutoffTime}.</p>
          <p className="text-xs text-amber-700">Submissions and status updates for afternoon sessions are restricted. {isAdmin ? 'Administrators can bypass using the toggle above or adjust cutoff time.' : ''}</p>
        </div>
      </div>
      <Badge variant="outline" className="bg-amber-100 text-amber-800 border-amber-300">Afternoon Locked</Badge>
    </div>
  )}

  {/* Admin Cutoff Settings Box */}
  {isAdmin && (
    <Card className="border-indigo-100 bg-indigo-50/40 shadow-sm">
      <CardContent className="p-4 flex flex-col lg:flex-row items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="w-9 h-9 rounded-xl bg-indigo-100 flex items-center justify-center text-indigo-700 font-bold">
            <Clock className="w-5 h-5" />
          </div>
          <div>
            <h4 className="text-sm font-bold text-indigo-950">Configurable Attendance Cutoff Times</h4>
            <p className="text-xs text-indigo-700">Customize the exact locking hours and time ranges for morning and afternoon sessions across the school.</p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3 w-full lg:w-auto">
          <div className="flex items-center gap-2 bg-white px-3 py-1.5 rounded-xl border border-indigo-200">
            <span className="text-xs font-semibold text-slate-700">Morning From:</span>
            <input
              type="time"
              value={morningFromTime}
              onChange={(e) => handleMorningFromChange(e.target.value)}
              className="text-xs font-mono font-bold text-indigo-900 bg-slate-50 border border-slate-200 rounded px-2 py-0.5 outline-none focus:ring-1 focus:ring-indigo-500"
            />
          </div>

          <div className="flex items-center gap-2 bg-white px-3 py-1.5 rounded-xl border border-indigo-200">
            <span className="text-xs font-semibold text-slate-700">Morning To:</span>
            <input
              type="time"
              value={morningCutoffTime}
              onChange={(e) => handleMorningCutoffChange(e.target.value)}
              className="text-xs font-mono font-bold text-indigo-900 bg-slate-50 border border-slate-200 rounded px-2 py-0.5 outline-none focus:ring-1 focus:ring-indigo-500"
            />
          </div>

          <div className="flex items-center gap-2 bg-white px-3 py-1.5 rounded-xl border border-indigo-200">
            <span className="text-xs font-semibold text-slate-700">Afternoon From:</span>
            <input
              type="time"
              value={afternoonFromTime}
              onChange={(e) => handleAfternoonFromChange(e.target.value)}
              className="text-xs font-mono font-bold text-indigo-900 bg-slate-50 border border-slate-200 rounded px-2 py-0.5 outline-none focus:ring-1 focus:ring-indigo-500"
            />
          </div>

          <div className="flex items-center gap-2 bg-white px-3 py-1.5 rounded-xl border border-indigo-200">
            <span className="text-xs font-semibold text-slate-700">Afternoon To:</span>
            <input
              type="time"
              value={afternoonCutoffTime}
              onChange={(e) => handleAfternoonCutoffChange(e.target.value)}
              className="text-xs font-mono font-bold text-indigo-900 bg-slate-50 border border-slate-200 rounded px-2 py-0.5 outline-none focus:ring-1 focus:ring-indigo-500"
            />
          </div>
        </div>
      </CardContent>
    </Card>
  )}

      {/* Stats Overview */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: '1rem', width: '100%' }}>
        <Card className="border-emerald-100 shadow-sm bg-gradient-to-br from-white to-emerald-50/30">
          <CardContent className="p-4 flex items-center justify-between">
            <div>
              <p className="text-[11px] font-medium text-slate-500 uppercase tracking-wider">Total Learners</p>
              <h3 className="text-xl font-bold text-slate-800 mt-1">{totalLearnersCount}</h3>
              <p className="text-[10px] text-emerald-600 font-medium mt-1">Master DB: {masterTotalCount}</p>
            </div>
            <div className="w-10 h-10 rounded-xl bg-emerald-100 flex items-center justify-center text-emerald-600 shadow-inner">
              <Users className="w-5 h-5" />
            </div>
          </CardContent>
        </Card>

        <Card className="border-emerald-100 shadow-sm bg-gradient-to-br from-white to-emerald-50/30">
          <CardContent className="p-4 flex items-center justify-between">
            <div>
              <p className="text-[11px] font-medium text-slate-500 uppercase tracking-wider">Present (Morning)</p>
              <h3 className="text-xl font-bold text-emerald-600 mt-1">{presentMorningCount}</h3>
              <p className="text-[10px] text-slate-500 mt-1">
                {totalLearnersCount > 0 ? `${Math.round((presentMorningCount / totalLearnersCount) * 100)}% rate` : '0%'}
              </p>
            </div>
            <div className="w-10 h-10 rounded-xl bg-emerald-100 flex items-center justify-center text-emerald-600 shadow-inner">
              <CheckCircle2 className="w-5 h-5" />
            </div>
          </CardContent>
        </Card>

        <Card className="border-amber-100 shadow-sm bg-gradient-to-br from-white to-amber-50/30">
          <CardContent className="p-4 flex items-center justify-between">
            <div>
              <p className="text-[11px] font-medium text-slate-500 uppercase tracking-wider">Absent (Morning)</p>
              <h3 className="text-xl font-bold text-amber-600 mt-1">{absentMorningCount}</h3>
              <p className="text-[10px] text-amber-600 font-medium mt-1">Follow-up needed</p>
            </div>
            <div className="w-10 h-10 rounded-xl bg-amber-100 flex items-center justify-center text-amber-600 shadow-inner">
              <XCircle className="w-5 h-5" />
            </div>
          </CardContent>
        </Card>

        <Card className="border-indigo-100 shadow-sm bg-gradient-to-br from-white to-indigo-50/30">
          <CardContent className="p-4 flex items-center justify-between">
            <div>
              <p className="text-[11px] font-medium text-slate-500 uppercase tracking-wider">Present (Afternoon)</p>
              <h3 className="text-xl font-bold text-indigo-600 mt-1">{presentAfternoonCount}</h3>
              <p className="text-[10px] text-slate-500 mt-1">
                {totalLearnersCount > 0 ? `${Math.round((presentAfternoonCount / totalLearnersCount) * 100)}% rate` : '0%'}
              </p>
            </div>
            <div className="w-10 h-10 rounded-xl bg-indigo-100 flex items-center justify-center text-indigo-600 shadow-inner">
              <CheckCircle2 className="w-5 h-5" />
            </div>
          </CardContent>
        </Card>

        <Card className="border-orange-100 shadow-sm bg-gradient-to-br from-white to-orange-50/30">
          <CardContent className="p-4 flex items-center justify-between">
            <div>
              <p className="text-[11px] font-medium text-slate-500 uppercase tracking-wider">Absent (Afternoon)</p>
              <h3 className="text-xl font-bold text-orange-600 mt-1">{absentAfternoonCount}</h3>
              <p className="text-[10px] text-orange-600 font-medium mt-1">Follow-up needed</p>
            </div>
            <div className="w-10 h-10 rounded-xl bg-orange-100 flex items-center justify-center text-orange-600 shadow-inner">
              <XCircle className="w-5 h-5" />
            </div>
          </CardContent>
        </Card>

        <Card className="border-cyan-100 shadow-sm bg-gradient-to-br from-white to-cyan-50/30">
          <CardContent className="p-4 flex items-center justify-between">
            <div>
              <p className="text-[11px] font-medium text-slate-500 uppercase tracking-wider">Roll Storage</p>
              <h3 className="text-sm font-bold text-cyan-700 mt-1 truncate">roll_call</h3>
              <p className="text-[10px] text-cyan-600 font-medium mt-1">Synced</p>
            </div>
            <div className="w-10 h-10 rounded-xl bg-cyan-100 flex items-center justify-center text-cyan-700 shadow-inner">
              <ShieldCheck className="w-5 h-5" />
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Main Content Card */}
      <Card className="border-slate-200/80 shadow-lg rounded-2xl overflow-hidden">
        <CardHeader className="bg-slate-50/80 border-b border-slate-100 pb-4">
          <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
            <div>
              <CardTitle className="text-lg font-bold text-slate-800 flex items-center gap-2">
                <CheckSquare className="w-5 h-5 text-emerald-600" />
                Roll Call Completion Register
              </CardTitle>
              <CardDescription className="text-xs text-slate-500 mt-0.5">
                Mark morning and afternoon attendance. Writes directly to shared admin storage keys.
              </CardDescription>
            </div>

            <div className="flex items-center gap-2">
              {activeSession === 'morning' && isMorningSubmitted ? (
                <div className="flex items-center gap-2">
                  <Badge variant="outline" className="bg-emerald-50 text-emerald-700 border-emerald-300 px-3 py-1.5 text-xs font-semibold gap-1.5 shadow-sm">
                    <Lock className="w-3.5 h-3.5 text-emerald-600" />
                    Session Submitted (Locked)
                  </Badge>
                  {(isAdmin || roleStr === 'jamlyan_analytics' || user?.email?.includes('admin')) && (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => handleUnlockSubmittedSession('morning')}
                      className="border-amber-300 bg-amber-50 text-amber-800 hover:bg-amber-100 text-xs h-8 gap-1"
                    >
                      <Unlock className="w-3.5 h-3.5" />
                      Unlock Submitted Session
                    </Button>
                  )}
                </div>
              ) : activeSession === 'afternoon' && isAfternoonSubmitted ? (
                <div className="flex items-center gap-2">
                  <Badge variant="outline" className="bg-emerald-50 text-emerald-700 border-emerald-300 px-3 py-1.5 text-xs font-semibold gap-1.5 shadow-sm">
                    <Lock className="w-3.5 h-3.5 text-emerald-600" />
                    Session Submitted (Locked)
                  </Badge>
                  {(isAdmin || roleStr === 'jamlyan_analytics' || user?.email?.includes('admin')) && (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => handleUnlockSubmittedSession('afternoon')}
                      className="border-amber-300 bg-amber-50 text-amber-800 hover:bg-amber-100 text-xs h-8 gap-1"
                    >
                      <Unlock className="w-3.5 h-3.5" />
                      Unlock Submitted Session
                    </Button>
                  )}
                </div>
              ) : (
                <Button
                  onClick={handleSaveAttendance}
                  disabled={isSaving || totalLearnersCount === 0 || (activeSession === 'morning' ? isMorningLocked : isAfternoonLocked)}
                  className="bg-emerald-600 hover:bg-emerald-700 text-white font-semibold shadow-md gap-2"
                >
                  <Save className="w-4 h-4" />
                  {savedSuccess ? 'Saved Successfully!' : 'Save Roll Call'}
                </Button>
              )}
            </div>
          </div>

          {/* Filter Bar */}
          <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-3 mt-4 pt-4 border-t border-slate-200/60">
            <div>
              <label className="text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1 block">Grade / Class</label>
              <Select value={selectedGrade} onValueChange={setSelectedGrade}>
                <SelectTrigger className="bg-white border-slate-200 h-9 text-xs">
                  <SelectValue placeholder="Select Grade" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Grades</SelectItem>
                  {grades.map(g => (
                    <SelectItem key={g} value={g}>{g}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div>
              <label className="text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1 block">Stream</label>
              <Select value={selectedStream} onValueChange={setSelectedStream}>
                <SelectTrigger className="bg-white border-slate-200 h-9 text-xs">
                  <SelectValue placeholder="Select Stream" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Streams</SelectItem>
                  {streams.map(s => (
                    <SelectItem key={s} value={s}>{s}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div>
              <label className="text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1 block">Active Session</label>
              <div className="inline-flex rounded-lg p-1 bg-slate-200/80 border border-slate-300 w-full h-9">
                <button
                  type="button"
                  onClick={() => {
                    if (morningLocked && (!isAdmin || !bypassCutoff)) {
                      toast.error(`Morning session is locked based on the configured cutoff time (${morningCutoffTime})`);
                      return;
                    }
                    setActiveSession('morning');
                  }}
                  className={`flex-1 rounded-md text-xs font-bold transition-all flex items-center justify-center gap-1.5 ${
                    activeSession === 'morning'
                      ? 'bg-emerald-600 text-white shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  } ${morningLocked && (!isAdmin || !bypassCutoff) ? 'opacity-60 cursor-not-allowed' : ''}`}
                  title={morningLocked && (!isAdmin || !bypassCutoff) ? `Session is locked based on the configured cutoff time (${morningCutoffTime})` : ''}
                >
                  <Clock className="w-3.5 h-3.5" />
                  {morningLocked && (!isAdmin || !bypassCutoff) ? <Lock className="w-3 h-3 ml-1" /> : null}
                  Morning Roll Call
                </button>
                <button
                  type="button"
                  onClick={() => {
                    if (afternoonLocked && (!isAdmin || !bypassCutoff)) {
                      toast.error(`Afternoon session is locked based on the configured cutoff time (${afternoonCutoffTime})`);
                      return;
                    }
                    setActiveSession('afternoon');
                  }}
                  className={`flex-1 rounded-md text-xs font-bold transition-all flex items-center justify-center gap-1.5 ${
                    activeSession === 'afternoon'
                      ? 'bg-indigo-600 text-white shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  } ${afternoonLocked && (!isAdmin || !bypassCutoff) ? 'opacity-60 cursor-not-allowed' : ''}`}
                  title={afternoonLocked && (!isAdmin || !bypassCutoff) ? `Session is locked based on the configured cutoff time (${afternoonCutoffTime})` : ''}
                >
                  <Clock className="w-3.5 h-3.5" />
                  {afternoonLocked && (!isAdmin || !bypassCutoff) ? <Lock className="w-3 h-3 ml-1" /> : null}
                  Afternoon Roll Call
                </button>
              </div>
            </div>

            <div>
              <label className="text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1 block">Search Learner</label>
              <div className="relative">
                <Input
                  placeholder="Name or Admission No..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="bg-white border-slate-200 h-9 text-xs pl-8"
                />
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2.5" />
              </div>
            </div>
          </div>
        </CardHeader>

        <CardContent className="p-0">
          {/* Banner Message */}
          <div className="bg-emerald-50/50 px-6 py-3 border-b border-emerald-100 flex flex-wrap items-center justify-between gap-3 text-xs">
            <div className="flex items-center gap-2 text-emerald-800 font-medium">
              <AlertCircle className="w-4 h-4 text-emerald-600" />
              <span>Showing <strong>{totalLearnersCount}</strong> learners — Active Session: <strong className="uppercase text-emerald-900 bg-emerald-100 px-1.5 py-0.5 rounded">{activeSession}</strong></span>
            </div>

            <div className="flex items-center gap-2">
              <span className="text-slate-500 font-medium">Quick Mark All ({activeSession}):</span>
              <Button size="sm" variant="outline" className="h-7 text-xs bg-white text-emerald-700 border-emerald-200 hover:bg-emerald-100" onClick={() => markAll(activeSession, 'Present')}>
                All {activeSession} Present
              </Button>
              {selectedCount > 0 && (
                <Button size="sm" variant="outline" className="h-7 text-xs bg-white text-amber-700 border-amber-200 hover:bg-amber-100" onClick={unmarkSelectedActiveSession}>
                  Unmark Selected ({selectedCount})
                </Button>
              )}
            </div>
          </div>

          {/* Learners Table */}
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse whitespace-nowrap text-[10px]">
              <thead>
                <tr className="bg-slate-100/80 text-slate-600 font-semibold border-b border-slate-200 text-[10px] uppercase tracking-tight">
                  <th className="py-1.5 px-2 w-8 text-center whitespace-nowrap">
                    <input
                      type="checkbox"
                      checked={filteredLearners.length > 0 && filteredLearners.every((l) => selectedLearners[l.id || l.admissionNo || l.admissionNumber || ''])}
                      onChange={toggleSelectAll}
                      className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500 w-3.5 h-3.5 cursor-pointer"
                      title="Select All Filtered Learners"
                    />
                  </th>
                  <th className="py-1.5 px-2 whitespace-nowrap">Admission No</th>
                  <th className="py-1.5 px-2 whitespace-nowrap">Learner Name</th>
                  <th className="py-1.5 px-2 whitespace-nowrap">Grade / Stream</th>
                  <th className="py-1.5 px-2 text-center whitespace-nowrap">
                    <span className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-bold leading-tight whitespace-nowrap ${activeSession === 'morning' ? 'bg-emerald-600 text-white shadow' : 'bg-slate-200 text-slate-700'}`}>
                      Morning Roll Call {activeSession === 'morning' && '• Active'}
                    </span>
                  </th>
                  <th className="py-1.5 px-2 text-center whitespace-nowrap">
                    <span className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-bold leading-tight whitespace-nowrap ${activeSession === 'afternoon' ? 'bg-indigo-600 text-white shadow' : 'bg-slate-200 text-slate-700'}`}>
                      Afternoon Roll Call {activeSession === 'afternoon' && '• Active'}
                    </span>
                  </th>
                  <th className="py-1.5 px-2 whitespace-nowrap">Remarks</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredLearners.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="text-center py-12 text-slate-400">
                      <div className="flex flex-col items-center justify-center space-y-2">
                        <Users className="w-10 h-10 text-slate-300" />
                        <p className="font-medium text-slate-600">No learners found in master database matching this filter.</p>
                        <p className="text-slate-400 text-xs">Select "All Grades" and "All Streams" to view all registered master learners.</p>
                      </div>
                    </td>
                  </tr>
                ) : (
                  filteredLearners.map((learner, idx) => {
                    const id = learner.id || learner.admissionNo || learner.admissionNumber || `learner_${idx}`;
                    const adm = cleanAdmissionNo(learner.admissionNo || learner.admissionNumber);
                    const name = learner.name || learner.fullName || learner.learnerName || 'Unnamed Learner';
                    const grade = learner.grade || learner.classLevel || '-';
                    const stream = learner.stream || '-';
                    
                    const currentData = attendanceMap[id] || { morning: null, afternoon: null, remarks: '' };

                    return (
                      <tr key={id} className="hover:bg-slate-50/80 transition-colors whitespace-nowrap">
                        <td className="py-1.5 px-2 text-center font-medium text-slate-400 text-[10px] whitespace-nowrap">
                          <input
                            type="checkbox"
                            checked={!!selectedLearners[id]}
                            onChange={() => toggleSelectLearner(id)}
                            className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500 w-3.5 h-3.5 cursor-pointer"
                          />
                        </td>
                        <td className="py-1.5 px-2 font-mono font-medium text-slate-700 text-[10px] whitespace-nowrap">{adm}</td>
                        <td className="py-1.5 px-2 font-semibold text-slate-900 text-[11px] whitespace-nowrap">{name}</td>
                        <td className="py-1.5 px-2 text-slate-600 whitespace-nowrap">
                          <span className="inline-flex items-center px-1.5 py-0.5 rounded-md text-[10px] font-medium bg-slate-100 text-slate-700 whitespace-nowrap">
                            {grade} {stream && stream !== '-' ? `• ${stream}` : ''}
                          </span>
                        </td>
                        <td className="py-1.5 px-2 text-center whitespace-nowrap">
                          <div className={`inline-flex rounded-lg p-0.5 bg-slate-100 border border-slate-200 ${morningLocked && (!isAdmin || !bypassCutoff) ? 'opacity-60 cursor-not-allowed' : ''}`}>
                            {['Present', 'Absent', 'Late', 'Excused'].map(status => {
                              const active = currentData.morning === status;
                              const isLocked = morningLocked && (!isAdmin || !bypassCutoff);
                              return (
                                <button
                                  key={status}
                                  type="button"
                                  disabled={isLocked}
                                  onClick={() => handleStatusChange(id, 'morning', status)}
                                  className={`px-1.5 py-0.5 rounded text-[10px] font-medium whitespace-nowrap transition-all ${
                                    isLocked ? 'cursor-not-allowed' : ''
                                  } ${
                                    active
                                      ? status === 'Present' ? 'bg-emerald-600 text-white shadow-sm'
                                        : status === 'Absent' ? 'bg-rose-600 text-white shadow-sm'
                                        : status === 'Late' ? 'bg-amber-500 text-white shadow-sm'
                                        : 'bg-cyan-600 text-white shadow-sm'
                                      : 'text-slate-600 hover:text-slate-900'
                                  }`}
                                >
                                  {status.charAt(0)}
                                </button>
                              );
                            })}
                          </div>
                        </td>
                        <td className="py-1.5 px-2 text-center whitespace-nowrap">
                          <div className={`inline-flex rounded-lg p-0.5 bg-slate-100 border border-slate-200 ${afternoonLocked && (!isAdmin || !bypassCutoff) ? 'opacity-60 cursor-not-allowed' : ''}`}>
                            {['Present', 'Absent', 'Late', 'Excused'].map(status => {
                              const active = currentData.afternoon === status;
                              const isLocked = afternoonLocked && (!isAdmin || !bypassCutoff);
                              return (
                                <button
                                  key={status}
                                  type="button"
                                  disabled={isLocked}
                                  onClick={() => handleStatusChange(id, 'afternoon', status)}
                                  className={`px-1.5 py-0.5 rounded text-[10px] font-medium whitespace-nowrap transition-all ${
                                    isLocked ? 'cursor-not-allowed' : ''
                                  } ${
                                    active
                                      ? status === 'Present' ? 'bg-indigo-600 text-white shadow-sm'
                                        : status === 'Absent' ? 'bg-rose-600 text-white shadow-sm'
                                        : status === 'Late' ? 'bg-amber-500 text-white shadow-sm'
                                        : 'bg-cyan-600 text-white shadow-sm'
                                      : 'text-slate-600 hover:text-slate-900'
                                  }`}
                                >
                                  {status.charAt(0)}
                                </button>
                              );
                            })}
                          </div>
                        </td>
                        <td className="py-1.5 px-2 whitespace-nowrap">
                          <Input
                            placeholder="Optional remarks..."
                            value={currentData.remarks}
                            onChange={(e) => handleRemarksChange(id, e.target.value)}
                            className="h-7 text-[10px] bg-white border-slate-200 px-2"
                          />
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>

          <div className="bg-slate-50 p-4 border-t border-slate-200 flex items-center justify-between">
            <p className="text-xs text-slate-500">
              Legend: <strong>P</strong> = Present, <strong>A</strong> = Absent, <strong>L</strong> = Late, <strong>E</strong> = Excused
            </p>
            {activeSession === 'morning' && isMorningSubmitted ? (
              <div className="flex items-center gap-2">
                <Badge variant="outline" className="bg-emerald-50 text-emerald-700 border-emerald-300 px-3 py-1.5 text-xs font-semibold gap-1.5 shadow-sm">
                  <Lock className="w-3.5 h-3.5 text-emerald-600" />
                  Session Submitted (Locked)
                </Badge>
                {(isAdmin || roleStr === 'jamlyan_analytics' || user?.email?.includes('admin')) && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => handleUnlockSubmittedSession('morning')}
                    className="border-amber-300 bg-amber-50 text-amber-800 hover:bg-amber-100 text-xs h-8 gap-1"
                  >
                    <Unlock className="w-3.5 h-3.5" />
                    Unlock Submitted Session
                  </Button>
                )}
              </div>
            ) : activeSession === 'afternoon' && isAfternoonSubmitted ? (
              <div className="flex items-center gap-2">
                <Badge variant="outline" className="bg-emerald-50 text-emerald-700 border-emerald-300 px-3 py-1.5 text-xs font-semibold gap-1.5 shadow-sm">
                  <Lock className="w-3.5 h-3.5 text-emerald-600" />
                  Session Submitted (Locked)
                </Badge>
                {(isAdmin || roleStr === 'jamlyan_analytics' || user?.email?.includes('admin')) && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => handleUnlockSubmittedSession('afternoon')}
                    className="border-amber-300 bg-amber-50 text-amber-800 hover:bg-amber-100 text-xs h-8 gap-1"
                  >
                    <Unlock className="w-3.5 h-3.5" />
                    Unlock Submitted Session
                  </Button>
                )}
              </div>
            ) : (
              <Button
                onClick={handleSaveAttendance}
                disabled={isSaving || totalLearnersCount === 0 || (activeSession === 'morning' ? isMorningLocked : isAfternoonLocked)}
                className="bg-emerald-600 hover:bg-emerald-700 text-white font-semibold shadow-md gap-2"
              >
                <Save className="w-4 h-4" />
                {savedSuccess ? 'Saved Successfully!' : 'Save Roll Call'}
              </Button>
            )}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
