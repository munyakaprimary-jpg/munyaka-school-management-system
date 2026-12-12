import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { UserCheck, Clock, AlertTriangle, UserX, MapPin, Search, Download, Loader2, CalendarDays, RefreshCw, ChevronLeft, ChevronRight, Check, X, Activity, Settings2, ArrowUpRight } from 'lucide-react';
import { Link, useSearchParams } from 'react-router-dom';
import { useGeolocation } from '@/hooks/useGeolocation';
import BackButton from '@/components/ui/BackButton';
import { cn } from "@/lib/utils";
import { useFileDownload } from '@/utils/fileDownloader';
import { showError, showSuccess } from '@/utils/toast';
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
import { lsSet } from '@/utils/storage';
import { isWithinGeofence } from '@/lib/geofence';

const MASTER_REGISTER_PREFIX = 'munyaka_master_staff_register_';

const statusBadgeClass = (status: MonitorStatus): string => {
  switch (status) {
    case 'Present':
      return 'bg-emerald-50 text-emerald-700';
    case 'Departed':
      return 'bg-blue-50 text-blue-700';
    case 'Early Departure':
      return 'bg-amber-50 text-amber-700';
    case 'Absent':
      return 'bg-rose-50 text-rose-700';
    default:
      return 'bg-slate-100 text-slate-500';
  }
};

const csvEscape = (value: unknown): string =>
  `"${String(value ?? '').replace(/"/g, '""')}"`;

/**
 * Staff Attendance Register — unified with the Attendance Monitor.
 *
 * Both pages now read the SAME merged real-time staff check-in store via
 * `buildAttendanceMonitorSnapshot` (master register + personal check-in
 * history + teacher/staff check-in arrays + granular check-ins + live
 * Firestore `checkins` onSnapshot + unified `munyaka_staff_attendance` +
 * `munyaka_checkins` mirrors + pending-sync outbox + central DB), with
 * dates normalized to canonical YYYY-MM-DD keys in Africa/Nairobi (EAT)
 * and check-ins matched to the staff directory by id / tscNumber /
 * staffId / email / case-insensitive fullName. PRESENT / DEPARTED /
 * EARLY DEPARTURE are derived from `settings.attendanceRules`, exactly
 * as in the Attendance Monitor — so marking a staff member here (or a
 * remote Firestore check-in arriving) updates both views immediately,
 * with no page reload.
 */
