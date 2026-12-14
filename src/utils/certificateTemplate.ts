/**
 * Single shared official clearance certificate template.
 *
 * This is the ONE source of truth for the Munyaka Primary and Junior School
 * "OFFICIAL LEARNER CLEARANCE & TRANSFER CERTIFICATE". The on-screen preview,
 * the print window, the downloaded HTML file, and every jsPDF download
 * (fresh transfer, archive re-download, profile re-download) are all built
 * from the data shape below so they always produce the exact same official
 * layout:
 *
 *   - Framed double border
 *   - School header (name / postal address | phone / email) — plain ASCII
 *     separators only, so no stray characters can ever appear
 *   - OFFICIAL LEARNER CLEARANCE & TRANSFER CERTIFICATE title
 *   - Certificate Serial No: / Date of Issue: header row
 *   - LEARNER BIO-DATA two-column grid
 *   - DEPARTMENT CLEARANCE CHECKLIST table
 *   - ACADEMIC & CONDUCT SUMMARY
 *   - AUTHORIZATION & SIGN-OFF (kept together — never clipped)
 *
 * Values are populated from the stored learner / transfer record exactly as
 * saved; nothing is mangled, defaulted over, or wiped.
 */

import { jsPDF } from 'jspdf';
import { capitalizeSentences, capitalizeWords } from '@/utils/capitalize';
import { renderSchoolCrestHtml } from '@/utils/schoolHeader';
import { schoolCrestPngDataUrl } from '@/utils/schoolCrestSvg';

// ──────────────────────────────────────────────────────────────────────────
// Data shape
// ──────────────────────────────────────────────────────────────────────────

export interface OfficialCertificateData {
  learnerName?: string;
  admissionNumber?: string;
  assessmentNumber?: string;
  uliNumber?: string;
  grade?: string;
  stream?: string;
  /** ISO date string (or display string) of exit / transfer. */
  dateOfExit?: string;
  /** ISO date string (or display string) the certificate was issued. */
  dateOfIssue?: string;
  destinationSchool?: string;
  certificateNumber?: string;
  /** Numeric fee balance at exit; > 0 means outstanding. */
  feeBalance?: number;
  feesStatus?: string;
  feesBalance?: string;
  textbookStatus?: string;
  textbookDetails?: string;
  propertyNotes?: string;
  coCurricularActivities?: string;
  headteacherRemarks?: string;
}

export interface SchoolHeaderInfo {
  schoolName: string;
  postalAddress: string;
  phone: string;
  email: string;
}

// ──────────────────────────────────────────────────────────────────────────
// Text hygiene helpers
// ──────────────────────────────────────────────────────────────────────────

/**
 * Clean a stored value for display: trims whitespace and rejects corruption
 * literals ("[object Object]", "undefined", "null", "NaN") so they can never
 * leak onto an official certificate. Falls back when empty.
 */
export function certText(value: unknown, fallback = '—'): string {
  if (value === null || value === undefined) return fallback;
  const s = String(value).trim();
  if (
    s === '' ||
    s === '[object Object]' ||
    s === 'undefined' ||
    s === 'null' ||
    s === 'NaN'
  ) {
    return fallback;
  }
  return s;
}

/** Escape a string for safe interpolation into the HTML template. */
export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Format a date as DD/MM/YYYY (the format used on the original official
 * certificate). Unparseable values are returned trimmed as stored; empty
 * values become an em dash.
 */
export function formatCertDateShort(value: unknown): string {
  const s = certText(value, '');
  if (!s) return '—';
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return s;
  return d.toLocaleDateString('en-GB');
}

/**
 * Make a string safe for jsPDF's built-in Helvetica font (WinAnsi encoding).
 * Characters Helvetica cannot render (│, •, —, curly quotes…) are mapped to
 * plain ASCII equivalents so they can never appear as stray glyphs like `%`.
 */
export function pdfSafe(value: string): string {
  return value
    .replace(/[│|]/g, '|')
    .replace(/[•·]/g, '|')
    .replace(/[—–]/g, '-')
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/…/g, '...')
    .replace(/×/g, 'x')
    .replace(/[^\x20-\x7E]/g, '');
}

