import React, { useState } from 'react';
import { RefreshCw, CheckCircle2 } from 'lucide-react';
import { checkForUpdates } from '@/registerServiceWorker';

// ─────────────────────────────────────────────────────────────────────────────
// AppVersionStamp
// ─────────────────────────────────────────────────────────────────────────────
// Subtle build stamp + hard-refresh helper. The build timestamp is injected
// at build time via the `__BUILD_TIME__` define in vite.config.ts, so the
// badge always shows exactly which Vercel deployment is loaded — easy to
// verify at a glance on a phone.
//
// "Check for App Update / Reload" clears stale caches, asks the service
// worker to check for a new deployment, and reloads cleanly. If no update
// is found it still performs a cache-busting reload so the user is never
// stuck on a stale bundle.

const formatBuildTime = (iso: string): string => {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
};

export const BUILD_TIME: string =
  typeof __BUILD_TIME__ !== 'undefined' ? __BUILD_TIME__ : 'dev';

export const AppVersionStamp: React.FC<{ className?: string }> = ({ className = '' }) => {
  const [checking, setChecking] = useState(false);
  const [checked, setChecked] = useState(false);

  const handleCheckForUpdate = async () => {
    if (checking) return;
    setChecking(true);
    setChecked(false);
    try {
      // 1. Clear stale Cache Storage so no old bundle can be served.
      if ('caches' in window) {
        const keys = await caches.keys();
        await Promise.all(keys.map((key) => caches.delete(key)));
      }

      // 2. Ask the service worker to check for a new deployment. When an
      //    update is found, checkForUpdates() activates it and reloads.
      const updated = await checkForUpdates().catch(() => false);

      if (!updated) {
        // 3. No new worker — hard reload with a cache-busting query so the
        //    browser re-fetches index.html and the latest hashed assets.
        const url = new URL(window.location.href);
        url.searchParams.set('_v', Date.now().toString());
        window.location.href = url.toString();
        return;
      }
    } catch {
      window.location.reload();
    } finally {
      setChecking(false);
      setChecked(true);
    }
  };

  return (
    <div className={`flex flex-col items-center gap-2 ${className}`}>
      <p className="text-[11px] font-medium text-slate-400 tabular-nums">
        App build: {formatBuildTime(BUILD_TIME)}
      </p>
      <button
        type="button"
        onClick={handleCheckForUpdate}
        disabled={checking}
        className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-slate-900/60 border border-amber-500/30 text-amber-300 text-xs font-bold hover:bg-slate-900/80 hover:border-amber-500/50 transition-all disabled:opacity-50"
      >
        {checking ? (
          <>
            <RefreshCw size={13} className="animate-spin" />
            Checking for update…
          </>
        ) : checked ? (
          <>
            <CheckCircle2 size={13} className="text-emerald-400" />
            Up to date — reloading latest build
          </>
        ) : (
          <>
            <RefreshCw size={13} />
            Check for App Update / Reload
          </>
        )}
      </button>
    </div>
  );
};

export default AppVersionStamp;
