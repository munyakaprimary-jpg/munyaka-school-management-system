import React, { useState } from 'react';
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import { showSuccess, showError } from "@/utils/toast";
import { Upload, FileJson, CheckCircle2, AlertCircle, ShieldCheck, GraduationCap, Users } from 'lucide-react';
import { validateTeacherPackage, mergeTeacherPackage, TeacherExportPackage } from '@/utils/mergeTeacherPackage';

interface TeacherPackageImportModalProps {
  isOpen: boolean;
  onClose: () => void;
  onImportComplete?: () => void;
}

export function TeacherPackageImportModal({ isOpen, onClose, onImportComplete }: TeacherPackageImportModalProps) {
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [parsedPackage, setParsedPackage] = useState<TeacherExportPackage | null>(null);
  const [packageSummary, setPackageSummary] = useState<any | null>(null);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [isProcessing, setIsProcessing] = useState(false);

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setSelectedFile(file);
    setValidationError(null);
    setParsedPackage(null);
    setPackageSummary(null);

    const reader = new FileReader();
    reader.onload = (event) => {
      try {
        const json = JSON.parse(event.target?.result as string);
        const check = validateTeacherPackage(json);
        if (!check.valid) {
          setValidationError(check.error || "Invalid teacher package structure.");
        } else {
          setParsedPackage(json);
          setPackageSummary(check.summary);
        }
      } catch (err) {
        setValidationError("Failed to parse JSON file. Ensure it is a valid teacher export package.");
      }
    };
    reader.readAsText(file);
  };

  const handleMerge = async () => {
    if (!parsedPackage) return;

    setIsProcessing(true);
    try {
      const result = await mergeTeacherPackage(parsedPackage);
      showSuccess(result.message);
      if (onImportComplete) onImportComplete();
      onClose();
    } catch (err: any) {
      console.error("Merge error:", err);
      showError(`Merge failed: ${err?.message || 'Unknown error'}`);
    } finally {
      setIsProcessing(false);
    }
  };

  return (
    <Dialog open={isOpen} onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="sm:max-w-lg rounded-3xl p-6 bg-white shadow-xl">
        <DialogHeader>
          <DialogTitle className="text-xl font-bold text-slate-900 flex items-center gap-2">
            <FileJson className="text-indigo-600" size={24} /> Import Teacher Sync Package (.json)
          </DialogTitle>
          <DialogDescription className="text-sm text-slate-500">
            Securely merge class attendance, roll call, and CBC exam marks exported by homeroom teachers without overwriting other classes.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 py-4">
          <div className="border-2 border-dashed border-slate-200 rounded-2xl p-6 text-center hover:bg-slate-50/50 transition-colors cursor-pointer relative">
            <input
              type="file"
              accept=".json"
              onChange={handleFileChange}
              className="absolute inset-0 opacity-0 cursor-pointer w-full h-full"
            />
            <div className="flex flex-col items-center justify-center space-y-2">
              <div className="w-12 h-12 rounded-full bg-indigo-50 text-indigo-600 flex items-center justify-center">
                <Upload size={22} />
              </div>
              <p className="text-sm font-semibold text-slate-700">
                {selectedFile ? selectedFile.name : 'Click to select or drag & drop teacher package (.json)'}
              </p>
              <p className="text-xs text-slate-400">Strict homeroom boundary validation enabled</p>
            </div>
          </div>

          {validationError && (
            <div className="p-4 rounded-2xl bg-red-50 border border-red-200 flex items-start gap-3 text-red-800 text-xs">
              <AlertCircle size={18} className="shrink-0 mt-0.5 text-red-600" />
              <div>
                <p className="font-bold">Validation Error:</p>
                <p>{validationError}</p>
              </div>
            </div>
          )}

          {packageSummary && (
            <div className="p-5 rounded-2xl bg-slate-50 border border-slate-200 space-y-3">
              <div className="flex items-center justify-between pb-2 border-b border-slate-200">
                <span className="text-xs font-bold uppercase tracking-wider text-slate-500 flex items-center gap-1.5">
                  <ShieldCheck size={14} className="text-emerald-600" /> Pre-Merge Package Summary
                </span>
                <span className="text-xs font-mono text-slate-400">ID: {packageSummary.staffId}</span>
              </div>

              <div className="grid grid-cols-2 gap-3 text-xs">
                <div>
                  <span className="text-slate-400 block font-medium">Teacher Name</span>
                  <strong className="text-slate-900 text-sm">{packageSummary.teacherName}</strong>
                </div>
                <div>
                  <span className="text-slate-400 block font-medium">Homeroom Class</span>
                  <span className="inline-flex items-center gap-1 font-bold text-indigo-700 bg-indigo-50 px-2.5 py-0.5 rounded-full mt-0.5">
                    <GraduationCap size={12} /> {packageSummary.grade} {packageSummary.stream}
                  </span>
                </div>
              </div>

              <div className="pt-2 border-t border-slate-200 flex items-center justify-between text-xs font-medium text-slate-700">
                <span>Roll Call Records: <strong className="text-indigo-600">{packageSummary.attendanceCount}</strong></span>
                <span>CBC Exam Marks: <strong className="text-emerald-600">{packageSummary.marksCount}</strong></span>
                <span>Check-ins: <strong className="text-amber-600">{packageSummary.checkInsCount}</strong></span>
              </div>
            </div>
          )}
        </div>

        <DialogFooter className="flex gap-2 sm:justify-end">
          <Button variant="outline" onClick={onClose} className="rounded-xl">
            Cancel
          </Button>
          <Button
            onClick={handleMerge}
            disabled={!parsedPackage || isProcessing}
            className="bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl font-bold px-6"
          >
            {isProcessing ? 'Merging & Syncing...' : 'Merge Homeroom Package'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
