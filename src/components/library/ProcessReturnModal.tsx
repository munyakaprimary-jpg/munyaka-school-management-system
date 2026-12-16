"use client";

import React, { useState, useEffect, useMemo } from 'react';
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import Modal from '@/components/ui/Modal';
import { BorrowLog } from '@/types/library';
import { RotateCcw, AlertCircle } from 'lucide-react';

interface ProcessReturnModalProps {
  isOpen: boolean;
  onClose: () => void;
  log: BorrowLog | null;
  /** All currently active loans. When provided and no single log is
   *  preselected, the modal shows a loan picker so the librarian can
   *  choose which active loan to check in. */
  logs?: BorrowLog[];
  onConfirmReturn: (logId: string, qtyReturned: number, qtyLost: number, condition?: string, returnDate?: string) => void;
}

const RETURN_CONDITIONS = ['Good', 'Fair', 'Damaged', 'Lost'] as const;

// Circulation records written by IssueBookModal use `quantity` /
// `returnedQuantity` / `lostQuantity`; BorrowLog uses qty_* names.
// Normalize defensively so balances are correct for both shapes.
const issuedQtyOf = (log: any) => Number(log?.qty_issued ?? log?.quantity ?? log?.copies ?? 1);
const returnedQtyOf = (log: any) => Number(log?.qty_returned ?? log?.returnedQuantity ?? 0);
const lostQtyOf = (log: any) => Number(log?.qty_lost ?? log?.lostQuantity ?? 0);
const balanceOf = (log: any) => Math.max(0, issuedQtyOf(log) - returnedQtyOf(log) - lostQtyOf(log));