/** Read the school header (name / address / phone / email) from storage. */
export function getSchoolHeader(): SchoolHeaderInfo {
  let profile: Record<string, any> = {};
  try {
    profile = JSON.parse(localStorage.getItem('school_profile') || '{}');
  } catch {
    profile = {};
  }
  return {
    schoolName: certText(profile.school_name, 'Munyaka Primary and Junior School'),
    postalAddress: certText(profile.postal_address, 'P.O. Box 5239-30100, Eldoret'),
    phone: certText(profile.phone || profile.phone_contact, '+254 738873359'),
    email: certText(profile.email, 'munyakaprimary@gmail.com/munyakajss@gmail.com'),
  };
}

// ──────────────────────────────────────────────────────────────────────────
// Derived display values (shared by HTML + jsPDF so they always agree)
// ──────────────────────────────────────────────────────────────────────────

function gradeLabel(grade: unknown): string {
  const g = certText(grade, '');
  if (!g) return '—';
  return /^grade\b/i.test(g) ? g : `Grade ${g}`;
}

function resolveFeeStatus(data: OfficialCertificateData): { text: string; cleared: boolean } {
  const bal =
    typeof data.feeBalance === 'number' && Number.isFinite(data.feeBalance)
      ? data.feeBalance
      : undefined;
  if (bal !== undefined && bal > 0) {
    return { text: `Outstanding Balance: KES ${bal.toLocaleString('en-KE')}`, cleared: false };
  }
  const feesBalance = certText(data.feesBalance, '');
  const feesStatus = certText(data.feesStatus, '');
  if (
    feesStatus &&
    feesStatus !== 'Fully Cleared' &&
    feesBalance &&
    feesBalance !== 'KES 0' &&
    feesBalance !== '0'
  ) {
    return { text: feesStatus, cleared: false };
  }
  return { text: 'Fully Cleared (KES 0 Balance)', cleared: true };
}

interface ChecklistRow {
  department: string;
  status: string;
  cleared: boolean;
  verifiedBy: string;
}

function buildChecklist(data: OfficialCertificateData): ChecklistRow[] {
  const fee = resolveFeeStatus(data);

  const textbookStatus = certText(data.textbookStatus, '');
  const textbookDetails = capitalizeSentences(certText(data.textbookDetails, ''));
  let textbookLine = 'Cleared (All Textbooks Returned)';
  if (textbookStatus) {
    textbookLine = textbookDetails
      ? `Cleared (${textbookStatus} - ${textbookDetails})`
      : `Cleared (${textbookStatus})`;
  }

  const propertyNotes = capitalizeSentences(certText(data.propertyNotes, ''));
  const sportsLine = propertyNotes
    ? `Cleared (${propertyNotes})`
    : 'Cleared (All Gear Returned)';

  return [
    { department: 'Fee Clearance (Accounts)', status: fee.text, cleared: fee.cleared, verifiedBy: 'Accounts Office' },
    { department: 'Library & Learning Materials', status: textbookLine, cleared: true, verifiedBy: 'Library Custodian' },
    { department: 'Sports & Co-Curricular Equipment', status: sportsLine, cleared: true, verifiedBy: 'Sports Department' },
    { department: 'Class Teacher Clearance', status: 'Cleared (Desk & Locker Clear)', cleared: true, verifiedBy: 'Class Teacher' },
  ];
}

function resolveCertificateData(data: OfficialCertificateData) {
  const header = getSchoolHeader();
  // Automatic capitalization at display time: grade/stream/destination
  // get word capitalization, remarks/activities get sentence
  // capitalization. Identifiers (admission/ULI/assessment/certificate
  // numbers) are never touched, and stored values are never modified.
  return {
    header,
    learnerName: certText(data.learnerName),
    admissionNumber: certText(data.admissionNumber),
    assessmentNumber: certText(data.assessmentNumber, 'Not Assigned'),
    uliNumber: certText(data.uliNumber),
    grade: capitalizeWords(gradeLabel(data.grade)),
    stream: capitalizeWords(certText(data.stream)),
    dateOfExit: formatCertDateShort(data.dateOfExit),
    dateOfIssue: formatCertDateShort(data.dateOfIssue || new Date().toISOString()),
    destinationSchool: capitalizeWords(certText(data.destinationSchool, 'Not specified')),
    certificateNumber: certText(data.certificateNumber),
    checklist: buildChecklist(data),
    coCurricularActivities: capitalizeSentences(
      certText(data.coCurricularActivities, 'No co-curricular activities recorded.'),
    ),
    headteacherRemarks: capitalizeSentences(
      certText(data.headteacherRemarks, 'No additional remarks provided.'),
    ),
  };
}

