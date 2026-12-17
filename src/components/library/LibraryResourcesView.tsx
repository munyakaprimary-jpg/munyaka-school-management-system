import React, { useState, useEffect, useMemo, useRef } from 'react';
import { useLocation } from 'react-router-dom';
import { useAuth } from '@/context/AuthContext';
import { deleteEntity } from '@/services/cascadeDelete';
import {
  filterLibraryTombstoned,
  isLibraryInventoryRecord,
} from '@/utils/deletedTombstones';
import {
  BookOpen,
  Search,
  Plus,
  FileText,
  BookmarkCheck,
  AlertTriangle,
  ArrowRight,
  ShieldAlert,
  Download,
  Filter,
  CheckCircle2,
  Trash2,
  Edit,
  Sparkles,
  QrCode,
  FileSpreadsheet
} from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { toast } from '@/components/ui/use-toast';
import { RegisterBookModal } from '@/components/library/RegisterBookModal';
import { IssueBookModal } from '@/components/library/IssueBookModal';
import { ProcessReturnModal } from '@/components/library/ProcessReturnModal';
import AddMaterialModal from '@/components/AddMaterialModal';
import { DocumentPreviewModal } from '@/components/DocumentPreviewModal';

const FULL_ACCESS_ROLES = ['library_teacher', 'librarian', 'admin', 'dhoi', 'super_admin'];
const VIEW_ONLY_ROLES = ['class_teacher', 'subject_teacher', 'senior_teacher', 'head_teacher'];

const hasFullAccess = (role?: string) => {
  const norm = String(role || '').toLowerCase().trim();
  return FULL_ACCESS_ROLES.includes(norm) || norm.includes('admin') || norm.includes('librar');
};

const isViewOnly = (role?: string) => {
  const norm = String(role || '').toLowerCase().trim();
  return VIEW_ONLY_ROLES.includes(norm) || norm.includes('teacher');
};

/**
 * True when a record is a genuine digital e-resource (uploaded study
 * material / PDF / notes / assessment from the "Upload E-Resource PDF"
 * flow) rather than a physical library stock item or equipment that
 * leaked into the e-resources storage key via the library sync module.
 *
 * Digital e-resources carry digital content / file metadata:
 *   contentType, attachment, topic, summary, notes, difficulty, tags,
 *   or the strand + grade pair required by the upload form.
 * Physical stock/equipment carries inventory metadata instead:
 *   isbn, quantity / copies / stock / totalCopies, itemType, unit —
 *   and has no grade/strand (hence "All Grades" / "No description provided.").
 */
function isDigitalEResource(res: any): boolean {
  if (!res || typeof res !== 'object') return false;
  const hasDigitalContent =
    Boolean(res.attachment) ||
    Boolean(res.contentType) ||
    Boolean(res.topic) ||
    Boolean(res.summary) ||
    Boolean(res.notes) ||
    Boolean(res.difficulty) ||
    (Array.isArray(res.tags) && res.tags.length > 0) ||
    (typeof res.strand === 'string' && res.strand.trim() !== '' &&
      typeof res.grade !== 'undefined' && String(res.grade).trim() !== '');
  const isPhysicalInventory =
    Boolean(res.isbn) ||
    res.quantity !== undefined ||
    res.copies !== undefined ||
    res.stock !== undefined ||
    res.totalCopies !== undefined ||
    Boolean(res.itemType) ||
    Boolean(res.unit);
  return hasDigitalContent && !isPhysicalInventory;
}

