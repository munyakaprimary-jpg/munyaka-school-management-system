import React, { useState, useRef } from 'react';
import { Printer, Download, X, Eye, FileText } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import html2pdf from 'html2pdf.js';

interface PrintPreviewModalProps {
  isOpen: boolean;
  onClose: () => void;
  title: string;
  filename?: string;
  children: React.ReactNode;
}

export function PrintPreviewModal({
  isOpen,
  onClose,
  title,
  filename = 'document.pdf',
  children
}: PrintPreviewModalProps) {
  const [isGenerating, setIsGenerating] = useState(false);
  const contentRef = useRef<HTMLDivElement>(null);

  if (!isOpen) return null;

  const handlePrintNow = () => {
    window.print();
  };

  const handleSavePdf = async () => {
    if (!contentRef.current) return;
    try {
      setIsGenerating(true);
      const opt = {
        margin: 10,
        filename: filename,
        image: { type: 'jpeg', quality: 0.98 },
        html2canvas: { scale: 2, useCORS: true, letterRendering: true },
        jsPDF: { unit: 'mm', format: 'a4', orientation: 'portrait' }
      };
      await html2pdf().from(contentRef.current).set(opt).save();
    } catch (err) {
      console.error('PDF generation error:', err);
      window.print();
    } finally {
      setIsGenerating(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-2 sm:p-6 overflow-y-auto print:hidden">
      <Card className="w-full max-w-4xl bg-white border-emerald-200 shadow-2xl rounded-3xl overflow-hidden flex flex-col max-h-[95vh]">
        {/* Header */}
        <div className="px-6 py-4 bg-emerald-900 text-white flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2">
            <Eye className="w-5 h-5 text-emerald-300" />
            <h3 className="font-bold text-lg">{title} - A4 Print & PDF Preview</h3>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-full bg-emerald-800 hover:bg-emerald-700 text-white transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Toolbar */}
        <div className="px-6 py-3 bg-emerald-50 border-b border-emerald-200 flex flex-wrap items-center justify-between gap-3 shrink-0">
          <span className="text-xs font-semibold text-emerald-800">
            Previewing A4 page layout for Electron / Mobile / Browser export
          </span>
          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              onClick={handlePrintNow}
              className="gap-2 border-emerald-300 text-emerald-900 hover:bg-emerald-100 font-semibold"
            >
              <Printer className="w-4 h-4" />
              Print Now
            </Button>
            <Button
              onClick={handleSavePdf}
              disabled={isGenerating}
              className="gap-2 bg-emerald-700 hover:bg-emerald-800 text-white font-bold shadow-sm"
            >
              <Download className="w-4 h-4" />
              {isGenerating ? 'Generating PDF...' : 'Save as PDF'}
            </Button>
          </div>
        </div>

        {/* A4 Scrollable Container */}
        <div className="p-4 sm:p-8 overflow-y-auto bg-slate-100 flex-1 flex justify-center">
          <div
            ref={contentRef}
            className="w-full max-w-[210min] bg-white shadow-xl rounded-xl p-6 sm:p-10 border border-slate-200 text-slate-900 print:shadow-none print:border-none"
            style={{ minHeight: '297mm' }}
          >
            {children}
          </div>
        </div>
      </Card>
    </div>
  );
}

interface PrintPreviewButtonProps {
  title?: string;
  filename?: string;
  previewTitle?: string;
  children: React.ReactNode;
  className?: string;
  variant?: 'outline' | 'default' | 'secondary' | 'ghost' | 'link';
}

export function PrintPreviewButton({
  title = 'Document Preview',
  filename = 'document.pdf',
  previewTitle = 'Print & PDF Preview',
  children,
  className = '',
  variant = 'outline'
}: PrintPreviewButtonProps) {
  const [isOpen, setIsOpen] = useState(false);

  return (
    <>
      <Button
        variant={variant}
        onClick={() => setIsOpen(true)}
        className={`gap-2 ${className}`}
      >
        <FileText className="w-4 h-4" />
        {title}
      </Button>

      <PrintPreviewModal
        isOpen={isOpen}
        onClose={() => setIsOpen(false)}
        title={previewTitle}
        filename={filename}
      >
        {children}
      </PrintPreviewModal>
    </>
  );
}