// ──────────────────────────────────────────────────────────────────────────
// HTML template (preview body + full standalone document for print/download)
// ──────────────────────────────────────────────────────────────────────────

const SECTION_TITLE_STYLE =
  'font-size:12px;font-weight:800;text-transform:uppercase;color:#1e293b;' +
  'border-left:4px solid #4f46e5;padding:2px 0 2px 8px;margin:18px 0 8px 0;' +
  'break-inside:avoid;page-break-inside:avoid;';

const REMARKS_BOX_STYLE =
  'background:#f8fafc;border:1px solid #cbd5e1;padding:10px 12px;border-radius:4px;' +
  'font-size:12px;line-height:1.5;min-height:32px;white-space:pre-wrap;' +
  'break-inside:avoid;page-break-inside:avoid;';

function bioRow(label: string, value: string, fullWidth = false): string {
  const span = fullWidth ? 'grid-column:span 2;' : '';
  return (
    `<div style="display:flex;border-bottom:1px dotted #cbd5e1;padding-bottom:4px;${span}">` +
    `<span style="font-weight:600;color:#475569;width:175px;flex-shrink:0;">${escapeHtml(label)}</span>` +
    `<span style="font-weight:700;color:#0f172a;">${escapeHtml(value)}</span>` +
    `</div>`
  );
}

function sigBox(title: string, caption: string): string {
  return (
    `<div style="border:1px dashed #94a3b8;padding:14px 12px 12px 12px;border-radius:6px;` +
    `text-align:center;background:#fafafa;break-inside:avoid;page-break-inside:avoid;">` +
    `<div style="font-size:11px;font-weight:700;color:#334155;letter-spacing:0.5px;">${escapeHtml(title)}</div>` +
    `<div style="border-bottom:1px solid #475569;width:85%;margin:30px auto 6px auto;"></div>` +
    `<div style="font-size:10px;color:#64748b;">${escapeHtml(caption)}</div>` +
    `</div>`
  );
}

/**
 * Build the certificate body HTML (the framed certificate itself). Used for
 * the on-screen preview via dangerouslySetInnerHTML so the preview is
 * pixel-identical to print/PDF output.
 */
