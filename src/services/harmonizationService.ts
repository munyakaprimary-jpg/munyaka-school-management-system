import { CentralDataService } from '@/services/centralDataService';
import { findLearnerByIdentity, getLearnerAdmissionNo, getLearnerAssessmentNo } from '@/utils/learnerIdentity';
import { normalizeKey } from '@/utils/caseNormalize';
import { isTombstonedStaff } from '@/utils/staffTombstones';

export interface HarmonizationAuditItem {
  id: string;
  fileName: string;
  metadata: {
    senderName?: string;
    staffId: string;
    role?: string;
    departmentOrStream?: string;
    assignedClass?: string;
    assignedStream?: string;
    timestamp?: string;
    exportedAt?: string;
    packageType?: string;
    appVersion?: string;
  };
  header?: {
    teacherName: string;
    teacherId: string;
    assignedGrade: string;
    assignedStream: string;
    timestamp: string;
    exportVersion: string;
    deviceId: string;
  };
  attendanceCount: number;
  checkInCount: number;
  assessmentCount: number;
  inventoryCount: number;
  learnerCount: number;
  hasStreamMismatch?: boolean;
  streamMismatchReason?: string;
  rawPackage: any;
  status: 'pending' | 'harmonized' | 'error' | 'mismatch';
}

export interface HarmonizeResult {
  successCount: number;
  errors: string[];
  /** Records actually written per collection (after dedup + tombstone filtering). */
  mergedCounts: {
    learners: number;
    attendance: number;
    checkIns: number;
    marks: number;
  };
  /** Incoming records skipped because they are tombstoned (deleted). */
  tombstonedSkipped: number;
  /** Incoming records that matched an existing master record (upserted). */
  duplicatesMerged: number;
}

// ─── Tombstone helpers ──────────────────────────────────────────────────────

/** Canonical tombstone registry key (see utils/storage.ts). */
const TOMBSTONES_KEY = 'munyaka_deleted_tombstones_v1';

/** Read the local deleted-record registry (collection → canonical id → ts). */
function readTombstoneBuckets(): Map<string, Set<string>> {
  const buckets = new Map<string, Set<string>>();
  try {
    const raw = localStorage.getItem(TOMBSTONES_KEY) || localStorage.getItem('deletedTombstones');
    if (!raw) return buckets;
    const registry = JSON.parse(raw);
    if (!registry || typeof registry !== 'object' || Array.isArray(registry)) return buckets;
    for (const [collection, bucket] of Object.entries(registry)) {
      if (!bucket || typeof bucket !== 'object' || Array.isArray(bucket)) continue;
      const set = new Set<string>();
      for (const id of Object.keys(bucket as Record<string, any>)) {
        const cid = normalizeKey(id);
        if (cid) set.add(cid);
      }
      buckets.set(collection, set);
    }
  } catch {
    /* tombstones are best-effort here — merge still dedupes */
  }
  return buckets;
}

/** Identity candidates for a record (case-insensitive canonical ids). */
function recordIdentityCandidates(record: any): string[] {
  if (!record || typeof record !== 'object') return [];
  const fields = [
    'id', '_id', 'docId', 'learnerId', 'studentId', 'staffId', 'teacherId', 'userId',
    'admissionNo', 'admissionNumber', 'admNo', 'admNumber', 'assessmentNo', 'assessmentNumber',
    'upi', 'tscNumber', 'nationalId', 'email', 'accessCode',
  ];
  const out: string[] = [];
  for (const field of fields) {
    const cid = normalizeKey(record[field]);
    if (cid) out.push(cid);
  }
  return out;
}

/** True when any identity candidate is tombstoned in `collection`. */
function isTombstonedIn(collection: string, record: any, buckets: Map<string, Set<string>>): boolean {
  const ids = buckets.get(collection);
  if (!ids || ids.size === 0) return false;
  return recordIdentityCandidates(record).some((cid) => {
    if (ids.has(cid)) return true;
    if (cid.startsWith('learner-') && ids.has(cid.slice('learner-'.length))) return true;
    if (cid.includes('@') && ids.has(cid.split('@')[0])) return true;
    return false;
  });
}

