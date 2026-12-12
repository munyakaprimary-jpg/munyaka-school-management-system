/**
 * staffTombstones.ts — Deleted-staff tombstones.
 *
 * When a staff member is deleted, every identifier that could resurrect
 * them (id, staffId, email, TSC number, national ID, access code, phone,
 * canonical Firestore doc id) is recorded in `deletedStaffTombstones`.
 * Every read path that can re-introduce staff records — startup seeding,
 * Firestore sync pulls, the protected-key anti-wipe merge in
 * persistentStore, backup snapshots, and the various staff getters —
 * filters tombstoned records out, so a deleted person (notably the
 * synthetic `staff@munyaka.sc.ke` / "Unnamed Staff" record that sync
 * defaults used to fabricate) can never come back.
 *
 * Tombstones are cleared only when the same person is manually re-added
 * (see `clearTombstonesForRecord`), never by a sync merge.
 *
 * This module is intentionally dependency-free (no imports from services
 * that import it) so it can be used safely from the storage layer.
 */

export const DELETED_STAFF_TOMBSTONES_KEY = 'deletedStaffTombstones';

/** Every localStorage key that can hold staff / auth-user records. */
export const STAFF_STORAGE_KEYS = [
  'munyaka_staff',
  'munyaka_staff_v2',
  'munyaka_staff_directory',
  'munyaka_staff_db',
  'munyaka_staff_registry',
  'munyaka_staff_master',
  'munyaka_staff_master_v2',
  'munyaka_master_staff_list',
  'munyaka_staff_backup',
  'munyaka_staff_prereg',
  'munyaka_staff_members',
  'staff_registry',
  'staff_list',
  'staff',
  'teachers',
  'employees',
  'staff_registry_data',
  'munyaka_user_accounts',
  'munyaka_users',
  'munyaka_system_users',
  'cloud_users',
] as const;

/** Keys whose values are staff arrays (used by the anti-wipe merge guard). */
export const STAFF_ARRAY_KEYS: ReadonlySet<string> = new Set<string>([
  'munyaka_staff',
  'munyaka_staff_v2',
  'munyaka_staff_directory',
  'munyaka_staff_db',
  'munyaka_staff_registry',
  'munyaka_staff_master',
  'munyaka_staff_master_v2',
  'munyaka_master_staff_list',
  'munyaka_staff_backup',
  'munyaka_staff_prereg',
  'munyaka_staff_members',
  'staff_registry',
  'staff_list',
  'staff',
  'teachers',
  'employees',
  'staff_registry_data',
  'munyaka_user_accounts',
  'cloud_users',
]);

export interface StaffTombstone {
  /** Normalized (trimmed, lowercased) identifiers of the deleted person. */
  ids: string[];
  emails: string[];
  deletedAt: string;
}

const norm = (v: unknown): string => String(v ?? '').trim().toLowerCase();

/** Fields that identify a staff record across the many legacy schemas. */
const ID_FIELDS = [
  'id',
  'staffId',
  'staff_id',
  'canonicalId',
  'canonical_id',
  'userId',
  'uid',
  'tscNumber',
  'tsc_number',
  'tscNo',
  'nationalId',
  'national_id',
  'id_no',
  'idNo',
  'accessCode',
  'code',
  'teacherCode',
  'tempAccessCode',
  'access_key',
  'ref',
  'pin',
  'phone',
  'phoneNumber',
] as const;

const EMAIL_FIELDS = ['email', 'domainEmail', 'username', 'userEmail'] as const;

/**
 * Collect every normalized identifier for a staff-like record.
 * `ids` holds non-email identifiers; `emails` holds email-shaped values
 * (plus the bare username part, so `staff` matches `staff@munyaka.sc.ke`).
 */
export function collectStaffIdentifiers(record: any): { ids: string[]; emails: string[] } {
  const ids = new Set<string>();
  const emails = new Set<string>();
  if (!record || typeof record !== 'object') return { ids: [], emails: [] };

  for (const field of ID_FIELDS) {
    const v = norm((record as any)[field]);
    if (v) ids.add(v);
  }
  for (const field of EMAIL_FIELDS) {
    const v = norm((record as any)[field]);
    if (!v) continue;
    emails.add(v);
    const local = v.split('@')[0];
    if (local) emails.add(local);
  }
  // A phone stored under `id` etc. is already covered; also treat any
  // email-shaped id value as an email.
  for (const v of Array.from(ids)) {
    if (v.includes('@')) {
      emails.add(v);
      const local = v.split('@')[0];
      if (local) emails.add(local);
    }
  }
  return { ids: Array.from(ids), emails: Array.from(emails) };
}

export function readStaffTombstones(): StaffTombstone[] {
  try {
    const raw = localStorage.getItem(DELETED_STAFF_TOMBSTONES_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (t: any) => t && typeof t === 'object' && (Array.isArray(t.ids) || Array.isArray(t.emails)),
    );
  } catch {
    return [];
  }
}

function writeStaffTombstones(list: StaffTombstone[]): void {
  try {
    localStorage.setItem(DELETED_STAFF_TOMBSTONES_KEY, JSON.stringify(list));
  } catch {
    /* quota — tombstones are best-effort but critical; ignore failures */
  }
}

