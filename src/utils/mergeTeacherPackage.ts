import { db } from "@/config/firebase";
import { doc, setDoc } from "firebase/firestore";
import { getActiveSchoolId, slugifyKey } from "@/services/granularFirestoreSync";

export interface TeacherExportPackage {
  packageType?: string;
  version?: string;
  exportedAt?: string;
  teacher?: {
    name?: string;
    staffId?: string;
    email?: string;
    role?: string;
  };
  metadata?: {
    senderName?: string;
    staffId?: string;
    departmentOrStream?: string;
    packageType?: string;
    assignedClass?: string;
    assignedStream?: string;
    exportDateFilter?: string;
    exportedAt?: string;
    appVersion?: string;
  };
  grade?: string;
  stream?: string;
  date?: string;
  attendanceRecords?: any[];
  marks?: any[];
  checkIns?: any[];
  [key: string]: any;
}

export interface MergeResult {
  success: boolean;
  message: string;
  grade: string;
  stream: string;
  attendanceCount: number;
  marksCount: number;
  checkInsCount: number;
}

export function validateTeacherPackage(json: any): { valid: boolean; error?: string; summary?: any } {
  if (!json || typeof json !== 'object') {
    return { valid: false, error: "Invalid JSON object format." };
  }

  const grade = json.grade || json.metadata?.assignedClass || json.assignedClass;
  const stream = json.stream || json.metadata?.assignedStream || json.assignedStream || "Blue";

  if (!grade) {
    return { valid: false, error: "Package missing required 'grade' or 'assignedClass' field." };
  }

  const attendanceCount = Array.isArray(json.attendanceRecords) ? json.attendanceRecords.length : 
                          Array.isArray(json.data?.attendance) ? json.data.attendance.length : 0;
  const marksCount = Array.isArray(json.marks) ? json.marks.length : 
                     Array.isArray(json.data?.marks) ? json.data.marks.length : 0;
  const checkInsCount = Array.isArray(json.checkIns) ? json.checkIns.length : 
                        Array.isArray(json.data?.checkIns) ? json.data.checkIns.length : 0;

  return {
    valid: true,
    summary: {
      teacherName: json.teacher?.name || json.metadata?.senderName || "Homeroom Teacher",
      staffId: json.teacher?.staffId || json.metadata?.staffId || "N/A",
      grade,
      stream,
      exportedAt: json.exportedAt || json.metadata?.exportedAt || new Date().toISOString(),
      attendanceCount,
      marksCount,
      checkInsCount
    }
  };
}