/** Case-insensitive identity value for composite-key matching. */
function identityValue(record: any, fields: string[]): string {
  for (const field of fields) {
    const v = normalizeKey(record?.[field]);
    if (v) return v;
  }
  return '';
}

const LEARNER_IDENTITY_FIELDS = ['studentId', 'learnerId', 'studentAdmNo', 'admissionNo', 'admissionNumber', 'admNo', 'admNumber', 'assessmentNo', 'assessmentNumber', 'upi'];
const STAFF_IDENTITY_FIELDS = ['staffId', 'teacherId', 'userId', 'id', 'tscNumber', 'email', 'accessCode'];

/** Read a JSON array store (returns [] when absent/corrupt). */
function readArrayStore(key: string): any[] {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/** Write a JSON array store (best-effort; quota errors surface via caller). */
function writeArrayStore(key: string, value: any[]): void {
  localStorage.setItem(key, JSON.stringify(value));
}

export const harmonizationService = {
  /**
   * Parse uploaded JSON file(s) and extract metadata header and item counts for audit review.
   *
   * Validation: the file must be a JSON object carrying a recognizable
   * Munyaka package header (`header`, `metadata`, `packageType`,
   * `exportVersion`, or a `data` envelope). Bare arrays and arbitrary
   * JSON objects are rejected with a clear error instead of being
   * silently wrapped into a fake package with a random staff id.
   * Legacy flat packages (root-level attendance/marks/…) are still
   * accepted when they carry teacher identity fields.
   */
  async parseExportFile(file: File): Promise<HarmonizationAuditItem> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = (e) => {
        try {
          const content = e.target?.result as string;
          let jsonData: any;
          try {
            jsonData = JSON.parse(content);
          } catch {
            reject(new Error(`Failed to parse ${file.name}: not valid JSON.`));
            return;
          }

          if (!jsonData || typeof jsonData !== 'object' || Array.isArray(jsonData)) {
            reject(new Error(`Rejected ${file.name}: expected a Munyaka export package object, not a bare array/scalar.`));
            return;
          }

          const hasHeader = !!jsonData.header && typeof jsonData.header === 'object';
          const hasMetadata = !!jsonData.metadata && typeof jsonData.metadata === 'object';
          const hasPackageType = typeof jsonData.packageType === 'string' && jsonData.packageType.length > 0;
          const hasDataEnvelope = !!jsonData.data && typeof jsonData.data === 'object' && !Array.isArray(jsonData.data);
          const hasLegacyIdentity = !!(jsonData.teacherName || jsonData.staffId || jsonData.teacherId);

          if (!hasHeader && !hasMetadata && !hasPackageType && !hasDataEnvelope && !hasLegacyIdentity) {
            reject(
              new Error(
                `Rejected ${file.name}: missing Munyaka package header/metadata. ` +
                  'Please upload a file exported from the Teacher Offline Export dashboard or Master Sync Package.',
              ),
            );
            return;
          }

          // Normalize legacy flat packages into the { metadata, data } shape.
          if (!hasMetadata && !hasHeader) {
            jsonData = {
              metadata: {
                senderName: jsonData.teacherName || jsonData.name || file.name.replace(/\.[^/.]+$/, ''),
                staffId: jsonData.staffId || jsonData.teacherId || jsonData.id || 'UNKNOWN',
                role: jsonData.role || jsonData.category || 'staff',
                assignedClass: jsonData.grade || jsonData.assignedGrade || jsonData.class,
                assignedStream: jsonData.stream || jsonData.assignedStream,
                timestamp: jsonData.timestamp || jsonData.exportedAt || new Date().toISOString(),
                packageType: jsonData.packageType,
              },
              data: {
                attendance: jsonData.attendance || jsonData.attendanceRecords || [],
                checkIns: jsonData.checkIns || jsonData.teacherCheckInLogs || [],
                marks: jsonData.marks || jsonData.cbcAssessments || [],
                inventory: jsonData.inventory || jsonData.classInventory || jsonData.books || jsonData.loans || [],
                learners: jsonData.learners || [],
              },
              rawPayload: jsonData,
            };
          } else if (hasMetadata && !jsonData.data) {
            // Metadata exists but payload is scattered at the root.
            jsonData.data = {
              attendance: jsonData.attendance || jsonData.attendanceRecords || [],
              checkIns: jsonData.checkIns || jsonData.teacherCheckInLogs || [],
              marks: jsonData.marks || jsonData.cbcAssessments || [],
              inventory: jsonData.inventory || jsonData.classInventory || jsonData.books || jsonData.loans || [],
              learners: jsonData.learners || [],
            };
          }

          const metadata = jsonData.metadata || {
            senderName: jsonData.header?.teacherName,
            staffId: jsonData.header?.teacherId || 'UNKNOWN',
            role: 'teacher',
            assignedClass: jsonData.header?.assignedGrade,
            assignedStream: jsonData.header?.assignedStream,
            timestamp: jsonData.header?.timestamp,
            exportedAt: jsonData.header?.timestamp,
            packageType: jsonData.packageType,
            appVersion: jsonData.header?.exportVersion,
          };
          const assignedClass = metadata.assignedClass || metadata.departmentOrStream || jsonData.header?.assignedGrade || 'Grade 1';
          const assignedStream = metadata.assignedStream || metadata.departmentOrStream || jsonData.header?.assignedStream || 'Green';

          // Validate stream mismatch against authorized admin slots or system records
          let hasStreamMismatch = false;
          let streamMismatchReason = '';

          try {
            const authorizedSlotsRaw = localStorage.getItem('munyaka_teacher_slots') || localStorage.getItem('munyaka_class_assignments');
            if (authorizedSlotsRaw) {
              const slots = JSON.parse(authorizedSlotsRaw);
              if (Array.isArray(slots) && slots.length > 0) {
                const staffId = metadata.staffId;
                const match = slots.find((s: any) =>
                  normalizeKey(s.staffId || s.teacherId || s.id) === normalizeKey(staffId) ||
                  (metadata.senderName && normalizeKey(s.teacherName || s.name) === normalizeKey(metadata.senderName)),
                );
                if (match) {
                  const allowedClass = match.grade || match.class || match.assignedClass;
                  const allowedStream = match.stream || match.assignedStream;
                  if (allowedClass && normalizeKey(allowedClass) !== normalizeKey(assignedClass)) {
                    hasStreamMismatch = true;
                    streamMismatchReason = `Assigned class "${assignedClass}" differs from authorized slot "${allowedClass}".`;
                  } else if (allowedStream && normalizeKey(allowedStream) !== normalizeKey(assignedStream)) {
                    hasStreamMismatch = true;
                    streamMismatchReason = `Assigned stream "${assignedStream}" differs from authorized slot "${allowedStream}".`;
                  }
                }
              }
            }
          } catch {}

          const header = jsonData.header || {
            teacherName: metadata.senderName || metadata.staffId || 'Staff Member',
            teacherId: metadata.staffId || 'UNKNOWN',
            assignedGrade: assignedClass,
            assignedStream: assignedStream,
            timestamp: metadata.exportedAt || metadata.timestamp || new Date().toISOString(),
            exportVersion: metadata.appVersion || '1.0.0',
            deviceId: 'DEV-OFFLINE'
          };

          const data = jsonData.data || {};
          const auditItem: HarmonizationAuditItem = {
            id: 'audit-' + Math.random().toString(36).substring(2, 9),
            fileName: file.name,
            metadata,
            header,
            attendanceCount: Array.isArray(data.attendance) ? data.attendance.length : (Array.isArray(jsonData.attendanceRecords) ? jsonData.attendanceRecords.length : 0),
            checkInCount: Array.isArray(data.checkIns) ? data.checkIns.length : (Array.isArray(jsonData.teacherCheckInLogs) ? jsonData.teacherCheckInLogs.length : 0),
            assessmentCount: Array.isArray(data.marks) ? data.marks.length : (Array.isArray(jsonData.cbcAssessments) ? jsonData.cbcAssessments.length : 0),
            inventoryCount: Array.isArray(data.inventory) ? data.inventory.length : (Array.isArray(jsonData.classInventory) ? jsonData.classInventory.length : 0),
            learnerCount: Array.isArray(data.learners) ? data.learners.length : (Array.isArray(jsonData.learners) ? jsonData.learners.length : 0),
            hasStreamMismatch,
            streamMismatchReason,
            rawPackage: jsonData,
            status: hasStreamMismatch ? 'mismatch' : 'pending'
          };

          resolve(auditItem);
        } catch (err: any) {
          reject(new Error(`Failed to parse ${file.name}: ${err.message}`));
        }
      };
      reader.onerror = () => reject(new Error(`Failed to read file ${file.name}`));
      reader.readAsText(file);
    });
  },

  /**
   * Safely validate and route incoming records into the correct master database tables
   * ensuring stream isolation and no cross-stream mix-ups.
   *
   * Guarantees:
   *   • Tombstoned (deleted) records are never resurrected — checked
   *     against the local `deletedTombstones` registry (plus the legacy
   *     staff tombstones) before any write.
   *   • Records are deduplicated by canonical identity / composite key
   *     (case-insensitive): learners by admission/assessment number,
   *     attendance by learner + date, marks by learner + assessment,
   *     check-ins by staff + date + check-in time.
   *   • Attendance, check-ins, and marks route into their master
   *     collections (`munyaka_attendance_records`,
   *     `munyaka_staff_attendance`, `marked_student_submissions`).
   *   • Stream-mismatched packages are refused (counted as errors).
   */
  harmonizeAndMerge(items: HarmonizationAuditItem[]): HarmonizeResult {
    let successCount = 0;
    const errors: string[] = [];
    const mergedCounts = { learners: 0, attendance: 0, checkIns: 0, marks: 0 };
    let tombstonedSkipped = 0;
    let duplicatesMerged = 0;

    const tombstoneBuckets = readTombstoneBuckets();

    for (const item of items) {
      if (item.hasStreamMismatch && item.status !== 'harmonized') {
        errors.push(`File ${item.fileName} has unverified stream mismatch: ${item.streamMismatchReason}`);
        continue;
      }

      try {
        const raw = item.rawPackage;
        const data = raw.data || raw;
        const meta = item.metadata;
        const assignedClass = meta.assignedClass || item.header?.assignedGrade || 'Grade 1';
        const assignedStream = meta.assignedStream || item.header?.assignedStream || 'Green';

        // 1. Harmonize Learners / Roster
        // Deduplicate by Admission Number + Assessment / Birth Certificate Number.
        // Tombstoned learners are skipped so deleted records never resurrect.
        const learners = data.learners || raw.learners;
        if (Array.isArray(learners) && learners.length > 0) {
          const existingLearners = CentralDataService.getLearners();
          const mergedLearners = [...existingLearners];
          for (const incoming of learners) {
            if (!incoming || typeof incoming !== 'object') continue;
            if (isTombstonedIn('learners', incoming, tombstoneBuckets)) {
              tombstonedSkipped++;
              continue;
            }
            const incomingAdm = getLearnerAdmissionNo(incoming);
            const incomingAss = getLearnerAssessmentNo(incoming);
            const idx = findLearnerByIdentity(mergedLearners, incomingAdm, incomingAss);
            if (idx >= 0) {
              mergedLearners[idx] = { ...mergedLearners[idx], ...incoming, grade: assignedClass, stream: assignedStream };
              duplicatesMerged++;
            } else {
              mergedLearners.push({ ...incoming, grade: assignedClass, stream: assignedStream });
            }
            mergedCounts.learners++;
          }
          CentralDataService.saveLearners(mergedLearners);
        }

        // 2. Harmonize Attendance Records
        // Deduplicate by learner identity (admission/assessment number) + date (case-insensitive).
        const attendance = data.attendance || raw.attendanceRecords;
        if (Array.isArray(attendance) && attendance.length > 0) {
          const mergedAtt = [...readArrayStore('munyaka_attendance_records')];
          for (const att of attendance) {
            if (!att || typeof att !== 'object') continue;
            if (isTombstonedIn('attendance', att, tombstoneBuckets)) {
              tombstonedSkipped++;
              continue;
            }
            const attStudentId = identityValue(att, LEARNER_IDENTITY_FIELDS);
            const attDate = normalizeKey(att.date || att.attendanceDate || att.sessionDate);
            const idx = mergedAtt.findIndex((r: any) => {
              if (att.id && r.id && String(r.id) === String(att.id)) return true;
              const rStudentId = identityValue(r, LEARNER_IDENTITY_FIELDS);
              const rDate = normalizeKey(r.date || r.attendanceDate || r.sessionDate);
              return !!rStudentId && rStudentId === attStudentId && !!rDate && rDate === attDate;
            });
            if (idx >= 0) {
              mergedAtt[idx] = { ...mergedAtt[idx], ...att, assignedClass, assignedStream };
              duplicatesMerged++;
            } else {
              mergedAtt.push({ ...att, assignedClass, assignedStream });
            }
            mergedCounts.attendance++;
          }
          writeArrayStore('munyaka_attendance_records', mergedAtt);
        }

        // 3. Harmonize Staff Check-Ins
        // Deduplicate by staff identity + date + check-in time; tombstoned
        // staff (legacy staff tombstones) are never re-added.
        const checkIns = data.checkIns || raw.teacherCheckInLogs;
        if (Array.isArray(checkIns) && checkIns.length > 0) {
          const mergedCheckIns = [...readArrayStore('munyaka_staff_attendance')];
          for (const ci of checkIns) {
            if (!ci || typeof ci !== 'object') continue;
            if (isTombstonedIn('staff_attendance', ci, tombstoneBuckets) || isTombstonedStaff(ci)) {
              tombstonedSkipped++;
              continue;
            }
            const ciStaffId = identityValue(ci, STAFF_IDENTITY_FIELDS);
            const ciDate = normalizeKey(ci.date || ci.checkInDate || ci.attendanceDate);
            const ciTime = normalizeKey(ci.checkInTime || ci.timeIn || ci.timestamp);
            const idx = mergedCheckIns.findIndex((r: any) => {
              if (ci.id && r.id && String(r.id) === String(ci.id)) return true;
              const rStaffId = identityValue(r, STAFF_IDENTITY_FIELDS);
              const rDate = normalizeKey(r.date || r.checkInDate || r.attendanceDate);
              const rTime = normalizeKey(r.checkInTime || r.timeIn || r.timestamp);
              return !!rStaffId && rStaffId === ciStaffId && !!rDate && rDate === ciDate && (!ciTime || !rTime || rTime === ciTime);
            });
            if (idx >= 0) {
              mergedCheckIns[idx] = { ...mergedCheckIns[idx], ...ci, assignedClass, assignedStream };
              duplicatesMerged++;
            } else {
              mergedCheckIns.push({ ...ci, assignedClass, assignedStream });
            }
            mergedCounts.checkIns++;
          }
          writeArrayStore('munyaka_staff_attendance', mergedCheckIns);
        }

        // 4. Harmonize Marks / Assessments
        // Deduplicate by learner identity (admission/assessment number) + assessmentId (case-insensitive).
        const marks = data.marks || raw.cbcAssessments;
        if (Array.isArray(marks) && marks.length > 0) {
          const mergedMarks = [...readArrayStore('marked_student_submissions')];
          for (const m of marks) {
            if (!m || typeof m !== 'object') continue;
            if (isTombstonedIn('marks', m, tombstoneBuckets)) {
              tombstonedSkipped++;
              continue;
            }
            const mStudentId = identityValue(m, LEARNER_IDENTITY_FIELDS);
            const mAssessmentId = normalizeKey(m.assessmentId || m.examId || m.testId || m.subjectId || m.subject);
            const idx = mergedMarks.findIndex((r: any) => {
              if (m.id && r.id && String(r.id) === String(m.id)) return true;
              const rStudentId = identityValue(r, LEARNER_IDENTITY_FIELDS);
              const rAssessmentId = normalizeKey(r.assessmentId || r.examId || r.testId || r.subjectId || r.subject);
              return !!rStudentId && rStudentId === mStudentId && !!rAssessmentId && rAssessmentId === mAssessmentId;
            });
            if (idx >= 0) {
              mergedMarks[idx] = { ...mergedMarks[idx], ...m, assignedClass, assignedStream };
              duplicatesMerged++;
            } else {
              mergedMarks.push({ ...m, assignedClass, assignedStream });
            }
            mergedCounts.marks++;
          }
          writeArrayStore('marked_student_submissions', mergedMarks);
        }

        successCount++;
      } catch (err: any) {
        errors.push(`Failed to merge ${item.fileName}: ${err.message}`);
      }
    }

    return { successCount, errors, mergedCounts, tombstonedSkipped, duplicatesMerged };
  }
};
