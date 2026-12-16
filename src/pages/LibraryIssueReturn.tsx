import React, { useState, useEffect, useMemo, useRef } from 'react';
import { useAuth } from '@/context/AuthContext';
import {
  Library,
  BookOpen,
  BookmarkCheck,
  RotateCcw,
  GraduationCap,
  User,
  Clock,
  Download,
} from 'lucide-react';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import { showSuccess, showWarning } from '@/utils/toast';
import { downloadCSV } from '@/utils/downloadHelper';
import { IssueBookModal } from '@/components/library/IssueBookModal';
import { ProcessReturnModal } from '@/components/library/ProcessReturnModal';
import {
  filterLibraryTombstoned,
  isLibraryInventoryRecord,
} from '@/utils/deletedTombstones';

// ── Teacher Library Issue & Return ──────────────────────────────────────────
// Offline-first teacher workstation over the SAME circulation store the
// librarian pages use (`munyaka_library_circulation` /
// `munyaka_library_loans` + `munyaka_library_inventory`). Scored exclusively
// to learner loans issued by teachers ("Issued to Learners", Teacher -> Learners),
// with "Issue to Learner" and "Return from Learner" plus multiselect CSV export
// for Issues and Returns.
// Teacher identity is resolved dynamically from the authenticated session
// plus the Staff Registry record matched by id / staff id / email — never
// hardcoded to any staff name.

const normalizeKey = (v: any) =>
  String(v ?? '').trim().toLowerCase().replace(/\s+/g, ' ');

const loanBalanceOf = (c: any) => {
  const issued = Number(c?.qty_issued ?? c?.quantity ?? c?.copies ?? 1);
  const returned = Number(c?.qty_returned ?? c?.returnedQuantity ?? 0);
  const lost = Number(c?.qty_lost ?? c?.lostQuantity ?? 0);
  return Math.max(0, issued - returned - lost);
};

const isActiveLoan = (c: any) => {
  const status = String(c?.status || '').toUpperCase();
  if (
    status === 'RETURNED' ||
    status === 'PARTIAL' ||
    status === 'DISPENSED' ||
    status === 'CLOSED'
  )
    return false;
  return loanBalanceOf(c) > 0;
};

const bookTitleOf = (c: any) =>
  String(c?.bookTitle || c?.title || c?.book_title || 'Textbook / Item Loan');
const borrowerNameOf = (c: any) =>
  String(
    c?.borrowerName || c?.learnerName || c?.borrower_name || c?.issuedTo || ''
  ).trim();
const dueDateOf = (c: any) => String(c?.dueDate || c?.returnDate || 'N/A');

// ── CSV export helpers (Download Records) ───────────────────────────────────
// Excel-friendly escaping: every field is quoted, embedded quotes doubled,
// and line breaks flattened so one record always stays on one row.
const escapeCsvField = (value: any): string =>
  `"${String(value ?? '').replace(/"/g, '""').replace(/[\r\n]+/g, ' ')}"`;

const issuedDateOf = (c: any) =>
  String(c?.issuedDate || c?.issueDate || c?.dateIssued || c?.issuedAt || '');
const returnedDateOf = (c: any) =>
  String(c?.returnedAt || c?.returnDate || c?.returnedDate || '');
// Export-only due date: NEVER fall back to returnDate — that made returned
// rows look like plain issues (return date shown as the due date).
const exportDueDateOf = (c: any) =>
  String(c?.dueDate || c?.due_date || 'N/A');
const conditionOf = (c: any) =>
  String(c?.condition_on_return || c?.condition || '');
// A record counts as a return when copies came back (qty_returned > 0),
// was closed as RETURNED/PARTIAL, or carries a return date/condition.
const isReturnedRecord = (c: any) => {
  const status = String(c?.status || '').toUpperCase();
  const qtyReturned = Number(c?.qty_returned ?? c?.returnedQuantity ?? 0);
  return (
    status === 'RETURNED' ||
    status === 'PARTIAL' ||
    qtyReturned > 0 ||
    returnedDateOf(c) !== '' ||
    conditionOf(c) !== ''
  );
};
const categoryOf = (c: any) =>
  String(c?.category || c?.itemType || c?.type || 'Textbook / Item');
const gradeStreamOf = (c: any) => {
  const grade = String(c?.grade || '').trim();
  const stream = String(c?.stream || '').trim();
  return [grade, stream].filter(Boolean).join(' ');
};

