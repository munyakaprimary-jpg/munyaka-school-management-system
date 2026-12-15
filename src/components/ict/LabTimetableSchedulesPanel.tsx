import React from 'react';
import { useNavigate } from 'react-router-dom';
import { Calendar, Plus, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  LAB_DAYS,
  LAB_SCHEDULE_STORAGE_KEY,
  TIMETABLE_ALLOCATIONS_STORAGE_KEY,
  addLabSlotToStorage,
  readLabSlotsFromStorage,
  type LabSlot,
} from '@/utils/labSchedule';

interface LabTimetableSchedulesPanelProps {
  /** Signed-in teacher name — their own timetable lessons also surface as lab sessions. */
  teacherName?: string;
  /** When true the panel shows every slot; otherwise it previews the first 8 (dashboard card). */
  full?: boolean;
  /** Optional extra class names for the outer card. */
  className?: string;
}

/**
 * Lab Timetable & Schedules panel — used by the dedicated Lab Timetable
 * & Schedules view (ICT sidebar menu item) and the full weekly schedule
 * view. It is intentionally NOT embedded in the ICT teacher dashboard,
 * which keeps only the hardware/lab-status summary.
 *
 * Local-first by construction: slots hydrate synchronously from
 * localStorage on mount (`useState(() => readLabSlotsFromStorage())`),
 * so the menu opens instantaneously with zero spinner delay and zero
 * extra Firestore reads. A storage listener + light interval keep the
 * list fresh when slots are added elsewhere (e.g. the class timetable).
 */
