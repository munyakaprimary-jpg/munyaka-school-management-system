/**
 * PDF download helper for the student transfer flow.
 *
 * The TransferWorkflow component renders a printable certificate DOM node
 * and converts it to a high-resolution PDF via html2canvas + jsPDF. Once
 * the transfer API confirms success, this helper:
 *
 *   1. Converts the jsPDF instance to a Blob (so it works the same way on
 *      web and on Capacitor/native shells).
 *   2. Creates an Object URL.
 *   3. Injects a hidden <a download> link and triggers a click.
 *   4. Revokes the URL after the browser has had time to start the
 *      download.
 *
 * If the browser blocks the automatic download (e.g. pop-up blockers), the
 * caller can re-trigger it via the success toast action button or via the
 * stored "Download Clearance Certificate" button on the student profile.
 */

import { jsPDF } from 'jspdf';

export interface DownloadPdfOptions {
  /** The jsPDF instance containing the rendered certificate. */
  pdf: jsPDF;
  /** Filename used for the download (e.g. "Clearance_TRF-2026-6479.pdf"). */
  filename: string;
}

export interface DownloadPdfResult {
  success: boolean;
  /** A blob URL that the caller can re-use if the auto-download was blocked. */
  objectUrl?: string;
  /** The raw Blob, kept so callers can re-download later. */
  blob?: Blob;
  error?: string;
}

/**
 * Convert a jsPDF document to a Blob using the correct MIME type.
 * Centralised so the web and native paths stay in sync.
 */
export function jsPdfToBlob(pdf: jsPDF): Blob {
  const arrayBuffer = pdf.output('arraybuffer');
  return new Blob([arrayBuffer], { type: 'application/pdf' });
}

/**
 * Trigger a browser download for a PDF blob. Returns the object URL so the
 * caller can stash it on a student record for re-downloads.
 */
export function downloadPdfBlob(blob: Blob, filename: string): DownloadPdfResult {
  try {
    // Defensive: re-wrap to make sure the MIME type is application/pdf
    const pdfBlob =
      blob.type === 'application/pdf'
        ? blob
        : new Blob([blob], { type: 'application/pdf' });

    const objectUrl = URL.createObjectURL(pdfBlob);
    const link = document.createElement('a');
    link.href = objectUrl;
    link.download = filename;
    link.rel = 'noopener';
    link.style.display = 'none';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);

    // Defer revoke so the browser has time to start the download stream.
    setTimeout(() => URL.revokeObjectURL(objectUrl), 2000);

    return { success: true, objectUrl, blob: pdfBlob };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unknown PDF download error';
    console.error('[pdfDownloader] downloadPdfBlob failed:', err);
    return { success: false, error: message };
  }
}

/**
 * High-level helper: convert a jsPDF instance to a blob, then download it.
 */
export function downloadJsPdf(pdf: jsPDF, filename: string): DownloadPdfResult {
  const blob = jsPdfToBlob(pdf);
  return downloadPdfBlob(blob, filename);
}

/**
 * Stash a clearance certificate reference on a student record so the
 * "Download Clearance Certificate" button on the profile page can
 * re-generate the PDF on demand. The reference contains everything needed
 * to rebuild the PDF without re-prompting the user.
 */
export interface ClearanceCertificateRef {
  certificateNumber: string;
  filename: string;
  /** ISO timestamp when the certificate was generated. */
  issuedAt: string;
  /** Resolved ASSESSMENT/BIRTH CERT NO. stamped onto the certificate at issue time. */
  assessmentNumber?: string;
  /**
   * A base64-encoded copy of the PDF (data URL). Used as a fallback when
   * the original object URL has been revoked. The original PDF data is
   * also kept in localStorage so a re-download is always possible.
   */
  pdfDataUrl?: string;
}

const CERT_STORAGE_KEY = 'munyaka_clearance_certificates';

type CertLedger = Record<string, ClearanceCertificateRef>;

