/**
 * Historical Attendance & Roll Call Utility Module
 * 
 * Provides functions for loading, filtering, and exporting historical attendance
 * records from both localStorage (synchronous, fast startup) and Firestore
 * (asynchronous merge). Supports academic year/term derivation, filtering by
 * grade/stream/scope, and dual export (CSV + Print/PDF).
 * 
 * Key Design Decisions:
 * - Synchronous localStorage reading on initial render to prevent startup stalls
 * - Firestore merge in background without overwriting existing local data
 * - Academic year derived from date year; terms derived from month numbers
 * - Graceful handling when no records match filters
 * - UTF-8 CSV with BOM for Excel compatibility
 * - A4 printable PDF report with school header and signature block
 */

import { ref, query, orderByChild, limitToLast, get } from 'firebase/database';
import { db } from '@/config/firebase';

/**
 * Derive academic year from a date string (YYYY-MM-DD).
 * Academic year spans September-August: 2024-2025 for dates Sep 2024 - Aug 2025.
 */
export function deriveAcademicYear(dateStr: string): string {
  if (!dateStr) return 'Unknown';
  const year = new Date(dateStr).getFullYear();
  const month = new Date(dateStr).getMonth() + 1; // 1-12
  // If month is Jan-Mar (1-3), academic year starts previous September
  if (month <= 3) {
    return `${year - 1}-${year}`;
  }
  // If month is Apr-Dec (4-12), current year is the start
  return `${year}-${year + 1}`;
}

/**
 * Derive term from a date string (YYYY-MM-DD).
 * Months 1-4 = Term 1, 5-8 = Term 2, 9-12 = Term 3
 */
export function deriveTerm(dateStr: string): string {
  if (!dateStr) return 'Unknown';
  const month = new Date(dateStr).getMonth() + 1;
  if (month >= 1 && month <= 4) return 'Term 1';
  if (month >= 5 && month <= 8) return 'Term 2';
  return 'Term 3';
}

/**
 * Derive academic year label for display (e.g. "2025 Full Year", "2025 Term 1")
 */
export function deriveAcademicYearLabel(dateStr: string, includeTerm: boolean = false): string {
  const year = deriveAcademicYear(dateStr);
  if (!includeTerm) return year;
  const term = deriveTerm(dateStr);
  return `${year} ${term}`;
}

/**
 * Academic year options for picker (includes "All Years" and stored years)
 */
export function getAcademicYearOptions(storedYears: string[] = []): { value: string; label: string }[] {
  const now = new Date();
  const currentYear = now.getFullYear();
  const prevYear = currentYear - 1;
  const nextYear = currentYear + 1;

  const options = [
    { value: 'all', label: 'All Years' },
    { value: `${prevYear}-${currentYear}`, label: `${prevYear}-${currentYear}` },
    { value: `${currentYear}-${nextYear}`, label: `${currentYear}-${nextYear}` },
  ];

  // Add stored years from the school
  options.push(...storedYears.map(year => ({ value: year, label: year })));

  return options;
}

/**
 * Term options for filter
 */
export function getTermOptions(): { value: string; label: string }[] {
  return [
    { value: 'all', label: 'All Terms' },
    { value: 'Term 1', label: 'Term 1' },
    { value: 'Term 2', label: 'Term 2' },
    { value: 'Term 3', label: 'Term 3' },
  ];
}

/**
 * Scope options for viewing historical records
 */
export function getScopeOptions(): { value: string; label: string; description: string }[] {
  return [
    { value: 'daily', label: 'Daily', description: 'Single day view' },
    { value: 'weekly', label: 'Weekly', description: 'Week view (Mon-Fri)' },
    { value: 'monthly', label: 'Monthly', description: 'Month view' },
    { value: 'termly', label: 'Termly', description: 'Term view' },
    { value: 'yearly', label: 'Yearly', description: 'Full academic year' },
    { value: 'custom', label: 'Custom Range', description: 'User-defined date range' },
  ];
}

/**
 * Load historical records from localStorage synchronously.
 * Reads from multiple possible keys and merges them without overwriting.
 * 
 * Keys checked (in order):
 * - roll_call_records
 * - munyaka_attendance_records
 * - munyaka_roll_call
 * - school_attendance_v1
 */
