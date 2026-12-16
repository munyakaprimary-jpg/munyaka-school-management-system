import React, { useState, useEffect, useMemo } from 'react';
import {
  Search, Plus, Eye, Edit, Trash2, Filter, X, Users,
  Upload, CheckSquare, Square, MoreHorizontal, AlertCircle, FileDown, ArrowRightLeft, Lock
} from 'lucide-react';
import TransferInModal from './TransferInModal';
import { showSuccess, showError } from '@/utils/toast';
import { generateUniqueCohortAdmissionNumber } from '@/utils/admissionUtils';
import { verifyActiveAdminPassword } from '@/services/adminCredentials';
import { findAssessmentBirthCertDuplicate, formatAssessmentDuplicateError } from '@/utils/learnerIdentity';
import { matchesBoundClass, getTeacherBoundClass, parseBoundClass, getStaffAllocationPairs } from '@/utils/classLockUtils';
import { useAuth } from '@/context/AuthContext';
import { normalizeKey, keysEqual, isAllKey, dedupeCaseInsensitive } from '@/utils/caseNormalize';
import { deleteEntity, useLiveRecords } from '@/services/cascadeDelete';

interface Learner {
  id: string;
  admissionNo?: string;
  admissionNumber?: string;
  admNo?: string;
  assessmentNo?: string;
  assessmentNumber?: string;
  birthCertNo?: string;
  fullName?: string;
  name?: string;
  firstName?: string;
  lastName?: string;
  grade?: string;
  gradeLevel?: string;
  stream?: string;
  gender?: string;
  parentName?: string;
  phoneNumber?: string;
  parentPhone?: string;
  [key: string]: any;
}

// Helper to safely load learners from all possible storage keys including munyaka_central_db and munyaka_master_state without data loss
const getStoredLearnersList = (): Learner[] => {
  try {
    // Gather set of archived/transferred learner IDs or admission numbers from munyaka_transferred_archive
    const archivedIds = new Set<string>();
    const archivedAdmNos = new Set<string>();
    try {
      const archiveRaw = localStorage.getItem('munyaka_transferred_archive');
      if (archiveRaw) {
        const parsedArchive = JSON.parse(archiveRaw);
        if (Array.isArray(parsedArchive)) {
          parsedArchive.forEach((r: any) => {
            if (r.id) archivedIds.add(String(r.id).trim().toLowerCase());
            if (r.admNo) archivedAdmNos.add(String(r.admNo).trim().toLowerCase());
            if (r.admissionNumber) archivedAdmNos.add(String(r.admissionNumber).trim().toLowerCase());
          });
        }
      }
    } catch {
      // ignore
    }

    const filterActiveList = (list: any[]): Learner[] => {
      if (!Array.isArray(list)) return [];
      return list.filter((l: any) => {
        if (!l) return false;
        const idStr = String(l.id || '').trim().toLowerCase();
        const admStr = String(l.admNo || l.admissionNumber || '').trim().toLowerCase();
        if (archivedIds.has(idStr) || (admStr && archivedAdmNos.has(admStr))) {
          return false;
        }
        const st = String(l.status || '').toLowerCase();
        if (st === 'transferred' || st === 'transferred_out' || st === 'archived' || l.archived) {
          return false;
        }
        return true;
      });
    };

    // 1. Check munyaka_central_db (e.g. .learners or direct array)
    const centralDbRaw = localStorage.getItem('munyaka_central_db');
    if (centralDbRaw) {
      const parsedDb = JSON.parse(centralDbRaw);
      if (Array.isArray(parsedDb) && parsedDb.length > 0) return filterActiveList(parsedDb);
      if (parsedDb && Array.isArray(parsedDb.learners) && parsedDb.learners.length > 0) return filterActiveList(parsedDb.learners);
      if (parsedDb && parsedDb.data && Array.isArray(parsedDb.data.learners) && parsedDb.data.learners.length > 0) return filterActiveList(parsedDb.data.learners);
    }

    // 2. Check munyaka_master_state
    const masterStateRaw = localStorage.getItem('munyaka_master_state');
    if (masterStateRaw) {
      const parsedMaster = JSON.parse(masterStateRaw);
      if (Array.isArray(parsedMaster.learners) && parsedMaster.learners.length > 0) return filterActiveList(parsedMaster.learners);
      if (Array.isArray(parsedMaster.students) && parsedMaster.students.length > 0) return filterActiveList(parsedMaster.students);
    }

    const keys = ['munyaka_learners', 'learners', 'school_students', 'munyaka_learners_directory', 'school_learners_data', 'munyaka_students'];
    for (const key of keys) {
      const saved = localStorage.getItem(key);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length > 0) {
          const filtered = filterActiveList(parsed);
          if (filtered.length > 0 || parsed.length === 0) {
            return filtered;
          }
        }
      }
    }
  } catch (e) {
    console.error("Error reading stored learners", e);
  }
  return [];
};

