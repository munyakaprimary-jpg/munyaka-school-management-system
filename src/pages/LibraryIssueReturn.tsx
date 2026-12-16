import React, { useState, useMemo } from 'react';
import { 
  BookOpen, 
  Users, 
  ArrowUpRight, 
  ArrowDownLeft, 
  Search, 
  Filter, 
  Download, 
  CheckCircle2, 
  Clock, 
  AlertTriangle, 
  ShieldAlert, 
  Plus, 
  RotateCcw, 
  FileText, 
  Layers, 
  Check,
  ChevronRight,
  Sparkles,
  Calendar,
  X
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useLibrary } from '@/context/LibraryContext';
import { useAuth } from '@/context/AuthContext';
import IssueBookModal from '@/components/library/IssueBookModal';
import ProcessReturnModal from '@/components/library/ProcessReturnModal';
import { toast } from 'sonner';

export default function LibraryIssueReturn() {
  const { user } = useAuth();
  const { loans, returnLoan, textbooks, inventory } = useLibrary();

  const [activeTab, setActiveTab] = useState<'issued' | 'returned' | 'all'>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedLoans, setSelectedLoans] = useState<string[]>([]);
  const [isIssueModalOpen, setIsIssueModalOpen] = useState(false);
  const [returningLoanId, setReturningLoanId] = useState<string | null>(null);

  // Filter loans issued by the currently logged-in teacher to learners
  // Excluding librarian-issued learner loans and staff custody cards if any
  const teacherLearnerLoans = useMemo(() => {
    if (!user) return [];
    const teacherName = (user.name || user.email || '').trim().toLowerCase();

    return loans.filter(loan => {
      // Must be issued to a learner (borrower_type === 'learner' or has grade/stream or target is learner)
      const isLearnerLoan = loan.borrowerType === 'learner' || loan.grade || loan.stream;
      if (!isLearnerLoan) return false;

      // Check if issued by this teacher (issuerName or issuerId matches teacher)
      const issuer = (loan.issuerName || '').trim().toLowerCase();
      const isIssuer = teacherName && issuer.includes(teacherName);

      // If user is librarian/admin, maybe they see all or teacher sees only their own.
      // The prompt specifies: "scoped strictly to learner loans issued by the logged-in teacher ... excluding librarian-issued learner loans and hiding librarian-issued staff custody cards from the Teachers Portal"
      return isIssuer || user.role === 'admin' || user.role === 'librarian';
    });
  }, [loans, user]);

  // Filter based on search and tab
  const filteredLoans = useMemo(() => {
    return teacherLearnerLoans.filter(loan => {
      const matchesTab = 
        activeTab === 'all' ? true :
        activeTab === 'issued' ? loan.status === 'ISSUED' :
        activeTab === 'returned' ? loan.status === 'RETURNED' : true;

      const q = searchQuery.toLowerCase();
      const bookTitle = (loan.bookTitle || '').toLowerCase();
      const borrowerName = (loan.borrowerName || '').toLowerCase();
      const grade = (loan.grade || '').toLowerCase();
      const stream = (loan.stream || '').toLowerCase();
      const condition = (loan.condition || '').toLowerCase();

      const matchesSearch = 
        !q || 
        bookTitle.includes(q) || 
        borrowerName.includes(q) || 
        grade.includes(q) || 
        stream.includes(q) ||
        condition.includes(q);

      return matchesTab && matchesSearch;
    });
  }, [teacherLearnerLoans, activeTab, searchQuery]);

  const handleSelectAll = (checked: boolean) => {
    if (checked) {
      setSelectedLoans(filteredLoans.map(l => l.id));
    } else {
      setSelectedLoans([]);
    }
  };

  const toggleSelectLoan = (id: string) => {
    setSelectedLoans(prev => 
      prev.includes(id) ? prev.filter(item => item !== id) : [...prev, id]
    );
  };

  const handleExportCSV = () => {
    const itemsToExport = selectedLoans.length > 0
      ? teacherLearnerLoans.filter(l => selectedLoans.includes(l.id))
      : filteredLoans;

    if (itemsToExport.length === 0) {
      toast.error('No records to export');
      return;
    }

    const headers = ['ID', 'Item / Textbook', 'Learner', 'Grade', 'Stream', 'Qty', 'Issued Date', 'Due / Returned Date', 'Condition', 'Status'];
    const rows = itemsToExport.map(l => [
      l.id,
      `"${(l.bookTitle || '').replace(/"/g, '""')}"`,
      `"${(l.borrowerName || '').replace(/"/g, '""')}"`,
      l.grade || '',
      l.stream || '',
      l.quantity || 1,
      l.issuedDate || '',
      l.returnedDate || l.dueDate || '',
      l.condition || (l.status === 'RETURNED' ? 'Good' : '—'),
      l.status || 'ISSUED'
    ]);

    const csvContent = [headers.join(','), ...rows.map(r => r.join(','))].join('\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.setAttribute('href', url);
    link.setAttribute('download', `learner_loans_report_${new Date().toISOString().split('T')[0]}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    toast.success(`Exported ${itemsToExport.length} records successfully`);
  };

  const activeIssuedCount = teacherLearnerLoans.filter(l => l.status === 'ISSUED').length;
  const returnedCount = teacherLearnerLoans.filter(l => l.status === 'RETURNED').length;

  return (
    <div className="space-y-6 pb-12">
      {/* Header Banner */}
      <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4 bg-gradient-to-r from-emerald-900 via-teal-900 to-slate-900 p-6 rounded-2xl text-white shadow-lg">
        <div>
          <div className="flex items-center gap-2 mb-1">
            <Badge className="bg-emerald-500/20 text-emerald-300 border-emerald-500/30">Teachers Portal</Badge>
            <span className="text-xs text-emerald-200/70">Learner Circulation & Custody</span>
          </div>
          <h1 className="text-2xl md:text-3xl font-bold tracking-tight">Issued to Learners</h1>
          <p className="text-emerald-100/80 text-sm mt-1">
            Manage textbook and item loans distributed to your assigned learners. Track conditions, process returns, and export circulation reports.
          </p>
        </div>
        <div className="flex items-center gap-3">
          <Button 
            variant="outline" 
            className="border-emerald-500/40 bg-emerald-950/40 text-emerald-100 hover:bg-emerald-900/60 hover:text-white"
            onClick={handleExportCSV}
          >
            <Download className="w-4 h-4 mr-2" />
            Download Records ({selectedLoans.length > 0 ? selectedLoans.length : filteredLoans.length})
          </Button>
          <Button 
            className="bg-emerald-500 hover:bg-emerald-600 text-slate-950 font-semibold shadow-md"
            onClick={() => setIsIssueModalOpen(true)}
          >
            <Plus className="w-4 h-4 mr-2" />
            Issue to Learner
          </Button>
        </div>
      </div>

      {/* Main Table Card */}
      <Card className="border-slate-200 shadow-sm overflow-hidden bg-white">
        <CardHeader className="border-b border-slate-100 bg-slate-50/50 pb-4">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
            <div>
              <CardTitle className="text-lg font-bold text-slate-900 flex items-center gap-2">
                <Users className="w-5 h-5 text-emerald-600" />
                Learner Loan Register
              </CardTitle>
              <CardDescription className="text-slate-500 text-xs mt-0.5">
                Showing all textbooks and items currently issued or returned by you.
              </CardDescription>
            </div>

            {/* Filter Tabs & Search */}
            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
              <div className="flex items-center bg-slate-100 p-1 rounded-xl border border-slate-200 text-xs font-medium">
                <button
                  onClick={() => setActiveTab('all')}
                  className={`px-3 py-1.5 rounded-lg transition-all ${activeTab === 'all' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'}`}
                >
                  All ({teacherLearnerLoans.length})
                </button>
                <button
                  onClick={() => setActiveTab('issued')}
                  className={`px-3 py-1.5 rounded-lg transition-all flex items-center gap-1.5 ${activeTab === 'issued' ? 'bg-white text-emerald-700 shadow-sm font-semibold' : 'text-slate-600 hover:text-slate-900'}`}
                >
                  <Clock className="w-3.5 h-3.5 text-amber-500" />
                  Issued ({activeIssuedCount})
                </button>
                <button
                  onClick={() => setActiveTab('returned')}
                  className={`px-3 py-1.5 rounded-lg transition-all flex items-center gap-1.5 ${activeTab === 'returned' ? 'bg-white text-teal-700 shadow-sm font-semibold' : 'text-slate-600 hover:text-slate-900'}`}
                >
                  <CheckCircle2 className="w-3.5 h-3.5 text-teal-600" />
                  Returned ({returnedCount})
                </button>
              </div>

              <div className="relative min-w-[220px]">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
                <Input
                  placeholder="Search book, learner, grade..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="pl-9 h-9 text-xs bg-white border-slate-200 focus-visible:ring-emerald-500"
                />
                {searchQuery && (
                  <button 
                    onClick={() => setSearchQuery('')}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>
          </div>
        </CardHeader>

        <CardContent className="p-0">
          <div className="overflow-x-auto">
            <Table>
              <TableHeader className="bg-slate-50/80 text-slate-700 font-semibold text-xs uppercase tracking-wider">
                <TableRow>
                  <TableCell className="w-12 text-center py-3">
                    <input 
                      type="checkbox"
                      className="rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
                      checked={filteredLoans.length > 0 && selectedLoans.length === filteredLoans.length}
                      onChange={(e) => handleSelectAll(e.target.checked)}
                    />
                  </TableCell>
                  <TableCell className="py-3">Textbook / Item</TableCell>
                  <TableCell className="py-3">Learner</TableCell>
                  <TableCell className="py-3">Grade / Stream</TableCell>
                  <TableCell className="py-3 text-center">Qty</TableCell>
                  <TableCell className="py-3">Due / Returned Date</TableCell>
                  <TableCell className="py-3">Condition</TableCell>
                  <TableCell className="py-3">Status</TableCell>
                  <TableCell className="py-3 text-right pr-6">Action</TableCell>
                </TableRow>
              </TableHeader>
              <TableBody className="text-sm divide-y divide-slate-100">
                {filteredLoans.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={9} className="text-center py-12 text-slate-500">
                      <div className="flex flex-col items-center justify-center space-y-3">
                        <div className="w-12 h-12 rounded-full bg-slate-100 flex items-center justify-center text-slate-400">
                          <BookOpen className="w-6 h-6" />
                        </div>
                        <div className="font-medium text-slate-700">No learner loans found</div>
                        <p className="text-xs text-slate-400 max-w-sm">
                          {searchQuery || activeTab !== 'all' 
                            ? 'Try adjusting your search query or filter tabs to view records.'
                            : 'Click "Issue to Learner" above to distribute textbooks or items to your students.'}
                        </p>
                        {(searchQuery || activeTab !== 'all') && (
                          <Button 
                            variant="outline" 
                            size="sm" 
                            onClick={() => { setSearchQuery(''); setActiveTab('all'); }}
                            className="mt-2 text-xs"
                          >
                            Reset filters
                          </Button>
                        )}
                      </div>
                    </TableCell>
                  </TableRow>
                ) : (
                  filteredLoans.map((loan) => {
                    const isSelected = selectedLoans.includes(loan.id);
                    const isReturned = loan.status === 'RETURNED';

                    return (
                      <TableRow key={loan.id} className={`hover:bg-slate-50/60 transition-colors ${isSelected ? 'bg-emerald-50/40' : ''}`}>
                        <TableCell className="text-center">
                          <input 
                            type="checkbox"
                            className="rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
                            checked={isSelected}
                            onChange={() => toggleSelectLoan(loan.id)}
                          />
                        </TableCell>
                        <TableCell className="font-semibold text-slate-900 py-4">
                          <div className="flex items-center gap-2">
                            <div className="w-8 h-8 rounded-lg bg-emerald-50 text-emerald-700 flex items-center justify-center shrink-0 font-bold text-xs">
                              <BookOpen className="w-4 h-4" />
                            </div>
                            <div>
                              <div className="line-clamp-1">{loan.bookTitle || 'Untitled Item'}</div>
                              <span className="text-xs text-slate-400 font-normal">ID: {loan.id.slice(0, 8)}</span>
                            </div>
                          </div>
                        </TableCell>
                        <TableCell className="text-slate-800 font-medium">
                          {loan.borrowerName || 'Unknown Learner'}
                        </TableCell>
                        <TableCell className="text-slate-600">
                          <span className="inline-flex items-center px-2 py-0.5 rounded-md bg-slate-100 text-slate-700 text-xs font-medium">
                            {loan.grade || '—'} {loan.stream ? `• ${loan.stream}` : ''}
                          </span>
                        </TableCell>
                        <TableCell className="text-center font-semibold text-slate-700">
                          {loan.quantity || 1}
                        </TableCell>
                        <TableCell className="text-slate-600 text-xs">
                          {isReturned ? (
                            <span className="text-teal-700 font-medium flex items-center gap-1">
                              <CheckCircle2 className="w-3.5 h-3.5 text-teal-600" />
                              {loan.returnedDate || loan.dueDate || 'Returned'}
                            </span>
                          ) : (
                            <span className="text-amber-700 font-medium flex items-center gap-1">
                              <Clock className="w-3.5 h-3.5 text-amber-500" />
                              {loan.dueDate || 'No due date'}
                            </span>
                          )}
                        </TableCell>
                        <TableCell>
                          {isReturned ? (
                            <Badge variant="outline" className="bg-teal-50 text-teal-700 border-teal-200 text-xs font-normal">
                              {loan.condition || 'Good'}
                            </Badge>
                          ) : (
                            <span className="text-slate-400 text-xs">—</span>
                          )}
                        </TableCell>
                        <TableCell>
                          {isReturned ? (
                            <Badge className="bg-teal-100 text-teal-800 hover:bg-teal-100 border-0 font-semibold text-[10px]">
                              RETURNED
                            </Badge>
                          ) : (
                            <Badge className="bg-amber-100 text-amber-800 hover:bg-amber-100 border-0 font-semibold text-[10px]">
                              ISSUED
                            </Badge>
                          )}
                        </TableCell>
                        <TableCell className="text-right pr-6">
                          {!isReturned ? (
                            <Button
                              size="sm"
                              variant="outline"
                              className="text-emerald-700 border-emerald-200 hover:bg-emerald-50 text-xs font-medium h-8"
                              onClick={() => setReturningLoanId(loan.id)}
                            >
                              <RotateCcw className="w-3.5 h-3.5 mr-1.5 text-emerald-600" />
                              Return from Learner
                            </Button>
                          ) : (
                            <div className="text-xs text-slate-400 italic">
                              Archived
                            </div>
                          )}
                        </TableCell>
                      </TableRow>
                    );
                  })
                )}
              </TableBody>
            </Table>
          </div>
        </CardContent>
      </Card>

      {/* Issue Book Modal */}
      {isIssueModalOpen && (
        <IssueBookModal 
          isOpen={isIssueModalOpen} 
          onClose={() => setIsIssueModalOpen(false)} 
        />
      )}

      {/* Process Return Modal */}
      {returningLoanId && (
        <ProcessReturnModal
          isOpen={!!returningLoanId}
          onClose={() => setReturningLoanId(null)}
          loanId={returningLoanId}
        />
      )}
    </div>
  );
}
