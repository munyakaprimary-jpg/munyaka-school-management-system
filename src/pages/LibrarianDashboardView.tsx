import React, { useState, useEffect, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '@/context/AuthContext';
import {
  BookOpen,
  BookMarked,
  Sparkles,
  BookCheck,
  RotateCcw,
  History,
  Plus,
  FileText,
  AlertCircle,
  Library,
  ArrowRight,
} from 'lucide-react';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { showSuccess } from '@/utils/toast';
import { RegisterBookModal } from '@/components/library/RegisterBookModal';
import { IssueBookModal } from '@/components/library/IssueBookModal';
import { ProcessReturnModal } from '@/components/library/ProcessReturnModal';
import { Book, BorrowLog } from '@/types/library';
import {
  filterLibraryTombstoned,
  isLibraryInventoryRecord,
} from '@/utils/deletedTombstones';

export default function LibrarianDashboardView() {
  const { user } = useAuth();
  const navigate = useNavigate();

  // Dynamic staff display name: authenticated user first, then the active
  // Staff Registry record matched by id / staff id / email. Never hardcoded.
  const [registryStaffName, setRegistryStaffName] = useState('');
  const currentStaffName = String(
    user?.name || (user as any)?.fullName || (user as any)?.staffName || registryStaffName || ''
  ).trim();

  // State loaded from localStorage (same keys as LibraryResourcesView)
  const [books, setBooks] = useState<Book[]>([]);
  const [circulation, setCirculation] = useState<BorrowLog[]>([]);
  const [eResources, setEResources] = useState<any[]>([]);

  const [isRegisterOpen, setIsRegisterOpen] = useState(false);
  const [isIssueOpen, setIsIssueOpen] = useState(false);
  const [isReturnOpen, setIsReturnOpen] = useState(false);
  const [selectedBookForAction, setSelectedBookForAction] = useState<Book | null>(null);

  // Resolve the active librarian's Staff Registry display name by matching
  // the authenticated user's id / staff id / email against registry records.
  const resolveRegistryStaffName = () => {
    try {
      const ids = [user?.id, (user as any)?.staffId, (user as any)?.staff_id, user?.email]
        .map((v) => String(v || '').trim().toLowerCase())
        .filter(Boolean);
      if (ids.length === 0) return '';
      const keys = [
        'munyaka_staff',
        'munyaka_staff_directory',
        'munyaka_staff_db',
        'munyaka_staff_registry',
        'munyaka_staff_v2',
        'munyaka_staff_master_v2',
        'munyaka_master_staff_list',
        'staff_registry',
        'staff_list',
      ];
      for (const key of keys) {
        const raw = localStorage.getItem(key);
        if (!raw) continue;
        const parsed = JSON.parse(raw);
        if (!Array.isArray(parsed)) continue;
        const match = parsed.find((s: any) => {
          if (!s || typeof s !== 'object') return false;
          const candidates = [s.id, s.staffId, s.staff_id, s.email, s.tscNumber].map((v) =>
            String(v || '').trim().toLowerCase()
          );
          return ids.some((id) => candidates.includes(id));
        });
        if (match) {
          const n = String(
            match.name || match.fullName || `${match.firstName || ''} ${match.lastName || ''}`.trim() || ''
          ).trim();
          if (n) return n;
        }
      }
    } catch {}
    return '';
  };

  const loadLibraryData = () => {
    try {
      setRegistryStaffName(resolveRegistryStaffName());
      // Primary inventory key only (see LibraryResourcesView.loadData):
      // the old fallback chain resurrected deleted books from stale
      // mirrors. Tombstoned + loan-shaped/id-less ghosts are dropped.
      const rawBooks = localStorage.getItem('munyaka_library_inventory');
      if (rawBooks) {
        const parsed = JSON.parse(rawBooks);
        if (Array.isArray(parsed)) {
          setBooks(filterLibraryTombstoned(parsed).filter(isLibraryInventoryRecord));
        }
      }

      const rawCirc =
        localStorage.getItem('munyaka_library_circulation') ||
        localStorage.getItem('munyaka_library_loans');
      if (rawCirc) {
        const parsed = JSON.parse(rawCirc);
        if (Array.isArray(parsed)) setCirculation(parsed);
      }

      const rawRes =
        localStorage.getItem('munyaka_library_eresources') ||
        localStorage.getItem('munyaka_study_materials');
      if (rawRes) {
        const parsed = JSON.parse(rawRes);
        if (Array.isArray(parsed)) setEResources(parsed);
      }
    } catch {
      /* keep empty state */
    }
  };

  useEffect(() => {
    loadLibraryData();
    const handleStorage = (e: StorageEvent) => {
      if (!e.key || e.key.includes('library') || e.key.includes('study')) {
        loadLibraryData();
      }
    };
    window.addEventListener('storage', handleStorage);
    const interval = setInterval(loadLibraryData, 2000);
    return () => {
      window.removeEventListener('storage', handleStorage);
      clearInterval(interval);
    };
  }, []);

  // KPI computations
  const totalTitles = books.length;
  const totalCopies = books.reduce(
    (acc, b) => acc + Number((b as any).quantity || (b as any).copies || (b as any).stock || b.totalCopies || 1),
    0
  );

  const todayDate = new Date();
  const activeLoans = circulation.filter((c) => {
    const st = String(c?.status || '').toUpperCase();
    return (
      st === 'ISSUED' ||
      st === 'ACTIVE' ||
      st === 'BORROWED' ||
      st === 'DISPENSED' ||
      !c?.returnDate
    );
  }).length;

  const overdueBooks = circulation.filter((c) => {
    const st = String(c?.status || '').toUpperCase();
    const isIssued =
      st === 'ISSUED' ||
      st === 'ACTIVE' ||
      st === 'BORROWED' ||
      st === 'OVERDUE' ||
      !c?.returnDate;
    const due = (c as any).dueDate || (c as any).returnDeadline;
    return isIssued && (st === 'OVERDUE' || (due && new Date(due) < todayDate));
  }).length;

  const eResourceCount = eResources.length;

  // Recent circulation / overdue items (last 6)
  const recentCirculation = useMemo(() => {
    return [...circulation]
      .sort(
        (a, b) =>
          new Date((b as any).issuedDate || (b as any).date_issued || 0).getTime() -
          new Date((a as any).issuedDate || (a as any).date_issued || 0).getTime()
      )
      .slice(0, 6);
  }, [circulation]);

  const handleRegisterBook = (bookData: any) => {
    const newBook: Book = {
      id: `book-${Date.now()}`,
      title: String(bookData.title || '').trim(),
      author: bookData.author || 'General Inventory',
      isbn: bookData.isbn || `ISBN-${Math.floor(1000 + Math.random() * 9000)}`,
      category: bookData.category || 'Textbook',
      itemType: bookData.itemType || bookData.category || 'Textbook',
      totalCopies: bookData.stock || 30,
      availableCopies: bookData.stock || 30,
      borrowed: 0,
      stock: bookData.stock || 30,
      subject: bookData.subject || 'General',
      grade: bookData.grade || 'All',
      publisher: bookData.publisher || 'Munyaka Press',
    };
    const updated = [newBook, ...books];
    setBooks(updated);
    localStorage.setItem('munyaka_library_inventory', JSON.stringify(updated));
    localStorage.setItem('munyaka_library_books', JSON.stringify(updated));
    showSuccess('Item Cataloged Successfully');
    setIsRegisterOpen(false);
  };

  const handleIssueBook = async (
    bookId: string,
    borrowerName: string,
    borrowerType: 'Student' | 'Staff',
    dueDate: string,
    quantity: number,
    grade?: string,
    stream?: string
  ) => {
    const targetBook = books.find((b) => b.id === bookId);
    if (!targetBook) return;

    const newLog: BorrowLog = {
      id: `log-${Date.now()}`,
      bookId: targetBook.id,
      bookTitle: targetBook.title,
      borrowerName,
      borrowerType,
      accession_no: grade && stream ? `${grade} - ${stream}` : 'General',
      issuedDate: new Date().toISOString().slice(0, 10),
      dueDate,
      status: 'Active',
      qty_issued: quantity,
      qty_returned: 0,
      qty_lost: 0,
    };

    const updatedLogs = [newLog, ...circulation];
    setCirculation(updatedLogs);
    localStorage.setItem('munyaka_library_circulation', JSON.stringify(updatedLogs));
    localStorage.setItem('munyaka_library_loans', JSON.stringify(updatedLogs));

    const updatedBooks = books.map((b) => {
      if (b.id === bookId) {
        const currentBorrowed = b.borrowed || 0;
        const newBorrowed = currentBorrowed + quantity;
        const total = b.totalCopies ?? b.stock ?? 30;
        return {
          ...b,
          borrowed: newBorrowed,
          availableCopies: Math.max(0, total - newBorrowed),
        };
      }
      return b;
    });
    setBooks(updatedBooks);
    localStorage.setItem('munyaka_library_inventory', JSON.stringify(updatedBooks));
    localStorage.setItem('munyaka_library_books', JSON.stringify(updatedBooks));

    showSuccess(
      `Material Issued Successfully: Checked out ${quantity} of "${targetBook.title}" to ${borrowerName} (${borrowerType}).`
    );
    setIsIssueOpen(false);
    setSelectedBookForAction(null);
  };

  const handleConfirmReturn = (
    logId: string,
    qtyReturned: number,
    qtyLost: number,
    condition?: string,
    returnDate?: string
  ) => {
    const target = circulation.find((c) => c.id === logId);
    if (!target) return;

    const returnedAt = returnDate || new Date().toISOString().split('T')[0];
    const returned =
      Number(target.qty_returned ?? (target as any).returnedQuantity ?? 0) + qtyReturned;
    const lost =
      Number(target.qty_lost ?? (target as any).lostQuantity ?? 0) + qtyLost;
    const totalQty = Number(
      target.qty_issued ?? (target as any).quantity ?? (target as any).copies ?? 1
    );
    const fullyClosed = returned + lost >= totalQty;
    const status = fullyClosed ? 'RETURNED' : 'PARTIAL';

    const updatedCirculation: BorrowLog[] = circulation.map((c) =>
      c.id === logId
        ? {
            ...c,
            status,
            returnedAt,
            returnDate: returnedAt,
            condition: condition || (c as any).condition,
            condition_on_return: condition || (c as any).condition_on_return || 'Good',
            qty_returned: returned,
            qty_lost: lost,
            returnedQuantity: returned,
            lostQuantity: lost,
          } as BorrowLog
        : c
    );
    setCirculation(updatedCirculation);
    localStorage.setItem('munyaka_library_circulation', JSON.stringify(updatedCirculation));
    localStorage.setItem('munyaka_library_loans', JSON.stringify(updatedCirculation));

    if (qtyReturned > 0) {
      const matchBook = (b: any) =>
        (target.bookId && String(b.id) === String(target.bookId)) ||
        String(b.title || (b as any).name || '') ===
          String(target.bookTitle || (target as any).title || '');
      const updatedBooks = books.map((b) => {
        if (!matchBook(b)) return b;
        const totalCopies = Number(
          b.totalCopies ?? (b as any).quantity ?? (b as any).copies ?? b.stock ?? 0
        );
        const currentAvailable = Number(
          b.availableCopies ??
            (b as any).available ??
            (b as any).stockAvailable ??
            (b as any).quantity ??
            (b as any).copies ??
            b.stock ??
            0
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
      `Return Processed: ${target.borrowerName || (target as any).learnerName || 'Borrower'} returned ${qtyReturned} cop${qtyReturned === 1 ? 'y' : 'ies'} of "${target.bookTitle || (target as any).title || 'Textbook / Item Loan'}"${qtyLost > 0 ? ` (${qtyLost} lost)` : ''}.`
    );
    setIsReturnOpen(false);
    setSelectedBookForAction(null);
  };

  return (
    <div className="space-y-6 pb-12 max-w-7xl mx-auto px-4 font-sans">
      {/* Emerald hero banner — Librarian Dashboard only (image_9fddd5.jpg).
          Library & E-Resources stays clean without this card. */}
      <Card className="relative overflow-hidden border-0 shadow-lg rounded-3xl bg-gradient-to-br from-emerald-700 via-teal-700 to-emerald-900 text-white p-6 sm:p-8">
        <div className="absolute -right-10 -top-10 w-48 h-48 rounded-full bg-white/10 blur-2xl pointer-events-none" />
        <div className="absolute right-24 bottom-0 w-32 h-32 rounded-full bg-emerald-300/20 blur-2xl pointer-events-none" />
        <div className="relative space-y-4">
          <div className="inline-flex items-center flex-wrap gap-x-2 gap-y-1 rounded-full bg-white/15 border border-white/25 px-3.5 py-1.5 text-[11px] font-bold uppercase tracking-wider text-emerald-50">
            <Library className="w-3.5 h-3.5 shrink-0" />
            <span>LIBRARIAN DASHBOARD &amp; WORKSTATION</span>
            {currentStaffName && (
              <>
                <span aria-hidden="true">•</span>
                <span className="normal-case tracking-normal font-semibold">{currentStaffName}</span>
              </>
            )}
          </div>
          <h1 className="text-2xl sm:text-3xl lg:text-4xl font-black leading-tight">
            Library &amp; Learning Resource Center
          </h1>
          <p className="text-sm sm:text-base text-emerald-50/90 leading-relaxed max-w-2xl">
            Manage textbook &amp; item catalogs, student &amp; staff loans, overdue returns, borrower records, and digital CBC learning materials.
          </p>
          <div className="flex flex-wrap items-center gap-3 pt-1">
            <Button
              onClick={() => setIsIssueOpen(true)}
              className="bg-white text-emerald-800 hover:bg-emerald-50 font-bold text-xs sm:text-sm rounded-xl cursor-pointer shadow-sm"
            >
              <BookCheck className="w-4 h-4 mr-2" /> Issue Book / Item Loan
            </Button>
            <Button
              onClick={() => setIsReturnOpen(true)}
              className="bg-emerald-500 hover:bg-emerald-400 text-white font-bold text-xs sm:text-sm rounded-xl cursor-pointer shadow-sm border border-emerald-300/40"
            >
              <RotateCcw className="w-4 h-4 mr-2" /> Process Return
            </Button>
          </div>
          <div>
            <Button
              onClick={() => navigate('/library')}
              variant="outline"
              className="bg-transparent text-white border-white/50 hover:bg-white/10 hover:text-white font-bold text-xs sm:text-sm rounded-xl cursor-pointer"
            >
              Open Library Workstation <ArrowRight className="w-4 h-4 ml-2" />
            </Button>
          </div>
        </div>
      </Card>

      {/* KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <Card className="border border-slate-200/80 shadow-sm rounded-2xl bg-white p-6">
          <div className="flex items-center justify-between">
            <div>
              <p className="text-xs font-bold text-slate-500 uppercase tracking-wider">
                Total Textbooks / Items
              </p>
              <h3 className="text-3xl font-black text-slate-900 mt-1">
                {totalTitles} / {totalCopies}
              </h3>
              <p className="text-xs text-emerald-600 font-bold mt-1">
                Catalog Inventory
              </p>
            </div>
            <div className="w-12 h-12 rounded-2xl bg-emerald-50 text-emerald-600 flex items-center justify-center">
              <BookOpen className="w-6 h-6" />
            </div>
          </div>
        </Card>

        <Card className="border border-slate-200/80 shadow-sm rounded-2xl bg-white p-6">
          <div className="flex items-center justify-between">
            <div>
              <p className="text-xs font-bold text-slate-500 uppercase tracking-wider">
                Active Loans
              </p>
              <h3 className="text-3xl font-black text-slate-900 mt-1">
                {activeLoans}
              </h3>
              <p className="text-xs text-blue-600 font-bold mt-1">
                Currently Borrowed
              </p>
            </div>
            <div className="w-12 h-12 rounded-2xl bg-blue-50 text-blue-600 flex items-center justify-center">
              <BookMarked className="w-6 h-6" />
            </div>
          </div>
        </Card>

        <Card className={`border shadow-sm rounded-2xl bg-white p-6 ${overdueBooks > 0 ? 'border-amber-300 bg-amber-50/40' : 'border-slate-200/80'}`}>
          <div className="flex items-center justify-between">
            <div>
              <p className="text-xs font-bold text-slate-500 uppercase tracking-wider">
                Overdue Items
              </p>
              <h3 className={`text-3xl font-black ${overdueBooks > 0 ? 'text-amber-700' : 'text-slate-900'}`} mt-1>
                {overdueBooks}
              </h3>
              <p className={`text-xs font-bold ${overdueBooks > 0 ? 'text-amber-600' : 'text-slate-500'}`} mt-1>
                Past Due Date
              </p>
            </div>
            <div className={`w-12 h-12 rounded-2xl flex items-center justify-center ${overdueBooks > 0 ? 'bg-amber-100 text-amber-700' : 'bg-slate-100 text-slate-600'}`}>
              <AlertCircle className="w-6 h-6" />
            </div>
          </div>
        </Card>

        <Card className="border border-slate-200/80 shadow-sm rounded-2xl bg-white p-6">
          <div className="flex items-center justify-between">
            <div>
              <p className="text-xs font-bold text-slate-500 uppercase tracking-wider">
                E-Resources Count
              </p>
              <h3 className="text-3xl font-black text-slate-900 mt-1">
                {eResourceCount}
              </h3>
              <p className="text-xs text-indigo-600 font-bold mt-1">
                Digital Materials
              </p>
            </div>
            <div className="w-12 h-12 rounded-2xl bg-indigo-50 text-indigo-600 flex items-center justify-center">
              <FileText className="w-6 h-6" />
            </div>
          </div>
        </Card>
      </div>

      {/* Quick Actions */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <Card className="border border-slate-200/80 shadow-sm rounded-2xl bg-white p-6 lg:col-span-2 space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="text-base font-bold text-slate-900 flex items-center gap-2">
              <History className="w-5 h-5 text-emerald-600" />
              Recent Circulation &amp; Overdue Alerts
            </h3>
            <Button
              onClick={() => setIsIssueOpen(false)}
              variant="outline"
              size="sm"
              className="text-xs font-bold rounded-xl cursor-pointer"
            >
              View All
            </Button>
          </div>
          <div className="space-y-2">
            {recentCirculation.length > 0 ? (
              recentCirculation.map((c, idx) => {
                const isOverdue =
                  String(c.status || '').toUpperCase() === 'OVERDUE' ||
                  (c.dueDate && new Date(c.dueDate) < todayDate);
                return (
                  <div
                    key={idx}
                    className={`p-3 rounded-xl flex items-center justify-between text-xs border ${isOverdue ? 'bg-amber-50/60 border-amber-200' : 'bg-slate-50 border-slate-100'}`}
                  >
                    <div>
                      <p className="font-bold text-slate-900">
                        {c.bookTitle || (c as any).title || 'Textbook / Item Loan'}
                      </p>
                      <p className="text-slate-500 text-[11px]">
                        Borrower: {c.borrowerName || (c as any).learnerName || 'Student'} ({c.grade || 'Grade'})
                      </p>
                    </div>
                    <div className="text-right">
                      <span className={`px-2 py-1 rounded-full text-[10px] font-bold ${isOverdue ? 'bg-amber-100 text-amber-800' : 'bg-blue-100 text-blue-700'}`}>
                        {isOverdue ? 'OVERDUE' : c.status || 'ACTIVE'}
                      </span>
                      <p className="text-[10px] text-slate-400 mt-1">
                        Due: {c.dueDate || c.returnDate || 'N/A'}
                      </p>
                    </div>
                  </div>
                );
              })
            ) : (
              <div className="p-8 text-center text-xs text-slate-500 bg-slate-50 rounded-2xl">
                No active circulation loans or overdue alerts at this moment.
              </div>
            )}
          </div>
        </Card>

        {/* Quick Actions Card */}
        <Card className="border border-slate-200/80 shadow-sm rounded-2xl bg-gradient-to-br from-slate-900 to-teal-950 text-white p-6 space-y-4">
          <h3 className="text-base font-bold flex items-center gap-2">
            <Sparkles className="w-5 h-5 text-emerald-400" /> Quick Actions
          </h3>
          <p className="text-xs text-slate-300 leading-relaxed">
            Record textbook / item issues, process returns, or register new books / items.
          </p>
          <div className="space-y-2 pt-2">
            <Button
              onClick={() => setIsIssueOpen(true)}
              className="w-full bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs rounded-xl justify-start cursor-pointer"
            >
              <BookCheck className="w-4 h-4 mr-2" /> Issue Book / Item Loan
            </Button>
            <Button
              onClick={() => setIsReturnOpen(true)}
              className="w-full bg-blue-600 hover:bg-blue-500 text-white font-bold text-xs rounded-xl justify-start cursor-pointer"
            >
              <RotateCcw className="w-4 h-4 mr-2" /> Process Return
            </Button>
            <Button
              onClick={() => setIsRegisterOpen(true)}
              variant="outline"
              className="w-full bg-white/10 hover:bg-white/20 text-white border-white/20 font-bold text-xs rounded-xl justify-start cursor-pointer"
            >
              <Plus className="w-4 h-4 mr-2" /> + Register New Book / Item
            </Button>
          </div>
        </Card>
      </div>

      {/* Modals */}
      <RegisterBookModal
        isOpen={isRegisterOpen}
        onClose={() => setIsRegisterOpen(false)}
        onRegisterBook={handleRegisterBook}
      />

      <IssueBookModal
        isOpen={isIssueOpen}
        onClose={() => {
          setIsIssueOpen(false);
          setSelectedBookForAction(null);
        }}
        book={selectedBookForAction}
        onIssueBook={handleIssueBook}
      />

      <ProcessReturnModal
        isOpen={isReturnOpen}
        onClose={() => {
          setIsReturnOpen(false);
          setSelectedBookForAction(null);
        }}
        log={selectedBookForAction as any}
        logs={circulation as BorrowLog[]}
        onConfirmReturn={handleConfirmReturn}
      />
    </div>
  );
}