export default function LearnersDirectory() {
  const { user } = useAuth();

  // Check if current user is admin / owner / superadmin
  const isAdminOrOwner = useMemo(() => {
    try {
      const currentUserObj = JSON.parse(localStorage.getItem('munyaka_current_user') || '{}');
      const currentRole = String(
        user?.role || currentUserObj.role || currentUserObj.systemRole || localStorage.getItem('munyaka_current_auth_role') || ''
      ).toLowerCase().trim();
      
      const adminRoles = ['admin', 'super_admin', 'school_admin', 'owner', 'developer', 'superadmin'];
      if (adminRoles.includes(currentRole)) return true;

      // Also check if portalMode or auth indicates admin
      const portalMode = localStorage.getItem('munyaka_portal_mode') || localStorage.getItem('munyaka_active_portal');
      if (portalMode === 'admin' || portalMode === 'owner') return true;

      return false;
    } catch {
      return false;
    }
  }, [user]);

  const [learnersRaw, setLearners] = useState<Learner[]>(() => {
    return getStoredLearnersList();
  });
  // Reactive tombstone binding: deleted learners vanish from this list
  // (and every count derived from it) the moment `deleteEntity` runs.
  const learners = useLiveRecords('learners', learnersRaw);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedGrade, setSelectedGrade] = useState<string>(() => {
    try {
      const currentUserObj = JSON.parse(localStorage.getItem('munyaka_current_user') || '{}');
      const centralDb = JSON.parse(localStorage.getItem('munyaka_central_db') || '{}');
      const staffList = centralDb.staff || centralDb.teachers || [];
      const userId = String(user?.id || currentUserObj.id || currentUserObj.email || '');
      const userEmail = String(user?.email || currentUserObj.email || '').toLowerCase();
      const matchedStaffRecord = staffList.find((st: any) => {
        const stId = String(st.id || st.staffId || st.tscNo || '');
        const stEmail = String(st.email || '').toLowerCase();
        return (userId && stId === userId) || (userEmail && stEmail === userEmail);
      }) || {};
      const pairs = getStaffAllocationPairs(matchedStaffRecord.id ? matchedStaffRecord : currentUserObj);
      if (!isAdminOrOwner && pairs.length > 0) return pairs[0].grade || 'all';
    } catch {}
    return 'all';
  });
  const [selectedStream, setSelectedStream] = useState<string>(() => {
    try {
      const currentUserObj = JSON.parse(localStorage.getItem('munyaka_current_user') || '{}');
      const centralDb = JSON.parse(localStorage.getItem('munyaka_central_db') || '{}');
      const staffList = centralDb.staff || centralDb.teachers || [];
      const userId = String(user?.id || currentUserObj.id || currentUserObj.email || '');
      const userEmail = String(user?.email || currentUserObj.email || '').toLowerCase();
      const matchedStaffRecord = staffList.find((st: any) => {
        const stId = String(st.id || st.staffId || st.tscNo || '');
        const stEmail = String(st.email || '').toLowerCase();
        return (userId && stId === userId) || (userEmail && stEmail === userEmail);
      }) || {};
      const pairs = getStaffAllocationPairs(matchedStaffRecord.id ? matchedStaffRecord : currentUserObj);
      if (!isAdminOrOwner && pairs.length > 0 && pairs[0].stream) return pairs[0].stream;
    } catch {}
    return 'all';
  });
  const [selectedGender, setSelectedGender] = useState('all');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);

  const [isAddModalOpen, setIsAddModalOpen] = useState(false);
  const [isTransferInModalOpen, setIsTransferInModalOpen] = useState(false);
  const [editingLearner, setEditingLearner] = useState<Learner | null>(null);

  // Check if current user is admin / owner / superadmin
  const isAdminOrOwner = useMemo(() => {
    try {
      const currentUserObj = JSON.parse(localStorage.getItem('munyaka_current_user') || '{}');
      const currentRole = String(
        user?.role || currentUserObj.role || currentUserObj.systemRole || localStorage.getItem('munyaka_current_auth_role') || ''
      ).toLowerCase().trim();
      
      const adminRoles = ['admin', 'super_admin', 'school_admin', 'owner', 'developer', 'superadmin'];
      if (adminRoles.includes(currentRole)) return true;

      // Also check if portalMode or auth indicates admin
      const portalMode = localStorage.getItem('munyaka_portal_mode') || localStorage.getItem('munyaka_active_portal');
      if (portalMode === 'admin' || portalMode === 'owner') return true;

      return false;
    } catch {
      return false;
    }
  }, [user]);

  const handleOpenTransferIn = () => {
    if (!isAdminOrOwner) {
      showError('Only School Administrators and Owners can transfer in learners.');
      return;
    }
    setIsTransferInModalOpen(true);
  };

  // Strict class lock for teachers (class_teacher / subject_teacher)
  const teacherBoundClass = useMemo(() => {
    try {
      const currentUserObj = JSON.parse(localStorage.getItem('munyaka_current_user') || '{}');
      const centralDb = JSON.parse(localStorage.getItem('munyaka_central_db') || '{}');
      const staffList = centralDb.staff || centralDb.teachers || [];
      const userId = String(user?.id || currentUserObj.id || currentUserObj.email || '');
      const userEmail = String(user?.email || currentUserObj.email || '').toLowerCase();
      const matchedStaffRecord = staffList.find((st: any) => {
        const stId = String(st.id || st.staffId || st.tscNo || '');
        const stEmail = String(st.email || '').toLowerCase();
        return (userId && stId === userId) || (userEmail && stEmail === userEmail);
      }) || {};
      return getTeacherBoundClass(currentUserObj, matchedStaffRecord);
    } catch {
      return null;
    }
  }, [user]);

  const isTeacherLocked = Boolean(teacherBoundClass);
  const boundClassParsed = useMemo(() => parseBoundClass(teacherBoundClass), [teacherBoundClass]);

  const teacherAllocatedPairs = useMemo(() => {
    if (isAdminOrOwner) return [];
    try {
      const currentUserObj = JSON.parse(localStorage.getItem('munyaka_current_user') || '{}');
      const centralDb = JSON.parse(localStorage.getItem('munyaka_central_db') || '{}');
      const staffList = centralDb.staff || centralDb.teachers || [];
      const userId = String(user?.id || currentUserObj.id || currentUserObj.email || '');
      const userEmail = String(user?.email || currentUserObj.email || '').toLowerCase();
      const matchedStaffRecord = staffList.find((st: any) => {
        const stId = String(st.id || st.staffId || st.tscNo || '');
        const stEmail = String(st.email || '').toLowerCase();
        return (userId && stId === userId) || (userEmail && stEmail === userEmail);
      }) || {};
      return getStaffAllocationPairs(matchedStaffRecord.id ? matchedStaffRecord : currentUserObj);
    } catch {
      return getStaffAllocationPairs(user);
    }
  }, [isAdminOrOwner, user]);

  const teacherAllocatedGrades = useMemo(() => {
    return Array.from(new Set(teacherAllocatedPairs.map(p => String(p.grade || '').trim()).filter(Boolean)));
  }, [teacherAllocatedPairs]);

  // Auto-apply class lock on mount
  useEffect(() => {
    if (isTeacherLocked && boundClassParsed.grade) {
      setSelectedGrade(`Grade ${boundClassParsed.grade}`);
      if (boundClassParsed.stream) {
        setSelectedStream(boundClassParsed.stream);
      }
    }
  }, [isTeacherLocked, boundClassParsed.grade, boundClassParsed.stream]);

  // Delete state & Admin Password modal state
  const [deleteTargetIds, setDeleteTargetIds] = useState<string[]>([]);
  const [showPasswordModal, setShowPasswordModal] = useState(false);
  const [adminPasswordInput, setAdminPasswordInput] = useState('');
  const [passwordError, setPasswordError] = useState('');

  // Password verification reads the CURRENTLY configured admin password
  // from Security & Authentication at verification time (shared service).

  // Delete learner
  const handleDelete = (id: string) => {
    setDeleteTargetIds([id]);
    setAdminPasswordInput('');
    setPasswordError('');
    setShowPasswordModal(true);
  };

  // Bulk delete
  const handleBulkDelete = () => {
    if (selectedIds.length === 0) return;
    setDeleteTargetIds(selectedIds);
    setAdminPasswordInput('');
    setPasswordError('');
    setShowPasswordModal(true);
  };

  const handleConfirmDelete = async () => {
    if (!verifyActiveAdminPassword(adminPasswordInput)) {
      setPasswordError("Incorrect admin password");
      return;
    }

    // Unified cascading delete: tombstones every alias, scrubs roll_call
    // registers / marks / fee ledgers / report cards, decrements
    // grade/stream counts, queues the 4-segment Firestore delete, and
    // fires reactive events so every screen updates instantly.
    const targets = learners.filter(l => deleteTargetIds.includes(l.id));
    for (const target of targets) {
      await deleteEntity('learners', target.id, { record: target, includeTopLevel: true });
    }

    const updated = learners.filter(l => !deleteTargetIds.includes(l.id));
    persistLearners(updated);
    setSelectedIds(prev => prev.filter(id => !deleteTargetIds.includes(id)));
    setShowPasswordModal(false);
    setDeleteTargetIds([]);
    setAdminPasswordInput('');
    setPasswordError('');
    showSuccess(`Successfully deleted ${deleteTargetIds.length} learner record(s).`);
  };

  // Sync with storage events & fallback keys
  useEffect(() => {
    const loadLearners = () => {
      const fresh = getStoredLearnersList();
      if (fresh.length > 0) {
        setLearners(fresh);
      }
    };

    window.addEventListener('storage', loadLearners);
    window.addEventListener('munyaka_learners_updated', loadLearners);
    window.addEventListener('jamlyan:firestore-updated', loadLearners);

    return () => {
      window.removeEventListener('storage', loadLearners);
      window.removeEventListener('munyaka_learners_updated', loadLearners);
      window.removeEventListener('jamlyan:firestore-updated', loadLearners);
    };
  }, []);

  // Save learners to localStorage helper with backup keys, munyaka_central_db, and munyaka_master_state
  const persistLearners = (updated: Learner[]) => {
    setLearners(updated);
    try {
      const dataStr = JSON.stringify(updated);
      localStorage.setItem('munyaka_learners', dataStr);
      localStorage.setItem('munyaka_learners_directory', dataStr);

      // Also sync to munyaka_central_db (.learners)
      try {
        const centralDbRaw = localStorage.getItem('munyaka_central_db');
        const centralDb = centralDbRaw ? JSON.parse(centralDbRaw) : {};
        centralDb.learners = updated;
        localStorage.setItem('munyaka_central_db', JSON.stringify(centralDb));
      } catch (err) {
        console.error("Failed to update munyaka_central_db learners", err);
      }

      // Also sync to munyaka_master_state
      try {
        const masterStateRaw = localStorage.getItem('munyaka_master_state');
        const masterState = masterStateRaw ? JSON.parse(masterStateRaw) : {};
        masterState.learners = updated;
        localStorage.setItem('munyaka_master_state', JSON.stringify(masterState));
      } catch (err) {
        console.error("Failed to update munyaka_master_state learners", err);
      }

      window.dispatchEvent(new Event('munyaka_learners_updated'));
    } catch (e) {
      console.error("Failed to save learners to storage", e);
    }
  };

  // Extract unique grades and streams for filters — deduped
  // case-insensitively ("Grade 1" / "GRADE 1" collapse to one entry,
  // first-seen display casing kept).
  const gradesList = useMemo(() => {
    if (!isAdminOrOwner) {
      const teacherGrades = new Set<string>();
      try {
        const currentUserObj = JSON.parse(localStorage.getItem('munyaka_current_user') || '{}');
        const centralDb = JSON.parse(localStorage.getItem('munyaka_central_db') || '{}');
        const staffList = centralDb.staff || centralDb.teachers || [];
        const userId = String(user?.id || currentUserObj.id || currentUserObj.email || '');
        const userEmail = String(user?.email || currentUserObj.email || '').toLowerCase();
        const matchedStaffRecord = staffList.find((st: any) => {
          const stId = String(st.id || st.staffId || st.tscNo || '');
          const stEmail = String(st.email || '').toLowerCase();
          return (userId && stId === userId) || (userEmail && stEmail === userEmail);
        }) || {};
        const pairs = getStaffAllocationPairs(matchedStaffRecord.id ? matchedStaffRecord : currentUserObj);
        pairs.forEach(p => { if (p.grade) teacherGrades.add(String(p.grade).trim()); });
      } catch {}
      if (teacherGrades.size > 0) {
        return Array.from(teacherGrades).sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base', numeric: true }));
      }
    }
    const raw: string[] = [];
    learners.forEach(l => {
      const g = l.grade || l.gradeLevel;
      if (g) raw.push(g);
    });
    return dedupeCaseInsensitive(raw).sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base', numeric: true }));
  }, [learners, isAdminOrOwner, user]);

  const streamsList = useMemo(() => {
    if (!isAdminOrOwner) {
      const teacherStreams = new Set<string>();
      try {
        const currentUserObj = JSON.parse(localStorage.getItem('munyaka_current_user') || '{}');
        const centralDb = JSON.parse(localStorage.getItem('munyaka_central_db') || '{}');
        const staffList = centralDb.staff || centralDb.teachers || [];
        const userId = String(user?.id || currentUserObj.id || currentUserObj.email || '');
        const userEmail = String(user?.email || currentUserObj.email || '').toLowerCase();
        const matchedStaffRecord = staffList.find((st: any) => {
          const stId = String(st.id || st.staffId || st.tscNo || '');
          const stEmail = String(st.email || '').toLowerCase();
          return (userId && stId === userId) || (userEmail && stEmail === userEmail);
        }) || {};
        const pairs = getStaffAllocationPairs(matchedStaffRecord.id ? matchedStaffRecord : currentUserObj);
        pairs.forEach(p => {
          if (!selectedGrade || isAllKey(selectedGrade) || keysEqual(p.grade, selectedGrade)) {
            if (p.stream) teacherStreams.add(String(p.stream).trim());
          }
        });
      } catch {}
      if (teacherStreams.size > 0) {
        return Array.from(teacherStreams).sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
      }
    }
    const raw: string[] = [];
    learners.forEach(l => {
      if (!selectedGrade || isAllKey(selectedGrade) || keysEqual(l.grade || l.gradeLevel, selectedGrade)) {
        if (l.stream) raw.push(l.stream);
      }
    });
    return dedupeCaseInsensitive(raw).sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
  }, [learners, selectedGrade, isAdminOrOwner, user]);

  // Filtered learners
  const filteredLearners = useMemo(() => {
    return learners.filter(l => {
      const fullName = (l.fullName || l.name || `${l.firstName || ''} ${l.lastName || ''}`).toLowerCase();
      const adm = (l.admissionNumber || l.admissionNo || l.admNo || '').toLowerCase();
      const assess = (l.assessmentNumber || l.assessmentNo || l.birthCertNo || '').toLowerCase();
      const query = searchQuery.toLowerCase().trim();

      const matchesSearch = !query || fullName.includes(query) || adm.includes(query) || assess.includes(query);
      
      const gradeVal = l.grade || l.gradeLevel || '';
      const matchesGrade = isAllKey(selectedGrade) || keysEqual(gradeVal, selectedGrade);
      const matchesStream = isAllKey(selectedStream) || keysEqual(l.stream, selectedStream);
      const genderVal = normalizeKey(l.gender);
      const matchesGender = isAllKey(selectedGender) || genderVal === normalizeKey(selectedGender);

      return matchesSearch && matchesGrade && matchesStream && matchesGender;
    });
  }, [learners, searchQuery, selectedGrade, selectedStream, selectedGender]);

  // Handle Selection
  const toggleSelectAll = () => {
    if (selectedIds.length === filteredLearners.length) {
      setSelectedIds([]);
    } else {
      setSelectedIds(filteredLearners.map(l => l.id));
    }
  };

  const toggleSelectOne = (id: string) => {
    setSelectedIds(prev => 
      prev.includes(id) ? prev.filter(i => i !== id) : [...prev, id]
    );
  };

  // Delete learner
  // (Replaced window.confirm with Admin Password modal flow below)

  // Navigate to Profile View
  const handleViewProfile = (learner: Learner) => {
    try {
      localStorage.setItem('munyaka_selected_learner_id', learner.id);
      localStorage.setItem('munyaka_active_learner', JSON.stringify(learner));
    } catch (e) {}

    // Navigate directly to dedicated Learner Profile page
    window.location.hash = `/learners/${learner.id}`;
  };

  const handleDownloadList = () => {
    try {
      const listToExport = filteredLearners.length > 0 ? filteredLearners : learners;
      if (!listToExport || listToExport.length === 0) {
        showError("No learner records available to export.");
        return;
      }

      const headers = ['AdmissionNo', 'FullName', 'Grade', 'Stream', 'Gender', 'DOB', 'GuardianName', 'GuardianPhone', 'AssessmentNo'];
      const csvRows = [headers.join(',')];

      listToExport.forEach(l => {
        const row = [
          `"${String(l.admissionNumber || l.admissionNo || l.admNo || '').replace(/"/g, '""')}"`,
          `"${String(l.fullName || l.name || '').replace(/"/g, '""')}"`,
          `"${String(l.grade || l.gradeLevel || '').replace(/"/g, '""')}"`,
          `"${String(l.stream || '').replace(/"/g, '""')}"`,
          `"${String(l.gender || '').replace(/"/g, '""')}"`,
          `"${String(l.dob || l.yearOfBirth || '').replace(/"/g, '""')}"`,
          `"${String(l.guardianName || l.parentName || '').replace(/"/g, '""')}"`,
          `"${String(l.guardianPhone || l.phoneNumber || '').replace(/"/g, '""')}"`,
          `"${String(l.assessmentNo || l.assessmentNumber || l.birthCertNo || '').replace(/"/g, '""')}"`,
        ];
        csvRows.push(row.join(','));
      });

      const blob = new Blob([csvRows.join('\n')], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.setAttribute('href', url);
      link.setAttribute('download', `munyaka_learners_export_${new Date().toISOString().split('T')[0]}.csv`);
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      showSuccess(`Successfully exported ${listToExport.length} learner records!`);
    } catch (err: any) {
      console.error("Export error:", err);
      showError("Failed to export learner list.");
    }
  };

  return (
    <div className="w-full min-w-0 max-w-full p-4 sm:p-6 lg:p-8 space-y-6 mx-auto">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 bg-white dark:bg-slate-900 p-6 rounded-2xl shadow-sm border border-slate-100 dark:border-slate-800 min-w-0">
        <div className="min-w-0">
          <h1 className="text-2xl font-black text-slate-900 dark:text-white tracking-tight flex items-center gap-3">
            <div className="p-2.5 bg-indigo-50 dark:bg-indigo-950/50 text-indigo-600 dark:text-indigo-400 rounded-xl">
              <Users className="w-6 h-6" />
            </div>
            Learners Directory
          </h1>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
            Manage student records, admissions, assessments, and profiles. ({learners.length} total)
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <button
            onClick={handleDownloadList}
            className="flex items-center gap-2 px-4 py-2.5 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 font-semibold rounded-xl transition-all text-sm shadow-sm"
            title="Download/Export Filtered Learner List as CSV"
          >
            <FileDown className="w-4 h-4 text-slate-500" />
            Download List
          </button>
          {isAdminOrOwner && (
            <button
              onClick={handleOpenTransferIn}
              className="flex items-center gap-2 px-4 py-2.5 bg-amber-500 hover:bg-amber-600 text-white font-semibold rounded-xl shadow-md shadow-amber-200 dark:shadow-none transition-all text-sm"
              title="Transfer In Incoming Learner"
            >
              <ArrowRightLeft className="w-4 h-4" />
              Transfer In Learner
            </button>
          )}
          <button
            onClick={() => {
              setEditingLearner(null);
              setIsAddModalOpen(true);
            }}
            className="flex items-center gap-2 px-4 py-2.5 bg-indigo-600 hover:bg-indigo-700 text-white font-semibold rounded-xl shadow-md shadow-indigo-200 dark:shadow-none transition-all text-sm"
          >
            <Plus className="w-4 h-4" />
            Register New Learner
          </button>
        </div>
      </div>

      {/* Filters & Search Toolbar */}
      <div className="bg-white dark:bg-slate-900 p-4 sm:p-5 rounded-2xl shadow-sm border border-slate-100 dark:border-slate-800 space-y-4 min-w-0">
        <div className="flex flex-col lg:flex-row items-stretch lg:items-center justify-between gap-4 min-w-0">
          {/* Search Bar */}
          <div className="relative flex-1 min-w-0">
            <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
            <input
              type="text"
              placeholder="Search by full name, admission no., or assessment no..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full pl-10 pr-4 py-2.5 bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500 text-slate-900 dark:text-white placeholder-slate-400"
            />
            {searchQuery && (
              <button 
                onClick={() => setSearchQuery('')}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>

          {/* Filter Dropdowns */}
          <div className="flex flex-wrap items-center gap-3">
            {/* Grade Filter */}
            <select
              value={selectedGrade}
              onChange={(e) => setSelectedGrade(e.target.value)}
              aria-label="Filter by Grade"
              className="px-3.5 py-2.5 bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 rounded-xl text-sm text-slate-700 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-indigo-500"
            >
              <option value="all">All Grades</option>
              {gradesList.map(g => (
                <option key={g} value={g}>{g}</option>
              ))}
            </select>

            {/* Stream Filter */}
            <select
              value={selectedStream}
              onChange={(e) => setSelectedStream(e.target.value)}
              aria-label="Filter by Stream"
              className="px-3.5 py-2.5 bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 rounded-xl text-sm text-slate-700 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-indigo-500"
            >
              <option value="all">All Streams</option>
              {streamsList.map(s => (
                <option key={s} value={s}>{s}</option>
              ))}
            </select>

            {/* Gender Filter */}
            <select
              value={selectedGender}
              onChange={(e) => setSelectedGender(e.target.value)}
              aria-label="Filter by Gender"
              className="px-3.5 py-2.5 bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 rounded-xl text-sm text-slate-700 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-indigo-500"
            >
              <option value="all">All Genders</option>
              <option value="male">Male</option>
              <option value="female">Female</option>
            </select>

            {/* Clear Filters Button */}
            {(selectedGrade !== 'all' || selectedStream !== 'all' || selectedGender !== 'all' || searchQuery) && (
              <button
                onClick={() => {
                  setSelectedGrade('all');
                  setSelectedStream('all');
                  setSelectedGender('all');
                  setSearchQuery('');
                }}
                className="px-3 py-2.5 text-xs font-semibold text-indigo-600 dark:text-indigo-400 hover:bg-indigo-50 dark:hover:bg-indigo-950/40 rounded-xl transition-all"
              >
                Clear Filters
              </button>
            )}
          </div>
        </div>

        {/* Bulk Action Bar if selected */}
        {selectedIds.length > 0 && (
          <div className="flex items-center justify-between bg-indigo-50 dark:bg-indigo-950/40 px-4 py-2.5 rounded-xl border border-indigo-100 dark:border-indigo-900 animate-fadeIn">
            <span className="text-sm font-medium text-indigo-900 dark:text-indigo-200">
              {selectedIds.length} learner(s) selected
            </span>
            <button
              onClick={handleBulkDelete}
              className="flex items-center gap-1.5 px-3 py-1.5 bg-rose-600 hover:bg-rose-700 text-white rounded-lg text-xs font-medium shadow-sm transition-all"
            >
              <Trash2 className="w-3.5 h-3.5" />
              Delete Selected
            </button>
          </div>
        )}
      </div>

      {/* Table Container — horizontal scrolling stays strictly inside this
          card so the page itself never widens past the viewport. */}
      <div className="w-full min-w-0 max-w-full bg-white dark:bg-slate-900 rounded-2xl shadow-sm border border-slate-100 dark:border-slate-800 overflow-hidden">
        {filteredLearners.length === 0 ? (
          <div className="p-12 text-center space-y-4">
            <div className="w-16 h-16 bg-slate-100 dark:bg-slate-800 text-slate-400 rounded-full flex items-center justify-center mx-auto">
              <Users className="w-8 h-8" />
            </div>
            <div className="space-y-1">
              <h3 className="text-lg font-bold text-slate-800 dark:text-white">
                {learners.length === 0 ? "No learners registered yet" : "No matching learners found"}
              </h3>
              <p className="text-sm text-slate-500 dark:text-slate-400 max-w-sm mx-auto">
                {learners.length === 0 
                  ? "Get started by adding your first student record to the offline directory."
                  : "Try adjusting your search query or filter criteria."}
              </p>
            </div>
            {learners.length === 0 && (
              <button
                onClick={() => {
                  setEditingLearner(null);
                  setIsAddModalOpen(true);
                }}
                className="inline-flex items-center gap-2 px-4 py-2.5 bg-indigo-600 hover:bg-indigo-700 text-white font-semibold rounded-xl shadow-md text-sm transition-all"
              >
                <Plus className="w-4 h-4" />
                Add First Learner
              </button>
            )}
          </div>
        ) : (
          <div className="w-full overflow-x-auto">
            <table className="w-full text-left border-collapse min-w-[900px]">
              <thead>
                <tr className="border-b border-slate-100 dark:border-slate-800 bg-slate-50/75 dark:bg-slate-800/50 text-[11px] font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider">
                  <th className="py-3 px-3 w-10 text-center">
                    <button
                      onClick={toggleSelectAll}
                      className="text-slate-400 hover:text-indigo-600 transition-colors"
                      aria-label="Select all learners"
                    >
                      {selectedIds.length === filteredLearners.length && filteredLearners.length > 0 ? (
                        <CheckSquare className="w-4 h-4 text-indigo-600" />
                      ) : (
                        <Square className="w-4 h-4" />
                      )}
                    </button>
                  </th>
                  <th className="py-3 px-3 font-semibold">Admission No.</th>
                  <th className="py-3 px-3 font-semibold">Assessment / Birth Cert No.</th>
                  <th className="py-3 px-3 font-semibold">Full Name</th>
                  <th className="py-3 px-3 font-semibold">Grade & Stream</th>
                  <th className="py-3 px-3 font-semibold">Gender</th>
                  <th className="py-3 px-3 font-semibold">DOB / Age</th>
                  <th className="py-3 px-3 font-semibold">Parent / Guardian & Phone</th>
                  <th className="py-3 px-3 font-semibold text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
                {filteredLearners.map((learner) => {
                  const isSelected = selectedIds.includes(learner.id);
                  const fullName = learner.fullName || learner.name || `${learner.firstName || ''} ${learner.lastName || ''}`.trim() || 'Unnamed Learner';
                  const admissionNo = learner.admissionNumber || learner.admissionNo || learner.admNo || '—';
                  const assessmentNo = learner.assessmentNumber || learner.assessmentNo || learner.birthCertNo || '—';
                  const grade = learner.grade || learner.gradeLevel || '—';
                  const stream = learner.stream ? `(${learner.stream})` : '';
                  const gender = learner.gender || '—';
                  const dobVal = learner.dob || learner.yearOfBirth || '';
                  
                  // Calculate age if dobVal is present
                  let ageDisplay = '';
                  if (dobVal) {
                    const birthYear = parseInt(dobVal.substring(0, 4), 10);
                    if (!isNaN(birthYear)) {
                      const curY = new Date().getFullYear();
                      const calcAge = curY - birthYear;
                      if (calcAge >= 0 && calcAge < 30) {
                        ageDisplay = ` (${calcAge}y)`;
                      }
                    }
                  }

                  const parentName = learner.parentName || learner.guardianName || '—';
                  const phone = learner.phoneNumber || learner.parentPhone || '';

                  return (
                    <tr
                      key={learner.id}
                      className={`hover:bg-slate-50/80 dark:hover:bg-slate-800/40 transition-colors ${isSelected ? 'bg-indigo-50/50 dark:bg-indigo-950/20' : ''}`}
                    >
                      <td className="py-3 px-3 text-center">
                        <button
                          onClick={() => toggleSelectOne(learner.id)}
                          className="text-slate-400 hover:text-indigo-600 transition-colors"
                          aria-label={`Select ${fullName}`}
                        >
                          {isSelected ? (
                            <CheckSquare className="w-4 h-4 text-indigo-600" />
                          ) : (
                            <Square className="w-4 h-4" />
                          )}
                        </button>
                      </td>
                      <td className="py-3 px-3 font-mono font-bold text-slate-700 dark:text-slate-300 whitespace-nowrap text-xs">
                        {admissionNo}
                      </td>
                      <td className="py-3 px-3 font-mono text-xs text-slate-500 dark:text-slate-400 whitespace-nowrap">
                        {assessmentNo}
                      </td>
                      <td className="py-3 px-3 font-bold text-slate-900 dark:text-white whitespace-nowrap text-xs">
                        {fullName}
                      </td>
                      <td className="py-3 px-3 text-slate-600 dark:text-slate-300 font-medium whitespace-nowrap text-xs">
                        {grade} {stream}
                      </td>
                      <td className="py-3 px-3 text-slate-600 dark:text-slate-300 capitalize whitespace-nowrap text-xs">
                        {gender}
                      </td>
                      <td className="py-3 px-3 text-slate-600 dark:text-slate-300 font-mono text-xs whitespace-nowrap">
                        {dobVal ? `${dobVal}${ageDisplay}` : '—'}
                      </td>
                      <td className="py-3 px-3 whitespace-nowrap text-xs">
                        <span className="text-slate-800 dark:text-slate-200 font-medium">{parentName}</span>
                        {phone && <span className="text-slate-400 font-mono ml-1.5">({phone})</span>}
                      </td>
                      <td className="py-3 px-3 text-right whitespace-nowrap">
                        <div className="flex items-center justify-end gap-1">
                          <button
                            onClick={() => handleViewProfile(learner)}
                            title="View Profile"
                            className="p-2 text-indigo-600 dark:text-indigo-400 hover:bg-indigo-50 dark:hover:bg-indigo-950/60 rounded-xl transition-all"
                          >
                            <Eye className="w-4 h-4" />
                          </button>
                          <button
                            onClick={() => {
                              setEditingLearner(learner);
                              setIsAddModalOpen(true);
                            }}
                            title="Edit Learner"
                            className="p-2 text-slate-500 hover:text-indigo-600 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-xl transition-all"
                          >
                            <Edit className="w-4 h-4" />
                          </button>
                          <button
                            onClick={() => handleDelete(learner.id)}
                            title="Delete Learner"
                            className="p-2 text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40 rounded-xl transition-all"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Add / Edit Learner Modal */}
      {isAddModalOpen && (
        <LearnerFormModal
          learner={editingLearner}
          onClose={() => setIsAddModalOpen(false)}
          onSave={(savedLearner) => {
            if (editingLearner) {
              const updated = learners.map(l => l.id === savedLearner.id ? savedLearner : l);
              persistLearners(updated);
            } else {
              const updated = [savedLearner, ...learners];
              persistLearners(updated);
            }
            setIsAddModalOpen(false);
          }}
        />
      )}

      {isTransferInModalOpen && (
        <TransferInModal
          isOpen={isTransferInModalOpen}
          onClose={() => setIsTransferInModalOpen(false)}
          onTransferInComplete={(newL) => {
            const updated = [newL, ...learners];
            persistLearners(updated);
          }}
        />
      )}

      {/* Admin Password Modal for Deleting Learners */}
      {showPasswordModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm animate-fadeIn">
          <div className="bg-white dark:bg-slate-900 rounded-3xl p-6 sm:p-8 max-w-md w-full shadow-2xl border border-slate-100 dark:border-slate-800 space-y-6">
            <div className="flex items-center justify-between">
              <div className="w-12 h-12 rounded-2xl bg-rose-50 dark:bg-rose-950/50 text-rose-600 flex items-center justify-center">
                <Trash2 className="w-6 h-6" />
              </div>
              <button
                onClick={() => {
                  setShowPasswordModal(false);
                  setDeleteTargetIds([]);
                  setAdminPasswordInput('');
                  setPasswordError('');
                }}
                className="text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 p-2"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-2">
              <h3 className="text-lg font-black text-slate-900 dark:text-white">Admin Authentication Required</h3>
              <p className="text-sm text-slate-500 dark:text-slate-400">
                Enter Admin Password to permanently delete {deleteTargetIds.length} learner(s).
              </p>
            </div>

            <div className="space-y-3">
              <label className="text-xs font-bold text-slate-700 dark:text-slate-300 uppercase tracking-wider">
                Admin Password
              </label>
              <input
                type="password"
                placeholder="Enter administrator password..."
                value={adminPasswordInput}
                onChange={(e) => {
                  setAdminPasswordInput(e.target.value);
                  if (passwordError) setPasswordError('');
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') handleConfirmDelete();
                }}
                autoFocus
                className="w-full px-4 py-3 bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 rounded-xl text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-rose-500 placeholder-slate-400"
              />
              {passwordError && (
                <p className="text-xs font-semibold text-rose-600 flex items-center gap-1 mt-1">
                  {passwordError}
                </p>
              )}
            </div>

            <div className="flex items-center justify-end gap-3 pt-2">
              <button
                onClick={() => {
                  setShowPasswordModal(false);
                  setDeleteTargetIds([]);
                  setAdminPasswordInput('');
                  setPasswordError('');
                }}
                className="px-5 py-2.5 rounded-xl text-sm font-semibold text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-all"
              >
                Cancel
              </button>
              <button
                onClick={handleConfirmDelete}
                className="px-5 py-2.5 rounded-xl text-sm font-semibold bg-rose-600 hover:bg-rose-700 text-white shadow-lg shadow-rose-200 dark:shadow-none transition-all"
              >
                Confirm Delete
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// Inline Form Modal for Adding / Editing Learner
function LearnerFormModal({ learner, onClose, onSave }: { learner: Learner | null; onClose: () => void; onSave: (l: Learner) => void }) {
  const [availableGrades, setAvailableGrades] = useState<string[]>([
    'PP1', 'PP2', 'Grade 1', 'Grade 2', 'Grade 3', 'Grade 4', 'Grade 5', 'Grade 6', 'Grade 7', 'Grade 8', 'Grade 9'
  ]);
  const [gradeStreamsMap, setGradeStreamsMap] = useState<Record<string, string[]>>({});

  // Helper to compute cohort joining year and random 4-char alphanumeric admission number
  const computeNextAdmissionNo = (targetGrade: string) => {
    try {
      const stored = localStorage.getItem('munyaka_learners') || localStorage.getItem('school_learners_data');
      const allLearners: Learner[] = stored ? JSON.parse(stored) : [];
      const res = generateUniqueCohortAdmissionNumber(targetGrade, allLearners);
      return res.admissionNumber;
    } catch (e) {
      const res = generateUniqueCohortAdmissionNumber(targetGrade, []);
      return res.admissionNumber;
    }
  };

  const [formData, setFormData] = useState<Learner>(() => {
    const initialGrade = learner?.grade || learner?.gradeLevel || 'Grade 4';
    return {
      id: learner?.id || `MUN-${Math.floor(1000 + Math.random() * 9000)}-${new Date().getFullYear()}`,
      admissionNumber: learner?.admissionNumber || learner?.admissionNo || (learner ? '' : computeNextAdmissionNo(initialGrade)),
      assessmentNumber: learner?.assessmentNumber || learner?.assessmentNo || `ASSESS-${Math.floor(1000 + Math.random() * 9000)}`,
      fullName: learner?.fullName || learner?.name || '',
      grade: initialGrade,
      stream: learner?.stream || 'East',
      gender: learner?.gender || 'Female',
      parentName: learner?.parentName || '',
      phoneNumber: learner?.phoneNumber || '',
      dob: learner?.dob || '2016-01-01',
      location: learner?.location || 'Eldoret'
    };
  });

  // When grade changes for a new learner, auto-update admission number if not edited
  useEffect(() => {
    if (!learner) {
      const newAdm = computeNextAdmissionNo(formData.grade || 'Grade 4');
      setFormData(prev => ({ ...prev, admissionNumber: newAdm }));
    }
  }, [formData.grade, learner]);

  useEffect(() => {
    try {
      const stored = localStorage.getItem('munyaka_grades_streams') || localStorage.getItem('munyaka_grades');
      if (stored) {
        const parsed = JSON.parse(stored);
        if (Array.isArray(parsed)) {
          const gradesSet: string[] = [];
          const map: Record<string, string[]> = {};
          parsed.forEach((item: any) => {
            const gName = item.name || item.grade || item.title;
            if (gName) {
              gradesSet.push(gName);
              const streamsArr = item.streams || item.streamList || item.streamNames || ['East', 'West', 'North', 'South'];
              map[gName] = Array.isArray(streamsArr) ? streamsArr.map((s: any) => typeof s === 'string' ? s : (s.name || s.stream)) : ['East', 'West'];
            }
          });
          if (gradesSet.length > 0) {
            setAvailableGrades(gradesSet);
            setGradeStreamsMap(map);
          }
        }
      }
    } catch (e) {
      console.error("Failed to load grades & streams", e);
    }
  }, []);

  const currentStreams = useMemo(() => {
    const gradeKey = formData.grade || '';
    if (gradeStreamsMap[gradeKey] && gradeStreamsMap[gradeKey].length > 0) {
      return gradeStreamsMap[gradeKey];
    }
    return ['East', 'West', 'North', 'South', 'Green', 'Blue', 'Red'];
  }, [formData.grade, gradeStreamsMap]);

  useEffect(() => {
    if (currentStreams.length > 0 && !currentStreams.includes(formData.stream || '')) {
      setFormData(prev => ({ ...prev, stream: currentStreams[0] }));
    }
  }, [formData.grade, currentStreams]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!formData.fullName?.trim()) {
      alert("Please enter the learner's full name.");
      return;
    }

    // Strict duplicate check: block if this Assessment / Birth Certificate
    // number is already registered under a DIFFERENT learner record.
    const submittedAssess = String(formData.assessmentNumber || '').trim();
    if (submittedAssess) {
      const allLearners = getStoredLearnersList();
      const dup = findAssessmentBirthCertDuplicate(allLearners, submittedAssess, learner?.id);
      if (dup) {
        alert(formatAssessmentDuplicateError(dup));
        return;
      }
    }

    onSave({
      ...formData,
      name: formData.fullName,
      admissionNo: formData.admissionNumber,
      assessmentNo: formData.assessmentNumber
    });
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="bg-white dark:bg-slate-900 rounded-2xl shadow-xl max-w-lg w-full border border-slate-100 dark:border-slate-800 overflow-hidden animate-scaleUp">
        <div className="flex items-center justify-between p-6 border-b border-slate-100 dark:border-slate-800">
          <h2 className="text-xl font-bold text-slate-900 dark:text-white">
            {learner ? "Edit Learner Record" : "Register New Learner"}
          </h2>
          <button
            onClick={onClose}
            className="p-2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 rounded-xl"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-4 max-h-[80vh] overflow-y-auto">
          <div>
            <label className="block text-xs font-bold uppercase tracking-wider text-slate-500 mb-1">Full Name *</label>
            <input
              type="text"
              required
              placeholder="e.g. Amina Kiprop"
              value={formData.fullName}
              onChange={e => setFormData({ ...formData, fullName: e.target.value })}
              className="w-full px-4 py-2.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-sm focus:ring-2 focus:ring-indigo-500 text-slate-900 dark:text-white"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-bold uppercase tracking-wider text-slate-500 mb-1">Admission Number</label>
              <input
                type="text"
                value={formData.admissionNumber}
                onChange={e => setFormData({ ...formData, admissionNumber: e.target.value })}
                className="w-full px-4 py-2.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-sm font-mono focus:ring-2 focus:ring-indigo-500 text-slate-900 dark:text-white"
              />
            </div>
            <div>
              <label className="block text-xs font-bold uppercase tracking-wider text-slate-500 mb-1">Assessment / Birth Cert No.</label>
              <input
                type="text"
                value={formData.assessmentNumber}
                onChange={e => setFormData({ ...formData, assessmentNumber: e.target.value })}
                className="w-full px-4 py-2.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-sm font-mono focus:ring-2 focus:ring-indigo-500 text-slate-900 dark:text-white"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div>
              <label className="block text-xs font-bold uppercase tracking-wider text-slate-500 mb-1">Grade</label>
              <select
                value={formData.grade}
                onChange={e => setFormData({ ...formData, grade: e.target.value })}
                className="w-full px-3 py-2.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-sm text-slate-900 dark:text-white"
              >
                {availableGrades.map(g => (
                  <option key={g} value={g}>{g}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-bold uppercase tracking-wider text-slate-500 mb-1">Stream</label>
              <select
                value={formData.stream}
                onChange={e => setFormData({ ...formData, stream: e.target.value })}
                className="w-full px-3 py-2.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-sm text-slate-900 dark:text-white"
              >
                {currentStreams.map(s => (
                  <option key={s} value={s}>{s}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-bold uppercase tracking-wider text-slate-500 mb-1">Gender</label>
              <select
                value={formData.gender}
                onChange={e => setFormData({ ...formData, gender: e.target.value })}
                className="w-full px-3 py-2.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-sm text-slate-900 dark:text-white"
              >
                <option value="Female">Female</option>
                <option value="Male">Male</option>
              </select>
            </div>
          </div>

          <div>
            <label className="block text-xs font-bold uppercase tracking-wider text-slate-500 mb-1">Date of Birth / Year of Birth *</label>
            <input
              type="date"
              required
              value={formData.dob}
              onChange={e => setFormData({ ...formData, dob: e.target.value, yearOfBirth: e.target.value.substring(0, 4) })}
              className="w-full px-4 py-2.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-sm text-slate-900 dark:text-white"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-bold uppercase tracking-wider text-slate-500 mb-1">Parent / Guardian Name</label>
              <input
                type="text"
                placeholder="e.g. David Kiprop"
                value={formData.parentName}
                onChange={e => setFormData({ ...formData, parentName: e.target.value })}
                className="w-full px-4 py-2.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-sm text-slate-900 dark:text-white"
              />
            </div>
            <div>
              <label className="block text-xs font-bold uppercase tracking-wider text-slate-500 mb-1">Phone Number</label>
              <input
                type="text"
                placeholder="e.g. +254712345678"
                value={formData.phoneNumber}
                onChange={e => setFormData({ ...formData, phoneNumber: e.target.value })}
                className="w-full px-4 py-2.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-sm font-mono text-slate-900 dark:text-white"
              />
            </div>
          </div>

          <div className="flex items-center justify-end gap-3 pt-4 border-t border-slate-100 dark:border-slate-800">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2.5 text-sm font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-xl transition-all"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="px-5 py-2.5 bg-indigo-600 hover:bg-indigo-700 text-white font-semibold rounded-xl shadow-md text-sm transition-all"
            >
              {learner ? "Update Record" : "Save Learner"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
