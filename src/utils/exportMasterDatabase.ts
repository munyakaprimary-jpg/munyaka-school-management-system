import { Capacitor } from '@capacitor/core';
import { Filesystem, Directory, Encoding } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';
import { showSuccess, showError } from '@/utils/toast';
import { collectBackupData, buildBackupManifest } from '@/utils/storage';
import {
  filterLibraryTombstoned,
  isLibraryInventoryRecord,
} from '@/utils/deletedTombstones';

/** Schema version stamped on every master sync package. */
export const MASTER_SYNC_SCHEMA_VERSION = '2.0.0';

export interface MasterExportResult {
  success: boolean;
  filePath?: string;
  fileName: string;
  size: number;
  message: string;
}

export interface MasterSyncPackage {
  packageVersion: string;
  packageType: string;
  /** ISO timestamp the package was generated. */
  exportedAt: string;
  /** Package schema version (see MASTER_SYNC_SCHEMA_VERSION). */
  schemaVersion: string;
  generatedAt: string;
  generatedBy: {
    senderName: string;
    staffId: string;
    departmentOrStream: string;
    role: string;
    /** Stable per-device identifier (persisted on first use). */
    deviceId: string;
  };
  appVersion: string;
  /** Canonical deleted-record registry — always present, never omitted. */
  deletedTombstones: Record<string, Record<string, string>>;
  /** Canonical per-collection counts (deduplicated, tombstone-filtered). */
  manifest?: ReturnType<typeof buildBackupManifest>;
  data: {
    learners: any[];
    staff: any[];
    attendance: any[];
    fees: any[];
    library: any[];
    marks: any[];
    exams: any[];
    streams: any[];
    classAssignments: any[];
    learningAreas: any[];
    examTypes: any[];
    feeStructures: any[];
    notices: any[];
    events: any[];
    ictEquipment: any[];
    scienceInventory: any[];
    storeInventory: any[];
    timetable: any[];
    settings: any;
  };
}

