import React, { useState, useEffect, useMemo } from 'react';
import { X, BookOpen, User, Calendar, Hash, ShieldCheck, Check, Search, Info } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { toast } from '@/components/ui/use-toast';
import { isTombstonedStaff } from '@/utils/staffTombstones';
import {
  filterLibraryTombstoned,
  isLibraryInventoryRecord,
} from '@/utils/deletedTombstones';

export interface IssueBookModalProps {
  isOpen: boolean;
  onClose: () => void;
  book?: {
    id?: string;
    title?: string;
    name?: string;
    bookTitle?: string;
    category?: string;
    type?: string;
    isbn?: string;
    quantity?: number;
    copies?: number;
    stock?: number;
    borrowed?: number;
  } | null;
  // When set (Teachers Portal), scopes the item list to textbooks/items in
  // this teacher's custody (staff custody records where borrower = this
  // teacher) and shows only items with a positive available balance for
  // that teacher (quantity issued to teacher minus active learner loans
  // issued by that teacher for that item). Zero hardcoded staff names.
  scopeToTeacher?: {
    name: string;
    id: string;
    staffId: string;
    userId?: string;
    email?: string;
  };
  onIssueBook?: (bookId: string, borrowerName: string, borrowerType: 'Student' | 'Staff', dueDate: string, quantity: number, grade?: string, stream?: string) => Promise<void>;
  onConfirmIssue?: (issueData: any) => void;
  onSuccess?: () => void;
}

