import React from 'react';
import { Calendar } from 'lucide-react';
import LabTimetableSchedulesPanel from '@/components/ict/LabTimetableSchedulesPanel';
import { readLabSlotsFromStorage } from '@/utils/labSchedule';

/**
 * Dedicated Lab Timetable & Schedules view for the ICT teacher portal.
 *
 * Reached from the ICT sidebar menu item ("Lab Timetable & Schedules",
 * calendar icon) and the ICT dashboard quick-link button. This is a
 * lab-scoped view only — it is kept strictly separate from the general
 * Class Timetable (`/timetable`).
 *
 * Local-first rendering: the slot count and the panel hydrate
 * synchronously from localStorage on mount — no spinner, no Firestore
 * reads. The panel's "Open Full Schedule" button opens the full weekly
 * lab schedule (`/timetable?view=ict-lab`).
 */
export default function LabTimetableSchedules() {
  const teacherName = React.useMemo(() => {
    try {
      const stored = JSON.parse(localStorage.getItem('munyaka_current_user') || '{}');
      return String(stored?.name || stored?.fullName || '');
    } catch {
      return '';
    }
  }, []);

  // Synchronous local hydration for the header summary — zero cloud reads.
  const [slotCount, setSlotCount] = React.useState<number>(() => readLabSlotsFromStorage(teacherName).length);

  React.useEffect(() => {
    const refresh = () => setSlotCount(readLabSlotsFromStorage(teacherName).length);
    window.addEventListener('storage', refresh);
    const interval = setInterval(refresh, 3000);
    return () => {
      window.removeEventListener('storage', refresh);
      clearInterval(interval);
    };
  }, [teacherName]);

  return (
    <div className="p-4 md:p-8 space-y-6 max-w-7xl mx-auto w-full font-sans">
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 bg-gradient-to-r from-blue-700 via-indigo-700 to-purple-800 p-4 sm:p-6 rounded-3xl shadow-sm text-white">
        <div className="space-y-1 min-w-0">
          <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-white/20 text-white text-xs font-bold uppercase tracking-wider border border-white/25">
            <Calendar size={14} /> ICT Lab &amp; Devices Management Hub
          </div>
          <h1 className="text-2xl sm:text-3xl font-black tracking-tight break-words">
            Lab Timetable &amp; Schedules
          </h1>
          <p className="text-blue-100 text-sm">
            Computer lab sessions only — rendered instantly from local data, separate from the general Class Timetable.
          </p>
        </div>
        <div className="flex flex-wrap gap-2 shrink-0" aria-label="Lab schedule summary">
          <span className="inline-flex items-center rounded-full bg-white/15 border border-white/25 px-3 py-1.5 text-xs font-bold whitespace-nowrap">
            {slotCount} {slotCount === 1 ? 'Lab Session' : 'Lab Sessions'}
          </span>
        </div>
      </div>

      <LabTimetableSchedulesPanel teacherName={teacherName} full />
    </div>
  );
}