/**
 * Read the certificate ledger from localStorage. Returns an empty object if
 * nothing is stored yet.
 */
export function readCertLedger(): CertLedger {
  try {
    const raw = localStorage.getItem(CERT_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return (parsed && typeof parsed === 'object') ? (parsed as CertLedger) : {};
  } catch {
    return {};
  }
}

function writeCertLedger(ledger: CertLedger): void {
  try {
    localStorage.setItem(CERT_STORAGE_KEY, JSON.stringify(ledger));
  } catch (err) {
    // localStorage may be full or unavailable (e.g. SSR or private mode).
    // We log but don't throw — the transfer itself has already succeeded.
    console.warn('[pdfDownloader] Could not persist certificate ledger:', err);
  }
}

/**
 * Persist a certificate reference for a specific student so the profile
 * page can offer a re-download button later.
 */
export function saveCertificateRef(
  studentId: string,
  ref: ClearanceCertificateRef
): void {
  const ledger = readCertLedger();
  ledger[studentId] = ref;
  writeCertLedger(ledger);
}

/**
 * Look up a stored certificate reference for a student, if one exists.
 */
export function getCertificateRef(
  studentId: string
): ClearanceCertificateRef | null {
  const ledger = readCertLedger();
  return ledger[studentId] ?? null;
}

/**
 * Re-download a previously-issued certificate from its persisted data URL.
 * Used by the "Download Clearance Certificate" button on the student
 * profile.
 */
export function redownloadCertificate(
  studentId: string,
  studentName?: string
): DownloadPdfResult {
  const ref = getCertificateRef(studentId);
  if (!ref) {
    return { success: false, error: 'No certificate on file for this student.' };
  }

  // Prefer the persisted data URL — this works even if the original
  // Object URL was revoked.
  if (ref.pdfDataUrl) {
    try {
      const byteString = atob(ref.pdfDataUrl.split(',')[1] ?? '');
      const mimeString = ref.pdfDataUrl.split(',')[0]?.split(':')[1]?.split(';')[0] ?? 'application/pdf';
      const buffer = new ArrayBuffer(byteString.length);
      const uint8 = new Uint8Array(buffer);
      for (let i = 0; i < byteString.length; i++) {
        uint8[i] = byteString.charCodeAt(i);
      }
      const blob = new Blob([buffer], { type: mimeString });
      const filename = ref.filename || buildCertificateFilename(studentName, ref.certificateNumber);
      return downloadPdfBlob(blob, filename);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Could not decode stored PDF.';
      return { success: false, error: message };
    }
  }

  return { success: false, error: 'Certificate is on file but its PDF payload is no longer available.' };
}

/**
 * Minimal shape of a transferred-learner archive record needed to rebuild
 * a clearance certificate on demand. Mirrors `TransferredLearnerArchive`
 * (src/types/archive.ts) but kept structural so this module stays free of
 * page-level imports.
 */
export interface ArchiveCertificateSource {
  id: string;
  name?: string;
  admNo?: string;
  grade?: string;
  stream?: string;
  gender?: string;
  dob?: string;
  birthCertificateNo?: string;
  assessmentNumber?: string;
  dateOfAdmission?: string;
  transferDate?: string;
  destinationSchool?: string;
  uliNumber?: string;
  reason?: string;
  reasonNotes?: string;
  headteacherRemarks?: string;
  coCurricularActivities?: string;
  certificateNumber?: string;
  feeBalanceAtExit?: number;
  isFeeCleared?: boolean;
  feesStatus?: string;
  feesBalance?: string;
  textbookStatus?: string;
  textbookDetails?: string;
  propertyNotes?: string;
  audit?: {
    executedBy?: string;
    executedAt?: string;
    authorizedVia?: string;
    notes?: string;
  };
}

function formatCertDate(iso: string | undefined | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
}

function certText(value: unknown, fallback = '—'): string {
  if (value === null || value === undefined) return fallback;
  const s = String(value).trim();
  if (s === '' || s === '[object Object]' || s === 'undefined' || s === 'null' || s === 'NaN') {
    return fallback;
  }
  return s;
}

/**
 * Build a clearance & transfer certificate PDF from a transferred-learner
 * archive record. This mirrors the layout produced by
 * `TransferWorkflow.generateClearanceCertificatePDF()` at transfer time,
 * but is driven entirely by the stored archive snapshot — so a
 * certificate can always be re-issued on demand even when no PDF payload
 * was persisted (imports, cloud pulls, older transfers).
 */
export function generateClearanceCertificateFromArchive(
  record: ArchiveCertificateSource,
): jsPDF {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const margin = 18;
  const contentWidth = pageWidth - margin * 2;
  let y = margin;

  const drawLine = (yPos: number, thickness = 0.3) => {
    doc.setDrawColor(180, 180, 180);
    doc.setLineWidth(thickness);
    doc.line(margin, yPos, pageWidth - margin, yPos);
  };

  const addWrappedText = (
    text: string,
    x: number,
    fontSize: number,
    fontStyle: 'normal' | 'bold' = 'normal',
    color = [40, 40, 40] as [number, number, number],
    lineHeight = 6,
  ) => {
    doc.setFontSize(fontSize);
    doc.setFont('helvetica', fontStyle);
    doc.setTextColor(...color);
    const lines = doc.splitTextToSize(text, contentWidth);
    lines.forEach((line: string) => {
      if (y + lineHeight > pageHeight - margin) {
        doc.addPage();
        y = margin;
      }
      doc.text(line, x, y + fontSize * 0.35);
      y += lineHeight;
    });
  };

  const addCenteredText = (
    text: string,
    fontSize: number,
    fontStyle: 'normal' | 'bold' | 'italic' = 'bold',
    color = [30, 30, 30] as [number, number, number],
    yOffset = 0,
  ) => {
    doc.setFontSize(fontSize);
    doc.setFont('helvetica', fontStyle);
    doc.setTextColor(...color);
    const x = pageWidth / 2;
    doc.text(text, x, y + yOffset, { align: 'center' });
  };

  // ── 1. SCHOOL INSTITUTIONAL HEADER ──────────────────────────────────────
  let schoolProfile: Record<string, any> = {};
  try {
    schoolProfile = JSON.parse(localStorage.getItem('school_profile') || '{}');
  } catch {
    schoolProfile = {};
  }
  const schoolName = certText(schoolProfile.school_name, 'Munyaka Primary and Junior School');
  const postalAddress = certText(schoolProfile.postal_address, 'P.O. Box 5239-30100, Eldoret');
  const phone = certText(schoolProfile.phone || schoolProfile.phone_contact, '+254 738873359');
  const email = certText(schoolProfile.email, 'munyakaprimary@gmail.com/munyakajss@gmail.com');

  doc.setFillColor(99, 102, 241);
  doc.circle(pageWidth / 2, y + 10, 10, 'F');
  doc.setTextColor(255, 255, 255);
  doc.setFontSize(14);
  doc.setFont('helvetica', 'bold');
  doc.text('M', pageWidth / 2, y + 13.5, { align: 'center' });

  y += 24;
  addCenteredText(schoolName, 16, 'bold', [20, 20, 60]);
  y += 7;
  addCenteredText(`${postalAddress} \u2502 Phone:${phone}`, 8, 'normal', [100, 100, 120], 0);
  y += 4;
  addCenteredText(`Email: ${email}`, 8, 'normal', [100, 100, 120], 0);
  y += 4;
  addCenteredText('"Knowledge is Power"', 9, 'italic', [100, 100, 140], 0);
  y += 6;
  drawLine(y, 1);
  y += 8;

  // ── 2. CERTIFICATE TITLE ────────────────────────────────────────────────
  const certificateNumber = certText(record.certificateNumber, '—');
  addCenteredText('OFFICIAL STUDENT CLEARANCE & TRANSFER CERTIFICATE', 13, 'bold', [99, 102, 241], 0);
  y += 6;
  addCenteredText(
    `Certificate No: ${certificateNumber}  |  Date Issued: ${formatCertDate(new Date().toISOString())}`,
    9, 'normal', [80, 80, 80], 0,
  );
  y += 10;
  drawLine(y, 0.5);
  y += 10;

  // ── 3. STUDENT PARTICULARS ──────────────────────────────────────────────
  addCenteredText('STUDENT PARTICULARS', 11, 'bold', [40, 40, 40], 0);
  y += 8;

  const genderRaw = certText(record.gender, '');
  const gender =
    genderRaw === 'M' ? 'Male' : genderRaw === 'F' ? 'Female' : certText(record.gender, '—');
  const gradeLabel = record.grade
    ? `Grade ${String(record.grade).replace(/^grade\s*/i, '').trim() || record.grade}`
    : '—';

  const studentDetails: [string, string][] = [
    ['Student Full Name:', certText(record.name)],
    ['Admission Number:', certText(record.admNo)],
    ['Assessment Number:', certText(record.assessmentNumber || record.birthCertificateNo, 'Not Assigned')],
    ['ULI Number:', certText(record.uliNumber)],
    ['Gender:', gender],
    ['Date of Birth:', formatCertDate(record.dob)],
    ['Date of Admission:', formatCertDate(record.dateOfAdmission)],
    ['Grade / Class at Exit:', `${gradeLabel}, ${certText(record.stream)} Stream`],
  ];

  studentDetails.forEach(([label, value]) => {
    doc.setFontSize(10);
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(80, 80, 80);
    doc.text(label, margin, y + 5);
    doc.setFont('helvetica', 'normal');
    doc.setTextColor(30, 30, 30);
    const wrapped = doc.splitTextToSize(value, contentWidth - 60);
    wrapped.forEach((line: string, i: number) => {
      doc.text(line, margin + 60, y + 5 + i * 5);
    });
    y += 6 + Math.max(0, wrapped.length - 1) * 5;
  });

  y += 4;
  drawLine(y, 0.3);
  y += 10;

  // ── 4. TRANSFER & CLEARANCE RECORD ──────────────────────────────────────
  addCenteredText('CLEARANCE & TRANSFER RECORD', 11, 'bold', [40, 40, 40], 0);
  y += 8;

  const feesLine =
    record.feesStatus ||
    (record.isFeeCleared
      ? 'Fully Cleared'
      : record.feeBalanceAtExit && record.feeBalanceAtExit > 0
        ? `Balance Outstanding: KES ${record.feeBalanceAtExit.toLocaleString('en-KE')}`
        : 'Fully Cleared');
  const feesBalanceLine = record.feesBalance || 'KES 0';

  const clearanceItems: [string, string][] = [
    ['DESTINATION SCHOOL:', certText(record.destinationSchool, 'Not specified')],
    ['TRANSFER DATE:', formatCertDate(record.transferDate)],
    ['REASON FOR TRANSFER:', certText(record.reason, '—')],
    ['1. FEES DEPARTMENT:', `${feesLine} (Balance: ${feesBalanceLine})`],
    ['2. TEXTBOOKS & LIBRARY:', `${certText(record.textbookStatus, 'Accounted')} — ${certText(record.textbookDetails)}`],
    ['3. STORES & PROPERTY:', certText(record.propertyNotes, 'All items returned and cleared')],
  ];

  clearanceItems.forEach(([label, value]) => {
    doc.setFontSize(9.5);
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(80, 80, 80);
    doc.text(label, margin, y + 5);
    doc.setFont('helvetica', 'normal');
    doc.setTextColor(30, 30, 30);
    const wrapped = doc.splitTextToSize(value, contentWidth - 65);
    wrapped.forEach((line: string, i: number) => {
      doc.text(line, margin + 65, y + 5 + i * 5);
    });
    y += 6 + Math.max(0, wrapped.length - 1) * 5;
  });

  if (record.reasonNotes) {
    y += 2;
    doc.setFontSize(9.5);
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(80, 80, 80);
    doc.text('Reason Notes:', margin, y + 5);
    y += 6;
    addWrappedText(certText(record.reasonNotes), margin, 9, 'normal', [50, 50, 50], 5);
  }

  y += 4;
  drawLine(y, 0.3);
  y += 10;

  // ── 5. CO-CURRICULAR & REMARKS ──────────────────────────────────────────
  addCenteredText('CO-CURRICULAR & HEADTEACHER REMARKS', 11, 'bold', [40, 40, 40], 0);
  y += 8;

  doc.setFontSize(9.5);
  doc.setFont('helvetica', 'bold');
  doc.setTextColor(80, 80, 80);
  doc.text('Co-curricular Activities:', margin, y + 5);
  y += 6;
  addWrappedText(certText(record.coCurricularActivities, 'No co-curricular activities recorded.'), margin, 9, 'normal', [50, 50, 50], 5);

  y += 4;
  doc.setFontSize(9.5);
  doc.setFont('helvetica', 'bold');
  doc.setTextColor(80, 80, 80);
  doc.text('Headteacher Remarks & Character Reference:', margin, y + 5);
  y += 6;
  addWrappedText(certText(record.headteacherRemarks, 'No additional remarks provided.'), margin, 9, 'normal', [50, 50, 50], 5);

  y += 6;
  drawLine(y, 0.3);
  y += 10;

  // ── 6. AUTHORIZATION & SIGN-OFF ─────────────────────────────────────────
  // Keep the heading + signature boxes together: if the remaining page
  // space can't fit the whole block (heading + 28mm boxes + footer),
  // start a fresh page instead of clipping at the bottom edge.
  const signOffNeededMm = 10 + 28 + 14 + 20; // heading gap + boxes + gaps + footer
  if (y + signOffNeededMm > pageHeight - margin) {
    doc.addPage();
    y = margin;
  }
  addCenteredText('AUTHORIZATION & SIGN-OFF', 11, 'bold', [40, 40, 40], 0);
  y += 10;

  const halfWidth = (contentWidth - 20) / 2;
  const sigBoxHeight = 28;
  const sigBoxY = y;

  doc.setFillColor(248, 248, 250);
  doc.rect(margin, sigBoxY, halfWidth, sigBoxHeight, 'F');
  doc.setDrawColor(200, 200, 210);
  doc.setLineWidth(0.3);
  doc.rect(margin, sigBoxY, halfWidth, sigBoxHeight, 'S');
  doc.setFontSize(8);
  doc.setFont('helvetica', 'bold');
  doc.setTextColor(80, 80, 80);
  doc.text('BURSAR / FINANCE CLEARANCE', margin + halfWidth / 2, sigBoxY + 7, { align: 'center' });
  doc.setLineWidth(0.4);
  doc.line(margin + 10, sigBoxY + 14, margin + halfWidth - 10, sigBoxY + 14);
  doc.setFontSize(7);
  doc.setFont('helvetica', 'normal');
  doc.setTextColor(120, 120, 120);
  doc.text('Signature & Date', margin + halfWidth / 2, sigBoxY + 19, { align: 'center' });
  doc.text('Official Stamp', margin + halfWidth / 2, sigBoxY + 24, { align: 'center' });

  const htX = margin + halfWidth + 20;
  doc.setFillColor(248, 248, 250);
  doc.rect(htX, sigBoxY, halfWidth, sigBoxHeight, 'F');
  doc.setDrawColor(200, 200, 210);
  doc.setLineWidth(0.3);
  doc.rect(htX, sigBoxY, halfWidth, sigBoxHeight, 'S');
  doc.setFontSize(8);
  doc.setFont('helvetica', 'bold');
  doc.setTextColor(80, 80, 80);
  doc.text('HEADTEACHER SIGNATURE & STAMP', htX + halfWidth / 2, sigBoxY + 7, { align: 'center' });
  doc.setLineWidth(0.4);
  doc.line(htX + 10, sigBoxY + 14, htX + halfWidth - 10, sigBoxY + 14);
  doc.setFontSize(7);
  doc.setFont('helvetica', 'normal');
  doc.setTextColor(120, 120, 120);
  doc.text('Signature & Date', htX + halfWidth / 2, sigBoxY + 19, { align: 'center' });
  doc.text('Official School Stamp', htX + halfWidth / 2, sigBoxY + 24, { align: 'center' });

  y += sigBoxHeight + 14;

  // ── 7. FOOTER ───────────────────────────────────────────────────────────
  drawLine(y, 0.5);
  y += 6;
  doc.setFontSize(7.5);
  doc.setFont('helvetica', 'normal');
  doc.setTextColor(140, 140, 160);
  doc.text('This certificate is issued without erasure or alteration.', pageWidth / 2, y, { align: 'center' });
  y += 4;
  doc.text(`${schoolName}  \u2022  ${postalAddress}  \u2022  Tel:${phone}`, pageWidth / 2, y, { align: 'center' });
  y += 4;
  doc.text(`Generated: ${new Date().toLocaleString('en-GB')}  |  Certificate: ${certificateNumber}`, pageWidth / 2, y, { align: 'center' });

  return doc;
}

/**
 * Download a transferred learner's clearance certificate reliably:
 *
 *   1. If a previously-issued certificate PDF is on file (persisted data
 *      URL), download that exact file.
 *   2. Otherwise, generate the certificate on demand from the archive
 *      record's stored details, download it, and persist the generated
 *      PDF so future clicks are instant.
 *
 * This never alters the archive record itself — it only reads from it and
 * writes to the separate certificate ledger.
 */
export function downloadArchiveCertificate(
  record: ArchiveCertificateSource,
): DownloadPdfResult {
  // 1. Stored certificate on file → download it as-is.
  const stored = redownloadCertificate(record.id, record.name);
  if (stored.success) return stored;

  // 2. No stored file → generate on demand from the archive snapshot.
  try {
    const pdf = generateClearanceCertificateFromArchive(record);
    const certificateNumber = certText(record.certificateNumber, 'UNKNOWN');
    const filename = buildCertificateFilename(record.name, certificateNumber);
    const result = downloadJsPdf(pdf, filename);
    if (!result.success) return result;

    // Persist for instant re-downloads next time (best-effort — a full
    // localStorage must never block the download that just succeeded).
    try {
      saveCertificateRef(record.id, {
        certificateNumber,
        filename,
        issuedAt: new Date().toISOString(),
        assessmentNumber: record.assessmentNumber || record.birthCertificateNo || undefined,
        pdfDataUrl: pdf.output('datauristring'),
      });
    } catch {
      /* ledger persistence is best-effort */
    }

    return result;
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Could not generate certificate.';
    console.error('[pdfDownloader] On-demand certificate generation failed:', err);
    return { success: false, error: message };
  }
}

/**
 * Sanitise a string for use as a filename.
 */
export function sanitiseFilenamePart(input: string | undefined | null): string {
  if (!input) return 'Unknown';
  return input
    .replace(/[^a-zA-Z0-9_\- ]/g, '')
    .trim()
    .replace(/\s+/g, '_')
    .slice(0, 60) || 'Unknown';
}

export function buildCertificateFilename(
  studentName: string | undefined | null,
  certificateNumber: string
): string {
  return `Munyaka_Clearance_${sanitiseFilenamePart(studentName)}_${certificateNumber}.pdf`;
}
