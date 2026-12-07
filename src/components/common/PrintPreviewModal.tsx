import React, { useState, useRef } from 'react';
import { Printer, Download, X, Eye, FileText, Sliders } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import html2pdf from 'html2pdf.js';

interface PrintPreviewModalProps {
  isOpen: boolean;
  onClose: () => void;
  title: string;
  filename?: string;
  defaultOrientation?: 'landscape' | 'portrait';
  defaultPaperSize?: 'a4' | 'a3' | 'letter';
  children: React.ReactNode;
}

export function PrintPreviewModal({
  isOpen,
  onClose,
  title,
  filename = 'document.pdf',
  defaultOrientation = 'landscape',
  defaultPaperSize = 'a4',
  children
}: PrintPreviewModalProps) {
  const [isGenerating, setIsGenerating] = useState(false);
  const [orientation, setOrientation] = useState<'landscape' | 'portrait'>(defaultOrientation);
  const [paperSize, setPaperSize] = useState<'a4' | 'a3' | 'letter'>(defaultPaperSize);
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
        jsPDF: { unit: 'mm', format: paperSize, orientation: orientation }
      };
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await (html2pdf() as any).set(opt).from(contentRef.current).save();
    } catch (err) {
      console.error('PDF generation error:', err);
      window.print();
    } finally {
      setIsGenerating(false);
    }
  };

  // Dimensions CSS for visual preview simulation
  const getPreviewSizeStyles = () => {
    if (orientation === 'landscape') {
      if (paperSize === 'a3') return { width: '420mm', minHeight: '297mm' };
      if (paperSize === 'letter') return { width: '279.4mm', minHeight: '215.9mm' };
      return { width: '297mm', minHeight: '210mm' }; // A4 Landscape
    } else {
      if (paperSize === 'a3') return { width: '297mm', minHeight: '420mm' };
      if (paperSize === 'letter') return { width: '215.9mm', minHeight: '279.4mm' };
      return { width: '210mm', minHeight: '297mm' }; // A4 Portrait
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-2 sm:p-6 overflow-y-auto print:hidden">
      <Card className="w-full max-w-6xl bg-white border-emerald-200 shadow-2xl rounded-3xl overflow-hidden flex flex-col max-h-[95vh]">
        {/* Header */}
        <div className="px-6 py-4 bg-emerald-900 text-white flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2">
            <Eye className="w-5 h-5 text-emerald-300" />
            <h3 className="font-bold text-lg">{title} - Print & PDF Preview</h3>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-full bg-emerald-800 hover:bg-emerald-700 text-white transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Toolbar with Paper Size & Orientation controls */}
        <div className="px-6 py-3 bg-emerald-50 border-b border-emerald-200 flex flex-wrap items-center justify-between gap-3 shrink-0">
          <div className="flex flex-wrap items-center gap-3">
            <div className="flex items-center gap-1.5">
              <span className="text-xs font-bold text-emerald-900 uppercase">Size:</span>
              <select
                value={paperSize}
                onChange={(e) => setPaperSize(e.target.value as any)}
                className="px-2.5 py-1.5 bg-white border border-emerald-300 rounded-lg text-xs font-semibold text-emerald-900 focus:outline-none focus:ring-2 focus:ring-emerald-500"
              >
                <option value="a4">A4</option>
                <option value="a3">A3</option>
                <option value="letter">Letter</option>
              </select>
            </div>

            <div className="flex items-center gap-1.5">
              <span className="text-xs font-bold text-emerald-900 uppercase">Orientation:</span>
              <select
                value={orientation}
                onChange={(e) => setOrientation(e.target.value as any)}
                className="px-2.5 py-1.5 bg-white border border-emerald-300 rounded-lg text-xs font-semibold text-emerald-900 focus:outline-none focus:ring-2 focus:ring-emerald-500"
              >
                <option value="landscape">Landscape</option>
                <option value="portrait">Portrait</option>
              </select>
            </div>
          </div>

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

        {/* Scrollable Container with fit-to-width scaling */}
        <div className="p-4 sm:p-8 overflow-auto bg-slate-100 flex-1 flex justify-center">
          <div
            ref={contentRef}
            className="bg-white shadow-xl rounded-xl p-6 sm:p-10 border border-slate-200 text-slate-900 print:shadow-none print:border-none max-w-full transition-all"
            style={{
              ...getPreviewSizeStyles(),
              transform: 'scale(1)',
              transformOrigin: 'top center'
            }}
          >
            <style dangerouslySetInnerHTML={{ __html: `
              @media print {
                @page {
                  size: ${paperSize} ${orientation};
                  margin: 10mm;
                }
              }
            ` }} />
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
  defaultOrientation?: 'landscape' | 'portrait';
  defaultPaperSize?: 'a4' | 'a3' | 'letter';
  children: React.ReactNode;
  className?: string;
  variant?: 'outline' | 'default' | 'secondary' | 'ghost' | 'link';
}

export function PrintPreviewButton({
  title = 'Document Preview',
  filename = 'document.pdf',
  previewTitle = 'Print & PDF Preview',
  defaultOrientation = 'landscape',
  defaultPaperSize = 'a4',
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
        defaultOrientation={defaultOrientation}
        defaultPaperSize={defaultPaperSize}
      >
        {children}
      </PrintPreviewModal>
    </>
  );
}
