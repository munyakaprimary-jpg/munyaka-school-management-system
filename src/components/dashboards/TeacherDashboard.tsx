import React from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '@/context/AuthContext';
import {
  Users,
  ClipboardCheck,
  BookOpen,
  Calendar,
  Sparkles,
  ArrowRight,
  FileSpreadsheet,
  Megaphone,
  Lock,
  Bell,
  Clock,
  BookmarkCheck,
  FileText,
  AlertCircle,
  Laptop,
  Monitor,
  Wrench,
  CheckCircle2,
  Plus,
  X
} from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { readGradesAndStreams, getStreamsForGrade } from '@/services/gradesStreamsConfig';
import { getStaffMaster } from '@/services/staffMasterService';
import { withDerivedAllocations } from '@/utils/staffAllocationRules';
import { useCentralData } from '@/hooks/useCentralData';
import TeacherExportModule from '@/components/teacher/TeacherExportModule';
import TeacherSyncQrGenerator from '@/components/teacher/TeacherSyncQrGenerator';
import { getFormattedRoleLabel } from '@/utils/staffRoleUtils';
import { getCanonicalStaffId } from '@/utils/staffCanonicalUtils';
import { matchesBoundClass, getStaffAllocationPairs, getStaffAllocationClassOptions, getStaffAllocatedSubjects, formatClassLabel } from '@/utils/classLockUtils';
import { extractSubjectLabels } from '@/utils/subjectLabels';
import { db } from '@/config/firebase';
import { doc, setDoc } from 'firebase/firestore';
import { pullDocumentGoverned } from '@/services/centralizedPull';
import { useTeacherPortalLockState } from '@/hooks/useTeacherPortalLockState';
import TeacherPortalLockedScreen from '@/components/teacher/TeacherPortalLockedScreen';
import { sanitizeDocument } from '@/utils/firestoreSanitize';
import { markStaffDirty } from '@/services/incrementalSyncEngine';
import { getActiveSchoolId } from '@/services/granularFirestoreSync';
import { useLiveRecords, useTombstoneVersion } from '@/services/cascadeDelete';
import { PinnedPosterCard } from '@/components/posters/PinnedPosterCard';
import { filterIctHardwareItems, isIctItemOperational, isIctItemUnderMaintenance } from '@/utils/ictAssetFilter';

