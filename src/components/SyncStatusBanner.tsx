import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Loader2,
  RefreshCw,
  WifiOff,
} from 'lucide-react';
import { useAuth } from '@/context/AuthContext';
import { isStudentRole, isStaffPortalRole } from '@/utils/roleGuard';
import { showSuccess, showWarning, showError } from '@/utils/toast';
import {
  getSyncState,
  subscribeSyncState,
  initializeSyncState,
  type SyncStatus,
} from '@/services/firestoreSync';
import {
  flushUniversalQueue,
  pullFromFirestore,
  getUniversalQueueLength,
  getUniversalSyncStatus,
  subscribeUniversalSyncStatus,
  type UniversalSyncStatus,
} from '@/services/universalFirestoreSync';
import { flushGranularOfflineQueue, getGranularQueueLength } from '@/services/granularFirestoreSync';
import { getPendingSyncItems } from '@/utils/storage';
import { cn } from '@/lib/utils';

// ── Persistent Sync Status Banner ─────────────────────────────────────────────
// A compact, non-blocking status bar rendered directly below the main top
// header in the app shell (Layout), so it stays visible on every screen and
// for every authenticated role (ADMIN, Teachers, Staff). It is driven by the
// centralized sync controller state (`firestoreSync` SyncStatus) plus the
// universal engine's live phase emitter (pulling/syncing + collection
// progress) and the real pending counts from every queue (universal,
// granular, legacy outbox).
//
// States (priority order):
//   1. Pulling   — animated, with current collection + progress when known.
//   2. Syncing   — animated, with the pending-change count.
//   3. Warning   — Firestore quota / network interruption notice; local
//                  data is always safe (never wiped by a failed sync).
//   4. Offline   — offline with pending changes saved locally (+ Sync Now
//                  once back online).
//   5. Synced    — subtle confirmation with the last synced time.
//
// The banner never blocks interaction: it is a slim bar in normal flow
// (inside the sticky header wrapper), uses min-w-0/truncate throughout so
// it can never overflow horizontally on phones, and its only action is the
// optional "Sync Now" button (staff roles only — students see status only).

type BannerVariant = 'pulling' | 'syncing' | 'warning' | 'offline' | 'synced';

const QUOTA_CODES = new Set(['resource-exhausted', 'quota-exceeded', 'resource_exhausted']);
const NETWORK_CODES = new Set([
  'unavailable',
  'deadline-exceeded',
  'aborted',
  'cancelled',
  'internal',
  'unknown',
]);

function formatLastSynced(iso: string | null): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

function errorCodeFromMessage(message: string | null): string {
  if (!message) return '';
  const match = message.match(/—\s*([a-z0-9_-]+)\s*:/i);
  return match ? match[1].toLowerCase() : '';
}

