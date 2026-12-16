import React, { useState, useEffect } from 'react';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useLibrary } from '@/context/LibraryContext';
import { useAuth } from '@/context/AuthContext';
import { toast } from 'sonner';
import { BookOpen, User, Calendar, Hash, Layers } from 'lucide-react';

interface IssueBookModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export default function IssueBookModal({ isOpen, onClose }: IssueBookModalProps) {
  const { user } = useAuth();
  const { textbooks, inventory, issueBook, loans } = useLibrary();

  const [selectedBookId, setSelectedBookId] = useState('');
  const [borrowerName, setBorrowerName] = useState('');
  const [borrowerType, setBorrowerType] = useState<'learner' | 'staff'>('learner');
  const [grade, setGrade] = useState('');
  const [stream, setStream] = useState('');
  const [quantity, setQuantity] = useState('1');
  const [dueDate, setDueDate] = useState('');

  // Get active Librarian -> Teacher custody records or available books
  // For teacher portal, we want items from teacher custody or textbooks list
  const availableItems = React.useMemo(() => {
    if (!user) return [];
    const teacherName = (user.name || user.email || '').trim().toLowerCase();

    // Check teacher custody records (loans where borrower is this teacher)
    const teacherCustodyLoans = loans.filter(l => {
      const bName = (l.borrowerName || '').trim().toLowerCase();
      return bName.includes(teacherName) && l.status === 'ISSUED';
    });

    if (teacherCustodyLoans.length > 0) {
      // Map custody loans to book items
      return teacherCustodyLoans.map(l => ({
        id: l.bookId || l.id,
        title: l.bookTitle || 'Custody Item',
        availableQty: l.quantity || 1,
        source: 'custody'
      }));
    }

    // Fallback to general textbooks / inventory if no direct custody record found
    const items: Array<{ id: string; title: string; availableQty: number; source: string }> = [];
    if (textbooks && textbooks.length > 0) {
      textbooks.forEach(tb => {
        items.push({ id: tb.id, title: tb.title || tb.name || 'Textbook', availableQty: tb.availableQty ?? tb.quantity ?? 10, source: 'textbook' });
      });
    }
    if (inventory && inventory.length > 0) {
      inventory.forEach(inv => {
        items.push({ id: inv.id, title: inv.name || inv.title || 'Item', availableQty: inv.quantity ?? 5, source: 'inventory' });
      });
    }
    return items;
  }, [loans, textbooks, inventory, user]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedBookId) {
      toast.error('Please select a textbook or item');
      return;
    }
    if (!borrowerName.trim()) {
      toast.error('Please enter the learner name');
      return;
    }

    const selectedItem = availableItems.find(i => i.id === selectedBookId);
    const bookTitle = selectedItem ? selectedItem.title : 'Textbook / Item';

    try {
      issueBook({
        bookId: selectedBookId,
        bookTitle,
        borrowerName: borrowerName.trim(),
        borrowerType,
        grade: grade.trim() || undefined,
        stream: stream.trim() || undefined,
        quantity: parseInt(quantity) || 1,
        dueDate: dueDate || new Date(Date.now() + 14 * 86400000).toISOString().split('T')[0],
        issuerName: user?.name || user?.email || 'Teacher',
        issuerId: user?.id,
        status: 'ISSUED',
        issuedDate: new Date().toISOString().split('T')[0]
      });

      toast.success(`Successfully issued "${bookTitle}" to ${borrowerName.trim()}`);
      onClose();
    } catch (err: any) {
      toast.error(err?.message || 'Failed to issue item');
    }
  };

  return (
    <Dialog open={isOpen} onOpenChange={onClose}>
      <DialogContent className="sm:max-w-[500px] bg-white rounded-2xl shadow-xl border-slate-200">
        <DialogHeader>
          <div className="flex items-center gap-2 mb-1">
            <span className="p-2 rounded-xl bg-emerald-100 text-emerald-800">
              <BookOpen className="w-5 h-5" />
            </span>
            <DialogTitle className="text-xl font-bold text-slate-900">Issue Textbook / Item to Learner</DialogTitle>
          </div>
          <DialogDescription className="text-slate-500 text-xs">
            Distribute resources from your active custody to students in your assigned grades and streams.
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-4 pt-2">
          <div className="space-y-1.5">
            <Label className="text-xs font-semibold text-slate-700">Select Textbook / Item</Label>
            <Select value={selectedBookId} onValueChange={setSelectedBookId}>
              <SelectTrigger className="w-full bg-white border-slate-200 text-sm">
                <SelectValue placeholder="Choose from teacher custody or inventory..." />
              </SelectTrigger>
              <SelectContent className="bg-white border-slate-200 shadow-lg">
                {availableItems.length === 0 ? (
                  <div className="p-3 text-xs text-slate-400 text-center">No items available in custody</div>
                ) : (
                  availableItems.map((item) => (
                    <SelectItem key={item.id} value={item.id} className="text-sm">
                      {item.title} (Available: {item.availableQty})
                    </SelectItem>
                  ))
                )}
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-1.5">
            <Label className="text-xs font-semibold text-slate-700">Learner Full Name</Label>
            <Input 
              placeholder="e.g. John Kamau" 
              value={borrowerName} 
              onChange={(e) => setBorrowerName(e.target.value)}
              className="bg-white border-slate-200 text-sm"
              required
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label className="text-xs font-semibold text-slate-700">Grade / Class</Label>
              <Input 
                placeholder="e.g. Grade 5" 
                value={grade} 
                onChange={(e) => setGrade(e.target.value)}
                className="bg-white border-slate-200 text-sm"
              />
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs font-semibold text-slate-700">Stream</Label>
              <Input 
                placeholder="e.g. North / Red" 
                value={stream} 
                onChange={(e) => setStream(e.target.value)}
                className="bg-white border-slate-200 text-sm"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label className="text-xs font-semibold text-slate-700">Quantity</Label>
              <Input 
                type="number" 
                min="1" 
                max="10" 
                value={quantity} 
                onChange={(e) => setQuantity(e.target.value)}
                className="bg-white border-slate-200 text-sm"
              />
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs font-semibold text-slate-700">Due Date</Label>
              <Input 
                type="date" 
                value={dueDate} 
                onChange={(e) => setDueDate(e.target.value)}
                className="bg-white border-slate-200 text-sm"
              />
            </div>
          </div>

          <DialogFooter className="pt-4 border-t border-slate-100 flex gap-2">
            <Button type="button" variant="outline" onClick={onClose} className="border-slate-200 text-slate-700">
              Cancel
            </Button>
            <Button type="submit" className="bg-emerald-600 hover:bg-emerald-700 text-white font-medium">
              Confirm & Issue
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