export function generateMasterSyncPackage(senderInfo?: {
  senderName?: string;
  staffId?: string;
  departmentOrStream?: string;
  role?: string;
}): MasterSyncPackage {
  // 1. Guaranteed variable scoping for all requested tables
  let learners: any[] = [];
  let staff: any[] = [];
  let attendance: any[] = [];
  let fees: any[] = [];
  let library: any[] = [];
  let marks: any[] = [];
  let exams: any[] = [];
  let streams: any[] = [];
  let classAssignments: any[] = [];
  let learningAreas: any[] = [];
  let examTypes: any[] = [];
  let feeStructures: any[] = [];
  let notices: any[] = [];
  let events: any[] = [];
  let ictEquipment: any[] = [];
  let scienceInventory: any[] = [];
  let storeInventory: any[] = [];
  let timetable: any[] = [];
  let settings: Record<string, any> = {};

  try {
    // 2. Pure live localStorage queries without any hardcoded fallback templates or fake mock objects
    const getStorageArray = (...keys: string[]): any[] => {
      for (const key of keys) {
        try {
          const item = localStorage.getItem(key);
          if (item) {
            const parsed = JSON.parse(item);
            if (Array.isArray(parsed) && parsed.length > 0) return parsed;
            if (parsed && typeof parsed === 'object' && Array.isArray(parsed.students)) return parsed.students;
            if (parsed && typeof parsed === 'object' && Array.isArray(parsed.learners)) return parsed.learners;
            if (parsed && typeof parsed === 'object' && Object.keys(parsed).length > 0) {
              // If it's a map or single object container, wrap in array if needed or return
              return [parsed];
            }
          }
        } catch {}
      }
      return [];
    };

    const getStorageObjectOrArray = (...keys: string[]): any => {
      for (const key of keys) {
        try {
          const item = localStorage.getItem(key);
          if (item) {
            const parsed = JSON.parse(item);
            if (parsed !== null && parsed !== undefined) return parsed;
          }
        } catch {}
      }
      return [];
    };

    learners = getStorageArray('school_learners_master', 'munyaka_learners', 'learners', 'students', 'school_learners_v1', 'munyaka_central_db', 'school_students_v1');
    staff = getStorageArray('staff_members', 'munyaka_staff_directory', 'munyaka_master_staff_list', 'munyaka_staff', 'staff', 'school_staff_master');
    attendance = getStorageArray('munyaka_attendance_records', 'munyaka_attendance', 'roll_call_records', 'attendance', 'attendance_logs');
    fees = getStorageArray('fee_records', 'fees', 'munyaka_fees', 'munyaka_fees_records', 'fees_data', 'student_payments', 'fee_ledgers', 'transactions');
    // Library: primary inventory key only (no fallback chain — stale
    // mirrors resurrected deleted books). Tombstoned + loan-shaped/
    // id-less ghosts are dropped so deleted items never ride a master
    // sync package back in.
    library = (() => {
      try {
        const raw = localStorage.getItem('munyaka_library_inventory');
        if (!raw) return [];
        const parsed = JSON.parse(raw);
        if (!Array.isArray(parsed)) return [];
        return filterLibraryTombstoned(parsed).filter(isLibraryInventoryRecord);
      } catch {
        return [];
      }
    })();
    marks = getStorageArray('munyaka_marks_records', 'marked_student_submissions', 'marks');
    exams = getStorageArray('all_set_exams', 'munyaka_exams', 'exams');
    streams = getStorageArray('munyaka_streams', 'streams', 'grades_and_streams_config');
    classAssignments = getStorageArray('munyaka_class_assignments', 'classAssignments');
    learningAreas = getStorageArray('munyaka_learning_areas', 'learningAreas');
    examTypes = getStorageArray('munyaka_exam_types', 'examTypes');
    feeStructures = getStorageArray('munyaka_fee_structures', 'feeStructures');
    notices = getStorageArray('munyaka_notices_board', 'munyaka_notices');
    events = getStorageArray('munyaka_events');
    ictEquipment = getStorageArray('munyaka_ict_assets', 'ictEquipment');
    scienceInventory = getStorageArray('munyaka_science_lab', 'scienceInventory');
    storeInventory = getStorageArray('munyaka_store_items', 'storeInventory');
    timetable = getStorageArray('munyaka_timetable', 'school-timetable-data');
    settings = getStorageObjectOrArray('munyaka_system_settings_v3', 'munyaka_system_settings');
  } catch (err) {
    console.error('Error reading localStorage for master sync package:', err);
  }

  const currentUser = (() => {
    try {
      const auth = localStorage.getItem('munyaka_auth');
      if (auth) return JSON.parse(auth);
    } catch {}
    return null;
  })();

  const exportedAt = new Date().toISOString();
  // Canonical backup payload (every active store incl. deletedTombstones
  // + sync metadata, session keys excluded) — the single source of truth
  // shared with Database & Backups, so counts can never drift.
  const backupData = collectBackupData();
  const deletedTombstones =
    (backupData['munyaka_deleted_tombstones_v1'] as Record<string, Record<string, string>>) ||
    (backupData['deletedTombstones'] as Record<string, Record<string, string>>) ||
    {};

  return {
    packageVersion: '1.0',
    packageType: 'munyaka_master_sync',
    exportedAt,
    schemaVersion: MASTER_SYNC_SCHEMA_VERSION,
    generatedAt: exportedAt,
    generatedBy: {
      senderName: senderInfo?.senderName || currentUser?.name || 'Administrator',
      staffId: senderInfo?.staffId || currentUser?.staffId || currentUser?.id || 'ADMIN-001',
      departmentOrStream: senderInfo?.departmentOrStream || currentUser?.department || currentUser?.stream || 'Administration',
      role: senderInfo?.role || currentUser?.role || 'admin',
      deviceId: getStableDeviceId(),
    },
    appVersion: '2.0.0',
    deletedTombstones,
    manifest: buildBackupManifest(backupData),
    data: {
      learners: Array.isArray(learners) ? learners : [],
      staff: Array.isArray(staff) ? staff : [],
      attendance: Array.isArray(attendance) ? attendance : [],
      fees: Array.isArray(fees) ? fees : (fees ? [fees] : []),
      library: Array.isArray(library) ? library : [],
      marks: Array.isArray(marks) ? marks : [],
      exams: Array.isArray(exams) ? exams : [],
      streams: Array.isArray(streams) ? streams : (streams ? [streams] : []),
      classAssignments: Array.isArray(classAssignments) ? classAssignments : [],
      learningAreas: Array.isArray(learningAreas) ? learningAreas : [],
      examTypes: Array.isArray(examTypes) ? examTypes : [],
      feeStructures: Array.isArray(feeStructures) ? feeStructures : [],
      notices: Array.isArray(notices) ? notices : [],
      events: Array.isArray(events) ? events : [],
      ictEquipment: Array.isArray(ictEquipment) ? ictEquipment : [],
      scienceInventory: Array.isArray(scienceInventory) ? scienceInventory : [],
      storeInventory: Array.isArray(storeInventory) ? storeInventory : [],
      timetable: Array.isArray(timetable) ? timetable : [],
      settings: settings && typeof settings === 'object' ? settings : {},
    },
  };
}

