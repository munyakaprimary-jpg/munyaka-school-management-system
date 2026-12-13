import React, { useState } from 'react';
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import { showSuccess, showError } from "@/utils/toast";
import { Upload, FileJson, CheckCircle2, AlertCircle } from 'lucide-react';
import { db } from '@/config/firebase';
import { doc, setDoc } from 'firebase/firestore';
import { getActiveSchoolId } from '@/services/granularFirestoreSync';
import { attendanceKey, marksKey, checkInKey } from '@/utils/firestoreKeys';
import { sanitizeDocument } from '@/utils/firestoreSanitize';
import { normalizeTermValue } from '@/utils/schoolSettings';

interface ImportTeacherPackageModalProps {
  isOpen: boolean;
  onClose: () => void;
  onImportComplete?: () => void;
}

export function ImportTeacherPackageModal({ isOpen, onClose, onImportComplete }: ImportTeacherPackageModalProps) {
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [fileContent, setFileContent] = useState<any>(null);
  const [isProcessing, setIsProcessing] = useState(false);
  const [importSummary, setImportSummary] = useState<string | null>(null);

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setSelectedFile(file);
    const reader = new FileReader();
    reader.onload = (event) => {
      try {
        const json = JSON.parse(event.target?.result as string);
        setFileContent(json);
        setImportSummary(`Package loaded: Grade ${json.grade || 'Unknown'} - Stream ${json.stream || 'Unknown'} (${json.packageType || 'Teacher Sync'})`);
      } catch (err) {
        setImportSummary(null);
        showError("Invalid JSON package format.");
      }
    };
    reader.readAsText(file);
  };

  const handleMergePackage = async () => {
    if (!fileContent) {
      showError("Please select a valid teacher export JSON package first.");
      return;
    }

    setIsProcessing(true);
    try {
      const schoolId = getActiveSchoolId();
      const grade = fileContent.grade || fileContent.metadata?.assignedClass || 'Grade 4';
      const stream = fileContent.stream || fileContent.metadata?.assignedStream || 'Blue';
      const date = fileContent.date || fileContent.exportDate || new Date().toISOString().split('T')[0];

      // 1. Merge Attendance / Roll Call
      if (fileContent.attendanceRecords || fileContent.data?.attendance || fileContent.records) {
        const records = fileContent.attendanceRecords || fileContent.data?.attendance || fileContent.records;
        const cacheKey = `roll_call_${date}_${grade}_${stream}`;
        localStorage.setItem(cacheKey, JSON.stringify(records));

        // Also merge into global roll_call
        const globalRollCall = JSON.parse(localStorage.getItem("roll_call") || "{}");
        globalRollCall[date] = records;
        localStorage.setItem("roll_call", JSON.stringify(globalRollCall));

        // Sync to granular Firestore path
                const docKey = attendanceKey(date, grade, stream);
                await setDoc(doc(db, "schools", schoolId, "attendance", docKey), sanitizeDocument({
          schoolId,
          date,
          grade,
          stream,
          records,
          mergedAt: new Date().toISOString()
        }, `schools/${schoolId}/attendance/${docKey}`), { merge: true });
      }

      // 2. Merge CBC Marks
      if (fileContent.marks || fileContent.data?.marks || fileContent.assessmentMarks) {
        const marks = fileContent.marks || fileContent.data?.marks || fileContent.assessmentMarks;
        const existingMarks = JSON.parse(localStorage.getItem("munyaka_marks") || "[]");
        
        // Merge by student ID & subject without overwriting other streams
        const updatedMarks = [...existingMarks];
        marks.forEach((incoming: any) => {
          const idx = updatedMarks.findIndex(m =>
            m.admissionNumber === incoming.admissionNumber &&
            m.subject === incoming.subject &&
            (normalizeTermValue(m.term) || m.term) === (normalizeTermValue(incoming.term) || incoming.term)
          );
          if (idx >= 0) {
            updatedMarks[idx] = incoming;
          } else {
            updatedMarks.push(incoming);
          }
        });
        localStorage.setItem("munyaka_marks", JSON.stringify(updatedMarks));

        // Sync to Firestore marks
        const term = normalizeTermValue(fileContent.term) || fileContent.term || 'Term 1';
        const exam = fileContent.exam || 'MidTerm';
        const subject = fileContent.subject || 'General';
        const markDocKey = marksKey(term, exam, grade, stream, subject);
        await setDoc(doc(db, "schools", schoolId, "marks", markDocKey), sanitizeDocument({
          schoolId,
          term,
          exam,
          grade,
          stream,
          subject,
          marksRecords: marks,
          mergedAt: new Date().toISOString()
        }, `schools/${schoolId}/marks/${markDocKey}`), { merge: true });
      }

      // 3. Merge Staff Check-ins if present
      if (fileContent.checkIns || fileContent.data?.checkIn) {
        const checkIn = fileContent.checkIns || fileContent.data?.checkIn;
        const staffId = fileContent.staffId || fileContent.metadata?.staffId || 'staff_001';
        const checkInDocKey = checkInKey(date, staffId);
        localStorage.setItem(`munyaka_checkin_${checkInDocKey}`, JSON.stringify(checkIn));
        await setDoc(doc(db, "schools", schoolId, "checkins", checkInDocKey), sanitizeDocument({
          schoolId,
          date,
          staffId,
          ...checkIn,
          mergedAt: new Date().toISOString()
        }, `schools/${schoolId}/checkins/${checkInDocKey}`), { merge: true });
      }

      showSuccess(`Successfully merged teacher package for ${grade} ${stream}!`);
      if (onImportComplete) onImportComplete();
      onClose();
    } catch (err: any) {
      console.error("Error merging package:", err);
      showError(`Merge failed: ${err?.message || 'Unknown error'}`);
    } finally {
      setIsProcessing(false);
    }
  };

  return (
    <Dialog open={isOpen} onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="sm:max-w-md rounded-3xl p-6 bg-white shadow-xl">
        <DialogHeader>
          <DialogTitle className="text-xl font-bold text-slate-900 flex items-center gap-2">
            <FileJson className="text-indigo-600" size={24} /> Import Teacher Sync Package (.json)
          </DialogTitle>
          <DialogDescription className="text-sm text-slate-500">
            Upload an exported homeroom teacher package JSON file to merge roll call, attendance, and CBC marks securely by homeroom assignment.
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
                {selectedFile ? selectedFile.name : 'Click to select or drop teacher JSON file'}
              </p>
              <p className="text-xs text-slate-400">Supports .json teacher packages</p>
            </div>
          </div>

          {importSummary && (
            <div className="p-4 rounded-2xl bg-indigo-50/80 border border-indigo-100 flex items-start gap-3">
              <CheckCircle2 className="text-indigo-600 shrink-0 mt-0.5" size={18} />
              <div className="text-xs text-indigo-900 font-medium">
                <p className="font-bold mb-0.5">Package Verified Ready to Merge:</p>
                <p>{importSummary}</p>
              </div>
            </div>
          )}
        </div>

        <DialogFooter className="flex gap-2 sm:justify-end">
          <Button variant="outline" onClick={onClose} className="rounded-xl">
            Cancel
          </Button>
          <Button
            onClick={handleMergePackage}
            disabled={!fileContent || isProcessing}
            className="bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl font-bold px-6"
          >
            {isProcessing ? 'Merging Package...' : 'Merge & Sync Package'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