export function loadHistoricalRecordsFromLocalStorage(): any[] {
  try {
    const keys = [
      'roll_call_records',
      'munyaka_attendance_records',
      'munyaka_roll_call',
      'school_attendance_v1',
    ];

    const allRecords: any[] = [];
    const seenKeys = new Set<string>();

    for (const key of keys) {
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);

      const raw = localStorage.getItem(key);
      if (!raw) continue;

      let parsed: any;
      try {
        parsed = JSON.parse(raw);
      } catch (e) {
        continue;
      }

      // Normalize to array of record objects
      if (Array.isArray(parsed)) {
        // Array of record objects - add directly
        allRecords.push(...parsed);
      } else if (parsed && typeof parsed === 'object') {
        // Could be date-keyed object { [date]: { students: ..., learners: ... } }
        // or composite key object
        const entries = Object.entries(parsed);
        for (const [k, v] of entries) {
          if (v && typeof v === 'object') {
            // Check if it's a date-keyed record with students/learners
            if (v.date || v.students || v.learners || v.records) {
              allRecords.push(v);
            } else if (v.key || v.date) {
              // Might be a composite record
              const record = { key: k, ...v };
              if (!seenKeys.has(k)) {
                seenKeys.add(k);
                allRecords.push(record);
              }
            }
          }
        }
      }
    }

    return allRecords;
  } catch (error) {
    console.error('Error loading historical records from localStorage:', error);
    return [];
  }
}

/**
 * Load historical records from Firestore asynchronously.
 * Merges with existing local records without overwriting.
 * 
 * @param schoolId Optional school ID to query specific school's data
 * @returns Promise resolving to array of historical records
 */
export async function loadHistoricalRecordsFromFirestore(schoolId?: string): Promise<any[]> {
  try {
    const records: any[] = [];

    const collectionPath = schoolId
      ? `schools/${schoolId}/attendance`
      : 'attendance';

    // Use the database reference to query attendance records
    // Query for recent records, ordered by date descending, limited to last 365 days
    const attendanceRef = ref(db, collectionPath);
    const attendanceQuery = query(attendanceRef, orderByChild('date'), limitToLast(365));

    const snapshot = await get(attendanceQuery);

    if (snapshot.exists()) {
      const data = snapshot.val();
      const entries = data ? Object.entries(data) : [];

      for (const [dateKey, record] of entries) {
        const recordObj = {
          date: dateKey,
          ...record,
        };

        // Derive academic year and term
        recordObj.academicYear = deriveAcademicYear(dateKey);
        recordObj.term = deriveTerm(dateKey);

        records.push(recordObj);
      }

      // Sort by date descending (newest first)
      records.sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
    }

    return records;
  } catch (error) {
    console.error('Error loading historical records from Firestore:', error);
    toast.error('Failed to load historical records from server.');
    return [];
  }
}

/**
 * Filter historical records based on criteria.
 * 
 * @param records - Array of historical records from both localStorage and Firestore
 * @param options - Filter options (grade, stream, dateRange, academicYear, term)
 * @returns Filtered array of records
 */
export function filterHistoricalRecords(
  records: any[],
  options: {
    grade?: string;
    stream?: string;
    dateRange?: [string, string];
    academicYear?: string;
    term?: string;
  } = {}
): any[] {
  const { grade, stream, dateRange, academicYear, term } = options;

  return records.filter((record: any) => {
    // Date range filter
    if (dateRange && dateRange.length === 2) {
      const recordDate = record.date || '';
      if (recordDate < dateRange[0] || recordDate > dateRange[1]) {
        return false;
      }
    }

    // Academic year filter
    if (academicYear && academicYear !== 'all') {
      const recordAy = record.academicYear || '';
      if (recordAy !== academicYear) {
        return false;
      }
    }

    // Term filter
    if (term && term !== 'all') {
      const recordTerm = record.term || '';
      if (recordTerm !== term) {
        return false;
      }
    }

    // Grade filter
    if (grade && grade !== 'all') {
      const recordGrade = record.grade || record.gradeLevel || '';
      const normGrade = String(recordGrade).trim().toUpperCase();
      const targetGrade = String(grade).trim().toUpperCase();
      if (normGrade !== targetGrade) {
        return false;
      }
    }

    // Stream filter
    if (stream && stream !== 'all') {
      const recordStream = record.stream || '';
      const normStream = String(recordStream).trim();
      const targetStream = String(stream).trim();
      if (normStream !== targetStream) {
        return false;
      }
    }

    return true;
  });
}

/**
 * Generate CSV content from historical attendance records.
 * 
 * @param records - Filtered historical records
 * @param options - Export options (includeHeaders, scope, year, dateRange)
 * @returns UTF-8 CSV string with BOM
 */