export default function TeacherDashboard() {
  const isLocked = useTeacherPortalLockState();
  const navigate = useNavigate();
  const { user } = useAuth();
  
  // Dynamic User Profile details from session
  const displayName = user?.name || (user as any)?.username || 'Staff Member';
  const userRole = user?.role || 'Staff Member';
  const centralData = useCentralData();
  const students = (centralData as any)?.students || [];
  const marks = (centralData as any)?.marks || [];
  const notices = (centralData as any)?.notices || [];
  const settings = (centralData as any)?.settings || {};

  const teacherName = user?.name || (user as any)?.username || 'Teacher';
  
  // Unique storage key per teacher for class lock persistence
  const lockStorageKey = `munyaka_teacher_class_lock_${String(user?.id || user?.email || teacherName).toLowerCase().replace(/[^a-z0-9]/g, '_')}`;
  
  const teacherRole = user?.role || 'subject_teacher';
  const staffTitle = String((user as any)?.title || (user as any)?.category || '');
  const title = staffTitle.toLowerCase();
  
  // Robust Role Matching for Library Teacher / Librarian with Foolproof Name Fallback
  const currUserObj = (() => {
    try {
      return JSON.parse(localStorage.getItem('munyaka_current_user') || '{}');
    } catch {
      return {};
    }
  })();

  // Available dynamic grades and streams configuration with live sync listener
  const [gradesStreamsConfig, setGradesStreamsConfig] = React.useState(() => readGradesAndStreams());

  React.useEffect(() => {
    const handleStorageChange = () => {
      setGradesStreamsConfig(readGradesAndStreams());
    };
    window.addEventListener('storage', handleStorageChange);
    const interval = setInterval(() => {
      setGradesStreamsConfig(readGradesAndStreams());
    }, 1500);
    return () => {
      window.removeEventListener('storage', handleStorageChange);
      clearInterval(interval);
    };
  }, []);
  const allDynamicClassOptions = React.useMemo(() => {
    const list: string[] = [];
    gradesStreamsConfig.grades.forEach(grade => {
      const streamsForGrade = getStreamsForGrade(grade, gradesStreamsConfig);
      if (streamsForGrade.length > 0) {
        streamsForGrade.forEach(stream => {
          list.push(`${grade} ${stream}`);
        });
      } else {
        list.push(`${grade} Blue`);
        list.push(`${grade} Green`);
      }
    });
    return list.length > 0 ? list : [
      'Grade 1 Blue', 'Grade 1 Green',
      'Grade 2 Blue', 'Grade 2 Green',
      'Grade 3 Blue', 'Grade 3 Green',
      'Grade 4 Blue', 'Grade 4 Green',
      'Grade 5 Blue', 'Grade 5 Green',
      'Grade 6 Blue', 'Grade 6 Green',
      'Grade 7 Blue', 'Grade 8 Blue', 'Grade 9 Blue'
    ];
  }, [gradesStreamsConfig]);
  const [selectedClassState, setSelectedClassState] = React.useState<string>(() => {
    // No fake 'Grade 4 Blue' default: an unallocated teacher must surface
    // as unbound (and be prompted to select), never silently bound to a
    // wrong class. Allocation auto-binding happens below once the staff
    // record is resolved.
    return currUserObj.assignedClass || (user as any)?.assignedClass || (user as any)?.gradeStream || (user as any)?.assignedGrade || '';
  });
  const selectedClass = selectedClassState;
  const setSelectedClass = setSelectedClassState;

  // Live-sync against Staff Directory to ensure true role is always respected
  const activeEmail = String(currUserObj.email || user?.email || '').trim().toLowerCase();
  const activeStaffId = String(currUserObj.staff_id || currUserObj.staffId || user?.staff_id || '').trim();
  let trueStaffRecord: any = null;
  try {
    const staffMaster = getStaffMaster();
    trueStaffRecord = staffMaster.find(s =>
      (activeEmail && String(s.email || '').trim().toLowerCase() === activeEmail) ||
      (activeStaffId && String(s.staffId || '').trim() === activeStaffId) ||
      (currUserObj.name && String(s.name || '').trim().toUpperCase() === String(currUserObj.name).trim().toUpperCase())
    );
  } catch {}

  if (isLocked) {
    return <TeacherPortalLockedScreen />;
  }

  const resolvedSysRole = String(trueStaffRecord?.systemRole || trueStaffRecord?.role || currUserObj.rbacRole || currUserObj.role || '').trim();
  const normalizedRole = resolvedSysRole.toUpperCase().replace(/\s+/g, '_');
  const normalizedRoleLower = normalizedRole.toLowerCase();

  const userName = String(currUserObj.name || currUserObj.fullName || trueStaffRecord?.name || user?.name || '').toUpperCase();
  const assignedDept = String(trueStaffRecord?.department || currUserObj.assignedDepartment || currUserObj.department || '').toLowerCase();
  
  const isLibraryStaff =
    normalizedRoleLower.includes('library') ||
    assignedDept.includes('library') ||
    userName.includes('JANET GATHONI');

  const isIctStaff =
    normalizedRoleLower.includes('ict') ||
    normalizedRoleLower.includes('it') ||
    assignedDept.includes('ict') ||
    userName.includes('JAMES NDIKI');

  const hasAssignedClass = Boolean(selectedClassState && selectedClassState !== 'No Class Assigned');

  const isClassTeacher = hasAssignedClass && !isLibraryStaff && !isIctStaff;
  const assignedClassLabel = selectedClassState || (isLibraryStaff ? 'Library & Media Center' : isIctStaff ? 'ICT Department' : 'No Class Assigned');
  
  const welcomeSubtitle = isLibraryStaff
    ? `You are signed in as ${teacherName} (Staff). Your dashboard is assigned to Library & Resource Management.`
    : isIctStaff
    ? `You are signed in as ${teacherName} (Staff). Your dashboard is assigned to ICT Lab & Digital Learning Management.`
    : isClassTeacher
    ? `You are signed in as ${teacherName} (Staff). Your dashboard is strictly restricted to assigned class (${assignedClassLabel}) data (Mathematics, Science & Technology, and Integrated Science).`
    : `You are signed in as ${teacherName} (Staff). Your dashboard is assigned to Specialist Educator & Subject Management (Mathematics, Science & Technology, and Integrated Science).`;

  // Robust normalizer helper: strips "GRADE" case-insensitively, trims spaces, and standardizes streams
  const normalizeGradeAndStream = (gradeStr: string, streamStr: string) => {
    const cleanGrade = String(gradeStr || '')
      .replace(/grade/gi, '')
      .replace(/[^a-zA-Z0-9]/g, '')
      .trim()
      .toUpperCase();
    const cleanStream = String(streamStr || '')
      .trim()
      .toUpperCase();
    return { cleanGrade, cleanStream, combined: `${cleanGrade} ${cleanStream}`.trim() };
  };

  // ICT Teacher / ICT Technician Analytics Dashboard View
  if (isIctStaff) {
    const [devices, setDevices] = React.useState<any[]>([]);

    const fetchIctInventory = () => {
      // Strict ICT-only sources first. The general store key
      // (`munyaka_inventory`) is only consulted as a last resort and its
      // contents are always passed through the strict ICT hardware filter,
      // so stationery / lab glassware / generators / paper consumables can
      // never leak into the ICT assets list or counters.
      const keys = ['munyaka_ict_devices', 'munyaka_devices', 'ict_inventory', 'devices_list', 'munyaka_inventory'];
      for (const key of keys) {
        const raw = localStorage.getItem(key);
        if (raw) {
          try {
            const parsed = JSON.parse(raw);
            if (Array.isArray(parsed) && parsed.length > 0) {
              const ictOnly = filterIctHardwareItems(parsed);
              if (ictOnly.length > 0) {
                return ictOnly;
              }
              // This source held no genuine ICT hardware — keep looking
              // through the remaining keys instead of showing store stock.
            }
          } catch {
            // ignore
          }
        }
      }
      return [
        { id: 'DEV-001', name: 'Student Chromebook 01', category: 'Laptop', status: 'Active', condition: 'Good', location: 'ICT Lab A' },
        { id: 'DEV-002', name: 'Student Chromebook 02', category: 'Laptop', status: 'Active', condition: 'Good', location: 'ICT Lab A' },
        { id: 'DEV-003', name: 'Teacher Projector Unit', category: 'Projector', status: 'In Repair', condition: 'Fair', location: 'Main Hall' },
        { id: 'DEV-004', name: 'Computer Lab Desktop 01', category: 'Desktop', status: 'Active', condition: 'Excellent', location: 'Computer Lab 1' },
      ];
    };

    const loadIctData = () => {
      setDevices(fetchIctInventory());
    };

    React.useEffect(() => {
      loadIctData();
      const handleStorageChange = (e: StorageEvent) => {
        if (!e.key || e.key.includes('ict') || e.key.includes('device') || e.key.includes('inventory')) {
          loadIctData();
        }
      };
      window.addEventListener('storage', handleStorageChange);
      const interval = setInterval(loadIctData, 2000);
      return () => {
        window.removeEventListener('storage', handleStorageChange);
        clearInterval(interval);
      };
    }, []);

    // Defence in depth: `devices` is already ICT-filtered at load time, but
    // re-filter here so the badge, operational summary, maintenance count
    // and rendered list always derive from the exact same ICT-only set.
    const ictDevices = React.useMemo(() => filterIctHardwareItems(devices), [devices]);
    const totalDevices = ictDevices.length;
    const activeDevices = ictDevices.filter(isIctItemOperational).length;
    const underMaintenance = ictDevices.filter(isIctItemUnderMaintenance).length;
    // Devices needing attention = everything not operational (maintenance,
    // repair, damaged, decommissioned, ...). Derived from the same
    // ICT-only set so hero pills, KPI cards and rows always agree.
    const attentionNeeded = totalDevices - activeDevices;
    const operationalPct = totalDevices > 0 ? Math.round((activeDevices / totalDevices) * 100) : 0;
    const ictLabsCount = React.useMemo(() => {
      const labs = new Set<string>();
      ictDevices.forEach((d: any) => {
        const lab = String(d.lab || d.location || d.room || '').trim();
        if (lab) labs.add(lab);
      });
      return labs.size;
    }, [ictDevices]);
    const deviceStatusMeta = (dev: any) => {
      const raw = String(dev?.status || dev?.condition || 'Active').trim() || 'Active';
      const lower = raw.toLowerCase();
      if (isIctItemOperational(dev)) {
        return { label: raw, badge: 'bg-emerald-100 text-emerald-800 border border-emerald-200', dot: 'bg-emerald-500' };
      }
      if (lower.includes('repair') || lower.includes('maintenance') || lower.includes('servic')) {
        return { label: raw, badge: 'bg-amber-100 text-amber-800 border border-amber-200', dot: 'bg-amber-500' };
      }
      return { label: raw, badge: 'bg-rose-100 text-rose-800 border border-rose-200', dot: 'bg-rose-500' };
    };

    // ── Lab Timetable & Schedules (dashboard card, local-first) ────────────
    // Hydrated synchronously from localStorage on mount — no Firestore reads,
    // no loading spinner. Sources, in order:
    //   1. Dedicated lab slots (`munyaka_ict_lab_schedule`) added from this
    //      dashboard's quick-add form.
    //   2. ICT/computer lessons already in the class timetable allocations
    //      (`munyaka_timetable_allocations`), filtered to lab sessions only.
    const LAB_SCHEDULE_STORAGE_KEY = 'munyaka_ict_lab_schedule';
    const LAB_DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'];
    const LAB_DAY_ORDER: Record<string, number> = { Monday: 0, Tuesday: 1, Wednesday: 2, Thursday: 3, Friday: 4, Saturday: 5, Sunday: 6 };

    type LabSlot = {
      id: string;
      day: string;
      time: string;
      classLabel: string;
      topic: string;
      source: 'lab' | 'timetable';
    };

    const readLabSlotsFromStorage = (): LabSlot[] => {
      const slots: LabSlot[] = [];
      // 1) Dedicated lab schedule slots
      try {
        const rawLab = localStorage.getItem(LAB_SCHEDULE_STORAGE_KEY);
        if (rawLab) {
          const parsed = JSON.parse(rawLab);
          if (Array.isArray(parsed)) {
            parsed.forEach((s: any, idx: number) => {
              if (!s || typeof s !== 'object') return;
              slots.push({
                id: String(s.id || `lab-${idx}`),
                day: String(s.day || 'Monday'),
                time: String(s.time || s.slot || ''),
                classLabel: String(s.classLabel || s.class || ''),
                topic: String(s.topic || s.subject || s.sessionType || 'ICT Lab Session'),
                source: 'lab',
              });
            });
          }
        }
      } catch {}
      // 2) ICT/computer lessons from the class timetable allocations
      try {
        const rawAlloc = localStorage.getItem('munyaka_timetable_allocations');
        if (rawAlloc) {
          const parsed = JSON.parse(rawAlloc);
          if (Array.isArray(parsed)) {
            const teacherLower = String(teacherName || '').trim().toLowerCase();
            parsed.forEach((a: any, idx: number) => {
              if (!a || typeof a !== 'object') return;
              const subject = String(a.subject || '').toLowerCase();
              const isIctSubject =
                subject.includes('ict') || subject.includes('computer') ||
                subject.includes('digital') || subject.includes('coding');
              const isOwnLesson =
                teacherLower.length > 0 &&
                String(a.teacher || '').trim().toLowerCase() === teacherLower;
              if (!isIctSubject && !isOwnLesson) return;
              slots.push({
                id: String(a.id || `tt-${idx}`),
                day: String(a.day || 'Monday'),
                time: String(a.slotId || ''),
                classLabel: String(a.classKey || ''),
                topic: String(a.subject || 'ICT Lab Session'),
                source: 'timetable',
              });
            });
          }
        }
      } catch {}
      slots.sort((a, b) => {
        const dayDiff = (LAB_DAY_ORDER[a.day] ?? 99) - (LAB_DAY_ORDER[b.day] ?? 99);
        if (dayDiff !== 0) return dayDiff;
        return a.time.localeCompare(b.time);
      });
      return slots;
    };

    const [labSlots, setLabSlots] = React.useState<LabSlot[]>(() => readLabSlotsFromStorage());
    const [isAddLabSlotOpen, setIsAddLabSlotOpen] = React.useState(false);
    const [newLabSlot, setNewLabSlot] = React.useState({ day: 'Monday', time: '', classLabel: '', topic: '' });

    const refreshLabSlots = () => setLabSlots(readLabSlotsFromStorage());

    React.useEffect(() => {
      const handleStorageChange = (e: StorageEvent) => {
        if (!e.key || e.key === LAB_SCHEDULE_STORAGE_KEY || e.key === 'munyaka_timetable_allocations') {
          refreshLabSlots();
        }
      };
      window.addEventListener('storage', handleStorageChange);
      const interval = setInterval(refreshLabSlots, 3000);
      return () => {
        window.removeEventListener('storage', handleStorageChange);
        clearInterval(interval);
      };
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    const handleAddLabSlot = (e: React.FormEvent) => {
      e.preventDefault();
      const day = newLabSlot.day.trim();
      const time = newLabSlot.time.trim();
      const classLabel = newLabSlot.classLabel.trim();
      const topic = newLabSlot.topic.trim() || 'ICT Lab Session';
      if (!day || !time || !classLabel) return;
      try {
        const rawLab = localStorage.getItem(LAB_SCHEDULE_STORAGE_KEY);
        const existing = rawLab ? JSON.parse(rawLab) : [];
        const list = Array.isArray(existing) ? existing : [];
        list.push({
          id: `lab-${Date.now()}`,
          day,
          time,
          classLabel,
          topic,
          createdAt: new Date().toISOString(),
        });
        localStorage.setItem(LAB_SCHEDULE_STORAGE_KEY, JSON.stringify(list));
      } catch {}
      setNewLabSlot({ day: 'Monday', time: '', classLabel: '', topic: '' });
      setIsAddLabSlotOpen(false);
      refreshLabSlots();
    };

    const labDeviceStatusLabel = activeDevices > 0
      ? `${activeDevices} Operational`
      : totalDevices > 0
        ? `${attentionNeeded} Need Attention`
        : 'No Devices';
    const labDeviceStatusBadge = activeDevices > 0
      ? 'bg-emerald-100 text-emerald-800 border border-emerald-200'
      : totalDevices > 0
        ? 'bg-amber-100 text-amber-800 border border-amber-200'
        : 'bg-slate-100 text-slate-600 border border-slate-200';

    // Unified learners list (combining localStorage cache and central DB)
    // Reactive tombstone filtering: deleted learners drop out instantly.
    const tombstoneVersion = useTombstoneVersion();
    const allLearnersRaw = React.useMemo(() => {
      const list: any[] = [];
      try {
        const centralDb = JSON.parse(localStorage.getItem('munyaka_central_db') || '{}');
        if (Array.isArray(centralDb?.learners)) {
          list.push(...centralDb.learners);
        }
      } catch {}
      for (const key of ['munyaka_learners', 'munyaka_learners_directory', 'munyaka_learners_v2', 'munyaka_students', 'students', 'learners', 'school_students']) {
        try {
          const raw = localStorage.getItem(key);
          if (raw) {
            const parsed = JSON.parse(raw);
            if (Array.isArray(parsed)) {
              list.push(...parsed);
            }
          }
        } catch {}
      }
      if (Array.isArray(students)) list.push(...students);

      // Deduplicate by ID / admission number
      const seen = new Set();
      return list.filter(l => {
        const id = String(l?.id || l?.admissionNumber || l?.admNo || l?.uuid || l?.admission_no || Math.random());
        if (seen.has(id)) return false;
        seen.add(id);
        return true;
      });
    }, [students, tombstoneVersion]);
    const allLearners = useLiveRecords('learners', allLearnersRaw);

    // Parse grade and stream from activeAssignedClass (e.g. "Grade 4 Green")
    const [gradePart, streamPart] = React.useMemo(() => {
      const parts = assignedClassLabel.trim().split(/\s+/);
      if (parts.length >= 2) {
        return [parts.slice(0, parts.length - 1).join(' '), parts[parts.length - 1]];
      }
      return [assignedClassLabel, ''];
    }, [assignedClassLabel]);

    // Exact & normalized matching learners across directory sources for ICT / Specialist view
    const classStudents = React.useMemo(() => {
      if (!assignedClassLabel || assignedClassLabel === 'No Class Assigned') return [];
      const normTarget = normalizeGradeAndStream(gradePart, streamPart);

      return allLearners.filter((s: any) => {
        const lGradeRaw = String(s?.grade || s?.currentGrade || s?.gradeLevel || s?.class || '').trim();
        const lStreamRaw = String(s?.stream || '').trim();
        const lNorm = normalizeGradeAndStream(lGradeRaw, lStreamRaw);

        const gradeMatches = lNorm.cleanGrade === normTarget.cleanGrade ||
                             lNorm.cleanGrade.includes(normTarget.cleanGrade) ||
                             normTarget.cleanGrade.includes(lNorm.cleanGrade);
        
        const streamMatches = !normTarget.cleanStream ||
                              !lNorm.cleanStream ||
                              lNorm.cleanStream === normTarget.cleanStream ||
                              lNorm.cleanStream.includes(normTarget.cleanStream) ||
                              normTarget.cleanStream.includes(lNorm.cleanStream);

        const combinedMatches = lNorm.combined.includes(normTarget.combined) ||
                                normTarget.combined.includes(lNorm.combined);

        return (gradeMatches && streamMatches) || combinedMatches;
      });
    }, [allLearners, assignedClassLabel, gradePart, streamPart]);
  
    const totalLearners = classStudents.length;
  
    // Live attendance calculation for today
    const todayStr = new Date().toISOString().split('T')[0];
    const { attendanceToday, attendanceRate } = React.useMemo(() => {
      if (totalLearners === 0) return { attendanceToday: 0, attendanceRate: 0 };
      let present = 0;
      const enrolledIds = new Set(classStudents.map((l: any) => String(l.id || l.admissionNumber || l.admNo)));
  
      const v2Key = `munyaka_attendance_v2_${gradePart.replace(/\s+/g, '_')}_${streamPart}_${todayStr}`;
      const v2Data = localStorage.getItem(v2Key);
      if (v2Data) {
        try {
          const parsedV2 = JSON.parse(v2Data);
          if (Array.isArray(parsedV2)) {
            present = parsedV2.filter((rec: any) =>
              (enrolledIds.has(String(rec.learnerId || rec.id)) || enrolledIds.has(String(rec.admissionNumber))) &&
              (rec.status === 'present' || rec.status === 'Present' || rec.present === true)
            ).length;
          } else if (parsedV2 && typeof parsedV2 === 'object') {
            for (const [id, valEntry] of Object.entries(parsedV2)) {
              const val: any = valEntry;
              if (enrolledIds.has(id) && (val?.status === 'present' || val?.status === 'Present' || val === true || val?.present === true)) {
                present++;
              }
            }
          }
        } catch {}
      }
  
      if (present === 0) {
        try {
          const attRecords = JSON.parse(localStorage.getItem('munyaka_attendance_records') || '[]');
          const todayRecs = attRecords.filter((rec: any) => {
            const recDate = String(rec.date || '').split('T')[0];
            const recGrade = String(rec.grade || rec.class || '').trim().toUpperCase();
            const recStream = String(rec.stream || '').trim().toUpperCase();
            return recDate === todayStr && (recGrade.includes(gradePart.toUpperCase()) || gradePart.toUpperCase().includes(recGrade)) && (!streamPart || recStream.includes(streamPart.toUpperCase()));
          });
          if (todayRecs.length > 0) {
            present = todayRecs.filter((rec: any) => rec.status === 'present' || rec.status === 'Present' || rec.present === true).length;
          }
        } catch {}
      }
  
      const rate = totalLearners > 0 ? Math.round((present / totalLearners) * 100) : 0;
      return { attendanceToday: present, attendanceRate: rate };
    }, [classStudents, totalLearners, gradePart, streamPart, todayStr]);

    return (
      <div className="space-y-6 pb-12 max-w-6xl mx-auto px-4">
        {/* Refined Hero Banner — pill, heading, subtext, CTAs + live metric pills */}
        <div className="bg-gradient-to-r from-blue-700 via-indigo-700 to-purple-800 rounded-3xl p-6 sm:p-8 text-white shadow-xl relative overflow-hidden">
          <div className="absolute right-0 top-0 bottom-0 w-1/3 opacity-10 bg-[radial-gradient(#fff_1px,transparent_1px)] [background-size:16px_16px] pointer-events-none" />
          <div className="relative z-10 space-y-4">
            <div className="space-y-3 max-w-2xl">
              <Badge className="bg-white/20 text-white font-bold uppercase tracking-widest text-[10px] px-3 py-1 rounded-full border border-white/25">
                ICT Lab &amp; Devices Management Hub
              </Badge>
              <h1 className="text-2xl md:text-3xl font-black tracking-tight break-words">
                Welcome, {teacherName}!
              </h1>
              <p className="text-blue-100 text-sm md:text-base font-medium leading-relaxed">
                Live performance metrics for school computer labs, Chromebook inventory, and digital learning hardware.
              </p>
            </div>

            {/* Compact live metric pills — visible immediately, no scrolling */}
            <div className="flex flex-wrap gap-2" aria-label="Live ICT metrics">
              <span className="inline-flex items-center gap-1.5 rounded-full bg-white/15 border border-white/25 px-3 py-1.5 text-xs font-bold backdrop-blur-sm">
                <Laptop className="w-3.5 h-3.5 shrink-0" />
                <span className="whitespace-nowrap">{totalDevices} Total Units</span>
              </span>
              <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-400/20 border border-emerald-300/40 px-3 py-1.5 text-xs font-bold text-emerald-50 backdrop-blur-sm">
                <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                <span className="whitespace-nowrap">{activeDevices} Operational</span>
              </span>
              <span className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-bold backdrop-blur-sm border ${attentionNeeded > 0 ? 'bg-amber-400/25 border-amber-300/50 text-amber-50' : 'bg-white/15 border-white/25 text-white'}`}>
                <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                <span className="whitespace-nowrap">{attentionNeeded} Need Attention</span>
              </span>
              <span className="inline-flex items-center gap-1.5 rounded-full bg-white/15 border border-white/25 px-3 py-1.5 text-xs font-bold backdrop-blur-sm">
                <Monitor className="w-3.5 h-3.5 shrink-0" />
                <span className="whitespace-nowrap">{ictLabsCount} {ictLabsCount === 1 ? 'Lab' : 'Labs'}</span>
              </span>
            </div>

            <div className="flex flex-wrap gap-3">
              <Button
                type="button"
                onClick={() => navigate('/ict-lab')}
                className="bg-white text-blue-950 hover:bg-blue-50 font-black px-5 py-2.5 rounded-xl shadow-lg flex items-center gap-2 cursor-pointer"
              >
                Open ICT &amp; Device Inventory <ArrowRight className="w-4 h-4 shrink-0" />
              </Button>
              <Button
                type="button"
                onClick={() => {
                  const target = document.getElementById('ict-lab-status');
                  if (!target) return;
                  target.scrollIntoView({ behavior: 'auto', block: 'start' });
                  target.focus({ preventScroll: true });
                }}
                variant="outline"
                className="bg-white/10 hover:bg-white/20 text-white border-white/35 font-bold px-5 py-2.5 rounded-xl shadow-sm flex items-center gap-2 cursor-pointer backdrop-blur-sm"
              >
                <Wrench className="w-4 h-4 shrink-0" /> View Lab Status
              </Button>
            </div>
          </div>
        </div>

        {/* Cohesive KPI Grid — Total / Operational / Attention Needed (+ Labs) */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {/* Total ICT Assets — with clean device rows */}
          <Card className="border border-slate-200/80 shadow-sm rounded-2xl bg-white p-5 sm:p-6 flex flex-col min-w-0">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0 space-y-1">
                <p className="text-[11px] font-bold tracking-wider text-slate-500 uppercase leading-tight">Total ICT Assets</p>
                <p className="text-3xl font-black text-slate-900 leading-none">{totalDevices}</p>
                <p className="text-xs font-semibold text-slate-500">{totalDevices === 1 ? '1 Unit' : `${totalDevices} Units`} registered</p>
              </div>
              <div className="w-11 h-11 shrink-0 rounded-2xl bg-blue-50 border border-blue-100 text-blue-700 flex items-center justify-center">
                <Laptop className="w-5 h-5" />
              </div>
            </div>

            <div className="mt-4 space-y-1.5 max-h-52 overflow-y-auto pr-1 min-w-0">
              {ictDevices.length === 0 ? (
                <p className="text-xs text-slate-400 italic py-2">No ICT devices registered.</p>
              ) : (
                ictDevices.map((dev: any, idx: number) => {
                  const devName = String(dev.name || dev.itemName || dev.model || 'Device');
                  const meta = deviceStatusMeta(dev);
                  return (
                    <div key={dev.id || idx} className="flex items-center gap-2 rounded-xl bg-slate-50 border border-slate-100 px-3 py-2 min-w-0">
                      <span className={`w-2 h-2 rounded-full shrink-0 ${meta.dot}`} aria-hidden="true" />
                      <span className="flex-1 min-w-0 truncate text-sm font-semibold text-slate-800" title={devName}>
                        {idx + 1}. {devName}
                      </span>
                      <span className={`shrink-0 inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-bold whitespace-nowrap ${meta.badge}`}>
                        {meta.label}
                      </span>
                    </div>
                  );
                })
              )}
            </div>

            <div className="pt-4 mt-4 border-t border-slate-100 flex items-center justify-between gap-2 text-[11px] text-slate-500 font-medium min-w-0">
              <span className="truncate">Hardware Inventory</span>
              <Button onClick={() => navigate('/ict-lab')} variant="link" className="p-0 h-auto shrink-0 text-xs font-bold text-blue-700 hover:text-blue-800 whitespace-nowrap">
                Manage Devices &rarr;
              </Button>
            </div>
          </Card>

          {/* Operational / Active Devices */}
          <Card className="border border-slate-200/80 shadow-sm rounded-2xl bg-white p-5 sm:p-6 min-w-0">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0 space-y-1">
                <p className="text-[11px] font-bold tracking-wider text-slate-500 uppercase leading-tight">Operational / Active Devices</p>
                <p className="text-3xl font-black text-slate-900 leading-none">{activeDevices}</p>
                <p className="text-xs font-semibold text-emerald-700">Ready for student use</p>
              </div>
              <div className="w-11 h-11 shrink-0 rounded-2xl bg-emerald-50 border border-emerald-100 text-emerald-700 flex items-center justify-center">
                <CheckCircle2 className="w-5 h-5" />
              </div>
            </div>
            <div className="mt-4">
              <div className="h-2 rounded-full bg-slate-100 overflow-hidden" role="progressbar" aria-valuenow={operationalPct} aria-valuemin={0} aria-valuemax={100} aria-label="Operational percentage">
                <div className="h-full rounded-full bg-emerald-500 transition-all" style={{ width: `${operationalPct}%` }} />
              </div>
              <p className="mt-2 text-[11px] font-semibold text-slate-500">{operationalPct}% of fleet operational</p>
            </div>
          </Card>

          {/* Maintenance / Attention Needed */}
          <Card className={`border shadow-sm rounded-2xl p-5 sm:p-6 min-w-0 ${attentionNeeded > 0 ? 'border-amber-300 bg-amber-50/50' : 'border-slate-200/80 bg-white'}`}>
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0 space-y-1">
                <p className="text-[11px] font-bold tracking-wider text-slate-500 uppercase leading-tight">Maintenance / Attention Needed</p>
                <p className={`text-3xl font-black leading-none ${attentionNeeded > 0 ? 'text-amber-800' : 'text-slate-900'}`}>{attentionNeeded}</p>
                <p className={`text-xs font-semibold ${attentionNeeded > 0 ? 'text-amber-700' : 'text-slate-500'}`}>
                  {underMaintenance > 0 ? `${underMaintenance} in servicing` : 'No units in servicing'}
                </p>
              </div>
              <div className={`w-11 h-11 shrink-0 rounded-2xl flex items-center justify-center border ${attentionNeeded > 0 ? 'bg-amber-100 border-amber-200 text-amber-800' : 'bg-slate-100 border-slate-200 text-slate-600'}`}>
                <Wrench className="w-5 h-5" />
              </div>
            </div>
            {attentionNeeded > 0 && (
              <Button
                type="button"
                onClick={() => {
                  const target = document.getElementById('ict-lab-status');
                  if (!target) return;
                  target.scrollIntoView({ behavior: 'auto', block: 'start' });
                  target.focus({ preventScroll: true });
                }}
                variant="outline"
                size="sm"
                className="mt-4 w-full rounded-xl border-amber-300 bg-white/70 text-amber-800 hover:bg-amber-100 font-bold text-xs"
              >
                Review devices needing attention
              </Button>
            )}
          </Card>

          {/* ICT Labs */}
          <Card className="border border-slate-200/80 shadow-sm rounded-2xl bg-white p-5 sm:p-6 min-w-0">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0 space-y-1">
                <p className="text-[11px] font-bold tracking-wider text-slate-500 uppercase leading-tight">ICT Labs</p>
                <p className="text-3xl font-black text-slate-900 leading-none">{ictLabsCount}</p>
                <p className="text-xs font-semibold text-indigo-700">Computer labs open</p>
              </div>
              <div className="w-11 h-11 shrink-0 rounded-2xl bg-indigo-50 border border-indigo-100 text-indigo-700 flex items-center justify-center">
                <Monitor className="w-5 h-5" />
              </div>
            </div>
            <p className="mt-4 text-[11px] font-medium text-slate-500 leading-relaxed">
              {ictLabsCount > 0 ? 'Locations derived live from registered device locations.' : 'Register a device location to track labs here.'}
            </p>
          </Card>
        </div>

        {/* Quick Access / Recent Activity Card */}
        <div id="ict-lab-status" tabIndex={-1} className="grid grid-cols-1 lg:grid-cols-3 gap-6 scroll-mt-6 outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2 rounded-3xl">
          <Card className="border border-slate-200/80 shadow-sm rounded-2xl bg-white p-5 sm:p-6 lg:col-span-2 space-y-4 min-w-0">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h3 className="text-base font-bold text-slate-900 flex items-center gap-2 min-w-0">
                <BookOpen className="w-5 h-5 text-blue-700 shrink-0" /> <span className="truncate">ICT Hardware &amp; Lab Status</span>
              </h3>
              <Button onClick={() => navigate('/ict-lab')} variant="outline" size="sm" className="text-xs font-bold rounded-xl shrink-0">
                Open Device Registry
              </Button>
            </div>
            <div className="space-y-2 min-w-0">
              {ictDevices.length > 0 ? (
                ictDevices.slice(0, 5).map((d: any, idx: number) => {
                  const meta = deviceStatusMeta(d);
                  const devName = String(d.name || d.itemName || d.model || 'Device');
                  return (
                    <div key={d.id || idx} className="p-3 sm:px-4 bg-slate-50 rounded-xl flex items-center gap-3 text-xs border border-slate-100 min-w-0">
                      <span className={`w-2 h-2 rounded-full shrink-0 ${meta.dot}`} aria-hidden="true" />
                      <div className="flex-1 min-w-0">
                        <p className="font-bold text-slate-900 truncate" title={devName}>{devName}</p>
                        <p className="text-slate-500 text-[11px] truncate">Location: {d.location || d.lab || 'ICT Lab A'} ({d.category || d.type || 'Hardware'})</p>
                      </div>
                      <div className="text-right shrink-0 space-y-1">
                        <span className={`inline-flex items-center px-2 py-1 rounded-full text-[10px] font-bold whitespace-nowrap ${meta.badge}`}>
                          {meta.label}
                        </span>
                        <p className="text-[10px] text-slate-500">Condition: {d.condition || 'Good'}</p>
                      </div>
                    </div>
                  );
                })
              ) : (
                <div className="p-8 text-center text-xs text-slate-500 bg-slate-50 rounded-2xl">
                  No active ICT assets found.
                </div>
              )}
            </div>
          </Card>

          <Card className="border border-slate-200/80 shadow-sm rounded-2xl bg-gradient-to-br from-slate-900 to-blue-950 text-white p-6 space-y-4">
            <h3 className="text-base font-bold flex items-center gap-2">
              <Sparkles className="w-5 h-5 text-blue-400" /> ICT Lab Quick Links
            </h3>
            <p className="text-xs text-slate-300 leading-relaxed">
              Manage Chromebook allocations, report maintenance needs, and monitor computer lab schedules for learners.
            </p>
            <div className="space-y-2 pt-2">
              <Button onClick={() => navigate('/ict-lab')} className="w-full bg-blue-600 hover:bg-blue-500 text-white font-bold text-xs rounded-xl justify-start">
                <BookOpen className="w-4 h-4 mr-2" /> Open Device Inventory
              </Button>
              <Button type="button" onClick={() => navigate('/timetable?view=ict-lab')} variant="outline" className="w-full bg-white/10 hover:bg-white/20 text-white border-white/20 font-bold text-xs rounded-xl justify-start">
                <Calendar className="w-4 h-4 mr-2" /> Lab Timetable & Schedules
              </Button>
            </div>
          </Card>
        </div>

        {/* Lab Timetable & Schedules — local-first dashboard section */}
        <Card className="border border-slate-200/80 shadow-sm rounded-2xl bg-white p-5 sm:p-6 space-y-4 min-w-0">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h3 className="text-base font-bold text-slate-900 flex items-center gap-2 min-w-0">
              <Calendar className="w-5 h-5 text-blue-700 shrink-0" /> <span className="truncate">Lab Timetable &amp; Schedules</span>
            </h3>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <Button
                type="button"
                onClick={() => setIsAddLabSlotOpen(prev => !prev)}
                variant="outline"
                size="sm"
                className="text-xs font-bold rounded-xl"
              >
                <Plus className="w-3.5 h-3.5 mr-1.5" /> Add Lab Slot
              </Button>
              <Button
                type="button"
                onClick={() => navigate('/timetable?view=ict-lab')}
                variant="outline"
                size="sm"
                className="text-xs font-bold rounded-xl"
              >
                Open Full Schedule
              </Button>
            </div>
          </div>

          {isAddLabSlotOpen && (
            <form onSubmit={handleAddLabSlot} className="rounded-2xl border border-blue-100 bg-blue-50/60 p-4 space-y-3">
              <div className="flex items-center justify-between gap-3">
                <p className="text-sm font-bold text-slate-900">Add a lab schedule slot</p>
                <button
                  type="button"
                  onClick={() => setIsAddLabSlotOpen(false)}
                  className="w-7 h-7 shrink-0 rounded-full bg-white border border-slate-200 text-slate-600 flex items-center justify-center hover:bg-slate-50"
                  aria-label="Close add lab slot form"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                <div className="space-y-1">
                  <label className="text-[11px] font-bold uppercase tracking-wider text-slate-500" htmlFor="ict-lab-slot-day">Day</label>
                  <select
                    id="ict-lab-slot-day"
                    value={newLabSlot.day}
                    onChange={(e) => setNewLabSlot(prev => ({ ...prev, day: e.target.value }))}
                    className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm font-semibold text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600"
                  >
                    {LAB_DAYS.map(day => (
                      <option key={day} value={day}>{day}</option>
                    ))}
                  </select>
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] font-bold uppercase tracking-wider text-slate-500" htmlFor="ict-lab-slot-time">Time Slot</label>
                  <input
                    id="ict-lab-slot-time"
                    type="text"
                    value={newLabSlot.time}
                    onChange={(e) => setNewLabSlot(prev => ({ ...prev, time: e.target.value }))}
                    placeholder="e.g. 09:00 - 09:40"
                    className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm font-semibold text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600"
                    required
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] font-bold uppercase tracking-wider text-slate-500" htmlFor="ict-lab-slot-class">Class / Grade</label>
                  <input
                    id="ict-lab-slot-class"
                    type="text"
                    value={newLabSlot.classLabel}
                    onChange={(e) => setNewLabSlot(prev => ({ ...prev, classLabel: e.target.value }))}
                    placeholder="e.g. Grade 4 Green"
                    className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm font-semibold text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600"
                    required
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] font-bold uppercase tracking-wider text-slate-500" htmlFor="ict-lab-slot-topic">Topic / Session Type</label>
                  <input
                    id="ict-lab-slot-topic"
                    type="text"
                    value={newLabSlot.topic}
                    onChange={(e) => setNewLabSlot(prev => ({ ...prev, topic: e.target.value }))}
                    placeholder="e.g. Typing Basics"
                    className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm font-semibold text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                </div>
              </div>
              <div className="flex flex-wrap items-center justify-end gap-2">
                <Button type="button" variant="ghost" onClick={() => setIsAddLabSlotOpen(false)} className="rounded-xl font-bold text-slate-600 text-xs">
                  Cancel
                </Button>
                <Button type="submit" className="rounded-xl bg-blue-700 hover:bg-blue-600 text-white font-bold text-xs px-4">
                  <Plus className="w-3.5 h-3.5 mr-1.5" /> Save Lab Slot
                </Button>
              </div>
            </form>
          )}

          {labSlots.length === 0 ? (
            <div className="p-6 sm:p-8 text-center bg-slate-50 rounded-2xl border border-slate-100 space-y-3">
              <p className="text-sm font-semibold text-slate-700">No lab schedule slots yet</p>
              <p className="text-xs text-slate-500 leading-relaxed max-w-md mx-auto">
                Add a computer lab slot locally, or schedule an ICT lesson in the class timetable and it will appear here automatically.
              </p>
              <Button
                type="button"
                onClick={() => setIsAddLabSlotOpen(true)}
                className="rounded-xl bg-blue-700 hover:bg-blue-600 text-white font-bold text-xs px-4"
              >
                <Plus className="w-3.5 h-3.5 mr-1.5" /> Add Lab Schedule Slot
              </Button>
            </div>
          ) : (
            <div className="space-y-1.5 max-h-80 overflow-y-auto pr-1 min-w-0">
              {labSlots.slice(0, 8).map(slot => (
                <div key={slot.id} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-xl bg-slate-50 border border-slate-100 px-3 py-2.5 min-w-0">
                  <span className="shrink-0 inline-flex items-center rounded-full bg-blue-700 text-white px-2 py-0.5 text-[11px] font-bold whitespace-nowrap">
                    {slot.day}
                  </span>
                  <span className="shrink-0 text-xs font-bold text-slate-800 whitespace-nowrap">{slot.time || '—'}</span>
                  <span className="flex-1 min-w-0 truncate text-sm font-semibold text-slate-800" title={slot.classLabel}>
                    {slot.classLabel || 'ICT Lab'}
                  </span>
                  <span className="flex-1 min-w-0 truncate text-xs text-slate-500" title={slot.topic}>
                    {slot.topic}
                  </span>
                  <span className={`shrink-0 inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-bold whitespace-nowrap ${labDeviceStatusBadge}`}>
                    {labDeviceStatusLabel}
                  </span>
                </div>
              ))}
              {labSlots.length > 8 && (
                <p className="text-[11px] font-semibold text-slate-500 pt-1">
                  Showing 8 of {labSlots.length} lab sessions — open the full schedule to see all.
                </p>
              )}
            </div>
          )}
        </Card>
      </div>
    );
  }

  // Library Teacher / Librarian Analytics Dashboard View
  if (isLibraryStaff) {
    const [books, setBooks] = React.useState<any[]>([]);
    const [circulation, setCirculation] = React.useState<any[]>([]);
    const [eResources, setEResources] = React.useState<any[]>([]);

    const LIBRARY_STORAGE_KEY = 'munyaka_library_books';
    const CIRCULATION_STORAGE_KEY = 'munyaka_library_circulation';
    const ERESOURCES_STORAGE_KEY = 'munyaka_library_eresources';

    const fetchDashboardInventory = () => {
              const keys = ['munyaka_library_inventory', 'munyaka_library_books', 'library_inventory', 'library_books'];
              for (const key of keys) {
                const raw = localStorage.getItem(key);
                if (raw) {
                  try {
                    const parsed = JSON.parse(raw);
                    if (Array.isArray(parsed) && parsed.length > 0) {
                      return parsed;
                    }
                  } catch (e) {
                    // skip parse errors
                  }
                }
              }
              return [];
            };

    const getLibraryCirculation = () => {
      try {
        const primary = localStorage.getItem(CIRCULATION_STORAGE_KEY);
        if (primary) return JSON.parse(primary);

        const secondary = localStorage.getItem('munyaka_library_loans');
        if (secondary) return JSON.parse(secondary);

        return [];
      } catch {
        return [];
      }
    };

    const getLibraryEResources = () => {
      try {
        const primary = localStorage.getItem(ERESOURCES_STORAGE_KEY);
        if (primary) return JSON.parse(primary);

        const secondary = localStorage.getItem('munyaka_study_materials');
        if (secondary) return JSON.parse(secondary);

        return [];
      } catch {
        return [];
      }
    };

    const loadLibraryData = () => {
          setBooks(fetchDashboardInventory());
          setCirculation(getLibraryCirculation());
          setEResources(getLibraryEResources());
        };

    React.useEffect(() => {
      loadLibraryData();
      const handleStorageChange = (e: StorageEvent) => {
        if (!e.key || e.key.includes('library') || e.key.includes('study')) {
          loadLibraryData();
        }
      };
      window.addEventListener('storage', handleStorageChange);
      const interval = setInterval(loadLibraryData, 2000);
      return () => {
        window.removeEventListener('storage', handleStorageChange);
        clearInterval(interval);
      };
    }, []);

    const getStoredLibraryStock = () => {
      try {
        const raw = localStorage.getItem('munyaka_library_inventory') ||
                      localStorage.getItem('munyaka_library_books') ||
                      localStorage.getItem('library_inventory');
        if (raw) {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed)) return parsed;
        }
      } catch (err) {
        console.error('Error reading stock:', err);
      }
      return [];
    };

    const liveStockItems = getStoredLibraryStock();

    // Calculate total physical volume sum across all items
    const totalVolumeSum = liveStockItems.reduce((acc: number, item: any) => {
      return acc + Number(item.quantity || item.copies || item.stock || 1);
    }, 0);

    const todayDate = new Date();
    const totalTitles = books.length;
    const totalVolumes = books.reduce((acc: number, item: any) => {
      return acc + (Number(item.quantity || item.copies || item.stock || item.totalCopies || 1));
    }, 0);

    const activeLoans = circulation.filter((c: any) => {
      const st = String(c?.status || '').toUpperCase();
      return st === 'ISSUED' || st === 'ACTIVE' || st === 'BORROWED' || !c?.returnDate;
    }).length;

    const overdueReturns = circulation.filter((c: any) => {
      const st = String(c?.status || '').toUpperCase();
      const isIssued = st === 'ISSUED' || st === 'ACTIVE' || st === 'BORROWED' || !c?.returnDate;
      const due = c?.dueDate || c?.returnDeadline;
      return isIssued && due && new Date(due) < todayDate;
    }).length;

    const digitalResourcesCount = eResources.length;

    return (
      <div className="space-y-8 pb-12 max-w-6xl mx-auto px-4">
        {/* Banner */}
        <div className="bg-gradient-to-r from-emerald-700 via-teal-700 to-cyan-800 rounded-3xl p-8 text-white shadow-xl relative overflow-hidden">
          <div className="absolute right-0 top-0 bottom-0 w-1/3 opacity-10 bg-[radial-gradient(#fff_1px,transparent_1px)] [background-size:16px_16px] pointer-events-none" />
          <div className="space-y-3 relative z-10 max-w-2xl">
            <Badge className="bg-white/20 text-white font-bold uppercase text-[10px]">Library & E-Resources Analytics Hub</Badge>
            <h1 className="text-2xl md:text-3xl font-black">Welcome, {teacherName}!</h1>
            <p className="text-emerald-100 text-sm md:text-base font-medium leading-relaxed">
              Live performance metrics for school textbook inventory, active circulation rates, and digital study resources.
            </p>
          </div>
          <div className="flex flex-wrap gap-3 mt-6 relative z-10">
            <Button
              onClick={() => navigate('/library')}
              className="bg-white text-emerald-800 hover:bg-emerald-50 font-bold rounded-xl shadow-sm flex items-center gap-2"
            >
              Open Library Workstation <ArrowRight className="w-4 h-4" />
            </Button>
          </div>
        </div>

        {/* 4 Stat Cards Grid */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <Card className="border border-slate-200/80 shadow-sm rounded-2xl bg-white p-6 flex flex-col justify-between">
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold tracking-wider text-gray-400 uppercase">Total Book Stock</span>
                <span className="px-2.5 py-0.5 rounded-full text-xs font-bold bg-emerald-50 text-emerald-700">
                  {totalVolumeSum} vols total
                </span>
              </div>

              <h3 className="text-xl font-bold text-gray-900">
                {liveStockItems.length} Unique Titles
              </h3>

              <div className="space-y-2 max-h-48 overflow-y-auto pr-1">
                {liveStockItems.length === 0 ? (
                  <p className="text-xs text-gray-400 italic">No books cataloged yet.</p>
                ) : (
                  liveStockItems.map((book: any, idx: number) => {
                    const title = book.title || book.name || book.bookTitle || 'Untitled';
                    const qty = Number(book.quantity || book.copies || book.stock || 1);
                    return (
                      <div key={idx} className="flex items-center justify-between text-sm py-1 border-b border-gray-50 last:border-0">
                        <span className="font-medium text-gray-800 truncate max-w-[220px]">{idx + 1}. {title}</span>
                        <span className="text-xs font-semibold text-emerald-600 bg-emerald-50 px-2 py-0.5 rounded-full">
                          {qty} vols
                        </span>
                      </div>
                    );
                  })
                )}
              </div>
            </div>
            <div className="pt-4 mt-2 border-t border-slate-100 flex items-center justify-between text-[11px] text-slate-500 font-medium">
              <span>Catalogued Inventory</span>
              <Button onClick={() => navigate('/library')} variant="link" className="p-0 h-auto text-xs font-bold text-emerald-600 hover:text-emerald-700">
                Manage Stock &rarr;
              </Button>
            </div>
          </Card>

          <Card className="border border-slate-200/80 shadow-sm rounded-2xl bg-white p-6 flex items-center justify-between">
            <div className="space-y-1">
              <p className="text-xs font-bold text-slate-500 uppercase tracking-wider">Issued Books</p>
              <h3 className="text-3xl font-black text-slate-900">{activeLoans}</h3>
              <p className="text-xs text-blue-600 font-bold">Active Circulation Loans</p>
            </div>
            <div className="w-12 h-12 rounded-2xl bg-blue-50 text-blue-600 flex items-center justify-center">
              <BookmarkCheck className="w-6 h-6" />
            </div>
          </Card>

          <Card className={`border shadow-sm rounded-2xl bg-white p-6 flex items-center justify-between ${overdueReturns > 0 ? 'border-amber-300 bg-amber-50/40' : 'border-slate-200/80'}`}>
            <div className="space-y-1">
              <p className="text-xs font-bold text-slate-500 uppercase tracking-wider">Overdue Returns</p>
              <h3 className={`text-3xl font-black ${overdueReturns > 0 ? 'text-amber-700' : 'text-slate-900'}`}>{overdueReturns}</h3>
              <p className={`text-xs font-bold ${overdueReturns > 0 ? 'text-amber-600' : 'text-slate-500'}`}>Requires Follow-up</p>
            </div>
            <div className={`w-12 h-12 rounded-2xl flex items-center justify-center ${overdueReturns > 0 ? 'bg-amber-100 text-amber-700' : 'bg-slate-100 text-slate-600'}`}>
              <AlertCircle className="w-6 h-6" />
            </div>
          </Card>

          <Card className="border border-slate-200/80 shadow-sm rounded-2xl bg-white p-6 flex items-center justify-between">
            <div className="space-y-1">
              <p className="text-xs font-bold text-slate-500 uppercase tracking-wider">Digital E-Resources</p>
              <h3 className="text-3xl font-black text-slate-900">{digitalResourcesCount}</h3>
              <p className="text-xs text-indigo-600 font-bold">Uploaded PDFs & Media</p>
            </div>
            <div className="w-12 h-12 rounded-2xl bg-indigo-50 text-indigo-600 flex items-center justify-center">
              <FileText className="w-6 h-6" />
            </div>
          </Card>
        </div>

        {/* Quick Access / Recent Activity Card */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <Card className="border border-slate-200/80 shadow-sm rounded-2xl bg-white p-6 lg:col-span-2 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900 flex items-center gap-2">
                <BookOpen className="w-5 h-5 text-emerald-600" /> Recent Circulation Activity
              </h3>
              <Button onClick={() => navigate('/library')} variant="outline" size="sm" className="text-xs font-bold rounded-xl">
                View All Circulation
              </Button>
            </div>
            <div className="space-y-2">
              {circulation.length > 0 ? (
                circulation.slice(0, 5).map((c: any, idx: number) => (
                  <div key={idx} className="p-3 bg-slate-50 rounded-xl flex items-center justify-between text-xs border border-slate-100">
                    <div>
                      <p className="font-bold text-slate-900">{c.bookTitle || c.title || 'Textbook Loan'}</p>
                      <p className="text-slate-500 text-[11px]">Borrower: {c.borrowerName || c.learnerName || 'Student'} ({c.grade || 'Grade'})</p>
                    </div>
                    <div className="text-right">
                      <span className={`px-2 py-1 rounded-full text-[10px] font-bold ${c.status === 'ISSUED' || c.status === 'active' ? 'bg-blue-100 text-blue-700' : 'bg-emerald-100 text-emerald-700'}`}>
                        {c.status || 'Active'}
                      </span>
                      <p className="text-[10px] text-slate-400 mt-1">Due: {c.dueDate || c.returnDate || 'N/A'}</p>
                    </div>
                  </div>
                ))
              ) : (
                <div className="p-8 text-center text-xs text-slate-500 bg-slate-50 rounded-2xl">
                  No active circulation records found in local storage.
                </div>
              )}
            </div>
          </Card>

          <Card className="border border-slate-200/80 shadow-sm rounded-2xl bg-gradient-to-br from-slate-900 to-indigo-950 text-white p-6 space-y-4">
            <h3 className="text-base font-bold flex items-center gap-2">
              <Sparkles className="w-5 h-5 text-emerald-400" /> Library Quick Links
            </h3>
            <p className="text-xs text-slate-300 leading-relaxed">
              Easily manage textbook inventory, record new book arrivals, or upload digital CBC reading guides for learners.
            </p>
            <div className="space-y-2 pt-2">
              <Button onClick={() => navigate('/library')} className="w-full bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs rounded-xl justify-start">
                <BookOpen className="w-4 h-4 mr-2" /> Open Library Workstation
              </Button>
              <Button onClick={() => navigate('/study-corner')} variant="outline" className="w-full bg-white/10 hover:bg-white/20 text-white border-white/20 font-bold text-xs rounded-xl justify-start">
                <FileText className="w-4 h-4 mr-2" /> Study Corner & E-Resources
              </Button>
            </div>
          </Card>
        </div>
      </div>
    );
  }

  // Safely guard layout frame or specialized staff with no homeroom (unless staff/teacher role)
  if (!hasAssignedClass && (title.includes('ict') || title.includes('bursar') || title.includes('accountant') || title.includes('support')) && !normalizedRole.includes('staff') && !normalizedRole.includes('teacher')) {
    return (
      <div className="space-y-8 pb-12 max-w-5xl mx-auto px-4">
        <div className="bg-gradient-to-r from-emerald-600 via-teal-700 to-cyan-800 rounded-3xl p-8 text-white shadow-xl relative overflow-hidden">
          <div className="space-y-3 relative z-10">
            <Badge className="bg-white/20 text-white font-bold uppercase text-[10px]">Specialized Staff Portal</Badge>
            <h1 className="text-2xl md:text-3xl font-black">Welcome, {teacherName}!</h1>
            <p className="text-emerald-100 text-sm md:text-base max-w-xl font-medium">
              You are signed in as <span className="font-bold underline">{teacherName}</span> ({staffTitle || teacherRole}). Access your specialized departmental workstation below.
            </p>
          </div>
          <div className="flex flex-wrap gap-3 mt-6 relative z-10">
            {title.includes('library') ? (
              <Button onClick={() => navigate('/library')} className="bg-white text-emerald-800 font-bold rounded-xl">Open Library Management</Button>
            ) : title.includes('ict') ? (
              <Button onClick={() => navigate('/ict-lab')} className="bg-white text-emerald-800 font-bold rounded-xl">Open ICT Lab Inventory</Button>
            ) : title.includes('bursar') || title.includes('accountant') ? (
              <Button onClick={() => navigate('/fees')} className="bg-white text-emerald-800 font-bold rounded-xl">Open Fee Collections & Ledger</Button>
            ) : (
              <>
                <Button onClick={() => navigate('/staff/attendance')} className="bg-white text-emerald-800 font-bold rounded-xl">Staff Attendance</Button>
                <Button onClick={() => navigate('/notices')} className="bg-teal-600 text-white font-bold rounded-xl border border-teal-400">School Notices</Button>
              </>
            )}
          </div>
        </div>
      </div>
    );
  }

  const currentUserObj = React.useMemo(() => {
    try {
      return JSON.parse(localStorage.getItem('munyaka_current_user') || '{}');
    } catch {
      return {};
    }
  }, []);

  // Allow teacher to select class if unassigned, but ENFORCE strict class lock if assigned or locked
  const matchedStaffRecord = React.useMemo(() => {
    try {
      const centralDb = JSON.parse(localStorage.getItem('munyaka_central_db') || '{}');
      const staffList = centralDb.staff || centralDb.teachers || [];
      const userId = String(user?.id || currentUserObj.id || currentUserObj.email || '');
      const userEmail = String(user?.email || currentUserObj.email || '').toLowerCase();
      const userNameKey = String(teacherName).toLowerCase();
      const matchesSelf = (st: any) => {
        const stId = String(st.id || st.staffId || st.tscNo || '');
        const stEmail = String(st.email || '').toLowerCase();
        const stName = String(st.name || st.fullName || st.username || '').toLowerCase();
        return (userId && stId === userId) || (userEmail && stEmail === userEmail) || (userNameKey && stName.includes(userNameKey));
      };
      const found = staffList.find(matchesSelf);
      // Staff master (munyaka_staff_master_v2) is the canonical directory
      // and carries allocationRules + derived flat fields; the central-db
      // copy can lag behind it. Merge both (master wins per-field) plus
      // the session payload so allocations assigned in the Staff Registry
      // always bind the dashboard.
      let masterFound: any = null;
      try {
        masterFound = getStaffMaster().find(matchesSelf) || null;
      } catch {}
      const merged: any = { ...(found || {}), ...(masterFound || {}) };
      // Independent allocation rules are the source of truth; derive the
      // flat assignedClasses/subjects fields so class lock + mark-entry
      // filters stay consistent even for legacy central-db records.
      return withDerivedAllocations(merged);
    } catch {
      return {};
    }
  }, [user, currentUserObj, teacherName]);

  // Every grade+stream pair this staff member is allocated to, merged
  // across the staff record, the auth session and the stored current
  // user. allocationRules win; flat assignedGrades/assignedStreams and
  // scalar fields are honored too (see getStaffAllocationPairs).
  const allocationPairs = React.useMemo(() => {
    const seen = new Set<string>();
    const out: Array<{ grade: string; stream: string }> = [];
    const pushPair = (grade: string, stream: string) => {
      const g = String(grade || '').trim();
      const s = String(stream || '').trim();
      if (!g) return;
      const key = `${g.toLowerCase()}|${s.toLowerCase()}`;
      if (seen.has(key)) return;
      seen.add(key);
      out.push({ grade: g, stream: s });
    };
    for (const src of [matchedStaffRecord, user, currentUserObj]) {
      getStaffAllocationPairs(src).forEach((p) => pushPair(p.grade, p.stream));
    }
    // Drop grade-only pairs when a concrete stream pair exists for the
    // same grade (the grade-only entry is the "all streams" shorthand).
    return out.filter(
      (p) => p.stream || !out.some((q) => q.stream && q.grade.toLowerCase() === p.grade.toLowerCase())
    );
  }, [matchedStaffRecord, user, currentUserObj]);

  // Concrete class labels ("Grade 5 Blue") for every allocated pair.
  // Grade-only allocations (all streams) expand against the configured
  // streams for that grade so the teacher can switch between their own
  // classes/streams while unassigned grades stay locked out.
  const allocatedClassOptions = React.useMemo(() => {
    const list: string[] = [];
    const pushLabel = (label: string) => {
      const v = String(label || '').trim();
      if (v && !list.some((x) => x.toLowerCase() === v.toLowerCase())) list.push(v);
    };
    allocationPairs.forEach((p) => {
      if (p.stream) {
        pushLabel(formatClassLabel(p.grade, p.stream));
      } else {
        const streams = getStreamsForGrade(p.grade, gradesStreamsConfig);
        if (streams.length > 0) {
          streams.forEach((s) => pushLabel(formatClassLabel(p.grade, s)));
        } else {
          pushLabel(formatClassLabel(p.grade, ''));
        }
      }
    });
    return list;
  }, [allocationPairs, gradesStreamsConfig]);

  // Subjects/learning areas this teacher is allocated to teach. Routed
  // through extractSubjectLabels so object-shaped entries contribute their
  // text label and any "[object Object]" residue never reaches the
  // Assigned Homeroom Lock subtitle or the Allocated Subjects pills.
  const allocatedSubjects = React.useMemo(() => {
    const out: string[] = [];
    const seen = new Set<string>();
    for (const src of [matchedStaffRecord, user, currentUserObj]) {
      for (const label of extractSubjectLabels(getStaffAllocatedSubjects(src))) {
        const key = label.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(label);
      }
    }
    return out;
  }, [matchedStaffRecord, user, currentUserObj]);

  const assignedClassesRaw = matchedStaffRecord?.assignedClasses || matchedStaffRecord?.assignedClass || (user as any)?.assignedClasses || currentUserObj.assignedClasses || [];
  const defaultAssignedClass = allocatedClassOptions[0] || (Array.isArray(assignedClassesRaw) && assignedClassesRaw.length > 0
    ? assignedClassesRaw[0]
    : String(matchedStaffRecord?.assignedGrade || matchedStaffRecord?.grade || (user as any)?.assignedClass || (user as any)?.gradeStream || currentUserObj.assignedClass || currentUserObj.gradeStream || ''));

  // 1. Initialize selectedClassOverride and isClassLocked from Firestore staff collection first, falling back to localStorage
  const [selectedClassOverride, setSelectedClassOverride] = React.useState<string | null>(() => {
    try {
      const storedLock = localStorage.getItem(lockStorageKey);
      if (storedLock) return storedLock;
    } catch {}

    // 2. Auto-bind from the staff member's FULL allocation picture:
    // allocationRules → assignedGrades/assignedStreams → assignedClasses
    // → homeroom → legacy locked/assigned class fields. A teacher with
    // grades/streams/subjects on their staff record (e.g. Grade 5 Blue /
    // Grade 6) binds immediately instead of showing UNBOUND.
    const allocationOptions = [
      ...getStaffAllocationClassOptions(matchedStaffRecord, (g) => getStreamsForGrade(g, gradesStreamsConfig)),
      ...getStaffAllocationClassOptions(user, (g) => getStreamsForGrade(g, gradesStreamsConfig)),
      ...getStaffAllocationClassOptions(currentUserObj, (g) => getStreamsForGrade(g, gradesStreamsConfig)),
    ].filter((v, i, arr) => arr.findIndex((x) => x.toLowerCase() === v.toLowerCase()) === i);

    const explicitAssignment =
      matchedStaffRecord?.lockedClass ||
      currentUserObj.lockedClass ||
      matchedStaffRecord?.assignedClass ||
      currentUserObj.assignedClass ||
      (matchedStaffRecord?.homeroomGrade && matchedStaffRecord?.homeroomStream ? `${matchedStaffRecord.homeroomGrade} ${matchedStaffRecord.homeroomStream}` : '') ||
      (currentUserObj.homeroomGrade && currentUserObj.homeroomStream ? `${currentUserObj.homeroomGrade} ${currentUserObj.homeroomStream}` : '') ||
      allocationOptions[0] ||
      '';

    // Ignore generic placeholder "Grade 1 Blue" unless explicitly present in their record
    if (explicitAssignment && explicitAssignment !== 'Grade 1 Blue') {
      return explicitAssignment;
    }

    return null;
  });

  // Fetch latest staff record from Firestore on mount to sync lock status and assignment instantly
  React.useEffect(() => {
    const fetchFirestoreStaffLock = async () => {
      try {
        const staffDocId = getCanonicalStaffId(matchedStaffRecord || currentUserObj || user || {});
        if (staffDocId && db) {
          const schoolId = getActiveSchoolId();
          // Governed pull (5-minute cooldown) — mount never re-reads
          // within the window; quota errors fail silently to local state.
          const data = await pullDocumentGoverned(`schools/${schoolId}/staff/${staffDocId}`);
          if (data) {
            const fsGrade = String(data.homeroomGrade || '').trim();
            const fsStream = String(data.homeroomStream || '').trim();
            const fsIsLocked = Boolean(data.isClassLocked);

            let targetClass = '';
            if (fsGrade && fsStream) {
              targetClass = `${fsGrade} ${fsStream}`;
            } else if (data.assignedClass) {
              targetClass = String(data.assignedClass);
            } else if (data.lockedClass) {
              targetClass = String(data.lockedClass);
            } else {
              // Allocation rules / flat grade+stream fields on the remote
              // record bind the dashboard too.
              const remoteOptions = getStaffAllocationClassOptions(data, (g) => getStreamsForGrade(g, gradesStreamsConfig));
              if (remoteOptions.length > 0) targetClass = remoteOptions[0];
            }

            if (fsIsLocked && targetClass) {
              setSelectedClassOverride(targetClass);
              setSelectedClass(targetClass);
              try {
                localStorage.setItem(lockStorageKey, targetClass);
              } catch {}
            } else if (!fsIsLocked && !targetClass) {
              // Admin unlocked AND no allocation-derived class exists:
              // clear the override so the teacher can pick. When the
              // staff record carries allocations, the auto-bind effect
              // below re-binds instead of leaving the dashboard UNBOUND.
              setSelectedClassOverride(null);
              try {
                localStorage.removeItem(lockStorageKey);
              } catch {}
            }
          }
        }
      } catch (e) {
        console.warn('Failed to fetch staff lock from Firestore:', e);
      }
    };
    fetchFirestoreStaffLock();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [matchedStaffRecord?.id, currentUserObj.id, user?.id]);

  // Auto-bind: whenever the staff record carries allocations (grades /
  // streams / subjects) and no valid class is bound yet — or the bound
  // class is a bare grade with no stream — bind the first allocated
  // class so Mark Attendance / Enter Exam Marks unlock immediately.
  // The teacher can still switch between their OWN allocated classes;
  // unassigned grades never appear in the options.
  React.useEffect(() => {
    if (allocatedClassOptions.length === 0) return;
    const current = selectedClassOverride || '';
    const isConcrete = (v: string) => {
      const parts = String(v || '').trim().split(/\s+/).filter(Boolean);
      return parts.length >= 2;
    };
    const isValid = current && allocatedClassOptions.some((o) => o.toLowerCase() === current.toLowerCase());
    if (isValid && isConcrete(current)) return;
    const next = allocatedClassOptions.find((o) => o.toLowerCase() === current.toLowerCase()) || allocatedClassOptions[0];
    if (!next || next === current) return;
    setSelectedClassOverride(next);
    setSelectedClass(next);
    try {
      localStorage.setItem(lockStorageKey, next);
    } catch {}
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [allocatedClassOptions.join('|'), selectedClassOverride]);

  // If no explicit class is assigned in Firestore/profile, keep empty so teacher selects
  const activeAssignedClass = selectedClassOverride !== null ? selectedClassOverride : '';
  const isClassLocked = Boolean(selectedClassOverride && selectedClassOverride !== '');
  const fullClassTitle = activeAssignedClass ? activeAssignedClass : 'No Class Assigned';
  // Teachers with allocations may switch between their OWN classes;
  // the lock only blocks classes outside their allocations.
  const hasAllocatedClasses = allocatedClassOptions.length > 0;

  // Automatically lock class and persist to localStorage & staff record when chosen or assigned
  const handleClassSelectionLock = async (val: string) => {
    setSelectedClassOverride(val);
    setSelectedClass(val);
    try {
      localStorage.setItem(lockStorageKey, val);
    } catch {}
    // Persist to staff record & Firestore — canonical tenant path
    // schools/{schoolId}/staff/{canonicalId} (same path the sync
    // engines use) so the class lock converges on ONE document per
    // staff member instead of a split-brain top-level `staff/{id}` doc.
    try {
      const staffDocId = getCanonicalStaffId(matchedStaffRecord || currentUserObj || user || {});
      if (staffDocId) {
        const schoolId = getActiveSchoolId();
        await setDoc(doc(db, 'schools', schoolId, 'staff', staffDocId), sanitizeDocument({
          assignedClass: val,
          lockedClass: val,
          isClassLocked: true,
          updatedAt: new Date().toISOString()
        }, `schools/${schoolId}/staff/${staffDocId}`), { merge: true });
        // Mark dirty so the next Staff Directory sync re-pushes this
        // record with the new class lock (incremental sync).
        markStaffDirty(matchedStaffRecord || currentUserObj || user);
      }
    } catch (e) {
      console.warn('Failed to persist class lock to Firestore:', e);
    }
  };

  // Restrict dropdown options strictly to teacher's assigned allocations
  // (allocationRules / assignedGrades / assignedStreams / assignedClasses /
  // homeroom). Teachers with allocations can switch between their OWN
  // classes/streams; unassigned grades never appear. Only staff with no
  // allocations at all fall back to the full dynamic list.
  const allowedClassOptions = React.useMemo(() => {
    const list: string[] = [];
    const pushOpt = (c: string) => {
      const v = String(c || '').trim();
      if (v && !list.some((x) => x.toLowerCase() === v.toLowerCase())) list.push(v);
    };
    allocatedClassOptions.forEach(pushOpt);
    if (matchedStaffRecord?.homeroomGrade && matchedStaffRecord?.homeroomStream) {
      pushOpt(`${matchedStaffRecord.homeroomGrade} ${matchedStaffRecord.homeroomStream}`);
    }
    if (defaultAssignedClass) pushOpt(defaultAssignedClass);
    // Legacy assignedClasses are only consulted when no allocation-derived
    // options exist (they are often grade-only labels like "Grade 6" once
    // rules are derived, which would clutter the concrete class list).
    if (list.length === 0 && Array.isArray(assignedClassesRaw)) {
      assignedClassesRaw.forEach((c: string) => pushOpt(c));
    }
    // If no assigned allocations found, fallback to all dynamic options
    return list.length > 0 ? list : allDynamicClassOptions;
  }, [allocatedClassOptions, assignedClassesRaw, matchedStaffRecord, defaultAssignedClass, allDynamicClassOptions]);

  // Load learners from all possible unified sources (Firestore central DB and offline localStorage caches)
  // Reactive tombstone filtering: deleted learners drop out instantly.
  const tombstoneVersion = useTombstoneVersion();
  const allLearnersRaw = React.useMemo(() => {
    const list: any[] = [];
    try {
      const centralDb = JSON.parse(localStorage.getItem('munyaka_central_db') || '{}');
      if (Array.isArray(centralDb?.learners)) {
        list.push(...centralDb.learners);
      }
    } catch {}
    for (const key of ['munyaka_learners', 'munyaka_learners_directory', 'munyaka_learners_v2', 'munyaka_students', 'students', 'learners', 'school_students']) {
      try {
        const raw = localStorage.getItem(key);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed)) {
            list.push(...parsed);
          }
        }
      } catch {}
    }
    if (Array.isArray(students)) list.push(...students);

    // Deduplicate by ID / admission number
    const seen = new Set();
    return list.filter(l => {
      const id = String(l?.id || l?.admissionNumber || l?.admNo || l?.uuid || l?.admission_no || Math.random());
      if (seen.has(id)) return false;
      seen.add(id);
      return true;
    });
  }, [students, activeAssignedClass, tombstoneVersion]);
  const allLearners = useLiveRecords('learners', allLearnersRaw);

// Parse active assigned class and normalize
  const activeClassNorm = React.useMemo(() => {
    const raw = String(fullClassTitle || '').trim();
    if (!raw || raw === 'No Class Assigned') return { cleanGrade: '', cleanStream: '', combined: '' };
    const parts = raw.split(/\s+/);
    let g = '';
    let s = '';
    if (parts.length >= 2) {
      s = parts[parts.length - 1];
      g = parts.slice(0, parts.length - 1).join(' ');
    } else {
      g = raw;
    }
    return normalizeGradeAndStream(g, s);
  }, [fullClassTitle]);

  const gradePart = activeClassNorm.cleanGrade;
    const streamPart = activeClassNorm.cleanStream;
  
    // Display-format grade/stream from the active/locked class (e.g., "Grade 4" / "Yellow")
    // These are used to bind the Teacher Export Module's grade/stream fields
    const displayGradePart = React.useMemo(() => {
      const raw = String(fullClassTitle || '').trim();
      if (!raw || raw === 'No Class Assigned') return '';
      const parts = raw.split(/\\s+/);
      if (parts.length >= 2) {
        return parts.slice(0, -1).join(' ');
      }
      return raw;
    }, [fullClassTitle]);
  
    const displayStreamPart = React.useMemo(() => {
      const raw = String(fullClassTitle || '').trim();
      if (!raw || raw === 'No Class Assigned') return '';
      const parts = raw.split(/\\s+/);
      if (parts.length >= 2) {
        return parts[parts.length - 1];
      }
      return '';
    }, [fullClassTitle]);
  
    // Exact & normalized matching learners across directory sources
  const classStudents = React.useMemo(() => {
    if (!fullClassTitle || fullClassTitle === 'No Class Assigned') return [];
    return allLearners.filter((s: any) => matchesBoundClass(s, fullClassTitle));
  }, [allLearners, fullClassTitle]);

  const totalLearners = classStudents.length;

  // Live attendance calculation for today from munyaka_central_db.attendance or v2 session registers
  const todayStr = new Date().toISOString().split('T')[0];
  const { attendanceToday, attendanceRate } = React.useMemo(() => {
    if (totalLearners === 0) return { attendanceToday: 0, attendanceRate: 0 };
    let present = 0;
    const enrolledIds = new Set(classStudents.map((l: any) => String(l.id || l.admissionNumber || l.admNo)));

    // Try v2 session key
    const v2Key = `munyaka_attendance_v2_${gradePart.replace(/\s+/g, '_')}_${streamPart}_${todayStr}`;
    const v2Data = localStorage.getItem(v2Key);
    if (v2Data) {
      try {
        const parsedV2 = JSON.parse(v2Data);
        if (Array.isArray(parsedV2)) {
          present = parsedV2.filter((rec: any) =>
            (enrolledIds.has(String(rec.learnerId || rec.id)) || enrolledIds.has(String(rec.admissionNumber))) &&
            (rec.status === 'present' || rec.status === 'Present' || rec.present === true)
          ).length;
        } else if (parsedV2 && typeof parsedV2 === 'object') {
          for (const [id, valEntry] of Object.entries(parsedV2)) {
            const val: any = valEntry;
            if (enrolledIds.has(id) && (val?.status === 'present' || val?.status === 'Present' || val === true || val?.present === true)) {
              present++;
            }
          }
        }
      } catch {}
    }

    if (present === 0) {
      try {
        const attRecords = JSON.parse(localStorage.getItem('munyaka_attendance_records') || '[]');
        const todayRecs = attRecords.filter((rec: any) => {
          const recDate = String(rec.date || '').split('T')[0];
          const recGrade = String(rec.grade || rec.class || '').trim().toLowerCase();
          const recStream = String(rec.stream || '').trim().toLowerCase();
          return recDate === todayStr && (recGrade.includes(gradePart.toLowerCase()) || gradePart.toLowerCase().includes(recGrade)) && (!streamPart || recStream.includes(streamPart.toLowerCase()));
        });
        if (todayRecs.length > 0) {
          present = todayRecs.filter((rec: any) => rec.status === 'present' || rec.status === 'Present' || rec.present === true).length;
        }
      } catch {}
    }

    const rate = totalLearners > 0 ? Math.round((present / totalLearners) * 100) : 0;
    return { attendanceToday: present, attendanceRate: rate };
  }, [classStudents, totalLearners, gradePart, streamPart, todayStr]);

  return (
    <div className="space-y-8 pb-12">
      {/* Welcome Hero Banner */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-6 bg-gradient-to-r from-blue-700 via-indigo-700 to-indigo-800 rounded-3xl p-8 text-white shadow-xl relative overflow-hidden">
        <div className="absolute right-0 top-0 bottom-0 w-1/3 opacity-10 bg-[radial-gradient(#fff_1px,transparent_1px)] [background-size:16px_16px] pointer-events-none" />
        <div className="space-y-2 relative z-10">
          <div className="flex items-center gap-2">
            <Badge className="bg-white/20 text-white hover:bg-white/30 border-none font-bold uppercase tracking-wider text-[10px]">
              {user?.role ? user.role.toUpperCase() + ' DASHBOARD' : 'STAFF DASHBOARD'}
            </Badge>
            <Badge variant="outline" className="bg-emerald-500/30 text-emerald-200 border-emerald-400 font-bold text-[10px] flex items-center gap-1" data-testid="teacher-locked-class-badge">
              <Lock className="w-3 h-3" /> Locked Class: {fullClassTitle}
            </Badge>
          </div>
          <h1 className="text-2xl md:text-3xl font-black tracking-tight">
            Welcome back, {teacherName}!
          </h1>
          <p className="text-blue-100 text-sm md:text-base max-w-xl font-medium">
            {isClassLocked ? (
              <>Your data entry is strictly locked to <strong className="text-white underline">{fullClassTitle}</strong>. Cross-grade access is locked.{allocatedSubjects.length > 0 ? <> Subjects: <strong className="text-white">{allocatedSubjects.join(', ')}</strong>.</> : null}</>
            ) : (
              <>Select your assigned class below to unlock Mark Attendance and Enter Exam Marks for your allocated grades, streams and subjects.</>
            )}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3 relative z-10">
          <Button
            onClick={() => navigate('/attendance')}
            disabled={!isClassLocked}
            data-testid="teacher-mark-attendance-button"
            className="bg-white text-indigo-700 hover:bg-blue-50 font-bold rounded-xl shadow-sm disabled:opacity-50 disabled:cursor-not-allowed"
          >
            <ClipboardCheck className="w-4 h-4 mr-2 text-indigo-600" />
            Mark Attendance ({fullClassTitle})
          </Button>
          <Button
            onClick={() => navigate('/assessments')}
            disabled={!isClassLocked}
            data-testid="teacher-enter-marks-button"
            className="bg-indigo-600 text-white hover:bg-indigo-500 font-bold rounded-xl border border-indigo-400 shadow-sm disabled:opacity-50 disabled:cursor-not-allowed"
          >
            <FileSpreadsheet className="w-4 h-4 mr-2 text-white" />
            Enter Exam Marks ({fullClassTitle})
          </Button>
          <TeacherSyncQrGenerator
            grade={gradePart}
            stream={streamPart}
            className="bg-emerald-600 text-white hover:bg-emerald-500 font-bold rounded-xl shadow-sm flex items-center gap-2"
          />
          <Button
            onClick={() => navigate('/teacher-export')}
            className="bg-emerald-600 text-white hover:bg-emerald-500 font-bold rounded-xl shadow-sm"
          >
            <Sparkles className="w-4 h-4 mr-2 text-white" />
            Export Teacher Sync Package (.json)
          </Button>
        </div>
      </div>

      {/* Latest pinned poster from Noticeboard & Advertisement Corner (renders only when pinned) */}
      <PinnedPosterCard />

      {/* Quick Metrics & Strict Class Lock Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Strict Class Lock Card */}
        <Card className="bg-gradient-to-br from-slate-900 to-slate-800 text-white border-slate-700 shadow-xl col-span-1 lg:col-span-1 flex flex-col justify-between">
          <CardHeader className="pb-3">
            <div className="flex items-center justify-between mb-1">
              <span className="text-[10px] uppercase font-extrabold tracking-wider bg-teal-800 px-2 py-0.5 rounded text-teal-200">
                {getFormattedRoleLabel(teacherRole)}
              </span>
              {isClassLocked ? (
                <Badge variant="outline" className="bg-emerald-500/20 text-emerald-300 border-emerald-400 font-bold text-xs flex items-center gap-1" data-testid="teacher-homeroom-lock-badge">
                  <Lock className="w-3 h-3 text-emerald-400" /> LOCKED
                </Badge>
              ) : (
                <Badge variant="outline" className="bg-amber-500/20 text-amber-300 border-amber-400 font-bold text-xs flex items-center gap-1" data-testid="teacher-homeroom-lock-badge">
                  <AlertCircle className="w-3 h-3 text-amber-400" /> UNBOUND
                </Badge>
              )}
            </div>
            <div className="flex items-center justify-between">
              <CardTitle className="text-lg font-black text-white">Assigned Homeroom Lock</CardTitle>
                          </div>
            <CardDescription className="text-slate-300 text-xs">
              {isClassLocked
                ? `Strictly bound to ${fullClassTitle}. All data entry is restricted.${allocatedSubjects.length > 0 ? ` Subjects: ${allocatedSubjects.join(', ')}.` : ''}`
                : hasAllocatedClasses
                  ? `Your allocated classes (${allocatedClassOptions.join(', ')}) are ready — pick one to bind your session.`
                  : `Please select your assigned class and stream to lock your session.`}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="bg-white/5 p-3.5 rounded-xl border border-white/10 space-y-2">
              <div className="flex items-center justify-between text-xs font-semibold text-slate-300">
                <span>Bound Class & Stream</span>
                <span className={isClassLocked ? "text-emerald-400 font-bold flex items-center gap-1" : "text-amber-400 font-bold flex items-center gap-1"}>
                  {isClassLocked ? <><Lock className="w-3 h-3" /> Locked</> : <><AlertCircle className="w-3 h-3" /> Select Class</>}
                </span>
              </div>
              <Select
                value={activeAssignedClass}
                onValueChange={(val) => {
                  handleClassSelectionLock(val);
                }}
                disabled={isClassLocked && allowedClassOptions.length <= 1}
                data-testid="teacher-class-lock-select"
              >
                <SelectTrigger className="bg-slate-950 border-slate-700 text-white font-bold rounded-xl h-10">
                  <SelectValue placeholder="-- Select Your Class & Stream --" />
                </SelectTrigger>
                <SelectContent className="bg-slate-900 border-slate-700 text-white">
                  {allowedClassOptions.map((cls: string) => (
                    <SelectItem key={cls} value={cls} className="font-bold focus:bg-teal-800 focus:text-white">
                      {cls}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            {allocatedSubjects.length > 0 && (
              <div className="bg-white/5 p-3.5 rounded-xl border border-white/10 space-y-2">
                <div className="text-xs font-semibold text-slate-300">Allocated Subjects / Learning Areas</div>
                <div className="flex flex-wrap gap-1.5">
                  {allocatedSubjects.map((sub: string) => (
                    <span key={sub} className="text-[11px] font-bold bg-teal-800/60 text-teal-100 px-2 py-0.5 rounded-full border border-teal-700/60">
                      {sub}
                    </span>
                  ))}
                </div>
              </div>
            )}
            <div className="flex items-start gap-2 text-xs text-amber-200/90 bg-amber-950/40 p-3 rounded-xl border border-amber-800/50">
              <AlertCircle className="w-4 h-4 shrink-0 text-amber-400 mt-0.5" />
              <span>{isClassLocked ? (allowedClassOptions.length > 1 ? 'Bound to your allocated classes above — switch between your own assigned classes/streams; unassigned grades stay locked. Contact Admin to change allocations.' : 'Cross-grade selection is disabled. Contact Admin to reassign or unlock your teaching stream.') : 'Select your class above to bind your session and unlock student registers & assessments.'}</span>
            </div>
          </CardContent>
        </Card>

        {/* Metric Card 2: Total Learners */}
        <Card className="bg-white/90 backdrop-blur-sm border-slate-100 shadow-sm hover:shadow-md transition-shadow flex flex-col justify-between">
          <CardHeader className="flex flex-row items-center justify-between pb-2">
            <CardTitle className="text-sm font-medium text-slate-600">Enrolled Learners ({fullClassTitle})</CardTitle>
            <div className="p-2 bg-blue-50 rounded-xl text-blue-600">
              <Users className="w-5 h-5" />
            </div>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="text-3xl font-black text-slate-900 tracking-tight">
              {totalLearners}
            </div>
            <p className="text-xs text-slate-500 font-medium">
              Registered learners in your assigned class stream
            </p>
            <Button
              variant="outline"
              size="sm"
              className="w-full font-bold border-blue-200 text-blue-700 hover:bg-blue-50 rounded-xl"
              onClick={() => navigate('/learners')}
            >
              View Class Learners <ArrowRight className="w-4 h-4 ml-2" />
            </Button>
          </CardContent>
        </Card>

        {/* Metric Card 3: Roll Call & Attendance */}
        <Card className="bg-white/90 backdrop-blur-sm border-slate-100 shadow-sm hover:shadow-md transition-shadow flex flex-col justify-between">
          <CardHeader className="flex flex-row items-center justify-between pb-2">
            <CardTitle className="text-sm font-medium text-slate-600">Today's Attendance Rate</CardTitle>
            <div className="p-2 bg-emerald-50 rounded-xl text-emerald-600">
              <ClipboardCheck className="w-5 h-5" />
            </div>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="text-3xl font-black text-slate-900 tracking-tight">
              {attendanceRate}%
            </div>
            <p className="text-xs text-slate-500 font-medium">
              {attendanceToday} of {totalLearners} learners present today
            </p>
            <Button
              variant="outline"
              size="sm"
              className="w-full font-bold border-emerald-200 text-emerald-700 hover:bg-emerald-50 rounded-xl"
              onClick={() => navigate('/attendance')}
            >
              Mark Roll Call <ArrowRight className="w-4 h-4 ml-2" />
            </Button>
          </CardContent>
        </Card>
      </div>

      {/* Main Action Hub */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
        <div className="lg:col-span-2 space-y-6">
          {/* Teacher Export & Records Module */}
          <TeacherExportModule
            grade={displayGradePart || undefined}
            stream={displayStreamPart || undefined}
            locked={isClassLocked}
          />
        </div>

        {/* Sidebar Announcements & Quick Notice */}
        <div className="space-y-6">
          <Card className="border-none shadow-sm rounded-3xl bg-white p-6">
            <CardHeader className="px-0 pt-0 pb-4 border-b flex flex-row items-center justify-between">
              <CardTitle className="text-base font-black text-slate-900 flex items-center gap-2">
                <Megaphone className="text-indigo-600" size={18} />
                School Notices & Events
              </CardTitle>
              <Button variant="ghost" size="sm" onClick={() => navigate('/notices')} className="text-xs text-indigo-600 font-bold hover:bg-indigo-50 h-8 px-2">
                View All
              </Button>
            </CardHeader>
            <CardContent className="px-0 pt-4 space-y-3">
              {notices && notices.length > 0 ? (
                notices.slice(0, 3).map((notice: any, idx: number) => (
                  <div key={idx} className="p-3 rounded-xl bg-slate-50 border border-slate-100 space-y-1">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-bold text-indigo-600">{notice.category || 'Announcement'}</span>
                      <span className="text-[10px] text-slate-400">{notice.date || 'Today'}</span>
                    </div>
                    <h5 className="font-bold text-xs text-slate-900">{notice.title || notice.subject}</h5>
                    <p className="text-xs text-slate-600 line-clamp-2">{notice.content || notice.message}</p>
                  </div>
                ))
              ) : (
                <div className="p-4 rounded-xl bg-slate-50 text-center text-xs text-slate-500">
                  No active notices or announcements at this time.
                </div>
              )}
            </CardContent>
          </Card>

          <Card className="border-none shadow-sm rounded-3xl bg-indigo-900 text-white p-6">
            <div className="space-y-3">
              <Badge className="bg-indigo-700 text-indigo-100 border-none text-[10px] font-bold">
                CBC Compliance
              </Badge>
              <h3 className="font-black text-lg">Strand Assessment Guidelines</h3>
              <p className="text-xs text-indigo-200 leading-relaxed">
                Remember to input formative scores across all 5 strands before end-of-term lock. Contact the Academic Registrar or DHOI if you encounter any discrepancies.
              </p>
              <Button
                onClick={() => navigate('/digital-hub')}
                variant="outline"
                className="w-full bg-white/10 text-white hover:bg-white/20 border-white/20 font-bold text-xs rounded-xl"
              >
                Access Digital Hub
              </Button>
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
}
