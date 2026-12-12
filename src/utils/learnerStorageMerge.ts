// ─── Unified Learner Storage Merge Utility ──────────────────────────────────
// Combines learner records across all known localStorage keys, deduplicates by
// admission number / ID / assessment number, and provides synchronized write-through.

import {
  filterTombstoned,
  isRecordTombstoned,
  tombstonedIdsFor,
} from '@/utils/deletedTombstones';

const LEARNER_STORAGE_KEYS = [
  'munyaka_learners_directory',
  'munyaka_learners',
  'munyaka_learners_v2',
  'school_learners_data',
  'munyaka_central_db',
  'munyaka_students',
  'munyaka_master_learners',
  'munyaka_app_learners_v1'
];

export const normalizeLearnerRecord = (l: any) => {
  if (!l || typeof l !== 'object') return null;
  const fullName = String(l.fullName || l.name || l.studentName || l.learnerName || '').trim();
  if (!fullName || fullName === 'undefined undefined' || fullName === 'null null' || fullName === 'Unnamed Learner' || fullName === 'Unregistered Learner' || fullName === 'Unregistered Name') {
    return null;
  }

  const admissionNo = String(l.admissionNo || l.admissionNumber || l.admNo || l.admNumber || '').trim();
  const assessmentNo = String(l.assessmentNo || l.assessmentNumber || l.upi || '').trim();
  const id = String(l.id || l._id || l.learnerId || l.documentId || admissionNo || assessmentNo || '').trim();

  return {
    ...l,
    id: id || admissionNo || assessmentNo,
    fullName,
    admissionNo: admissionNo && admissionNo !== '—' && admissionNo !== '-' && admissionNo !== 'N/A' && admissionNo !== 'undefined' ? admissionNo : '',
    assessmentNo: assessmentNo && assessmentNo !== '—' && assessmentNo !== '-' && assessmentNo !== 'N/A' && assessmentNo !== 'undefined' ? assessmentNo : '',
  };
};

export const mergeStoredLearners = (): any[] => {
  const mergedMap = new Map<string, any>();
  // Unified tombstones: a deleted learner (any alias id/admission form)
  // can never re-enter the merged roster from a stale storage mirror.
  const tombstoneIds = tombstonedIdsFor('learners');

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
          // NOTE: deliberately NOT keying by name — two distinct learners
          // can share a name; only exact id/admission matches exclude a
          // roster record as transferred.
        });
      }
    }
  } catch {
    // ignore
  }

  for (const key of LEARNER_STORAGE_KEYS) {
    try {
      const raw = localStorage.getItem(key);
      if (!raw) continue;
      const parsed = JSON.parse(raw);
      
      let list: any[] = [];
      if (Array.isArray(parsed)) {
        list = parsed;
      } else if (parsed && typeof parsed === 'object') {
        if (Array.isArray(parsed.learners)) list = parsed.learners;
        else if (Array.isArray(parsed.students)) list = parsed.students;
        else if (Array.isArray(parsed.data)) list = parsed.data;
        else if (Array.isArray(parsed.records)) list = parsed.records;
      }

      for (const item of list) {
        const normalized = normalizeLearnerRecord(item);
        if (!normalized) continue;
        if (isRecordTombstoned('learners', normalized, tombstoneIds)) continue;

        // Check if learner is in transferred archive or has transferred status.
        // Exclusion is by exact id/admission number ONLY (case-insensitive) —
        // never by name, so a distinct learner who happens to share a name
        // with a transferred learner is never wrongly excluded or merged.
        const lid = String(normalized.id || '').trim().toLowerCase();
        const adm = String(normalized.admissionNo || normalized.admissionNumber || normalized.admNo || '').trim().toLowerCase();
        const st = String(normalized.status || normalized.enrollmentStatus || '').toLowerCase();

        if (
          archivedIds.has(lid) ||
          (adm && archivedAdmNos.has(adm)) ||
          st === 'transferred' ||
          st === 'transferred_out' ||
          st === 'archived' ||
          normalized.archived
        ) {
          continue; // Skip transferred/archived learners entirely from the active merge list
        }

        // Create a robust uniqueness key (AdmissionNo first, then ID, then
        // AssessmentNo). Records with NO identifier at all get a unique
        // per-record key — they are never merged with another learner by
        // name, since two distinct learners can share a name.
        const uniqueKey = adm
          ? `adm_${adm}`
          : (normalized.assessmentNo
            ? `assess_${normalized.assessmentNo}`
            : (lid && lid.length > 3 ? `id_${lid}` : `noid_${mergedMap.size}_${lid || 'x'}`));

        // If we already have this record, merge properties (keeping non-empty fields)
        if (mergedMap.has(uniqueKey)) {
          const existing = mergedMap.get(uniqueKey);
          mergedMap.set(uniqueKey, {
            ...existing,
            ...normalized,
            grade: normalized.grade || existing.grade,
            stream: normalized.stream || existing.stream,
            gender: normalized.gender || existing.gender,
            guardianPhone: normalized.guardianPhone || existing.guardianPhone || existing.parentPhone,
            feesBalance: normalized.feesBalance !== undefined ? normalized.feesBalance : existing.feesBalance,
          });
        } else {
          mergedMap.set(uniqueKey, normalized);
        }
      }
    } catch (e) {
      console.error(`[mergeStoredLearners] Error reading key ${key}:`, e);
    }
  }

  return Array.from(mergedMap.values());
};