/** Record a deleted staff member's identifiers so they can never re-seed. */
export function addStaffTombstone(record: any): StaffTombstone | null {
  const { ids, emails } = collectStaffIdentifiers(record);
  if (ids.length === 0 && emails.length === 0) return null;
  const tombstone: StaffTombstone = {
    ids,
    emails,
    deletedAt: new Date().toISOString(),
  };
  const existing = readStaffTombstones();
  // Merge into an existing tombstone for the same person if one matches.
  const idx = existing.findIndex((t) => tombstoneMatchesRecord(t, record));
  if (idx >= 0) {
    existing[idx] = {
      ids: Array.from(new Set([...(existing[idx].ids || []), ...ids])),
      emails: Array.from(new Set([...(existing[idx].emails || []), ...emails])),
      deletedAt: tombstone.deletedAt,
    };
  } else {
    existing.push(tombstone);
  }
  writeStaffTombstones(existing);
  return tombstone;
}

/** True when any tombstone matches this record by id or email (case-insensitive). */
export function tombstoneMatchesRecord(tombstone: StaffTombstone, record: any): boolean {
  if (!record || typeof record !== 'object') return false;
  const { ids, emails } = collectStaffIdentifiers(record);
  const tIds = new Set((tombstone.ids || []).map(norm).filter(Boolean));
  const tEmails = new Set((tombstone.emails || []).map(norm).filter(Boolean));
  if (ids.some((v) => tIds.has(v) || tEmails.has(v))) return true;
  if (emails.some((v) => tEmails.has(v) || tIds.has(v))) return true;
  return false;
}

/** True when the record belongs to a deleted staff member. */
export function isTombstonedStaff(record: any, tombstones?: StaffTombstone[]): boolean {
  if (!record || typeof record !== 'object') return false;
  const list = tombstones ?? readStaffTombstones();
  if (list.length === 0) return false;
  return list.some((t) => tombstoneMatchesRecord(t, record));
}

/** Drop tombstoned records from a list (returns a new array). */
export function filterTombstonedStaff<T>(list: T[], tombstones?: StaffTombstone[]): T[] {
  if (!Array.isArray(list) || list.length === 0) return list;
  const stones = tombstones ?? readStaffTombstones();
  if (stones.length === 0) return list;
  return list.filter((rec) => !isTombstonedStaff(rec, stones));
}

/**
 * Clear tombstones matching a record — called ONLY when a person is
 * manually re-added/registered, so a deliberate re-add is never blocked.
 */
export function clearTombstonesForRecord(record: any): void {
  if (!record || typeof record !== 'object') return;
  const existing = readStaffTombstones();
  if (existing.length === 0) return;
  const kept = existing.filter((t) => !tombstoneMatchesRecord(t, record));
  if (kept.length !== existing.length) writeStaffTombstones(kept);
}

/**
 * True when the record is the synthetic placeholder that sync defaults
 * fabricate for nameless staff (`staff@munyaka.sc.ke` / "Unnamed Staff").
 * Such records are never real people and must never be seeded or synced.
 */
export function isSyntheticPlaceholderStaff(record: any): boolean {
  if (!record || typeof record !== 'object') return false;
  const email = norm(record.email || record.domainEmail);
  const name = norm(record.name || record.fullName || record.staffName);
  const emailLocal = email.split('@')[0];
  if (email === 'staff@munyaka.sc.ke' || emailLocal === 'staff') {
    // `staff@…` with no real name is the fabricated placeholder. A real
    // person literally named e.g. "Staff" is vanishingly unlikely, and
    // the placeholder is exactly what users report as undeletable.
    if (!name || name === 'unnamed staff' || name === 'staff member' || name === 'staff') {
      return true;
    }
  }
  return false;
}

/** Filter out both tombstoned and synthetic-placeholder staff records. */
export function filterDeletedStaff<T>(list: T[], tombstones?: StaffTombstone[]): T[] {
  if (!Array.isArray(list)) return list;
  return filterTombstonedStaff(list, tombstones).filter(
    (rec) => !isSyntheticPlaceholderStaff(rec),
  );
}

/**
 * The currently signed-in user (from any of the session keys), used to
 * block deleting your own account. Returns null when nobody is signed in.
 */
export function getCurrentSessionUser(): any | null {
  const keys = [
    'munyaka_current_user',
    'munyaka_session',
    'munyaka_auth_user',
    'munyaka_current_staff',
    'munyaka_user',
    'munyaka_admin_session',
  ];
  for (const key of keys) {
    try {
      const raw = localStorage.getItem(key);
      if (!raw) continue;
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && Object.keys(parsed).length > 0) {
        return parsed;
      }
    } catch {
      /* try next key */
    }
  }
  return null;
}

/** True when the record is the currently signed-in user (by id or email). */
export function isCurrentSessionStaff(record: any): boolean {
  const current = getCurrentSessionUser();
  if (!current || !record || typeof record !== 'object') return false;
  const cur = collectStaffIdentifiers(current);
  const rec = collectStaffIdentifiers(record);
  const curIds = new Set([...cur.ids, ...cur.emails]);
  const recIds = new Set([...rec.ids, ...rec.emails]);
  for (const v of recIds) {
    if (curIds.has(v)) return true;
  }
  return false;
}
