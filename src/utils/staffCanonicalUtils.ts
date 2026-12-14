/**
 * Canonical Staff ID and Schema Standardization Utility
 * ====================================================
 * 
 * This module provides:
 * 1. getCanonicalStaffId() - deterministic document ID generation
 * 2. toFlatStaffSchema() - flat root schema for Firestore writes
 * 3. deduplicateStaffRecords() - backward-compatible dedup with legacy support
 */

import { deriveLegacyAllocationFields, normalizeAllocationRules } from '@/utils/staffAllocationRules';
import { extractSubjectLabels } from '@/utils/subjectLabels';

/**
 * Generates a deterministic canonical document ID for a staff record in Firestore.
 * Prefers TSC number, falling back to staffId, email, or name.
 * Always returns format: staff_tsc_XXX, staff_id_XXX, staff_email_XXX, or staff_name_XXX
 */
export function getCanonicalStaffId(staffRecord: {
  tscNumber?: string;
  tsc_number?: string;
  staffId?: string;
  staff_id?: string;
  email?: string;
  name?: string;
  fullName?: string;
  id?: string;
}): string {
  const tsc = String(staffRecord.tscNumber || staffRecord.tsc_number || '').trim().toUpperCase();
  if (tsc && tsc !== 'N/A' && tsc !== 'PENDING') {
    const cleanTsc = tsc.replace(/[^a-zA-Z0-9_-]/g, '_');
    return `staff_tsc_${cleanTsc}`;
  }

  const staffId = String(staffRecord.staffId || staffRecord.staff_id || '').trim().toUpperCase();
  if (staffId && staffId !== 'N/A') {
    const cleanId = staffId.replace(/[^a-zA-Z0-9_-]/g, '_');
    return `staff_id_${cleanId}`;
  }

  const email = String(staffRecord.email || '').trim().toLowerCase();
  if (email) {
    const cleanEmail = email.replace(/[^a-zA-Z0-9_.-]/g, '_');
    return `staff_email_${cleanEmail}`;
  }

  const name = String(staffRecord.name || staffRecord.fullName || staffRecord.id || 'unnamed').trim().toLowerCase();
  const cleanName = name.replace(/[^a-zA-Z0-9_.-]/g, '_');
  return `staff_name_${cleanName}`;
}

/**
 * ── Unified staff credential ────────────────────────────────────────────────
 * `accessCode` (MUN-XXXX format, e.g. MUN-4L2L) is the ONLY credential field
 * on a staff record. Legacy dual fields (`password`, `portalPassword`,
 * `generatedPassword`, `temp_password`, `tempPassword`, `defaultPassword`,
 * `tempAccessCode`, `code`, `teacherCode`, `pin`, `accessKey`, …) are read
 * exactly once during normalization — a legacy `password` with no
 * `accessCode` is promoted into `accessCode` — and then stripped so no
 * consumer (cards, login, exports, sync) can ever surface a second,
 * divergent credential again.
 */
export const LEGACY_STAFF_CREDENTIAL_FIELDS = [
  'password',
  'portalPassword',
  'generatedPassword',
  'temp_password',
  'tempPassword',
  'defaultPassword',
  'tempAccessCode',
  'code',
  'teacherCode',
  'pin',
  'accessKey',
  'access_key',
  'ref',
] as const;

/** Resolve the single canonical access code from any staff-shaped record. */
export function resolveStaffAccessCode(staff: any): string {
  if (!staff || typeof staff !== 'object') return '';
  const candidates = [
    staff.accessCode,
    staff.code,
    staff.teacherCode,
    staff.tempAccessCode,
    staff.pin,
    staff.password,
    staff.portalPassword,
    staff.generatedPassword,
    staff.temp_password,
    staff.tempPassword,
    staff.defaultPassword,
    staff.accessKey,
    staff.access_key,
    staff.ref,
  ];
  for (const c of candidates) {
    const v = String(c ?? '').trim();
    if (v) return v;
  }
  return '';
}

/**
 * Normalize a staff record so `accessCode` is its ONLY credential field.
 * Legacy `password`-only records are migrated once (password → accessCode);
 * every stale dual credential field is deleted from the returned copy.
 * Never mutates the input. If no credential exists anywhere, `accessCode`
 * is left unset so callers can apply their own deterministic fallback.
 */
export function normalizeStaffCredential<T extends Record<string, any>>(staff: T): T {
  if (!staff || typeof staff !== 'object') return staff;
  const accessCode = resolveStaffAccessCode(staff);
  const clean: Record<string, any> = { ...(staff as Record<string, any>) };
  for (const field of LEGACY_STAFF_CREDENTIAL_FIELDS) {
    delete clean[field];
  }
  if (accessCode) {
    clean.accessCode = accessCode;
  }
  return clean as T;
}

