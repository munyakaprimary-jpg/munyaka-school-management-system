import React, { useEffect, useState } from 'react';
import { Clock } from 'lucide-react';
import { cn } from '@/lib/utils';

/**
 * LiveDigitalClock — self-contained real-time clock badge.
 *
 * Updates every second (with proper cleanup on unmount) and renders in
 * East Africa Time (`Africa/Nairobi`), falling back to the local system
 * clock if the time zone is unavailable. Digits use `tabular-nums` so
 * the display never jitters as seconds tick.
 */

const TIME_ZONE = 'Africa/Nairobi';

const timeFormatter = new Intl.DateTimeFormat('en-US', {
  timeZone: TIME_ZONE,
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: true,
});

const dateFormatter = new Intl.DateTimeFormat('en-US', {
  timeZone: TIME_ZONE,
  weekday: 'long',
  month: 'short',
  day: 'numeric',
  year: 'numeric',
});

interface LiveDigitalClockProps {
  className?: string;
  /** Show the full "Weekday, Mon D, YYYY" date next to the time. */
  showDate?: boolean;
  /** Show the small "EAT" zone label. */
  showZoneLabel?: boolean;
}

export const LiveDigitalClock: React.FC<LiveDigitalClockProps> = ({
  className,
  showDate = true,
  showZoneLabel = true,
}) => {
  const [now, setNow] = useState<Date>(() => new Date());

  useEffect(() => {
    // Align the first tick to the next whole second so the display
    // flips exactly on the second boundary, then tick every second.
    let intervalId: number | undefined;
    const msToNextSecond = 1000 - (Date.now() % 1000);
    const timeoutId = window.setTimeout(() => {
      setNow(new Date());
      intervalId = window.setInterval(() => setNow(new Date()), 1000);
    }, msToNextSecond);

    return () => {
      window.clearTimeout(timeoutId);
      if (intervalId !== undefined) window.clearInterval(intervalId);
    };
  }, []);

  let timeText: string;
  let dateText: string;
  try {
    timeText = timeFormatter.format(now);
    dateText = dateFormatter.format(now);
  } catch {
    // Fallback: local system clock if Africa/Nairobi is unavailable.
    timeText = now.toLocaleTimeString('en-US', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: true,
    });
    dateText = now.toLocaleDateString('en-US', {
      weekday: 'long',
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    });
  }

  return (
    <div
      data-testid="live-digital-clock"
      role="timer"
      aria-label={`Current time in Nairobi: ${timeText}, ${dateText}`}
      className={cn(
        'inline-flex max-w-full flex-wrap items-center justify-center gap-x-2.5 gap-y-1',
        'rounded-full border border-amber-500/30 bg-slate-900/60 px-4 py-2',
        'shadow-lg shadow-black/20 backdrop-blur-sm',
        className,
      )}
    >
      {/* Pulsing live indicator */}
      <span className="relative flex h-2 w-2 shrink-0" aria-hidden="true">
        <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-75" />
        <span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-400" />
      </span>

      <Clock size={14} className="shrink-0 text-amber-300" aria-hidden="true" />

      {/* Live time — tabular-nums prevents digit jitter */}
      <span className="whitespace-nowrap text-sm font-bold tabular-nums tracking-wide text-white">
        {timeText}
      </span>

      {showZoneLabel && (
        <span className="text-[10px] font-black uppercase tracking-[0.18em] text-amber-300">
          EAT
        </span>
      )}

      {showDate && (
        <>
          <span className="hidden h-3 w-px bg-amber-500/30 sm:block" aria-hidden="true" />
          <span className="whitespace-nowrap text-xs font-semibold tabular-nums text-amber-200/90">
            {dateText}
          </span>
        </>
      )}
    </div>
  );
};

export default LiveDigitalClock;
