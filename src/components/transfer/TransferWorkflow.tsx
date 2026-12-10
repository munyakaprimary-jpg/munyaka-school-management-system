"use client";

import React, { useState, useEffect, useRef, useCallback } from 'react';
import { resolveLearnerAssessmentNo } from '@/utils/learnerIdentity';
import { capitalizeSentences, capitalizeWords } from '@/utils/capitalize';
import {
  Card, CardContent, CardHeader, CardTitle
} from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import Modal from '@/components/ui/Modal';
import { 
  UserX, 
  Printer, 
  FileText, 
  CheckCircle, 
  AlertTriangle,
  Calendar,
  School,
  CreditCard,
  AlertCircle,
  CheckCircle2,
  XCircle,
  Loader2,
  PenTool,
  Stamp,
  Building2,
  UserCheck,
  Eye,
  EyeOff,
  Lock,
  Download,
  FileCheck,
  Award
} from 'lucide-react';
import { showSuccess, showError, showSuccessWithAction } from '@/utils/toast';
import { StudentTransferInfo, TransferData } from '@/types/transfer';
import { archiveLearner } from '@/services/transferArchiveService';
import { useAuth } from '@/context/AuthContext';
import html2canvas from 'html2canvas';
import { jsPDF } from 'jspdf';
import {
  jsPdfToBlob,
  downloadPdfBlob,
  buildCertificateFilename,
  saveCertificateRef,
  type DownloadPdfResult,
} from '@/utils/pdfDownloader';
import {
  buildOfficialCertificateHtml,
  buildOfficialCertificateBodyHtml,
  buildOfficialCertificateJsPdf,
  type OfficialCertificateData,
} from '@/utils/certificateTemplate';
import {
  saveArchivedLearner,
} from '@/utils/archiveStorage';
import type {
  TransferredLearnerArchive,
} from '@/types/archive';

interface TransferWorkflowProps {
  student: StudentTransferInfo;
  isOpen: boolean;
  onClose: () => void;
  onTransferComplete: (studentId: string, certificateNumber: string) => void;
}

