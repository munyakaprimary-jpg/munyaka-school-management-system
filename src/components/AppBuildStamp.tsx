import React, { useState } from 'react';
import { RefreshCw, Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { checkForUpdates, clearCachesAndReload } from '@/registerServiceWorker';
import { cn } from '@/lib/utils';

/**
 * Visible build stamp + hard-refresh helper.
 *
 * The build timestamp is injected at compile time via the `__BUILD_TIME__`
 * define in vite.config.ts (`new Date().toISOString()`), so the badge always
 * shows exactly which build is loaded — Dyad preview, Vercel deployment, or
 * APK bundle — with no manual updates and no hardcoded dates. The ISO value
 * is formatted in the viewer's local time below. The button first asks the
 * service worker for an update; if no new worker appears it clears the old
 * caches and reloads cleanly so the phone picks up the latest deployment.
 */

const formatBuildTime = (iso: string): string => {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  });
};

interface AppBuildStampProps {
  /** 'dark' for the login screen, 'light' for the app sidebar. */
  variant?: 'dark' | 'light';
  className?: string;
}

const AppBuildStamp: React.FC<AppBuildStampProps> = ({ variant = 'light', className }) => {
  const [isChecking, setIsChecking] = useState(false);
  const buildTime = typeof __BUILD_TIME__ !== 'undefined' ? __BUILD_TIME__ : '';

  const handleCheckForUpdate = async () => {
    if (isChecking) return;
    setIsChecking(true);
    try {
      const updated = await checkForUpdates();
      if (updated) {
        toast.success('New version found — reloading to the latest build…');
        return;
      }
      toast.info('Clearing old caches and reloading the latest build…');
      await clearCachesAndReload();
    } catch (err) {
      console.warn('[SW] Update check failed, falling back to hard reload:', err);
      await clearCachesAndReload();
    } finally {
      setIsChecking(false);
    }
  };

  const isDark = variant === 'dark';

  return (
    <div
      data-testid="app-build-stamp"
      className={cn(
        'flex flex-col items-center gap-2',
        className,
      )}
    >
      <p
        data-testid="app-build-version"
        className={cn(
          'text-[10px] font-semibold tracking-wide',
          isDark ? 'text-slate-400' : 'text-slate-500 dark:text-slate-400',
        )}
      >
        Build: {buildTime ? formatBuildTime(buildTime) : 'dev'}
      </p>
      <button
        type="button"
        onClick={handleCheckForUpdate}
        disabled={isChecking}
        data-testid="check-for-app-update"
        className={cn(
          'inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-[11px] font-bold transition-all active:scale-95 disabled:opacity-60 disabled:pointer-events-none',
          isDark
            ? 'bg-white/10 text-indigo-300 hover:bg-white/20 border border-white/15'
            : 'bg-indigo-50 text-indigo-700 hover:bg-indigo-100 dark:bg-indigo-950/40 dark:text-indigo-300 dark:hover:bg-indigo-950/70 border border-indigo-100 dark:border-indigo-900/50',
        )}
      >
        {isChecking ? (
          <Loader2 size={12} className="animate-spin" />
        ) : (
          <RefreshCw size={12} />
        )}
        {isChecking ? 'Checking…' : 'Check for App Update / Reload'}
      </button>
    </div>
  );
};

export default AppBuildStamp;