export function buildOfficialCertificateBodyHtml(data: OfficialCertificateData): string {
  const d = resolveCertificateData(data);
  const { schoolName, postalAddress, phone, email } = d.header;

  const checklistRows = d.checklist
    .map((row) => {
      const statusColor = row.cleared ? '#15803d' : '#b91c1c';
      return (
        `<tr>` +
        `<td style="border:1px solid #cbd5e1;padding:6px 10px;font-weight:600;color:#1e293b;">${escapeHtml(row.department)}</td>` +
        `<td style="border:1px solid #cbd5e1;padding:6px 10px;"><span style="color:${statusColor};font-weight:700;">${escapeHtml(row.status)}</span></td>` +
        `<td style="border:1px solid #cbd5e1;padding:6px 10px;color:#334155;">${escapeHtml(row.verifiedBy)}</td>` +
        `</tr>`
      );
    })
    .join('');

  return (
    `<div style="border:4px double #0f172a;padding:26px 30px 40px 30px;background:#ffffff;` +
    `color:#1e293b;font-family:'Helvetica Neue',Helvetica,Arial,sans-serif;overflow:visible;">` +

    // ── School header (circular crest + name/address) ──
    `<div style="display:flex;align-items:center;justify-content:center;gap:16px;">` +
    renderSchoolCrestHtml('certificate-crest', 96) +
    `<div style="text-align:left;">` +
    `<div style="font-size:22px;font-weight:800;letter-spacing:1px;color:#0f172a;text-transform:uppercase;">${escapeHtml(schoolName)}</div>` +
    `<div style="font-size:13px;margin-top:6px;color:#334155;font-weight:500;">${escapeHtml(postalAddress)} &nbsp;|&nbsp; Phone:${escapeHtml(phone)}</div>` +
    `<div style="font-size:12px;margin-top:2px;color:#475569;">Email: ${escapeHtml(email)}</div>` +
    `</div>` +
    `</div>` +
    `<hr style="border:none;border-top:2px solid #0f172a;margin:14px 0 18px 0;" />` +

    // ── Title + serial/date row ──
    `<div style="text-align:center;font-size:15px;font-weight:800;letter-spacing:1px;color:#0f172a;text-transform:uppercase;">Official Learner Clearance &amp; Transfer Certificate</div>` +
    `<div style="display:flex;justify-content:space-between;font-size:12px;margin:12px 0 2px 0;border-bottom:1px solid #cbd5e1;padding-bottom:6px;">` +
    `<span>Certificate Serial No: <strong>${escapeHtml(d.certificateNumber)}</strong></span>` +
    `<span>Date of Issue: <strong>${escapeHtml(d.dateOfIssue)}</strong></span>` +
    `</div>` +

    // ── Learner Bio-Data ──
    `<div style="${SECTION_TITLE_STYLE}">Learner Bio-Data</div>` +
    `<div style="display:grid;grid-template-columns:1fr 1fr;gap:6px 28px;font-size:12.5px;break-inside:avoid;page-break-inside:avoid;">` +
    bioRow('Full Name:', d.learnerName) +
    bioRow('Admission Number:', d.admissionNumber) +
    bioRow('Assessment Number:', d.assessmentNumber) +
    bioRow('ULI Number:', d.uliNumber) +
    bioRow('Grade / Level:', d.grade) +
    bioRow('Stream:', d.stream) +
    bioRow('Date of Exit:', d.dateOfExit) +
    `<div></div>` +
    bioRow('Destination Institution:', d.destinationSchool, true) +
    `</div>` +

    // ── Department Clearance Checklist ──
    `<div style="${SECTION_TITLE_STYLE}">Department Clearance Checklist</div>` +
    `<table style="width:100%;border-collapse:collapse;font-size:12px;break-inside:avoid;page-break-inside:avoid;">` +
    `<thead><tr>` +
    `<th style="border:1px solid #cbd5e1;padding:6px 10px;text-align:left;background:#f8fafc;font-weight:700;color:#334155;">Department / Section</th>` +
    `<th style="border:1px solid #cbd5e1;padding:6px 10px;text-align:left;background:#f8fafc;font-weight:700;color:#334155;">Clearance Status / Remarks</th>` +
    `<th style="border:1px solid #cbd5e1;padding:6px 10px;text-align:left;background:#f8fafc;font-weight:700;color:#334155;">Verified By</th>` +
    `</tr></thead>` +
    `<tbody>${checklistRows}</tbody>` +
    `</table>` +

    // ── Academic & Conduct Summary ──
    `<div style="${SECTION_TITLE_STYLE}">Academic &amp; Conduct Summary</div>` +
    `<div style="font-weight:700;color:#334155;font-size:12.5px;margin-bottom:4px;">Co-Curricular Achievements &amp; Talent Notes:</div>` +
    `<div style="${REMARKS_BOX_STYLE}">${escapeHtml(d.coCurricularActivities)}</div>` +
    `<div style="font-weight:700;color:#334155;font-size:12.5px;margin:10px 0 4px 0;">Headteacher Conduct Remarks:</div>` +
    `<div style="${REMARKS_BOX_STYLE}">${escapeHtml(d.headteacherRemarks)}</div>` +

    // ── Declaration ──
    `<div style="font-size:12.5px;font-weight:500;text-align:justify;margin:14px 0 4px 0;line-height:1.5;break-inside:avoid;page-break-inside:avoid;">` +
    `<strong>Formal Declaration:</strong> This is to certify that the above-named learner has been fully cleared of all school obligations and is hereby officially transferred to <strong>${escapeHtml(d.destinationSchool)}</strong>.` +
    `</div>` +

    // ── Authorization & Sign-Off (kept together — never clipped) ──
    `<div style="break-inside:avoid;page-break-inside:avoid;">` +
    `<div style="${SECTION_TITLE_STYLE}">Authorization &amp; Sign-Off</div>` +
    `<div style="display:grid;grid-template-columns:1fr 1fr;gap:24px;">` +
    sigBox('CLASS TEACHER', 'Signature & Date') +
    sigBox('HEADTEACHER', 'Signature, Date & Official School Stamp') +
    `</div>` +
    `</div>` +

    // ── Footer ──
    `<div style="text-align:center;margin-top:18px;font-size:10px;color:#94a3b8;border-top:1px solid #e2e8f0;padding-top:8px;break-inside:avoid;page-break-inside:avoid;">` +
    `Official ${escapeHtml(schoolName)} Transfer Document &bull; Valid Only with Official School Stamp` +
    `</div>` +

    `</div>`
  );
}