export default function LibraryResourcesView() {
  const location = useLocation();
  const { user } = useAuth();
  const currentUserRole = user?.role || (user as any)?.rbacRole || 'subject_teacher';

  const [activeTab, setActiveTab] = useState<'overview' | 'inventory' | 'circulation' | 'borrowers' | 'eresources' | 'reports'>('overview');
  const [searchQuery, setSearchQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('all');

  const [isRegisterOpen, setIsRegisterOpen] = useState(false);
  const [isIssueOpen, setIsIssueOpen] = useState(false);
  const [isReturnOpen, setIsReturnOpen] = useState(false);
  const [isAddMaterialOpen, setIsAddMaterialOpen] = useState(false);
  const [selectedBookForAction, setSelectedBookForAction] = useState<any>(null);
  const [previewDocument, setPreviewDocument] = useState<any>(null);

  const [books, setBooks] = useState<any[]>([]);
  const [circulation, setCirculation] = useState<any[]>([]);
  const [eResources, setEResources] = useState<any[]>([]);

  const loadData = () => {
    try {
      // Read the PRIMARY inventory key only. The old fallback chain
      // (`munyaka_library_inventory || munyaka_library_books ||
      // library_books`) resurrected deleted books: after a delete the
      // primary key was emptied but a stale mirror still held the book,
      // and the next poll fell through to it. An empty primary key is
      // authoritative — empty inventory renders the clean empty state.
      const rawBooks = localStorage.getItem('munyaka_library_inventory');
      if (rawBooks) {
        const parsed = JSON.parse(rawBooks);
        if (Array.isArray(parsed)) {
          // Drop tombstoned books (deleted under either library
          // collection) and loan-shaped/id-less ghost records merged
          // into the inventory key by sync — they rendered as
          // "Untitled Book" / "CBC Curriculum" placeholder cards.
          const live = filterLibraryTombstoned(parsed).filter(isLibraryInventoryRecord);
          setBooks(live);
        } else {
          setBooks([]);
        }
      } else {
        setBooks([]);
      }

      const rawCirc = localStorage.getItem('munyaka_library_circulation') || localStorage.getItem('munyaka_library_loans');
      if (rawCirc) {
        setCirculation(JSON.parse(rawCirc));
      } else {
        setCirculation([]);
      }

      const rawRes = localStorage.getItem('munyaka_library_eresources') || localStorage.getItem('munyaka_study_materials');
      if (rawRes) {
        try {
          const parsed = JSON.parse(rawRes);
          setEResources(Array.isArray(parsed) ? parsed.filter(isDigitalEResource) : []);
        } catch {
          setEResources([]);
        }
      } else {
        setEResources([]);
      }
    } catch (e) {
      console.error(e);
    }
  };

  // Page section sync: the sidebar's plain "Library & E-Resources" link
  // opens this page on Overview (/library?tab=overview); legacy ?tab=
  // deep-links (e.g. /library?tab=circulation) still activate their
  // section. Unknown params leave the tab untouched.
  useEffect(() => {
    const tabParam = new URLSearchParams(location.search).get('tab');
    if (!tabParam) return;
    if (
      tabParam === 'overview' ||
      tabParam === 'inventory' ||
      tabParam === 'circulation' ||
      tabParam === 'borrowers' ||
      tabParam === 'eresources' ||
      tabParam === 'reports'
    ) {
      setActiveTab(tabParam);
    }
  }, [location.search]);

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
  }, []);

  const handleRegisterBook = (bookData: any) => {
    const updated = [{ ...bookData, id: 'b_' + Date.now() }, ...books];
    setBooks(updated);
    localStorage.setItem('munyaka_library_inventory', JSON.stringify(updated));
    toast({ title: "Success", description: "Book / item cataloged successfully." });
    setIsRegisterOpen(false);
  };

  // Active loans eligible for check-in: ISSUED / OVERDUE (or legacy
  // 'active') with an outstanding balance. Records written by
  // IssueBookModal use `quantity`/`returnedQuantity`/`lostQuantity`;
  // BorrowLog-shaped records use qty_* — normalize defensively.
  const loanBalanceOf = (c: any) => {
    const issued = Number(c?.qty_issued ?? c?.quantity ?? c?.copies ?? 1);
    const returned = Number(c?.qty_returned ?? c?.returnedQuantity ?? 0);
    const lost = Number(c?.qty_lost ?? c?.lostQuantity ?? 0);
    return Math.max(0, issued - returned - lost);
  };

  const isActiveLoan = (c: any) => {
    const status = String(c?.status || '').toUpperCase();
    if (status === 'RETURNED' || status === 'PARTIAL' || status === 'DISPENSED' || status === 'CLOSED') return false;
    return loanBalanceOf(c) > 0;
  };

  const activeLoans = useMemo(
    () => circulation.filter(isActiveLoan).map((c: any) => ({
      ...c,
      bookTitle: c.bookTitle || c.title || 'Textbook / Item Loan',
      borrowerName: c.borrowerName || c.learnerName || 'Student',
      dueDate: c.dueDate || c.returnDate || 'N/A',
      qty_issued: Number(c.qty_issued ?? c.quantity ?? c.copies ?? 1),
      qty_returned: Number(c.qty_returned ?? c.returnedQuantity ?? 0),
      qty_lost: Number(c.qty_lost ?? c.lostQuantity ?? 0),
    })),
    [circulation]
  );

  const handleConfirmReturn = (logId: string, qtyReturned: number, qtyLost: number, condition?: string, returnDate?: string) => {
    const target = circulation.find(c => c.id === logId);
    if (!target) return;

    const returnedAt = returnDate || new Date().toISOString().split('T')[0];
    const returned = Number(target.qty_returned ?? target.returnedQuantity ?? 0) + qtyReturned;
    const lost = Number(target.qty_lost ?? target.lostQuantity ?? 0) + qtyLost;
    const totalQty = Number(target.qty_issued ?? target.quantity ?? target.copies ?? 1);
    const fullyClosed = returned + lost >= totalQty;
    const status = fullyClosed ? 'RETURNED' : 'PARTIAL';

    const updatedCirculation = circulation.map(c =>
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

    // Restock the matching inventory item by the number of copies
    // physically returned (lost copies stay out), capped at total copies.
    if (qtyReturned > 0) {
      const matchBook = (b: any) =>
        (target.bookId && String(b.id) === String(target.bookId)) ||
        String(b.title || b.name || '') === String(target.bookTitle || target.title || '');
      const updatedBooks = books.map(b => {
        if (!matchBook(b)) return b;
        const totalCopies = Number(b.totalCopies ?? b.quantity ?? b.copies ?? b.stock ?? 0);
        const currentAvailable = Number(
          b.availableCopies ?? b.available ?? b.stockAvailable ?? b.quantity ?? b.copies ?? b.stock ?? 0
        );
        const nextAvailable = Math.min(totalCopies || currentAvailable + qtyReturned, currentAvailable + qtyReturned);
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

    toast({
      title: "Return Processed",
      description: `${target.borrowerName || target.learnerName || 'Borrower'} returned ${qtyReturned} cop${qtyReturned === 1 ? 'y' : 'ies'} of "${target.bookTitle || target.title || 'Textbook / Item Loan'}"${qtyLost > 0 ? ` (${qtyLost} lost)` : ''}.`,
    });
    setIsReturnOpen(false);
    setSelectedBookForAction(null);
  };

  const handleDeleteBook = (id: string) => {
    // Unified cascading delete: tombstone (mirrored across the library
    // family — `library_records` + `library` + `library_books`) + local
    // scrub of EVERY inventory mirror + queued 4-segment Firestore
    // deletes + hash cleanup. The old handler only rewrote
    // `munyaka_library_inventory`, leaving stale copies in
    // `munyaka_library_books` / `library_books` that the fallback
    // loader (and sync) resurrected on the next poll/reload.
    const target = books.find(b => b.id === id);
    void deleteEntity('library_records', id, {
      record: target,
      mirrorCollections: ['library', 'library_books'],
      includeTopLevel: true,
    });
    const updated = books.filter(b => b.id !== id);
    setBooks(updated);
    for (const key of [
      'munyaka_library_inventory',
      'munyaka_library_books',
      'library_inventory',
      'library_books',
      'school_library_inventory_v1',
      'textbook_inventory',
    ]) {
      try {
        const raw = localStorage.getItem(key);
        if (!raw) continue;
        const parsed = JSON.parse(raw);
        if (!Array.isArray(parsed)) continue;
        const kept = parsed.filter((b: any) => String(b?.id ?? '') !== String(id));
        if (kept.length !== parsed.length) {
          localStorage.setItem(key, JSON.stringify(kept));
        }
      } catch {
        /* best-effort mirror scrub */
      }
    }
    toast({ title: "Deleted", description: "Book / item removed from inventory." });
  };

  const filteredBooks = useMemo(() => {
    return books.filter(b => {
      const matchSearch = String(b.title || b.name || '').toLowerCase().includes(searchQuery.toLowerCase()) ||
                          String(b.isbn || '').toLowerCase().includes(searchQuery.toLowerCase());
      const matchCategory = categoryFilter === 'all' || String(b.category || '').toLowerCase() === categoryFilter.toLowerCase();
      return matchSearch && matchCategory;
    });
  }, [books, searchQuery, categoryFilter]);

  return (
    <div className="space-y-6 pb-12 max-w-7xl mx-auto px-4">
      {/* Library & E-Resources opens directly onto its section tabs below —
          the emerald hero banner lives only on the Librarian Dashboard. */}

      {/* Page section navigation (replaces the old sidebar accordion):
          clicking a section switches the active page view immediately. */}
      <div className="flex flex-col gap-3 border-b pb-4">
        <div className="flex flex-nowrap items-center overflow-x-auto gap-2 bg-slate-100 p-1 rounded-2xl w-full" data-testid="library-page-sections">
          <button
            type="button"
            onClick={() => setActiveTab('overview')}
            aria-pressed={activeTab === 'overview'}
            data-testid="library-section-overview"
            className={`shrink-0 whitespace-nowrap px-4 py-2 rounded-xl text-xs font-bold transition-all ${activeTab === 'overview' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'}`}
          >
            📊 Overview
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('inventory')}
            aria-pressed={activeTab === 'inventory'}
            data-testid="library-section-inventory"
            className={`shrink-0 whitespace-nowrap px-4 py-2 rounded-xl text-xs font-bold transition-all ${activeTab === 'inventory' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'}`}
          >
            📚 Inventory ({books.length})
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('circulation')}
            aria-pressed={activeTab === 'circulation'}
            data-testid="library-section-circulation"
            className={`shrink-0 whitespace-nowrap px-4 py-2 rounded-xl text-xs font-bold transition-all ${activeTab === 'circulation' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'}`}
          >
            🔄 Circulation ({circulation.length})
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('borrowers')}
            aria-pressed={activeTab === 'borrowers'}
            data-testid="library-section-borrowers"
            className={`shrink-0 whitespace-nowrap px-4 py-2 rounded-xl text-xs font-bold transition-all ${activeTab === 'borrowers' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'}`}
          >
            👥 Borrower Records ({circulation.length})
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('eresources')}
            aria-pressed={activeTab === 'eresources'}
            data-testid="library-section-eresources"
            className={`shrink-0 whitespace-nowrap px-4 py-2 rounded-xl text-xs font-bold transition-all ${activeTab === 'eresources' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'}`}
          >
            💻 E-Resources ({eResources.length})
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('reports')}
            aria-pressed={activeTab === 'reports'}
            data-testid="library-section-reports"
            className={`shrink-0 whitespace-nowrap px-4 py-2 rounded-xl text-xs font-bold transition-all ${activeTab === 'reports' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'}`}
          >
            📄 Reports
          </button>
        </div>

        <div className="flex items-center gap-3 w-full">
          <div className="relative w-full">
            <Search className="w-4 h-4 absolute left-3 top-3 text-slate-400" />
            <Input
              placeholder="Search library..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="pl-9 h-10 w-full rounded-xl text-xs bg-white"
            />
          </div>
        </div>
      </div>

      {/* Tab Content: OVERVIEW */}
      {activeTab === 'overview' && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <Card className="border border-slate-200/80 shadow-sm rounded-2xl bg-white p-6">
              <p className="text-xs font-bold text-slate-500 uppercase tracking-wider">Catalog Titles</p>
              <h3 className="text-3xl font-black text-slate-900 mt-1">{books.length}</h3>
              <p className="text-xs text-emerald-600 font-bold mt-1">Textbooks / Items Inventory</p>
            </Card>
            <Card className="border border-slate-200/80 shadow-sm rounded-2xl bg-white p-6">
              <p className="text-xs font-bold text-slate-500 uppercase tracking-wider">Active Loans</p>
              <h3 className="text-3xl font-black text-slate-900 mt-1">{circulation.length}</h3>
              <p className="text-xs text-blue-600 font-bold mt-1">Circulation & Loans</p>
            </Card>
            <Card className="border border-slate-200/80 shadow-sm rounded-2xl bg-white p-6">
              <p className="text-xs font-bold text-slate-500 uppercase tracking-wider">Borrower Records</p>
              <h3 className="text-3xl font-black text-slate-900 mt-1">{circulation.length}</h3>
              <p className="text-xs text-indigo-600 font-bold mt-1">Issued to Learners & Staff</p>
            </Card>
            <Card className="border border-slate-200/80 shadow-sm rounded-2xl bg-white p-6">
              <p className="text-xs font-bold text-slate-500 uppercase tracking-wider">E-Resources</p>
              <h3 className="text-3xl font-black text-slate-900 mt-1">{eResources.length}</h3>
              <p className="text-xs text-teal-600 font-bold mt-1">Digital Materials</p>
            </Card>
          </div>
          <div className="flex flex-wrap gap-3">
            <Button onClick={() => setActiveTab('inventory')} size="sm" className="bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold rounded-xl">
              Open Inventory
            </Button>
            <Button onClick={() => setActiveTab('circulation')} size="sm" variant="outline" className="text-xs font-bold rounded-xl">
              Open Circulation
            </Button>
            <Button onClick={() => setActiveTab('borrowers')} size="sm" variant="outline" className="text-xs font-bold rounded-xl">
              Open Borrower Records
            </Button>
            <Button onClick={() => setActiveTab('reports')} size="sm" variant="outline" className="text-xs font-bold rounded-xl">
              Open Reports
            </Button>
          </div>
        </div>
      )}

      {/* Tab Content: INVENTORY */}
      {activeTab === 'inventory' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h3 className="font-bold text-slate-900 text-base">Textbooks / Items Inventory</h3>
            {hasFullAccess(currentUserRole) && (
              <div className="flex flex-wrap gap-2">
                <Button onClick={() => setIsRegisterOpen(true)} size="sm" className="bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold rounded-xl flex items-center gap-2">
                  <Plus className="w-4 h-4" /> Register New Book / Item
                </Button>
                <Button onClick={() => { setSelectedBookForAction(books[0] || null); setIsIssueOpen(true); }} size="sm" variant="outline" className="text-xs font-bold rounded-xl flex items-center gap-2">
                  <BookmarkCheck className="w-4 h-4" /> Issue Book / Item Loan
                </Button>
              </div>
            )}
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {filteredBooks.length === 0 ? (
            <div className="col-span-full py-16 text-center bg-slate-50 rounded-3xl border border-dashed border-slate-200">
              <BookOpen className="w-12 h-12 text-slate-300 mx-auto mb-3" />
              <h3 className="font-bold text-slate-700 text-sm">No textbooks / items inventory found</h3>
              <p className="text-xs text-slate-500 mt-1">Register new books / items or check back later.</p>
            </div>
          ) : (
            filteredBooks.map((book: any, idx: number) => {
              // Title-less records are filtered out at load (see
              // loadData); never render placeholder "Untitled Book"
              // cards for sync ghosts.
              const title = book.title || book.name || '';
              const qty = Number(book.quantity || book.copies || book.stock || 1);
              const author = book.author || '—';
              const category = book.itemType || book.category || 'Textbook';
              const isbn = book.isbn || 'N/A';
              return (
                <Card key={`${book.id ?? book.title ?? book.name ?? 'book'}-${idx}`} className="border border-slate-200/80 shadow-sm rounded-2xl bg-white p-6 flex flex-col justify-between">
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <Badge className="bg-emerald-50 text-emerald-700 border-none font-bold text-[10px]">{category}</Badge>
                      <span className="text-xs font-bold text-slate-500">ISBN: {isbn}</span>
                    </div>
                    <h3 className="font-bold text-slate-900 text-base line-clamp-2">{title}</h3>
                    <p className="text-xs text-slate-500">Author / Publisher: {author}</p>
                  </div>
                  <div className="pt-4 mt-4 border-t border-slate-100 flex items-center justify-between">
                    <div>
                      <span className="text-[10px] text-slate-400 uppercase font-bold block">Stock Available</span>
                      <span className="text-sm font-black text-emerald-700">{qty} volumes</span>
                    </div>
                    <div className="flex items-center gap-2">
                      {hasFullAccess(currentUserRole) && (
                        <>
                          <Button onClick={() => { setSelectedBookForAction(book); setIsIssueOpen(true); }} size="sm" variant="outline" className="text-xs h-8 rounded-xl font-bold">
                            Issue
                          </Button>
                          <Button onClick={() => handleDeleteBook(book.id)} size="sm" variant="ghost" className="text-rose-600 hover:text-rose-700 h-8 w-8 p-0">
                            <Trash2 className="w-4 h-4" />
                          </Button>
                        </>
                      )}
                    </div>
                  </div>
                </Card>
              );
            })
          )}
          </div>
        </div>
      )}

      {/* Tab Content: CIRCULATION */}
      {activeTab === 'circulation' && (
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="font-bold text-slate-900 text-base">Active Textbook / Item Loans & Circulation</h3>
            {hasFullAccess(currentUserRole) && (
              <Button
                onClick={() => { setSelectedBookForAction(null); setIsReturnOpen(true); }}
                size="sm"
                data-testid="process-return-button"
                className="bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold rounded-xl"
              >
                Process Return
              </Button>
            )}
          </div>
          <div className="bg-white rounded-2xl border border-slate-200/80 shadow-sm overflow-hidden">
            {circulation.length === 0 ? (
              <div className="p-12 text-center text-xs text-slate-500">
                No active circulation loans recorded.
              </div>
            ) : (
              <div className="divide-y divide-slate-100">
                {circulation.map((c: any, idx: number) => {
                  const status = String(c.status || 'ISSUED').toUpperCase();
                  const isOverdue = status === 'OVERDUE' ||
                    (isActiveLoan(c) && c.dueDate && c.dueDate !== 'N/A (Consumable)' && c.dueDate < new Date().toISOString().split('T')[0]);
                  const displayStatus = isOverdue && status !== 'RETURNED' && status !== 'PARTIAL' ? 'OVERDUE' : (c.status || 'ISSUED');
                  const canReturn = hasFullAccess(currentUserRole) && isActiveLoan(c);
                  return (
                    <div key={c.id || idx} className="p-4 flex items-center justify-between text-xs gap-3">
                      <div>
                        <p className="font-bold text-slate-900 text-sm">{c.bookTitle || c.title || 'Textbook / Item Loan'}</p>
                        <p className="text-slate-500">Borrower: {c.borrowerName || c.learnerName || 'Student'} ({c.grade || 'Grade'}{c.stream ? ` ${c.stream}` : ''})</p>
                      </div>
                      <div className="flex items-center gap-3 shrink-0">
                        <div className="text-right">
                          <span className={`px-2.5 py-1 rounded-full text-[10px] font-bold ${displayStatus === 'OVERDUE' ? 'bg-rose-100 text-rose-700' : status === 'ISSUED' || status === 'ACTIVE' ? 'bg-blue-100 text-blue-700' : 'bg-emerald-100 text-emerald-700'}`}>
                            {displayStatus}
                          </span>
                          <p className="text-[10px] text-slate-400 mt-1">Due: {c.dueDate || c.returnDate || 'N/A'}</p>
                          {c.returnedAt && (
                            <p className="text-[10px] text-emerald-600 font-bold mt-0.5">Returned: {c.returnedAt}</p>
                          )}
                        </div>
                        {canReturn && (
                          <Button
                            onClick={() => { setSelectedBookForAction(c); setIsReturnOpen(true); }}
                            size="sm"
                            data-testid={`loan-return-${c.id || idx}`}
                            className="bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-bold rounded-xl h-8 px-3"
                          >
                            Return
                          </Button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Tab Content: BORROWER RECORDS */}
      {activeTab === 'borrowers' && (
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="font-bold text-slate-900 text-base">Borrower Records</h3>
            <p className="text-xs text-slate-500 font-medium">{circulation.length} record(s)</p>
          </div>
          <div className="bg-white rounded-2xl border border-slate-200/80 shadow-sm overflow-hidden">
            {circulation.length === 0 ? (
              <div className="p-12 text-center text-xs text-slate-500">
                No borrower records found.
              </div>
            ) : (
              <div className="divide-y divide-slate-100">
                {circulation.map((c: any, idx: number) => (
                  <div key={idx} className="p-4 flex items-center justify-between text-xs">
                    <div>
                      <p className="font-bold text-slate-900 text-sm">{c.borrowerName || c.learnerName || 'Student'}</p>
                      <p className="text-slate-500">{c.bookTitle || c.title || 'Textbook / Item Loan'} ({c.grade || 'Grade'})</p>
                    </div>
                    <div className="text-right">
                      <span className={`px-2.5 py-1 rounded-full text-[10px] font-bold ${c.status === 'ISSUED' || c.status === 'active' ? 'bg-blue-100 text-blue-700' : 'bg-emerald-100 text-emerald-700'}`}>
                        {c.status || 'Active'}
                      </span>
                      <p className="text-[10px] text-slate-400 mt-1">Due: {c.dueDate || c.returnDate || 'N/A'}</p>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Tab Content: E-RESOURCES */}
      {activeTab === 'eresources' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h3 className="font-bold text-slate-900 text-base">Digital E-Resources</h3>
            {hasFullAccess(currentUserRole) && (
              <Button onClick={() => setIsAddMaterialOpen(true)} size="sm" className="bg-teal-600 hover:bg-teal-500 text-white text-xs font-bold rounded-xl flex items-center gap-2">
                <FileText className="w-4 h-4" /> Upload E-Resource PDF
              </Button>
            )}
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {eResources.length === 0 ? (
            <div className="col-span-full py-16 text-center bg-slate-50 rounded-3xl border border-dashed border-slate-200">
              <FileText className="w-12 h-12 text-slate-300 mx-auto mb-3" />
              <h3 className="font-bold text-slate-700 text-sm">No digital e-resources uploaded yet</h3>
              <p className="text-xs text-slate-500 mt-1">Upload CBC study guides, notes, or past papers.</p>
            </div>
          ) : (
            eResources.map((res: any, idx: number) => (
              <Card key={idx} className="border border-slate-200/80 shadow-sm rounded-2xl bg-white p-6 flex flex-col justify-between">
                <div className="space-y-2">
                  <Badge className="bg-indigo-50 text-indigo-700 border-none font-bold text-[10px]">{res.strand || 'CBC Study Material'}</Badge>
                  <h3 className="font-bold text-slate-900 text-base">{res.title || 'Untitled Document'}</h3>
                  <p className="text-xs text-slate-500 line-clamp-2">{res.description || 'No description provided.'}</p>
                </div>
                <div className="pt-4 mt-4 border-t border-slate-100 flex items-center justify-between">
                  <span className="text-[11px] text-slate-400">{res.grade || 'All Grades'}</span>
                  <Button onClick={() => setPreviewDocument(res)} size="sm" variant="outline" className="text-xs h-8 rounded-xl font-bold flex items-center gap-1.5">
                    <FileText className="w-3.5 h-3.5" /> Preview PDF
                  </Button>
                </div>
              </Card>
            ))
          )}
          </div>
        </div>
      )}

      {/* Tab Content: REPORTS */}
      {activeTab === 'reports' && (
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="font-bold text-slate-900 text-base">Library Reports</h3>
            <p className="text-xs text-slate-500 font-medium">Generated from local workstation data</p>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <Card className="border border-slate-200/80 shadow-sm rounded-2xl bg-white p-6">
              <h4 className="font-bold text-slate-900 text-sm">Inventory Report</h4>
              <p className="text-xs text-slate-500 mt-1">{books.length} catalog title(s) currently recorded.</p>
              <Button
                size="sm"
                variant="outline"
                className="mt-4 text-xs h-8 rounded-xl font-bold"
                onClick={() => {
                  const rows = [
                    'Title,Author,Category,ISBN,Stock',
                    ...books.map((b: any) => `"${String(b.title || b.name || '').replace(/"/g, '""')}","${String(b.author || '').replace(/"/g, '""')}","${String(b.category || '').replace(/"/g, '""')}","${String(b.isbn || '').replace(/"/g, '""')}",${Number(b.quantity || b.copies || b.stock || 1)}`),
                  ];
                  const blob = new Blob([rows.join('\n')], { type: 'text/csv;charset=utf-8' });
                  const url = URL.createObjectURL(blob);
                  const a = document.createElement('a');
                  a.href = url;
                  a.download = `Munyaka_Library_Inventory_${new Date().toISOString().slice(0, 10)}.csv`;
                  a.click();
                  URL.revokeObjectURL(url);
                }}
              >
                <Download className="w-3.5 h-3.5 mr-1.5" /> Export CSV
              </Button>
            </Card>
            <Card className="border border-slate-200/80 shadow-sm rounded-2xl bg-white p-6">
              <h4 className="font-bold text-slate-900 text-sm">Circulation Report</h4>
              <p className="text-xs text-slate-500 mt-1">{circulation.length} circulation record(s) currently recorded.</p>
              <Button
                size="sm"
                variant="outline"
                className="mt-4 text-xs h-8 rounded-xl font-bold"
                onClick={() => {
                  const rows = [
                    'Book Title,Borrower,Grade,Due Date,Status',
                    ...circulation.map((c: any) => `"${String(c.bookTitle || c.title || '').replace(/"/g, '""')}","${String(c.borrowerName || c.learnerName || '').replace(/"/g, '""')}","${String(c.grade || '').replace(/"/g, '""')}","${String(c.dueDate || c.returnDate || '').replace(/"/g, '""')}","${String(c.status || '').replace(/"/g, '""')}"`),
                  ];
                  const blob = new Blob([rows.join('\n')], { type: 'text/csv;charset=utf-8' });
                  const url = URL.createObjectURL(blob);
                  const a = document.createElement('a');
                  a.href = url;
                  a.download = `Munyaka_Library_Circulation_${new Date().toISOString().slice(0, 10)}.csv`;
                  a.click();
                  URL.revokeObjectURL(url);
                }}
              >
                <Download className="w-3.5 h-3.5 mr-1.5" /> Export CSV
              </Button>
            </Card>
            <Card className="border border-slate-200/80 shadow-sm rounded-2xl bg-white p-6">
              <h4 className="font-bold text-slate-900 text-sm">Borrower Records Report</h4>
              <p className="text-xs text-slate-500 mt-1">{circulation.length} borrower record(s) currently recorded.</p>
              <Button
                size="sm"
                variant="outline"
                className="mt-4 text-xs h-8 rounded-xl font-bold"
                onClick={() => {
                  const rows = [
                    'Borrower,Book Title,Grade,Due Date,Status',
                    ...circulation.map((c: any) => `"${String(c.borrowerName || c.learnerName || '').replace(/"/g, '""')}","${String(c.bookTitle || c.title || '').replace(/"/g, '""')}","${String(c.grade || '').replace(/"/g, '""')}","${String(c.dueDate || c.returnDate || '').replace(/"/g, '""')}","${String(c.status || '').replace(/"/g, '""')}"`),
                  ];
                  const blob = new Blob([rows.join('\n')], { type: 'text/csv;charset=utf-8' });
                  const url = URL.createObjectURL(blob);
                  const a = document.createElement('a');
                  a.href = url;
                  a.download = `Munyaka_Library_Borrowers_${new Date().toISOString().slice(0, 10)}.csv`;
                  a.click();
                  URL.revokeObjectURL(url);
                }}
              >
                <Download className="w-3.5 h-3.5 mr-1.5" /> Export CSV
              </Button>
            </Card>
          </div>
        </div>
      )}

      {/* Modals */}
      <RegisterBookModal
        isOpen={isRegisterOpen}
        onClose={() => setIsRegisterOpen(false)}
        onRegisterBook={handleRegisterBook}
      />

      <IssueBookModal
        isOpen={isIssueOpen}
        onClose={() => setIsIssueOpen(false)}
        book={selectedBookForAction}
        onSuccess={() => loadData()}
      />

      <ProcessReturnModal
        isOpen={isReturnOpen}
        onClose={() => { setIsReturnOpen(false); setSelectedBookForAction(null); }}
        log={selectedBookForAction}
        logs={activeLoans}
        onConfirmReturn={handleConfirmReturn}
      />

      {isAddMaterialOpen && (
        <AddMaterialModal
          onClose={() => setIsAddMaterialOpen(false)}
          onSave={() => loadData()}
        />
      )}

      {previewDocument && (
        <DocumentPreviewModal
          file={previewDocument}
          onClose={() => setPreviewDocument(null)}
        />
      )}
    </div>
  );
};
