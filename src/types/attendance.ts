export type AttendanceStatus = 'present' | 'absent' | 'late' | 'excused' | 'departed' | 'early_departure';

export interface AttendanceRecord {
  id?: string;
  student_id: string;
  date: string;
  status: AttendanceStatus;
  arrival_time?: string | null;
  departure_time?: string | null;
  notes?: string | null;
  verified_lat?: number | null;
  verified_lng?: number | null;
}

export interface AttendanceSession {
  status: AttendanceStatus;
  time: string;
  /** True when this session was recorded via the standalone Early Departure card. */
  isEarlyDeparture?: boolean;
  /** 'early_departure' for early-departure sessions (mirrors the flat record field). */
  departureStatus?: 'early_departure' | string;
  /** Reason captured on the standalone Early Departure card. */
  earlyDepartureReason?: string;
}

export interface StudentAttendance {
  morning?: AttendanceSession;
  afternoon?: AttendanceSession;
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