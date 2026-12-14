// Normalize grade strings: "Grade 4" -> "grade-4", "Grade 6" -> "grade-6"
export function normalizeGrade(grade: string): string {
  const g = String(grade || '').trim();
  // Handle "Grade X" pattern
  const gradeMatch = g.match(/^grade\s*(\d+)/i);
  if (gradeMatch) {
    return `grade-${gradeMatch[1]}`;
  }
  // Handle "X" only
  const justNum = g.replace(/^grade\s*/i, '').trim();
  if (/^\d+$/.test(justNum)) {
    return `grade-${justNum}`;
  }
  // Fallback: lowercase and replace spaces
  return g.toLowerCase().replace(/\s+/g, '-');
}

// Normalize stream name: "Blue" -> "blue", "Mercury" -> "mercury"
export function normalizeStream(stream: string): string {
  const s = String(stream || '').trim();
  return s.toLowerCase().replace(/\s+/g, '-');
}

// Normalize subject name: "Mathematics" -> "mathematics", "Science & Technology" -> "science-technology"
export function normalizeSubject(subject: string): string {
  const s = String(subject || '').trim();
  return s.toLowerCase()
    .replace(/[&\/+(),]/g, '-')
    .replace(/[^\w-]/g, '-')
    .replace(/_+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
}

// Normalize exam name: "MidTerm" -> "mid-term", "Term 1" -> "term-1"
export function normalizeExam(exam: string): string {
  const s = String(exam || '').trim();
  return s.toLowerCase()
    .replace(/\s+/g, '-')
    .replace(/[^\w-]/g, '-')
    .replace(/_+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
}

// Normalize term name: "Term 1" -> "term-1"
export function normalizeTerm(term: string): string {
  const s = String(term || '').trim();
  return s.toLowerCase()
    .replace(/\s+/g, '-')
    .replace(/[^\w-]/g, '-')
    .replace(/_+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
}

// Normalize staff name/slug for check-in IDs.
// SINGLE slug rule for the whole app: lowercase, every run of
// non-alphanumeric characters collapses to one '-', leading/trailing
// dashes trimmed. The localStorage mirror key
// (`munyaka_checkin_<date>_<slug>`), the Firestore doc id
// (`schools/{schoolId}/checkins/{date}_{slug}`) and the snapshot
// builder's key scan all derive from this one function — previously
// the check-in hook inlined a stricter variant while this helper only
// replaced whitespace, so names with punctuation (e.g. "O'Brien",
// "Mary-Anne W.") produced DIFFERENT local vs Firestore keys and the
// same person could land in two documents.
export function normalizeStaffSlug(staffIdOrName: string): string {
  const s = String(staffIdOrName || '').trim();
  return s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

// Create attendance document key: {date}_{gradeSlug}_{streamSlug}
// e.g., "2024-10-30_grade-4_mercury"
export function attendanceKey(date: string, grade: string, stream: string): string {
  const datePart = date.replace(/[^0-9]/g, ''); // ensure clean date
  const gradePart = normalizeGrade(grade);
  const streamPart = normalizeStream(stream);
  return `${datePart}_${gradePart}_${streamPart}`;
}

// Create marks document key: {termSlug}_{examSlug}_{gradeSlug}_{streamSlug}_{subjectSlug}
// e.g., "term-1_mid-term_grade-4_mercury_mathematics"
export function marksKey(
  term: string,
  exam: string,
  grade: string,
  stream: string,
  subject: string
): string {
  const termPart = normalizeTerm(term);
  const examPart = normalizeExam(exam);
  const gradePart = normalizeGrade(grade);
  const streamPart = normalizeStream(stream);
  const subjectPart = normalizeSubject(subject);
  return `${termPart}_${examPart}_${gradePart}_${streamPart}_${subjectPart}`;
}

// Create check-in document key: {date}_{staffSlug}
// e.g., "2024-10-30_john-odihambo"
export function checkInKey(date: string, staffIdOrName: string): string {
  const datePart = date.replace(/[^0-9]/g, ''); // ensure clean date
  const staffPart = normalizeStaffSlug(staffIdOrName);
  return `${datePart}_${staffPart}`;
}

// Normalize admission number for use as record key within subcollection records map
// e.g., "ADM-2024-001" -> "adm-2024-001"
export function admissionNoToRecordKey(admissionNo: string): string {
  const s = String(admissionNo || '').trim();
  return s.toLowerCase().replace(/[^a-z0-9_-]/g, '-').replace(/_+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
}

// Extract grade and stream from an attendance or marks document key
// Returns { grade: string, stream: string } or null
export function parseAttendanceKey(key: string): { grade: string; stream: string } | null {
  const match = key.match(/^(\d{4}-[0-9_-]+)_grade-([\w-]+)_([\w-]+)$/);
  if (!match) return null;
  return { grade: `Grade ${match[2]}`, stream: match[3] };
}

export function parseMarksKey(key: string): {
  term: string;
  exam: string;
  grade: string;
  stream: string;
  subject: string;
} | null {
  const match = key.match(
    /^([\w-]+)_([\w-]+)_grade-([\w-]+)_([\w-]+)_([\w-]+)$/
  );
  if (!match) return null;
  return {
    term: match[1],
    exam: match[2],
    grade: `Grade ${match[3]}`,
    stream: match[4],
    subject: match[5],
  };
}

export function parseCheckInKey(key: string): { date: string; staffName: string } | null {
  const match = key.match(/^(\d{4}-[0-9_-]+)_([\w-]+)$/);
  if (!match) return null;
  return { date: match[1], staffName: match[2] };
}