export const saveMergedLearners = (learners: any[]) => {
  try {
    // Unified tombstones bind every write: a deleted learner can never be
    // re-persisted by a stale component state or a sync merge.
    const valid = filterTombstoned(
      'learners',
      (learners || []).map(normalizeLearnerRecord).filter(Boolean) as any[],
    );

    // ── NON-DESTRUCTIVE GUARD ──────────────────────────────────────────────
    // If the incoming list is empty but existing data is non-empty, BLOCK
    // the write. This prevents a transient empty state (e.g. a component
    // mounting before hydration) from wiping all learners.
    if (valid.length === 0) {
      const existing = mergeStoredLearners();
      if (existing.length > 0) {
        console.warn(
          `[saveMergedLearners] BLOCKED empty write — ${existing.length} existing learner(s) preserved.`,
        );
        return;
      }
    }

    // Merge with existing records by id/admissionNo to preserve fields that
    // the incoming payload may not carry (transfer flags, stream, grade,
    // teacher assignments, etc.). Records without any identifier are kept
    // as distinct entries — never merged by name.
    const existing = mergeStoredLearners();
    const mergedMap = new Map<string, any>();
    const identityOf = (rec: any): string =>
      String(rec.admissionNo || rec.admissionNumber || rec.admNo || rec.id || '').trim().toLowerCase();
    for (const rec of existing) {
      const key = identityOf(rec);
      if (key) mergedMap.set(key, rec);
      else mergedMap.set(`noid_existing_${mergedMap.size}`, rec);
    }
    for (const rec of valid) {
      const key = identityOf(rec);
      if (key && mergedMap.has(key)) {
        const prev = mergedMap.get(key);
        mergedMap.set(key, {
          ...prev,
          ...rec,
          // Preserve transfer/archive flags from the existing record when
          // the incoming record doesn't explicitly set them.
          status: rec.status || prev.status,
          isTransferred: rec.isTransferred ?? prev.isTransferred,
          archived: rec.archived ?? prev.archived,
          transferDate: rec.transferDate || prev.transferDate,
          stream: rec.stream || prev.stream,
          grade: rec.grade || prev.grade,
          classTeacher: rec.classTeacher || prev.classTeacher,
          teacherId: rec.teacherId || prev.teacherId,
        });
      } else if (key) {
        mergedMap.set(key, rec);
      } else {
        // No identifier — keep as a distinct record, never merge by name.
        mergedMap.set(`noid_incoming_${mergedMap.size}`, rec);
      }
    }
    const finalList = Array.from(mergedMap.values());
    const serialized = JSON.stringify(finalList);

    // Write to all primary keys to guarantee cross-component and offline sync
    localStorage.setItem('munyaka_learners_directory', serialized);
    localStorage.setItem('munyaka_learners', serialized);
    localStorage.setItem('munyaka_learners_v2', serialized);
    localStorage.setItem('school_learners_data', serialized);
    localStorage.setItem('munyaka_students', serialized);

    // Also update central db wrapper if present
    try {
      const centralRaw = localStorage.getItem('munyaka_central_db');
      const centralDb = centralRaw ? JSON.parse(centralRaw) : {};
      centralDb.learners = finalList;
      centralDb.students = finalList;
      centralDb.lastUpdated = new Date().toISOString();
      localStorage.setItem('munyaka_central_db', JSON.stringify(centralDb));
    } catch {}

    window.dispatchEvent(new Event('munyaka_learners_updated'));
    window.dispatchEvent(new Event('munyaka:data-changed'));
    window.dispatchEvent(new Event('storage'));
  } catch (e) {
    console.error('[saveMergedLearners] Failed to save learners:', e);
  }
};