/**
 * Build a complete standalone HTML document for the certificate — used by the
 * print window and the downloaded HTML file. Includes print CSS that keeps
 * every section (especially AUTHORIZATION & SIGN-OFF) together on the page.
 */
export function buildOfficialCertificateHtml(
  data: OfficialCertificateData,
  opts?: { autoPrint?: boolean },
): string {
  const body = buildOfficialCertificateBodyHtml(data);
  const certNo = certText(data.certificateNumber, '');
  const script = opts?.autoPrint
    ? `<script>window.onload = function() { window.focus(); window.print(); };</script>`
    : '';

  return (
    `<!DOCTYPE html>\n<html>\n<head>\n<meta charset="utf-8" />\n` +
    `<title>Official Learner Clearance &amp; Transfer Certificate${certNo ? ` - ${escapeHtml(certNo)}` : ''}</title>\n` +
    `<style>\n` +
    `  * { -webkit-print-color-adjust: exact; print-color-adjust: exact; }\n` +
    `  body { font-family: 'Helvetica Neue', Helvetica, Arial, sans-serif; margin: 0; padding: 24px; background: #ffffff; color: #1e293b; }\n` +
    `  @media print {\n` +
    `    @page { size: A4 portrait; margin: 10mm 12mm; }\n` +
    `    body { padding: 0; overflow: visible; }\n` +
    `  }\n` +
    `</style>\n</head>\n<body>\n${body}\n${script}\n</body>\n</html>`
  );
}

// ──────────────────────────────────────────────────────────────────────────
// jsPDF mirror of the same template (for PDF downloads)
// ──────────────────────────────────────────────────────────────────────────

type Rgb = [number, number, number];

const NAVY: Rgb = [15, 23, 42];
const SLATE_TEXT: Rgb = [30, 41, 59];
const LABEL_GREY: Rgb = [71, 85, 105];
const MUTED: Rgb = [100, 116, 139];
const INDIGO: Rgb = [79, 70, 229];
const BORDER_GREY: Rgb = [203, 213, 225];
const GREEN: Rgb = [21, 128, 61];
const RED: Rgb = [185, 28, 28];
const BOX_FILL: Rgb = [248, 250, 252];

/**
 * Build the official certificate as a jsPDF document, mirroring the HTML
 * template section-for-section. All text passes through `pdfSafe()` so the
 * built-in Helvetica font can render every character — no stray glyphs.
 */
