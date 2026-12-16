import React, { useState } from 'react';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { useLibrary } from '@/context/LibraryContext';
import { toast } from 'sonner';
import { RotateCcw, CheckCircle2 } from 'lucide-react';

interface ProcessReturnModalProps {
  isOpen: boolean;
  onClose: () => void;
  loanId: string;
}

export default function ProcessReturnModal({ isOpen, onClose, loanId }: ProcessReturnModalProps) {
  const { loans, returnLoan } = useLibrary();
  const [condition, setCondition] = useState<'Good' | 'Fair' | 'Damaged' | 'Lost'>('Good');
  const [notes, setNotes] = useState('');

  const loan = loans.find(l => l.id === loanId);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    try {
      returnLoan(loanId, {
        condition,
        notes: notes.trim() || undefined,
        returnedDate: new Date().toISOString().split('T')[0]
      });
      toast.success(`Successfully processed return for "${loan?.bookTitle || 'Item'}"`);
      onClose();
    } catch (err: any) {
      toast.error(err?.message || 'Failed to process return');
    }
  };

  return (
    <Dialog open={isOpen} onOpenChange={onClose}>
      <DialogContent className="sm:max-w-[420px] bg-white rounded-2xl shadow-xl border-slate-200">
        <DialogHeader>
          <div className="flex items-center gap-2 mb-1">
            <span className="p-2 rounded-xl bg-teal-100 text-teal-800">
              <RotateCcw className="w-5 h-5" />
            </span>
            <DialogTitle className="text-xl font-bold text-slate-900">Process Return</DialogTitle>
          </div>
          <DialogDescription className="text-slate-500 text-xs">
            Inspect item condition and log return from learner.
          </DialogDescription>
        </DialogHeader>

        {loan && (
          <div className="bg-slate-50 p-3 rounded-xl border border-slate-100 text-xs space-y-1 my-2">
            <div className="font-semibold text-slate-900">{loan.bookTitle}</div>
            <div className="text-slate-600">Borrower: <span className="font-medium text-slate-800">{loan.borrowerName}</span></div>
            <div className="text-slate-600">Grade/Stream: <span className="font-medium text-slate-800">{loan.grade || '—'} {loan.stream}</span></div>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4 pt-2">
          <div className="space-y-1.5">
            <Label className="text-xs font-semibold text-slate-700">Item Condition upon Return</Label>
            <Select value={condition} onValueChange={(v: any) => setCondition(v)}>
              <SelectTrigger className="w-full bg-white border-slate-200 text-sm">
                <SelectValue placeholder="Select condition..." />
              </SelectTrigger>
              <SelectContent className="bg-white border-slate-200 shadow-lg">
                <SelectItem value="Good">Good (Clean & Intact)</SelectItem>
                <SelectItem value="Fair">Fair (Minor Wear)</SelectItem>
                <SelectItem value="Damaged">Damaged (Torn / Defaced)</SelectItem>
                <SelectItem value="Lost">Lost (Missing)</SelectItem>
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-1.5">
            <Label className="text-xs font-semibold text-slate-700">Notes / Remarks (Optional)</Label>
            <Textarea 
              placeholder="e.g. Missing cover page or water damage..." 
              value={notes} 
              onChange={(e) => setNotes(e.target.value)}
              className="bg-white border-slate-200 text-sm h-20"
            />
          </div>

          <DialogFooter className="pt-4 border-t border-slate-100 flex gap-2">
            <Button type="button" variant="outline" onClick={onClose} className="border-slate-200 text-slate-700">
              Cancel
            </Button>
            <Button type="submit" className="bg-teal-600 hover:bg-teal-700 text-white font-medium">
              Confirm Return
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
