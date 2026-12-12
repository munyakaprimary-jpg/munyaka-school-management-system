"use client";

import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import {
  Users,
  Clock,
  AlertTriangle,
  UserX,
  Search,
  RefreshCw,
  Activity,
  CheckCircle2,
  Calendar,
  CalendarDays,
  GraduationCap,
  Info,
  ShieldAlert,
  ArrowUpRight,
  Filter,
  ChevronLeft,
  ChevronRight,
  ClipboardList,
  Settings2
} from 'lucide-react';
import { Link, useSearchParams } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { cn } from '@/lib/utils';
import { initializeStaffMaster } from '@/services/staffMasterService';
import {
  buildAttendanceMonitorSnapshot,
  type ExtraCheckIn,
  type MonitorSnapshot,
  type MonitorStatus,
} from '@/services/attendanceMonitorService';
import {
  eatTodayKey,
  normalizeDateKey,
  addDaysToKey,
  formatDisplayDate,
  formatTimeDisplay,
} from '@/utils/dateKeys';
import { subscribeStaffCheckIns } from '@/services/granularFirestoreSync';
import { pullCloudUpdatesViaRest, flushUniversalQueue } from '@/services/universalFirestoreSync';

interface AttendanceRecord {
  id: string;
  teacherName: string;
  department: string;
  date: string;
  arrival: string;
  departure: string;
  status: MonitorStatus;
  /** True when arrival exceeded expected arrival + late threshold. */
  isLate?: boolean;
  earlyDepartureReason?: string;
  avatarUrl?: string;
  /** Source labels that supplied evidence for this row (diagnostics). */
  sources?: string[];
}

type MonitorView = 'staff' | 'learners';

type MonitorTheme = 'midnight' | 'light' | 'emerald';

interface ThemeConfig {
  pageBg: string;
  cardBg: string;
  cardBorder: string;
  cardShadow: string;
  cardText: string;
  cardSubText: string;
  statCard: {
    present: string;
    departed: string;
    earlyDeparture: string;
    absent: string;
  };
  accentBorder: {
    present: string;
    departed: string;
    earlyDeparture: string;
    absent: string;
  };
  iconBox: {
    present: string;
    departed: string;
    earlyDeparture: string;
    absent: string;
  };
  valueText: {
    present: string;
    departed: string;
    earlyDeparture: string;
    absent: string;
  };
  labelText: {
    present: string;
    departed: string;
    earlyDeparture: string;
    absent: string;
  };
  toggleGroup: string;
  toggleActive: string;
  toggleInactive: string;
  tableHeadBg: string;
  tableHeadText: string;
  tableRowHover: string;
  tableRowText: string;
  tableSubText: string;
  tableBorder: string;
  tableContainerBg: string;
  tableContainerBorder: string;
  titleText: string;
  subtitleText: string;
  livePillBg: string;
  livePillText: string;
  livePillBorder: string;
  liveDot: string;
  refreshBtn: string;
  refreshIconActive: string;
  emptyIconBg: string;
  emptyText: string;
  emptySubText: string;
  footerText: string;
  countBadgeBg: string;
  countBadgeText: string;
  searchBg: string;
  searchText: string;
  searchBorder: string;
}

const THEME_CONFIGS: Record<MonitorTheme, ThemeConfig> = {
  midnight: {
    pageBg: 'bg-slate-950',
    cardBg: 'bg-slate-900/90',
    cardBorder: 'border-slate-800',
    cardShadow: 'shadow-2xl shadow-indigo-950/20',
    cardText: 'text-slate-100',
    cardSubText: 'text-slate-400',
    statCard: {
      present: 'bg-[#0B132B] border-slate-800',
      departed: 'bg-[#0B132B] border-slate-800',
      earlyDeparture: 'bg-[#0B132B] border-slate-800',
      absent: 'bg-[#0B132B] border-slate-800',
    },
    accentBorder: {
      present: 'border-l-4 border-l-emerald-500',
      departed: 'border-l-4 border-l-blue-500',
      earlyDeparture: 'border-l-4 border-l-amber-500',
      absent: 'border-l-4 border-l-rose-500',
    },
    iconBox: {
      present: 'bg-emerald-500/15 border border-emerald-500/30 text-emerald-400',
      departed: 'bg-blue-500/15 border border-blue-500/30 text-blue-400',
      earlyDeparture: 'bg-amber-500/15 border border-amber-500/30 text-amber-400',
      absent: 'bg-rose-500/15 border border-rose-500/30 text-rose-400',
    },
    valueText: {
      present: 'text-emerald-300',
      departed: 'text-blue-300',
      earlyDeparture: 'text-amber-300',
      absent: 'text-rose-300',
    },
    labelText: {
      present: 'text-emerald-400/80',
      departed: 'text-blue-400/80',
      earlyDeparture: 'text-amber-400/80',
      absent: 'text-rose-400/80',
    },
    toggleGroup: 'bg-slate-900/80 border-slate-800',
    toggleActive: 'bg-indigo-600 text-white shadow-lg shadow-indigo-500/30',
    toggleInactive: 'bg-slate-800/50 text-slate-300 hover:bg-slate-800 hover:text-white border border-slate-700/50',
    tableHeadBg: 'bg-slate-900/90',
    tableHeadText: 'text-slate-400',
    tableRowHover: 'hover:bg-slate-800/40',
    tableRowText: 'text-slate-200',
    tableSubText: 'text-slate-500',
    tableBorder: 'border-slate-800/60',
    tableContainerBg: 'bg-slate-900/80',
    tableContainerBorder: 'border-slate-800',
    titleText: 'text-white',
    subtitleText: 'text-slate-400',
    livePillBg: 'bg-emerald-500/10 border-emerald-500/30',
    livePillText: 'text-emerald-400',
    livePillBorder: '',
    liveDot: 'bg-emerald-500',
    refreshBtn: 'bg-slate-800/80 border-slate-700 text-slate-200 hover:bg-slate-700 hover:text-white',
    refreshIconActive: 'text-emerald-400',
    emptyIconBg: 'bg-slate-800/80 border-slate-700/50',
    emptyText: 'text-slate-300',
    emptySubText: 'text-slate-500',
    footerText: 'text-slate-400',
    countBadgeBg: 'bg-slate-800 text-slate-400',
    countBadgeText: 'text-slate-300',
    searchBg: 'bg-slate-800/80',
    searchText: 'text-slate-100 placeholder:text-slate-500',
    searchBorder: 'border-slate-700',
  },
  light: {
    pageBg: 'bg-gradient-to-br from-slate-50 via-blue-50/30 to-indigo-50/40',
    cardBg: 'bg-white',
    cardBorder: 'border-slate-200',
    cardShadow: 'shadow-sm shadow-slate-200/50',
    cardText: 'text-slate-900',
    cardSubText: 'text-slate-500',
    statCard: {
      present: 'bg-white border-slate-200 shadow-sm',
      departed: 'bg-white border-slate-200 shadow-sm',
      earlyDeparture: 'bg-white border-slate-200 shadow-sm',
      absent: 'bg-white border-slate-200 shadow-sm',
    },
    accentBorder: {
      present: 'border-l-4 border-l-emerald-500',
      departed: 'border-l-4 border-l-blue-500',
      earlyDeparture: 'border-l-4 border-l-amber-500',
      absent: 'border-l-4 border-l-rose-500',
    },
    iconBox: {
      present: 'bg-emerald-100 text-emerald-600',
      departed: 'bg-blue-100 text-blue-600',
      earlyDeparture: 'bg-amber-100 text-amber-600',
      absent: 'bg-rose-100 text-rose-600',
    },
    valueText: {
      present: 'text-emerald-700',
      departed: 'text-blue-700',
      earlyDeparture: 'text-amber-700',
      absent: 'text-rose-700',
    },
    labelText: {
      present: 'text-emerald-600/90',
      departed: 'text-blue-600/90',
      earlyDeparture: 'text-amber-600/90',
      absent: 'text-rose-600/90',
    },
    toggleGroup: 'bg-white border-slate-200 shadow-sm',
    toggleActive: 'bg-slate-900 text-white shadow-md',
    toggleInactive: 'bg-slate-50 text-slate-600 hover:bg-slate-100 border border-slate-200',
    tableHeadBg: 'bg-slate-50',
    tableHeadText: 'text-slate-500',
    tableRowHover: 'hover:bg-indigo-50/50',
    tableRowText: 'text-slate-800',
    tableSubText: 'text-slate-500',
    tableBorder: 'border-slate-200/80',
    tableContainerBg: 'bg-white',
    tableContainerBorder: 'border-slate-200 shadow-sm',
    titleText: 'text-slate-900',
    subtitleText: 'text-slate-500',
    livePillBg: 'bg-emerald-50 border-emerald-200',
    livePillText: 'text-emerald-700',
    livePillBorder: '',
    liveDot: 'bg-emerald-500',
    refreshBtn: 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50 shadow-sm',
    refreshIconActive: 'text-indigo-600',
    emptyIconBg: 'bg-slate-100 border-slate-200',
    emptyText: 'text-slate-700',
    emptySubText: 'text-slate-500',
    footerText: 'text-slate-500',
    countBadgeBg: 'bg-slate-100 text-slate-600',
    countBadgeText: 'text-slate-600',
    searchBg: 'bg-white',
    searchText: 'text-slate-900 placeholder:text-slate-400',
    searchBorder: 'border-slate-200',
  },
  emerald: {
    pageBg: 'bg-emerald-950',
    cardBg: 'bg-emerald-950/30',
    cardBorder: 'border border-emerald-500/30',
    cardShadow: 'shadow-2xl shadow-emerald-500/10',
    cardText: 'text-white',
    cardSubText: 'text-emerald-200/70',
    statCard: {
      present: 'bg-emerald-950/30 border-emerald-500/30 shadow-emerald-500/5',
      departed: 'bg-emerald-950/30 border-emerald-500/30 shadow-emerald-500/5',
      earlyDeparture: 'bg-emerald-950/30 border-emerald-500/30 shadow-emerald-500/5',
      absent: 'bg-emerald-950/30 border-emerald-500/30 shadow-emerald-500/5',
    },
    accentBorder: {
      present: 'border-l-4 border-l-emerald-400',
      departed: 'border-l-4 border-l-cyan-400',
      earlyDeparture: 'border-l-4 border-l-amber-400',
      absent: 'border-l-4 border-l-rose-400',
    },
    iconBox: {
      present: 'bg-emerald-500/20 border border-emerald-400/40 text-emerald-300',
      departed: 'bg-cyan-500/20 border border-cyan-400/40 text-cyan-300',
      earlyDeparture: 'bg-amber-500/20 border border-amber-400/40 text-amber-300',
      absent: 'bg-rose-500/20 border border-rose-400/40 text-rose-300',
    },
    valueText: {
      present: 'text-emerald-300',
      departed: 'text-cyan-300',
      earlyDeparture: 'text-amber-300',
      absent: 'text-rose-300',
    },
    labelText: {
      present: 'text-emerald-400/80',
      departed: 'text-cyan-400/80',
      earlyDeparture: 'text-amber-400/80',
      absent: 'text-rose-400/80',
    },
    toggleGroup: 'bg-emerald-950/40 border-emerald-500/30',
    toggleActive: 'bg-emerald-500 text-white',
    toggleInactive: 'bg-emerald-950/30 text-emerald-200/70 hover:bg-emerald-900/30 hover:text-emerald-100 border border-emerald-500/20',
    tableHeadBg: 'bg-emerald-950/40',
    tableHeadText: 'text-emerald-300/70',
    tableRowHover: 'hover:bg-emerald-900/20',
    tableRowText: 'text-emerald-50',
    tableSubText: 'text-emerald-300/60',
    tableBorder: 'border-emerald-500/20',
    tableContainerBg: 'bg-emerald-950/30',
    tableContainerBorder: 'border border-emerald-500/30',
    titleText: 'text-white',
    subtitleText: 'text-emerald-200/80',
    livePillBg: 'bg-emerald-500/15 border-emerald-400/30',
    livePillText: 'text-emerald-300',
    livePillBorder: '',
    liveDot: 'bg-emerald-400',
    refreshBtn: 'bg-emerald-950/30 border-emerald-500/30 text-emerald-100 hover:bg-emerald-900/40',
    refreshIconActive: 'text-emerald-300',
    emptyIconBg: 'bg-emerald-950/40 border-emerald-500/20',
    emptyText: 'text-emerald-100',
    emptySubText: 'text-emerald-300/60',
    footerText: 'text-emerald-300/70',
    countBadgeBg: 'bg-emerald-950/40 text-emerald-200 border border-emerald-500/20',
    countBadgeText: 'text-emerald-200',
    searchBg: 'bg-emerald-950/30',
    searchText: 'text-emerald-50 placeholder:text-emerald-300/50',
    searchBorder: 'border-emerald-500/30',
  },
};

