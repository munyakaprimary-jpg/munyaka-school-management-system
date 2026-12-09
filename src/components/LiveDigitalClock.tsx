import React, { useEffect, useState } from 'react';
import { Clock } from 'lucide-react';

// ─────────────────────────────────────────────────────────────────────────────
// LiveDigitalClock
// ─────────────────────────────────────────────────────────────────────────────
// Self-contained real-time digital clock. Ticks every second (interval is
// cleaned up on unmount) and renders in East Africa Time (Africa/Nairobi),
// falling back to the local system clock if the timezone is unavailable.
// Digits use tabular-nums so the display never jitters as seconds change.

const TIME_ZONE = 'Africa/Nairobi';

const formatTime = (date: Date): string => {
  try {
    return new Intl.DateTimeFormat('en-US', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: true,
      timeZone: TIME_ZONE,
    }).format(date);
  } catch {
    return date.toLocaleTimeString('en-US', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: true,
    });
  }
};

const formatDate = (date: Date): string => {
  try {
    return new Intl.DateTimeFormat('en-US', {
      weekday: 'long',
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      timeZone: TIME_ZONE,
    }).format(date);
  } catch {
    return date.toLocaleDateString('en-US', {
      weekday: 'long',
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    });
  }
};

export const LiveDigitalClock: React.FC<{ className?: string }> = ({ className = '' }) => {
  const [now, setNow] = useState<Date>(() => new Date());

  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(timer);
  }, []);

  return (
    <div
      className={`inline-flex items-center gap-2.5 px-4 py-2 rounded-full bg-slate-900/60 border border-amber-500/30 backdrop-blur-sm shadow-lg shadow-black/20 ${className}`}
      role="timer"
      aria-label={`Current time ${formatTime(now)}, ${formatDate(now)}`}
    >
      {/* Live indicator */}
      <span className="relative flex h-2 w-2 shrink-0">
        <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75" />
        <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-400" />
      </span>

      <Clock size={14} className="text-amber-300 shrink-0" />

      {/* Live time — tabular-nums prevents digit jitter */}
      <span className="text-sm font-bold text-white tabular-nums tracking-wide">
        {formatTime(now)}
      </span>

      <span className="w-px h-4 bg-amber-500/30 shrink-0" aria-hidden="true" />

      {/* Current day & date */}
      <span className="text-xs font-semibold text-amber-300 tabular-nums whitespace-nowrap">
        {formatDate(now)}
      </span>
    </div>
  );
};

export default LiveDigitalClock;
