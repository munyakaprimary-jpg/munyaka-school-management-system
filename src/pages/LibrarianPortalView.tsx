import React, { useState, useMemo } from 'react';
import { useAuth } from '@/context/AuthContext';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import {
  Library,
  BookOpen,
  History,
  Download,
  Users,
  CheckCircle2,
  Search,
  Plus,
  FileText,
  Share2,
  Copy,
  Check,
  BookMarked,
  BookPlus,
  AlertCircle,
  Clock,
  ArrowRight,
  Trash2
} from 'lucide-react';
import { Share } from '@capacitor/share';
import { Filesystem, Directory, Encoding } from '@capacitor/filesystem';
import { downloadAppFile } from '@/utils/fileDownloader';
import { showSuccess, showError } from '@/utils/toast';
import { deleteEntity } from '@/services/cascadeDelete';
import {
  filterLibraryTombstoned,
  isLibraryInventoryRecord,
} from '@/utils/deletedTombstones';
import { verifyActiveAdminPassword } from '@/services/adminCredentials';
import { RegisterBookModal } from '@/components/library/RegisterBookModal';
import { IssueBookModal } from '@/components/library/IssueBookModal';
import { Book, BorrowLog, getLogStatusInfo } from '@/types/library';

export const LibrarianPortalView: React.FC = () => {
  const { user } = useAuth();

  // Dynamic librarian identity: authenticated session first, then the
  // Staff Registry record matched by id / staff id / email. Never
  // hardcoded to any specific staff member.
  const librarianRegistryRecord = (() => {
    try {
      const ids = [user?.id, (user as any)?.staffId, (user as any)?.staff_id, user?.email]
        .map((v) => String(v || '').trim().toLowerCase())
        .filter(Boolean);
      if (ids.length === 0) return null;
      const keys = [
        'munyaka_staff_master_v2',
        'munyaka_staff_db',
        'munyaka_staff_directory',
        'munyaka_staff',
        'munyaka_staff_registry',
        'staff_registry',
        'staff',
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
        if (match) return match;
      }
    } catch {}
    return null;
  })();

  const librarianName = String(
    user?.name ||
      (user as any)?.fullName ||
      librarianRegistryRecord?.name ||
      librarianRegistryRecord?.fullName ||
      ''
  ).trim();
  const librarianId = String(
    (user as any)?.staffId ||
      (user as any)?.staff_id ||
      user?.id ||
      librarianRegistryRecord?.staffId ||
      librarianRegistryRecord?.staff_id ||
      librarianRegistryRecord?.id ||
      ''
  ).trim();

  // State loaded from localStorage. Tombstoned books (deleted under
  // either library collection) and loan-shaped/id-less ghost records
  // merged into the inventory key are dropped so deleted items never
  // re-appear as placeholder cards.
  const [books, setBooks] = useState<Book[]>(() => {
    try {
      const saved = localStorage.getItem('school_library_inventory_v1');
      if (!saved) return [];
      const parsed = JSON.parse(saved);
      if (!Array.isArray(parsed)) return [];
      return filterLibraryTombstoned(parsed).filter(isLibraryInventoryRecord);
    } catch {
      return [];
    }
  });

  const [historyLogs, setHistoryLogs] = useState<BorrowLog[]>(() => {
    try {
      const saved = localStorage.getItem('school_library_logs_v1');
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  });

  // Sync to shared storage keys
  React.useEffect(() => {
    localStorage.setItem('school_library_inventory_v1', JSON.stringify(books));
  }, [books]);

  React.useEffect(() => {
    localStorage.setItem('school_library_logs_v1', JSON.stringify(historyLogs));
  }, [historyLogs]);

  const [searchQuery, setSearchQuery] = useState('');
  const [isRegisterBookModalOpen, setIsRegisterBookModalOpen] = useState(false);
  const [isIssueModalOpen, setIsIssueModalOpen] = useState(false);
  const [selectedBookForIssue, setSelectedBookForIssue] = useState<Book | null>(null);
  const [isExporting, setIsExporting] = useState(false);
  const [lastExport, setLastExport] = useState<{ fileName: string; timestamp: string; size: number } | null>(null);
  const [copiedShare, setCopiedShare] = useState(false);

  // Quick statistics
  const totalBooksCount = books.reduce((acc, b) => acc + (b.totalCopies || b.stock || 0), 0);
  const availableBooksCount = books.reduce((acc, b) => acc + (b.availableCopies || (b.totalCopies || b.stock || 0) - (b.borrowed || 0)), 0);
  const activeCirculation = historyLogs.filter(l => l.status === 'Active' || l.status === 'Issued').length;
  const lostDamagedCount = historyLogs.filter(l => l.status === 'Lost' || l.status === 'Damaged' || (l.qty_lost && l.qty_lost > 0)).length;

  const filteredBooks = useMemo(() => {
    return books.filter(b => 
      b.title.toLowerCase().includes(searchQuery.toLowerCase()) ||
      b.author?.toLowerCase().includes(searchQuery.toLowerCase()) ||
      b.isbn.toLowerCase().includes(searchQuery.toLowerCase())
    );
  }, [books, searchQuery]);

  const exportLibrarianPackage = async () => {
    // Primary inventory key only (no fallback chain — stale mirrors
    // resurrected deleted books). Tombstoned + loan-shaped/id-less
    // ghosts are dropped so deleted items never ride an export back in.
    const rawInventory = localStorage.getItem('school_library_inventory_v1');
    const parsedInventory = rawInventory ? JSON.parse(rawInventory) : [];
    const inventoryData = Array.isArray(parsedInventory)
      ? filterLibraryTombstoned(parsedInventory).filter(isLibraryInventoryRecord)
      : [];
    const logsData = JSON.parse(localStorage.getItem('school_library_logs_v1') || localStorage.getItem('munyaka_library_borrowings') || '[]');
    const receiptsData = JSON.parse(localStorage.getItem('library_receipts') || '[]');

    const payload = {
      exportType: 'LIBRARIAN_BATCH_DELTA',
      timestamp: new Date().toISOString(),
      librarianId,
      librarianName,
      metrics: {
        totalTitles: inventoryData.length,
        activeCirculation: logsData.filter((l: any) => l.status === 'Active' || l.status === 'Issued').length,
        incidents: logsData.filter((l: any) => l.status === 'Lost' || l.status === 'Damaged').length
      },
      inventory: inventoryData,
      circulationLogs: logsData,
      receipts: receiptsData
    };

    const staffSlug = (librarianName || 'librarian').trim().toLowerCase().replace(/[^a-z0-9]+/g, '_');
    const dateStr = new Date().toISOString().slice(0, 10);
    const fileName = `limi_library_delta_${staffSlug}_${dateStr}.json`;

    await downloadAppFile(fileName, payload, 'application/json');

    setLastExport({
      fileName,
      timestamp: new Date().toLocaleString(),
      size: Math.round(JSON.stringify(payload).length)
    });
  };

  const handleExportLibraryBatch = async () => {
    setIsExporting(true);
    try {
      await exportLibrarianPackage();
      showSuccess("Library Batch Delta Exported Successfully: Saved Librarian package ready for Admin Harmonization.");
    } catch (err: any) {
      showError(err.message || "Could not generate library batch package.");
    } finally {
      setIsExporting(false);
    }
  };

  const getShareText = () => {
    return `📚 *Munyaka Library & E-Resources Batch Delta*
👤 Librarian: ${librarianName} (ID: ${librarianId})
📖 Total Catalog Titles: ${books.length} (${totalBooksCount} physical copies)
🔄 Active Circulation: ${activeCirculation} books out
⚠️ Damaged/Lost Reports: ${lostDamagedCount}
🕒 Exported: ${new Date().toLocaleString()}
✅ Verified for Admin Harmonization Hub offline import.`;
  };

  const handleCopyShare = () => {
    navigator.clipboard.writeText(getShareText());
    setCopiedShare(true);
    showSuccess("Summary Copied to Clipboard: Paste this library status into WhatsApp or local chat channels.");
    setTimeout(() => setCopiedShare(false), 3000);
  };

  const handleCatalogNewBook = () => {
    setIsRegisterBookModalOpen(true);
  };

  const handleIssueBook = () => {
    if (books.length === 0) {
      showError("Please catalog an item before issuing.");
      return;
    }
    // Select the first book by default or prompt if multiple
    setSelectedBookForIssue(books[0]);
    setIsIssueModalOpen(true);
  };

  const handleDeleteLog = (id: string, bookTitle: string) => {
    const adminPassword = prompt("🔒 Enter Admin Password to authorize circulation record deletion:");
    if (adminPassword === null) return; // Cancelled

    // Verify admin password against the active admin credential
    if (!verifyActiveAdminPassword(adminPassword)) {
      showError("Incorrect admin password. Deletion unauthorized.");
      return;
    }

    // Unified cascading delete: tombstone (mirrored across the library
    // family) + local scrub + queued 4-segment Firestore deletes +
    // hash cleanup.
    const target = historyLogs.find(log => log.id === id);
    void deleteEntity('library_records', id, {
      record: target,
      mirrorCollections: ['library', 'library_books'],
      includeTopLevel: true,
    });
    const updated = historyLogs.filter(log => log.id !== id);
    setHistoryLogs(updated);
    localStorage.setItem('school_library_logs_v1', JSON.stringify(updated));
    showSuccess(`Circulation Log Removed: Successfully deleted record for "${bookTitle}" with admin authorization.`);
  };

  return (
    <div className="space-y-6 max-w-7xl mx-auto pb-12 font-sans">
      {/* Header Banner */}
      <div className="bg-gradient-to-r from-amber-700 via-orange-800 to-slate-900 rounded-3xl p-8 text-white shadow-xl relative overflow-hidden">
        <div className="absolute right-0 top-0 bottom-0 w-96 bg-white/5 backdrop-blur-3xl rounded-l-full pointer-events-none hidden lg:block" />
        <div className="relative z-10 flex flex-col md:flex-row md:items-center justify-between gap-6">
          <div className="space-y-2">
            <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-white/10 backdrop-blur-md border border-white/20 text-xs font-bold uppercase tracking-wider text-amber-200">
              <BookMarked size={14} /> Librarian & Asset Portal
            </div>
            <h1 className="text-3xl font-black tracking-tight">Welcome back, {librarianName || 'Librarian'}!</h1>
            <p className="text-amber-100 text-sm max-w-2xl font-medium">
              You are signed in as librarian. Ready to manage textbooks / items, stationery, exercise books, reams, circulation logs, and school instructional assets.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <Button
              onClick={handleCatalogNewBook}
              className="bg-amber-600 hover:bg-amber-500 text-white font-bold px-5 py-3.5 rounded-2xl shadow-lg transition-all active:scale-95 flex items-center gap-2 text-xs"
            >
              <BookPlus size={16} /> Catalog New Item
            </Button>
            <Button
              onClick={handleIssueBook}
              className="bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold px-5 py-3.5 rounded-2xl shadow-lg transition-all active:scale-95 flex items-center gap-2 text-xs"
            >
              <BookOpen size={16} /> Issue Material / Check-out
            </Button>
            <Button
              onClick={handleExportLibraryBatch}
              disabled={isExporting}
              className="bg-white text-amber-950 hover:bg-amber-50 font-bold px-5 py-3.5 rounded-2xl shadow-xl transition-all active:scale-95 flex items-center gap-2 text-xs"
            >
              <Download size={16} className="text-amber-600" />
              {isExporting ? 'Packaging Delta...' : 'Export Library Batch Delta'}
            </Button>
          </div>
        </div>
      </div>

      {/* Identity & Status Counters */}
      <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
        <Card className="rounded-2xl border-slate-200 bg-white shadow-sm p-5 space-y-1">
          <p className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Assigned Librarian</p>
          <p className="text-base font-extrabold text-slate-900">{librarianName || 'Librarian'}</p>
          <p className="text-xs font-mono text-amber-600">ID: {librarianId || '—'}</p>
        </Card>

        <Card className="rounded-2xl border-slate-200 bg-white shadow-sm p-5 space-y-1">
          <p className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Total Book Stock</p>
          <p className="text-base font-extrabold text-slate-900">{totalBooksCount} Volumes</p>
          <p className="text-xs font-semibold text-emerald-600 flex items-center gap-1">
            <CheckCircle2 size={12} /> {availableBooksCount} Available on Shelf
          </p>
        </Card>

        <Card className="rounded-2xl border-slate-200 bg-white shadow-sm p-5 space-y-1">
          <p className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Active Circulation</p>
          <p className="text-base font-extrabold text-blue-600">{activeCirculation} Issued</p>
          <p className="text-xs text-slate-500">Currently checked out</p>
        </Card>

        <Card className="rounded-2xl border-slate-200 bg-white shadow-sm p-5 space-y-1">
          <p className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Damaged / Lost</p>
          <p className="text-base font-extrabold text-rose-600">{lostDamagedCount} Items</p>
          <p className="text-xs text-slate-500">Recorded incidents</p>
        </Card>
      </div>

      {/* Main Content & Catalog Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Left 2 Cols: Catalog & Circulation Activity */}
        <div className="lg:col-span-2 space-y-6">
          <Card className="rounded-3xl border-slate-200 bg-white shadow-sm overflow-hidden">
            <CardHeader className="border-b border-slate-100 bg-slate-50/50 p-6">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div>
                  <CardTitle className="text-lg font-bold">Instructional & Library Asset Inventory</CardTitle>
                  <CardDescription className="text-xs mt-0.5">
                    Live catalog tracking, material units, and item availability status.
                  </CardDescription>
                </div>
                <div className="relative w-full sm:w-64">
                  <Search size={16} className="absolute left-3 top-3 text-slate-400" />
                  <Input
                    placeholder="Search books, ISBN..."
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    className="pl-9 rounded-xl border-slate-200 text-xs"
                  />
                </div>
              </div>
            </CardHeader>
            <CardContent className="p-6">
              {filteredBooks.length === 0 ? (
                <div className="text-center py-12 space-y-3">
                  <div className="w-14 h-14 rounded-2xl bg-amber-50 text-amber-600 flex items-center justify-center mx-auto">
                    <BookMarked size={28} />
                  </div>
                  <h3 className="font-bold text-slate-800 text-sm">No Materials Cataloged Yet</h3>
                  <p className="text-xs text-slate-500 max-w-sm mx-auto">
                    Click "Catalog New Item" above to add textbooks / items, stationery, reams, and instructional assets to the inventory database.
                  </p>
                  <Button
                    onClick={handleCatalogNewBook}
                    className="bg-amber-600 hover:bg-amber-700 text-white font-bold px-4 py-2 rounded-xl text-xs"
                  >
                    <Plus size={14} /> Add First Material / Book
                  </Button>
                </div>
              ) : (
                <div className="space-y-3">
                  {filteredBooks.map((book) => {
                    const total = book.totalCopies ?? book.stock ?? 0;
                    const available = book.availableCopies ?? (total - (book.borrowed || 0));
                    return (
                      <div key={book.id} className="flex flex-col sm:flex-row sm:items-center justify-between p-4 rounded-2xl bg-slate-50 border border-slate-100 gap-4">
                        <div className="space-y-1">
                          <div className="flex items-center gap-2">
                            <span className="font-bold text-slate-900 text-sm">{book.title}</span>
                            <Badge className="bg-amber-100 text-amber-800 text-[10px] font-bold border-0">{book.category}</Badge>
                          </div>
                          <p className="text-xs text-slate-500">Author: {book.author || 'N/A'} | ISBN: <span className="font-mono">{book.isbn}</span></p>
                        </div>
                        <div className="flex items-center gap-4 text-xs font-medium">
                          <div className="text-right">
                            <p className="text-slate-900 font-bold">{available} / {total} {book.unit || 'Copies'} Available</p>
                            <p className="text-amber-700">{book.borrowed || (total - available)} Checked out</p>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </CardContent>
          </Card>

          {/* Recent Circulation Logs */}
          <Card className="rounded-3xl border-slate-200 bg-white shadow-sm overflow-hidden">
            <CardHeader className="border-b border-slate-100 bg-slate-50/50 p-6">
              <CardTitle className="text-lg font-bold flex items-center gap-2">
                <History size={18} className="text-amber-700" /> Recent Circulation Log
              </CardTitle>
              <CardDescription className="text-xs mt-0.5">
                Check-outs, returns, and incident statuses tied to student admission numbers.
              </CardDescription>
            </CardHeader>
            <CardContent className="p-6">
              {historyLogs.length === 0 ? (
                <div className="text-center py-10">
                  <p className="text-xs text-slate-500 font-medium">No circulation logs recorded yet.</p>
                </div>
              ) : (
                <div className="space-y-3">
                  {historyLogs.map((log, logIdx) => {
                    const statusInfo = getLogStatusInfo(log);
                    return (
                      <div key={`${log.id ?? 'log'}-${logIdx}`} className="flex flex-col sm:flex-row sm:items-center justify-between p-4 rounded-2xl bg-slate-50 border border-slate-100 gap-3">
                        <div className="space-y-0.5">
                          <p className="font-bold text-slate-900 text-sm">{log.bookTitle}</p>
                          <p className="text-xs text-slate-500">
                            Borrower: <span className="font-semibold text-slate-800">{log.borrowerName}</span> ({log.borrowerType}) {log.accession_no && <span className="font-mono text-indigo-600">[{log.accession_no}]</span>}
                          </p>
                          <p className="text-[11px] text-slate-400">Issued: {log.issuedDate} | Due: {log.dueDate}</p>
                        </div>
                        <div className="flex items-center gap-3">
                          <Badge className={cn("font-bold text-xs border-0 px-3 py-1", statusInfo.color)}>
                            {statusInfo.label}
                          </Badge>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.preventDefault();
                              e.stopPropagation();
                              handleDeleteLog(log.id, log.bookTitle);
                            }}
                            className="p-2 text-slate-400 hover:text-red-600 hover:bg-red-50 rounded-xl transition-colors cursor-pointer"
                            title="Delete record"
                          >
                            <Trash2 size={16} />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </CardContent>
          </Card>
        </div>

        {/* Right Col: Delta Export & Sharing */}
        <div className="space-y-6">
          <Card className="rounded-3xl border-slate-200 bg-white shadow-sm overflow-hidden">
            <CardHeader className="border-b border-slate-100 bg-slate-50/50 p-6">
              <CardTitle className="text-lg font-bold flex items-center gap-2">
                <FileText size={18} className="text-amber-700" /> Batch Delta Generator
              </CardTitle>
              <CardDescription className="text-xs mt-0.5">
                Bundle library inventory changes for offline admin synchronization.
              </CardDescription>
            </CardHeader>
            <CardContent className="p-6 space-y-6">
              <div className="space-y-3 text-xs text-slate-600">
                <div className="p-3 rounded-xl bg-slate-50 border border-slate-100 space-y-1">
                  <p className="font-bold text-slate-900">Librarian Metadata</p>
                  <p className="font-mono text-[11px] text-slate-500">ID: {librarianId} | Name: {librarianName}</p>
                </div>
                <div className="p-3 rounded-xl bg-slate-50 border border-slate-100 space-y-1">
                  <p className="font-bold text-slate-900">Circulation Records</p>
                  <p className="text-slate-500">{historyLogs.length} total activity logs included in package payload.</p>
                </div>
              </div>

              {lastExport && (
                <div className="p-4 rounded-2xl bg-emerald-50 border border-emerald-200 text-emerald-900 space-y-1">
                  <div className="flex items-center gap-2 font-bold text-xs">
                    <CheckCircle2 size={16} className="text-emerald-600" /> Batch Delta Downloaded
                  </div>
                  <p className="font-mono text-[11px] text-emerald-700">{lastExport.fileName} ({Math.round(lastExport.size / 1024)} KB)</p>
                  <p className="text-[10px] text-slate-500">{lastExport.timestamp}</p>
                </div>
              )}

              <Button
                onClick={handleExportLibraryBatch}
                disabled={isExporting}
                className="w-full bg-amber-700 hover:bg-amber-800 text-white font-bold py-4 rounded-2xl shadow-lg transition-transform active:scale-95 flex items-center justify-center gap-2 text-sm"
              >
                <Download size={18} />
                {isExporting ? 'Generating Delta...' : 'Export Library Batch Delta'}
              </Button>
            </CardContent>
          </Card>

          <Card className="rounded-3xl border-slate-200 bg-white shadow-sm overflow-hidden">
            <CardHeader className="border-b border-slate-100 bg-slate-50/50 p-6">
              <CardTitle className="text-lg font-bold flex items-center gap-2">
                <Share2 size={18} className="text-amber-700" /> Share Summary
              </CardTitle>
            </CardHeader>
            <CardContent className="p-6 space-y-4">
              <div className="p-4 rounded-2xl bg-slate-900 text-slate-100 font-mono text-xs space-y-1.5 overflow-x-auto shadow-inner">
                <p className="text-amber-400 font-bold"># Library Status Summary</p>
                <p>Catalog Titles: {books.length}</p>
                <p>Active Circulation: {activeCirculation}</p>
                <p>Incidents: {lostDamagedCount}</p>
                <p className="text-emerald-400">Status: Delta Ready</p>
              </div>

              <Button
                onClick={handleCopyShare}
                variant="outline"
                className="w-full border-slate-200 hover:bg-slate-50 font-bold py-3 rounded-2xl flex items-center justify-center gap-2 text-slate-700 text-xs"
              >
                {copiedShare ? <Check size={16} className="text-emerald-600" /> : <Copy size={16} />}
                {copiedShare ? 'Copied to Clipboard!' : 'Copy WhatsApp Summary Text'}
              </Button>
            </CardContent>
          </Card>
        </div>
      </div>

      <RegisterBookModal
        isOpen={isRegisterBookModalOpen}
        onClose={() => setIsRegisterBookModalOpen(false)}
        onRegisterBook={(bookData) => {
          const newBook: Book = {
            id: `book-${Date.now()}`,
            title: String(bookData.title || '').trim(),
            author: bookData.author || 'KLB',
            isbn: bookData.isbn || `ISBN-${Math.floor(1000 + Math.random() * 9000)}`,
            category: bookData.category || 'Textbook',
            itemType: bookData.itemType || bookData.category || 'Textbook',
            totalCopies: bookData.stock || 30,
            availableCopies: bookData.stock || 30,
            borrowed: 0,
            stock: bookData.stock || 30,
            subject: bookData.category || 'Textbook',
            unit: bookData.unit || 'Pieces',
            grade: 'All Grades',
            publisher: bookData.author || 'KLB'
          };
          const updated = [newBook, ...books];
          setBooks(updated);
          localStorage.setItem('school_library_inventory_v1', JSON.stringify(updated));
          localStorage.setItem('textbook_inventory', JSON.stringify(updated));
          showSuccess("Item Cataloged Successfully");
        }}
      />

      <IssueBookModal
        isOpen={isIssueModalOpen}
        onClose={() => {
          setIsIssueModalOpen(false);
          setSelectedBookForIssue(null);
        }}
        book={selectedBookForIssue}
        onIssueBook={async (bookId, borrowerName, borrowerType, dueDate, quantity, grade, stream) => {
          const targetBook = books.find(b => b.id === bookId);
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
            qty_lost: 0
          };

          const updatedLogs = [newLog, ...historyLogs];
          setHistoryLogs(updatedLogs);
          localStorage.setItem('school_library_logs_v1', JSON.stringify(updatedLogs));

          // Update book borrowed / available copies
          const updatedBooks = books.map(b => {
            if (b.id === bookId) {
              const currentBorrowed = b.borrowed || 0;
              const newBorrowed = currentBorrowed + quantity;
              const total = b.totalCopies ?? b.stock ?? 30;
              return {
                ...b,
                borrowed: newBorrowed,
                availableCopies: Math.max(0, total - newBorrowed)
              };
            }
            return b;
          });
          setBooks(updatedBooks);
          localStorage.setItem('school_library_inventory_v1', JSON.stringify(updatedBooks));
          localStorage.setItem('textbook_inventory', JSON.stringify(updatedBooks));

          showSuccess(`Material Issued Successfully: Checked out ${quantity} of "${targetBook.title}" to ${borrowerName} (${borrowerType}).`);
        }}
      />
    </div>
  );
};

export default LibrarianPortalView;