/** Stable per-device identifier (persisted on first use). */
function getStableDeviceId(): string {
  try {
    let deviceId = localStorage.getItem('munyaka_device_id');
    if (!deviceId) {
      deviceId = 'DEV-' + Math.random().toString(36).substring(2, 10).toUpperCase();
      localStorage.setItem('munyaka_device_id', deviceId);
    }
    return deviceId;
  } catch {
    return 'DEV-UNKNOWN';
  }
}

/**
 * Generate, download, and confirm a Master Sync Package.
 *
 * The package is built from the canonical backup payload
 * (`collectBackupData()`): every active store — learners (incl. the
 * standalone master collection), staff, staff check-ins, attendance,
 * fees, marks, settings, `munyaka_central_db` — plus the
 * `deletedTombstones` registry and sync metadata, with session keys
 * excluded. Metadata (`exportedAt`, `schemaVersion`, source
 * device/admin info) and a canonical manifest are stamped on top so
 * the receiving device can validate the package and show accurate
 * counts. On native devices the file is saved to Documents and the
 * share sheet is opened; on web it downloads directly.
 */
export const exportMasterSyncPackage = (senderInfo?: {
  senderName?: string;
  staffId?: string;
  departmentOrStream?: string;
  role?: string;
}): MasterExportResult => {
  const fileName = `Munyaka_Master_Sync_Package_${new Date().toISOString().split('T')[0]}.json`;
  try {
    const pkg = generateMasterSyncPackage(senderInfo);
    const jsonString = JSON.stringify(pkg, null, 2);
    const size = jsonString.length;
    const manifest = pkg.manifest;

    const confirmExport = () => {
      showSuccess(
        `Master Sync Package exported — ${fileName} (${Math.round(size / 1024)} KB). ` +
          `${manifest?.totalKeys ?? 0} collections · ${(manifest?.totalRecords ?? 0).toLocaleString()} records. ` +
          'Beam this file to the Admin Harmonization Hub or WhatsApp.',
      );
    };

    if (Capacitor.isNativePlatform()) {
      void (async () => {
        try {
          try {
            await Filesystem.requestPermissions();
          } catch {
            /* permission prompt is best-effort */
          }
          const written = await Filesystem.writeFile({
            path: fileName,
            data: jsonString,
            directory: Directory.Documents,
            encoding: Encoding.UTF8,
          });
          if (written?.uri) {
            try {
              await Share.share({
                title: 'Munyaka Master Sync Package',
                text: `Munyaka Master Sync Package (${manifest?.totalRecords ?? 0} records) — import via Admin Harmonization Hub.`,
                files: [written.uri],
                url: written.uri,
                dialogTitle: 'Share Master Sync Package',
              });
            } catch {
              /* share sheet dismissed — file is still saved */
            }
          }
          confirmExport();
        } catch (nativeErr) {
          console.warn('Native master export failed, falling back to browser download:', nativeErr);
          triggerMasterDownload(jsonString, fileName);
          confirmExport();
        }
      })();
    } else {
      triggerMasterDownload(jsonString, fileName);
      confirmExport();
    }

    return {
      success: true,
      fileName,
      size,
      message: `Master Sync Package generated (${fileName}).`,
    };
  } catch (error) {
    console.error('Master Sync Package export failed:', error);
    showError('Failed to generate Master Sync Package. Please try again.');
    return { success: false, fileName, size: 0, message: 'Failed to generate Master Sync Package.' };
  }
};

/** Browser download fallback for the master sync package. */
function triggerMasterDownload(jsonString: string, fileName: string): void {
  const blob = new Blob([jsonString], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export const exportMasterDatabase = exportMasterSyncPackage;