export default function LibraryIssueReturn() {
  const { user } = useAuth();

  const [books, setBooks] = useState<any[]>([]);
  const [circulation, setCirculation] = useState<any[]>([]);
  const [isIssueOpen, setIsIssueOpen] = useState(false);
  const [isReturnOpen, setIsReturnOpen] = useState(false);
  const [selectedLoanForReturn, setSelectedLoanForReturn] = useState<any>(null);
  const [includeIssues, setIncludeIssues] = useState<boolean>(true);
  const [includeReturns, setIncludeReturns] = useState<boolean>(true);
  const [exportGradeFilter, setExportGradeFilter] = useState<string>('ALL');
  const [exportStreamFilter, setExportStreamFilter] = useState<string>('ALL');
  const [isExportPopoverOpen, setIsExportPopoverOpen] = useState<boolean>(false);
  const [teacherTableTab, setTeacherTableTab] = useState<'all' | 'issued' | 'returned'>('all');
  const [teacherTableSearch, setTeacherTableSearch] = useState<string>('');
  const pendingIssueRef = useRef<any>(null);

  // ── Dynamic teacher identity & allocation pairs (session + Staff Registry by id/email) ──
  const teacherIdentity = useMemo(() => {
    const nameKeys = new Set<string>();
    const idKeys = new Set<string>();
    const addName = (v: any) => {
      const n = normalizeKey(v);
      if (n) nameKeys.add(n);
    };
    const addId = (v: any) => {
      const n = normalizeKey(v);
      if (n) idKeys.add(n);
    };

    addName((user as any)?.name);
    addName((user as any)?.fullName);
    addName((user as any)?.staffName);
    addId((user as any)?.id);
    addId((user as any)?.staffId);
    addId((user as any)?.staff_id);
    addId((user as any)?.email);

    let registryRecord: any = null;
    try {
      const ids = [
        (user as any)?.id,
        (user as any)?.staffId,
        (user as any)?.staff_id,
        (user as any)?.email,
      ]
        .map((v) => String(v || '').trim().toLowerCase())
        .filter(Boolean);
      if (ids.length > 0) {
        const keys = [
          'munyaka_staff_master_v2',
          'munyaka_staff_db',
          'munyaka_staff_directory',
          'munyaka_staff',
          'munyaka_staff_registry',
          'munyaka_staff_v2',
          'munyaka_master_staff_list',
          'staff_registry',
          'staff_list',
          'staff',
        ];
        for (const key of keys) {
          const raw = localStorage.getItem(key);
          if (!raw) continue;
          const parsed = JSON.parse(raw);
          if (!Array.isArray(parsed)) continue;
          const match = parsed.find((s: any) => {
            if (!s || typeof s !== 'object') return false;
            const candidates = [
              s.id,
              s.staffId,
              s.staff_id,
              s.email,
              s.tscNumber,
            ].map((v) => String(v || '').trim().toLowerCase());
            return ids.some((id) => candidates.includes(id));
          });
          if (match) {
            registryRecord = match;
            break;
          }
        }
      }
    } catch {
      /* registry lookup is best-effort */
    }

    if (registryRecord) {
      addName(registryRecord.name);
      addName(registryRecord.fullName);
      addName(
        `${registryRecord.firstName || ''} ${registryRecord.lastName || ''}`.trim()
      );
      addId(registryRecord.id);
      addId(registryRecord.staffId);
      addId(registryRecord.staff_id);
      addId(registryRecord.email);
      addId(registryRecord.tscNumber);
    }

    const displayName = String(
      (user as any)?.name ||
        (user as any)?.fullName ||
        registryRecord?.name ||
        registryRecord?.fullName ||
        ''
    ).trim();
    const displayId = String(
      (user as any)?.staffId ||
        (user as any)?.staff_id ||
        (user as any)?.id ||
        registryRecord?.staffId ||
        registryRecord?.staff_id ||
        registryRecord?.id ||
        ''
    ).trim();
    const displayEmail = String(
      (user as any)?.email || registryRecord?.email || ''
    ).trim();

    // Stamped onto teacher-issued learner loans so the workstation can
    // attribute every learner loan to the issuing teacher (authenticated
    // session id + staff id from the session / Staff Registry — never
    // hardcoded names).
    const sessionUserId = String((user as any)?.id || '').trim();
    const sessionStaffId = String(
      (user as any)?.staffId || (user as any)?.staff_id || ''
    ).trim();
    const registryStaffId = String(
      registryRecord?.staffId || registryRecord?.staff_id || ''
    ).trim();

    // ── Teacher Grade & Stream Allocations ────────────────────────────────
    // Extracts allocated grade and stream pairs for this teacher from the
    // Staff Registry record or allocation stores (same logic as IssueBookModal /
    // TeacherDashboard).
    const allocationPairs: Array<{ grade: string; stream: string }> = [];
    const pushPair = (g: string, s: string) => {
      const cg = String(g || '').trim();
      const cs = String(s || '').trim();
      if (cg) {
        if (!allocationPairs.some((p) => p.grade.toLowerCase() === cg.toLowerCase() && p.stream.toLowerCase() === cs.toLowerCase())) {
          allocationPairs.push({ grade: cg, stream: cs });
        }
      }
    };

    const inspectObj = (obj: any) => {
      if (!obj || typeof obj !== 'object') return;
      if (Array.isArray(obj.allocations)) {
        obj.allocations.forEach((a: any) => pushPair(a?.grade || a?.class, a?.stream));
      }
      if (Array.isArray(obj.assignedClasses)) {
        obj.assignedClasses.forEach((a: any) => pushPair(a?.grade || a?.class, a?.stream));
      }
      if (Array.isArray(obj.classes)) {
        obj.classes.forEach((c: any) => {
          if (typeof c === 'string') pushPair(c, '');
          else pushPair(c?.grade || c?.class || c?.name, c?.stream);
        });
      }
      if (Array.isArray(obj.streams)) {
        obj.streams.forEach((s: any) => pushPair(obj.grade || obj.class, s));
      }
      pushPair(obj.grade, obj.stream);
      pushPair(obj.class, obj.stream);
      pushPair(obj.assignedGrade, obj.assignedStream);
    };

    inspectObj(registryRecord);
    inspectObj(user);

    // Also check global allocation stores
    try {
      for (const key of ['munyaka_teacher_allocations', 'teacher_allocations', 'class_teacher_allocations', 'munyaka_allocations']) {
        const raw = localStorage.getItem(key);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed)) {
            parsed.forEach((item: any) => {
              if (!item) return;
              const itemStaff = String(item.staffId || item.staff_id || item.teacherId || item.email || item.name || '').toLowerCase();
              if (
                itemStaff &&
                (idKeys.has(itemStaff) || nameKeys.has(itemStaff) || (registryStaffId && itemStaff.includes(registryStaffId.toLowerCase())))
              ) {
                inspectObj(item);
              }
            });
          }
        }
      }
    } catch {}

    return {
      nameKeys,
      idKeys,
      displayName,
      displayId,
      displayEmail,
      userId: sessionUserId,
      staffId: sessionStaffId || registryStaffId,
      allocationPairs,
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user]);

  const matchesTeacher = (values: any[]) =>
    values.some((v) => {
      const n = normalizeKey(v);
      return Boolean(
        n && (teacherIdentity.nameKeys.has(n) || teacherIdentity.idKeys.has(n))
      );
    });

  const loadData = () => {
    try {
      // Primary inventory key only (same anti-resurrection rule as the
      // librarian pages): tombstoned + loan-shaped/id-less ghosts dropped.
      const rawBooks = localStorage.getItem('munyaka_library_inventory');
      if (rawBooks) {
        const parsed = JSON.parse(rawBooks);
        if (Array.isArray(parsed)) {
          setBooks(filterLibraryTombstoned(parsed).filter(isLibraryInventoryRecord));
        } else {
          setBooks([]);
        }
      } else {
        setBooks([]);
      }

      const rawCirc =
        localStorage.getItem('munyaka_library_circulation') ||
        localStorage.getItem('munyaka_library_loans');
      if (rawCirc) {
        const parsed = JSON.parse(rawCirc);
        setCirculation(Array.isArray(parsed) ? parsed : []);
      } else {
        setCirculation([]);
      }
    } catch (e) {
      console.error(e);
    }
  };

  useEffect(() => {
    loadData();
    const handleStorage = (e: StorageEvent) => {
      if (!e.key || e.key.includes('library') || e.key.includes('study')) {
        loadData();
      }
    };
    window.addEventListener('storage', handleStorage);
    const interval = setInterval(loadData, 2000);
    return () => {
      window.removeEventListener('storage', handleStorage);
      clearInterval(interval);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ── Section filters ──────────────────────────────────────────────────────
  // Strict teacher-only ownership test for learner loans + allocated grade/stream matching.
  // A learner loan surfaces in this teacher's workstation only when:
  // 1) It carries this teacher's issuer stamp (authenticated session + Staff Registry identity), AND
  // 2) Its grade and stream match one of the teacher's allocated grade/stream pairs (if allocated pairs exist).
  const matchesTeacherAllocatedGradeStream = (c: any) => {
    if (!teacherIdentity.allocationPairs || teacherIdentity.allocationPairs.length === 0) {
      return true; // If no specific allocations configured, show teacher's issued loans
    }
    const cGrade = String(c.grade || '').trim().toLowerCase();
    const cStream = String(c.stream || '').trim().toLowerCase();

    // If loan record itself is missing grade/stream, lookup learner in store
    let resolvedGrade = cGrade;
    let resolvedStream = cStream;
    if (!resolvedGrade) {
      try {
        const borrower = borrowerNameOf(c);
        if (borrower) {
          for (const key of ['munyaka_central_db', 'munyaka_learners', 'munyaka_students', 'students', 'learners']) {
            const raw = localStorage.getItem(key);
            if (!raw) continue;
            const list = JSON.parse(raw);
            if (!Array.isArray(list)) continue;
            const match = list.find((l: any) => {
              const name = String(l?.name || l?.fullName || `${l?.firstName || ''} ${l?.lastName || ''}`.trim()).trim().toLowerCase();
              return name === borrower.toLowerCase();
            });
            if (match) {
              resolvedGrade = String(match.grade || match.currentGrade || match.gradeLevel || match.class || '').trim().toLowerCase();
              resolvedStream = String(match.stream || '').trim().toLowerCase();
              break;
            }
          }
        }
      } catch {}
    }

    return teacherIdentity.allocationPairs.some((p) => {
      const pGrade = p.grade.toLowerCase();
      const pStream = p.stream.toLowerCase();
      const gradeMatches = resolvedGrade === pGrade || resolvedGrade.replace(/grade/gi, '').trim() === pGrade.replace(/grade/gi, '').trim();
      const streamMatches = !pStream || !resolvedStream || resolvedStream === pStream;
      return gradeMatches && streamMatches;
    });
  };

  const isTeacherOwnedLearnerLoan = (c: any) => {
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
    if (!isStudentLoan) return false;

    // Never list the teacher's own staff loans here.
    if (
      matchesTeacher([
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
      ])
    )
      return false;

    const issuerValues = [
      c.issuedBy,
      c.issuedByName,
      c.issuedByTeacher,
      c.issuedByTeacherName,
      c.teacherName,
      c.issuerName,
      c.lentBy,
      c.teacher,
      c.issuedById,
      c.issuedByEmail,
      c.teacherId,
      c.issuerId,
      c.issuedByTeacherId,
      c.issuedByUserId,
      c.issuedByStaffId,
    ];
    if (!matchesTeacher(issuerValues)) return false;

    // Must match teacher's allocated grade & stream
    return matchesTeacherAllocatedGradeStream(c);
  };

  const issuedToLearners = useMemo(
    () =>
      circulation.filter((c: any) => {
        // Include both active and returned learner loans in the workstation
        // view so teachers can view history and process returns on active ones.
        return isTeacherOwnedLearnerLoan(c);
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [circulation, teacherIdentity]
  );

  // ── Issued to Me (Librarian -> Teacher staff custody) ────────────────────
  // Staff custody records issued TO this teacher by the librarian. Scoped
  // dynamically via the session + Staff Registry — never hardcoded names.
  const issuedToMe = useMemo(
    () =>
      circulation.filter((c: any) => {
        const borrowerType = String(
          c.borrowerType || c.borrower_type || ''
        )
          .trim()
          .toLowerCase();
        const isStaffLoan =
          borrowerType === 'staff' ||
          borrowerType === 'teacher';
        if (!isStaffLoan) return false;

        // The borrower must be this teacher.
        if (
          !matchesTeacher([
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
          ])
        )
          return false;

        return true;
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [circulation, teacherIdentity]
  );

  const activeLoansForReturn = useMemo(
    () =>
      circulation
        .filter(isActiveLoan)
        .filter(isTeacherOwnedLearnerLoan)
        .map((c: any) => ({
          ...c,
          bookTitle: bookTitleOf(c),
          borrowerName: borrowerNameOf(c) || 'Student',
          dueDate: dueDateOf(c),
          qty_issued: Number(c.qty_issued ?? c.quantity ?? c.copies ?? 1),
          qty_returned: Number(c.qty_returned ?? c.returnedQuantity ?? 0),
          qty_lost: Number(c.qty_lost ?? c.lostQuantity ?? 0),
        })),
    [circulation]
  );

  // ── Download Records ─────────────────────────────────────────────────────
  // Exports learner circulation records for the logged-in teacher into an
  // Excel-friendly CSV. Respects the multiselect checkboxes (Issues vs Returns),
  // with clear columns: Record Type, Textbook / Item, Category / Type,
  // Learner / Recipient, Grade / Stream, Status, Return Condition,
  // Issued Date, Due Date, and Returned Date.
  const handleDownloadRecords = async () => {
    if (!includeIssues && !includeReturns) {
      showWarning('Please select at least one record type (Issues or Returns) to export.');
      return;
    }

    const issuerValuesOf = (c: any) => [
      c.issuedBy,
      c.issuedByName,
      c.issuedByTeacher,
      c.issuedByTeacherName,
      c.teacherName,
      c.issuerName,
      c.lentBy,
      c.teacher,
      c.issuedById,
      c.issuedByEmail,
      c.teacherId,
      c.issuerId,
      c.issuedByTeacherId,
      c.issuedByUserId,
      c.issuedByStaffId,
    ];

    const rows: string[][] = [];
    circulation.forEach((c: any) => {
      // Restrict to learner loans (same filter as Issued to Learners)
      const borrowerType = String(c.borrowerType || c.borrower_type || '')
        .trim()
        .toLowerCase();
      const isStudentLoan =
        borrowerType === 'student' ||
        borrowerType === 'learner' ||
        borrowerType === 'pupil' ||
        borrowerType === '';
      if (!isStudentLoan) return;

      // Never include teacher's own staff loans
      const borrowerValuesOf = (item: any) => [
        item.borrowerName,
        item.learnerName,
        item.borrower_name,
        item.issuedTo,
        item.borrowerId,
        item.borrower_id,
        item.staffId,
        item.staff_id,
        item.borrowerEmail,
        item.email,
      ];
      if (matchesTeacher(borrowerValuesOf(c))) return;

      // Strict teacher-only ownership: export only learner loans issued by
      // this teacher. Unowned / librarian-issued loans carry no matching
      // issuer stamp and are excluded from both Issues and Returns exports.
      if (!matchesTeacher(issuerValuesOf(c))) return;

      // Also apply teacher's allocated grade/stream check
      if (!matchesTeacherAllocatedGradeStream(c)) return;

      // Resolve grade and stream for export filtering
      let recordGrade = String(c.grade || '').trim();
      let recordStream = String(c.stream || '').trim();
      if (!recordGrade || !recordStream) {
        try {
          const borrower = borrowerNameOf(c);
          if (borrower) {
            for (const key of ['munyaka_central_db', 'munyaka_learners', 'munyaka_students', 'students', 'learners']) {
              const raw = localStorage.getItem(key);
              if (!raw) continue;
              const list = JSON.parse(raw);
              if (!Array.isArray(list)) continue;
              const match = list.find((l: any) => {
                const name = String(l?.name || l?.fullName || `${l?.firstName || ''} ${l?.lastName || ''}`.trim()).trim().toLowerCase();
                return name === borrower.toLowerCase();
              });
              if (match) {
                if (!recordGrade) recordGrade = String(match.grade || match.currentGrade || match.gradeLevel || match.class || '').trim();
                if (!recordStream) recordStream = String(match.stream || '').trim();
                break;
              }
            }
          }
        } catch {}
      }

      // Apply Export Grade & Stream filters
      if (exportGradeFilter !== 'ALL') {
        const fg = exportGradeFilter.toLowerCase().replace(/grade/gi, '').trim();
        const rg = recordGrade.toLowerCase().replace(/grade/gi, '').trim();
        if (rg !== fg) return;
      }
      if (exportStreamFilter !== 'ALL') {
        const fs = exportStreamFilter.toLowerCase().trim();
        const rs = recordStream.toLowerCase().trim();
        if (rs !== fs) return;
      }

      const returned = isReturnedRecord(c);

      // Filter by multiselect options (Issues vs Returns)
      if (returned && !includeReturns) return;
      if (!returned && !includeIssues) return;

      rows.push([
        returned ? 'Return' : 'Issue',
        bookTitleOf(c),
        categoryOf(c),
        borrowerNameOf(c) || 'Learner',
        [recordGrade, recordStream].filter(Boolean).join(' '),
        String(c.status || (returned ? 'RETURNED' : 'ISSUED')),
        returned ? conditionOf(c) : '',
        issuedDateOf(c),
        exportDueDateOf(c),
        returned ? returnedDateOf(c) : '',
      ]);
    });

    if (rows.length === 0) {
      showWarning('No matching records found for the selected export filter.');
      return;
    }

    const header = [
      'Record Type',
      'Textbook / Item',
      'Category / Type',
      'Learner / Recipient',
      'Grade / Stream',
      'Status',
      'Return Condition',
      'Issued Date',
      'Due Date',
      'Returned Date',
    ];
    const csv = [
      header.map(escapeCsvField).join(','),
      ...rows.map((r) => r.map(escapeCsvField).join(',')),
    ].join('\r\n');

    const suffix =
      includeIssues && includeReturns
        ? 'All'
        : includeIssues
        ? 'Issues'
        : 'Returns';
    const filename = `Library_Issue_Return_Records_${suffix}_${new Date()
      .toISOString()
      .slice(0, 10)}.csv`;
    const result = await downloadCSV(csv, filename);
    if (result.success) {
      setIsExportPopoverOpen(false);
    } else {
      showWarning(`Download failed: ${result.message}`);
    }
  };

  // ── Issue to Learner ─────────────────────────────────────────────────────
  // IssueBookModal persists the circulation log itself (and drives the
  // dynamic Grades/Streams + grade/stream-filtered learner dropdown and
  // the Staff Registry dropdown). Our onIssueBook only adjusts inventory
  // borrowed/available counts (no duplicate log), and onSuccess stamps
  // the issuing teacher onto the newly written loan so it stays scoped
  // to this teacher's "Issued to Learners" list.
  const handleIssueBookInventoryOnly = async (
    bookId: string,
    _borrowerName: string,
    _borrowerType: 'Student' | 'Staff',
    _dueDate: string,
    quantity: number,
    _grade?: string,
    _stream?: string
  ) => {
    const updatedBooks = books.map((b: any) => {
      if (String(b.id) !== String(bookId)) return b;
      const currentBorrowed = Number(b.borrowed || 0);
      const newBorrowed = currentBorrowed + quantity;
      const total = Number(b.totalCopies ?? b.stock ?? 30);
      return {
        ...b,
        borrowed: newBorrowed,
        availableCopies: Math.max(0, total - newBorrowed),
      };
    });
    setBooks(updatedBooks);
    localStorage.setItem('munyaka_library_inventory', JSON.stringify(updatedBooks));
    localStorage.setItem('munyaka_library_books', JSON.stringify(updatedBooks));
  };

  const stampIssuedByTeacher = () => {
    try {
      const pending = pendingIssueRef.current;
      const raw =
        localStorage.getItem('munyaka_library_circulation') ||
        localStorage.getItem('munyaka_library_loans') ||
        '[]';
      const list = JSON.parse(raw);
      if (!Array.isArray(list) || list.length === 0) return;
      const idx = list.findIndex((c: any) => {
        if (c.issuedByTeacherName || c.issuedBy) return false;
        if (pending) {
          return (
            String(c.bookTitle || c.title || '') ===
              String(pending.bookTitle || '') &&
            String(c.borrowerName || '') === String(pending.borrowerName || '')
          );
        }
        return true;
      });
      if (idx >= 0) {
        const teacherName = teacherIdentity.displayName;
        const teacherId = teacherIdentity.displayId;
        const teacherEmail = teacherIdentity.displayEmail;
        const teacherUserId = teacherIdentity.userId;
        const teacherStaffId = teacherIdentity.staffId;
        list[idx] = {
          ...list[idx],
          issuedBy: teacherName,
          issuedByName: teacherName,
          issuedByTeacherName: teacherName,
          issuedById: teacherId,
          issuedByTeacherId: teacherId,
          issuedByEmail: teacherEmail,
          issuedByUserId: teacherUserId,
          issuedByStaffId: teacherStaffId,
          teacherName,
        };
        localStorage.setItem('munyaka_library_circulation', JSON.stringify(list));
        localStorage.setItem('munyaka_library_loans', JSON.stringify(list));
      }
    } catch {
      /* stamping is best-effort; the loan itself is already persisted */
    } finally {
      pendingIssueRef.current = null;
    }
  };

  // ── Returns (same offline-first logic as LibraryResourcesView) ──────────
  const handleConfirmReturn = (
    logId: string,
    qtyReturned: number,
    qtyLost: number,
    condition?: string,
    returnDate?: string
  ) => {
    const target = circulation.find((c: any) => c.id === logId);
    if (!target) return;

    const returnedAt = returnDate || new Date().toISOString().split('T')[0];
    const returned =
      Number(target.qty_returned ?? target.returnedQuantity ?? 0) + qtyReturned;
    const lost = Number(target.qty_lost ?? target.lostQuantity ?? 0) + qtyLost;
    const totalQty = Number(target.qty_issued ?? target.quantity ?? target.copies ?? 1);
    const fullyClosed = returned + lost >= totalQty;
    const status = fullyClosed ? 'RETURNED' : 'PARTIAL';

    const updatedCirculation = circulation.map((c: any) =>
      c.id === logId
        ? {
            ...c,
            status,
            returnedAt,
            returnDate: returnedAt,
            condition: condition || c.condition,
            condition_on_return: condition || c.condition_on_return,
            qty_returned: returned,
            qty_lost: lost,
            returnedQuantity: returned,
            lostQuantity: lost,
          }
        : c
    );
    setCirculation(updatedCirculation);
    localStorage.setItem('munyaka_library_circulation', JSON.stringify(updatedCirculation));
    localStorage.setItem('munyaka_library_loans', JSON.stringify(updatedCirculation));

    // Restock the matching inventory item by copies physically returned.
    if (qtyReturned > 0) {
      const matchBook = (b: any) =>
        (target.bookId && String(b.id) === String(target.bookId)) ||
        String(b.title || b.name || '') ===
          String(target.bookTitle || target.title || '');
      const updatedBooks = books.map((b: any) => {
        if (!matchBook(b)) return b;
        const totalCopies = Number(b.totalCopies ?? b.quantity ?? b.copies ?? b.stock ?? 0);
        const currentAvailable = Number(
          b.availableCopies ?? b.available ?? b.stockAvailable ?? b.quantity ?? b.copies ?? b.stock ?? 0
        );
        const nextAvailable = Math.min(
          totalCopies || currentAvailable + qtyReturned,
          currentAvailable + qtyReturned
        );
        return {
          ...b,
          availableCopies: nextAvailable,
          available: nextAvailable,
          stockAvailable: nextAvailable,
          quantity: nextAvailable,
          copies: nextAvailable,
          stock: nextAvailable,
        };
      });
      setBooks(updatedBooks);
      localStorage.setItem('munyaka_library_inventory', JSON.stringify(updatedBooks));
      localStorage.setItem('munyaka_library_books', JSON.stringify(updatedBooks));
    }

    showSuccess(
      `Return Processed: ${borrowerNameOf(target) || 'Borrower'} returned ${qtyReturned} cop${qtyReturned === 1 ? 'y' : 'ies'} of "${bookTitleOf(target)}"${qtyLost > 0 ? ` (${qtyLost} lost)` : ''}.`
    );
    setIsReturnOpen(false);
    setSelectedLoanForReturn(null);
  };

  const openReturnForLoan = (loan: any) => {
    setSelectedLoanForReturn({
      ...loan,
      bookTitle: bookTitleOf(loan),
      borrowerName: borrowerNameOf(loan) || 'Student',
      dueDate: dueDateOf(loan),
      qty_issued: Number(loan.qty_issued ?? loan.quantity ?? loan.copies ?? 1),
      qty_returned: Number(loan.qty_returned ?? loan.returnedQuantity ?? 0),
      qty_lost: Number(loan.qty_lost ?? loan.lostQuantity ?? 0),
    });
    setIsReturnOpen(true);
  };

  const renderLoanStatus = (loan: any) => {
    const status = String(loan.status || 'ISSUED').toUpperCase();
    const isOverdue =
      status === 'OVERDUE' ||
      (isActiveLoan(loan) &&
        loan.dueDate &&
        loan.dueDate !== 'N/A (Consumable)' &&
        loan.dueDate < new Date().toISOString().split('T')[0]);
    const displayStatus =
      isOverdue && status !== 'RETURNED' && status !== 'PARTIAL'
        ? 'OVERDUE'
        : loan.status || 'ISSUED';
    return (
      <span
        className={`px-2.5 py-1 rounded-full text-[10px] font-bold ${
          displayStatus === 'OVERDUE'
            ? 'bg-rose-100 text-rose-700'
            : status === 'ISSUED' || status === 'ACTIVE'
              ? 'bg-blue-100 text-blue-700'
              : 'bg-emerald-100 text-emerald-700'
        }`}
      >
        {displayStatus}
      </span>
    );
  };

  return (
    <div className="space-y-6 pb-12 max-w-7xl mx-auto px-4">
      {/* Page header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <h1 className="text-2xl sm:text-3xl font-black tracking-tight text-slate-900 flex items-center gap-2">
            <Library className="w-7 h-7 text-emerald-600 shrink-0" />
            Library Issue &amp; Return
          </h1>
          <p className="text-sm text-slate-500 font-medium">
            Textbooks / items you issue to your learners, and active or returned
            loans — all offline-first on this device.
          </p>
        </div>
        <Popover open={isExportPopoverOpen} onOpenChange={setIsExportPopoverOpen}>
          <PopoverTrigger asChild>
            <Button
              size="sm"
              data-testid="download-records-button"
              className="bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold rounded-xl flex items-center gap-2 shrink-0"
            >
              <Download className="w-4 h-4" />
              Download Records
            </Button>
          </PopoverTrigger>
          <PopoverContent className="w-72 p-4 rounded-2xl shadow-xl border border-slate-200 bg-white space-y-3.5 z-50">
            <div>
              <h4 className="font-bold text-slate-900 text-sm">Export Options</h4>
              <p className="text-[11px] text-slate-500">Select record types &amp; grade/stream filters:</p>
            </div>
            <div className="space-y-2.5 pt-1 border-t border-slate-100">
              <label className="flex items-center gap-2.5 text-xs font-bold text-slate-700 cursor-pointer select-none">
                <Checkbox
                  checked={includeIssues}
                  onCheckedChange={(checked) => setIncludeIssues(Boolean(checked))}
                  data-testid="export-checkbox-issues"
                />
                <span>Include Issues (Active / Issued)</span>
              </label>
              <label className="flex items-center gap-2.5 text-xs font-bold text-slate-700 cursor-pointer select-none">
                <Checkbox
                  checked={includeReturns}
                  onCheckedChange={(checked) => setIncludeReturns(Boolean(checked))}
                  data-testid="export-checkbox-returns"
                />
                <span>Include Returns (Returned records)</span>
              </label>
            </div>

            {/* Grade & Stream Selectors for Export */}
            <div className="space-y-2 pt-2 border-t border-slate-100">
              <div>
                <label className="block text-[11px] font-bold text-slate-600 uppercase tracking-wider mb-1">Grade Filter</label>
                <select
                  value={exportGradeFilter}
                  onChange={(e) => setExportGradeFilter(e.target.value)}
                  className="w-full bg-white border border-slate-200 rounded-xl py-1.5 px-2.5 text-xs font-medium text-slate-800 focus:outline-none focus:ring-2 focus:ring-emerald-500/20"
                >
                  <option value="ALL">All Grades (Allocated)</option>
                  {Array.from(new Set((teacherIdentity.allocationPairs || []).map((p) => p.grade).filter(Boolean))).map((g) => (
                    <option key={g} value={g}>{g}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[11px] font-bold text-slate-600 uppercase tracking-wider mb-1">Stream Filter</label>
                <select
                  value={exportStreamFilter}
                  onChange={(e) => setExportStreamFilter(e.target.value)}
                  className="w-full bg-white border border-slate-200 rounded-xl py-1.5 px-2.5 text-xs font-medium text-slate-800 focus:outline-none focus:ring-2 focus:ring-emerald-500/20"
                >
                  <option value="ALL">All Streams</option>
                  {Array.from(new Set((teacherIdentity.allocationPairs || []).map((p) => p.stream).filter(Boolean))).map((s) => (
                    <option key={s} value={s}>{s}</option>
                  ))}
                </select>
              </div>
            </div>

            <div className="pt-2 border-t border-slate-100 flex items-center justify-end gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={() => setIsExportPopoverOpen(false)}
                className="text-xs h-8 rounded-xl font-bold"
              >
                Cancel
              </Button>
              <Button
                size="sm"
                disabled={!includeIssues && !includeReturns}
                onClick={handleDownloadRecords}
                data-testid="confirm-download-csv"
                className="bg-emerald-600 hover:bg-emerald-500 text-white text-xs h-8 rounded-xl font-bold"
              >
                Download CSV
              </Button>
            </div>
          </PopoverContent>
        </Popover>
      </div>

      {/* Issued to Me (Librarian -> Teacher) */}
      <Card className="border border-slate-200/80 shadow-sm rounded-3xl bg-white overflow-hidden">
        <div className="p-5 sm:p-6 border-b border-slate-100 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-black text-slate-900 flex items-center gap-2">
              <BookOpen className="w-5 h-5 text-indigo-600" />
              Issued to Me
            </h2>
            <p className="text-xs text-slate-500 font-medium mt-0.5">
              Librarian -&gt; Teacher
            </p>
          </div>
          <Badge className="bg-indigo-50 text-indigo-700 border-none font-bold text-[11px]">
            {issuedToMe.length} active
          </Badge>
        </div>
        <div className="divide-y divide-slate-100">
          {issuedToMe.length === 0 ? (
            <div className="p-10 text-center">
              <BookOpen className="w-10 h-10 text-slate-300 mx-auto mb-3" />
              <p className="text-sm font-bold text-slate-700">
                No textbooks / items issued to you by the library right now.
              </p>
              <p className="text-xs text-slate-500 mt-1">
                When the librarian issues a textbook / item to you, it will
                appear here.
              </p>
            </div>
          ) : (
            issuedToMe.map((loan: any, idx: number) => (
              <div
                key={loan.id || idx}
                className="p-4 flex flex-wrap items-center justify-between gap-3 text-xs"
              >
                <div className="min-w-0">
                  <p className="font-bold text-slate-900 text-sm truncate">
                    {bookTitleOf(loan)}
                  </p>
                  <p className="text-slate-500 flex flex-wrap items-center gap-1 mt-0.5">
                    <Clock className="w-3.5 h-3.5" />
                    Due: {dueDateOf(loan)}
                    <span aria-hidden="true">•</span>
                    <span>
                      Balance: {loanBalanceOf(loan)} cop
                      {loanBalanceOf(loan) === 1 ? 'y' : 'ies'}
                    </span>
                  </p>
                </div>
                <div className="flex items-center gap-3 shrink-0">
                  {renderLoanStatus(loan)}
                  <Button
                    onClick={() => openReturnForLoan(loan)}
                    size="sm"
                    data-testid={`return-to-library-${loan.id || idx}`}
                    className="bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-bold rounded-xl h-8 px-3"
                  >
                    <RotateCcw className="w-3.5 h-3.5 mr-1.5" />
                    Return to Library
                  </Button>
                </div>
              </div>
            ))
          )}
        </div>
      </Card>

      {/* Issued to Learners (Teacher -> Learners) */}
      <Card className="border border-slate-200/80 shadow-sm rounded-3xl bg-white overflow-hidden">
        <div className="p-5 sm:p-6 border-b border-slate-100 flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="text-base font-black text-slate-900 flex items-center gap-2">
              <GraduationCap className="w-5 h-5 text-emerald-600" />
              Issued to Learners
            </h2>
            <p className="text-xs text-slate-500 font-medium mt-0.5">
              Teacher -&gt; Learners
            </p>
          </div>
          <Button
            onClick={() => {
              pendingIssueRef.current = null;
              setIsIssueOpen(true);
            }}
            size="sm"
            data-testid="issue-to-learner-button"
            className="bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold rounded-xl flex items-center gap-2"
          >
            <BookmarkCheck className="w-4 h-4" />
            Issue to Learner
          </Button>
        </div>

        {/* Filter tabs and search input */}
        <div className="p-4 sm:p-5 bg-slate-50/70 border-b border-slate-100 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-1.5 bg-slate-200/60 p-1 rounded-xl">
            <button
              onClick={() => setTeacherTableTab('all')}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all ${
                teacherTableTab === 'all'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              All ({issuedToLearners.length})
            </button>
            <button
              onClick={() => setTeacherTableTab('issued')}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all ${
                teacherTableTab === 'issued'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Issued ({issuedToLearners.filter((l: any) => !isReturnedRecord(l) && isActiveLoan(l)).length})
            </button>
            <button
              onClick={() => setTeacherTableTab('returned')}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all ${
                teacherTableTab === 'returned'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Returned ({issuedToLearners.filter((l: any) => isReturnedRecord(l) || !isActiveLoan(l)).length})
            </button>
          </div>
          <div className="w-full sm:w-72">
            <input
              type="text"
              placeholder="Search learner, textbook, grade..."
              value={teacherTableSearch}
              onChange={(e) => setTeacherTableSearch(e.target.value)}
              className="w-full bg-white border border-slate-200 rounded-xl px-3.5 py-2 text-xs font-medium text-slate-800 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500"
            />
          </div>
        </div>

        {/* Structured Table */}
        {(() => {
          const filteredRows = issuedToLearners.filter((l: any) => {
            const returned = isReturnedRecord(l) || !isActiveLoan(l);
            if (teacherTableTab === 'issued' && returned) return false;
            if (teacherTableTab === 'returned' && !returned) return false;

            if (!teacherTableSearch.trim()) return true;
            const q = teacherTableSearch.trim().toLowerCase();
            const title = bookTitleOf(l).toLowerCase();
            const learner = borrowerNameOf(l).toLowerCase();
            const gs = gradeStreamOf(l).toLowerCase();
            return title.includes(q) || learner.includes(q) || gs.includes(q);
          });

          if (issuedToLearners.length === 0) {
            return (
              <div className="p-10 text-center">
                <GraduationCap className="w-10 h-10 text-slate-300 mx-auto mb-3" />
                <p className="text-sm font-bold text-slate-700">
                  No textbooks / items issued to learners yet.
                </p>
                <p className="text-xs text-slate-500 mt-1">
                  Use “Issue to Learner” to issue a textbook / item to a learner
                  in your grade and stream.
                </p>
              </div>
            );
          }

          if (filteredRows.length === 0) {
            return (
              <div className="p-10 text-center">
                <BookOpen className="w-10 h-10 text-slate-300 mx-auto mb-3" />
                <p className="text-sm font-bold text-slate-700">
                  No records match your filter search.
                </p>
                <p className="text-xs text-slate-500 mt-1">
                  Try clearing your search or switching tabs.
                </p>
              </div>
            );
          }

          return (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-slate-50/80 border-b border-slate-200 text-slate-500 uppercase tracking-wider font-extrabold text-[10px]">
                    <th className="py-3 px-4">Textbook / Item</th>
                    <th className="py-3 px-4">Learner</th>
                    <th className="py-3 px-4">Grade / Stream</th>
                    <th className="py-3 px-4">Qty</th>
                    <th className="py-3 px-4">Due / Returned Date</th>
                    <th className="py-3 px-4">Condition</th>
                    <th className="py-3 px-4">Status</th>
                    <th className="py-3 px-4 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 font-medium text-slate-700">
                  {filteredRows.map((loan: any, idx: number) => {
                    const returned = isReturnedRecord(loan) || !isActiveLoan(loan);
                    const cond = conditionOf(loan);
                    const retDate = returnedDateOf(loan);
                    const active = isActiveLoan(loan) && !returned;

                    return (
                      <tr key={loan.id || idx} className="hover:bg-slate-50/60 transition-colors">
                        <td className="py-3.5 px-4 font-bold text-slate-900">
                          {bookTitleOf(loan)}
                        </td>
                        <td className="py-3.5 px-4 font-semibold text-slate-800">
                          {borrowerNameOf(loan) || 'Learner'}
                        </td>
                        <td className="py-3.5 px-4 text-slate-600 font-medium">
                          {gradeStreamOf(loan) || '—'}
                        </td>
                        <td className="py-3.5 px-4 font-bold text-slate-900">
                          {loan.qty_issued ?? loan.quantity ?? loan.copies ?? 1}
                        </td>
                        <td className="py-3.5 px-4 text-slate-600">
                          {returned ? (
                            <span className="text-emerald-700 font-semibold" title="Returned Date">
                              Returned: {retDate || 'Completed'}
                            </span>
                          ) : (
                            <span className="text-slate-700 font-medium" title="Due Date">
                              Due: {dueDateOf(loan)}
                            </span>
                          )}
                        </td>
                        <td className="py-3.5 px-4">
                          {returned ? (
                            <span
                              className={`px-2 py-0.5 rounded-md text-[11px] font-bold ${
                                cond.toLowerCase() === 'good'
                                  ? 'bg-emerald-100 text-emerald-800'
                                  : cond.toLowerCase() === 'fair'
                                    ? 'bg-amber-100 text-amber-800'
                                    : cond
                                      ? 'bg-rose-100 text-rose-800'
                                      : 'bg-slate-100 text-slate-700'
                              }`}
                            >
                              {cond || 'Good'}
                            </span>
                          ) : (
                            <span className="text-slate-400">—</span>
                          )}
                        </td>
                        <td className="py-3.5 px-4">
                          {renderLoanStatus(loan)}
                        </td>
                        <td className="py-3.5 px-4 text-right">
                          {active ? (
                            <Button
                              onClick={() => openReturnForLoan(loan)}
                              size="sm"
                              data-testid={`return-from-learner-${loan.id || idx}`}
                              className="bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-bold rounded-xl h-8 px-3 shadow-sm"
                            >
                              <RotateCcw className="w-3.5 h-3.5 mr-1" />
                              Return from Learner
                            </Button>
                          ) : (
                            <span className="text-emerald-600 font-bold text-[11px] bg-emerald-50 px-2.5 py-1 rounded-full inline-block">
                              Returned
                            </span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          );
        })()}
      </Card>

      {/* Modals (existing library workflows, unchanged) */}
      <IssueBookModal
        isOpen={isIssueOpen}
        onClose={() => setIsIssueOpen(false)}
        book={null}
        scopeToTeacher={{
          name: teacherIdentity.displayName,
          id: teacherIdentity.displayId,
          staffId: teacherIdentity.staffId,
          userId: teacherIdentity.userId,
          email: teacherIdentity.displayEmail,
        }}
        onConfirmIssue={(issueData: any) => {
          pendingIssueRef.current = issueData;
        }}
        onIssueBook={handleIssueBookInventoryOnly}
        onSuccess={() => {
          stampIssuedByTeacher();
          loadData();
        }}
      />

      <ProcessReturnModal
        isOpen={isReturnOpen}
        onClose={() => {
          setIsReturnOpen(false);
          setSelectedLoanForReturn(null);
        }}
        log={selectedLoanForReturn}
        logs={activeLoansForReturn as any}
        onConfirmReturn={handleConfirmReturn}
      />
    </div>
  );
}