export async function mergeTeacherPackage(json: TeacherExportPackage): Promise<MergeResult> {
  const validation = validateTeacherPackage(json);
  if (!validation.valid) {
    throw new Error(validation.error || "Invalid package");
  }

  const summary = validation.summary;
  const schoolId = getActiveSchoolId();
  const grade = summary.grade;
  const stream = summary.stream;
  const date = json.date || json.metadata?.exportDateFilter || new Date().toISOString().split('T')[0];

  let attendanceCount = 0;
  let marksCount = 0;
  let checkInsCount = 0;

  // 1. Non-Destructive Merge: Attendance / Roll Call
  const rawAttendance = json.attendanceRecords || json.data?.attendance || json.records || [];
  if (Array.isArray(rawAttendance) && rawAttendance.length > 0) {
    const cacheKey = `roll_call_${date}_${grade}_${stream}`;
    const existingRollCall = JSON.parse(localStorage.getItem(cacheKey) || "[]");
    
    // Merge by learnerId / admissionNumber / admissionNo
    const mergedRollCall = [...existingRollCall];
    rawAttendance.forEach((incoming: any) => {
      const incId = String(incoming.learnerId || incoming.studentId || incoming.admissionNumber || incoming.admissionNo || "").trim();
      const idx = mergedRollCall.findIndex(r => 
        String(r.learnerId || r.studentId || r.admissionNumber || r.admissionNo || "").trim() === incId
      );
      if (idx >= 0) {
        mergedRollCall[idx] = { ...mergedRollCall[idx], ...incoming, updatedAt: new Date().toISOString() };
      } else {
        mergedRollCall.push(incoming);
      }
    });

    localStorage.setItem(cacheKey, JSON.stringify(mergedRollCall));

    // Also update global roll_call map
    const globalRollCall = JSON.parse(localStorage.getItem("roll_call") || "{}");
    globalRollCall[date] = mergedRollCall;
    localStorage.setItem("roll_call", JSON.stringify(globalRollCall));

    // Push to granular Firestore path
    const docKey = `${date}_${slugifyKey(grade)}_${slugifyKey(stream)}`;
    try {
      await setDoc(doc(db, "schools", schoolId, "attendance", docKey), {
        schoolId,
        date,
        grade,
        stream,
        records: mergedRollCall,
        mergedBy: summary.teacherName,
        mergedAt: new Date().toISOString()
      }, { merge: true });
    } catch (e) {}

    attendanceCount = mergedRollCall.length;
  }

  // 2. Non-Destructive Merge: CBC Marks
  const rawMarks = json.marks || json.data?.marks || json.assessmentMarks || [];
  if (Array.isArray(rawMarks) && rawMarks.length > 0) {
    const existingMarks = JSON.parse(localStorage.getItem("munyaka_marks") || "[]");
    const mergedMarks = [...existingMarks];

    rawMarks.forEach((incoming: any) => {
      const incAdm = String(incoming.admissionNumber || incoming.admission_number || incoming.learnerId || "").trim();
      const incSub = String(incoming.subject || incoming.learningArea || "").trim();
      const incTerm = String(incoming.term || "Term 1").trim();
      const incExam = String(incoming.exam || incoming.examId || "MidTerm").trim();

      const idx = mergedMarks.findIndex(m => 
        String(m.admissionNumber || m.admission_number || m.learnerId || "").trim() === incAdm &&
        String(m.subject || m.learningArea || "").trim() === incSub &&
        String(m.term || "Term 1").trim() === incTerm &&
        String(m.exam || m.examId || "MidTerm").trim() === incExam
      );

      if (idx >= 0) {
        mergedMarks[idx] = { ...mergedMarks[idx], ...incoming, updatedAt: new Date().toISOString() };
      } else {
        mergedMarks.push(incoming);
      }
    });

    localStorage.setItem("munyaka_marks", JSON.stringify(mergedMarks));

    // Push to granular Firestore marks path
    const term = json.term || "Term 1";
    const exam = json.exam || "MidTerm";
    const subject = json.subject || "General";
    const markDocKey = `${slugifyKey(term)}_${slugifyKey(exam)}_${slugifyKey(grade)}_${slugifyKey(stream)}_${slugifyKey(subject)}`;
    try {
      await setDoc(doc(db, "schools", schoolId, "marks", markDocKey), {
        schoolId,
        term,
        exam,
        grade,
        stream,
        subject,
        marksRecords: mergedMarks,
        mergedBy: summary.teacherName,
        mergedAt: new Date().toISOString()
      }, { merge: true });
    } catch (e) {}

    marksCount = rawMarks.length;
  }

  // 3. Non-Destructive Merge: Staff Check-ins
  const rawCheckIns = json.checkIns || json.data?.checkIn || [];
  if (Array.isArray(rawCheckIns) && rawCheckIns.length > 0) {
    const staffId = summary.staffId;
    const checkInKey = `${date}_${slugifyKey(staffId)}`;
    const checkInData = rawCheckIns[0];
    localStorage.setItem(`munyaka_checkin_${checkInKey}`, JSON.stringify(checkInData));

    try {
      await setDoc(doc(db, "schools", schoolId, "checkins", checkInKey), {
        schoolId,
        date,
        staffId,
        ...checkInData,
        mergedAt: new Date().toISOString()
      }, { merge: true });
    } catch (e) {}

    checkInsCount = rawCheckIns.length;
  }

  return {
    success: true,
    message: `Successfully merged package for ${grade} ${stream} (${summary.teacherName})`,
    grade,
    stream,
    attendanceCount,
    marksCount,
    checkInsCount
  };
}