// Helper to generate avatar initials
const getInitials = (name: string): string => {
  return name
    .split(' ')
    .filter(Boolean)
    .map(n => n[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();
};

export default function AttendanceMonitor() {
  const [searchQuery, setSearchQuery] = useState('');
  // Store version: bumped (debounced 500ms) only when the underlying
  // attendance store explicitly emits an update. The snapshot below is
  // memoized on [queryDate, dataVersion, firestoreCheckIns] — theme
  // switches, calendar open/close, and search typing never re-scan data.
  const [dataVersion, setDataVersion] = useState(0);
  const [firestoreCheckIns, setFirestoreCheckIns] = useState<ExtraCheckIn[]>([]);
  const [lastRefresh, setLastRefresh] = useState<string>(
    new Date().toLocaleTimeString('en-US', { hour12: false })
  );
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [monitorTheme, setMonitorTheme] = useState<MonitorTheme>('midnight');
  const [showDiagnostics, setShowDiagnostics] = useState(true);
  const [syncNote, setSyncNote] = useState<string>('');
  // Staff vs learner attendance view toggle (learner roll-call is a
  // separate bucket — never mixed into the staff PRESENT/DEPARTED counts).
  const [monitorView, setMonitorView] = useState<MonitorView>('staff');

  // Canonical query date (EAT). Defaults to today; the date selector and
  // recent-date chips below let the user verify which bucket is being read.
  // Deep-link support: ?date=YYYY-MM-DD (e.g. from the Staff Attendance
  // Register "View in Attendance Monitor" link) opens on that bucket.
  const [searchParams] = useSearchParams();
  const [queryDate, setQueryDate] = useState<string>(() => {
    const paramDate = searchParams.get('date');
    return (paramDate && normalizeDateKey(paramDate)) || eatTodayKey();
  });
  const queryDateRef = useRef(queryDate);
  queryDateRef.current = queryDate;

  // QUERY DATE calendar popover state. The native <input type="date">
  // popup (showPicker) is slow/blank in the preview WebView, so date
  // selection uses an instant pure-React calendar rendered in the DOM.
  const [calendarOpen, setCalendarOpen] = useState(false);
  // Month currently shown in the popover (YYYY-MM), synced to the query
  // date whenever the popover opens.
  const [calendarMonth, setCalendarMonth] = useState<string>(() => eatTodayKey().slice(0, 7));
  const calendarWrapRef = useRef<HTMLDivElement>(null);

  const theme = THEME_CONFIGS[monitorTheme];

  /**
   * Memoized aggregation: date normalization, record filtering, staff
   * matching, and PRESENT / DEPARTED / EARLY DEPARTURE counts all run
   * inside buildAttendanceMonitorSnapshot, which is invoked ONLY when
   * [queryDate, dataVersion, firestoreCheckIns] change. Theme switches
   * (MIDNIGHT DARK / CLEAN LIGHT / GLASS EMERALD), calendar open/close,
   * and search typing reuse this cached snapshot — zero data re-scanning,
   * zero localStorage re-parsing. There is deliberately NO polling
   * interval: refresh happens on Refresh click, queryDate change, or a
   * debounced (500ms) explicit store update.
   */
  const snapshot: MonitorSnapshot = useMemo(() => {
    initializeStaffMaster();
    return buildAttendanceMonitorSnapshot(queryDate, firestoreCheckIns);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [queryDate, dataVersion, firestoreCheckIns]);

  const records: AttendanceRecord[] = snapshot.rows;

  // Bump the visible refresh clock whenever a fresh snapshot lands.
  useEffect(() => {
    setLastRefresh(formatTimeDisplay(snapshot.computedAt));
  }, [snapshot]);

  // Live Firestore check-in subscription (best-effort; local sources still
  // drive the monitor when offline or signed out). New cloud evidence
  // flows in as state, which re-runs the memoized snapshot exactly once.
  useEffect(() => {
    let unsubscribe: (() => void) | undefined;
    try {
      unsubscribe = subscribeStaffCheckIns((items) => {
        setFirestoreCheckIns(items as ExtraCheckIn[]);
      });
    } catch {
      unsubscribe = undefined;
    }
    return () => {
      try {
        unsubscribe?.();
      } catch {}
    };
  }, []);

  // Same-tab writes (check-in page, roll call) fire `munyaka:data-changed`;
  // other tabs fire `storage`. Settings saves (attendance rules) also
  // count. Bursts of writes are coalesced with a 500ms debounce so the
  // snapshot rebuilds at most once per burst — never on a timer loop.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => setDataVersion((v) => v + 1), 500);
    };
    window.addEventListener('storage', schedule);
    window.addEventListener('munyaka:data-changed', schedule);
    window.addEventListener('munyaka:school-settings-updated', schedule);
    return () => {
      if (timer) clearTimeout(timer);
      window.removeEventListener('storage', schedule);
      window.removeEventListener('munyaka:data-changed', schedule);
      window.removeEventListener('munyaka:school-settings-updated', schedule);
    };
  }, []);

  /**
   * Refresh: (1) re-read the latest local/hydrated attendance state,
   * (2) trigger a fresh sync check — flush the universal queue, then pull
   * newer cloud records via the REST/SDK pull — and (3) recompute again
   * once the pull lands so cloud-only records appear immediately.
   */
  const handleRefresh = useCallback(async () => {
    if (isRefreshing) return;
    setIsRefreshing(true);
    setSyncNote('Re-reading local attendance…');
    try {
      // Force one snapshot rebuild from the latest local state.
      setDataVersion((v) => v + 1);
      if (typeof navigator !== 'undefined' && navigator.onLine) {
        setSyncNote('Sync check: flushing queue & pulling cloud records…');
        try {
          await flushUniversalQueue();
        } catch {}
        try {
          await pullCloudUpdatesViaRest({ force: true });
        } catch {}
        // Cloud pull may have written new records — rebuild once more.
        setDataVersion((v) => v + 1);
        setSyncNote('Sync check complete — showing latest local + cloud records.');
      } else {
        setSyncNote('Offline — showing latest local records.');
      }
    } finally {
      setIsRefreshing(false);
    }
  }, [isRefreshing]);

  // Compute stats from the memoized snapshot (real records, not zeros).
  // These are plain reads of precomputed counts — no re-filtering here.
  const presentCount = snapshot.presentCount;
  const departedCount = snapshot.departedCount;
  const earlyDepartureCount = snapshot.earlyDepartureCount;
  const absentCount = snapshot.absentCount;
  const notMarkedCount = snapshot.notMarkedCount;
  const totalActiveTeachers = records.length;
  const activeQueryDate = snapshot.queryDate;
  const recentDates = useMemo(() => {
    const dates = new Set<string>(snapshot.availableDates);
    dates.add(eatTodayKey());
    dates.add(addDaysToKey(eatTodayKey(), -1));
    dates.add(addDaysToKey(eatTodayKey(), -2));
    return Array.from(dates).sort((a, b) => b.localeCompare(a)).slice(0, 7);
  }, [snapshot]);
  const hasAnyEvidence = snapshot.evidenceCount > 0 || snapshot.learners.marked > 0;
  const lateCount = snapshot.lateCount;
  const activeRules = snapshot.attendanceRules;
  // Matching-records count for the ACTIVE view (staff evidence or learner
  // roll-call) so a 0 is only ever shown when that selection is truly empty.
  const activeViewMatchedCount =
    monitorView === 'learners'
      ? snapshot.learners.marked
      : snapshot.evidenceCount;

  // ── Instant React calendar popover (replaces the slow native picker) ──
  // Dates that already have saved attendance records get an emerald dot.
  const recordDateSet = useMemo(
    () => new Set(snapshot.availableDates),
    [snapshot]
  );

  const openCalendar = useCallback(() => {
    setCalendarMonth((normalizeDateKey(queryDateRef.current) ?? eatTodayKey()).slice(0, 7));
    setCalendarOpen(true);
  }, []);

  const selectCalendarDate = useCallback((dateKey: string) => {
    const next = normalizeDateKey(dateKey);
    if (next) setQueryDate(next);
    setCalendarOpen(false);
  }, []);

  // Close on outside click or Escape (and return focus to the trigger).
  useEffect(() => {
    if (!calendarOpen) return;
    const onPointerDown = (e: MouseEvent | TouchEvent) => {
      const wrap = calendarWrapRef.current;
      if (wrap && !wrap.contains(e.target as Node)) setCalendarOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setCalendarOpen(false);
        calendarWrapRef.current?.querySelector<HTMLElement>('[data-testid="attendance-monitor-date"]')?.focus();
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('touchstart', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('touchstart', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [calendarOpen]);

  // 42-cell (6×7) month grid for the popover, Sun–Sat weeks. All math is
  // UTC-based on canonical YYYY-MM-DD keys so there is no DST drift.
  const calendarCells = useMemo(() => {
    const m = calendarMonth.match(/^(\d{4})-(\d{2})$/);
    if (!m) return [];
    const year = Number(m[1]);
    const month = Number(m[2]);
    const firstOfMonth = `${year}-${String(month).padStart(2, '0')}-01`;
    const lead = new Date(Date.UTC(year, month - 1, 1)).getUTCDay(); // 0 = Sunday
    const startKey = addDaysToKey(firstOfMonth, -lead);
    return Array.from({ length: 42 }, (_, i) => {
      const key = addDaysToKey(startKey, i);
      return { key, inMonth: key.slice(0, 7) === calendarMonth };
    });
  }, [calendarMonth]);

  const calendarMonthLabel = useMemo(() => {
    const m = calendarMonth.match(/^(\d{4})-(\d{2})$/);
    if (!m) return calendarMonth;
    try {
      return new Intl.DateTimeFormat('en-GB', {
        timeZone: 'UTC',
        month: 'long',
        year: 'numeric',
      }).format(new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, 1)));
    } catch {
      return calendarMonth;
    }
  }, [calendarMonth]);

  const shiftCalendarMonth = useCallback((deltaMonths: number) => {
    setCalendarMonth((prev) => {
      const m = prev.match(/^(\d{4})-(\d{2})$/);
      if (!m) return prev;
      const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1 + deltaMonths, 1));
      return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
    });
  }, []);

  // Filter records in real time (case-insensitive, incl. evidence sources).
  // Memoized on [records, searchQuery] only — theme/calendar renders reuse
  // the cached result instead of re-scanning every row.
  const filteredRecords = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return records;
    return records.filter(r => (
      r.teacherName.toLowerCase().includes(q) ||
      r.department.toLowerCase().includes(q) ||
      r.status.toLowerCase().includes(q) ||
      (r.earlyDepartureReason && r.earlyDepartureReason.toLowerCase().includes(q)) ||
      (r.sources || []).some(s => s.toLowerCase().includes(q))
    ));
  }, [records, searchQuery]);

  const statusBadge = (status: AttendanceRecord['status']) => {
    switch (status) {
      case 'Present':
        return (
          <span className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold ${
            monitorTheme === 'light' 
              ? "bg-emerald-50 text-emerald-700 border border-emerald-100" 
              : monitorTheme === 'emerald'
              ? "bg-emerald-500/20 text-emerald-300 border border-emerald-400/30"
              : "bg-emerald-500/10 text-emerald-400 border border-emerald-500/20"
          }`}>
            <span className={`w-1.5 h-1.5 rounded-full bg-emerald-500 ${monitorTheme === 'emerald' ? 'shadow-[0_0_6px_rgba(16,185,129,0.8)]' : ''}`} />
            Present
          </span>
        );
      case 'Departed':
        return (
          <span className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold ${
            monitorTheme === 'light'
              ? "bg-blue-50 text-blue-700 border border-blue-100"
              : monitorTheme === 'emerald'
              ? "bg-cyan-500/20 text-cyan-300 border border-cyan-400/30"
              : "bg-blue-500/10 text-blue-400 border border-blue-500/20"
          }`}>
            <span className={`w-1.5 h-1.5 rounded-full bg-blue-500 ${monitorTheme === 'emerald' ? 'shadow-[0_0_6px_rgba(34,211,238,0.8)]' : ''}`} />
            Departed
          </span>
        );
      case 'Early Departure':
        return (
          <span className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold ${
            monitorTheme === 'light'
              ? "bg-amber-50 text-amber-700 border border-amber-100"
              : monitorTheme === 'emerald'
              ? "bg-amber-500/20 text-amber-300 border border-amber-400/30"
              : "bg-amber-500/10 text-amber-400 border border-amber-500/20"
          }`}>
            <span className={`w-1.5 h-1.5 rounded-full bg-amber-500 ${monitorTheme === 'emerald' ? 'shadow-[0_0_6px_rgba(251,191,36,0.8)]' : ''}`} />
            Early Departure
          </span>
        );
      case 'Absent':
        return (
          <span className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold ${
            monitorTheme === 'light'
              ? "bg-rose-50 text-rose-700 border border-rose-100"
              : monitorTheme === 'emerald'
              ? "bg-rose-500/20 text-rose-300 border border-rose-400/30"
              : "bg-rose-500/10 text-rose-400 border border-rose-500/20"
          }`}>
            <span className={`w-1.5 h-1.5 rounded-full bg-rose-500 ${monitorTheme === 'emerald' ? 'shadow-[0_0_6px_rgba(244,63,94,0.8)]' : ''}`} />
            Absent
          </span>
        );
      default:
        return (
          <span className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold ${
            monitorTheme === 'light'
              ? "bg-slate-100 text-slate-600 border border-slate-200"
              : monitorTheme === 'emerald'
              ? "bg-emerald-950/40 text-emerald-200/80 border border-emerald-500/20"
              : "bg-slate-500/10 text-slate-400 border border-slate-500/20"
          }`}>
            <span className={`w-1.5 h-1.5 rounded-full bg-slate-400 ${monitorTheme === 'emerald' ? 'shadow-[0_0_6px_rgba(148,163,184,0.8)]' : ''}`} />
            Not Marked
          </span>
        );
    }
  };

  // Theme toggle group
  const ThemeToggle = () => (
    <div className={cn("inline-flex items-center gap-1.5 p-1.5 rounded-2xl", theme.toggleGroup)}>
      {([
        { id: 'midnight', label: 'Midnight Dark' },
        { id: 'light', label: 'Clean Light' },
        { id: 'emerald', label: 'Glass Emerald' },
      ] as { id: MonitorTheme; label: string }[]).map(opt => (
        <button
          key={opt.id}
          type="button"
          onClick={() => setMonitorTheme(opt.id)}
          className={cn(
            "px-4 py-2 rounded-xl text-xs font-black uppercase tracking-widest",
            monitorTheme === opt.id ? theme.toggleActive : theme.toggleInactive
          )}
          aria-pressed={monitorTheme === opt.id}
        >
          {opt.label}
        </button>
      ))}
    </div>
  );

  return (
    <div className={cn("w-full max-w-full overflow-x-hidden px-4 py-3 p-4 md:p-8 space-y-6", theme.pageBg)}>
      {/* Header with Theme Toggle - stacks on mobile */}
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 border-b border-opacity-30 pb-6 w-full max-w-full">
        <div className="space-y-1.5">
          <div className="flex items-center gap-3">
            <h1 className={cn("text-2xl md:text-3xl font-black tracking-tight flex items-center gap-3", theme.titleText)}>
              Attendance Monitor
            </h1>
            <span className={cn(
              "inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold border",
              theme.livePillBg,
              theme.livePillText,
              theme.livePillBorder
            )}>
              <span className={cn(
                "w-2 h-2 rounded-full",
                monitorTheme === 'emerald' 
                  ? 'bg-emerald-400' 
                  : 'bg-emerald-500'
              )} />
              (•) LIVE
            </span>
          </div>
          <p className={cn("text-sm font-medium", theme.subtitleText)}>
            Registered teaching staff directory <span className="mx-1.5 opacity-60">•</span> Viewing {formatDisplayDate(activeQueryDate)} ({activeQueryDate}) <span className="mx-1.5 opacity-60">•</span> Last refresh: {lastRefresh}
          </p>
        </div>

        <div className="flex flex-col md:flex-row items-stretch md:items-center gap-3">
          <ThemeToggle />
          <div className={cn("h-4 w-px hidden md:block", monitorTheme === 'light' ? 'bg-slate-200' : monitorTheme === 'emerald' ? 'bg-emerald-500/30' : 'bg-slate-700')} />
          <Button 
            variant="outline" 
            size="sm" 
            onClick={handleRefresh}
            disabled={isRefreshing}
            className={cn(
              "rounded-xl font-semibold gap-2 shadow-sm",
              theme.refreshBtn
            )}
          >
            <RefreshCw size={15} className={cn(isRefreshing && "animate-spin", theme.refreshIconActive)} />
            Refresh
          </Button>
        </div>
      </div>

      {/* 4 Stat Cards with Dynamic Theming */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {/* Present Card */}
        <Card className={cn(
          "rounded-2xl overflow-hidden relative group",
          theme.statCard.present,
          theme.accentBorder.present
        )}>
          <div className={cn(
            "absolute top-0 left-0 w-1.5 h-full bg-emerald-500",
            monitorTheme === 'emerald' && "shadow-[0_0_8px_rgba(16,185,129,0.6)]"
          )} />
          <CardContent className="p-5">
            <div className="flex items-center justify-between">
              <div className="space-y-1">
                <p className={cn("text-[10px] font-black uppercase tracking-widest", theme.labelText.present)}>Present</p>
                <h3 data-testid="attendance-monitor-present-count" className={cn("text-3xl font-black mt-1", theme.valueText.present)}>{presentCount}</h3>
                <p className={cn("text-[11px] font-semibold flex items-center gap-1", theme.labelText.present)}>
                  <span>Active on campus</span>
                </p>
              </div>
              <div className={cn(
                "w-12 h-12 rounded-2xl flex items-center justify-center",
                theme.iconBox.present
              )}>
                <Users size={24} />
              </div>
            </div>
          </CardContent>
        </Card>

        {/* Departed Card */}
        <Card className={cn(
          "rounded-2xl overflow-hidden relative group",
          theme.statCard.departed,
          theme.accentBorder.departed
        )}>
          <div className={cn(
            "absolute top-0 left-0 w-1.5 h-full bg-blue-500",
            monitorTheme === 'emerald' && "shadow-[0_0_8px_rgba(34,211,238,0.6)]"
          )} />
          <CardContent className="p-5">
            <div className="flex items-center justify-between">
              <div className="space-y-1">
                <p className={cn("text-[10px] font-black uppercase tracking-widest", theme.labelText.departed)}>Departed</p>
                <h3 data-testid="attendance-monitor-departed-count" className={cn("text-3xl font-black mt-1", theme.valueText.departed)}>{departedCount}</h3>
                <p className={cn("text-[11px] font-semibold flex items-center gap-1", theme.labelText.departed)}>
                  <span>Checked out normally</span>
                </p>
              </div>
              <div className={cn(
                "w-12 h-12 rounded-2xl flex items-center justify-center",
                theme.iconBox.departed
              )}>
                <Clock size={24} />
              </div>
            </div>
          </CardContent>
        </Card>

        {/* Early Departure Card */}
        <Card className={cn(
          "rounded-2xl overflow-hidden relative group",
          theme.statCard.earlyDeparture,
          theme.accentBorder.earlyDeparture
        )}>
          <div className={cn(
            "absolute top-0 left-0 w-1.5 h-full bg-amber-500",
            monitorTheme === 'emerald' && "shadow-[0_0_8px_rgba(251,191,36,0.6)]"
          )} />
          <CardContent className="p-5">
            <div className="flex items-center justify-between">
              <div className="space-y-1">
                <p className={cn("text-[10px] font-black uppercase tracking-widest", theme.labelText.earlyDeparture)}>Early Departure</p>
                <h3 data-testid="attendance-monitor-early-count" className={cn("text-3xl font-black mt-1", theme.valueText.earlyDeparture)}>{earlyDepartureCount}</h3>
                <p className={cn("text-[11px] font-semibold flex items-center gap-1", theme.labelText.earlyDeparture)}>
                  <span>Left before shift end</span>
                </p>
              </div>
              <div className={cn(
                "w-12 h-12 rounded-2xl flex items-center justify-center",
                theme.iconBox.earlyDeparture
              )}>
                <AlertTriangle size={24} />
              </div>
            </div>
            {/* Quick links: audit standalone early departures in the live
                Staff Attendance Register (filtered to early departures for
                this date) or tune the Shift & Attendance Rules. */}
            <div className="flex flex-wrap items-center gap-2 mt-4">
              <Link
                to={`/staff/attendance?status=early-departure&date=${activeQueryDate}`}
                data-testid="attendance-monitor-early-register-link"
                className={cn(
                  "inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-[11px] font-black uppercase tracking-wide transition-colors",
                  monitorTheme === 'light'
                    ? "bg-amber-100 text-amber-800 hover:bg-amber-200"
                    : monitorTheme === 'emerald'
                    ? "bg-amber-500/20 text-amber-200 hover:bg-amber-500/30 border border-amber-400/30"
                    : "bg-amber-500/15 text-amber-300 hover:bg-amber-500/25 border border-amber-500/30"
                )}
              >
                <ClipboardList size={13} />
                View in Staff Register
                <ArrowUpRight size={13} />
              </Link>
              <Link
                to="/settings?tab=security#attendance-rules"
                data-testid="attendance-monitor-early-rules-link"
                className={cn(
                  "inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-[11px] font-black uppercase tracking-wide transition-colors",
                  monitorTheme === 'light'
                    ? "bg-slate-100 text-slate-700 hover:bg-slate-200"
                    : monitorTheme === 'emerald'
                    ? "bg-emerald-950/40 text-emerald-200 hover:bg-emerald-900/40 border border-emerald-500/30"
                    : "bg-slate-800/80 text-slate-300 hover:bg-slate-700/80 border border-slate-700"
                )}
              >
                <Settings2 size={13} />
                Shift &amp; Attendance Rules
              </Link>
            </div>
          </CardContent>
        </Card>

        {/* Absent Card */}
        <Card className={cn(
          "rounded-2xl overflow-hidden relative group",
          theme.statCard.absent,
          theme.accentBorder.absent
        )}>
          <div className={cn(
            "absolute top-0 left-0 w-1.5 h-full bg-rose-500",
            monitorTheme === 'emerald' && "shadow-[0_0_8px_rgba(244,63,94,0.6)]"
          )} />
          <CardContent className="p-5">
            <div className="flex items-center justify-between">
              <div className="space-y-1">
                <p className={cn("text-[10px] font-black uppercase tracking-widest", theme.labelText.absent)}>Absent</p>
                <h3 data-testid="attendance-monitor-absent-count" className={cn("text-3xl font-black mt-1", theme.valueText.absent)}>{absentCount}</h3>
                <p className={cn("text-[11px] font-semibold flex items-center gap-1", theme.labelText.absent)}>
                  <span>Not checked in</span>
                </p>
              </div>
              <div className={cn(
                "w-12 h-12 rounded-2xl flex items-center justify-center",
                theme.iconBox.absent
              )}>
                <UserX size={24} />
              </div>
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Date selector + diagnostics: verify exactly which date bucket is being read */}
      <div
        data-testid="attendance-monitor-diagnostics"
        className={cn(
          "border rounded-2xl p-4 shadow-sm space-y-3",
          theme.searchBg,
          theme.searchBorder
        )}
      >
        <div className="flex flex-col lg:flex-row lg:items-center gap-3">
          <div className="flex items-center gap-2 min-w-0">
            <CalendarDays size={18} className={cn(theme.subtitleText, "pointer-events-none shrink-0")} />
            <span
              role="button"
              tabIndex={0}
              title="Open calendar"
              onClick={openCalendar}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  openCalendar();
                }
              }}
              className={cn("text-xs font-black uppercase tracking-widest whitespace-nowrap cursor-pointer select-none", theme.subtitleText)}
            >
              Query date
            </span>

            {/* Instant React calendar: button trigger + in-DOM popover.
                No native showPicker() — the OS popup is slow/blank in the
                preview WebView, this renders immediately. */}
            <div ref={calendarWrapRef} className="relative shrink-0">
              <button
                type="button"
                data-testid="attendance-monitor-date"
                aria-label="Attendance query date"
                aria-haspopup="dialog"
                aria-expanded={calendarOpen}
                onClick={() => (calendarOpen ? setCalendarOpen(false) : openCalendar())}
                className={cn(
                  "inline-flex items-center gap-2 rounded-xl px-3 py-2 text-sm font-bold font-mono border cursor-pointer focus-visible:outline-none focus-visible:ring-2",
                  monitorTheme === 'light'
                    ? "bg-white border-slate-200 text-slate-900 hover:bg-slate-50"
                    : monitorTheme === 'emerald'
                    ? "bg-emerald-950/40 border-emerald-500/30 text-emerald-50 hover:bg-emerald-900/40"
                    : "bg-slate-800/80 border-slate-700 text-slate-100 hover:bg-slate-700/80"
                )}
              >
                {activeQueryDate}
                <CalendarDays size={16} className="pointer-events-none shrink-0 opacity-80" />
              </button>

              {calendarOpen && (
                <div
                  role="dialog"
                  aria-label="Choose attendance query date"
                  data-testid="attendance-monitor-calendar"
                  className={cn(
                    "absolute top-full left-0 mt-2 z-50 w-72 rounded-xl border shadow-sm p-3",
                    monitorTheme === 'light'
                      ? "bg-white border-slate-200 text-slate-900"
                      : monitorTheme === 'emerald'
                      ? "bg-emerald-950 border-emerald-500/40 text-emerald-50"
                      : "bg-slate-900 border-slate-700 text-slate-100"
                  )}
                >
                  {/* Month / year navigation + Today shortcut */}
                  <div className="flex items-center justify-between gap-1 mb-2">
                    <button
                      type="button"
                      aria-label="Previous month"
                      data-testid="attendance-monitor-calendar-prev"
                      onClick={() => shiftCalendarMonth(-1)}
                      className={cn(
                        "p-1.5 rounded-lg cursor-pointer transition-colors",
                        monitorTheme === 'light'
                          ? "hover:bg-slate-100 text-slate-700"
                          : monitorTheme === 'emerald'
                          ? "hover:bg-emerald-900/50 text-emerald-200"
                          : "hover:bg-slate-800 text-slate-300"
                      )}
                    >
                      <ChevronLeft size={18} className="pointer-events-none" />
                    </button>
                    <span className="text-sm font-black tracking-wide">{calendarMonthLabel}</span>
                    <button
                      type="button"
                      aria-label="Next month"
                      data-testid="attendance-monitor-calendar-next"
                      onClick={() => shiftCalendarMonth(1)}
                      className={cn(
                        "p-1.5 rounded-lg cursor-pointer transition-colors",
                        monitorTheme === 'light'
                          ? "hover:bg-slate-100 text-slate-700"
                          : monitorTheme === 'emerald'
                          ? "hover:bg-emerald-900/50 text-emerald-200"
                          : "hover:bg-slate-800 text-slate-300"
                      )}
                    >
                      <ChevronRight size={18} className="pointer-events-none" />
                    </button>
                  </div>

                  {/* Weekday header Sun–Sat */}
                  <div className="grid grid-cols-7 text-center text-[10px] font-black uppercase tracking-wider mb-1">
                    {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((d) => (
                      <span key={d} className={cn("py-1", theme.subtitleText)}>{d}</span>
                    ))}
                  </div>

                  {/* Day grid — clicking a day selects it instantly */}
                  <div className="grid grid-cols-7 gap-0.5">
                    {calendarCells.map(({ key, inMonth }) => {
                      const isSelected = key === activeQueryDate;
                      const isToday = key === eatTodayKey();
                      const hasRecords = recordDateSet.has(key);
                      return (
                        <button
                          key={key}
                          type="button"
                          data-testid={`attendance-monitor-calendar-day-${key}`}
                          aria-label={formatDisplayDate(key)}
                          aria-pressed={isSelected}
                          onClick={() => selectCalendarDate(key)}
                          className={cn(
                            "relative flex flex-col items-center justify-center rounded-lg py-1.5 text-xs font-bold cursor-pointer transition-colors",
                            isSelected
                              ? monitorTheme === 'light'
                                ? "bg-slate-900 text-white"
                                : monitorTheme === 'emerald'
                                ? "bg-emerald-500 text-white"
                                : "bg-indigo-600 text-white shadow-lg shadow-indigo-500/30"
                              : monitorTheme === 'light'
                              ? "hover:bg-slate-100 text-slate-800"
                              : monitorTheme === 'emerald'
                              ? "hover:bg-emerald-900/40 text-emerald-100"
                              : "hover:bg-slate-800 text-slate-200",
                            !inMonth && !isSelected && "opacity-35",
                            isToday && !isSelected && (monitorTheme === 'light' ? "ring-1 ring-slate-400" : "ring-1 ring-slate-500")
                          )}
                        >
                          {Number(key.slice(8, 10))}
                          {hasRecords && (
                            <span
                              aria-hidden="true"
                              className={cn(
                                "mt-0.5 h-1.5 w-1.5 rounded-full bg-emerald-500",
                                isSelected && "bg-white"
                              )}
                            />
                          )}
                        </button>
                      );
                    })}
                  </div>

                  {/* Today shortcut + record legend */}
                  <div className="flex items-center justify-between mt-3 pt-2 border-t border-current/10">
                    <button
                      type="button"
                      data-testid="attendance-monitor-calendar-today"
                      onClick={() => selectCalendarDate(eatTodayKey())}
                      className={cn(
                        "px-3 py-1.5 rounded-lg text-xs font-black cursor-pointer transition-colors",
                        monitorTheme === 'light'
                          ? "bg-slate-900 text-white hover:bg-slate-700"
                          : monitorTheme === 'emerald'
                          ? "bg-emerald-500 text-white hover:bg-emerald-400"
                          : "bg-indigo-600 text-white hover:bg-indigo-500"
                      )}
                    >
                      Today
                    </button>
                    <span className={cn("inline-flex items-center gap-1.5 text-[10px] font-semibold", theme.subtitleText)}>
                      <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                      Has records
                    </span>
                  </div>
                </div>
              )}
            </div>

            <span className={cn("text-xs font-semibold whitespace-nowrap", theme.subtitleText)}>
              {formatDisplayDate(activeQueryDate)}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 min-w-0">
            {recentDates.map((d) => (
              <button
                key={d}
                type="button"
                data-testid={`attendance-monitor-recent-${d}`}
                onClick={() => setQueryDate(d)}
                aria-pressed={d === activeQueryDate}
                className={cn(
                  "px-2.5 py-1.5 rounded-lg text-[11px] font-bold font-mono",
                  d === activeQueryDate
                    ? theme.toggleActive
                    : theme.toggleInactive
                )}
              >
                {d === eatTodayKey() ? `Today · ${d}` : d}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => setShowDiagnostics((v) => !v)}
            aria-expanded={showDiagnostics}
            className={cn(
              "inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-bold shrink-0",
              theme.toggleInactive
            )}
          >
            <Info size={14} />
            {showDiagnostics ? 'Hide diagnostics' : 'Show diagnostics'}
          </button>
        </div>

        {/* Staff / Learner attendance view toggle + active-date indicator */}
        <div className="flex flex-col sm:flex-row sm:items-center gap-3">
          <div
            role="group"
            aria-label="Attendance view"
            className={cn("inline-flex items-center gap-1.5 p-1.5 rounded-2xl w-fit", theme.toggleGroup)}
          >
            <button
              type="button"
              data-testid="attendance-monitor-view-staff"
              onClick={() => setMonitorView('staff')}
              aria-pressed={monitorView === 'staff'}
              className={cn(
                "inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-black uppercase tracking-widest",
                monitorView === 'staff' ? theme.toggleActive : theme.toggleInactive
              )}
            >
              <Users size={14} /> Staff attendance
            </button>
            <button
              type="button"
              data-testid="attendance-monitor-view-learners"
              onClick={() => setMonitorView('learners')}
              aria-pressed={monitorView === 'learners'}
              className={cn(
                "inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-black uppercase tracking-widest",
                monitorView === 'learners' ? theme.toggleActive : theme.toggleInactive
              )}
            >
              <GraduationCap size={14} /> Learner attendance
            </button>
          </div>

          <span
            data-testid="attendance-monitor-active-date"
            className={cn("text-xs font-semibold", theme.subtitleText)}
          >
            Viewing <strong className={theme.cardText}>{monitorView === 'learners' ? 'learner' : 'staff'} attendance</strong> for{' '}
            <strong className={theme.cardText}>{activeQueryDate}</strong>
            <span className="opacity-70"> ({formatDisplayDate(activeQueryDate)}, EAT)</span>
            {' • '}
            <strong className={theme.cardText}>{activeViewMatchedCount}</strong> matching record{activeViewMatchedCount === 1 ? '' : 's'}
          </span>
        </div>

        {showDiagnostics && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs font-semibold">
              <span className={theme.subtitleText}>
                Active query date: <strong className={theme.cardText}>{activeQueryDate}</strong>
                <span className="opacity-70"> (EAT, Africa/Nairobi)</span>
              </span>
              <span className={theme.subtitleText}>
                Staff records matched: <strong className={theme.cardText}>{snapshot.evidenceCount}</strong>
                <span className="opacity-70"> of {snapshot.directoryCount} teaching staff</span>
              </span>
              <span className={theme.subtitleText}>
                Not marked: <strong className={theme.cardText}>{notMarkedCount}</strong>
              </span>
              <span className={theme.subtitleText}>
                Late arrivals: <strong className={theme.cardText}>{lateCount}</strong>
              </span>
              <span className={theme.subtitleText}>
                Available dates with records: <strong className={theme.cardText}>{snapshot.availableDates.length}</strong>
              </span>
            </div>

            {activeRules && (
              <div
                data-testid="attendance-monitor-rules"
                className={cn("flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs font-semibold border-t pt-3", theme.tableBorder)}
              >
                <span className={cn("inline-flex items-center gap-1.5 font-black uppercase tracking-widest text-[10px]", theme.subtitleText)}>
                  <Clock size={14} /> Active staff rules (Settings → Security &amp; Auth)
                </span>
                <span className={theme.subtitleText}>
                  Expected arrival <strong className={theme.cardText}>{activeRules.expectedArrivalTime}</strong>
                  <span className="opacity-70"> (+{activeRules.lateThresholdMinutes} min late threshold)</span>
                </span>
                <span className={theme.subtitleText}>
                  Shift end <strong className={theme.cardText}>{activeRules.shiftEndTime}</strong>
                  <span className="opacity-70"> (early departure if out before {activeRules.earlyDepartureThresholdMinutes} min prior)</span>
                </span>
                <span className="inline-flex flex-wrap items-center gap-2">
                  <Link
                    to={`/staff/attendance?status=early-departure&date=${activeQueryDate}`}
                    data-testid="attendance-monitor-rules-register-link"
                    className={cn(
                      "inline-flex items-center gap-1 font-black uppercase tracking-wide text-[10px] underline underline-offset-2",
                      monitorTheme === 'light' ? "text-amber-700 hover:text-amber-800" : "text-amber-300 hover:text-amber-200"
                    )}
                  >
                    <ClipboardList size={12} /> Audit early departures in Staff Register
                  </Link>
                  <Link
                    to="/settings?tab=security#attendance-rules"
                    data-testid="attendance-monitor-rules-settings-link"
                    className={cn(
                      "inline-flex items-center gap-1 font-black uppercase tracking-wide text-[10px] underline underline-offset-2",
                      monitorTheme === 'light' ? "text-indigo-600 hover:text-indigo-700" : "text-indigo-300 hover:text-indigo-200"
                    )}
                  >
                    <Settings2 size={12} /> Configure Shift &amp; Attendance Rules
                  </Link>
                </span>
              </div>
            )}

            <div className="flex flex-wrap gap-1.5">
              {snapshot.staffSources.map((src) => (
                <span
                  key={src.label}
                  className={cn("px-2.5 py-1 rounded-full text-[11px] font-bold", theme.countBadgeBg, theme.countBadgeText)}
                >
                  {src.label}: {src.matched} matched / {src.total} total
                </span>
              ))}
            </div>

            <div className={cn("flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs font-semibold border-t pt-3", theme.tableBorder)}>
              <span className={cn("inline-flex items-center gap-1.5 font-black uppercase tracking-widest text-[10px]", theme.subtitleText)}>
                <GraduationCap size={14} /> Learner roll-call (same date, separate bucket)
              </span>
              <span className={theme.subtitleText}>
                Present <strong className={theme.cardText}>{snapshot.learners.present}</strong>
              </span>
              <span className={theme.subtitleText}>
                Late <strong className={theme.cardText}>{snapshot.learners.late}</strong>
              </span>
              <span className={theme.subtitleText}>
                Absent <strong className={theme.cardText}>{snapshot.learners.absent}</strong>
              </span>
              <span className={theme.subtitleText}>
                Excused <strong className={theme.cardText}>{snapshot.learners.excused}</strong>
              </span>
              <span className={theme.subtitleText}>
                Marked learners <strong className={theme.cardText}>{snapshot.learners.marked}</strong>
                <span className="opacity-70"> · {snapshot.learners.registers} register record(s)</span>
              </span>
            </div>

            {snapshot.learners.sources.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {snapshot.learners.sources.map((src) => (
                  <span
                    key={src.label}
                    className={cn("px-2.5 py-1 rounded-full text-[11px] font-bold", theme.countBadgeBg, theme.countBadgeText)}
                  >
                    {src.label}: {src.matched} matched / {src.total} total
                  </span>
                ))}
              </div>
            )}

            {!hasAnyEvidence && (
              <p className={cn("text-xs font-semibold flex items-start gap-1.5", theme.subtitleText)}>
                <Info size={14} className="mt-0.5 shrink-0" />
                <span>
                  No attendance records found for {activeQueryDate} in any source above. Records may be stored under a
                  different date — pick a recent date chip (or use the date picker) to view that bucket. Counts above
                  (PRESENT / DEPARTED / EARLY DEPARTURE) are computed directly from the matched records.
                </span>
              </p>
            )}

            {syncNote && (
              <p className={cn("text-xs font-semibold", theme.subtitleText)} data-testid="attendance-monitor-sync-note">
                {syncNote}
              </p>
            )}
          </div>
        )}
      </div>

      {/* Search Bar */}
      <div className={cn(
        "border rounded-2xl p-4 shadow-sm flex flex-col sm:flex-row items-center gap-4",
        theme.searchBg,
        theme.searchBorder
      )}>
        <div className="relative w-full sm:w-96">
          <Search className={cn(
            "absolute left-3 top-1/2 -translate-y-1/2",
            monitorTheme === 'light' ? 'text-slate-400' : monitorTheme === 'emerald' ? 'text-emerald-300/60' : 'text-slate-400'
          )} size={18} />
          <Input
            type="text"
            placeholder="Search teacher..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className={cn(
              "pl-10 pr-4 py-2.5 rounded-xl text-sm font-medium focus-visible:ring-2",
              monitorTheme === 'light' 
                ? "bg-white border-slate-200" 
                : monitorTheme === 'emerald'
                ? "bg-emerald-950/40 border-emerald-500/30"
                : "bg-slate-800/80 border-slate-700 text-slate-100 placeholder:text-slate-500",
              monitorTheme === 'emerald' && "focus-visible:ring-emerald-400/50 focus-visible:border-emerald-400/50"
            )}
          />
        </div>

        <div className="flex items-center gap-3 w-full sm:w-auto justify-end">
          <span className={cn("text-xs font-bold", theme.subtitleText)}>
            Showing <strong className={theme.cardText}>{filteredRecords.length}</strong> of <strong className={theme.cardText}>{records.length}</strong> teachers
          </span>
          {searchQuery && (
            <Button 
              variant="ghost" 
              size="sm" 
              onClick={() => setSearchQuery('')}
              className={cn(
                "text-xs hover:bg-transparent",
                monitorTheme === 'light' ? "text-indigo-600 hover:text-indigo-700" : 
                monitorTheme === 'emerald' ? "text-emerald-300 hover:text-emerald-200" :
                "text-emerald-400 hover:text-emerald-300"
              )}
            >
              Clear filter
            </Button>
          )}
        </div>
      </div>

      {/* Learner attendance view (separate bucket — staff counts above are
          computed only from staff check-in records) */}
      {monitorView === 'learners' && (
        <div
          data-testid="attendance-monitor-learners"
          className={cn(
            "rounded-2xl shadow-sm overflow-hidden",
            theme.tableContainerBg,
            theme.tableContainerBorder
          )}
        >
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className={cn("border-b", theme.tableHeadBg, theme.tableBorder)}>
                  <th className={cn("py-4 px-6 font-black text-[11px] uppercase tracking-widest whitespace-nowrap", theme.tableHeadText)}>Learner attendance</th>
                  <th className={cn("py-4 px-6 font-black text-[11px] uppercase tracking-widest whitespace-nowrap", theme.tableHeadText)}>Present</th>
                  <th className={cn("py-4 px-6 font-black text-[11px] uppercase tracking-widest whitespace-nowrap", theme.tableHeadText)}>Late</th>
                  <th className={cn("py-4 px-6 font-black text-[11px] uppercase tracking-widest whitespace-nowrap", theme.tableHeadText)}>Absent</th>
                  <th className={cn("py-4 px-6 font-black text-[11px] uppercase tracking-widest whitespace-nowrap", theme.tableHeadText)}>Excused</th>
                  <th className={cn("py-4 px-6 font-black text-[11px] uppercase tracking-widest whitespace-nowrap", theme.tableHeadText)}>Marked learners</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td className={cn("py-4 px-6 text-xs font-semibold whitespace-nowrap", theme.tableSubText)}>
                    Roll-call for {activeQueryDate}
                  </td>
                  <td className={cn("py-4 px-6 font-black text-lg", theme.valueText.present)}>{snapshot.learners.present}</td>
                  <td className={cn("py-4 px-6 font-black text-lg", theme.valueText.earlyDeparture)}>{snapshot.learners.late}</td>
                  <td className={cn("py-4 px-6 font-black text-lg", theme.valueText.absent)}>{snapshot.learners.absent}</td>
                  <td className={cn("py-4 px-6 font-black text-lg", theme.tableRowText)}>{snapshot.learners.excused}</td>
                  <td className={cn("py-4 px-6 font-black text-lg", theme.tableRowText)}>
                    {snapshot.learners.marked}
                    <span className={cn("block text-[11px] font-semibold", theme.tableSubText)}>
                      {snapshot.learners.registers} register record(s)
                    </span>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
          {snapshot.learners.marked === 0 && (
            <p className={cn("px-6 py-4 text-xs font-semibold border-t", theme.tableBorder, theme.subtitleText)}>
              No learner roll-call records found for {activeQueryDate}. Pick a recent date chip above to view a date that has records.
            </p>
          )}
        </div>
      )}

      {/* Table Section */}
      <div className={cn(
        "rounded-2xl shadow-sm overflow-hidden",
        theme.tableContainerBg,
        theme.tableContainerBorder
      )}>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className={cn("border-b", theme.tableHeadBg, theme.tableBorder)}>
                <th className={cn("py-4 px-6 font-black text-[11px] uppercase tracking-widest whitespace-nowrap", theme.tableHeadText)}>Teacher Name</th>
                <th className={cn("py-4 px-6 font-black text-[11px] uppercase tracking-widest", theme.tableHeadText)}>Date</th>
                <th className={cn("py-4 px-6 font-black text-[11px] uppercase tracking-widest", theme.tableHeadText)}>Arrival</th>
                <th className={cn("py-4 px-6 font-black text-[11px] uppercase tracking-widest", theme.tableHeadText)}>Departure</th>
                <th className={cn("py-4 px-6 font-black text-[11px] uppercase tracking-widest", theme.tableHeadText)}>Status</th>
                <th className={cn("py-4 px-6 font-black text-[11px] uppercase tracking-widest", theme.tableHeadText)}>Early Departure Reason</th>
              </tr>
            </thead>
            <tbody className={cn("divide-y", theme.tableBorder)}>
              {records.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-16 text-center">
                    <div className="flex flex-col items-center justify-center space-y-3">
                      <div className={cn(
                        "w-14 h-14 rounded-2xl flex items-center justify-center",
                        theme.emptyIconBg
                      )}>
                        <Users size={26} />
                      </div>
                      <p className={cn("text-base font-bold", theme.emptyText)}>No teaching staff registered yet</p>
                      <p className={cn("text-xs max-w-sm", theme.emptySubText)}>
                        Add teaching staff through the Staff Directory or Staff Access Master to see them here.
                      </p>
                    </div>
                  </td>
                </tr>
              ) : !hasAnyEvidence && !searchQuery ? (
                <tr>
                  <td colSpan={6} className="py-16 text-center">
                    <div className="flex flex-col items-center justify-center space-y-3">
                      <div className={cn(
                        "w-14 h-14 rounded-2xl flex items-center justify-center",
                        theme.emptyIconBg
                      )}>
                        <Calendar size={26} />
                      </div>
                      <p className={cn("text-base font-bold", theme.emptyText)}>
                        No attendance records for {formatDisplayDate(activeQueryDate)}
                      </p>
                      <p className={cn("text-xs max-w-md", theme.emptySubText)}>
                        No staff check-ins or learner roll-call records were found for {activeQueryDate} in any
                        attendance source. Use the date picker or a recent-date chip above to view a date that has
                        records, or press Refresh to re-read local data and run a sync check.
                      </p>
                      {snapshot.availableDates.length > 0 && (
                        <p className={cn("text-xs font-semibold", theme.emptySubText)}>
                          Dates with records: {snapshot.availableDates.slice(0, 5).join(', ')}
                          {snapshot.availableDates.length > 5 ? ` (+${snapshot.availableDates.length - 5} more)` : ''}
                        </p>
                      )}
                    </div>
                  </td>
                </tr>
              ) : filteredRecords.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-16 text-center">
                    <div className="flex flex-col items-center justify-center space-y-3">
                      <div className={cn(
                        "w-14 h-14 rounded-2xl flex items-center justify-center",
                        theme.emptyIconBg
                      )}>
                        <Search size={26} />
                      </div>
                      <p className={cn("text-base font-bold", theme.emptyText)}>No matching teachers found</p>
                      <p className={cn("text-xs max-w-sm", theme.emptySubText)}>
                        Try adjusting your search query.
                      </p>
                    </div>
                  </td>
                </tr>
              ) : (
                filteredRecords.map((record) => (
                  <tr 
                    key={record.id} 
                    className={cn("transition-colors duration-300", theme.tableRowHover)}
                  >
                    <td className="py-4 px-6">
                      <div className="flex items-center gap-3">
                        <div className={cn(
                          "w-9 h-9 rounded-xl flex items-center justify-center font-black text-xs shrink-0 shadow-md whitespace-nowrap",
                          monitorTheme === 'light'
                            ? "bg-gradient-to-br from-indigo-500 to-indigo-700 text-white"
                            : monitorTheme === 'emerald'
                            ? "bg-gradient-to-br from-emerald-500 to-teal-600 text-white"
                            : "bg-gradient-to-br from-indigo-500 to-indigo-700 text-white"
                        )}>
                          {getInitials(record.teacherName)}
                        </div>
                        <div className="min-w-0">
                          <div className={cn("font-bold group-hover:text-emerald-400 transition-colors whitespace-nowrap", theme.tableRowText)}>
                            {record.teacherName}
                          </div>
                          <div className={cn("text-xs font-medium whitespace-nowrap", theme.tableSubText)}>
                            {record.department}
                          </div>
                        </div>
                      </div>
                    </td>
                    <td className={cn("py-4 px-6 font-mono text-xs whitespace-nowrap", theme.tableSubText)}>
                      {record.date}
                    </td>
                    <td className={cn("py-4 px-6 font-mono text-xs whitespace-nowrap", theme.tableRowText)}>
                      {record.arrival}
                      {record.isLate && (
                        <span
                          data-testid={`attendance-monitor-late-${record.id}`}
                          className={cn(
                            "ml-2 inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-black uppercase tracking-wide",
                            monitorTheme === 'light'
                              ? "bg-amber-50 text-amber-700 border border-amber-200"
                              : monitorTheme === 'emerald'
                              ? "bg-amber-500/20 text-amber-300 border border-amber-400/30"
                              : "bg-amber-500/10 text-amber-400 border border-amber-500/20"
                          )}
                        >
                          Late
                        </span>
                      )}
                    </td>
                    <td className={cn("py-4 px-6 font-mono text-xs whitespace-nowrap", theme.tableRowText)}>
                      {record.departure}
                    </td>
                    <td className="py-4 px-6 whitespace-nowrap">
                      {statusBadge(record.status)}
                    </td>
                    <td className={cn("py-4 px-6 text-xs italic whitespace-nowrap", theme.tableSubText)}>
                      {record.earlyDepartureReason ? (
                        <span
                          data-testid={`attendance-monitor-early-reason-${record.id}`}
                          className={cn(
                            "inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full not-italic font-bold text-[11px]",
                            monitorTheme === 'light'
                              ? "bg-amber-50 text-amber-700 border border-amber-200"
                              : monitorTheme === 'emerald'
                              ? "bg-amber-500/20 text-amber-200 border border-amber-400/30"
                              : "bg-amber-500/10 text-amber-300 border border-amber-500/25"
                          )}
                        >
                          <AlertTriangle size={11} className="shrink-0" />
                          {record.earlyDepartureReason}
                        </span>
                      ) : (
                        <span className="not-italic opacity-60">-</span>
                      )}
                      {record.sources && record.sources.length > 0 && (
                        <span className="block not-italic text-[10px] font-semibold opacity-70 mt-0.5">
                          via {record.sources.join(', ')}
                        </span>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {/* Footer */}
        <div className={cn(
          "border-t px-6 py-4 flex flex-col sm:flex-row items-center justify-between text-xs font-medium gap-2",
          monitorTheme === 'light' ? "border-slate-200 bg-slate-50" : 
          monitorTheme === 'emerald' ? "border-emerald-500/20 bg-emerald-950/40" :
          "border-slate-800 bg-slate-950/60",
          theme.footerText
        )}>
          <div className="flex items-center gap-2">
            <Activity size={14} className={
              monitorTheme === 'light' ? "text-emerald-600" : 
              monitorTheme === 'emerald' ? "text-emerald-400" : "text-emerald-400"
            } />
            <span>Updates instantly when records change — use Refresh to sync</span>
          </div>
          <div>
            <span className={cn("font-bold", theme.cardText)}>{totalActiveTeachers}</span> registered teaching staff
            <span className="mx-1.5 opacity-60">•</span>
            {activeQueryDate}
          </div>
        </div>
      </div>
    </div>
  );
}