export const ProcessReturnModal: React.FC<ProcessReturnModalProps> = ({
  isOpen,
  onClose,
  log,
  logs,
  onConfirmReturn,
}) => {
  const [selectedLogId, setSelectedLogId] = useState<string>('');
  const [returnQty, setReturnQty] = useState<number>(0);
  const [lostQty, setLostQty] = useState<number>(0);
  const [condition, setCondition] = useState<string>('Good');
  const [returnDate, setReturnDate] = useState<string>(() => new Date().toISOString().split('T')[0]);
  const [errorMsg, setErrorMsg] = useState<string>("");

  const activeLog = useMemo(() => {
    if (log) return log;
    if (logs && logs.length > 0) {
      return logs.find((l) => l.id === selectedLogId) || logs[0];
    }
    return null;
  }, [log, logs, selectedLogId]);

  const balance = activeLog ? balanceOf(activeLog) : 0;
  const showPicker = !log && !!logs && logs.length > 0;

  useEffect(() => {
    if (isOpen) {
      const initial = log || (logs && logs.length > 0 ? logs[0] : null);
      setSelectedLogId(initial?.id || '');
      setReturnQty(initial ? balanceOf(initial) : 0);
      setLostQty(0);
      setCondition('Good');
      setReturnDate(new Date().toISOString().split('T')[0]);
      setErrorMsg("");
    }
  }, [isOpen, log, logs]);

  if (!isOpen) return null;

  const handleSelectLog = (id: string) => {
    setSelectedLogId(id);
    const next = logs?.find((l) => l.id === id);
    if (next) {
      setReturnQty(balanceOf(next));
      setLostQty(0);
    }
    setErrorMsg("");
  };

  const handleConditionChange = (value: string) => {
    setCondition(value);
    if (value === 'Lost') {
      setReturnQty(0);
      setLostQty(balance);
    } else if (condition === 'Lost') {
      setReturnQty(balance);
      setLostQty(0);
    }
    setErrorMsg("");
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeLog) {
      setErrorMsg("No active loan selected.");
      return;
    }
    const ret = Number(returnQty) || 0;
    const lost = Number(lostQty) || 0;

    if (ret < 0 || lost < 0) {
      setErrorMsg("Quantities cannot be negative.");
      return;
    }

    if (ret + lost <= 0) {
      setErrorMsg("Please enter at least 1 returned or lost book.");
      return;
    }

    if (ret + lost > balance) {
      setErrorMsg(`Total processed (${ret + lost}) exceeds remaining balance (${balance}).`);
      return;
    }

    onConfirmReturn(activeLog.id, ret, lost, condition, returnDate);
    onClose();
  };

  const borrowerLabel = activeLog
    ? `${activeLog.borrowerName}${activeLog.grade ? ` (${activeLog.grade}${activeLog.stream ? ' ' + activeLog.stream : ''})` : ''}`
    : '';

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title="Process Return"
      description={activeLog ? `Record a return for ${borrowerLabel}` : 'Check in an active textbook / item loan'}
      maxWidth="max-w-md"
      footer={
        <div className="flex justify-end gap-2 w-full">
          <Button variant="ghost" onClick={onClose} className="rounded-xl font-bold">
            Cancel
          </Button>
          <Button
            onClick={handleSubmit}
            disabled={!activeLog}
            data-testid="process-return-confirm"
            className="rounded-xl bg-emerald-600 hover:bg-emerald-500 font-bold px-6 text-white shadow-lg shadow-emerald-100 gap-2 disabled:opacity-50"
          >
            <RotateCcw size={16} /> Confirm Return
          </Button>
        </div>
      }
    >
      <form onSubmit={handleSubmit} className="space-y-4" data-testid="process-return-modal">
        {errorMsg && (
          <div className="p-3 bg-rose-50 border border-rose-100 rounded-2xl flex items-center gap-2 text-rose-600 text-xs font-bold animate-in slide-in-from-top-2">
            <AlertCircle size={16} className="shrink-0" /> {errorMsg}
          </div>
        )}

        {showPicker && (
          <div className="space-y-1.5">
            <Label className="text-xs font-black uppercase text-slate-400 tracking-widest">
              Active Loan
            </Label>
            <select
              value={activeLog?.id || ''}
              onChange={(e) => handleSelectLog(e.target.value)}
              data-testid="process-return-loan-select"
              className="h-12 w-full rounded-xl bg-slate-50 border-none font-bold text-slate-900 px-3 text-xs focus:outline-none focus:ring-2 focus:ring-emerald-500"
            >
              {logs!.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.borrowerName} — {l.bookTitle} ({l.grade || 'Grade'}{l.stream ? ` ${l.stream}` : ''}) · Due {l.dueDate || 'N/A'}
                </option>
              ))}
            </select>
          </div>
        )}

        {activeLog ? (
          <div className="p-4 bg-slate-50 rounded-2xl border border-slate-200/80 space-y-1">
            <p className="text-xs font-black uppercase tracking-widest text-slate-400">Book Title</p>
            <p className="text-sm font-bold text-slate-900">{activeLog.bookTitle}</p>
            <p className="text-xs text-slate-500 font-medium">
              Borrower: <span className="font-bold text-slate-700">{borrowerLabel}</span>
            </p>
            <p className="text-xs text-slate-500 font-medium">
              Due Date: <span className="font-bold text-slate-700">{activeLog.dueDate || 'N/A'}</span>
            </p>
            <p className="text-xs text-slate-500 font-medium">
              Outstanding Balance: <span className="font-bold text-emerald-600">{balance} copy(ies)</span>
            </p>
          </div>
        ) : (
          <div className="p-6 bg-slate-50 rounded-2xl border border-dashed border-slate-200 text-center">
            <p className="text-xs font-bold text-slate-500">No active loans to return right now.</p>
            <p className="text-[11px] text-slate-400 mt-1">Issue a textbook / item first, then process its return here.</p>
          </div>
        )}

        {activeLog && (
          <>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label className="text-xs font-black uppercase text-slate-400 tracking-widest">
                  Return Condition
                </Label>
                <select
                  value={condition}
                  onChange={(e) => handleConditionChange(e.target.value)}
                  data-testid="process-return-condition"
                  className="h-12 w-full rounded-xl bg-slate-50 border-none font-bold text-slate-900 px-3 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500"
                >
                  {RETURN_CONDITIONS.map((c) => (
                    <option key={c} value={c}>{c}</option>
                  ))}
                </select>
              </div>
              <div className="space-y-1.5">
                <Label className="text-xs font-black uppercase text-slate-400 tracking-widest">
                  Return Date
                </Label>
                <Input
                  type="date"
                  value={returnDate}
                  onChange={(e) => { setReturnDate(e.target.value); setErrorMsg(""); }}
                  data-testid="process-return-date"
                  className="h-12 rounded-xl bg-slate-50 border-none font-bold text-slate-900"
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <Label className="text-xs font-black uppercase text-slate-400 tracking-widest">
                Books Returned Today
              </Label>
              <Input
                type="number"
                min={0}
                max={balance}
                value={returnQty}
                onChange={(e) => {
                  setReturnQty(Math.max(0, parseInt(e.target.value) || 0));
                  setErrorMsg("");
                }}
                data-testid="process-return-qty"
                className="h-12 rounded-xl bg-slate-50 border-none font-bold text-slate-900"
              />
            </div>

            <div className="space-y-1.5">
              <Label className="text-xs font-black uppercase text-slate-400 tracking-widest">
                Books Declared Lost / Damaged
              </Label>
              <Input
                type="number"
                min={0}
                max={balance}
                value={lostQty}
                onChange={(e) => {
                  setLostQty(Math.max(0, parseInt(e.target.value) || 0));
                  setErrorMsg("");
                }}
                data-testid="process-return-lost-qty"
                className="h-12 rounded-xl bg-slate-50 border-none font-bold text-slate-900"
              />
            </div>
          </>
        )}
      </form>
    </Modal>
  );
};