/**
 * Normalize a staff record's subject fields to clean text labels.
 * `subjects` / `learningAreas` / `teachingSubjects` / `assignedSubjects`
 * may arrive as strings, `{ name }`-style objects, or polluted with the
 * literal `"[object Object]"` from an earlier `String(object)` coercion;
 * `extractSubjectLabels` reduces all of them to a deduplicated `string[]`.
 * Fields that are absent stay absent; a field that was present but cleans
 * down to nothing is written back as an empty array so the residue is
 * removed from storage on the next save/sync.
 */
export function normalizeStaffSubjectLabels<T extends Record<string, any>>(staff: T): T {
  if (!staff || typeof staff !== 'object') return staff;
  const clean: Record<string, any> = { ...(staff as Record<string, any>) };
  const subjectFields = ['subjects', 'learningAreas', 'teachingSubjects', 'assignedSubjects'] as const;
  for (const field of subjectFields) {
    if (field in clean && clean[field] !== undefined) {
      clean[field] = extractSubjectLabels(clean[field]);
    }
  }
  if ('subject' in clean && clean.subject !== undefined) {
    const labels = extractSubjectLabels(clean.subject);
    clean.subject = labels[0] || '';
  }
  return clean as T;
}

/** Normalize a list of staff records (load / save / backup-import boundary). */
export function normalizeStaffList<T extends Record<string, any>>(list: T[]): T[] {
  if (!Array.isArray(list)) return list;
  return list.map((s) => (s && typeof s === 'object' ? normalizeStaffSubjectLabels(normalizeStaffCredential(s)) : s));
}

/**
 * Compare an entered credential against the stored `accessCode`.
 * Trimmed; case-insensitive for MUN-XXXX codes, exact for custom codes.
 */
export function matchesStaffAccessCode(storedAccessCode: string, entered: string): boolean {
  const stored = String(storedAccessCode || '').trim();
  const clean = String(entered || '').trim();
  if (!stored || !clean) return false;
  if (/^MUN-[A-Z0-9]+$/i.test(stored)) {
    return stored.toUpperCase() === clean.toUpperCase();
  }
  return stored === clean;
}

/**
 * Standardizes a staff record into a flat root schema for Firestore writes.
 * All core fields are written directly at the root level - NO nested rawPayload wrapping.
 * Uses merge: true to preserve existing data.
 * The ONLY credential written is `accessCode` — legacy password fields are
 * migrated into it (once) and never re-emitted.
 */
export function toFlatStaffSchema(staff: any): Record<string, any> {
  const canonicalId = getCanonicalStaffId(staff);
  const exactRole = staff.role || staff.category || staff.designation || staff.assignedRole || 'Subject Teacher';
  const accessCode = resolveStaffAccessCode(staff) || `MUN-${Math.floor(1000 + Math.random() * 9000)}`;
  // Independent allocation rules are the structured source of truth; every
  // flat field is derived from them so cards/timetables/mark-entry keep
  // working. Records without rules keep their existing flat fields.
  const derived = deriveLegacyAllocationFields(normalizeAllocationRules(staff.allocationRules));
  const hasRules = derived.allocationRules.length > 0;

  return {
    // Core canonical ID
    id: staff.id || canonicalId,
    canonicalId,

    // Root-level flat schema fields (NO rawPayload wrapper)
    name: staff.name || staff.fullName || 'Staff Member',
    email: staff.email || '',
    phone: staff.phone || staff.phoneNumber || '',
    category: staff.category || 'Subject Teacher',
    designation: staff.designation || staff.title || staff.category || 'Subject Teacher',
    // Single canonical credential — no password/portalPassword/generatedPassword/code mirrors
    accessCode,

    // Role & system fields
    assignedRole: staff.assignedRole || staff.role || staff.rbacRole || 'subject_teacher',
    systemRole: staff.systemRole || staff.rbacRole || 'subject_teacher',
    tscNumber: staff.tscNumber || staff.tsc_number || '',
    nationalId: staff.nationalId || staff.id_no || '',

    // Assignment data — structured rules + derived flat arrays (no nesting
    // beyond rule objects; arrays inside rule objects are Firestore-safe).
    allocationRules: derived.allocationRules,
    allocations: hasRules ? derived.allocations : (Array.isArray(staff.allocations) ? staff.allocations : []),
    subjectAssignments: hasRules ? derived.subjectAssignments : (Array.isArray(staff.subjectAssignments) ? staff.subjectAssignments : (Array.isArray(staff.allocations) ? staff.allocations : [])),
    assignedClasses: hasRules ? derived.assignedClasses : (Array.isArray(staff.assignedClasses) ? staff.assignedClasses : (staff.assignedGrade ? [staff.assignedGrade] : [])),
    assignedGrades: hasRules ? derived.assignedGrades : (Array.isArray(staff.assignedGrades) ? staff.assignedGrades : (Array.isArray(staff.assignedClasses) ? staff.assignedClasses : (staff.assignedGrade ? [staff.assignedGrade] : []))),
    assignedStreams: hasRules ? derived.assignedStreams : (Array.isArray(staff.assignedStreams) ? staff.assignedStreams : (staff.assignedStream ? [staff.assignedStream] : [])),
    streams: hasRules ? derived.streams : (Array.isArray(staff.streams) ? staff.streams : (Array.isArray(staff.assignedStreams) ? staff.assignedStreams : [])),
    subjects: hasRules ? derived.subjects : extractSubjectLabels(staff.subjects),
    learningAreas: hasRules ? derived.learningAreas : (extractSubjectLabels(staff.learningAreas).length > 0 ? extractSubjectLabels(staff.learningAreas) : extractSubjectLabels(staff.subjects)),
    teachingSubjects: hasRules ? derived.teachingSubjects : (extractSubjectLabels(staff.teachingSubjects).length > 0 ? extractSubjectLabels(staff.teachingSubjects) : extractSubjectLabels(staff.subjects)),

    // Homeroom data
    homeroomGrade: staff.homeroomGrade || staff.assignedGrade || '',
    homeroomStream: staff.homeroomStream || staff.assignedStream || '',

    // Status & metadata
    status: staff.status || 'Active',
    loginEnabled: staff.loginEnabled !== false,
    updatedAt: new Date().toISOString()
  };
}

