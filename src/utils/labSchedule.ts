/**
 * Local-first ICT Lab Timetable & Schedules data layer.
 *
 * Every read here is a SYNCHRONOUS localStorage read — no Firestore
 * listeners, no network calls, no loading state. The dedicated Lab
 * Timetable view (sidebar menu item, dashboard quick link, and the
 * `?view=ict-lab` timetable view) hydrates from this module on mount so
 * it opens instantaneously with zero extra cloud reads.
 *
 * Sources, in order:
 *   1. Dedicated lab slots (`munyaka_ict_lab_schedule`) added from the
 *      dashboard / dedicated view quick-add forms.
 *   2. ICT/computer lessons already in the class timetable allocations
 *      (`munyaka_timetable_allocations`), filtered to lab sessions only —
 *      this keeps Lab Timetable & Schedules strictly separate from the
 *      general Class Timetable.
 */

export const LAB_SCHEDULE_STORAGE_KEY = 'munyaka_ict_lab_schedule';
export const TIMETABLE_ALLOCATIONS_STORAGE_KEY = 'munyaka_timetable_allocations';

export const LAB_DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'] as const;

export const LAB_DAY_ORDER: Record<string, number> = {
  Monday: 0,
  Tuesday: 1,
  Wednesday: 2,
  Thursday: 3,
  Friday: 4,
  Saturday: 5,
  Sunday: 6,
};

export type LabSlot = {
  id: string;
  day: string;
  time: string;
  classLabel: string;
  topic: string;
  source: 'lab' | 'timetable';
};

export type NewLabSlotInput = {
  day: string;
  time: string;
  classLabel: string;
  topic?: string;
};

function safeParseArray(raw: string | null): any[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/**
 * Read every lab schedule slot from local storage, synchronously.
 * `teacherName` (optional) also surfaces the signed-in ICT teacher's own
 * timetable lessons, matching the dashboard card behaviour.
 */
export function readLabSlotsFromStorage(teacherName?: string): LabSlot[] {
  const slots: LabSlot[] = [];

  // 1) Dedicated lab schedule slots
  try {
    const parsed = safeParseArray(localStorage.getItem(LAB_SCHEDULE_STORAGE_KEY));
    parsed.forEach((s: any, idx: number) => {
      if (!s || typeof s !== 'object') return;
      slots.push({
        id: String(s.id || `lab-${idx}`),
        day: String(s.day || 'Monday'),
        time: String(s.time || s.slot || ''),
        classLabel: String(s.classLabel || s.class || ''),
        topic: String(s.topic || s.subject || s.sessionType || 'ICT Lab Session'),
        source: 'lab',
      });
    });
  } catch {
    /* localStorage unavailable — render the empty state */
  }

  // 2) ICT/computer lessons from the class timetable allocations
  try {
    const parsed = safeParseArray(localStorage.getItem(TIMETABLE_ALLOCATIONS_STORAGE_KEY));
    const teacherLower = String(teacherName || '').trim().toLowerCase();
    parsed.forEach((a: any, idx: number) => {
      if (!a || typeof a !== 'object') return;
      const subject = String(a.subject || '').toLowerCase();
      const isIctSubject =
        subject.includes('ict') ||
        subject.includes('computer') ||
        subject.includes('digital') ||
        subject.includes('coding');
      const isOwnLesson =
        teacherLower.length > 0 &&
        String(a.teacher || '').trim().toLowerCase() === teacherLower;
      if (!isIctSubject && !isOwnLesson) return;
      slots.push({
        id: String(a.id || `tt-${idx}`),
        day: String(a.day || 'Monday'),
        time: String(a.slotId || ''),
        classLabel: String(a.classKey || ''),
        topic: String(a.subject || 'ICT Lab Session'),
        source: 'timetable',
      });
    });
  } catch {
    /* localStorage unavailable — render the empty state */
  }

  slots.sort((a, b) => {
    const dayDiff = (LAB_DAY_ORDER[a.day] ?? 99) - (LAB_DAY_ORDER[b.day] ?? 99);
    if (dayDiff !== 0) return dayDiff;
    return a.time.localeCompare(b.time);
  });
  return slots;
}

/**
 * Persist a new dedicated lab slot to local storage (local-first write —
 * the universal sync interceptor queues it for Firestore in the
 * background; this function itself performs no cloud reads or writes).
 * Returns the refreshed slot list, or null when the input is incomplete.
 */
export function addLabSlotToStorage(input: NewLabSlotInput): LabSlot[] | null {
  const day = String(input.day || '').trim();
  const time = String(input.time || '').trim();
  const classLabel = String(input.classLabel || '').trim();
  const topic = String(input.topic || '').trim() || 'ICT Lab Session';
  if (!day || !time || !classLabel) return null;

  try {
    const existing = safeParseArray(localStorage.getItem(LAB_SCHEDULE_STORAGE_KEY));
    existing.push({
      id: `lab-${Date.now()}`,
      day,
      time,
      classLabel,
      topic,
      createdAt: new Date().toISOString(),
    });
    localStorage.setItem(LAB_SCHEDULE_STORAGE_KEY, JSON.stringify(existing));
  } catch {
    /* quota / private mode — the in-memory refresh below still runs */
  }
  return readLabSlotsFromStorage();
}
