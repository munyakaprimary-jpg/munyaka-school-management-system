import { useState, useEffect, useCallback, useMemo } from 'react';
import { useAuth } from '@/context/AuthContext';
import { AttendanceStatus, StudentAttendance } from '@/types/attendance';
import { isWithinGeofence } from '@/lib/geofence';
import { showSuccess, showError } from '@/utils/toast';
import { PreRegisteredStaff } from '@/types/staff-access';
import { startOfWeek, addDays, format, isAfter } from 'date-fns';
import { lsSet, lsRead, addPendingSyncItem } from '@/utils/storage';
import { getStaffMaster, initializeStaffMaster } from '@/services/staffMasterService';
import { eatTodayKey, eatDateKey, formatTimeDisplay } from '@/utils/dateKeys';
import { saveStaffCheckIn } from '@/services/granularFirestoreSync';
import { checkInKey as buildCheckInKey } from '@/utils/firestoreKeys';

const PERSONAL_STORAGE_PREFIX = 'munyaka_staff_attendance_';
const MASTER_REGISTER_PREFIX = 'munyaka_master_staff_register_';

export interface StaffAttendanceRecord {
  staffId: string;
  staffName: string;
  /** Alias of staffName used by some pages. */
  name?: string;
  role: string;
  morning?: { status: AttendanceStatus; time: string; verifiedLat?: number; verifiedLng?: number };
  afternoon?: { status: AttendanceStatus; time: string; verifiedLat?: number; verifiedLng?: number };
  date: string;
  /** Standalone Early Departure evidence (independent of the afternoon session). */
  isEarlyDeparture?: boolean;
  departureStatus?: 'early_departure' | string;
  earlyDepartureReason?: string;
  earlyDepartureTime?: string;
  /** Flat clock-out aliases stamped with the early-departure timestamp. */
  departureTime?: string;
  checkOutTime?: string;
  updatedAt?: string;
}

export interface WeeklyTrendItem {
  day: string;
  rate: number;
  isFuture: boolean;
}