const StaffAttendancePage = () => {
  const { location, isLoading: geoLoading } = useGeolocation();
  const attendanceExport = useFileDownload();

  const [searchTerm, setSearchTerm] = useState("");
  // Deep-link params from the Attendance Monitor quick links:
  //   ?status=early-departure  → open filtered to early departures
  //   ?date=YYYY-MM-DD         → open on that register bucket
  const [searchParams] = useSearchParams();
  const initialStatusFilter = (() => {
    const s = (searchParams.get('status') || '').trim().toLowerCase();
    return s === 'early-departure' || s === 'early_departure' || s === 'early departure'
      ? 'Early Departure'
      : 'All';
  })();
  const [statusFilter, setStatusFilter] = useState<string>(initialStatusFilter);
  // Canonical EAT date key; defaults to today in Africa/Nairobi.
  const [queryDate, setQueryDate] = useState<string>(() => {
    const paramDate = searchParams.get('date');
    return (paramDate && normalizeDateKey(paramDate)) || eatTodayKey();
  });
  const queryDateRef = useRef(queryDate);
  queryDateRef.current = queryDate;

  // Store version: bumped (debounced 500ms) only when the underlying
  // attendance store explicitly emits an update — same contract as the
  // Attendance Monitor. No polling interval.
  const [dataVersion, setDataVersion] = useState(0);
  const [firestoreCheckIns, setFirestoreCheckIns] = useState<ExtraCheckIn[]>([]);
  const [syncState, setSyncState] = useState<'live' | 'syncing' | 'offline'>('live');
  const [lastSyncAt, setLastSyncAt] = useState<string>('');
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [syncNote, setSyncNote] = useState<string>('');

  // Instant React calendar popover (same pattern as the Attendance
  // Monitor — the native date picker popup is slow/blank in the WebView).
  const [calendarOpen, setCalendarOpen] = useState(false);
  const [calendarMonth, setCalendarMonth] = useState<string>(() => eatTodayKey().slice(0, 7));
  const calendarWrapRef = useRef<HTMLDivElement>(null);

  /**
   * Memoized unified snapshot: date normalization, record filtering,
   * staff matching and PRESENT / DEPARTED / EARLY DEPARTURE counts all
   * run inside buildAttendanceMonitorSnapshot, invoked ONLY when
   * [queryDate, dataVersion, firestoreCheckIns] change. Search typing
   * and calendar open/close reuse the cached snapshot.
   */
  const snapshot: MonitorSnapshot = useMemo(() => {
    initializeStaffMaster();
    return buildAttendanceMonitorSnapshot(queryDate, firestoreCheckIns, undefined, {
      includeAllStaff: true,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [queryDate, dataVersion, firestoreCheckIns]);

  const rows = snapshot.rows;
  const presentCount = snapshot.presentCount;
  const departedCount = snapshot.departedCount;
  const earlyDepartureCount = snapshot.earlyDepartureCount;
  // NOT CHECKED IN = directory staff with no check-in evidence for the
  // date (Not Marked + explicitly Absent) — decrements as soon as any
  // matched check-in lands from any source.
  const notCheckedInCount = snapshot.notMarkedCount + snapshot.absentCount;
  const activeQueryDate = snapshot.queryDate;
  const isToday = activeQueryDate === eatTodayKey();

  useEffect(() => {
    setLastSyncAt(formatTimeDisplay(snapshot.computedAt));
  }, [snapshot]);

  // Live Firestore check-in subscription (best-effort; local sources
  // still drive the register when offline or signed out). New cloud
  // evidence flows in as state, which re-runs the memoized snapshot.
  useEffect(() => {
    let unsubscribe: (() => void) | undefined;
    try {
      unsubscribe = subscribeStaffCheckIns((items) => {
        setFirestoreCheckIns(items as ExtraCheckIn[]);
        setSyncState(
          typeof navigator !== 'undefined' && !navigator.onLine ? 'offline' : 'live',
        );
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

  // Same-tab writes (check-in page, admin marking here) fire
  // `munyaka:data-changed` via lsSet; other tabs fire `storage`.
  // Settings saves (attendance rules) also count. Bursts are coalesced
  // with a 500ms debounce — never on a timer loop.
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

  // Refresh: re-read local state, flush the universal queue, pull newer
  // cloud records via REST, then rebuild once more so cloud-only
  // records appear immediately (same flow as the Attendance Monitor).
  const handleRefresh = useCallback(async () => {
    if (isRefreshing) return;
    setIsRefreshing(true);
    setSyncState('syncing');
    setSyncNote('Re-reading local attendance…');
    try {
      setDataVersion((v) => v + 1);
      if (typeof navigator !== 'undefined' && navigator.onLine) {
        setSyncNote('Sync check: flushing queue & pulling cloud records…');
        try {
          await flushUniversalQueue();
        } catch {}
        try {
          await pullCloudUpdatesViaRest({ force: true });
        } catch {}
        setDataVersion((v) => v + 1);
        setSyncState('live');
        setSyncNote('Sync check complete — showing latest local + cloud records.');
      } else {
        setSyncState('offline');
        setSyncNote('Offline — showing latest local records.');
      }
    } finally {
      setIsRefreshing(false);
    }
  }, [isRefreshing]);

  // ── Instant React calendar popover ──────────────────────────────────────
  const recordDateSet = useMemo(() => new Set(snapshot.availableDates), [snapshot]);

  const openCalendar = useCallback(() => {
    setCalendarMonth((normalizeDateKey(queryDateRef.current) ?? eatTodayKey()).slice(0, 7));
    setCalendarOpen(true);
  }, []);

  const selectCalendarDate = useCallback((dateKey: string) => {
    const next = normalizeDateKey(dateKey);
    if (next) setQueryDate(next);
    setCalendarOpen(false);
  }, []);

  useEffect(() => {
    if (!calendarOpen) return;
    const onPointerDown = (e: MouseEvent | TouchEvent) => {
      const wrap = calendarWrapRef.current;
      if (wrap && !wrap.contains(e.target as Node)) setCalendarOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setCalendarOpen(false);
        calendarWrapRef.current
          ?.querySelector<HTMLElement>('[data-testid="staff-register-date"]')
          ?.focus();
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

  const calendarCells = useMemo(() => {
    const m = calendarMonth.match(/^(\d{4})-(\d{2})$/);
    if (!m) return [];
    const year = Number(m[1]);
    const month = Number(m[2]);
    const firstOfMonth = `${year}-${String(month).padStart(2, '0')}-01`;
    const lead = new Date(Date.UTC(year, month - 1, 1)).getUTCDay();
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

  const recentDates = useMemo(() => {
    const dates = new Set<string>(snapshot.availableDates);
    dates.add(eatTodayKey());
    dates.add(addDaysToKey(eatTodayKey(), -1));
    dates.add(addDaysToKey(eatTodayKey(), -2));
    return Array.from(dates).sort((a, b) => b.localeCompare(a)).slice(0, 7);
  }, [snapshot]);

  // ── Admin marking (writes the master register; lsSet broadcasts so
  // both this page and the Attendance Monitor update immediately) ──────
  const markStaff = useCallback(
    (staffId: string, staffName: string, session: 'morning' | 'afternoon', status: 'present' | 'departed' | 'absent') => {
      if (location && !isWithinGeofence(location.lat, location.lng)) {
        showError('Geofence Error: You must be within school grounds to mark attendance.');
        return;
      }
      const dateKey = activeQueryDate;
      const masterKey = `${MASTER_REGISTER_PREFIX}${dateKey}`;
      let register: Record<string, any> = {};
      try {
        const raw = localStorage.getItem(masterKey);
        register = raw ? JSON.parse(raw) : {};
      } catch {
        register = {};
      }
      const existing = register[staffId] && typeof register[staffId] === 'object' ? register[staffId] : {};
      const time = formatTimeDisplay(new Date().toISOString());
      register[staffId] = {
        ...existing,
        staffId,
        staffName: existing.staffName || staffName,
        date: dateKey,
        [session]: { status, time },
      };
      // lsSet persists AND dispatches `munyaka:data-changed`, which this
      // page and the Attendance Monitor both listen to (500ms debounce).
      lsSet(masterKey, register);
      showSuccess(`Marked ${staffName} ${status} for ${dateKey}`);
    },
    [activeQueryDate, location],
  );

  const filteredRows = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return rows.filter((r) => {
      // Status filter (deep-linked ?status=early-departure from the
      // Attendance Monitor, or the status chips below).
      if (statusFilter !== 'All' && r.status !== statusFilter) return false;
      if (!q) return true;
      return (
        r.teacherName.toLowerCase().includes(q) ||
        r.department.toLowerCase().includes(q) ||
        r.status.toLowerCase().includes(q) ||
        (r.earlyDepartureReason || '').toLowerCase().includes(q)
      );
    });
  }, [rows, searchTerm, statusFilter]);

  // ====== UNIFIED DOWNLOAD HANDLER: CSV export (selected date) ======
  const handleExport = async () => {
    if (filteredRows.length === 0) {
      showError("No staff records available to export.");
      return;
    }

    const row1 = "MUNYAKA PRIMARY AND JUNIOR SCHOOL";
    const row2 = "P.O. BOX 5239-30100, ELDORET";
    const row3 = "MOTTO: KNOWLEDGE POWER";
    const row4 = `STAFF ATTENDANCE REGISTER - DATE: ${activeQueryDate} (${formatDisplayDate(activeQueryDate)})`;

    const headers = ["Staff Name", "Role", "Arrival", "Departure", "Status", "Late", "Early Departure Reason", "Sources"];

    const csvRows = filteredRows.map((r) => [
      csvEscape(r.teacherName),
      csvEscape(r.department),
      csvEscape(r.arrival),
      csvEscape(r.departure),
      csvEscape(r.status),
      csvEscape(r.isLate ? 'Yes' : 'No'),
      csvEscape(r.earlyDepartureReason || ''),
      csvEscape((r.sources || []).join('; ')),
    ]);

    const csvContent = [row1, row2, row3, row4, "", headers.join(","), ...csvRows.map((r) => r.join(","))].join("\n");

    await attendanceExport.download({
      filename: `staff_attendance_${activeQueryDate}.csv`,
      data: csvContent,
      mimeType: 'text/csv;charset=utf-8;',
      fileType: 'csv',
      pendingMessage: 'Downloading staff attendance register...',
      successMessage: 'Staff attendance downloaded successfully.',
      errorMessage: 'Download failed. Please check app permissions.',
    });
  };

  const syncPill = (
    <span
      data-testid="staff-register-sync-status"
      className={cn(
        "inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11px] font-bold border",
        syncState === 'live' && "bg-emerald-50 border-emerald-200 text-emerald-700",
        syncState === 'syncing' && "bg-amber-50 border-amber-200 text-amber-700",
        syncState === 'offline' && "bg-rose-50 border-rose-200 text-rose-700",
      )}
    >
      <span
        className={cn(
          "w-2 h-2 rounded-full",
          syncState === 'live' && "bg-emerald-500 animate-pulse",
          syncState === 'syncing' && "bg-amber-500 animate-pulse",
          syncState === 'offline' && "bg-rose-500",
        )}
      />
      {syncState === 'live' ? 'Live sync' : syncState === 'syncing' ? 'Syncing…' : 'Offline — local only'}
      {lastSyncAt && <span className="opacity-70 font-semibold">· {lastSyncAt}</span>}
    </span>
  );

  return (
    <div className="w-full max-w-full overflow-x-hidden px-4 py-3 space-y-8 animate-in fade-in slide-in-from-bottom-4 duration-500 pb-20">
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 action-bar flex-wrap">
        <div className="flex items-center gap-3 min-w-0">
          <BackButton parentPath="/" />
          <div className="min-w-0">
            <h1 className="text-3xl font-bold tracking-tight text-slate-900">Staff Attendance Register</h1>
            <p className="text-muted-foreground">Track staff attendance with geolocation and timestamps.</p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {syncPill}
          <Button
            variant="outline"
            onClick={handleRefresh}
            disabled={isRefreshing}
            className="rounded-xl border-slate-200 bg-white text-slate-700 font-bold gap-2 hover:bg-slate-50 shadow-sm transition-all active:scale-95 disabled:opacity-60"
          >
            {isRefreshing ? <Loader2 className="animate-spin" size={16} /> : <RefreshCw size={16} />}
            Refresh
          </Button>
          <Button
            variant="outline"
            onClick={handleExport}
            disabled={attendanceExport.isDownloading}
            className="rounded-xl border-slate-200 bg-white text-slate-700 font-bold gap-2 hover:bg-slate-50 shadow-sm transition-all active:scale-95 disabled:opacity-60"
          >
            {attendanceExport.isDownloading ? <Loader2 className="animate-spin" size={16} /> : <Download size={16} />}
            Export CSV
          </Button>
        </div>
      </div>

      {/* Location Status Card */}
      <Card className="border-none shadow-sm rounded-3xl bg-white p-6">
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div className="flex items-center gap-3 min-w-0">
            <div className="p-3 bg-indigo-50 text-indigo-600 rounded-2xl shrink-0">
              <MapPin size={24} />
            </div>
            <div className="min-w-0">
              <h3 className="font-bold text-slate-900">Current Location Status</h3>
              <p className="text-sm text-slate-500">Geofence verification required for attendance marking</p>
            </div>
          </div>
          <div className="text-right shrink-0">
            {geoLoading ? (
              <Badge className="bg-amber-50 text-amber-700 border-none">
                <Loader2 className="animate-spin mr-1" size={14} /> Detecting...
              </Badge>
            ) : location ? (
              <Badge className="bg-emerald-50 text-emerald-700 border-none">
                <UserCheck size={14} className="mr-1" /> Within School Geofence
              </Badge>
            ) : (
              <Badge className="bg-amber-50 text-amber-700 border-none">
                <AlertTriangle size={14} className="mr-1" /> Location Not Available
              </Badge>
            )}
          </div>
        </div>
      </Card>

      {/* Date selector + live sync diagnostics */}
      <Card className="border-none shadow-sm rounded-3xl bg-white p-5">
        <div className="flex flex-col lg:flex-row lg:items-center gap-3">
          <div className="flex items-center gap-2 min-w-0 flex-wrap">
            <CalendarDays size={18} className="text-slate-400 pointer-events-none shrink-0" />
            <span className="text-xs font-black uppercase tracking-widest whitespace-nowrap text-slate-500">
              Register date
            </span>

            <div ref={calendarWrapRef} className="relative shrink-0">
              <button
                type="button"
                data-testid="staff-register-date"
                aria-label="Staff attendance register date"
                aria-haspopup="dialog"
                aria-expanded={calendarOpen}
                onClick={() => (calendarOpen ? setCalendarOpen(false) : openCalendar())}
                className="inline-flex items-center gap-2 rounded-xl px-3 py-2 text-sm font-bold font-mono border border-slate-200 bg-white text-slate-900 hover:bg-slate-50 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
              >
                {activeQueryDate}
                <CalendarDays size={16} className="pointer-events-none shrink-0 opacity-80" />
              </button>

              {calendarOpen && (
                <div
                  role="dialog"
                  aria-label="Choose staff attendance register date"
                  data-testid="staff-register-calendar"
                  className="absolute top-full left-0 mt-2 z-50 w-72 rounded-xl border border-slate-200 bg-white text-slate-900 shadow-lg p-3"
                >
                  <div className="flex items-center justify-between gap-1 mb-2">
                    <button
                      type="button"
                      aria-label="Previous month"
                      data-testid="staff-register-calendar-prev"
                      onClick={() => shiftCalendarMonth(-1)}
                      className="p-1.5 rounded-lg cursor-pointer transition-colors hover:bg-slate-100 text-slate-600"
                    >
                      <ChevronLeft size={18} className="pointer-events-none" />
                    </button>
                    <span className="text-sm font-black tracking-wide">{calendarMonthLabel}</span>
                    <button
                      type="button"
                      aria-label="Next month"
                      data-testid="staff-register-calendar-next"
                      onClick={() => shiftCalendarMonth(1)}
                      className="p-1.5 rounded-lg cursor-pointer transition-colors hover:bg-slate-100 text-slate-600"
                    >
                      <ChevronRight size={18} className="pointer-events-none" />
                    </button>
                  </div>

                  <div className="grid grid-cols-7 text-center text-[10px] font-black uppercase tracking-wider mb-1 text-slate-400">
                    {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((d) => (
                      <span key={d} className="py-1">{d}</span>
                    ))}
                  </div>

                  <div className="grid grid-cols-7 gap-0.5">
                    {calendarCells.map(({ key, inMonth }) => {
                      const isSelected = key === activeQueryDate;
                      const isTodayKey = key === eatTodayKey();
                      const hasRecords = recordDateSet.has(key);
                      return (
                        <button
                          key={key}
                          type="button"
                          data-testid={`staff-register-calendar-day-${key}`}
                          aria-label={formatDisplayDate(key)}
                          aria-pressed={isSelected}
                          onClick={() => selectCalendarDate(key)}
                          className={cn(
                            "relative flex flex-col items-center justify-center rounded-lg py-1.5 text-xs font-bold cursor-pointer transition-colors",
                            isSelected
                              ? "bg-indigo-600 text-white shadow-md"
                              : "hover:bg-slate-100 text-slate-800",
                            !inMonth && !isSelected && "opacity-35",
                            isTodayKey && !isSelected && "ring-1 ring-slate-400",
                          )}
                        >
                          {Number(key.slice(8, 10))}
                          {hasRecords && (
                            <span
                              aria-hidden="true"
                              className={cn(
                                "mt-0.5 h-1.5 w-1.5 rounded-full bg-emerald-500",
                                isSelected && "bg-white",
                              )}
                            />
                          )}
                        </button>
                      );
                    })}
                  </div>

                  <div className="flex items-center justify-between mt-3 pt-2 border-t border-slate-100">
                    <button
                      type="button"
                      data-testid="staff-register-calendar-today"
                      onClick={() => selectCalendarDate(eatTodayKey())}
                      className="px-3 py-1.5 rounded-lg text-xs font-black cursor-pointer transition-colors bg-indigo-600 text-white hover:bg-indigo-500"
                    >
                      Today
                    </button>
                    <span className="inline-flex items-center gap-1.5 text-[10px] font-semibold text-slate-500">
                      <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                      Has records
                    </span>
                  </div>
                </div>
              )}
            </div>

            <span className="text-xs font-semibold whitespace-nowrap text-slate-500">
              {formatDisplayDate(activeQueryDate)}
              {isToday ? ' · Today (EAT)' : ' · EAT'}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 min-w-0">
            {recentDates.map((d) => (
              <button
                key={d}
                type="button"
                data-testid={`staff-register-recent-${d}`}
                onClick={() => setQueryDate(d)}
                aria-pressed={d === activeQueryDate}
                className={cn(
                  "px-2.5 py-1.5 rounded-lg text-[11px] font-bold font-mono cursor-pointer",
                  d === activeQueryDate
                    ? "bg-indigo-600 text-white shadow-md"
                    : "bg-slate-100 text-slate-600 hover:bg-slate-200",
                )}
              >
                {d === eatTodayKey() ? `Today · ${d}` : d}
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs font-semibold text-slate-500 mt-3 pt-3 border-t border-slate-100">
          <span>
            Viewing <strong className="text-slate-900">{activeQueryDate}</strong>
            <span className="opacity-70"> ({formatDisplayDate(activeQueryDate)}, Africa/Nairobi)</span>
          </span>
          <span>
            Matched check-ins: <strong className="text-slate-900">{snapshot.evidenceCount}</strong>
            <span className="opacity-70"> of {snapshot.directoryCount} staff</span>
          </span>
          <span>
            Late arrivals: <strong className="text-slate-900">{snapshot.lateCount}</strong>
          </span>
          {snapshot.attendanceRules && (
            <span>
              Rules: arrival <strong className="text-slate-900">{snapshot.attendanceRules.expectedArrivalTime}</strong>
              <span className="opacity-70"> (+{snapshot.attendanceRules.lateThresholdMinutes} min) · shift end </span>
              <strong className="text-slate-900">{snapshot.attendanceRules.shiftEndTime}</strong>
              <span className="opacity-70"> (early if out &gt;{snapshot.attendanceRules.earlyDepartureThresholdMinutes} min before)</span>
            </span>
          )}
          <span className="inline-flex flex-wrap items-center gap-2">
            <Link
              to={`/staff/attendance-monitor?date=${activeQueryDate}`}
              data-testid="staff-register-monitor-link"
              className="inline-flex items-center gap-1 font-black uppercase tracking-wide text-[10px] text-indigo-600 hover:text-indigo-700 underline underline-offset-2"
            >
              <Activity size={12} /> View in Attendance Monitor
            </Link>
            <Link
              to="/settings?tab=security#attendance-rules"
              data-testid="staff-register-rules-link"
              className="inline-flex items-center gap-1 font-black uppercase tracking-wide text-[10px] text-slate-500 hover:text-slate-700 underline underline-offset-2"
            >
              <Settings2 size={12} /> Shift &amp; Attendance Rules
            </Link>
          </span>
        </div>

        {syncNote && (
          <p className="text-xs font-semibold text-slate-500 mt-2" data-testid="staff-register-sync-note">
            {syncNote}
          </p>
        )}
      </Card>

      {/* Stats Cards — computed from the unified snapshot */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <Card className="border-none shadow-sm rounded-[2rem] bg-white p-6">
          <div className="flex items-center gap-4">
            <div className="p-3 bg-emerald-50 text-emerald-600 rounded-2xl">
              <UserCheck size={24} />
            </div>
            <div>
              <p className="text-[10px] font-black uppercase text-slate-400 tracking-widest">Present</p>
              <h3 data-testid="staff-register-present-count" className="text-2xl font-black text-slate-900 leading-none mt-1">{presentCount}</h3>
            </div>
          </div>
        </Card>
        <Card className="border-none shadow-sm rounded-[2rem] bg-white p-6">
          <div className="flex items-center gap-4">
            <div className="p-3 bg-blue-50 text-blue-600 rounded-2xl">
              <Clock size={24} />
            </div>
            <div>
              <p className="text-[10px] font-black uppercase text-slate-400 tracking-widest">Departed</p>
              <h3 data-testid="staff-register-departed-count" className="text-2xl font-black text-slate-900 leading-none mt-1">{departedCount}</h3>
            </div>
          </div>
        </Card>
        <Card className="border-none shadow-sm rounded-[2rem] bg-white p-6">
          <div className="flex items-center gap-4">
            <div className="p-3 bg-amber-50 text-amber-600 rounded-2xl">
              <AlertTriangle size={24} />
            </div>
            <div>
              <p className="text-[10px] font-black uppercase text-slate-400 tracking-widest">Early Departure</p>
              <h3 data-testid="staff-register-early-count" className="text-2xl font-black text-slate-900 leading-none mt-1">{earlyDepartureCount}</h3>
            </div>
          </div>
        </Card>
        <Card className="border-none shadow-sm rounded-[2rem] bg-white p-6">
          <div className="flex items-center gap-4">
            <div className="p-3 bg-rose-50 text-rose-600 rounded-2xl">
              <UserX size={24} />
            </div>
            <div>
              <p className="text-[10px] font-black uppercase text-slate-400 tracking-widest">Not Checked In</p>
              <h3 data-testid="staff-register-not-checked-in-count" className="text-2xl font-black text-slate-900 leading-none mt-1">{notCheckedInCount}</h3>
            </div>
          </div>
        </Card>
      </div>

      {/* Search & Filter */}
      <Card className="border-none shadow-sm rounded-[2rem] bg-white p-5">
        <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
          <div className="md:col-span-3 relative">
            <Search className="absolute left-4 top-1/2 -translate-y-1/2 text-slate-400" size={18} />
            <Input
              placeholder="Search staff by name, role, or early departure reason..."
              className="pl-11 h-12 rounded-2xl border-none bg-slate-50 font-medium"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
            />
          </div>
        </div>

        {/* Status filter chips — the Early Departure chip is the landing
            state for the Attendance Monitor's "View in Staff Register"
            quick link (?status=early-departure). */}
        <div className="flex flex-wrap items-center gap-2 mt-4" role="group" aria-label="Filter register by status">
          {(['All', 'Present', 'Departed', 'Early Departure', 'Absent', 'Not Marked'] as const).map((s) => {
            const count =
              s === 'All'
                ? rows.length
                : s === 'Present'
                ? presentCount
                : s === 'Departed'
                ? departedCount
                : s === 'Early Departure'
                ? earlyDepartureCount
                : s === 'Absent'
                ? snapshot.absentCount
                : snapshot.notMarkedCount;
            const isActive = statusFilter === s;
            return (
              <button
                key={s}
                type="button"
                data-testid={`staff-register-filter-${s.toLowerCase().replace(/\s+/g, '-')}`}
                aria-pressed={isActive}
                onClick={() => setStatusFilter(s)}
                className={cn(
                  "inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[11px] font-black uppercase tracking-wide transition-colors cursor-pointer",
                  isActive
                    ? s === 'Early Departure'
                      ? "bg-amber-500 text-white shadow-md"
                      : "bg-indigo-600 text-white shadow-md"
                    : s === 'Early Departure'
                    ? "bg-amber-50 text-amber-700 hover:bg-amber-100 border border-amber-200"
                    : "bg-slate-100 text-slate-600 hover:bg-slate-200",
                )}
              >
                {s === 'Early Departure' && <AlertTriangle size={12} />}
                {s}
                <span className={cn("px-1.5 py-0.5 rounded-full text-[10px] font-black", isActive ? "bg-white/25 text-white" : "bg-white text-slate-500 border border-slate-200")}>
                  {count}
                </span>
              </button>
            );
          })}
          {statusFilter === 'Early Departure' && (
            <span className="inline-flex items-center gap-1.5 text-[11px] font-bold text-amber-700">
              <AlertTriangle size={13} />
              Showing early departures for {activeQueryDate} — reasons from the standalone Early Departure card appear on each row and in Export CSV.
            </span>
          )}
        </div>
      </Card>

      {/* Staff Attendance Table — ONE unified scroll grid: <thead> and
          <tbody> live inside a single overflow-x-auto container so the
          header and every row column scroll horizontally in lockstep.
          NO column is sticky/frozen — STAFF DETAILS scrolls together with
          ARRIVAL, DEPARTURE, STATUS and MARK in complete unison. */}
      <Card className="border-none shadow-sm rounded-[2.5rem] bg-white dark:bg-slate-900 overflow-hidden min-w-0">
        <CardContent className="p-0 min-w-0">
          <div
            data-testid="staff-register-table-scroll"
            className="relative w-full min-w-0 overflow-x-auto custom-scrollbar"
            style={{ scrollbarWidth: 'thin', scrollbarColor: '#6366f1 #f1f5f9' }}
          >
            <table className="w-full min-w-[520px] border-collapse text-xs text-left">
              <thead className="text-slate-500 border-b bg-slate-50 dark:bg-slate-800">
                <tr>
                  <th className="px-2.5 py-2 text-[10px] font-semibold uppercase tracking-wider text-slate-400 whitespace-nowrap">Staff Details</th>
                  <th className="px-2.5 py-2 text-[10px] font-semibold uppercase tracking-wider text-slate-400 text-center border-l border-slate-100 dark:border-slate-700 whitespace-nowrap">Arrival</th>
                  <th className="px-2.5 py-2 text-[10px] font-semibold uppercase tracking-wider text-slate-400 text-center border-l border-slate-100 dark:border-slate-700 whitespace-nowrap">Departure</th>
                  <th className="px-2.5 py-2 text-[10px] font-semibold uppercase tracking-wider text-slate-400 text-center border-l border-slate-100 dark:border-slate-700 whitespace-nowrap">Status</th>
                  <th className="px-2.5 py-2 text-[10px] font-semibold uppercase tracking-wider text-slate-400 text-center border-l border-slate-100 dark:border-slate-700 whitespace-nowrap">Mark</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {filteredRows.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-2.5 py-8 text-center">
                      <p className="text-sm font-semibold text-slate-700 dark:text-slate-300">No staff found</p>
                      <p className="text-[11px] text-slate-400 mt-0.5">
                        {rows.length === 0
                          ? 'Add staff through the Staff Directory to see them here.'
                          : 'Try adjusting your search query.'}
                      </p>
                    </td>
                  </tr>
                ) : (
                  filteredRows.map((row) => (
                    <tr key={row.id} className="group hover:bg-slate-50/50 dark:hover:bg-slate-800/50 transition-colors">
                      <td className="px-2.5 py-1.5 whitespace-nowrap">
                        <p className="text-xs font-semibold leading-tight text-slate-900 dark:text-slate-100 truncate max-w-[180px]">{row.teacherName}</p>
                        <p className="text-[10px] leading-tight text-slate-500 truncate max-w-[180px]">
                          {row.department}
                          {row.sources.length > 0 && <span className="font-semibold"> · via {row.sources.join(', ')}</span>}
                        </p>
                      </td>

                      <td className="px-2.5 py-1.5 border-l border-slate-100 dark:border-slate-700 text-center whitespace-nowrap">
                        <span className="text-xs font-mono text-slate-700 dark:text-slate-300">{row.arrival}</span>
                        {row.isLate && (
                          <span
                            data-testid={`staff-register-late-${row.id}`}
                            className="ml-1.5 inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-semibold uppercase tracking-wide bg-amber-50 text-amber-700 border border-amber-200"
                          >
                            Late
                          </span>
                        )}
                      </td>

                      <td className="px-2.5 py-1.5 border-l border-slate-100 dark:border-slate-700 text-center whitespace-nowrap">
                        <span className="text-xs font-mono text-slate-700 dark:text-slate-300">{row.departure}</span>
                        {row.earlyDepartureReason && (
                          <span
                            data-testid={`staff-register-early-reason-${row.id}`}
                            title={`Early departure reason: ${row.earlyDepartureReason}`}
                            className="mt-1 inline-flex items-center gap-1 max-w-[180px] px-2 py-0.5 rounded-full text-[10px] leading-tight font-bold bg-amber-50 text-amber-700 border border-amber-200 truncate"
                          >
                            <AlertTriangle size={10} className="shrink-0" />
                            <span className="truncate">{row.earlyDepartureReason}</span>
                          </span>
                        )}
                      </td>

                      <td className="px-2.5 py-1.5 border-l border-slate-100 dark:border-slate-700 text-center whitespace-nowrap">
                        <Badge className={cn("rounded-md border-none font-semibold text-[11px] uppercase px-2 py-0.5", statusBadgeClass(row.status))}>
                          {row.status}
                        </Badge>
                        {row.status === 'Early Departure' && (
                          <Link
                            to={`/staff/attendance-monitor?date=${activeQueryDate}`}
                            data-testid={`staff-register-early-monitor-link-${row.id}`}
                            title="Open this date in the Attendance Monitor"
                            className="mt-1 inline-flex items-center gap-0.5 text-[10px] font-black uppercase tracking-wide text-amber-700 hover:text-amber-800 underline underline-offset-2"
                          >
                            Monitor <ArrowUpRight size={10} />
                          </Link>
                        )}
                      </td>

                      <td className="px-2.5 py-1.5 border-l border-slate-100 dark:border-slate-700 text-center whitespace-nowrap">
                        <div className="flex items-center justify-center gap-1">
                          <Button
                            size="sm"
                            variant="ghost"
                            data-testid={`staff-register-mark-present-${row.id}`}
                            onClick={() => markStaff(row.id, row.teacherName, 'morning', 'present')}
                            className="rounded-lg h-7 w-7 p-0 hover:bg-emerald-50 hover:text-emerald-600 text-slate-400"
                            title="Mark Present (check in)"
                            aria-label={`Mark ${row.teacherName} present`}
                          >
                            <Check size={14} />
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            data-testid={`staff-register-mark-departed-${row.id}`}
                            onClick={() => markStaff(row.id, row.teacherName, 'afternoon', 'departed')}
                            className="rounded-lg h-7 w-7 p-0 hover:bg-blue-50 hover:text-blue-600 text-slate-400"
                            title="Mark Departed (check out)"
                            aria-label={`Mark ${row.teacherName} departed`}
                          >
                            <Clock size={14} />
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            data-testid={`staff-register-mark-absent-${row.id}`}
                            onClick={() => markStaff(row.id, row.teacherName, 'morning', 'absent')}
                            className="rounded-lg h-7 w-7 p-0 hover:bg-rose-50 hover:text-rose-600 text-slate-400"
                            title="Mark Absent"
                            aria-label={`Mark ${row.teacherName} absent`}
                          >
                            <X size={14} />
                          </Button>
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>
    </div>
  );
};

export default StaffAttendancePage;