export const IssueBookModal: React.FC<IssueBookModalProps> = ({
  isOpen,
  onClose,
  book: initialBook,
  scopeToTeacher,
  onIssueBook,
  onConfirmIssue,
  onSuccess
}) => {
  const teacherValues = useMemo(
    () => [
      scopeToTeacher?.name,
      scopeToTeacher?.id,
      scopeToTeacher?.staffId,
      scopeToTeacher?.userId,
      scopeToTeacher?.email,
    ].filter(Boolean),
    [scopeToTeacher]
  );

  const isActiveLoanModal = (c: any) => {
    const status = String(c?.status || '').toUpperCase();
    if (
      status === 'RETURNED' ||
      status === 'PARTIAL' ||
      status === 'DISPENSED' ||
      status === 'CLOSED'
    )
      return false;
    const issued = Number(c?.qty_issued ?? c?.quantity ?? c?.copies ?? 1);
    const returned = Number(c?.qty_returned ?? c?.returnedQuantity ?? 0);
    const lost = Number(c?.qty_lost ?? c?.lostQuantity ?? 0);
    return Math.max(0, issued - returned - lost) > 0;
  };

  const teacherCustodyQuantities = useMemo(() => {
    const custody: Record<string, number> = {};
    if (!scopeToTeacher) return custody;
    try {
      const raw =
        localStorage.getItem('munyaka_library_circulation') ||
        localStorage.getItem('munyaka_library_loans') ||
        '[]';
      const list = JSON.parse(raw);
      if (!Array.isArray(list)) return custody;
      list.forEach((c: any) => {
        const borrowerType = String(
          c.borrowerType || c.borrower_type || ''
        )
          .trim()
          .toLowerCase();
        const isStaffLoan =
          borrowerType === 'staff' || borrowerType === 'teacher';
        if (!isStaffLoan) return;
        const borrowerValues = [
          c.borrowerName,
          c.learnerName,
          c.borrower_name,
          c.issuedTo,
          c.borrowerId,
          c.borrower_id,
          c.staffId,
          c.staff_id,
          c.borrowerEmail,
          c.email,
        ];
        if (!teacherValues.some((v) => borrowerValues.includes(String(v)))) return;
        const title = String(
          c.bookTitle || c.title || c.book_title || ''
        ).trim();
        if (!title) return;
        const qty = Number(c.qty_issued ?? c.quantity ?? c.copies ?? 1);
        custody[title] = (custody[title] || 0) + qty;
      });
    } catch {}
    return custody;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scopeToTeacher, teacherValues]);

  const activeLearnerLoansByTeacher = useMemo(() => {
    const byItem: Record<string, number> = {};
    if (!scopeToTeacher) return byItem;
    try {
      const raw =
        localStorage.getItem('munyaka_library_circulation') ||
        localStorage.getItem('munyaka_library_loans') ||
        '[]';
      const list = JSON.parse(raw);
      if (!Array.isArray(list)) return byItem;
      const issuerFields = [
        'issuedBy',
        'issuedByName',
        'issuedByTeacher',
        'issuedByTeacherName',
        'teacherName',
        'issuerName',
        'lentBy',
        'teacher',
        'issuedById',
        'issuedByEmail',
        'teacherId',
        'issuerId',
        'issuedByTeacherId',
        'issuedByUserId',
        'issuedByStaffId',
      ];
      list.forEach((c: any) => {
        const borrowerType = String(
          c.borrowerType || c.borrower_type || ''
        )
          .trim()
          .toLowerCase();
        const isStudentLoan =
          borrowerType === 'student' ||
          borrowerType === 'learner' ||
          borrowerType === 'pupil' ||
          borrowerType === '';
        if (!isStudentLoan) return;
        const issuerValues = issuerFields.map((f) => c[f]);
        if (!teacherValues.some((v) => issuerValues.includes(String(v)))) return;
        const title = String(
          c.bookTitle || c.title || c.book_title || ''
        ).trim();
        if (!title) return;
        if (!isActiveLoanModal(c)) return;
        const qty = Math.max(
          0,
          Number(c.qty_issued ?? c.quantity ?? c.copies ?? 1) -
            Number(c.qty_returned ?? c.returnedQuantity ?? 0)
        );
        byItem[title] = (byItem[title] || 0) + qty;
      });
    } catch {}
    return byItem;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scopeToTeacher, teacherValues]);

  const [selectedBook, setSelectedBook] = useState<any>(initialBook || null);
  const [itemSearchQuery, setItemSearchQuery] = useState('');
  const [isItemDropdownOpen, setIsItemDropdownOpen] = useState(false);

  const [borrowerName, setBorrowerName] = useState('');
  const [borrowerType, setBorrowerType] = useState<'Student' | 'Staff'>('Student');
  const [grade, setGrade] = useState('');
  const [stream, setStream] = useState('');
  const [dueDate, setDueDate] = useState(() => {
    const d = new Date();
    d.setDate(d.getDate() + 14);
    return d.toISOString().split('T')[0];
  });
  const [quantity, setQuantity] = useState(1);
  const [selectedUnit, setSelectedUnit] = useState('Pieces');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [borrowerSearchQuery, setBorrowerSearchQuery] = useState('');
  const [isBorrowerDropdownOpen, setIsBorrowerDropdownOpen] = useState(false);

  // ── Real learners from existing local state / localStorage (never mock) ──
  // Mirrors the canonical learner-loading pattern used across the app
  // (LearnersDirectory / TeacherDashboard): central DB first, then the
  // known learner storage keys, deduplicated by id / admission number.
  // Empty [] when no learner records exist (clean-slate policy).
  const getAllLearners = (): any[] => {
    const list: any[] = [];
    try {
      const centralDbRaw = localStorage.getItem('munyaka_central_db');
      if (centralDbRaw) {
        const parsedDb = JSON.parse(centralDbRaw);
        if (Array.isArray(parsedDb)) list.push(...parsedDb);
        else if (Array.isArray(parsedDb?.learners)) list.push(...parsedDb.learners);
        else if (Array.isArray(parsedDb?.data?.learners)) list.push(...parsedDb.data.learners);
      }
    } catch {}
    try {
      const masterRaw = localStorage.getItem('munyaka_master_state');
      if (masterRaw) {
        const parsedMaster = JSON.parse(masterRaw);
        if (Array.isArray(parsedMaster?.learners)) list.push(...parsedMaster.learners);
        else if (Array.isArray(parsedMaster?.students)) list.push(...parsedMaster.students);
      }
    } catch {}
    for (const key of ['munyaka_learners', 'munyaka_learners_directory', 'munyaka_learners_v2', 'munyaka_students', 'students', 'learners', 'school_students', 'school_learners_data']) {
      try {
        const raw = localStorage.getItem(key);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed)) list.push(...parsed);
        }
      } catch {}
    }
    const seen = new Set<string>();
    return list.filter((l: any) => {
      if (!l) return false;
      const id = String(l?.id || l?.admissionNumber || l?.admNo || l?.admissionNo || l?.uuid || '').trim();
      const name = String(l?.name || l?.fullName || `${l?.firstName || ''} ${l?.lastName || ''}`.trim() || '').trim();
      if (!name) return false;
      const dedupeKey = id || name.toLowerCase();
      if (seen.has(dedupeKey)) return false;
      seen.add(dedupeKey);
      const st = String(l?.status || '').toLowerCase().trim();
      if (st === 'transferred' || st === 'transferred_out' || st === 'archived' || l?.archived) return false;
      return true;
    });
  };

  // Normalize grade/stream for strict matching (whitespace/case-insensitive,
  // "Grade 4" ≡ "4" ≡ "grade4"), mirroring TeacherDashboard's normalizer.
  const normalizeGradeStream = (gradeStr: string, streamStr: string) => ({
    cleanGrade: String(gradeStr || '').replace(/grade/gi, '').replace(/[^a-zA-Z0-9]/g, '').trim().toUpperCase(),
    cleanStream: String(streamStr || '').trim().toUpperCase(),
  });

  // Learners strictly matching the currently selected Grade / Class + Stream.
  const matchingLearners = useMemo(() => {
    if (borrowerType !== 'Student') return [];
    const target = normalizeGradeStream(grade, stream);
    return getAllLearners()
      .filter((l: any) => {
        const lGrade = String(l?.grade || l?.currentGrade || l?.gradeLevel || l?.class || '').trim();
        const lStream = String(l?.stream || '').trim();
        const lNorm = normalizeGradeStream(lGrade, lStream);
        return lNorm.cleanGrade === target.cleanGrade && lNorm.cleanStream === target.cleanStream;
      })
      .map((l: any) => ({
        ...l,
        displayName: String(l?.name || l?.fullName || `${l?.firstName || ''} ${l?.lastName || ''}`.trim() || '').trim(),
      }))
      .sort((a: any, b: any) => a.displayName.localeCompare(b.displayName));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [borrowerType, grade, stream, isOpen]);

  // Searchable subset of the grade+stream-filtered learners.
  const borrowerSearchMatches = useMemo(() => {
    const q = borrowerSearchQuery.trim().toLowerCase();
    if (!q) return matchingLearners;
    return matchingLearners.filter((l: any) =>
      l.displayName.toLowerCase().includes(q) ||
      String(l?.admissionNumber || l?.admNo || l?.admissionNo || l?.id || '').toLowerCase().includes(q)
    );
  }, [matchingLearners, borrowerSearchQuery]);

  // Reset the selected borrower whenever Grade / Class or Stream changes so
  // a stale cross-class selection can never carry over.
  useEffect(() => {
    setBorrowerName('');
    setBorrowerSearchQuery('');
    setIsBorrowerDropdownOpen(false);
  }, [grade, stream]);

  // Reset the selected borrower whenever Borrower Type changes so student
  // and staff selections never bleed into each other.
  useEffect(() => {
    setBorrowerName('');
    setBorrowerSearchQuery('');
    setIsBorrowerDropdownOpen(false);
  }, [borrowerType]);

  // ── Dynamic Staff Registry binding ───────────────────────────────────────
  // Loads real staff records from the existing Staff Registry localStorage
  // data (the keys StaffRegistry.tsx writes: munyaka_staff /
  // munyaka_staff_directory / munyaka_staff_db / munyaka_staff_registry,
  // plus central-DB staff). Never hardcoded mock staff; empty [] when none
  // are registered. Tombstoned (deleted) and inactive records are excluded.
  const [staffRegistryVersion, setStaffRegistryVersion] = useState(0);
  useEffect(() => {
    if (!isOpen) return;
    const refresh = () => setStaffRegistryVersion((v) => v + 1);
    window.addEventListener('storage', refresh);
    window.addEventListener('munyaka_staff_updated', refresh);
    window.addEventListener('focus', refresh);
    return () => {
      window.removeEventListener('storage', refresh);
      window.removeEventListener('munyaka_staff_updated', refresh);
      window.removeEventListener('focus', refresh);
    };
  }, [isOpen]);

  const staffRegistryMembers = useMemo(() => {
    if (borrowerType !== 'Staff') return [];
    const list: any[] = [];
    try {
      const centralDbRaw = localStorage.getItem('munyaka_central_db');
      if (centralDbRaw) {
        const parsedDb = JSON.parse(centralDbRaw);
        if (Array.isArray(parsedDb?.staff)) list.push(...parsedDb.staff);
        else if (Array.isArray(parsedDb?.teachers)) list.push(...parsedDb.teachers);
        else if (Array.isArray(parsedDb?.data?.staff)) list.push(...parsedDb.data.staff);
      }
    } catch {}
    for (const key of ['munyaka_staff', 'munyaka_staff_directory', 'munyaka_staff_db', 'munyaka_staff_registry', 'munyaka_staff_v2', 'munyaka_staff_master_v2', 'munyaka_master_staff_list', 'staff_registry', 'staff_list']) {
      try {
        const raw = localStorage.getItem(key);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed)) list.push(...parsed);
        }
      } catch {}
    }
    const seen = new Set<string>();
    return list
      .filter((s: any) => {
        if (!s || typeof s !== 'object') return false;
        const name = String(s?.name || s?.fullName || `${s?.firstName || ''} ${s?.lastName || ''}`.trim() || '').trim();
        if (!name || name.toLowerCase() === 'unnamed staff') return false;
        const st = String(s?.status || '').toLowerCase().trim();
        if (st === 'inactive' || st === 'transferred' || st === 'archived' || s?.archived) return false;
        if (isTombstonedStaff(s)) return false;
        const dedupeKey = String(s?.id || s?.staffId || s?.tscNumber || s?.email || name).trim().toLowerCase();
        if (seen.has(dedupeKey)) return false;
        seen.add(dedupeKey);
        return true;
      })
      .map((s: any) => {
        const displayName = String(s?.name || s?.fullName || `${s?.firstName || ''} ${s?.lastName || ''}`.trim() || '').trim();
        const roleLabel = String(s?.category || s?.title || s?.role || s?.designation || s?.assignedRole || '').trim();
        const tscId = String(s?.tscNumber || s?.staffId || s?.id || '').trim();
        const metaParts = [roleLabel, tscId ? `TSC: ${tscId}` : ''].filter(Boolean);
        return { ...s, displayName, metaLabel: metaParts.join(' • ') };
      })
      .sort((a: any, b: any) => a.displayName.localeCompare(b.displayName));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [borrowerType, staffRegistryVersion, isOpen]);

  // Searchable subset of the Staff Registry members.
  const staffSearchMatches = useMemo(() => {
    const q = borrowerSearchQuery.trim().toLowerCase();
    if (!q) return staffRegistryMembers;
    return staffRegistryMembers.filter((s: any) =>
      s.displayName.toLowerCase().includes(q) ||
      String(s?.metaLabel || '').toLowerCase().includes(q) ||
      String(s?.tscNumber || s?.staffId || s?.id || s?.email || '').toLowerCase().includes(q)
    );
  }, [staffRegistryMembers, borrowerSearchQuery]);

  // ── Dynamic Grades & Streams binding ─────────────────────────────────────
  // Reads the school's configured grades/streams directly from the existing
  // "Grades & Streams" localStorage store (`configured_streams`, legacy
  // mirror `munyaka_grades`) — the same store GradesStreams.tsx writes.
  // Zero hardcoded grade/stream arrays; empty [] when nothing is configured.
  // (The shared readGradesAndStreams() helper is intentionally NOT used here
  // because it seeds hardcoded defaults when the store is empty.)
  const [gradesStreamsVersion, setGradesStreamsVersion] = useState(0);
  useEffect(() => {
    if (!isOpen) return;
    const refresh = () => setGradesStreamsVersion((v) => v + 1);
    window.addEventListener('storage', refresh);
    window.addEventListener('munyaka_grades_updated', refresh);
    window.addEventListener('focus', refresh);
    return () => {
      window.removeEventListener('storage', refresh);
      window.removeEventListener('munyaka_grades_updated', refresh);
      window.removeEventListener('focus', refresh);
    };
  }, [isOpen]);

  const configuredGradesStreams = useMemo(() => {
    const keys = ['configured_streams', 'munyaka_grades', 'munyaka_grades_streams', 'munyaka_grades_streams_data', 'gradeStreamSettings', 'school_grades_streams_data'];
    let raw: any = null;
    for (const k of keys) {
      try {
        const val = localStorage.getItem(k);
        if (val) {
          const parsed = JSON.parse(val);
          if (Array.isArray(parsed) && parsed.length > 0) { raw = parsed; break; }
        }
      } catch {}
    }
    const grades: string[] = [];
    const streamsByGrade: Record<string, string[]> = {};
    if (Array.isArray(raw)) {
      const seenGrades = new Set<string>();
      raw.forEach((item: any) => {
        if (!item || typeof item !== 'object') return;
        const gName = String(item.name || item.grade || item.label || '').trim();
        if (!gName) return;
        const gKey = gName.toLowerCase();
        if (!seenGrades.has(gKey)) { seenGrades.add(gKey); grades.push(gName); }
        const rawStreams: any[] = item.streams || item.classes || [];
        const list = streamsByGrade[gName] || (streamsByGrade[gName] = []);
        const seenStreams = new Set(list.map((s) => s.toLowerCase()));
        rawStreams.forEach((s: any) => {
          const sName = String(typeof s === 'string' ? s : (s?.name ?? s?.label ?? '')).trim();
          if (sName && !seenStreams.has(sName.toLowerCase())) {
            seenStreams.add(sName.toLowerCase());
            list.push(sName);
          }
        });
      });
    }
    return { grades, streamsByGrade };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gradesStreamsVersion, isOpen]);

  const configuredGrades = configuredGradesStreams.grades;
  // Streams configured under the currently selected Grade / Class only.
  const configuredStreams = useMemo(() => {
    if (!grade) return [];
    const key = Object.keys(configuredGradesStreams.streamsByGrade).find(
      (k) => k.trim().toLowerCase() === grade.trim().toLowerCase()
    );
    return key ? configuredGradesStreams.streamsByGrade[key] : [];
  }, [configuredGradesStreams, grade]);

  // Keep selections valid against the configured store: default to the
  // first configured grade, and whenever Grade / Class changes reset Stream
  // to a valid configured stream for that grade (or empty if none). The
  // borrower reset effect above then clears "Borrower Full Name *".
  useEffect(() => {
    if (configuredGrades.length === 0) {
      if (grade) setGrade('');
      return;
    }
    const gradeStillValid = configuredGrades.some(
      (g) => g.trim().toLowerCase() === grade.trim().toLowerCase()
    );
    if (!gradeStillValid) {
      setGrade(configuredGrades[0]);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [configuredGrades]);

  useEffect(() => {
    if (configuredStreams.length === 0) {
      if (stream) setStream('');
      return;
    }
    const streamStillValid = configuredStreams.some(
      (s) => s.trim().toLowerCase() === stream.trim().toLowerCase()
    );
    if (!streamStillValid) {
      setStream(configuredStreams[0]);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [configuredStreams]);

  const getMasterInventory = (): any[] => {
    try {
      // Primary inventory key only (no fallback chain — stale mirrors
      // resurrected deleted books). Tombstoned + loan-shaped/id-less
      // ghosts are dropped. Empty inventory returns [] (clean-slate
      // policy): the old hardcoded seed items (BB RULERS / REAM PAPERS
      // / CBC MATHEMATICS GRADE 4) re-injected fake stock whenever the
      // real inventory was empty.
      const str = localStorage.getItem('munyaka_library_inventory');
      if (str) {
        const parsed = JSON.parse(str);
        if (Array.isArray(parsed)) {
          return filterLibraryTombstoned(parsed).filter(isLibraryInventoryRecord);
        }
      }
    } catch (err) {
      console.error('Failed reading inventory:', err);
    }
    return [];
  };

  useEffect(() => {
    if (isOpen) {
      const stock = getMasterInventory();
      if (initialBook) {
        setSelectedBook(initialBook);
        setItemSearchQuery(initialBook.title || initialBook.name || initialBook.bookTitle || '');
      } else if (stock.length > 0) {
        setSelectedBook(stock[0]);
        setItemSearchQuery('');
      } else {
        setSelectedBook(null);
        setItemSearchQuery('');
      }
    }
  }, [isOpen, initialBook]);

  if (!isOpen) return null;

  // ── Teacher-scoped custody filtering ─────────────────────────────────────
  // When scoped to a teacher (Teachers Portal), only list textbooks/items
  // that are in that teacher's custody (staff custody records where the
  // borrower is this teacher) and that have a positive available balance
  // for that teacher: quantity issued to teacher minus active learner loans
  // issued by that teacher for that item. Zero hardcoded staff names.

  const isConsumable = (book: any): boolean => {
    if (!book) return false;
    const category = (book.category || book.type || '').toLowerCase();
    const title = (book.title || book.name || book.bookTitle || '').toLowerCase();
    
    if (title.includes('ruler')) return false;

    const consumableKeywords = ['paper', 'ream', 'chalk', 'consumable', 'marker', 'ink', 'glue'];
    return consumableKeywords.some(keyword => category.includes(keyword) || title.includes(keyword));
  };

  // ── Teacher-scoped custody filtering ─────────────────────────────────────
  // When scoped to a teacher (Teachers Portal), only list textbooks/items
  // that are in that teacher's custody (staff custody records where the
  // borrower is this teacher) and that have a positive available balance
  // for that teacher: quantity issued to teacher minus active learner loans
  // issued by that teacher for that item. Zero hardcoded staff names.

  const isActiveLoanModal = (c: any) => {
    const status = String(c?.status || '').toUpperCase();
    if (
      status === 'RETURNED' ||
      status === 'PARTIAL' ||
      status === 'DISPENSED' ||
      status === 'CLOSED'
    )
      return false;
    const issued = Number(c?.qty_issued ?? c?.quantity ?? c?.copies ?? 1);
    const returned = Number(c?.qty_returned ?? c?.returnedQuantity ?? 0);
    const lost = Number(c?.qty_lost ?? c?.lostQuantity ?? 0);
    return Math.max(0, issued - returned - lost) > 0;
  };

  const teacherValues = useMemo(
    () => [
      scopeToTeacher?.name,
      scopeToTeacher?.id,
      scopeToTeacher?.staffId,
      scopeToTeacher?.userId,
      scopeToTeacher?.email,
    ].filter(Boolean),
    [scopeToTeacher]
  );

  // Total quantity of each item issued to this teacher by the librarian
  // (staff custody records: borrowerType staff/teacher, borrower = this teacher).
  const teacherCustodyQuantities = useMemo(() => {
    const custody: Record<string, number> = {};
    if (!scopeToTeacher) return custody;
    try {
      const raw =
        localStorage.getItem('munyaka_library_circulation') ||
        localStorage.getItem('munyaka_library_loans') ||
        '[]';
      const list = JSON.parse(raw);
      if (!Array.isArray(list)) return custody;
      list.forEach((c: any) => {
        const borrowerType = String(
          c.borrowerType || c.borrower_type || ''
        )
          .trim()
          .toLowerCase();
        const isStaffLoan =
          borrowerType === 'staff' || borrowerType === 'teacher';
        if (!isStaffLoan) return;
        const borrowerValues = [
          c.borrowerName,
          c.learnerName,
          c.borrower_name,
          c.issuedTo,
          c.borrowerId,
          c.borrower_id,
          c.staffId,
          c.staff_id,
          c.borrowerEmail,
          c.email,
        ];
        if (!teacherValues.some((v) => borrowerValues.includes(String(v)))) return;
        const title = String(
          c.bookTitle || c.title || c.book_title || ''
        ).trim();
        if (!title) return;
        const qty = Number(c.qty_issued ?? c.quantity ?? c.copies ?? 1);
        custody[title] = (custody[title] || 0) + qty;
      });
    } catch {}
    return custody;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scopeToTeacher, teacherValues]);

  // Active learner loans issued by this teacher per item title.
  const activeLearnerLoansByTeacher = useMemo(() => {
    const byItem: Record<string, number> = {};
    if (!scopeToTeacher) return byItem;
    try {
      const raw =
        localStorage.getItem('munyaka_library_circulation') ||
        localStorage.getItem('munyaka_library_loans') ||
        '[]';
      const list = JSON.parse(raw);
      if (!Array.isArray(list)) return byItem;
      const issuerFields = [
        'issuedBy',
        'issuedByName',
        'issuedByTeacher',
        'issuedByTeacherName',
        'teacherName',
        'issuerName',
        'lentBy',
        'teacher',
        'issuedById',
        'issuedByEmail',
        'teacherId',
        'issuerId',
        'issuedByTeacherId',
        'issuedByUserId',
        'issuedByStaffId',
      ];
      list.forEach((c: any) => {
        const borrowerType = String(
          c.borrowerType || c.borrower_type || ''
        )
          .trim()
          .toLowerCase();
        const isStudentLoan =
          borrowerType === 'student' ||
          borrowerType === 'learner' ||
          borrowerType === 'pupil' ||
          borrowerType === '';
        if (!isStudentLoan) return;
        const issuerValues = issuerFields.map((f) => c[f]);
        if (!teacherValues.some((v) => issuerValues.includes(String(v)))) return;
        const title = String(
          c.bookTitle || c.title || c.book_title || ''
        ).trim();
        if (!title) return;
        if (!isActiveLoanModal(c)) return;
        const qty = Math.max(
          0,
          Number(c.qty_issued ?? c.quantity ?? c.copies ?? 1) -
            Number(c.qty_returned ?? c.returnedQuantity ?? 0)
        );
        byItem[title] = (byItem[title] || 0) + qty;
      });
    } catch {}
    return byItem;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scopeToTeacher, teacherValues]);

  const masterStock = getMasterInventory();
  const searchMatches = masterStock.filter((item: any) => {
    const title = (item.title || item.name || item.bookTitle || '').toString().toLowerCase();
    const cat = (item.category || item.type || '').toString().toLowerCase();
    const isbn = (item.isbn || '').toString().toLowerCase();
    const query = (itemSearchQuery || '').toString().toLowerCase().trim();
    if (query !== '' && !title.includes(query) && !cat.includes(query) && !isbn.includes(query))
      return false;

    // Teacher scope: only items in this teacher's custody with a positive
    // available balance for that teacher.
    if (scopeToTeacher) {
      const titleStr = String(
        item.title || item.name || item.bookTitle || ''
      ).trim();
      const issuedToTeacher = teacherCustodyQuantities[titleStr] || 0;
      if (issuedToTeacher <= 0) return false;
      const availableForTeacher =
        issuedToTeacher - (activeLearnerLoansByTeacher[titleStr] || 0);
      return availableForTeacher > 0;
    }

    return true;
  });

  const stockCount = Number(selectedBook?.quantity ?? selectedBook?.copies ?? selectedBook?.stock ?? 10);
  const borrowedCount = Number(selectedBook?.borrowed ?? 0);
  let availableCopies = Math.max(0, stockCount - borrowedCount);
  // When scoped to a teacher, the available balance is the teacher's own
  // custody balance for this item, not the school-wide count.
  if (scopeToTeacher && selectedBook) {
    const titleStr = String(
      selectedBook.title || selectedBook.name || selectedBook.bookTitle || ''
    ).trim();
    const issuedToTeacher = teacherCustodyQuantities[titleStr] || 0;
    availableCopies = Math.max(
      0,
      issuedToTeacher - (activeLearnerLoansByTeacher[titleStr] || 0)
    );
  }
  const bookTitle = String(selectedBook?.title || selectedBook?.name || selectedBook?.bookTitle || 'Selected Textbook / Item');
  const bookCategory = String(selectedBook?.itemType || selectedBook?.category || selectedBook?.type || 'General Inventory');
  const bookIsbn = String(selectedBook?.isbn || 'N/A');
  const bookId = String(selectedBook?.id || `book_${Date.now()}`);
  const consumableItem = isConsumable(selectedBook);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!borrowerName.trim()) {
      toast({ title: 'Error', description: borrowerType === 'Student' ? 'Please select a learner from the selected grade and stream.' : 'Please select a staff member from the Staff Registry.', variant: 'destructive' });
      return;
    }
    if (borrowerType === 'Student' && !matchingLearners.some((l: any) => l.displayName === borrowerName.trim())) {
      toast({ title: 'Error', description: 'Selected borrower is not a learner in the selected grade and stream.', variant: 'destructive' });
      return;
    }
    if (borrowerType === 'Staff' && !staffRegistryMembers.some((s: any) => s.displayName === borrowerName.trim())) {
      toast({ title: 'Error', description: 'Selected borrower is not a staff member in the Staff Registry.', variant: 'destructive' });
      return;
    }
    if (!selectedBook) {
      toast({ title: 'Error', description: 'Please select a book / item from inventory.', variant: 'destructive' });
      return;
    }

    setIsSubmitting(true);
    try {
      const issueData = {
        bookId,
        bookTitle,
        borrowerName: borrowerName.trim(),
        borrowerType,
        dueDate: consumableItem ? 'N/A (Consumable)' : dueDate,
        quantity: Number(quantity),
        unit: selectedUnit,
        quantityFormatted: `${quantity} ${selectedUnit}`,
        grade,
        stream,
        status: consumableItem ? 'DISPENSED' : 'ISSUED',
        issuedDate: new Date().toISOString().split('T')[0]
      };

      if (onConfirmIssue) {
        onConfirmIssue(issueData);
      }
      if (onIssueBook) {
        await onIssueBook(bookId, borrowerName.trim(), borrowerType, consumableItem ? 'N/A' : dueDate, Number(quantity), grade, stream);
      }

      // Persist in localStorage circulation log
      try {
        const rawCirc = localStorage.getItem('munyaka_library_circulation') || localStorage.getItem('munyaka_library_loans') || '[]';
        const circList = JSON.parse(rawCirc);
        circList.unshift({
          id: `circ_${Date.now()}`,
          ...issueData
        });
        localStorage.setItem('munyaka_library_circulation', JSON.stringify(circList));
        localStorage.setItem('munyaka_library_loans', JSON.stringify(circList));
      } catch (err) {
        console.error('Error saving circulation record:', err);
      }

      toast({ title: 'Success', description: `Successfully ${consumableItem ? 'dispensed' : 'issued'} ${quantity} ${selectedUnit} of "${bookTitle}" to ${borrowerName.trim()}` });
      if (onSuccess) onSuccess();
      onClose();
    } catch (err: any) {
      toast({ title: 'Error', description: err?.message || 'Failed to issue item.', variant: 'destructive' });
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4 z-50 animate-fade-in overflow-y-auto">
      <div className="bg-white rounded-2xl shadow-xl max-w-lg w-full max-h-[90vh] flex flex-col overflow-hidden animate-slide-up">
        {/* Header */}
        <div className="p-5 border-b border-slate-100 bg-slate-50/70 flex items-center justify-between">
          <div>
            <h3 className="text-lg font-bold text-slate-900 flex items-center gap-2">
              <BookOpen className="w-5 h-5 text-emerald-600" /> Issue Textbook / Item
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">Search inventory and record a circulation loan.</p>
          </div>
          <button
            onClick={onClose}
            className="w-8 h-8 rounded-full border border-slate-200 hover:border-slate-300 flex items-center justify-center text-slate-400 hover:text-slate-600 bg-white transition-all text-lg font-medium"
          >
            &times;
          </button>
        </div>

        {/* Form Body Scroll Area */}
        <form onSubmit={handleSubmit} className="p-6 overflow-y-auto flex-1 space-y-4 custom-scrollbar">
          {/* Searchable Dropdown for Book Selection */}
          <div className="relative">
            <Label className="block text-xs font-semibold text-slate-600 uppercase tracking-wider mb-1">
              Select Book / Item <span className="text-rose-500">*</span>
            </Label>
            <div className="relative">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
              <Input
                type="text"
                placeholder="Search textbook / item title (e.g. storybook, atlas, mathematics)..."
                value={itemSearchQuery}
                onChange={(e) => {
                  setItemSearchQuery(e.target.value);
                  setIsItemDropdownOpen(true);
                }}
                onFocus={() => setIsItemDropdownOpen(true)}
                className="pl-9 w-full border-slate-200 rounded-xl text-sm font-medium bg-white"
              />
            </div>

            {isItemDropdownOpen && (
              <div className="absolute z-50 mt-1 w-full bg-white border border-gray-200 rounded-xl shadow-2xl max-h-60 overflow-y-auto custom-scrollbar">
                {searchMatches.length === 0 ? (
                  <div className="px-4 py-3 text-sm text-gray-500 italic">No matching textbooks / items found in inventory.</div>
                ) : (
                  searchMatches.map((book: any, idx: number) => {
                    const title = book.title || book.name || book.bookTitle || 'Untitled';
                    // Teacher scope: show this teacher's available balance for the item.
                    let avail = Number(book.quantity || book.copies || book.stock || 1);
                    if (scopeToTeacher) {
                      const titleStr = String(
                        book.title || book.name || book.bookTitle || ''
                      ).trim();
                      const issuedToTeacher = teacherCustodyQuantities[titleStr] || 0;
                      avail = Math.max(
                        0,
                        issuedToTeacher - (activeLearnerLoansByTeacher[titleStr] || 0)
                      );
                    }
                    return (
                      <div
                        key={idx}
                        onClick={() => {
                          setSelectedBook(book);
                          setItemSearchQuery('');
                          setIsItemDropdownOpen(false);
                        }}
                        className="px-4 py-2.5 hover:bg-emerald-50 cursor-pointer text-sm border-b border-gray-100 last:border-0 flex items-center justify-between"
                      >
                        <div>
                          <p className="font-semibold text-gray-800">{title}</p>
                          <p className="text-xs text-gray-500">{book.itemType || book.category || book.type || 'General'} • ISBN: {book.isbn || 'N/A'}</p>
                        </div>
                        <span className="px-2 py-0.5 rounded-full text-xs font-semibold bg-emerald-100 text-emerald-800">
                          {avail} Avail
                        </span>
                      </div>
                    );
                  })
                )}
              </div>
            )}
          </div>

          {/* Selected Book Banner Info */}
          {selectedBook && (
            <div className="p-4 bg-emerald-50 rounded-2xl border border-emerald-100 flex items-center justify-between">
              <div>
                <span className="text-[11px] font-bold text-emerald-700 uppercase tracking-wider block">Active Selection</span>
                <h4 className="text-base font-bold text-slate-900 mt-0.5">{bookTitle}</h4>
                <p className="text-xs text-slate-600 mt-0.5">{bookCategory} • ISBN: {bookIsbn}</p>
              </div>
              <div className="text-right">
                <span className="text-lg font-black text-emerald-700">{availableCopies}</span>
                <span className="text-[10px] text-emerald-600 font-bold block uppercase">Available</span>
              </div>
            </div>
          )}

          {/* Quantity & Unit Selection Row */}
          <div className="grid grid-cols-2 gap-4">
            <div>
              <Label className="block text-xs font-semibold text-slate-600 uppercase tracking-wider mb-1">
                Quantity *
              </Label>
              <Input
                type="number"
                min="1"
                max={Math.max(1, availableCopies)}
                value={quantity}
                onChange={(e) => setQuantity(Number(e.target.value))}
                className="w-full border-slate-200 rounded-xl text-sm"
              />
            </div>

            <div>
              <Label className="block text-xs font-semibold text-slate-600 uppercase tracking-wider mb-1">
                Unit Type *
              </Label>
              <select
                value={selectedUnit}
                onChange={(e) => setSelectedUnit(e.target.value)}
                className="w-full bg-white border border-slate-200 rounded-xl py-2 px-3 text-sm text-slate-700 focus:outline-none focus:ring-2 focus:ring-emerald-500/20"
              >
                <option value="Pieces">Pieces</option>
                <option value="Boxes">Boxes</option>
                <option value="Packets">Packets</option>
                <option value="Reams">Reams</option>
                <option value="Copies">Copies</option>
                <option value="Sets">Sets</option>
              </select>
            </div>
          </div>

          <div>
            <Label className="text-xs font-semibold text-slate-600 mb-1">Borrower Type</Label>
            <select
              value={borrowerType}
              onChange={(e) => setBorrowerType(e.target.value as any)}
              className="w-full bg-white border border-slate-200 rounded-xl py-2 px-3 text-sm text-slate-700 focus:outline-none focus:ring-2 focus:ring-emerald-500/20"
            >
              <option value="Student">Student (Learner)</option>
              <option value="Staff">Staff Member</option>
            </select>
          </div>

          <div>
            <Label className="text-xs font-semibold text-slate-600 mb-1">Borrower Full Name <span className="text-rose-500">*</span></Label>
            {borrowerType === 'Student' ? (
              <div className="relative">
                <User className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
                <Input
                  type="text"
                  required
                  disabled={matchingLearners.length === 0}
                  placeholder={matchingLearners.length === 0 ? 'No learners in selected grade and stream' : 'Search learner in selected grade & stream...'}
                  value={borrowerName || borrowerSearchQuery}
                  onChange={(e) => {
                    setBorrowerSearchQuery(e.target.value);
                    setBorrowerName('');
                    setIsBorrowerDropdownOpen(true);
                  }}
                  onFocus={() => setIsBorrowerDropdownOpen(true)}
                  className="pl-9 border-slate-200 rounded-xl text-sm disabled:bg-slate-50 disabled:text-slate-400"
                />
                {isBorrowerDropdownOpen && matchingLearners.length > 0 && (
                  <div className="absolute z-50 mt-1 w-full bg-white border border-gray-200 rounded-xl shadow-2xl max-h-60 overflow-y-auto custom-scrollbar">
                    {borrowerSearchMatches.length === 0 ? (
                      <div className="px-4 py-3 text-sm text-gray-500 italic">No learners match your search in {grade} {stream}.</div>
                    ) : (
                      borrowerSearchMatches.map((learner: any, idx: number) => {
                        const adm = String(learner?.admissionNumber || learner?.admNo || learner?.admissionNo || learner?.id || '').trim();
                        return (
                          <div
                            key={learner?.id || idx}
                            onClick={() => {
                              setBorrowerName(learner.displayName);
                              setBorrowerSearchQuery('');
                              setIsBorrowerDropdownOpen(false);
                            }}
                            className="px-4 py-2.5 hover:bg-emerald-50 cursor-pointer text-sm border-b border-gray-100 last:border-0 flex items-center justify-between"
                          >
                            <p className="font-semibold text-gray-800">{learner.displayName}</p>
                            {adm && (
                              <span className="px-2 py-0.5 rounded-full text-xs font-semibold bg-emerald-100 text-emerald-800">
                                {adm}
                              </span>
                            )}
                          </div>
                        );
                      })
                    )}
                  </div>
                )}
                {matchingLearners.length === 0 && (
                  <p className="text-[11px] text-slate-400 mt-1 italic">No learners in selected grade and stream</p>
                )}
              </div>
            ) : (
              <div className="relative">
                <User className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
                <Input
                  type="text"
                  required
                  disabled={staffRegistryMembers.length === 0}
                  placeholder={staffRegistryMembers.length === 0 ? 'No staff members in Staff Registry' : 'Search staff member in Staff Registry...'}
                  value={borrowerName || borrowerSearchQuery}
                  onChange={(e) => {
                    setBorrowerSearchQuery(e.target.value);
                    setBorrowerName('');
                    setIsBorrowerDropdownOpen(true);
                  }}
                  onFocus={() => setIsBorrowerDropdownOpen(true)}
                  className="pl-9 border-slate-200 rounded-xl text-sm disabled:bg-slate-50 disabled:text-slate-400"
                />
                {isBorrowerDropdownOpen && staffRegistryMembers.length > 0 && (
                  <div className="absolute z-50 mt-1 w-full bg-white border border-gray-200 rounded-xl shadow-2xl max-h-60 overflow-y-auto custom-scrollbar">
                    {staffSearchMatches.length === 0 ? (
                      <div className="px-4 py-3 text-sm text-gray-500 italic">No staff members match your search in the Staff Registry.</div>
                    ) : (
                      staffSearchMatches.map((member: any, idx: number) => (
                        <div
                          key={member?.id || member?.staffId || idx}
                          onClick={() => {
                            setBorrowerName(member.displayName);
                            setBorrowerSearchQuery('');
                            setIsBorrowerDropdownOpen(false);
                          }}
                          className="px-4 py-2.5 hover:bg-emerald-50 cursor-pointer text-sm border-b border-gray-100 last:border-0 flex items-center justify-between"
                        >
                          <p className="font-semibold text-gray-800">{member.displayName}</p>
                          {member.metaLabel && (
                            <span className="px-2 py-0.5 rounded-full text-xs font-semibold bg-emerald-100 text-emerald-800">
                              {member.metaLabel}
                            </span>
                          )}
                        </div>
                      ))
                    )}
                  </div>
                )}
                {staffRegistryMembers.length === 0 && (
                  <p className="text-[11px] text-slate-400 mt-1 italic">No staff members in Staff Registry</p>
                )}
              </div>
            )}
          </div>

          {borrowerType === 'Student' && (
            <div className="grid grid-cols-2 gap-4">
              <div>
                <Label className="text-xs font-semibold text-slate-600 mb-1">Grade / Class</Label>
                <select
                  value={grade}
                  disabled={configuredGrades.length === 0}
                  onChange={(e) => setGrade(e.target.value)}
                  className="w-full bg-white border border-slate-200 rounded-xl py-2 px-3 text-sm text-slate-700 focus:outline-none disabled:bg-slate-50 disabled:text-slate-400"
                >
                  {configuredGrades.length === 0 ? (
                    <option value="" disabled>No grades/streams configured</option>
                  ) : (
                    configuredGrades.map((g) => (
                      <option key={g} value={g}>{g}</option>
                    ))
                  )}
                </select>
              </div>
              <div>
                <Label className="text-xs font-semibold text-slate-600 mb-1">Stream</Label>
                <select
                  value={stream}
                  disabled={configuredStreams.length === 0}
                  onChange={(e) => setStream(e.target.value)}
                  className="w-full bg-white border border-slate-200 rounded-xl py-2 px-3 text-sm text-slate-700 focus:outline-none disabled:bg-slate-50 disabled:text-slate-400"
                >
                  {configuredStreams.length === 0 ? (
                    <option value="" disabled>No grades/streams configured</option>
                  ) : (
                    configuredStreams.map((s) => (
                      <option key={s} value={s}>{s}</option>
                    ))
                  )}
                </select>
              </div>
            </div>
          )}

          {/* Conditional Due Date for Consumables vs Returnable Books & Tools */}
          {!consumableItem ? (
            <div>
              <Label className="block text-xs font-semibold text-slate-600 uppercase tracking-wider mb-1">
                Due Date (Return Deadline)
              </Label>
              <div className="relative">
                <Calendar className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
                <Input
                  type="date"
                  required
                  value={dueDate}
                  onChange={(e) => setDueDate(e.target.value)}
                  className="pl-9 w-full border-slate-200 rounded-xl text-sm"
                />
              </div>
            </div>
          ) : (
            <div className="p-3.5 bg-amber-50 border border-amber-200 rounded-xl text-xs text-amber-900 font-medium flex items-start gap-2">
              <Info className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
              <span><strong>Consumable Item:</strong> Dispensed permanently (no return date or deadline required).</span>
            </div>
          )}

          {/* Fixed Footer Actions inside form or bottom bar */}
          <div className="pt-4 flex items-center justify-end gap-2 border-t border-slate-100">
            <Button
              type="button"
              variant="outline"
              onClick={onClose}
              className="border-slate-200 text-slate-600 font-bold text-xs rounded-xl"
            >
              Cancel
            </Button>
            <Button
              type="submit"
              disabled={isSubmitting || availableCopies <= 0 || !selectedBook || (borrowerType === 'Student' && (configuredGrades.length === 0 || configuredStreams.length === 0 || matchingLearners.length === 0)) || (borrowerType === 'Staff' && staffRegistryMembers.length === 0)}
              className="bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs rounded-xl shadow-sm"
            >
              {isSubmitting ? 'Issuing...' : consumableItem ? 'Confirm Dispense Item' : 'Confirm Book Issue'}
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
};