const TransferWorkflow: React.FC<TransferWorkflowProps> = ({
  student,
  isOpen,
  onClose,
  onTransferComplete
}) => {
  const { user } = useAuth();
  const [currentStep, setCurrentStep] = useState<'FORM' | 'CERTIFICATE'>('FORM');
  const [isExecuting, setIsExecuting] = useState(false);
  // Resolve the learner's existing ULI / UPI / NEMIS number for pre-fill.
  // Check the dedicated uliNumber field first, then fall back to nemisUpi / upi.
  // Deliberately NOT `student.assessment`: that legacy field was previously
  // populated with the admission number, which must never leak into ULI or
  // assessment fields.
  const existingUli = String(
    student?.uliNumber ||
    (student as any)?.nemisUpi ||
    (student as any)?.upi ||
    ''
  )
    .trim()
    .toUpperCase();

  const [transferData, setTransferData] = useState<Partial<TransferData> & {
    feesStatus?: string;
    feesBalance?: string;
    textbookStatus?: string;
    textbookDetails?: string;
    propertyNotes?: string;
  }>({
    dateOfExit: new Date().toISOString().split('T')[0],
    destinationSchool: '',
    uliNumber: existingUli,
    reason: '',
    coCurricularActivities: student?.coCurricularActivities || '',
    headteacherRemarks: '',
    feesStatus: student?.feeBalance && student.feeBalance > 0 ? 'Outstanding Balance' : 'Fully Cleared (KES 0 Balance)',
    feesBalance: student?.feeBalance ? `KES ${student.feeBalance.toLocaleString()}` : 'KES 0',
    textbookStatus: 'All Textbooks Returned & Accounted For',
    textbookDetails: 'All Grade CBC textbooks returned in good condition',
    propertyNotes: 'Sports kit returned, desk and locker cleared',
  });
  const [certificateNumber, setCertificateNumber] = useState('');
  const [authError, setAuthError] = useState<string | null>(null);
  const [isGeneratingPdf, setIsGeneratingPdf] = useState(false);
  const [pdfError, setPdfError] = useState<string | null>(null);
  const [isPrinting, setIsPrinting] = useState(false);
  const downloadCallbackRef = useRef<(() => DownloadPdfResult) | null>(null);
  
  const certificateRef = useRef<HTMLDivElement | null>(null);
  const [isCertificateMounted, setIsCertificateMounted] = useState(false);

  // Callback ref to detect when certificate DOM node is mounted
  const certificateRefCallback = useCallback((node: HTMLDivElement | null) => {
    certificateRef.current = node;
    setIsCertificateMounted(!!node);
  }, []);

  // Wait until web fonts and any image assets inside the certificate are fully
  // loaded, then let the browser pump a couple of frames so the html2canvas
  // snapshot captures real painted content instead of a blank canvas.
  const waitForRenderReady = useCallback(async () => {
    try {
      if (document.fonts && document.fonts.ready) {
        await document.fonts.ready;
      }
    } catch {
      /* ignore font API failures */
    }

    // Give layout/paint a moment to complete (covers entrance animations too)
    await new Promise<void>((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
    });
  }, []);

  // Resolve the certificate DOM node via ref, then its id, then class fallback.
  const getCertificateElement = useCallback((): HTMLElement | null => {
    if (certificateRef.current) return certificateRef.current;
    const byId = document.getElementById('certificate-node');
    if (byId) return byId;
    return document.querySelector('.certificate-container') as HTMLElement | null;
  }, []);

  // Render the certificate node into a reliable high-res canvas. Both the PDF
  // download and the print flow use this same image payload so the output is
  // never blank and shows exactly what the user sees on screen.
  const captureCertificateCanvas = useCallback(async (): Promise<HTMLCanvasElement> => {
    const element = getCertificateElement();
    if (!element) {
      throw new Error('Certificate element not found in DOM. Tried ref, ID, and class selectors.');
    }

    // Ensure fonts/assets are fully ready so the captured canvas is not blank.
    await waitForRenderReady();

    return html2canvas(element, {
      useCORS: true,
      scale: 2,
      logging: false,
      backgroundColor: '#ffffff',
      scrollY: 0,
    });
  }, [getCertificateElement, waitForRenderReady]);

  // Generate PDF certificate by rendering the node to a canvas, then placing
  // that image into a standard A4 jsPDF document.
  // On success, the certificate reference (including a data URL) is persisted
  // to localStorage so the profile page can offer a re-download button.
  const generateCertificatePdf = async (): Promise<DownloadPdfResult> => {
    setIsGeneratingPdf(true);
    setPdfError(null);

    try {
      const canvas = await captureCertificateCanvas();
      const imgData = canvas.toDataURL('image/jpeg', 0.95);

      const pdf = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
      const pageWidth = pdf.internal.pageSize.getWidth();
      const pageHeight = pdf.internal.pageSize.getHeight();
      const margin = 10;
      const maxWidth = pageWidth - margin * 2;
      const maxHeight = pageHeight - margin * 2;

      const ratio = Math.min(maxWidth / canvas.width, maxHeight / canvas.height);
      const drawWidth = canvas.width * ratio;
      const drawHeight = canvas.height * ratio;
      const x = (pageWidth - drawWidth) / 2;
      const y = (pageHeight - drawHeight) / 2;

      pdf.addImage(imgData, 'JPEG', x, y, drawWidth, drawHeight);

      const filename = buildCertificateFilename(student?.name, certificateNumber);

      // Trigger immediate auto-download via hidden <a> click
      const blob = jsPdfToBlob(pdf);
      const result = downloadPdfBlob(blob, filename);

      if (!result.success) {
        throw new Error(result.error ?? 'PDF download failed');
      }

      // Persist the certificate reference (including a data URL) to localStorage
      // so the profile page's "Download Clearance Certificate" button can
      // re-generate the PDF on demand without asking for admin credentials again.
      saveCertificateRef(student.id, {
        certificateNumber,
        filename,
        issuedAt: new Date().toISOString(),
        assessmentNumber: resolveLearnerAssessmentNo(student) || assessmentNo || undefined,
        pdfDataUrl: pdf.output('datauristring'),
      });

      // Expose the download closure via the ref so the toast action button can
      // call it directly (avoids prop drilling and stale closures).
      downloadCallbackRef.current = () => {
        const reBlob = jsPdfToBlob(pdf);
        return downloadPdfBlob(reBlob, filename);
      };

      return result;
    } catch (err) {
      console.error('PDF generation error:', err);
      const errorMessage = err instanceof Error ? err.message : 'Failed to generate PDF';
      setPdfError(errorMessage);
      return { success: false, error: errorMessage };
    } finally {
      setIsGeneratingPdf(false);
    }
  };

  // ─── Shared official certificate data ─────────────────────────────────────
  // One data shape feeds the on-screen preview, the print window, the
  // downloaded HTML file, and every jsPDF download — so viewing, printing,
  // or downloading a clearance certificate always produces the exact same
  // official layout (framed border, OFFICIAL LEARNER CLEARANCE & TRANSFER
  // CERTIFICATE, LEARNER BIO-DATA grid, DEPARTMENT CLEARANCE CHECKLIST,
  // ACADEMIC & CONDUCT SUMMARY, AUTHORIZATION & SIGN-OFF).
  const buildCertificateData = (): OfficialCertificateData => ({
    learnerName: student?.name || '',
    admissionNumber:
      (student as any)?.admission_no ||
      (student as any)?.admissionNo ||
      (student as any)?.admNo ||
      '',
    assessmentNumber: resolveLearnerAssessmentNo(student) || assessmentNo || 'Not Assigned',
    uliNumber: transferData.uliNumber || '',
    grade: student?.grade || '',
    stream: student?.stream || '',
    dateOfExit: transferData.dateOfExit || new Date().toISOString(),
    dateOfIssue: new Date().toISOString(),
    destinationSchool: capitalizeWords(transferData.destinationSchool),
    certificateNumber,
    feeBalance: student?.feeBalance ?? 0,
    feesStatus: transferData.feesStatus || '',
    feesBalance: transferData.feesBalance || '',
    textbookStatus: transferData.textbookStatus || '',
    textbookDetails: capitalizeSentences(transferData.textbookDetails),
    propertyNotes: capitalizeSentences(transferData.propertyNotes),
    coCurricularActivities: capitalizeSentences(transferData.coCurricularActivities),
    headteacherRemarks: capitalizeSentences(transferData.headteacherRemarks),
  });

  // ─── Pure jsPDF text-based certificate generator ──────────────────────────
  // Fallback used when the DOM certificate node failed to mount. Delegates to
  // the shared official template so the PDF matches the on-screen preview
  // and print output exactly.
  const generateClearanceCertificatePDF = (): jsPDF => {
    return buildOfficialCertificateJsPdf(buildCertificateData());
  };

  // Auto-generate PDF after certificate mounts - with proper lifecycle handling
  // NOTE: useEffect intentionally removed: PDF generation is now driven explicitly by
  // handleExecuteTransfer once the certificate DOM has been confirmed mounted
  // and the transfer has succeeded. This prevents double-generation and ensures
  // the modal only closes after the download is complete.

  const [assessmentNo, setAssessmentNo] = useState<string>('');

  // Re-resolve on every learner selection / modal open so a previously
  // opened learner's value can never leak into the next transfer. The
  // resolver looks the learner up in the active learners directory by
  // id / admission number and reads the ASSESSMENT/BIRTH CERT NO. column.
  useEffect(() => {
    if (!student) {
      setAssessmentNo('');
      return;
    }
    setAssessmentNo(resolveLearnerAssessmentNo(student));
  }, [student, isOpen]);

  const handleExecuteTransfer = async (e: React.FormEvent) => {
    e.preventDefault();

    const certNum = `TRANS-${new Date().getFullYear()}-${String(Math.floor(Math.random() * 10000)).padStart(4, '0')}`;
    setCertificateNumber(certNum);
    const learnerName = student?.name || '';
    const admissionNo = (student as any)?.admission_no || (student as any)?.admissionNo || (student as any)?.admNo || 'N/A';
    const assessmentNoValue = resolveLearnerAssessmentNo(student) || assessmentNo || 'Not Assigned';
    const grade = student?.grade || 'N/A';
    const stream = student?.stream || 'N/A';
    // Automatic capitalization on save: destination school name gets
    // word capitalization, remarks get sentence capitalization. IDs
    // (admission/ULI/assessment numbers) are never touched.
    const destinationSchool = capitalizeWords(transferData.destinationSchool) || 'N/A';
    const uliNumber = transferData.uliNumber || '—';
    const coCurricular = capitalizeSentences(transferData.coCurricularActivities) || 'N/A';
    const headteacherRemarks = capitalizeSentences(transferData.headteacherRemarks) || 'Cleared from all school departments.';
    const learnerId = student?.id;

    // 1. Build the official certificate HTML from the single shared template
    //    (same layout as the on-screen preview, print window, and PDF).
    const certContent = buildOfficialCertificateHtml({
      learnerName,
      admissionNumber: admissionNo,
      assessmentNumber: assessmentNoValue,
      uliNumber,
      grade,
      stream,
      dateOfExit: transferData.dateOfExit || new Date().toISOString(),
      dateOfIssue: new Date().toISOString(),
      destinationSchool,
      certificateNumber: certNum,
      feeBalance: student?.feeBalance ?? 0,
      feesStatus: transferData.feesStatus || '',
      feesBalance: transferData.feesBalance || '',
      textbookStatus: transferData.textbookStatus || '',
      textbookDetails: transferData.textbookDetails || '',
      propertyNotes: transferData.propertyNotes || '',
      coCurricularActivities: coCurricular,
      headteacherRemarks,
    });

    // 2. Create Blob and trigger immediate download/print
    const blob = new Blob([certContent], { type: 'text/html' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `Clearance_Certificate_${learnerName || 'Student'}.html`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);

    // 3. Update status asynchronously locally
    try {
      if (learnerId) {
        console.log("Learner transferred out:", learnerId);
      }
    } catch (err) {
      console.error("Transfer status update error:", err);
    }

    // Also complete workflow state internally
    if (student) {
      const transferDate = transferData.dateOfExit || new Date().toISOString().split('T')[0];
      const archiveRecord: TransferredLearnerArchive = {
        id: student.id,
        admNo: admissionNo,
        name: student.name,
        grade: student.grade,
        stream: student.stream,
        gender: (student.gender === 'M'
          ? 'Male'
          : student.gender === 'F'
          ? 'Female'
          : 'Other') as 'Male' | 'Female' | 'Other',
        guardian: student.guardian || '',
        phone: student.phone || '',
        email: student.email || '',
        dob: student.dob || '',
        dateOfAdmission: student.dateOfAdmission || '',
        birthCertificateNo: (student as any).birthCertificateNo || '',
        assessmentNumber: assessmentNoValue !== 'Not Assigned' ? assessmentNoValue : '',
        transferDate,
        transferYear: new Date(transferDate).getFullYear(),
        destinationSchool: capitalizeWords(transferData.destinationSchool) || '—',
        uliNumber: transferData.uliNumber || '',
        reason: capitalizeSentences(transferData.reason) || '—',
        reasonNotes: capitalizeSentences(transferData.reason),
        headteacherRemarks: capitalizeSentences(transferData.headteacherRemarks) || '—',
        coCurricularActivities: capitalizeSentences(transferData.coCurricularActivities),
        certificateNumber: certNum,
        feeBalanceAtExit: student.feeBalance ?? 0,
        isFeeCleared: (student.feeBalance ?? 0) <= 0,
        feesStatus: (transferData.feesStatus || 'Fully Cleared') as any,
        feesBalance: transferData.feesBalance || 'KES 0',
        textbookStatus: transferData.textbookStatus || 'Accounted',
        textbookDetails: capitalizeSentences(transferData.textbookDetails),
        propertyNotes: capitalizeSentences(transferData.propertyNotes),
        audit: {
          executedBy: user?.name || user?.email || 'Admin',
          executedAt: new Date().toISOString(),
          authorizedVia: 'admin_password',
        },
      };
      saveArchivedLearner(archiveRecord);

      // Persist the ULI number onto the learner's active roster record in
      // localStorage so Firestore sync payloads (which read from localStorage)
      // carry the ULI forward. The learner is simultaneously marked TRANSFERRED
      // by the onTransferComplete callback in LearnerProfile.
      try {
        const raw = window.localStorage.getItem('school_learners_data');
        if (raw) {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed)) {
            const updated = parsed.map((l: any) => {
              if (l.id === student.id || l.admNo === admissionNo || l.admissionNo === admissionNo) {
                return { ...l, uliNumber: transferData.uliNumber || '' };
              }
              return l;
            });
            window.localStorage.setItem('school_learners_data', JSON.stringify(updated));
            window.dispatchEvent(new Event('learners_data_updated'));
          }
        }
      } catch (err) {
        console.error('[TransferWorkflow] Failed to persist ULI to learner roster:', err);
      }

      onTransferComplete(student.id, certNum);
      setCurrentStep('CERTIFICATE');
    }
  };

  const handlePrintCertificate = async () => {
    if (isPrinting) return;
    setIsPrinting(true);
    try {
      // Print uses the exact same shared official template as the on-screen
      // preview and the PDF download — identical layout, title, and fields.
      const htmlContent = buildOfficialCertificateHtml(buildCertificateData(), {
        autoPrint: true,
      });

      const printWindow = window.open('', '_blank');
      if (!printWindow) {
        throw new Error('Popup blocker prevented the clearance certificate window from opening. Please allow popups for this site or use the Download PDF button.');
      }

      printWindow.document.open();
      printWindow.document.write(htmlContent);
      printWindow.document.close();
    } catch (err) {
      console.error('Print window error:', err);
      showError(err instanceof Error ? err.message : 'Failed to open printable clearance certificate window.');
    } finally {
      setIsPrinting(false);
    }
  };

  const handleDownloadPdf = async () => {
    // Try the download closure first (stored from the most recent generation)
    if (downloadCallbackRef.current) {
      const result = downloadCallbackRef.current();
      if (result.success) {
        showSuccess('Certificate downloaded successfully!');
        return;
      }
      // Fall through to re-generate if the stored closure failed
    }
    // Fall back to regenerating the pure jsPDF document
    try {
      const doc = generateClearanceCertificatePDF();
      const filename = buildCertificateFilename(student?.name, certificateNumber);
      const blob = jsPdfToBlob(doc);
      const result = downloadPdfBlob(blob, filename);
      if (result.success) {
        showSuccess('Certificate downloaded successfully!');
      } else {
        showError(result.error ?? 'Download failed. Please try again.');
      }
    } catch (err) {
      showError(err instanceof Error ? err.message : 'Failed to generate certificate.');
    }
  };

  // Dynamic footer based on current step
  const renderFooter = () => {
    if (currentStep === 'FORM') {
      return (
        <>
          <Button variant="ghost" onClick={onClose} disabled={isExecuting} className="rounded-xl font-bold">
            Cancel
          </Button>
          <Button
            type="submit"
            form="transfer-form"
            disabled={isExecuting}
            className="rounded-xl bg-indigo-600 hover:bg-indigo-700 font-bold px-8 shadow-lg shadow-indigo-100 gap-2 text-white"
          >
            {isExecuting ? <Loader2 className="animate-spin mr-2" size={16} /> : <UserCheck size={16} />}
            {isExecuting ? 'Generating Certificate & Transferring…' : 'Execute Transfer & Generate Clearance Certificate'}
          </Button>
        </>
      );
    } else {
      // Post-execution state: Download PDF, Print, Close
      return (
        <div className="flex items-center justify-between w-full gap-3">
          <Button
            variant="outline"
            onClick={onClose}
            data-html2canvas-ignore="true"
            className="no-print rounded-xl border-slate-200 bg-white font-bold px-6 shadow-sm"
          >
            Close
          </Button>
          <div className="flex items-center gap-3">
            <Button
              onClick={handlePrintCertificate}
              disabled={isPrinting || isGeneratingPdf}
              data-html2canvas-ignore="true"
              className="no-print rounded-xl bg-slate-700 hover:bg-slate-800 font-bold px-6 shadow-md gap-2 text-white"
            >
              {isPrinting ? <Loader2 className="animate-spin mr-2" size={16} /> : <Printer size={16} />}
              Print Certificate
            </Button>
            <Button
              onClick={handleDownloadPdf}
              disabled={isGeneratingPdf}
              data-html2canvas-ignore="true"
              className="no-print rounded-xl bg-indigo-600 hover:bg-indigo-700 font-bold px-6 shadow-lg shadow-indigo-100 gap-2 text-white"
            >
              {isGeneratingPdf ? <Loader2 className="animate-spin mr-2" size={16} /> : <Download size={16} />}
              {isGeneratingPdf ? 'Generating PDF…' : 'Download Clearance PDF'}
            </Button>
          </div>
        </div>
      );
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={currentStep === 'FORM' ? "Student Transfer Workflow" : "Official Clearance Certificate"}
      description={currentStep === 'FORM'
                    ? `Initiate transfer for ${student?.name || 'Unknown'} (${(student as any)?.admission_no || (student as any)?.admissionNumber || (student as any)?.admNo || 'MUN-002-2020'})`
                    : `Official Clearance Certificate for ${student?.name || 'Unknown'}`}
      maxWidth="max-w-3xl"
      footer={renderFooter()}
    >
      {/* Stage 1: Transfer Setup Form */}
      {currentStep === 'FORM' && (
        <form id="transfer-form" onSubmit={handleExecuteTransfer} className="space-y-6 animate-in fade-in">
          {/* Student Info Header */}
          <div className="bg-indigo-50/50 border border-indigo-100 rounded-2xl p-5 flex items-center gap-4">
            <div className="w-16 h-16 bg-indigo-600 rounded-2xl flex items-center justify-center text-white text-2xl font-black shadow-lg">
              {(student?.name || '').split(' ').map(n => n?.[0] || '').join('')}
            </div>
            <div className="flex-1">
              <h3 className="text-xl font-black text-slate-900">{student?.name || 'Unknown'}</h3>
              <div className="flex flex-wrap gap-3 mt-2 text-sm">
                <Badge className="bg-indigo-100 text-indigo-700 font-medium px-3 py-1">
                  <UserCheck size={12} className="mr-1" /> {String(student?.grade || '').startsWith('Grade') ? student.grade : `Grade ${student?.grade}`}
                </Badge>
                <Badge className="bg-slate-100 text-slate-700 font-medium px-3 py-1">
                  {student?.stream} Stream
                </Badge>
                <Badge className="bg-emerald-100 text-emerald-700 font-medium px-3 py-1">
                  {student?.gender === 'M' ? 'Male' : 'Female'}
                </Badge>
                <Badge variant="outline" className="border-indigo-200 bg-indigo-50 text-indigo-700 font-medium">
                  Adm No: {(student as any)?.admission_no || (student as any)?.admissionNo || (student as any)?.admNo || 'N/A'}
                </Badge>
                <Badge variant="outline" className="border-emerald-200 bg-emerald-50 text-emerald-700 font-medium">
                  Assessment No: {assessmentNo || 'Not Assigned'}
                </Badge>
              </div>
            </div>
          </div>

          {/* Transfer Details Form */}
          <div className="space-y-6">
            {/* DESTINATION SCHOOL DETAILS */}
            <div className="space-y-4">
              <h4 className="text-base font-bold text-slate-900 flex items-center gap-2 border-b border-slate-100 pb-2">
                <School size={18} className="text-indigo-600" /> DESTINATION SCHOOL DETAILS
              </h4>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="space-y-2">
                  <Label className="text-xs font-black uppercase text-slate-400 tracking-widest">Date of Exit</Label>
                  <Input
                    type="date"
                    value={transferData.dateOfExit}
                    onChange={(e) => setTransferData({...transferData, dateOfExit: e.target.value})}
                    className="rounded-xl h-12 bg-slate-50 border-none font-bold"
                    required
                  />
                </div>
                
                <div className="space-y-2">
                  <Label className="text-xs font-black uppercase text-slate-400 tracking-widest">Destination School Name</Label>
                  <Input
                    value={transferData.destinationSchool}
                    onChange={(e) => setTransferData({...transferData, destinationSchool: e.target.value})}
                    onBlur={(e) => setTransferData({...transferData, destinationSchool: capitalizeWords(e.target.value)})}
                    placeholder="e.g. St. Mary's Academy, Nairobi"
                    className="rounded-xl h-12 bg-slate-50 border-none font-bold"
                    required
                  />
                </div>
              </div>

              <div className="space-y-2">
                <Label className="text-xs font-black uppercase text-slate-400 tracking-widest">ULI Number</Label>
                <Input
                  value={transferData.uliNumber}
                  onChange={(e) => setTransferData({...transferData, uliNumber: e.target.value.trim().toUpperCase()})}
                  placeholder="Enter ULI / UPI Number..."
                  className="rounded-xl h-12 bg-slate-50 border-none font-bold uppercase"
                />
              </div>
            </div>

            <div className="space-y-2">
              <Label className="text-xs font-black uppercase text-slate-400 tracking-widest">Transfer Reason / Additional Notes</Label>
                <Textarea
                  value={transferData.reason}
                  onChange={(e) => setTransferData({...transferData, reason: e.target.value})}
                  placeholder="Reason for transfer..."
                  className="rounded-xl bg-slate-50 border-none min-h-[60px]"
                  rows={2}
                />
              </div>

            {/* INSTITUTIONAL CLEARANCE CHECKLIST */}
            <div className="space-y-4">
              <h4 className="text-base font-bold text-slate-900 flex items-center gap-2 border-b border-slate-100 pb-2">
                <FileCheck size={18} className="text-indigo-600" /> INSTITUTIONAL CLEARANCE CHECKLIST
              </h4>

              {/* Fees Clearance */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 bg-slate-50/70 p-4 rounded-2xl border border-slate-100">
                <div className="space-y-2">
                  <Label className="text-xs font-black uppercase text-slate-500 tracking-widest">FEES CLEARANCE STATUS</Label>
                  <select
                    value={transferData.feesStatus}
                    onChange={(e) => setTransferData({...transferData, feesStatus: e.target.value})}
                    className="w-full h-12 px-3.5 bg-white border border-slate-200 rounded-xl text-sm font-bold text-slate-700 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                  >
                    <option value="Fully Cleared (KES 0 Balance)">Fully Cleared (KES 0 Balance)</option>
                    <option value="Outstanding Balance">Outstanding Balance</option>
                    <option value="Pending Refund">Pending Refund</option>
                  </select>
                </div>
                <div className="space-y-2">
                  <Label className="text-xs font-black uppercase text-slate-500 tracking-widest">Outstanding Fees Amount</Label>
                  <Input
                    value={transferData.feesBalance}
                    onChange={(e) => setTransferData({...transferData, feesBalance: e.target.value})}
                    placeholder="e.g. KES 1,500 or KES 0"
                    className="rounded-xl h-12 bg-white border border-slate-200 font-bold"
                  />
                </div>
              </div>

              {/* Textbooks Clearance */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 bg-slate-50/70 p-4 rounded-2xl border border-slate-100">
                <div className="space-y-2">
                  <Label className="text-xs font-black uppercase text-slate-500 tracking-widest">TEXTBOOKS & MATERIALS</Label>
                  <select
                    value={transferData.textbookStatus}
                    onChange={(e) => setTransferData({...transferData, textbookStatus: e.target.value})}
                    className="w-full h-12 px-3.5 bg-white border border-slate-200 rounded-xl text-sm font-bold text-slate-700 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                  >
                    <option value="All Textbooks Returned & Accounted For">All Textbooks Returned & Accounted For</option>
                    <option value="Missing / Outstanding Textbooks">Missing / Outstanding Textbooks</option>
                  </select>
                </div>
                <div className="space-y-2">
                  <Label className="text-xs font-black uppercase text-slate-500 tracking-widest">Textbooks Details</Label>
                  <Input
                    value={transferData.textbookDetails}
                    onChange={(e) => setTransferData({...transferData, textbookDetails: e.target.value})}
                    onBlur={(e) => setTransferData({...transferData, textbookDetails: capitalizeSentences(e.target.value)})}
                    placeholder="e.g. All Grade CBC textbooks returned in good condition"
                    className="rounded-xl h-12 bg-white border border-slate-200 font-bold"
                  />
                </div>
              </div>

              {/* Other Property Clearance */}
              <div className="space-y-2 bg-slate-50/70 p-4 rounded-2xl border border-slate-100">
                <Label className="text-xs font-black uppercase text-slate-500 tracking-widest">OTHER SCHOOL PROPERTY & STORES CLEARANCE</Label>
                <Input
                  value={transferData.propertyNotes}
                  onChange={(e) => setTransferData({...transferData, propertyNotes: e.target.value})}
                  onBlur={(e) => setTransferData({...transferData, propertyNotes: capitalizeSentences(e.target.value)})}
                  placeholder="e.g. Sports kit returned, desk and locker cleared"
                  className="rounded-xl h-12 bg-white border border-slate-200 font-bold"
                />
              </div>
            </div>

            {/* ACADEMIC & CO-CURRICULAR */}
            <div className="space-y-4">
              <h4 className="text-base font-bold text-slate-900 flex items-center gap-2 border-b border-slate-100 pb-2">
                <Award size={18} className="text-indigo-600" /> ACADEMIC & CO-CURRICULAR
              </h4>
              
              <div className="space-y-2">
                <Label className="text-xs font-black uppercase text-slate-400 tracking-widest">Co-curricular Activities & Achievements</Label>
                <Textarea
                  value={transferData.coCurricularActivities}
                  onChange={(e) => setTransferData({...transferData, coCurricularActivities: e.target.value})}
                  onBlur={(e) => setTransferData({...transferData, coCurricularActivities: capitalizeSentences(e.target.value)})}
                  placeholder="e.g. Football team captain, Science fair winner..."
                  className="rounded-xl bg-slate-50 border-none min-h-[70px]"
                  rows={2}
                />
              </div>
              
              <div className="space-y-2">
                <Label className="text-xs font-black uppercase text-slate-400 tracking-widest">Headteacher Remarks & Character Reference</Label>
                <Textarea
                  value={transferData.headteacherRemarks}
                  onChange={(e) => setTransferData({...transferData, headteacherRemarks: e.target.value})}
                  onBlur={(e) => setTransferData({...transferData, headteacherRemarks: capitalizeSentences(e.target.value)})}
                  placeholder="General conduct and character reference..."
                  className="rounded-xl bg-slate-50 border-none min-h-[70px]"
                  rows={2}
                />
              </div>
            </div>
          </div>
        </form>
      )}

      {/* Stage 2: Official Clearance Certificate Preview */}
      {currentStep === 'CERTIFICATE' && (
        <div className="animate-in fade-in zoom-in-95 pb-10" style={{ paddingBottom: '40px' }}>
          {/* 
            CRITICAL FIXES:
            1. Explicit ID "certificate-node" for DOM lookup fallback
            2. Callback ref (certificateRefCallback) detects mount timing precisely
            3. Certificate content rendered in a container with proper positioning
            4. The "no-print" class is only a hint for the main app's stylesheet;
               the print/PDF handlers clone this node and strip it before export.
          */}
          <div
            id="certificate-node"
            ref={certificateRefCallback}
            className="certificate-container bg-white rounded-xl shadow-2xl max-w-3xl mx-auto no-print"
            style={{
              // Ensure element is measurable even if parent is hidden.
              // Generous bottom padding keeps the AUTHORIZATION & SIGN-OFF
              // block fully visible — never clipped at the container edge.
              position: 'relative',
              minHeight: '100px',
              paddingBottom: '40px',
              overflow: 'visible',
            }}
          >
            {/* The on-screen preview renders the exact same shared official
                template used for print and PDF download, so what the user
                sees is precisely what gets printed/downloaded. */}
            <div
              dangerouslySetInnerHTML={{
                __html: buildOfficialCertificateBodyHtml(buildCertificateData()),
              }}
            />
          </div>

          {/* PDF Error Alert */}
          {pdfError && (
            <div className="no-print mt-6 p-4 bg-rose-50 border border-rose-200 rounded-xl flex items-start gap-3">
              <AlertCircle className="text-rose-600 shrink-0 mt-0.5" size={20} />
              <div>
                <p className="font-bold text-rose-800">PDF Generation Issue</p>
                <p className="text-sm text-rose-700 mt-1">{pdfError}</p>
                <p className="text-xs text-rose-600 mt-2">Please use the manual Download Certificate (PDF) or Print Certificate buttons above.</p>
              </div>
            </div>
          )}
        </div>
      )}
    </Modal>
  );
};

export default TransferWorkflow;