export const useStaffAttendance = (currentLocation: { lat: number; lng: number } | null) => {
  const { user } = useAuth();
  const [personalRecords, setPersonalRecords] = useState<Record<string, StudentAttendance>>({});
  const [masterRegister, setMasterRegister] = useState<Record<string, StaffAttendanceRecord>>({});
  const [weeklyTrend, setWeeklyTrend] = useState<WeeklyTrendItem[]>([]);
  const [loading, setLoading] = useState(false);

  const today = new Date();
  // Canonical EAT (Africa/Nairobi) date key — the same key the unified
  // attendance snapshot (Attendance Monitor + Staff Attendance Register)
  // queries, so a personal check-in lands in today's live register
  // instead of a device-local-timezone bucket.
  const todayStr = eatTodayKey(today);
  const personalKey = `${PERSONAL_STORAGE_PREFIX}${user?.id || 'guest'}`;
  const masterKey = `${MASTER_REGISTER_PREFIX}${todayStr}`;

  // 1. Fetch Personal Attendance History
  const fetchPersonalAttendance = useCallback(() => {
    const saved = lsRead<unknown>(personalKey, null);
    if (saved && typeof saved === 'object') {
      try {
        setPersonalRecords(saved as Record<string, StudentAttendance>);
      } catch (e) {
        console.error('Error parsing personal staff attendance:', e);
      }
    }
  }, [personalKey]);

  // 2. Fetch Master Register for All Staff & Calculate Trends
  const fetchMasterData = useCallback(() => {
    // A. Fetch Today's Master Register
    const savedMaster = lsRead<Record<string, StaffAttendanceRecord>>(masterKey, {});
    let currentMaster: Record<string, StaffAttendanceRecord> = savedMaster;

    // Dynamic Fetch: Populate register from staffMasterService (single source of truth)
    initializeStaffMaster();
    const staffLedger = getStaffMaster();
    const totalActiveStaff = staffLedger.length;

    staffLedger.forEach(staff => {
      if (!currentMaster[staff.id]) {
        currentMaster[staff.id] = {
          staffId: staff.id,
          staffName: staff.name || '',
          name: staff.name || '',
          role: (staff.systemRole || '').replace('_', ' '),
          date: todayStr,
        };
      }
    });

    setMasterRegister(currentMaster);

    // B. Calculate Weekly Trend (Mon-Fri)
    const mon = startOfWeek(today, { weekStartsOn: 1 });
    const trend: WeeklyTrendItem[] = [];
    const dayNames = ["Mon", "Tue", "Wed", "Thu", "Fri"];

    for (let i = 0; i < 5; i++) {
      const dayDate = addDays(mon, i);
      const dayKey = eatDateKey(dayDate);
      const isFuture = isAfter(dayDate, today) && dayKey !== todayStr;
      
      let rate = 0;
      if (!isFuture) {
        const history = lsRead<Record<string, StaffAttendanceRecord>>(
          `${MASTER_REGISTER_PREFIX}${dayKey}`,
          {}
        );
        if (history && totalActiveStaff > 0 && Object.keys(history).length > 0) {
          try {
            const presentCount = Object.values(history).filter(
              s => s.morning?.status === 'present' || s.afternoon?.status === 'present'
            ).length;
            rate = Math.round((presentCount / totalActiveStaff) * 100);
          } catch (e) {
            rate = 0;
          }
        } else if (dayKey === todayStr && totalActiveStaff > 0) {
           // Use current state for today
           const presentCount = Object.values(currentMaster).filter(
             s => s.morning?.status === 'present' || s.afternoon?.status === 'present'
           ).length;
           rate = Math.round((presentCount / totalActiveStaff) * 100);
        }
      }

      trend.push({
        day: dayNames[i],
        rate: isFuture ? 0 : rate,
        isFuture
      });
    }

    setWeeklyTrend(trend);
  }, [masterKey, todayStr, today]);

  useEffect(() => {
    fetchPersonalAttendance();
    fetchMasterData();
  }, [fetchPersonalAttendance, fetchMasterData]);

  const selfMarkAttendance = async (
    session: 'morning' | 'afternoon',
    status: AttendanceStatus = 'present',
    date: string = todayStr
  ): Promise<boolean> => {
    if (!user) {
      showError('Please log in to mark attendance.');
      return false;
    }

    if (currentLocation && !isWithinGeofence(currentLocation.lat, currentLocation.lng)) {
      showError('Geofence Error: You must be within school grounds to mark attendance.');
      return false;
    }

    setLoading(true);
    const currentTimeStr = formatTimeDisplay(new Date().toISOString());

    const updatedPersonal: Record<string, StudentAttendance> = {
      ...personalRecords,
      [date]: {
        ...personalRecords[date],
        [session]: { status, time: currentTimeStr }
      }
    };
    setPersonalRecords(updatedPersonal);
        lsSet(personalKey, updatedPersonal);
    
        addPendingSyncItem({
          id: `ATT-${user.id}-${date}-${session}-${Date.now()}`,
          type: 'attendance',
          action: 'create',
          payload: {
            staffId: user.id,
            staffName: user.name,
            session,
            status,
            time: currentTimeStr,
            date,
          },
        });
    
        const currentMaster = { ...masterRegister };
    const staffRecord = currentMaster[user.id] || {
      staffId: user.id,
      staffName: user.name,
      name: user.name,
      role: user.role,
      date,
    };

    if (session === 'morning') {
      staffRecord.morning = { status, time: currentTimeStr };
    } else {
      staffRecord.afternoon = { status, time: currentTimeStr };
    }

    currentMaster[user.id] = staffRecord;
    setMasterRegister(currentMaster);
    lsSet(masterKey, currentMaster);

    // Mirror into the granular check-in store (localStorage mirror +
    // Firestore schools/{schoolId}/checkins/{date}_{staffSlug}) so the
    // unified snapshot — and therefore both the Staff Attendance
    // Register and the Attendance Monitor — sees this check-in
    // immediately, and remote devices receive it via the governed
    // centralized pull.
    try {
      // Single slug rule (firestoreKeys.normalizeStaffSlug via
      // checkInKey) — the local mirror key and the Firestore doc id
      // are derived from the same helper so they can never diverge.
      const checkInKey = `munyaka_checkin_${buildCheckInKey(date, user.name || user.id || 'staff')}`;
      const existingCheckIn = lsRead<Record<string, any>>(checkInKey, {});
      const mergedCheckIn = {
        ...existingCheckIn,
        date,
        staffId: user.id,
        staffName: user.name,
        checkInTime: session === 'morning' ? currentTimeStr : existingCheckIn.checkInTime || '',
        checkOutTime: session === 'afternoon' ? currentTimeStr : existingCheckIn.checkOutTime || '',
        updatedAt: new Date().toISOString(),
      };
      lsSet(checkInKey, mergedCheckIn);
      saveStaffCheckIn({
        date,
        staffId: user.id,
        staffName: user.name || '',
        checkInTime: mergedCheckIn.checkInTime,
        checkOutTime: mergedCheckIn.checkOutTime || undefined,
      }).catch(() => {
        // Offline: the local mirror + pending-sync outbox above still
        // feed the unified snapshot; the granular queue retries later.
      });
    } catch {
      // Mirror is best-effort — master register + personal history above
      // already feed the unified snapshot.
    }

    showSuccess(`Successfully Recorded at ${currentTimeStr}`);
    setLoading(false);
    fetchMasterData(); // Trigger trend refresh
    return true;
  };

  /**
   * Record a standalone Early Departure — independent of the Afternoon
   * Departure card, so it stays usable even after the afternoon session
   * is already checked out / locked. Stamps the departure timestamp,
   * `isEarlyDeparture: true`, `departureStatus: 'early_departure'` and
   * the reason onto today's daily attendance record in every store the
   * unified snapshot reads (personal history, master register, granular
   * check-in mirror + Firestore, pending-sync outbox), with `updatedAt`
   * stamped and the record marked dirty for delta sync. The lsSet writes
   * broadcast `munyaka:data-changed`, so the Staff Attendance Register
   * and Attendance Monitor counts/rows update immediately.
   */
  const recordEarlyDeparture = async (reason: string): Promise<boolean> => {
    if (!user) {
      showError('Please log in to record an early departure.');
      return false;
    }

    const trimmedReason = String(reason || '').trim();
    if (!trimmedReason) {
      showError('Please enter a reason for early departure.');
      return false;
    }

    if (currentLocation && !isWithinGeofence(currentLocation.lat, currentLocation.lng)) {
      showError('Geofence Error: You must be within school grounds to record an early departure.');
      return false;
    }

    setLoading(true);
    const date = todayStr;
    const nowIso = new Date().toISOString();
    const currentTimeStr = formatTimeDisplay(nowIso);

    // 1. Personal check-in history — top-level early-departure fields on
    //    today's record (read by the unified snapshot's personal-history
    //    source) plus the afternoon session flagged early.
    const updatedPersonal: Record<string, StudentAttendance> = {
      ...personalRecords,
      [date]: {
        ...personalRecords[date],
        afternoon: {
          ...(personalRecords[date]?.afternoon || { status: 'early_departure' as AttendanceStatus, time: currentTimeStr }),
          status: 'early_departure',
          time: currentTimeStr,
          isEarlyDeparture: true,
          departureStatus: 'early_departure',
          earlyDepartureReason: trimmedReason,
        },
        isEarlyDeparture: true,
        departureStatus: 'early_departure',
        earlyDepartureReason: trimmedReason,
        earlyDepartureTime: currentTimeStr,
        departureTime: currentTimeStr,
        checkOutTime: currentTimeStr,
        updatedAt: nowIso,
      },
    };
    setPersonalRecords(updatedPersonal);
    lsSet(personalKey, updatedPersonal);

    // 2. Pending-sync outbox (dirty marker for delta sync) — carries the
    //    early-departure flags + reason so offline flushes preserve them.
    addPendingSyncItem({
      id: `ATT-${user.id}-${date}-early_departure-${Date.now()}`,
      type: 'attendance',
      action: 'create',
      payload: {
        staffId: user.id,
        staffName: user.name,
        session: 'afternoon',
        status: 'early_departure',
        time: currentTimeStr,
        date,
        isEarlyDeparture: true,
        departureStatus: 'early_departure',
        earlyDepartureReason: trimmedReason,
        earlyDepartureTime: currentTimeStr,
        departureTime: currentTimeStr,
        checkOutTime: currentTimeStr,
        updatedAt: nowIso,
      },
    });

    // 3. Master staff register for today — same flags on the staff row.
    const currentMaster = { ...masterRegister };
    const staffRecord = currentMaster[user.id] || {
      staffId: user.id,
      staffName: user.name,
      name: user.name,
      role: user.role,
      date,
    };
    staffRecord.afternoon = {
      status: 'early_departure',
      time: currentTimeStr,
    };
    staffRecord.isEarlyDeparture = true;
    staffRecord.departureStatus = 'early_departure';
    staffRecord.earlyDepartureReason = trimmedReason;
    staffRecord.earlyDepartureTime = currentTimeStr;
    staffRecord.departureTime = currentTimeStr;
    staffRecord.checkOutTime = currentTimeStr;
    staffRecord.updatedAt = nowIso;
    currentMaster[user.id] = staffRecord;
    setMasterRegister(currentMaster);
    lsSet(masterKey, currentMaster);

    // 4. Granular check-in mirror + Firestore checkins document — the
    //    live source both the Register and Monitor subscribe to.
    try {
      // Single slug rule (firestoreKeys.normalizeStaffSlug via
      // checkInKey) — same derivation as the clock-in/out mirror above.
      const checkInKey = `munyaka_checkin_${buildCheckInKey(date, user.name || user.id || 'staff')}`;
      const existingCheckIn = lsRead<Record<string, any>>(checkInKey, {});
      const mergedCheckIn = {
        ...existingCheckIn,
        date,
        staffId: user.id,
        staffName: user.name,
        checkInTime: existingCheckIn.checkInTime || '',
        checkOutTime: currentTimeStr,
        departureTime: currentTimeStr,
        isEarlyDeparture: true,
        departureStatus: 'early_departure',
        earlyDepartureReason: trimmedReason,
        earlyDepartureTime: currentTimeStr,
        updatedAt: nowIso,
      };
      lsSet(checkInKey, mergedCheckIn);
      saveStaffCheckIn({
        date,
        staffId: user.id,
        staffName: user.name || '',
        checkInTime: mergedCheckIn.checkInTime,
        checkOutTime: mergedCheckIn.checkOutTime || undefined,
        departureTime: currentTimeStr,
        isEarlyDeparture: true,
        departureStatus: 'early_departure',
        earlyDepartureReason: trimmedReason,
        earlyDepartureTime: currentTimeStr,
      }).catch(() => {
        // Offline: the local mirror + pending-sync outbox above still
        // feed the unified snapshot; the granular queue retries later.
      });
    } catch {
      // Mirror is best-effort — personal history + master register above
      // already feed the unified snapshot.
    }

    showSuccess(`Early departure recorded at ${currentTimeStr}`);
    setLoading(false);
    fetchMasterData(); // Trigger trend refresh
    return true;
  };

  const adminMarkStaff = (
    staffId: string,
    session: 'morning' | 'afternoon',
    status: AttendanceStatus
  ) => {
    const currentTimeStr = formatTimeDisplay(new Date().toISOString());
    const currentMaster = { ...masterRegister };

    if (currentMaster[staffId]) {
      if (session === 'morning') {
        currentMaster[staffId].morning = { status, time: currentTimeStr };
      } else {
        currentMaster[staffId].afternoon = { status, time: currentTimeStr };
      }
      setMasterRegister(currentMaster);
      lsSet(masterKey, currentMaster);

      // Mirror the admin mark into the granular check-in store +
      // Firestore (same path as a self check-in) so the mark reaches
      // every device instead of living only in this device's master
      // register. Local-first: the master register write above already
      // fed the unified snapshot; the granular write is best-effort
      // with offline-queue retry inside saveStaffCheckIn.
      try {
        const record = currentMaster[staffId];
        const staffName = record.staffName || record.name || staffId;
        const checkInKey = `munyaka_checkin_${buildCheckInKey(todayStr, staffName)}`;
        const existingCheckIn = lsRead<Record<string, any>>(checkInKey, {});
        const isEarly = status === 'early_departure';
        const mergedCheckIn = {
          ...existingCheckIn,
          date: todayStr,
          staffId,
          staffName,
          checkInTime:
            session === 'morning' ? currentTimeStr : existingCheckIn.checkInTime || '',
          checkOutTime:
            session === 'afternoon' ? currentTimeStr : existingCheckIn.checkOutTime || '',
          ...(isEarly
            ? {
                departureTime: currentTimeStr,
                isEarlyDeparture: true,
                departureStatus: 'early_departure',
                earlyDepartureTime: currentTimeStr,
              }
            : {}),
          updatedAt: new Date().toISOString(),
        };
        lsSet(checkInKey, mergedCheckIn);
        saveStaffCheckIn({
          date: todayStr,
          staffId,
          staffName,
          checkInTime: mergedCheckIn.checkInTime,
          checkOutTime: mergedCheckIn.checkOutTime || undefined,
          status,
          ...(isEarly
            ? {
                departureTime: currentTimeStr,
                isEarlyDeparture: true,
                departureStatus: 'early_departure',
                earlyDepartureTime: currentTimeStr,
              }
            : {}),
        }).catch(() => {
          // Offline: local mirror + granular queue retry later.
        });
      } catch {
        // Mirror is best-effort — master register above already fed
        // the unified snapshot on this device.
      }

      showSuccess(`Updated attendance for ${currentMaster[staffId].staffName}`);
      fetchMasterData(); // Trigger trend refresh
    }
  };

  return {
    personalRecords,
    masterRegister,
    weeklyTrend,
    loading,
    selfMarkAttendance,
    recordEarlyDeparture,
    adminMarkStaff,
    fetchPersonalAttendance,
    fetchMasterRegister: fetchMasterData,
  };
};