/**
 * Deduplicates a list of staff records by email or tscNumber,
 * preferring canonical/flat records over legacy prefixed documents.
 * Merges properties when duplicates are found.
 */
export function deduplicateStaffRecords(list: any[]): any[] {
  const map = new Map<string, any>();

  // Sort to prioritize flat records over legacy rawPayload-wrapped or duplicate prefixed docs
  const sorted = [...list].sort((a, b) => {
    const aIsFlat = a && !a.rawPayload ? 1 : 0;
    const bIsFlat = b && !b.rawPayload ? 1 : 0;
    return bIsFlat - aIsFlat;
  });

  sorted.forEach(staff => {
    if (!staff) return;

    const emailKey = String(staff.email || '').trim().toLowerCase();
    const tscKey = String(staff.tscNumber || staff.tsc_number || '').trim().toUpperCase();
    const idKey = String(staff.id || staff.staffId || staff.staff_id || '').trim();

    // Use the first available canonical key
    const primaryKey = emailKey || tscKey || idKey;
    if (!primaryKey) return;

    if (!map.has(primaryKey)) {
      map.set(primaryKey, normalizeStaffCredential(staff));
    } else {
      // Merge properties if duplicate exists, preferring flat record data.
      // Credential: the first resolved accessCode wins (existing record is
      // the flat/canonical one); legacy password fields never survive.
      const existing = map.get(primaryKey);
      const mergedAccessCode = resolveStaffAccessCode(existing) || resolveStaffAccessCode(staff);
      const merged = normalizeStaffCredential({
        ...existing,
        ...staff,
        // Allocation rules win when present on either side; flat fields are
        // re-derived from them so structured + flat data never diverge.
        allocationRules: normalizeAllocationRules(staff.allocationRules).length > 0
          ? normalizeAllocationRules(staff.allocationRules)
          : normalizeAllocationRules(existing.allocationRules),
        assignedClasses: staff.assignedClasses?.length ? staff.assignedClasses : existing.assignedClasses,
        assignedStreams: staff.assignedStreams?.length ? staff.assignedStreams : existing.assignedStreams,
        allocations: staff.allocations?.length ? staff.allocations : existing.allocations,
        category: staff.category || existing.category,
        role: staff.role || existing.role,
        systemRole: staff.systemRole || existing.systemRole,
      });
      const mergedRules = normalizeAllocationRules(merged.allocationRules);
      if (mergedRules.length > 0) {
        const derived = deriveLegacyAllocationFields(mergedRules);
        merged.allocationRules = derived.allocationRules;
        merged.assignedClasses = derived.assignedClasses;
        merged.assignedGrades = derived.assignedGrades;
        merged.assignedStreams = derived.assignedStreams;
        merged.streams = derived.streams;
        merged.subjects = derived.subjects;
        merged.learningAreas = derived.learningAreas;
        merged.teachingSubjects = derived.teachingSubjects;
        merged.allocations = derived.allocations;
        merged.subjectAssignments = derived.subjectAssignments;
      }
      if (mergedAccessCode) merged.accessCode = mergedAccessCode;
      map.set(primaryKey, merged);
    }
  });

  return Array.from(map.values());
}