export function buildOfficialCertificateJsPdf(data: OfficialCertificateData): jsPDF {
  const d = resolveCertificateData(data);
  const { schoolName, postalAddress, phone, email } = d.header;

  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth(); // 210
  const pageHeight = doc.internal.pageSize.getHeight(); // 297
  const margin = 16;
  const contentWidth = pageWidth - margin * 2; // 178
  const right = pageWidth - margin;
  let y = margin + 4;

  const setDash = (on: boolean) => {
    const anyDoc = doc as unknown as {
      setLineDashPattern?: (pattern: number[], phase: number) => void;
    };
    if (typeof anyDoc.setLineDashPattern === 'function') {
      anyDoc.setLineDashPattern(on ? [0.8, 0.8] : [], 0);
    }
  };

  const ensureSpace = (neededMm: number) => {
    if (y + neededMm > pageHeight - margin) {
      doc.addPage();
      y = margin + 4;
    }
  };

  const centered = (
    text: string,
    fontSize: number,
    style: 'normal' | 'bold' | 'italic',
    color: Rgb,
  ) => {
    doc.setFontSize(fontSize);
    doc.setFont('helvetica', style);
    doc.setTextColor(...color);
    doc.text(pdfSafe(text), pageWidth / 2, y, { align: 'center' });
  };

  const sectionTitle = (text: string) => {
    ensureSpace(14);
    doc.setFillColor(...INDIGO);
    doc.rect(margin, y - 4.2, 1.4, 5.2, 'F');
    doc.setFontSize(11);
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(...SLATE_TEXT);
    doc.text(pdfSafe(text.toUpperCase()), margin + 3.5, y);
    y += 8;
  };

  // ── Framed double border ────────────────────────────────────────────────
  doc.setDrawColor(...NAVY);
  doc.setLineWidth(0.9);
  doc.rect(8, 8, pageWidth - 16, pageHeight - 16, 'S');
  doc.setLineWidth(0.35);
  doc.rect(10.5, 10.5, pageWidth - 21, pageHeight - 21, 'S');

  // ── 1. School header (circular crest + name/address) ────────────────────
  // The crest is embedded as a high-resolution SVG data URL so the PDF
  // fallback matches the HTML certificate exactly. Guarded: if the image
  // cannot be embedded for any reason, the text header still renders.
  const crestSizeMm = 26;
  // Height follows the 240×282 crest aspect (ring + ribbon below it) so the
  // motto ribbon is never squashed or clipped in the PDF certificate.
  const crestHeightMm = crestSizeMm * (282 / 240);
  try {
    doc.addImage(
      schoolCrestPngDataUrl({ idPrefix: 'certificate-pdf-crest', size: 480 }),
      'SVG',
      pageWidth / 2 - crestSizeMm / 2,
      y - 4,
      crestSizeMm,
      crestHeightMm,
    );
    y += crestHeightMm + 2;
  } catch {
    /* crest is decorative — never block the certificate on it */
  }
  centered(schoolName.toUpperCase(), 16, 'bold', NAVY);
  y += 7;
  centered(`${postalAddress} | Phone:${phone}`, 9.5, 'normal', LABEL_GREY);
  y += 5;
  centered(`Email: ${email}`, 9.5, 'normal', MUTED);
  y += 5;
  doc.setDrawColor(...NAVY);
  doc.setLineWidth(0.8);
  doc.line(margin, y, right, y);
  y += 9;

  // ── 2. Title + serial/date row ──────────────────────────────────────────
  centered('OFFICIAL LEARNER CLEARANCE & TRANSFER CERTIFICATE', 13, 'bold', NAVY);
  y += 8;
  doc.setFontSize(10.5);
  doc.setFont('helvetica', 'normal');
  doc.setTextColor(...SLATE_TEXT);
  doc.text(pdfSafe(`Certificate Serial No: ${d.certificateNumber}`), margin, y);
  doc.setFont('helvetica', 'bold');
  doc.text(pdfSafe(`Date of Issue: ${d.dateOfIssue}`), right, y, { align: 'right' });
  y += 3;
  doc.setDrawColor(...BORDER_GREY);
  doc.setLineWidth(0.4);
  doc.line(margin, y, right, y);
  y += 6;

  // ── 3. Learner Bio-Data (two-column grid) ───────────────────────────────
  sectionTitle('Learner Bio-Data');

  const colGap = 10;
  const colWidth = (contentWidth - colGap) / 2;
  const labelWidth = 42;
  const bioRows: [string, string, string, string][] = [
    ['Full Name:', d.learnerName, 'Admission Number:', d.admissionNumber],
    ['Assessment Number:', d.assessmentNumber, 'ULI Number:', d.uliNumber],
    ['Grade / Level:', d.grade, 'Stream:', d.stream],
    ['Date of Exit:', d.dateOfExit, '', ''],
  ];

  const drawBioCell = (label: string, value: string, x: number, topY: number): number => {
    doc.setFontSize(9.5);
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(...LABEL_GREY);
    doc.text(pdfSafe(label), x, topY);
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(...NAVY);
    const lines = doc.splitTextToSize(pdfSafe(value), colWidth - labelWidth - 2) as string[];
    lines.forEach((line, i) => {
      doc.text(line, x + labelWidth, topY + i * 5);
    });
    return lines.length;
  };

  bioRows.forEach(([l1, v1, l2, v2]) => {
    ensureSpace(12);
    const lines1 = drawBioCell(l1, v1, margin, y);
    const lines2 = l2 ? drawBioCell(l2, v2, margin + colWidth + colGap, y) : 1;
    const rowHeight = Math.max(lines1, lines2) * 5 + 2.5;
    y += rowHeight;
    doc.setDrawColor(...BORDER_GREY);
    doc.setLineWidth(0.25);
    setDash(true);
    doc.line(margin, y - 1, right, y - 1);
    setDash(false);
  });

  // Destination Institution (full width)
  ensureSpace(12);
  {
    const topY = y;
    doc.setFontSize(9.5);
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(...LABEL_GREY);
    doc.text('Destination Institution:', margin, topY);
    doc.setTextColor(...NAVY);
    const lines = doc.splitTextToSize(
      pdfSafe(d.destinationSchool),
      contentWidth - labelWidth - 14,
    ) as string[];
    lines.forEach((line, i) => {
      doc.text(line, margin + labelWidth + 14, topY + i * 5);
    });
    y += lines.length * 5 + 2.5;
    doc.setDrawColor(...BORDER_GREY);
    doc.setLineWidth(0.25);
    setDash(true);
    doc.line(margin, y - 1, right, y - 1);
    setDash(false);
  }
  y += 4;

  // ── 4. Department Clearance Checklist ───────────────────────────────────
  sectionTitle('Department Clearance Checklist');

  const colDept = 58;
  const colStatus = 74;
  const colVerified = contentWidth - colDept - colStatus;

  const drawTableRow = (
    cells: string[],
    opts: { header?: boolean; statusColor?: Rgb } = {},
  ) => {
    const widths = [colDept, colStatus, colVerified];
    const prepared = cells.map((cell, i) => {
      doc.setFontSize(9);
      doc.setFont('helvetica', opts.header ? 'bold' : i === 1 ? 'bold' : 'normal');
      return doc.splitTextToSize(pdfSafe(cell), widths[i] - 4) as string[];
    });
    const rowLines = Math.max(...prepared.map((p) => p.length), 1);
    const rowHeight = Math.max(8, rowLines * 4.6 + 3);
    ensureSpace(rowHeight + 2);

    const rowY = y;
    let x = margin;
    widths.forEach((w, i) => {
      if (opts.header) {
        doc.setFillColor(...BOX_FILL);
        doc.rect(x, rowY - 4.4, w, rowHeight, 'F');
      }
      doc.setDrawColor(...BORDER_GREY);
      doc.setLineWidth(0.3);
      doc.rect(x, rowY - 4.4, w, rowHeight, 'S');
      doc.setFontSize(9);
      if (opts.header) {
        doc.setFont('helvetica', 'bold');
        doc.setTextColor(...LABEL_GREY);
      } else if (i === 0) {
        doc.setFont('helvetica', 'bold');
        doc.setTextColor(...SLATE_TEXT);
      } else if (i === 1) {
        doc.setFont('helvetica', 'bold');
        doc.setTextColor(...(opts.statusColor ?? GREEN));
      } else {
        doc.setFont('helvetica', 'normal');
        doc.setTextColor(...SLATE_TEXT);
      }
      prepared[i].forEach((line, li) => {
        doc.text(line, x + 2, rowY + li * 4.6);
      });
      x += w;
    });
    y += rowHeight;
  };

  drawTableRow(['Department / Section', 'Clearance Status / Remarks', 'Verified By'], { header: true });
  d.checklist.forEach((row) => {
    drawTableRow([row.department, row.status, row.verifiedBy], {
      statusColor: row.cleared ? GREEN : RED,
    });
  });
  y += 4;

  // ── 5. Academic & Conduct Summary ───────────────────────────────────────
  sectionTitle('Academic & Conduct Summary');

  const drawRemarksBox = (label: string, value: string) => {
    ensureSpace(16);
    doc.setFontSize(10);
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(...LABEL_GREY);
    doc.text(pdfSafe(label), margin, y);
    y += 6;

    doc.setFontSize(9.5);
    doc.setFont('helvetica', 'normal');
    const lines = doc.splitTextToSize(pdfSafe(value), contentWidth - 6) as string[];
    const boxHeight = Math.max(11, lines.length * 5 + 5);
    ensureSpace(boxHeight + 2);
    doc.setFillColor(...BOX_FILL);
    doc.rect(margin, y - 4.4, contentWidth, boxHeight, 'F');
    doc.setDrawColor(...BORDER_GREY);
    doc.setLineWidth(0.3);
    doc.rect(margin, y - 4.4, contentWidth, boxHeight, 'S');
    doc.setTextColor(...SLATE_TEXT);
    lines.forEach((line, i) => {
      doc.text(line, margin + 3, y + i * 5);
    });
    y += boxHeight + 4;
  };

  drawRemarksBox('Co-Curricular Achievements & Talent Notes:', d.coCurricularActivities);
  drawRemarksBox('Headteacher Conduct Remarks:', d.headteacherRemarks);

  // ── 6. Formal Declaration ───────────────────────────────────────────────
  ensureSpace(16);
  doc.setFontSize(10);
  doc.setFont('helvetica', 'bold');
  doc.setTextColor(...SLATE_TEXT);
  doc.text('Formal Declaration:', margin, y);
  const declaration =
    `This is to certify that the above-named learner has been fully cleared of all ` +
    `school obligations and is hereby officially transferred to ${d.destinationSchool}.`;
  const declLines = doc.splitTextToSize(pdfSafe(declaration), contentWidth - 38) as string[];
  doc.setFont('helvetica', 'normal');
  declLines.forEach((line, i) => {
    doc.text(line, margin + 38, y + i * 5);
  });
  y += declLines.length * 5 + 4;

  // ── 7. Authorization & Sign-Off (kept together — never clipped) ─────────
  const signOffNeeded = 8 + 32 + 10; // heading + boxes + footer gap
  ensureSpace(signOffNeeded);
  sectionTitle('Authorization & Sign-Off');

  const sigBoxHeight = 32;
  const halfWidth = (contentWidth - 10) / 2;
  const drawSigBox = (x: number, title: string, caption: string) => {
    doc.setFillColor(250, 250, 250);
    doc.rect(x, y - 4.4, halfWidth, sigBoxHeight, 'F');
    doc.setDrawColor(148, 163, 184);
    doc.setLineWidth(0.3);
    setDash(true);
    doc.rect(x, y - 4.4, halfWidth, sigBoxHeight, 'S');
    setDash(false);
    doc.setFontSize(9);
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(...LABEL_GREY);
    doc.text(pdfSafe(title), x + halfWidth / 2, y + 2, { align: 'center' });
    doc.setDrawColor(...LABEL_GREY);
    doc.setLineWidth(0.4);
    doc.line(x + 10, y + 16, x + halfWidth - 10, y + 16);
    doc.setFontSize(8);
    doc.setFont('helvetica', 'normal');
    doc.setTextColor(...MUTED);
    doc.text(pdfSafe(caption), x + halfWidth / 2, y + 21, { align: 'center' });
  };

  drawSigBox(margin, 'CLASS TEACHER', 'Signature & Date');
  drawSigBox(margin + halfWidth + 10, 'HEADTEACHER', 'Signature, Date & Official School Stamp');
  y += sigBoxHeight + 8;

  // ── 8. Footer ───────────────────────────────────────────────────────────
  doc.setDrawColor(...BORDER_GREY);
  doc.setLineWidth(0.3);
  doc.line(margin, y, right, y);
  y += 5;
  centered(`Official ${schoolName} Transfer Document | Valid Only with Official School Stamp`, 8, 'normal', MUTED);

  return doc;
}