export function generateHistoricalCsv(
  records: any[],
  options: {
    includeHeaders: boolean;
    scope: string;
    academicYear?: string;
    dateRange?: [string, string];
    title?: string;
  } = {}
): string {
  const {
    includeHeaders = true,
    scope = 'full',
    academicYear,
    dateRange,
    title = 'Munyaka Attendance Records',
  } = options;

  // Build column headers
  const headers = [
    'Date',
    'Academic Year',
    'Term',
    'Admission No.',
    'Learner Name',
    'Grade',
    'Stream',
    'Morning Status',
    'Afternoon Status',
    'Remarks',
  ];

  // Helper to normalize status
  const normalizeStatus = (status: any): string => {
    if (!status) return 'Present';
    const s = String(status).trim().toUpperCase();
    if (s.startsWith('P') || s === 'PRESENT') return 'Present';
    if (s.startsWith('A') || s === 'ABSENT') return 'Absent';
    if (s.startsWith('L') || s === 'LATE') return 'Late';
    if (s.startsWith('E') || s === 'EXCUSED') return 'Excused';
    return s;
  };

  // Build rows from records
  const rows: string[][] = [];

  if (includeHeaders) {
    rows.push(headers.map(h => `"${h}"`));
  }

  for (const record of records) {
    const date = record.date || '';
    const academicYearVal = record.academicYear || deriveAcademicYear(date);
    const term = deriveTerm(date);
    const admissionNo = record.admissionNo || record.learnerId || 'N/A';
    const learnerName = record.learnerName || record.name || 'Unknown';
    const grade = record.grade || record.gradeLevel || '';
    const stream = record.stream || '';
    const morningStatus = normalizeStatus(record.morningStatus || record.morning || 'Present');
    const afternoonStatus = normalizeStatus(record.afternoonStatus || record.afternoon || 'Present');
    const remarks = record.remarks || record.note || '';

    // Apply date range filter if specified
        if (dateRange) {
          const recordDate = String(date).slice(0, 10);
          if (dateRange[0] && recordDate < dateRange[0]) continue;
          if (dateRange[1] && recordDate > dateRange[1]) continue;
        }

    const row = [
      `"${date}"`,
      `"${academicYearVal}"`,
      `"${term}"`,
      `"${admissionNo}"`,
      `"${learnerName}"`,
      `"${grade}"`,
      `"${stream}"`,
      `"${morningStatus}"`,
      `"${afternoonStatus}"`,
      `"${remarks}"`,
    ];

    rows.push(row);
  }

  // Add summary section if we have records
  let summarySection = '';
  if (records.length > 0 && includeHeaders) {
    const totalRecords = records.length;
    const presentCount = records.filter((r: any) => {
      const m = String(r.morningStatus || r.morning || '').trim().toUpperCase();
      const a = String(r.afternoonStatus || r.afternoon || '').trim().toUpperCase();
      return (m === 'PRESENT' || a === 'PRESENT');
    }).length;
    const absentCount = records.filter((r: any) => {
      const m = String(r.morningStatus || r.morning || '').trim().toUpperCase();
      const a = String(r.afternoonStatus || r.afternoon || '').trim().toUpperCase();
      return (m === 'ABSENT' || a === 'ABSENT');
    }).length;

    summarySection = [
      '',
      `'--- Summary ---'`,
      `'Total Records: ${totalRecords}'`,
      `'Present: ${presentCount}'`,
      `'Absent: ${absentCount}'`,
      `'Attendance Rate: ${((presentCount / totalRecords) * 100).toFixed(1)}%'`,
      '',
    ].map(line => `"${line.replace(/'/g, '"')}"`).join('\n');
  }

  // Join all rows with newlines, add BOM for Excel compatibility
  const csvContent = ['\uFEFF', ...rows.join('\n')].join('\n');

  return summarySection ? `${csvContent}\n${summarySection}` : csvContent;
}

/**
 * Generate printable A4 HTML report from historical attendance records.
 * Includes school header, attendance totals/percentages, compact table layout,
 * and @media print styles for clean PDF saving.
 * 
 * @param records - Filtered historical records
 * @param options - Report options (scope, academicYear, dateRange, schoolName, motto)
 * @returns A4 HTML string ready for printing/saving as PDF
 */
