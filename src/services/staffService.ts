import { getCanonicalStaffId, toFlatStaffSchema, deduplicateStaffRecords, normalizeStaffCredential, normalizeStaffList, normalizeStaffSubjectLabels } from '@/utils/staffCanonicalUtils';
import { withDerivedAllocations } from '@/utils/staffAllocationRules';
import { stampStaffDirty } from '@/services/incrementalSyncEngine';

export const deduplicateStaff = (list: any[]) => {
  const seen = new Set();
  const result: any[] = [];
  const sorted = [...(list || [])].sort((a, b) => {
    const aIsFlat = a && !a.rawPayload ? 1 : 0;
    const bIsFlat = b && !b.rawPayload ? 1 : 0;
    if (aIsFlat !== bIsFlat) return bIsFlat - aIsFlat;
    const aKey = (a?.email || a?.fullName || a?.name || '').trim().toLowerCase();
    const bKey = (b?.email || b?.fullName || b?.name || '').trim().toLowerCase();
    return String(aKey).localeCompare(String(bKey));
  });
  for (const staff of sorted) {
    if (!staff) continue;
    const key = (staff.email || staff.fullName || staff.name || '').trim().toLowerCase();
    if (!key) {
      result.push(staff);
      continue;
    }
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(staff);
  }
  return result;
};

export const getStoredStaff = () => {
  try {
    const raw = localStorage.getItem('munyaka_staff');
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    // Normalize on load: accessCode only (legacy password migrated + stripped).
    // Allocation rules win; flat fields are derived so consumers stay consistent.
    const clean = normalizeStaffList(deduplicateStaff(Array.isArray(parsed) ? parsed : [])).map((s: any) => withDerivedAllocations(s));
    localStorage.setItem('munyaka_staff', JSON.stringify(clean));
    return clean;
  } catch {
    return [];
  }
};

export const saveStaffMember = (newStaff: any) => {
  const existing = getStoredStaff();
  // Stamp updatedAt + mark the canonical id dirty so the next Staff
  // Directory sync pushes ONLY this changed record (incremental sync).
  // Previously this path never stamped dirty, so profile/accessCode
  // edits made here were invisible to the delta sync.
  const normalizedNew = stampStaffDirty(normalizeStaffSubjectLabels(normalizeStaffCredential(newStaff)));
  const newKey = (normalizedNew.email || normalizedNew.fullName || normalizedNew.name || '').trim().toLowerCase();
  const idx = existing.findIndex((s: any) => {
    const sKey = (s.email || s.fullName || s.name || '').trim().toLowerCase();
    return (s.id && normalizedNew.id && s.id === normalizedNew.id) ||
           (s.accessCode && normalizedNew.accessCode && s.accessCode === normalizedNew.accessCode) ||
           (newKey && sKey === newKey);
  });
  if (idx >= 0) {
    existing[idx] = normalizeStaffSubjectLabels(normalizeStaffCredential({ ...existing[idx], ...normalizedNew }));
  } else {
    existing.push(normalizedNew);
  }
  const clean = normalizeStaffList(deduplicateStaff(existing));
  localStorage.setItem('munyaka_staff', JSON.stringify(clean));
  localStorage.setItem('munyaka_staff_backup', JSON.stringify(clean));
  window.dispatchEvent(new CustomEvent('staff-updated', { detail: clean }));
  window.dispatchEvent(new Event('storage'));
};