export default function LabTimetableSchedulesPanel({
  teacherName,
  full = false,
  className = '',
}: LabTimetableSchedulesPanelProps) {
  const navigate = useNavigate();
  const [labSlots, setLabSlots] = React.useState<LabSlot[]>(() => readLabSlotsFromStorage(teacherName));
  const [isAddLabSlotOpen, setIsAddLabSlotOpen] = React.useState(false);
  const [newLabSlot, setNewLabSlot] = React.useState({ day: 'Monday', time: '', classLabel: '', topic: '' });

  const refreshLabSlots = React.useCallback(() => {
    setLabSlots(readLabSlotsFromStorage(teacherName));
  }, [teacherName]);

  React.useEffect(() => {
    const handleStorageChange = (e: StorageEvent) => {
      if (!e.key || e.key === LAB_SCHEDULE_STORAGE_KEY || e.key === TIMETABLE_ALLOCATIONS_STORAGE_KEY) {
        refreshLabSlots();
      }
    };
    window.addEventListener('storage', handleStorageChange);
    const interval = setInterval(refreshLabSlots, 3000);
    return () => {
      window.removeEventListener('storage', handleStorageChange);
      clearInterval(interval);
    };
  }, [refreshLabSlots]);

  const handleAddLabSlot = (e: React.FormEvent) => {
    e.preventDefault();
    const refreshed = addLabSlotToStorage(newLabSlot);
    if (!refreshed) return;
    setLabSlots(refreshed);
    setNewLabSlot({ day: 'Monday', time: '', classLabel: '', topic: '' });
    setIsAddLabSlotOpen(false);
  };

  const visibleSlots = full ? labSlots : labSlots.slice(0, 8);

  return (
    <div className={`border border-slate-200/80 shadow-sm rounded-2xl bg-white p-5 sm:p-6 space-y-4 min-w-0 ${className}`}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="text-base font-bold text-slate-900 flex items-center gap-2 min-w-0">
          <Calendar className="w-5 h-5 text-blue-700 shrink-0" /> <span className="truncate">Lab Timetable &amp; Schedules</span>
        </h3>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <Button
            type="button"
            onClick={() => setIsAddLabSlotOpen(prev => !prev)}
            variant="outline"
            size="sm"
            className="text-xs font-bold rounded-xl"
          >
            <Plus className="w-3.5 h-3.5 mr-1.5" /> Add Lab Slot
          </Button>
          <Button
            type="button"
            onClick={() => navigate('/timetable?view=ict-lab')}
            variant="outline"
            size="sm"
            className="text-xs font-bold rounded-xl"
          >
            Open Full Schedule
          </Button>
        </div>
      </div>

      {isAddLabSlotOpen && (
        <form onSubmit={handleAddLabSlot} className="rounded-2xl border border-blue-100 bg-blue-50/60 p-4 space-y-3">
          <div className="flex items-center justify-between gap-3">
            <p className="text-sm font-bold text-slate-900">Add a lab schedule slot</p>
            <button
              type="button"
              onClick={() => setIsAddLabSlotOpen(false)}
              className="w-7 h-7 shrink-0 rounded-full bg-white border border-slate-200 text-slate-600 flex items-center justify-center hover:bg-slate-50"
              aria-label="Close add lab slot form"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="space-y-1">
              <label className="text-[11px] font-bold uppercase tracking-wider text-slate-500" htmlFor="ict-lab-slot-day">Day</label>
              <select
                id="ict-lab-slot-day"
                value={newLabSlot.day}
                onChange={(e) => setNewLabSlot(prev => ({ ...prev, day: e.target.value }))}
                className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm font-semibold text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600"
              >
                {LAB_DAYS.map(day => (
                  <option key={day} value={day}>{day}</option>
                ))}
              </select>
            </div>
            <div className="space-y-1">
              <label className="text-[11px] font-bold uppercase tracking-wider text-slate-500" htmlFor="ict-lab-slot-time">Time Slot</label>
              <input
                id="ict-lab-slot-time"
                type="text"
                value={newLabSlot.time}
                onChange={(e) => setNewLabSlot(prev => ({ ...prev, time: e.target.value }))}
                placeholder="e.g. 09:00 - 09:40"
                className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm font-semibold text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600"
                required
              />
            </div>
            <div className="space-y-1">
              <label className="text-[11px] font-bold uppercase tracking-wider text-slate-500" htmlFor="ict-lab-slot-class">Class / Grade</label>
              <input
                id="ict-lab-slot-class"
                type="text"
                value={newLabSlot.classLabel}
                onChange={(e) => setNewLabSlot(prev => ({ ...prev, classLabel: e.target.value }))}
                placeholder="e.g. Grade 4 Green"
                className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm font-semibold text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600"
                required
              />
            </div>
            <div className="space-y-1">
              <label className="text-[11px] font-bold uppercase tracking-wider text-slate-500" htmlFor="ict-lab-slot-topic">Topic / Session Type</label>
              <input
                id="ict-lab-slot-topic"
                type="text"
                value={newLabSlot.topic}
                onChange={(e) => setNewLabSlot(prev => ({ ...prev, topic: e.target.value }))}
                placeholder="e.g. Typing Basics"
                className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm font-semibold text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-end gap-2">
            <Button type="button" variant="ghost" onClick={() => setIsAddLabSlotOpen(false)} className="rounded-xl font-bold text-slate-600 text-xs">
              Cancel
            </Button>
            <Button type="submit" className="rounded-xl bg-blue-700 hover:bg-blue-600 text-white font-bold text-xs px-4">
              <Plus className="w-3.5 h-3.5 mr-1.5" /> Save Lab Slot
            </Button>
          </div>
        </form>
      )}

      {labSlots.length === 0 ? (
        <div className="p-6 sm:p-8 text-center bg-slate-50 rounded-2xl border border-slate-100 space-y-3">
          <p className="text-sm font-semibold text-slate-700">No lab schedule slots yet</p>
          <p className="text-xs text-slate-500 leading-relaxed max-w-md mx-auto">
            Add a computer lab slot locally, or schedule an ICT lesson in the class timetable and it will appear here automatically.
          </p>
          <Button
            type="button"
            onClick={() => setIsAddLabSlotOpen(true)}
            className="rounded-xl bg-blue-700 hover:bg-blue-600 text-white font-bold text-xs px-4"
          >
            <Plus className="w-3.5 h-3.5 mr-1.5" /> Add Lab Schedule Slot
          </Button>
        </div>
      ) : (
        <div className="space-y-1.5 max-h-80 overflow-y-auto pr-1 min-w-0">
          {visibleSlots.map(slot => (
            <div key={slot.id} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-xl bg-slate-50 border border-slate-100 px-3 py-2.5 min-w-0">
              <span className="shrink-0 inline-flex items-center rounded-full bg-blue-700 text-white px-2 py-0.5 text-[11px] font-bold whitespace-nowrap">
                {slot.day}
              </span>
              <span className="shrink-0 text-xs font-bold text-slate-800 whitespace-nowrap">{slot.time || '—'}</span>
              <span className="flex-1 min-w-0 truncate text-sm font-semibold text-slate-800" title={slot.classLabel}>
                {slot.classLabel || 'ICT Lab'}
              </span>
              <span className="flex-1 min-w-0 truncate text-xs text-slate-500" title={slot.topic}>
                {slot.topic}
              </span>
            </div>
          ))}
          {!full && labSlots.length > 8 && (
            <p className="text-[11px] font-semibold text-slate-500 pt-1">
              Showing 8 of {labSlots.length} lab sessions — open the full schedule to see all.
            </p>
          )}
        </div>
      )}
    </div>
  );
}