export function generateHistoricalPrintHtml(
  records: any[],
  options: {
    scope: string;
    academicYear?: string;
    dateRange?: [string, string];
    schoolName?: string;
    motto?: string;
    schoolPobox?: string;
    includeTotals: boolean;
    includeSignatureBlock: boolean;
  } = {}
): string {
  const {
    scope = 'full',
    academicYear,
    dateRange,
    schoolName = 'Munyaka Primary & Junior School',
    motto = 'Knowledge Is Power',
    schoolPobox = 'P.O BOX 5239-30100 ELDORET',
    includeTotals = true,
    includeSignatureBlock = true,
  } = options;

  // Determine date range for display
  let displayStartDate = '';
  let displayEndDate = '';
  let displayPeriod = '';

  if (dateRange && dateRange.length === 2) {
    displayStartDate = dateRange[0];
    displayEndDate = dateRange[1];
    displayPeriod = ` from ${displayStartDate} to ${displayEndDate}`;
  } else if (records.length > 0) {
    const dates = records.map((r: any) => r.date).filter((d: string) => d);
    if (dates.length > 0) {
      const sortedDates = [...new Set(dates)].sort();
      displayStartDate = sortedDates[0];
      displayEndDate = sortedDates[sortedDates.length - 1];
      displayPeriod = ` from ${displayStartDate} to ${displayEndDate}`;
    }
  } else {
    const today = new Date();
    displayStartDate = today.toISOString().split('T')[0];
    displayEndDate = today.toISOString().split('T')[0];
    displayPeriod = '';
  }

  // Calculate totals
  const totalRecords = records.length;
  const presentCount = records.filter((r: any) => {
    const m = String(r.morningStatus || r.morning || '').trim().toUpperCase();
    const a = String(r.afternoonStatus || r.afternoon || '').trim().toUpperCase();
    return (m === 'PRESENT' || a === 'PRESENT');
  }).length;
  const absentCount = records.filter((r: any) => {
    const m = String(r.morningStatus || r.morning || '').trim().toUpperCase();
    const a = String(r.afternoonStatus || r.afternoon || '').trim().toUpperCase();
    return (m === 'ABSENT' || a === 'ABSENT');
  }).length;
  const lateCount = records.filter((r: any) => {
    const m = String(r.morningStatus || r.morning || '').trim().toUpperCase();
    const a = String(r.afternoonStatus || r.afternoon || '').trim().toUpperCase();
    return (m === 'LATE' || a === 'LATE');
  }).length;
  const excusedCount = records.filter((r: any) => {
    const m = String(r.morningStatus || r.morning || '').trim().toUpperCase();
    const a = String(r.afternoonStatus || r.afternoon || '').trim().toUpperCase();
    return (m === 'EXCUSED' || a === 'EXCUSED');
  }).length;

  const totalSessionsMarked = totalRecords > 0 ? totalRecords * 2 : 0; // morning + afternoon per record
  const totalPresentCombined = presentCount; // Already counted individual present marks
  const attendancePct = totalSessionsMarked > 0 ? ((totalPresentCombined / totalSessionsMarked) * 100).toFixed(1) : '0.0';

  // Build table rows
  const formatCell = (status: any): string => {
    if (!status) return '-';
    const s = String(status).trim().toUpperCase();
    if (s.startsWith('P') || s === 'PRESENT') return 'P';
    if (s.startsWith('A') || s === 'ABSENT') return 'A';
    if (s.startsWith('L') || s === 'LATE') return 'L';
    if (s.startsWith('E') || s === 'EXCUSED') return 'E';
    return s.slice(0, 1) || '-';
  };

  const tableRows = records.map((record: any) => {
    const date = record.date || '';
    const adm = record.admissionNo || record.learnerId || 'N/A';
    const name = record.learnerName || record.name || 'Unknown';
    const grade = record.grade || record.gradeLevel || '';
    const stream = record.stream || '';
    const morning = formatCell(record.morningStatus || record.morning);
    const afternoon = formatCell(record.afternoonStatus || record.afternoon);
    const remarks = record.remarks || '';

    return `<tr>
      <td style="padding: 4px 6px; font-size: 10px; border: 1px solid #dee2e6;">${date}</td>
      <td style="padding: 4px 6px; font-size: 10px; border: 1px solid #dee2e6;">${adm}</td>
      <td style="padding: 4px 6px; font-size: 10px; border: 1px solid #dee2e6;">${name}</td>
      <td style="padding: 4px 6px; font-size: 10px; border: 1px solid #dee2e6;">${grade} ${stream || ''}</td>
      <td style="padding: 4px 6px; font-size: 10px; border: 1px solid #dee2e6; text-center;">${morning}</td>
      <td style="padding: 4px 6px; font-size: 10px; border: 1px solid #dee2e6; text-center;">${afternoon}</td>
      <td style="padding: 4px 6px; font-size: 10px; border: 1px solid #dee2e6;">${remarks || ''}</td>
    </tr>`;
  }).join('\\n');

  // Build the complete A4 printable HTML
  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Munyaka Attendance Report</title>
  <style>
    @media print {
      body * {
        visibility: hidden;
      }
      .print-section, .print-section * {
        visibility: visible;
      }
      .print-section {
        position: absolute;
        left: 0;
        top: 0;
        width: 210mm; /* A4 width */
        height: 297mm; /* A4 height */
        page-break-inside: avoid;
        font-size: 10px;
      }
      table { width: 100%; border-collapse: collapse; }
      th, td { border: 1px solid #dee2e6; padding: 4px 6px; font-size: 10px; }
      th { background-color: #e9ecef; }
      .no-print { display: none; }
    }
    
    @page {
      size: A4;
      margin: 15mm 10mm;
    }
    
    body {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      margin: 0;
      padding: 0;
      color: #333;
    }
    
    .report-header {
      text-align: center;
      margin-bottom: 20px;
      padding-bottom: 20px;
      border-bottom: 2px solid #e9ecef;
      margin-top: -15px;
    }
    
    .report-header h1 {
      font-size: 18px;
      font-weight: bold;
      color: #1a1a2e;
      margin-bottom: 4px;
    }
    
    .report-header p {
      font-size: 12px;
      color: #666;
    }
    
    .report-meta {
      display: flex;
      justify-content: space-between;
      margin: 15px 0;
      font-size: 11px;
      color: #666;
    }
    
    .report-meta span {
      text-align: center;
    }
    
    .report-meta span:first-child {
      border-right: 1px solid #dee2e6;
      padding-right: 15px;
    }
    
    .report-meta span:last-child {
      padding-left: 15px;
    }
    
    .school-info {
      text-align: center;
      margin: 20px 0;
      padding: 10px;
      background: #f8f9fa;
      border-radius: 8px;
      margin-bottom: 25px;
    }
    
    .school-info p {
      margin: 5px 0;
      font-size: 11px;
    }
    
    .attendance-summary {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
      gap: 15px;
      margin: 20px 0;
    }
    
    .summary-card {
      background: #fff;
      padding: 12px;
      border-radius: 6px;
      box-shadow: 0 2px 4px rgba(0,0,0,0.1);
      text-align: center;
    }
    
    .summary-card h3 {
      font-size: 11px;
      color: #666;
      margin-bottom: 4px;
    }
    
    .summary-card .value {
      font-size: 18px;
      font-weight: bold;
      color: #1a1a2e;
    }
    
    .summary-card .percentage {
      font-size: 12px;
      color: #666;
    }
    
    .compact-table {
      width: 100%;
      border-collapse: collapse;
      margin-top: 15px;
    }
    
    .compact-table th {
      background-color: #e9ecef;
      padding: 6px 4px;
      font-size: 9px;
      font-weight: bold;
      text-align: left;
      border: 1px solid #dee2e6;
    }
    
    .compact-table td {
      padding: 4px 3px;
      font-size: 9px;
      border: 1px solid #dee2e6;
    }
    
    .compact-table tr:nth-child(even) { background-color: #f8f9fa; }
    
    .status-P { color: #198754; font-weight: bold; }
    .status-A { color: #dc3545; font-weight: bold; }
    .status-L { color #ffc107; font-weight: bold; }
    .status-E { color #6c757d; font-weight: bold; }
  </style>
</head>
<body>
  <div class="print-section">
    <!-- School Header -->
    <div class="report-header">
      <h1>Munyaka Primary & Junior School</h1>
      <p>Quality Education for Bright Futures</p>
    </div>
    
    <!-- School Info -->
    <div class="school-info">
      <p><strong>P.O BOX 5239-30100 ELDORET</strong></p>
      <p><strong>Motto:</strong> Knowledge Is Power</p>
    </div>
    
    <!-- Report Meta -->
    <div class="report-meta">
      <span>${schoolName}</span>
      <span>${displayPeriod || 'Full Academic Year'}</span>
    </div>
    
    ${includeTotals ? `
    <!-- Attendance Summary -->
    <div class="attendance-summary">
      <div class="summary-card">
        <h3>Total Records</h3>
        <div class="value">${totalRecords}</div>
      </div>
      <div class="summary-card">
        <h3>Present</h3>
        <div class="value">${presentCount}</div>
        <div class="percentage">${attendancePct}%</div>
      </div>
      <div class="summary-card">
        <h3>Absent</h3>
        <div class="value">${absentCount}</div>
      </div>
      <div class="summary-card">
        <h3>Late</h3>
        <div class="value">${lateCount}</div>
      </div>
      <div class="summary-card">
        <h3>Excused</h3>
        <div class="value">${excusedCount}</div>
      </div>
    </div>
    ` : ''}
    
    <!-- Compact Table -->
    ${totalRecords > 0 ? `
    <h3 style="text-align: center; margin: 20px 0; font-size: 12px; color: #1a1a2e;">Attendance Register${displayPeriod}</h3>
    <table class="compact-table">
      <thead>
        <tr>
          <th>Date</th>
          <th>Adm No.</th>
          <th>Learner Name</th>
          <th>Grade/Stream</th>
          <th style="text-align:center;">Morning</th>
          <th style="text-align:center;">Afternoon</th>
          <th>Remarks</th>
        </tr>
      </thead>
      <tbody>
        ${tableRows}
      </tbody>
    </table>
    ` : ''}
    
    ${includeSignatureBlock ? `
    <!-- Signature/Stamp Block -->
    <div style="margin-top: 30px; padding-top: 20px; border-top: 1px solid #dee2e6; text-align: center; font-size: 10px; color: #666;">
      <p>Class Teacher: ________________________ Date: ______________</p>
      <p>Headteacher: ________________________ Date: ______________</p>
      <p>Stamp: ________________________</p>
    </div>
    ` : ''}
  </div>
</body>
</html>`;

  return html;
}

/**
 * Export historical records as downloadable CSV file.
 * 
 * @param records - Filtered historical records
 * @param options - Export options
 * @returns URL object for the downloaded file
 */
export function exportHistoricalCsv(
  records: any[],
  options: {
    filename?: string;
    includeHeaders: boolean;
    scope: string;
    academicYear?: string;
    dateRange?: [string, string];
    title?: string;
  } = {}
): URL {
  const {
    filename = `Munyaka_Attendance_${new Date().getFullYear()}_FullYear.csv`,
    includeHeaders = true,
    scope = 'full',
    academicYear,
    dateRange,
    title = 'Munyaka Attendance Records',
  } = options;

  const csvContent = generateHistoricalCsv(records, {
    includeHeaders,
    scope,
    academicYear,
    dateRange,
    title,
  });

  // Create blob with UTF-8 BOM for Excel compatibility
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);

  // Set download link attributes
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);

  return url;
}

/**
 * Open printable A4 report in new window for printing/saving as PDF.
 * 
 * @param records - Filtered historical records
 * @param options - Report options
 */
export function openHistoricalPrintReport(
  records: any[],
  options: {
    schoolName?: string;
    motto?: string;
    schoolPobox?: string;
    includeTotals: boolean;
    includeSignatureBlock: boolean;
  } = {}
): void {
  const {
    schoolName = 'Munyaka Primary & Junior School',
    motto = 'Knowledge Is Power',
    schoolPobox = 'P.O BOX 5239-30100 ELDORET',
    includeTotals = true,
    includeSignatureBlock = true,
  } = options;

  const html = generateHistoricalPrintHtml(records, {
    scope: 'yearly',
    academicYear: 'All Years',
    includeTotals,
    includeSignatureBlock,
    schoolName,
    motto,
    schoolPobox,
  });

  // Open in new window for printing
  const printWindow = window.open('', '_blank');
  if (printWindow) {
    printWindow.document.write(html);
    printWindow.document.close();
    printWindow.print();
  } else {
    // Fallback: create invisible element and trigger print
    const printDiv = document.createElement('div');
    printDiv.innerHTML = html;
    printDiv.style.position = 'fixed';
    printDiv.style.left = '-9999px';
    printDiv.style.top = '-9999px';
    document.body.appendChild(printDiv);
    printDiv.print();
    document.body.removeChild(printDiv);
  }
}

/**
 * Derive grade level from a grade string, normalizing common formats.
 */
export function normalizeGrade(grade: string): string {
  if (!grade) return '';
  
  const normalized = String(grade).trim().toUpperCase();
  
  // Map common variations
  const gradeMap: Record<string, string> = {
    'PP1': 'PP1',
    'PP2': 'PP2',
    'PRE-PRIMARY 1': 'PP1',
    'PRE-PRIMARY 2': 'PP2',
    'GRADE 1': 'Grade 1',
    'GRADE 2': 'Grade 2',
    'GRADE 3': 'Grade 3',
    'GRADE 4': 'Grade 4',
    'GRADE 5': 'Grade 5',
    'GRADE 6': 'Grade 6',
    'GRADE 7': 'Grade 7',
    'GRADE 8': 'Grade 8',
    'GRADE 9': 'Grade 9',
  };
  
  return gradeMap[normalized] || normalized;
}

/**
 * Get available academic years from stored data.
 * Checks localStorage for stored years and returns sorted unique years.
 */
export function getStoredAcademicYears(): string[] {
  try {
    const yearsSet = new Set<string>();
    
    // Check various localStorage keys for year data
    const keys = [
      'munyaka_attendance_records',
      'roll_call_records',
      'school_attendance_v1',
    ];
    
    for (const key of keys) {
      const raw = localStorage.getItem(key);
      if (!raw) continue;
      
      let parsed: any;
      try {
        parsed = JSON.parse(raw);
      } catch (e) {
        continue;
      }
      
      // Extract years from records
      if (Array.isArray(parsed)) {
        parsed.forEach((record: any) => {
          if (record.date) {
            const year = new Date(record.date).getFullYear();
            yearsSet.add(String(year));
          }
        });
      } else if (parsed && typeof parsed === 'object') {
        const entries = Object.entries(parsed);
        for (const [, value] of entries) {
          if (value && typeof value === 'object') {
            if (value.date) {
              const year = new Date(value.date).getFullYear();
              yearsSet.add(String(year));
            }
          }
        }
      }
    }
    
    return Array.from(yearsSet).sort((a, b) => Number(a) - Number(b));
  } catch (error) {
    console.error('Error getting stored academic years:', error);
    return [];
  }
}

/**
 * Check if historical records exist for a specific date.
 * 
 * @param dateStr - Date string in YYYY-MM-DD format
 * @returns Boolean indicating if records exist for the date
 */
export function hasRecordsForDate(dateStr: string): boolean {
  try {
    const raw = localStorage.getItem('roll_call_records');
    if (!raw) return false;
    
    let parsed: any;
    try {
      parsed = JSON.parse(raw);
    } catch (e) {
      return false;
    }
    
    if (Array.isArray(parsed)) {
      return parsed.some((record: any) => record.date === dateStr);
    } else if (parsed && typeof parsed === 'object') {
      return Object.values(parsed).some((record: any) => record?.date === dateStr);
    }
    
    return false;
  } catch (error) {
    console.error('Error checking records for date:', error);
    return false;
  }
}

/**
 * Get the count of historical records by academic year.
 * 
 * @returns Object mapping academic year strings to record counts
 */
export function getRecordsByAcademicYear(): Record<string, number> {
  try {
    const records = loadHistoricalRecordsFromLocalStorage();
    const yearCounts: Record<string, number> = {};
    
    records.forEach((record: any) => {
      const ay = record.academicYear || deriveAcademicYear(record.date || '');
      yearCounts[ay] = (yearCounts[ay] || 0) + 1;
    });
    
    return yearCounts;
  } catch (error) {
    console.error('Error getting records by academic year:', error);
    return {};
  }
}

/**
 * Get unique grades from historical records.
 * 
 * @returns Sorted array of unique grade strings
 */
export function getUniqueGradesFromRecords(): string[] {
  try {
    const records = loadHistoricalRecordsFromLocalStorage();
    const gradeSet = new Set<string>();
    
    records.forEach((record: any) => {
      const grade = record.grade || record.gradeLevel || '';
      if (grade && String(grade).trim()) {
        gradeSet.add(String(grade).trim().toUpperCase());
      }
    });
    
    return Array.from(gradeSet).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  } catch (error) {
    console.error('Error getting unique grades:', error);
    return [];
  }
}

/**
 * Get unique streams from historical records.
 * 
 * @returns Sorted array of unique stream strings
 */
export function getUniqueStreamsFromRecords(): string[] {
  try {
    const records = loadHistoricalRecordsFromLocalStorage();
    const streamSet = new Set<string>();
    
    records.forEach((record: any) => {
      const stream = record.stream || '';
      if (stream && String(stream).trim()) {
        streamSet.add(String(stream).trim());
      }
    });
    
    return Array.from(streamSet).sort();
  } catch (error) {
    console.error('Error getting unique streams:', error);
    return [];
  }
}

/**
 * Merge historical records from localStorage and Firestore.
 * Prioritizes localStorage data, then merges Firestore records without overwriting.
 * 
 * @param firestoreRecords - Records from Firestore
 * @returns Merged array of records
 */
export function mergeHistoricalRecords(
  firestoreRecords: any[] = []
): any[] {
  // Load existing localStorage records
  const localRecords = loadHistoricalRecordsFromLocalStorage();
  
  // Create a map of local records keyed by date for easy merging
  const localMap = new Map<string, any>();
  localRecords.forEach((record: any) => {
    const dateKey = record.date || '';
    if (dateKey && !localMap.has(dateKey)) {
      localMap.set(dateKey, record);
    }
  });
  
  // Merge Firestore records, only adding dates not already present in localStorage
  firestoreRecords.forEach((record: any) => {
    const dateKey = record.date || '';
    if (dateKey && !localMap.has(dateKey)) {
      // Add derived fields
      record.academicYear = deriveAcademicYear(dateKey);
      record.term = deriveTerm(dateKey);
      localMap.set(dateKey, record);
    }
  });
  
  // Convert map back to array, sorted by date descending
  const merged = Array.from(localMap.values())
    .sort((a: any, b: any) => new Date(b.date).getTime() - new Date(a.date).getTime());
  
  return merged;
}

/**
 * Export historical records as Print-optimized PDF-ready HTML.
 * This is a specialized version of the print HTML generator that focuses
 * on the core table data without the full report layout, useful for
 * quick PDF generation from React contexts.
 * 
 * @param records - Filtered historical records
 * @returns HTML string optimized for PDF generation
 */
export function generatePdfOptimizedHtml(records: any[]): string {
  // Format cell helper
  const formatCell = (status: any): string => {
    if (!status) return '-';
    const s = String(status).trim().toUpperCase();
    if (s.startsWith('P') || s === 'PRESENT') return 'P';
    if (s.startsWith('A') || s === 'ABSENT') return 'A';
    if (s.startsWith('L') || s === 'LATE') return 'L';
    if (s.startsWith('E') || s === 'EXCUSED') return 'E';
    return s.slice(0, 1) || '-';
  };

  // Build table rows optimized for PDF
  const tableRows = records.slice(0, 100).map((record: any) => { // Limit to 100 for PDF
    const date = record.date || '';
    const adm = record.admissionNo || record.learnerId || 'N/A';
    const name = record.learnerName || record.name || 'Unknown';
    const grade = record.grade || record.gradeLevel || '';
    const stream = record.stream || '';
    const morning = formatCell(record.morningStatus || record.morning);
    const afternoon = formatCell(record.afternoonStatus || record.afternoon);
    const remarks = record.remarks || '';

    return `<tr>
      <td style="padding: 4px 6px; border: 1px solid #dee2e6; font-size: 9px;">${date}</td>
      <td style="padding: 4px 6px; border: 1px solid #dee2e6; font-size: 9px; font-family: monospace;">${adm}</td>
      <td style="padding: 4px 6px; border: 1px solid #dee2e6; font-size: 9px;">${name}</td>
      <td style="padding: 4px 6px; border: 1px solid #dee2e6; font-size: 9px;">${grade} ${stream || ''}</td>
      <td style="padding: 4px 6px; border: 1px solid #dee2e6; font-size: 9px; text-align: center;">${morning}</td>
      <td style="padding: 4px 6px; border: 1px solid #dee2e6; font-size: 9px; text-align: center;">${afternoon}</td>
      <td style="padding: 4px 6px; border: 1px solid #dee2e6; font-size: 9px;">${remarks || ''}</td>
    </tr>`;
  }).join('\\n');

  return `<html><body>
    <h3 style="margin: 10px 0; font-size: 12px; color: #1a1a2e;">Munyaka Attendance Records</h3>
    <table style="width: 100%; border-collapse: collapse; font-size: 9px;">
      <thead>
        <tr>
          <th style="padding: 4px 6px; border: 1px solid #dee2e6; font-size: 9px; font-weight: bold; text-align: left;">Date</th>
          <th style="padding: 4px 6px; border: 1px solid #dee2e6; font-size: 9px; font-weight: bold; text-align: center;">Adm No.</th>
          <th style="padding: 4px 6px; border: 1px solid #dee2e6; font-size: 9px; font-weight: bold; text-align: left;">Learner Name</th>
          <th style="padding: 4px 6px; border: 1px solid #dee2e6; font-size: 9px; font-weight: bold; text-align: left;">Grade/Stream</th>
          <th style="padding: 4px 6px; border: 1px solid #dee2e6; font-size: 9px; font-weight: bold; text-align: center;">Morning</th>
          <th style="padding: 4px 6px; border: 1px solid #dee2e6; font-size: 9px; font-weight: bold; text-align: center;">Afternoon</th>
          <th style="padding: 4px 6px; border: 1px solid #dee2e6; font-size: 9px; font-weight: bold; text-align: left;">Remarks</th>
        </tr>
      </thead>
      <tbody>
        ${tableRows}
      </tbody>
    </table>
    <p style="margin: 20px 0; font-size: 10px; color: #666;">Generated via Munyaka Portal • ${new Date().toLocaleDateString()}</p>
  </body></html>`;
}