const SyncStatusBanner: React.FC = () => {
  const { user } = useAuth();
  const [syncStatus, setSyncStatus] = useState<SyncStatus>(() => getSyncState());
  const [activity, setActivity] = useState<UniversalSyncStatus>(() => getUniversalSyncStatus());
  const [pendingCount, setPendingCount] = useState<number>(0);
  const [isOnline, setIsOnline] = useState<boolean>(
    () => typeof navigator === 'undefined' || navigator.onLine,
  );
  const [isSyncingNow, setIsSyncingNow] = useState(false);
  const syncingNowRef = useRef(false);
  const [sessionTick, setSessionTick] = useState(0);

  // Centralized sync controller state (badge state machine).
  useEffect(() => {
    initializeSyncState();
    const unsubscribe = subscribeSyncState(setSyncStatus);
    return () => unsubscribe();
  }, []);

  // Live pull/flush phase from the universal engine.
  useEffect(() => subscribeUniversalSyncStatus(setActivity), []);

  // Browser connectivity.
  useEffect(() => {
    const goOnline = () => setIsOnline(true);
    const goOffline = () => setIsOnline(false);
    window.addEventListener('online', goOnline);
    window.addEventListener('offline', goOffline);
    return () => {
      window.removeEventListener('online', goOnline);
      window.removeEventListener('offline', goOffline);
    };
  }, []);

  // Re-evaluate the session on storage/focus so a restored session never
  // hides the banner (mirrors the header Sync button's session checks).
  useEffect(() => {
    const bump = () => setSessionTick((t) => t + 1);
    window.addEventListener('storage', bump);
    window.addEventListener('focus', bump);
    document.addEventListener('visibilitychange', bump);
    return () => {
      window.removeEventListener('storage', bump);
      window.removeEventListener('focus', bump);
      document.removeEventListener('visibilitychange', bump);
    };
  }, []);

  // Real pending count across every queue the manual sync pushes:
  // universal delta queue + granular offline queue + legacy outbox.
  useEffect(() => {
    let scheduled = false;
    const refresh = () => {
      try {
        const universal = getUniversalQueueLength();
        let granular = 0;
        try {
          granular = getGranularQueueLength();
        } catch {
          granular = 0;
        }
        let outbox = 0;
        try {
          outbox = getPendingSyncItems().length;
        } catch {
          outbox = 0;
        }
        setPendingCount(universal + granular + outbox);
      } catch {
        setPendingCount(0);
      }
    };
    const schedule = () => {
      if (scheduled) return;
      scheduled = true;
      requestAnimationFrame(() => {
        scheduled = false;
        refresh();
      });
    };
    refresh();
    window.addEventListener('storage', schedule);
    window.addEventListener('sync-queue-updated', schedule);
    window.addEventListener('jamlyan:universal-queue-updated', schedule);
    window.addEventListener('jamlyan:universal-sync-status', schedule);
    return () => {
      window.removeEventListener('storage', schedule);
      window.removeEventListener('sync-queue-updated', schedule);
      window.removeEventListener('jamlyan:universal-queue-updated', schedule);
      window.removeEventListener('jamlyan:universal-sync-status', schedule);
    };
  }, []);

  // Visible to every authenticated role (ADMIN, Teachers, Staff — and
  // students, who see status only). Hidden only when signed out.
  const hasSession = useMemo(() => {
    void sessionTick;
    try {
      if (user) return true;
      const sessionObj = JSON.parse(localStorage.getItem('munyaka_session') || '{}');
      if (sessionObj && typeof sessionObj === 'object' && Object.keys(sessionObj).length > 0) {
        return true;
      }
      const currentUserObj = JSON.parse(localStorage.getItem('munyaka_current_user') || '{}');
      if (currentUserObj && typeof currentUserObj === 'object' && Object.keys(currentUserObj).length > 0) {
        return true;
      }
      return Boolean(localStorage.getItem('munyaka_current_auth_role'));
    } catch {
      return Boolean(user);
    }
  }, [user, sessionTick]);

  // The Sync Now action is staff-only (same gate as the header Sync
  // button); students see the status text without any action.
  const canSyncNow = useMemo(() => {
    void sessionTick;
    try {
      const candidates: any[] = [];
      if (user) candidates.push(user);
      try {
        const sessionObj = JSON.parse(localStorage.getItem('munyaka_session') || '{}');
        if (sessionObj && typeof sessionObj === 'object') candidates.push(sessionObj);
      } catch {}
      try {
        const currentUserObj = JSON.parse(localStorage.getItem('munyaka_current_user') || '{}');
        if (currentUserObj && typeof currentUserObj === 'object') candidates.push(currentUserObj);
      } catch {}
      const persistedRole = localStorage.getItem('munyaka_current_auth_role') || '';
      if (persistedRole) candidates.push({ role: persistedRole });

      let sawStudent = false;
      for (const c of candidates) {
        if (isStudentRole(c)) {
          sawStudent = true;
          continue;
        }
        if (isStaffPortalRole(c)) return true;
      }
      if (sawStudent) return false;
      return Boolean(user);
    } catch {
      return false;
    }
  }, [user, sessionTick]);

  const handleSyncNow = async () => {
    // Single-flight: the ref flips synchronously so a double-click can
    // never start a second overlapping round. The engines themselves
    // are single-flight too (pull coalesces, flush coalesces).
    if (syncingNowRef.current) return;
    syncingNowRef.current = true;
    setIsSyncingNow(true);
    try {
      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        showWarning(
          pendingCount > 0
            ? `You're offline — ${pendingCount} change${pendingCount === 1 ? '' : 's'} saved on this device and will sync automatically when the connection returns.`
            : 'You\'re offline — changes are saved on this device and will sync automatically when the connection returns.',
        );
        return;
      }
      // Pull first (tombstones-first, anti-wipe merge), then push the
      // local delta queue — same convergence path as the header Sync.
      try {
        await pullFromFirestore({ force: true, manual: true });
      } catch {
        /* pull is best-effort — the push below still runs */
      }
      const res = await flushUniversalQueue();
      let granularRemaining = 0;
      try {
        const granularRes = await flushGranularOfflineQueue();
        granularRemaining = granularRes.remainingCount;
      } catch {
        granularRemaining = getGranularQueueLength();
      }
      const stillPending = getUniversalQueueLength() + granularRemaining;
      if (stillPending === 0) {
        showSuccess(
          res.successCount > 0
            ? `Synced ${res.successCount} change${res.successCount === 1 ? '' : 's'} to the cloud.`
            : 'Everything is already synced.',
        );
      } else {
        showWarning(
          `Sync finished with ${stillPending} item${stillPending === 1 ? '' : 's'} still pending — they stay saved on this device and will retry automatically.`,
        );
      }
    } catch (error) {
      console.error('[SyncStatusBanner] Sync now failed:', error);
      showError('Sync failed — your changes are saved on this device and will retry automatically.');
    } finally {
      syncingNowRef.current = false;
      setIsSyncingNow(false);
    }
  };

  if (!hasSession) return null;

  const errorCode = errorCodeFromMessage(syncStatus.errorMessage);
  const isQuotaWarning = QUOTA_CODES.has(errorCode);
  const isNetworkWarning = NETWORK_CODES.has(errorCode);
  const hasWarning =
    syncStatus.state === 'error' && Boolean(syncStatus.errorMessage) && (isQuotaWarning || isNetworkWarning);

  const isPulling = activity.phase === 'pulling';
  const isSyncing = activity.phase === 'syncing' || syncStatus.state === 'syncing' || isSyncingNow;
  const isOffline = !isOnline || syncStatus.state === 'offline';

  let variant: BannerVariant;
  if (isPulling) variant = 'pulling';
  else if (isSyncing) variant = 'syncing';
  else if (hasWarning) variant = 'warning';
  else if (isOffline && pendingCount > 0) variant = 'offline';
  else variant = 'synced';

  const lastSyncedLabel = formatLastSynced(syncStatus.lastSync);

  let message: string;
  let detail: string | null = null;
  switch (variant) {
    case 'pulling': {
      message = 'Pulling latest school data from Firestore...';
      const parts: string[] = [];
      if (activity.currentCollection) parts.push(activity.currentCollection);
      if (activity.collectionsTotal && activity.collectionsTotal > 0) {
        parts.push(`${activity.collectionsDone ?? 0}/${activity.collectionsTotal} collections`);
      }
      if (activity.recordsRead && activity.recordsRead > 0) {
        parts.push(`${activity.recordsRead} record${activity.recordsRead === 1 ? '' : 's'}`);
      }
      detail = parts.length > 0 ? parts.join(' • ') : null;
      break;
    }
    case 'syncing':
      message =
        pendingCount > 0
          ? `Syncing ${pendingCount} pending change${pendingCount === 1 ? '' : 's'} to Firestore...`
          : 'Syncing changes to Firestore...';
      break;
    case 'warning':
      message = isQuotaWarning
        ? 'Cloud sync paused — Firestore quota limit reached. Your local data is safe on this device and will sync automatically once quota resets.'
        : 'Cloud sync interrupted — network connection issue. Your local data is safe on this device and will retry automatically.';
      break;
    case 'offline':
      message = `Offline mode — ${pendingCount} change${pendingCount === 1 ? '' : 's'} saved locally`;
      detail = 'Will sync automatically when the connection returns';
      break;
    default:
      message = 'Cloud Synced • All data up to date';
      detail = lastSyncedLabel ? `Last synced: ${lastSyncedLabel}` : null;
  }

  const styles: Record<BannerVariant, { bar: string; icon: string }> = {
    pulling: {
      bar: 'bg-indigo-50 dark:bg-indigo-950/40 border-indigo-200 dark:border-indigo-800 text-indigo-800 dark:text-indigo-200',
      icon: 'text-indigo-600 dark:text-indigo-300',
    },
    syncing: {
      bar: 'bg-teal-50 dark:bg-teal-950/40 border-teal-200 dark:border-teal-800 text-teal-800 dark:text-teal-200',
      icon: 'text-teal-600 dark:text-teal-300',
    },
    warning: {
      bar: 'bg-amber-50 dark:bg-amber-950/40 border-amber-300 dark:border-amber-800 text-amber-800 dark:text-amber-200',
      icon: 'text-amber-600 dark:text-amber-300',
    },
    offline: {
      bar: 'bg-amber-50 dark:bg-amber-950/40 border-amber-200 dark:border-amber-800 text-amber-800 dark:text-amber-200',
      icon: 'text-amber-600 dark:text-amber-300',
    },
    synced: {
      bar: 'bg-emerald-50 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-200',
      icon: 'text-emerald-600 dark:text-emerald-300',
    },
  };

  const icon =
    variant === 'pulling' ? (
      <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
    ) : variant === 'syncing' ? (
      <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
    ) : variant === 'warning' ? (
      <AlertTriangle className="w-4 h-4" aria-hidden="true" />
    ) : variant === 'offline' ? (
      <WifiOff className="w-4 h-4" aria-hidden="true" />
    ) : (
      <CheckCircle2 className="w-4 h-4" aria-hidden="true" />
    );

  const showSyncNow =
    canSyncNow &&
    (variant === 'offline' || variant === 'warning' || (variant === 'synced' && pendingCount > 0));

  return (
    <div
      data-testid="sync-status-banner"
      data-variant={variant}
      role="status"
      aria-live="polite"
      className={cn(
        'w-full max-w-full min-w-0 border-b px-3 sm:px-4 py-1.5 flex items-center gap-2 text-xs font-semibold transition-colors duration-300',
        styles[variant].bar,
      )}
    >
      <span className={cn('shrink-0 flex items-center', styles[variant].icon)}>{icon}</span>
      <span className="min-w-0 flex-1 truncate">{message}</span>
      {detail && (
        <span className="hidden md:inline shrink-0 min-w-0 max-w-[45%] truncate opacity-80 font-medium">
          {detail}
        </span>
      )}
      {showSyncNow && (
        <button
          type="button"
          onClick={handleSyncNow}
          disabled={isSyncingNow || isPulling}
          data-testid="sync-status-banner-sync-now"
          aria-label="Sync pending changes now"
          title="Sync pending changes to Firestore now"
          className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white/70 dark:bg-slate-900/50 border border-current/20 text-[11px] font-bold hover:bg-white dark:hover:bg-slate-900 transition-colors disabled:opacity-60 disabled:cursor-not-allowed min-h-[28px]"
        >
          {isSyncingNow ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
          ) : (
            <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
          )}
          <span>Sync Now</span>
        </button>
      )}
      {/* Screen-reader-only full detail (the visible detail truncates on small screens). */}
      <span className="sr-only">
        {variant === 'pulling' && 'Pulling latest school data from Firestore'}
        {variant === 'syncing' && `Syncing ${pendingCount} pending change${pendingCount === 1 ? '' : 's'} to Firestore`}
        {variant === 'warning' && 'Sync warning. Your local data is safe on this device.'}
        {variant === 'offline' && `Offline mode. ${pendingCount} changes saved locally on this device.`}
        {variant === 'synced' &&
          `Cloud synced. All data up to date.${lastSyncedLabel ? ` Last synced ${lastSyncedLabel}.` : ''}`}
      </span>
    </div>
  );
};

export default SyncStatusBanner;
