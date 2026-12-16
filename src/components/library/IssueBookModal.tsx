import React, { useState, useEffect, useMemo } from 'react';
import { X, BookOpen, User, Calendar, Hash, ShieldCheck, Check, Search, Info } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { toast } from '@/components/ui/use-toast';
import { getStaffAllocationPairs, getStaffAllocationClassOptions } from '@/utils/classLockUtils';
import {
  filterLibraryTombstoned,
  isLibraryInventoryRecord,
} from '@/utils/deletedTombstones';
import { useSchoolStore } from '@/store/useSchoolStore';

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
  onIssueSuccess?: () => void;
  scopeToTeacher?: {
    id?: string;
    staffId?: string;
    userId?: string;
    name?: string;
    email?: string;
    assignedClasses?: any[];
    assignedClass?: string;
    homeroomGrade?: string;
    homeroomStream?: string;
    allocationRules?: any[];
    allocations?: any[];
  } | null;
}

export const IssueBookModal: React.FC<IssueBookModalProps> = ({
  isOpen,
  onClose,
  book,
  onIssueSuccess,
  scopeToTeacher,
}) => {
  const teacherValues = useMemo(() => [
    scopeToTeacher?.name,
    scopeToTeacher?.id,
    scopeToTeacher?.staffId,
    scopeToTeacher?.userId,
    scopeToTeacher?.email,
  ].filter(Boolean) as string[], [scopeToTeacher]);

  const schoolStore = useSchoolStore();
  const rawInventory = schoolStore.libraryInventory || schoolStore.libraryBooks || [];
  const rawCirculation = schoolStore.libraryCirculation || schoolStore.libraryLoans || [];

  const inventoryList = useMemo(() => {
    const baseInventory = filterLibraryTombstoned(rawInventory.filter(isLibraryInventoryRecord));
    if (!scopeToTeacher) return baseInventory;

    // When scoped to a teacher, build dropdown from teacher's active Librarian -> Teacher custody records
    const teacherCustodyMap = teacherCustodyByItem; // itemId -> total active custody copies
    const teacherActiveLoansMap = teacherIssuedLearnerCounts; // itemId -> copies issued to learners

    const custodyItemsMap = new Map<string, { id: string; title: string; category: string; quantity: number; available: number }>();

    circulationList.forEach((loan: any) => {
      const isStaffLoan = loan.borrowerType === 'staff' || loan.recipientType === 'staff';
      if (isStaffLoan) {
        const bName = String(loan.borrowerName || loan.staffName || '').trim().toLowerCase();
        const matchesTeacher = teacherValues.some(tv => tv && bName.includes(tv.toLowerCase()));
        if (matchesTeacher) {
          const bId = loan.bookId || loan.itemId || loan.title || loan.bookTitle;
          const bTitle = loan.bookTitle || loan.title || loan.name || bId || 'Library Item';
          const qty = Number(loan.quantity || loan.borrowedQuantity || 1);
          const ret = Number(loan.returnedQuantity || 0);
          const active = Math.max(0, qty - ret);
          if (active > 0 && bId) {
            const existing = custodyItemsMap.get(bId) || { id: bId, title: bTitle, category: loan.category || loan.type || 'Textbook', quantity: 0, available: 0 };
            existing.quantity += active;
            custodyItemsMap.set(bId, existing);
          }
        }
      }
    });

    const results: any[] = [];
    custodyItemsMap.forEach((item, bId) => {
      const issuedToLearners = teacherActiveLoansMap[bId] || 0;
      const available = Math.max(0, item.quantity - issuedToLearners);
      if (available > 0) {
        // Find matching inventory record if any for extra metadata
        const invMatch = baseInventory.find((inv: any) => (inv.id || inv.title || inv.name) === bId || (inv.title || '').trim().toLowerCase() === item.title.trim().toLowerCase());
        results.push({
          id: bId,
          title: item.title,
          category: invMatch?.category || invMatch?.type || item.category,
          quantity: available,
          copies: available,
          stock: available,
        });
      }
    });

    // If teacher has items in baseInventory that match custody keys or if custody list is empty, also include inventory matches
    if (results.length === 0) {
      baseInventory.forEach((inv: any) => {
        const id = inv.id || inv.title || inv.name;
        const custodyCount = teacherCustodyMap[id] || 0;
        const issuedCount = teacherActiveLoansMap[id] || 0;
        const avail = Math.max(0, custodyCount - issuedCount);
        if (avail > 0 || custodyCount === 0) {
          results.push({
            ...inv,
            quantity: custodyCount > 0 ? avail : (inv.quantity || inv.copies || inv.stock || 10),
          });
        }
      });
    }

    return results.length > 0 ? results : baseInventory;
  }, [rawInventory, scopeToTeacher, teacherCustodyByItem, teacherIssuedLearnerCounts, circulationList, teacherValues]);

  const circulationList = useMemo(() => {
    const list = rawCirculation;
    if (!scopeToTeacher) return list;
    return list.filter((item: any) => {
      const issuedBy = String(item.issuedBy || '').trim().toLowerCase();
      const teacherName = String(scopeToTeacher.name || '').trim().toLowerCase();
      const teacherEmail = String(scopeToTeacher.email || '').trim().toLowerCase();
      const teacherId = String(scopeToTeacher.id || scopeToTeacher.staffId || scopeToTeacher.userId || '').trim().toLowerCase();

      if (teacherId && (issuedBy === teacherId || String(item.teacherId || '').trim().toLowerCase() === teacherId)) {
        return true;
      }
      if (teacherName && (issuedBy === teacherName || String(item.teacherName || '').trim().toLowerCase() === teacherName)) {
        return true;
      }
      if (teacherEmail && (issuedBy === teacherEmail || String(item.teacherEmail || '').trim().toLowerCase() === teacherEmail)) {
        return true;
      }
      return false;
    });
  }, [rawCirculation, scopeToTeacher]);

  const teacherCustodyByItem = useMemo(() => {
    const custody: Record<string, number> = {};
    if (!scopeToTeacher) return custody;

    circulationList.forEach((loan: any) => {
      if (loan.borrowerType === 'staff' || loan.recipientType === 'staff') {
        const bName = String(loan.borrowerName || loan.staffName || '').trim().toLowerCase();
        const matchesTeacher = teacherValues.some(tv => tv && bName.includes(tv.toLowerCase()));
        if (matchesTeacher) {
          const bId = loan.bookId || loan.itemId || loan.title || loan.bookTitle;
          if (bId) {
            const qty = Number(loan.quantity || loan.borrowedQuantity || 1);
            const ret = Number(loan.returnedQuantity || 0);
            const active = Math.max(0, qty - ret);
            custody[bId] = (custody[bId] || 0) + active;
          }
        }
      }
    });
    return custody;
  }, [circulationList, scopeToTeacher, teacherValues]);

  const teacherIssuedLearnerCounts = useMemo(() => {
    const byItem: Record<string, number> = {};
    circulationList.forEach((loan: any) => {
      const isStaffLoan = loan.borrowerType === 'staff' || loan.recipientType === 'staff';
      if (!isStaffLoan && loan.status !== 'returned' && loan.status !== 'completed') {
        const bId = loan.bookId || loan.itemId || loan.title || loan.bookTitle;
        if (bId) {
          const qty = Number(loan.quantity || loan.borrowedQuantity || 1);
          const ret = Number(loan.returnedQuantity || 0);
          const active = Math.max(0, qty - ret);
          byItem[bId] = (byItem[bId] || 0) + active;
        }
      }
    });
    return byItem;
  }, [circulationList]);

  const [selectedBookId, setSelectedBookId] = useState<string>('');
  const [borrowerType, setBorrowerType] = useState<'learner' | 'staff'>('learner');
  const [borrowerName, setBorrowerName] = useState<string>('');
  const [borrowerId, setBorrowerId] = useState<string>('');
  const [grade, setGrade] = useState<string>('');
  const [stream, setStream] = useState<string>('');
  const [quantity, setQuantity] = useState<number>(1);
  const [dueDate, setDueDate] = useState<string>('');
  const [notes, setNotes] = useState<string>('');
  const [searchTerm, setSearchTerm] = useState<string>('');

  const [gradesStreamsVersion, setGradesStreamsVersion] = useState(0);
  useEffect(() => {
    const handleStorage = () => setGradesStreamsVersion(v => v + 1);
    window.addEventListener('storage', handleStorage);
    window.addEventListener('munyaka_grades_streams_updated', handleStorage);
    return () => {
      window.removeEventListener('storage', handleStorage);
      window.removeEventListener('munyaka_grades_streams_updated', handleStorage);
    };
  }, []);

  const configuredGradesStreams = useMemo(() => {
    let activeTeacherRecord = scopeToTeacher;
    if (scopeToTeacher) {
      try {
        const staffStored = localStorage.getItem('munyaka_staff') || localStorage.getItem('school_staff');
        if (staffStored) {
          const staffParsed = JSON.parse(staffStored);
          if (Array.isArray(staffParsed)) {
            const tId = String(scopeToTeacher.id || scopeToTeacher.staffId || scopeToTeacher.userId || '').trim().toLowerCase();
            const tEmail = String(scopeToTeacher.email || '').trim().toLowerCase();
            const tName = String(scopeToTeacher.name || '').trim().toLowerCase();

            const matched = staffParsed.find((st: any) => {
              const sId = String(st.id || st.staffId || st.userId || '').trim().toLowerCase();
              const sEmail = String(st.email || '').trim().toLowerCase();
              const sName = String(st.name || st.fullName || '').trim().toLowerCase();
              if (tId && sId && sId === tId) return true;
              if (tEmail && sEmail && sEmail === tEmail) return true;
              if (tName && sName && (sName === tName || sName.includes(tName) || tName.includes(sName))) return true;
              return false;
            });
            if (matched) {
              activeTeacherRecord = { ...scopeToTeacher, ...matched };
            }
          }
        }
      } catch {}

      const teacherPairs = getStaffAllocationPairs(activeTeacherRecord);
      const gradesMap = new Map<string, Set<string>>();
      teacherPairs.forEach((pair) => {
        if (!pair.grade) return;
        const gName = String(pair.grade).trim();
        if (!gradesMap.has(gName)) {
          gradesMap.set(gName, new Set<string>());
        }
        if (pair.stream) {
          gradesMap.get(gName)!.add(String(pair.stream).trim());
        }
      });
      const grades: string[] = [];
      const streamsByGrade: Record<string, string[]> = {};
      gradesMap.forEach((streamSet, gName) => {
        grades.push(gName);
        streamsByGrade[gName] = Array.from(streamSet);
      });

      // Fallback if no structured pairs found but teacher has homeroom/assignedClass string
      if (grades.length === 0) {
        const fallbackClass = activeTeacherRecord?.assignedClass || (activeTeacherRecord as any)?.lockedClass || '';
        if (fallbackClass) {
          const parts = fallbackClass.split(/\s+/);
          const g = parts[0] ? `Grade ${parts[0].replace(/[^0-9]/g, '')}` : '';
          const s = parts.slice(1).join(' ');
          if (g) {
            grades.push(g);
            streamsByGrade[g] = s ? [s] : ['East', 'West'];
          }
        }
      }

      if (grades.length > 0) {
        return { grades, streamsByGrade };
      }
    }

    const keys = ['configured_streams', 'munyaka_grades', 'munyaka_grades_streams', 'munyaka_grades_streams_data', 'gradeStreamSettings', 'school_grades_streams_data'];
    for (const key of keys) {
      try {
        const raw = localStorage.getItem(key);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed) && parsed.length > 0) {
            const grades: string[] = [];
            const streamsByGrade: Record<string, string[]> = {};
            parsed.forEach((item: any) => {
              const gName = String(item.grade || item.name || '').trim();
              if (gName) {
                grades.push(gName);
                const rawStreams = item.streams || item.streamList || [];
                streamsByGrade[gName] = Array.isArray(rawStreams) ? rawStreams.map(String) : [];
              }
            });
            if (grades.length > 0) return { grades, streamsByGrade };
          } else if (parsed && typeof parsed === 'object') {
            const grades = Object.keys(parsed);
            const streamsByGrade: Record<string, string[]> = {};
            grades.forEach((g) => {
              const val = parsed[g];
              streamsByGrade[g] = Array.isArray(val) ? val.map(String) : [];
            });
            if (grades.length > 0) return { grades, streamsByGrade };
          }
        }
      } catch {}
    }
    return {
      grades: ['Grade 1', 'Grade 2', 'Grade 3', 'Grade 4', 'Grade 5', 'Grade 6', 'Grade 7', 'Grade 8'],
      streamsByGrade: {
        'Grade 1': ['East', 'West'],
        'Grade 2': ['East', 'West'],
        'Grade 3': ['East', 'West'],
        'Grade 4': ['East', 'West'],
        'Grade 5': ['East', 'West'],
        'Grade 6': ['East', 'West'],
        'Grade 7': ['East', 'West'],
        'Grade 8': ['East', 'West'],
      }
    };
  }, [gradesStreamsVersion, isOpen, scopeToTeacher]);

  const configuredGrades = configuredGradesStreams.grades;
  const configuredStreams = useMemo(() => {
    if (!grade) return [];
    const key = Object.keys(configuredGradesStreams.streamsByGrade).find(
      (k) => k.trim().toLowerCase() === grade.trim().toLowerCase()
    );
    const found = key ? configuredGradesStreams.streamsByGrade[key] : [];
    if (scopeToTeacher && (!found || found.length === 0)) {
      // If teacher has grade-wide allocation or streams missing, fall back to global streams for this grade
      try {
        const globalRaw = localStorage.getItem('munyaka_grades_streams') || localStorage.getItem('gradeStreamSettings');
        if (globalRaw) {
          const globalParsed = JSON.parse(globalRaw);
          if (Array.isArray(globalParsed)) {
            const match = globalParsed.find((item: any) => String(item.grade || item.name || '').trim().toLowerCase() === grade.trim().toLowerCase());
            if (match && Array.isArray(match.streams)) {
              return match.streams.map(String);
            }
          }
        }
      } catch {}
      return ['East', 'West', 'North', 'South'];
    }
    return found;
  }, [configuredGradesStreams, grade, scopeToTeacher]);

  useEffect(() => {
    if (configuredGrades.length === 0) {
      if (grade) setGrade('');
      return;
    }
    const gradeStillValid = configuredGrades.some(
      (g) => g.trim().toLowerCase() === grade.trim().toLowerCase()
    );
    if (!gradeStillValid || !grade) {
      setGrade(configuredGrades[0]);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [configuredGrades]);

  useEffect(() => {
    if (isOpen && scopeToTeacher && configuredGrades.length > 0) {
      if (!grade || !configuredGrades.some(g => g.trim().toLowerCase() === grade.trim().toLowerCase())) {
        const firstG = configuredGrades[0];
        setGrade(firstG);
        const streamsForFirstG = configuredGradesStreams.streamsByGrade[firstG] || [];
        if (streamsForFirstG.length > 0) {
          setStream(streamsForFirstG[0]);
        }
      }
    }
  }, [isOpen, scopeToTeacher, configuredGrades, configuredGradesStreams]);

  useEffect(() => {
    if (!grade) {
      setStream('');
      return;
    }
    const streams = configuredGradesStreams.streamsByGrade[grade] || 
      configuredGradesStreams.streamsByGrade[Object.keys(configuredGradesStreams.streamsByGrade).find(k => k.trim().toLowerCase() === grade.trim().toLowerCase()) || ''] || [];
    if (streams.length > 0) {
      if (!stream || !streams.some(s => s.trim().toLowerCase() === stream.trim().toLowerCase())) {
        setStream(streams[0]);
      }
    } else {
      setStream('');
    }
  }, [grade, configuredGradesStreams]);

  useEffect(() => {
    if (isOpen) {
      if (book) {
        setSelectedBookId(book.id || book.title || book.name || '');
      } else if (inventoryList.length > 0) {
        setSelectedBookId(inventoryList[0].id || inventoryList[0].title || '');
      }
      if (configuredGrades.length > 0 && !grade) {
        setGrade(configuredGrades[0]);
      }
      setQuantity(1);
      const defaultDue = new Date();
      defaultDue.setDate(defaultDue.getDate() + 14);
      setDueDate(defaultDue.toISOString().split('T')[0]);
      setBorrowerName('');
      setBorrowerId('');
      setNotes('');
    }
  }, [isOpen, book, inventoryList, configuredGrades]);

  const selectedBook = useMemo(() => {
    return inventoryList.find((b: any) => (b.id || b.title || b.name) === selectedBookId) || book;
  }, [inventoryList, selectedBookId, book]);

  const totalStock = Number(selectedBook?.quantity || selectedBook?.copies || selectedBook?.stock || 10);
  const activeBorrowed = scopeToTeacher
    ? (teacherCustodyByItem[selectedBookId] || teacherIssuedLearnerCounts[selectedBookId] || 0)
    : Number(selectedBook?.borrowed || 0);
  const remainingStock = Math.max(0, totalStock - activeBorrowed);

  const learnersList = useMemo(() => {
    try {
      const stored = localStorage.getItem('munyaka_learners') || localStorage.getItem('school_learners');
      if (stored) {
        const parsed = JSON.parse(stored);
        if (Array.isArray(parsed)) return parsed;
      }
    } catch {}
    return [
      { id: 'L01', name: 'Alice Mwangi', grade: 'Grade 7', stream: 'East' },
      { id: 'L02', name: 'Brian Omondi', grade: 'Grade 7', stream: 'East' },
      { id: 'L03', name: 'Cynthia Cheptoo', grade: 'Grade 8', stream: 'West' },
    ];
  }, []);

  const filteredLearners = useMemo(() => {
    return learnersList.filter((l: any) => {
      const lGrade = String(l.grade || l.class || '').trim().toLowerCase();
      const lStream = String(l.stream || '').trim().toLowerCase();
      const targetGrade = String(grade || '').trim().toLowerCase();
      const targetStream = String(stream || '').trim().toLowerCase();

      if (targetGrade && lGrade && lGrade !== targetGrade) return false;
      if (targetStream && lStream && lStream !== targetStream) return false;
      return true;
    });
  }, [learnersList, grade, stream]);

  const staffList = useMemo(() => {
    try {
      const stored = localStorage.getItem('munyaka_staff') || localStorage.getItem('school_staff');
      if (stored) {
        const parsed = JSON.parse(stored);
        if (Array.isArray(parsed)) return parsed;
      }
    } catch {}
    return [
      { id: 'S01', name: 'Teacher Jane' },
      { id: 'S02', name: 'Teacher Mark' },
    ];
  }, []);

  const handleIssue = (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedBookId && !selectedBook) {
      toast({ title: 'Select a book or item', variant: 'destructive' });
      return;
    }
    if (!borrowerName.trim()) {
      toast({ title: 'Please provide a borrower name', variant: 'destructive' });
      return;
    }
    if (quantity <= 0) {
      toast({ title: 'Quantity must be at least 1', variant: 'destructive' });
      return;
    }
    if (quantity > remainingStock && !scopeToTeacher) {
      toast({ title: `Cannot issue ${quantity}. Only ${remainingStock} available in stock.`, variant: 'destructive' });
      return;
    }

    const newCirculationRecord = {
      id: 'circ_' + Date.now() + '_' + Math.random().toString(36).substr(2, 5),
      bookId: selectedBook?.id || selectedBookId,
      bookTitle: selectedBook?.title || selectedBook?.name || selectedBook?.bookTitle || 'Library Item',
      borrowerType,
      borrowerName: borrowerName.trim(),
      borrowerId: borrowerId.trim() || 'ID_' + Date.now(),
      grade: borrowerType === 'learner' ? grade : '',
      stream: borrowerType === 'learner' ? stream : '',
      quantity,
      borrowedDate: new Date().toISOString(),
      dueDate: dueDate || new Date(Date.now() + 14 * 86400000).toISOString(),
      status: 'issued',
      returnedQuantity: 0,
      notes: notes.trim(),
      issuedBy: scopeToTeacher?.name || scopeToTeacher?.email || 'Teacher Portal',
      teacherId: scopeToTeacher?.id || scopeToTeacher?.staffId || scopeToTeacher?.userId || '',
      teacherName: scopeToTeacher?.name || '',
    };

    try {
      const existingCirc = [...rawCirculation, newCirculationRecord];
      schoolStore.setLibraryCirculation?.(existingCirc);
      localStorage.setItem('munyaka_library_circulation', JSON.stringify(existingCirc));
      window.dispatchEvent(new Event('storage'));
      window.dispatchEvent(new Event('munyaka_library_updated'));

      toast({
        title: 'Item Issued Successfully',
        description: `Successfully issued ${quantity}x "${newCirculationRecord.bookTitle}" to ${newCirculationRecord.borrowerName}.`
      });

      if (onIssueSuccess) onIssueSuccess();
      onClose();
    } catch (err: any) {
      toast({ title: 'Error issuing item', description: err?.message || 'Unknown error', variant: 'destructive' });
    }
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4 animate-in fade-in duration-200">
      <div className="bg-white rounded-2xl shadow-2xl w-full max-w-lg overflow-hidden border border-slate-100 flex flex-col max-h-[90vh]">
        {/* Header */}
        <div className="px-6 py-5 bg-gradient-to-r from-emerald-600 to-teal-700 text-white flex items-center justify-between">
          <div className="flex items-center space-x-3">
            <div className="p-2.5 bg-white/10 rounded-xl backdrop-blur-md">
              <BookOpen className="w-6 h-6 text-emerald-100" />
            </div>
            <div>
              <h2 className="text-lg font-bold">Issue Textbook / Item</h2>
              <p className="text-xs text-emerald-100/90">
                {scopeToTeacher ? `Teacher Portal (${scopeToTeacher.name || 'Teacher'})` : 'Record book checkout or equipment loan'}
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-2 text-white/80 hover:text-white hover:bg-white/10 rounded-xl transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Form Body */}
        <form onSubmit={handleIssue} className="p-6 space-y-5 overflow-y-auto flex-1">
          {/* Select Book */}
          <div>
            <Label className="block text-xs font-semibold text-slate-600 uppercase tracking-wider mb-1">
              Select Textbook / Item *
            </Label>
            <select
              value={selectedBookId}
              onChange={(e) => setSelectedBookId(e.target.value)}
              className="w-full bg-white border border-slate-200 rounded-xl py-2.5 px-3 text-sm text-slate-800 focus:outline-none focus:ring-2 focus:ring-emerald-500/20"
            >
              {inventoryList.length === 0 ? (
                <option value="">No library items available</option>
              ) : (
                inventoryList.map((item: any) => {
                  const id = item.id || item.title || item.name;
                  const title = item.title || item.name || item.bookTitle || 'Untitled';
                  const cat = item.category || item.type || 'General';
                  return (
                    <option key={id} value={id}>
                      {title} ({cat}) - Stock: {item.quantity || item.copies || item.stock || 10}
                    </option>
                  );
                })
              )}
            </select>
            {selectedBook && (
              <div className="mt-2 text-xs text-slate-500 flex items-center justify-between bg-slate-50 p-2.5 rounded-xl border border-slate-100">
                <span>Total Copies: <strong className="text-slate-700">{totalStock}</strong></span>
                <span>Active Loans: <strong className="text-slate-700">{activeBorrowed}</strong></span>
                <span>Remaining: <strong className="text-emerald-600">{remainingStock}</strong></span>
              </div>
            )}
          </div>

          {/* Borrower Type */}
          <div>
            <Label className="block text-xs font-semibold text-slate-600 uppercase tracking-wider mb-1.5">
              Borrower Type *
            </Label>
            <div className="grid grid-cols-2 gap-3">
              <button
                type="button"
                onClick={() => { setBorrowerType('learner'); setBorrowerName(''); setBorrowerId(''); }}
                className={`py-2 px-4 rounded-xl text-sm font-medium transition-all flex items-center justify-center space-x-2 border ${
                  borrowerType === 'learner'
                    ? 'bg-emerald-50 border-emerald-500 text-emerald-700 shadow-sm'
                    : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'
                }`}
              >
                <User className="w-4 h-4" />
                <span>Learner / Student</span>
              </button>
              {!scopeToTeacher && (
                <button
                  type="button"
                  onClick={() => { setBorrowerType('staff'); setBorrowerName(''); setBorrowerId(''); }}
                  className={`py-2 px-4 rounded-xl text-sm font-medium transition-all flex items-center justify-center space-x-2 border ${
                    borrowerType === 'staff'
                      ? 'bg-emerald-50 border-emerald-500 text-emerald-700 shadow-sm'
                      : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'
                  }`}
                >
                  <ShieldCheck className="w-4 h-4" />
                  <span>Staff Member</span>
                </button>
              )}
            </div>
          </div>

          {/* Grade & Stream (if learner) */}
          {borrowerType === 'learner' && (
            <div className="grid grid-cols-2 gap-4">
              <div>
                <Label className="block text-xs font-semibold text-slate-600 uppercase tracking-wider mb-1">
                  Grade / Class *
                </Label>
                <select
                  value={grade}
                  onChange={(e) => setGrade(e.target.value)}
                  className="w-full bg-white border border-slate-200 rounded-xl py-2 px-3 text-sm text-slate-700 focus:outline-none focus:ring-2 focus:ring-emerald-500/20"
                >
                  {configuredGrades.length === 0 ? (
                    <option value="">No grades configured</option>
                  ) : (
                    configuredGrades.map((g, idx) => (
                      <option key={idx} value={g}>
                        {g}
                      </option>
                    ))
                  )}
                </select>
                {scopeToTeacher && (
                  <p className="text-[10px] text-emerald-600 font-medium mt-1">Allocated grades only</p>
                )}
              </div>

              <div>
                <Label className="block text-xs font-semibold text-slate-600 uppercase tracking-wider mb-1">
                  Stream *
                </Label>
                <select
                  value={stream}
                  onChange={(e) => setStream(e.target.value)}
                  className="w-full bg-white border border-slate-200 rounded-xl py-2 px-3 text-sm text-slate-700 focus:outline-none focus:ring-2 focus:ring-emerald-500/20"
                >
                  {configuredStreams.length === 0 ? (
                    <option value="">No streams configured</option>
                  ) : (
                    configuredStreams.map((s, idx) => (
                      <option key={idx} value={s}>
                        {s}
                      </option>
                    ))
                  )}
                </select>
                {scopeToTeacher && (
                  <p className="text-[10px] text-emerald-600 font-medium mt-1">Allocated streams only</p>
                )}
              </div>
            </div>
          )}

          {/* Borrower Name */}
          <div>
            <Label className="block text-xs font-semibold text-slate-600 uppercase tracking-wider mb-1">
              Borrower Full Name *
            </Label>
            {borrowerType === 'learner' ? (
              <select
                value={borrowerName}
                onChange={(e) => {
                  const val = e.target.value;
                  setBorrowerName(val);
                  const found = filteredLearners.find((l: any) => (l.name || l.fullName) === val);
                  if (found) setBorrowerId(found.admissionNumber || found.admNo || found.id || '');
                }}
                className="w-full bg-white border border-slate-200 rounded-xl py-2.5 px-3 text-sm text-slate-800 focus:outline-none focus:ring-2 focus:ring-emerald-500/20"
              >
                <option value="">-- Select Learner in {grade} {stream} --</option>
                {filteredLearners.map((l: any, idx: number) => {
                  const name = l.name || l.fullName || 'Learner';
                  const adm = l.admissionNumber || l.admNo || l.id || '';
                  return (
                    <option key={idx} value={name}>
                      {name} {adm ? `(${adm})` : ''}
                    </option>
                  );
                })}
              </select>
            ) : (
              <select
                value={borrowerName}
                onChange={(e) => {
                  const val = e.target.value;
                  setBorrowerName(val);
                  const found = staffList.find((s: any) => (s.name || s.fullName) === val);
                  if (found) setBorrowerId(found.id || found.staffId || '');
                }}
                className="w-full bg-white border border-slate-200 rounded-xl py-2.5 px-3 text-sm text-slate-800 focus:outline-none focus:ring-2 focus:ring-emerald-500/20"
              >
                <option value="">-- Select Staff Member --</option>
                {staffList.map((s: any, idx: number) => {
                  const name = s.name || s.fullName || 'Staff';
                  return (
                    <option key={idx} value={name}>
                      {name}
                    </option>
                  );
                })}
              </select>
            )}
          </div>

          {/* Quantity & Due Date */}
          <div className="grid grid-cols-2 gap-4">
            <div>
              <Label className="block text-xs font-semibold text-slate-600 uppercase tracking-wider mb-1">
                Quantity *
              </Label>
              <Input
                type="number"
                min="1"
                max={scopeToTeacher ? 99 : remainingStock}
                value={quantity}
                onChange={(e) => setQuantity(Math.max(1, parseInt(e.target.value) || 1))}
                className="rounded-xl border-slate-200"
              />
            </div>
            <div>
              <Label className="block text-xs font-semibold text-slate-600 uppercase tracking-wider mb-1">
                Due Date *
              </Label>
              <Input
                type="date"
                value={dueDate}
                onChange={(e) => setDueDate(e.target.value)}
                className="rounded-xl border-slate-200"
              />
            </div>
          </div>

          {/* Notes */}
          <div>
            <Label className="block text-xs font-semibold text-slate-600 uppercase tracking-wider mb-1">
              Notes / Condition (Optional)
            </Label>
            <Input
              type="text"
              placeholder="e.g. Good condition, returned with bookmark"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              className="rounded-xl border-slate-200"
            />
          </div>

          {/* Action Buttons */}
          <div className="pt-3 border-t border-slate-100 flex items-center justify-end space-x-3">
            <Button
              type="button"
              variant="outline"
              onClick={onClose}
              className="rounded-xl border-slate-200 text-slate-700 hover:bg-slate-50"
            >
              Cancel
            </Button>
            <Button
              type="submit"
              className="rounded-xl bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-700 hover:to-teal-700 text-white shadow-md shadow-emerald-600/20"
            >
              Issue Item
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
};
