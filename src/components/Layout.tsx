import React, { useState, useEffect, useRef, useMemo } from 'react';
import { createPortal } from 'react-dom';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '@/context/AuthContext';
import { useUnifiedLicense } from '../utils/subscriptionUtils';
import {
  LayoutDashboard,
  Users,
  Layers,
  BookOpen,
  BookOpenCheck,
  Award,
  MessageSquare,
  Megaphone,
  Calendar,
  ClipboardCheck,
  ClipboardList,
  Clock,
  FileSpreadsheet,
  BarChart3,
  FolderHeart,
  Library,
  History as HistoryIcon,
  Box,
  Wallet,
  FileText,
  Settings,
  Menu,
  Search,
  Bell,
  LogOut,
  UserCheck,
  Activity,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  Sun,
  RefreshCw,
  Moon,
  X,
  GraduationCap,
  LogIn,
  Laptop,
  Monitor,
  Keyboard,
  Target,
  CreditCard,
  Archive,
  Gamepad2,
  Server,
  Cloud,
  DownloadCloud,
  CheckCircle2,
  Wifi,
  ShieldCheck,
  Loader2,
  FlaskConical,
  Play,
  Image as Images,
} from 'lucide-react';
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { useMobileBackButton } from '@/hooks/useMobileBackButton';
import { isStudentRole, isStaffPortalRole } from '@/utils/roleGuard';
import { showSuccess, showWarning, showError } from '@/utils/toast';
import { flushOfflineQueue, getSyncState, subscribeSyncState, initializeSyncState, type SyncStatus } from '@/services/firestoreSync';
import { flushGranularOfflineQueue, getGranularQueueLength } from '@/services/granularFirestoreSync';
import {
  flushUniversalQueue,
  pullFromFirestore,
  getUniversalQueueLength,
  getUniversalPendingItems,
  getUniversalRecentSyncItems,
  isUniversalFlushInProgress,
  dismissDeadLetterItem,
  clearDeadLetterItems,
  type UniversalPendingItem,
  type UniversalRecentSyncItem,
} from '@/services/universalFirestoreSync';
import { getPendingSyncItems } from '@/utils/storage';
import AppBuildStamp from '@/components/AppBuildStamp';
import SyncStatusBanner from '@/components/SyncStatusBanner';
import { SchoolShieldClock } from '@/components/SchoolShieldClock';
import { useLiveSchoolSettings } from '@/utils/schoolSettings';

// ── Sync Status Badge Component ───────────────────────────────────────────────
export const SyncStatusBadge: React.FC = () => {
  const [status, setStatus] = useState<SyncStatus>(getSyncState());
  const [isFlushing, setIsFlushing] = useState(false);

  useEffect(() => {
    initializeSyncState();
    const unsubscribe = subscribeSyncState(setStatus);
    return () => unsubscribe();
  }, []);

  const handleFlush = async () => {
    if (isFlushing) return;
    setIsFlushing(true);
    try {
      await flushOfflineQueue();
      await flushUniversalQueue();
    } catch (e) {
      console.error('Flush failed:', e);
    } finally {
      setIsFlushing(false);
    }
  };

  const badgeTitle = () => {
    switch (status.state) {
      case 'synced':
        return status.lastSync ? `Cloud Synced — last synced ${new Date(status.lastSync).toLocaleTimeString()}. Click to refresh.` : 'Cloud Synced. Click to refresh.';
      case 'syncing':
        return `Syncing ${status.queuedCount} item(s)...`;
      case 'offline':
        return `Offline — ${status.queuedCount} item(s) queued. Will sync when back online.`;
      case 'error':
        return `Sync Error — ${status.errorMessage || 'Unknown error'} (${status.queuedCount} queued). Click to retry.`;
      default:
        return 'Sync status unknown.';
    }
  };

  const badgeLabel = () => {
    switch (status.state) {
      case 'synced':
        return 'Cloud Synced';
      case 'syncing':
        return 'Syncing';
      case 'offline':
        return 'Offline';
      case 'error':
        return 'Sync Error';
      default:
        return 'Sync';
    }
  };

  const badgeVariant = () => {
    switch (status.state) {
      case 'synced':
        return 'bg-emerald-100 dark:bg-emerald-900/30 text-emerald-700 dark:text-emerald-400 hover:bg-emerald-200 dark:hover:bg-emerald-900/50';
      case 'syncing':
        return 'bg-indigo-100 dark:bg-indigo-900/30 text-indigo-700 dark:text-indigo-400 hover:bg-indigo-200 dark:hover:bg-indigo-900/50';
      case 'offline':
        return 'bg-amber-100 dark:bg-amber-900/30 text-amber-700 dark:text-amber-400 hover:bg-amber-200 dark:hover:bg-amber-900/50';
      case 'error':
        return 'bg-rose-100 dark:bg-rose-900/30 text-rose-700 dark:text-rose-400 hover:bg-rose-200 dark:hover:bg-rose-900/50';
      default:
        return 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300';
    }
  };

  const icon = status.state === 'syncing' && isFlushing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Wifi className="w-3.5 h-3.5" />;

  return (
    <button
      onClick={handleFlush}
      disabled={isFlushing}
      className={`flex items-center gap-1.5 px-3 py-1.5 rounded-xl ${badgeVariant()} transition-all text-xs font-bold min-h-[36px] min-w-[36px] justify-center`}
      title={badgeTitle()}
      aria-label={`Sync status: ${badgeLabel()}, ${status.queuedCount} queued`}
    >
      {icon}
      <span className="hidden sm:inline">{badgeLabel()}</span>
      {status.queuedCount > 0 && (
        <span className="w-5 h-5 rounded-full text-white text-[10px] font-bold flex items-center justify-center">
          {status.queuedCount > 99 ? '99+' : status.queuedCount}
        </span>
      )}
    </button>
  );
};

// ── Notification Bell Component ───────────────────────────────────────────────
export const NotificationBell: React.FC = () => {
  const [showNotifications, setShowNotifications] = useState(false);
  const [notifications, setNotifications] = useState<Array<{ id: string; title: string; message: string; time: string; read: boolean; timestamp: number }>>([]);

  useEffect(() => {
    const generateTelemetryNotifications = () => {
      const now = Date.now();
      const list: Array<{ id: string; title: string; message: string; time: string; read: boolean; timestamp: number }> = [];

      // 1. Real Boot & Auth Telemetry
      const bootTime = (window as any).__munyaka_boot_time || now;
      const diffSec = Math.floor((now - bootTime) / 1000);
      const timeStr = diffSec < 60 ? `${Math.max(1, diffSec)}s ago` : `${Math.floor(diffSec / 60)}m ago`;
      
      let authStateMsg = 'Firebase Auth: Anonymous session active';
      try {
        const currentUserObj = JSON.parse(localStorage.getItem('munyaka_current_user') || '{}');
        if (currentUserObj?.email || currentUserObj?.name) {
          authStateMsg = `Authenticated as ${currentUserObj.name || currentUserObj.email}`;
        }
      } catch {
        /* no-op */
      }

      list.push({
        id: 'boot-notif',
        title: 'System Boot & Auth',
        message: authStateMsg,
        time: timeStr,
        read: true,
        timestamp: bootTime
      });

      // 2. Real Cloud Sync & Local Storage Telemetry
      try {
        const learnersRaw = localStorage.getItem('munyaka_learners') || '[]';
        const staffRaw = localStorage.getItem('munyaka_staff') || '[]';
        const learners = JSON.parse(learnersRaw);
        const staff = JSON.parse(staffRaw);

        const learnerCount = Array.isArray(learners) ? learners.length : 0;
        const staffCount = Array.isArray(staff) ? staff.length : 0;

        let syncMsg = `Local Storage: ${learnerCount} learners, ${staffCount} staff records loaded.`;
        if (learnerCount === 0 && staffCount === 0) {
          syncMsg = 'Local Storage is currently empty. Waiting for Firestore sync or manual entry.';
        }

        list.push({
          id: 'sync-notif',
          title: 'Cloud & Storage Telemetry',
          message: syncMsg,
          time: timeStr,
          read: false,
          timestamp: bootTime
        });
      } catch (e) {
        list.push({
          id: 'sync-notif-err',
          title: 'Storage Telemetry',
          message: 'Error reading local records telemetry.',
          time: timeStr,
          read: false,
          timestamp: bootTime
        });
      }

      setNotifications(list);
    };

    if (!(window as any).__munyaka_boot_time) {
      (window as any).__munyaka_boot_time = Date.now();
    }

    generateTelemetryNotifications();
    const interval = setInterval(generateTelemetryNotifications, 15000);
    return () => clearInterval(interval);
  }, []);

  const unreadCount = notifications.filter(n => !n.read).length;

  return (
    <div className="relative">
      <button
        onClick={() => setShowNotifications(!showNotifications)}
        className="relative p-2.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 transition-colors"
        aria-label="Notifications"
      >
        <Bell size={18} />
        {unreadCount > 0 && (
          <span className="absolute -top-1 -right-1 w-5 h-5 rounded-full bg-rose-600 text-white text-[10px] font-bold flex items-center justify-center shadow-md animate-pulse">
            {unreadCount}
          </span>
        )}
      </button>

      {showNotifications && (
        <div className="absolute right-0 mt-3 w-80 sm:w-96 bg-white dark:bg-slate-900 rounded-3xl shadow-2xl border border-slate-200 dark:border-slate-800 z-50 overflow-hidden animate-fadeIn">
          <div className="bg-gradient-to-r from-teal-700 to-indigo-700 p-4 text-white flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Bell className="w-5 h-5 text-teal-200" />
              <h4 className="font-black text-sm tracking-wide">Live Telemetry Notifications</h4>
            </div>
            <button
              onClick={() => setNotifications(prev => prev.map(n => ({ ...n, read: true })))}
              className="text-xs text-teal-100 hover:text-white font-bold underline"
            >
              Mark all read
            </button>
          </div>
          <div className="max-h-80 overflow-y-auto p-3 space-y-2">
            {notifications.length === 0 ? (
              <div className="py-8 text-center text-slate-400 text-xs font-medium">No telemetry notifications</div>
            ) : (
              notifications.map(n => (
                <div key={n.id} className={cn("p-3 rounded-2xl border transition-all text-left", n.read ? "bg-slate-50 dark:bg-slate-800/40 border-slate-100 dark:border-slate-800" : "bg-teal-50/50 dark:bg-teal-950/20 border-teal-100 dark:border-teal-900/50")}>
                  <div className="flex items-center justify-between mb-1">
                    <span className="font-bold text-xs text-slate-900 dark:text-white">{n.title}</span>
                    <span className="text-[10px] text-slate-400">{n.time}</span>
                  </div>
                  <p className="text-xs text-slate-600 dark:text-slate-300">{n.message}</p>
                </div>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
};

// ── Functional Sync Button Component ──────────────────────────────────────────
// The modal lists EVERY pending record from the real universal sync queue
// (module/collection, record title/ID or setting key such as
// `settings/logoUrl`, operation, status/last issue) — not just a count —
// plus the legacy outbox (`munyaka_pending_sync`) and unsynced learner
// flags, de-duplicated. When nothing is pending it keeps the clean
// `0 Items Pending` state and shows the last few recently synced items.
export const SyncButton: React.FC = () => {
  const { user } = useAuth();
  const [pendingCount, setPendingCount] = useState<number>(0);
  const [isSyncing, setIsSyncing] = useState<boolean>(false);
  const [isPulling, setIsPulling] = useState<boolean>(false);
  const [pullSuccess, setPullSuccess] = useState<boolean>(false);
  // Ref mirror of `isSyncing` — the single-flight guard for manual sync.
  // State alone can't stop a double-click (or a modal + header click)
  // from starting two overlapping flush rounds before React re-renders.
  const isSyncingRef = useRef(false);
  const [syncSuccess, setSyncSuccess] = useState<boolean>(false);
  const [showSyncModal, setShowSyncModal] = useState<boolean>(false);
  const [pendingItemsList, setPendingItemsList] = useState<UniversalPendingItem[]>([]);
  const [recentSyncItems, setRecentSyncItems] = useState<UniversalRecentSyncItem[]>([]);

  // Manual sync is available to EVERY authenticated staff/teacher role
  // (admin, owner, teachers, bursar, librarian, ICT, support, …) — not
  // just ADMIN. Anyone who enters marks, roll call, check-ins or early
  // departures must be able to trigger an immediate delta sync. Only
  // signed-out visitors and STUDENT/learner sessions are excluded.
  //
  // The check consults EVERY session source (AuthContext state,
  // `munyaka_session`, `munyaka_current_user`, and the persisted
  // `munyaka_current_auth_role`) and re-evaluates on storage/focus
  // events: a session restored from localStorage before AuthContext
  // hydrates (or a role string stored under a different field name)
  // must never hide the button from a logged-in teacher.
  const [sessionTick, setSessionTick] = useState(0);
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
  const canManualSync = useMemo(() => {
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

      // Any staff-shaped session wins; a student-shaped session only
      // blocks when NO staff session exists anywhere.
      let sawStudent = false;
      for (const c of candidates) {
        if (isStudentRole(c)) {
          sawStudent = true;
          continue;
        }
        if (isStaffPortalRole(c)) return true;
      }
      if (sawStudent) return false;
      // Authenticated session whose role string isn't recognized as
      // staff (e.g. a custom designation) — still allow: syncing is
      // a safe, non-destructive push of the local queue.
      return Boolean(user);
    } catch {
      return false;
    }
  }, [user, sessionTick]);

  useEffect(() => {
    let scheduled = false;
    const refreshPending = () => {
      try {
        // 1. Real universal queue — every module (settings/logoUrl,
        //    learners, staff, fees, …) with operation + last issue.
        const items: UniversalPendingItem[] = [...getUniversalPendingItems()];
        const seen = new Set(items.map((i) => `${i.collectionPath}/${i.docId}`));

        // 2. Legacy outbox (`munyaka_pending_sync`) — learner/staff/
        //    payment/etc. actions queued via addPendingSyncItem().
        try {
          for (const p of getPendingSyncItems()) {
            const docId = String(
              (p.payload as any)?.admissionNumber ||
                (p.payload as any)?.admNo ||
                (p.payload as any)?.tscNumber ||
                (p.payload as any)?.nationalId ||
                p.id ||
                '',
            );
            const key = `outbox/${p.type}/${docId || p.id}`;
            if (seen.has(key)) continue;
            seen.add(key);
            items.push({
              id: `outbox-${p.id}`,
              moduleKey: p.type,
              moduleLabel: p.type,
              collectionPath: `outbox/${p.type}`,
              docId: docId || p.id,
              title: p.title || p.subtitle || `${p.type}/${docId || p.id}`,
              operation: p.action === 'delete' ? 'delete' : p.action === 'update' ? 'update' : 'create',
              status: 'queued',
              attempts: 0,
              queuedAt: p.createdAt ? Date.parse(p.createdAt) || Date.now() : Date.now(),
            });
          }
        } catch {
          /* outbox is best-effort */
        }

        // 3. Learner records still flagged unsynced in the directory
        //    (not already covered by the universal queue above).
        try {
          const rawLearners = localStorage.getItem('munyaka_learners_directory');
          if (rawLearners) {
            const learners = JSON.parse(rawLearners);
            if (Array.isArray(learners)) {
              learners.forEach((l: any, idx: number) => {
                const unsynced =
                  l.synced === false || l.pendingSync === true || l.isLocalOnly === true ||
                  l.syncedToFirestore === false || l.firestoreSynced === false;
                if (!unsynced) return;
                const adm = String(l.admissionNumber || l.admNo || l.id || `id_${idx}`);
                const key = `learners/${adm}`;
                if (seen.has(key) || items.some((i) => i.docId === adm && i.moduleKey === 'learners')) return;
                seen.add(key);
                const name = l.name || l.fullName || l.studentName || `Learner ${idx + 1}`;
                const cls = l.classGrade || l.grade || l.stream || '';
                const ts = l.updatedAt || l.createdAt;
                items.push({
                  id: `learner-flag-${adm}-${idx}`,
                  moduleKey: 'learners',
                  moduleLabel: 'Learners',
                  collectionPath: 'learners',
                  docId: adm,
                  title: `${name} (${adm})${cls ? ` - ${cls}` : ''}`,
                  operation: 'update',
                  status: 'queued',
                  attempts: 0,
                  queuedAt: ts ? Date.parse(String(ts)) || Date.now() : Date.now(),
                });
              });
            }
          }
        } catch {
          /* learner flags are best-effort */
        }

        // 4. Granular offline queue (check-ins / marks / attendance
        //    queued while offline) — so the header count and modal
        //    reflect what a manual sync will actually push.
        try {
          const rawGranular = JSON.parse(localStorage.getItem('jamlyan_granular_firestore_sync_queue_v3') || '[]');
          if (Array.isArray(rawGranular)) {
            const latestByDoc = new Map<string, any>();
            for (const g of rawGranular) {
              const key = `${g.type}/${g.docKey}`;
              const prev = latestByDoc.get(key);
              if (!prev || (g.timestamp || 0) >= (prev.timestamp || 0)) latestByDoc.set(key, g);
            }
            for (const g of latestByDoc.values()) {
              const key = `granular/${g.type}/${g.docKey}`;
              if (seen.has(key)) continue;
              seen.add(key);
              const label =
                g.type === 'checkin' ? 'Staff Check-In' : g.type === 'marks' ? 'Marks' : g.type === 'attendance' ? 'Roll Call' : String(g.type || 'Record');
              items.push({
                id: `granular-${g.type}-${g.docKey}`,
                moduleKey: String(g.type || 'granular'),
                moduleLabel: label,
                collectionPath: `schools/*/${g.type}`,
                docId: String(g.docKey || ''),
                title: `${label} — ${g.docKey}`,
                operation: 'update',
                status: 'queued',
                attempts: Number(g.attempts || 0),
                queuedAt: Number(g.timestamp || Date.now()),
              });
            }
          }
        } catch {
          /* granular queue is best-effort */
        }

        items.sort((a, b) => a.queuedAt - b.queuedAt);
        setPendingItemsList((prev) => {
          const same =
            prev.length === items.length &&
            prev.every(
              (p, i) =>
                p.id === items[i].id &&
                p.title === items[i].title &&
                p.status === items[i].status &&
                p.lastIssue === items[i].lastIssue &&
                p.attempts === items[i].attempts,
            );
          return same ? prev : items;
        });
        setPendingCount(items.length);
        setRecentSyncItems((prev) => {
          const recent = getUniversalRecentSyncItems(8);
          const same =
            prev.length === recent.length &&
            prev.every((p, i) => p.id === recent[i].id && p.outcome === recent[i].outcome);
          return same ? prev : recent;
        });
      } catch (e) {
        setPendingCount(0);
        setPendingItemsList([]);
      }
    };
    const checkPendingItems = () => {
      // Coalesce bursts + skip no-op updates: this listener fires on
      // every storage write in the app, and an unconditional setState
      // here re-renders the header on each one.
      if (scheduled) return;
      scheduled = true;
      requestAnimationFrame(() => {
        scheduled = false;
        refreshPending();
      });
    };
    checkPendingItems();
    window.addEventListener('storage', checkPendingItems);
    window.addEventListener('sync-queue-updated', checkPendingItems);
    // Live universal-sync queue (every localStorage write across all modules)
    const handleUniversalQueue = () => {
      try {
        setPendingCount(getUniversalQueueLength());
      } catch {
        /* ignore */
      }
      checkPendingItems();
    };
    window.addEventListener('jamlyan:universal-queue-updated', handleUniversalQueue as EventListener);
    handleUniversalQueue();
    return () => {
      window.removeEventListener('storage', checkPendingItems);
      window.removeEventListener('sync-queue-updated', checkPendingItems);
      window.removeEventListener('jamlyan:universal-queue-updated', handleUniversalQueue as EventListener);
    };
  }, []);

  // Dismiss one failed (dead-lettered) item from the Sync modal.
  const handleDismissFailed = (item: UniversalPendingItem) => {
    dismissDeadLetterItem(item.collectionPath, item.docId);
    setPendingItemsList((prev) => prev.filter((p) => p.id !== item.id));
    setPendingCount((prev) => Math.max(0, prev - 1));
  };

  // Clear every failed (dead-lettered) item at once.
  const handleClearFailed = () => {
    clearDeadLetterItems();
    setPendingItemsList((prev) => prev.filter((p) => p.status !== 'failed'));
    setPendingCount((prev) => {
      const failedCount = pendingItemsList.filter((p) => p.status === 'failed').length;
      return Math.max(0, prev - failedCount);
    });
  };

  // Manual Pull — cloud → device ONLY (never pushes). Runs the same
  // single-flight `pullFromFirestore` engine as startup/login/reconnect:
  // tombstones first, then every shared collection merged by canonical
  // ID with `updatedAt` precedence while queued local edits stay intact,
  // normalization applied, and pulled hashes recorded under
  // `applyingRemote` so nothing bounces back as a push. Shares the
  // `isSyncingRef` mutex with Sync so Pull and Sync can never overlap.
  const handlePull = async () => {
    if (isSyncingRef.current) return;
    isSyncingRef.current = true;
    setIsPulling(true);
    setPullSuccess(false);
    try {
      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        showWarning('You\'re offline — cannot pull from the cloud right now. Your local changes are safe on this device.');
        return;
      }
      const result = await pullFromFirestore({ force: true, manual: true });
      if (result.status === 'offline') {
        showWarning('You\'re offline — cannot pull from the cloud right now. Your local changes are safe on this device.');
      } else if (result.status === 'unreachable') {
        showError('Could not reach the cloud — pull failed. Your local data is unchanged; try again when the connection is back.');
      } else {
        setPullSuccess(true);
        setTimeout(() => setPullSuccess(false), 3000);
        showSuccess('Pulled latest school data from cloud');
      }
    } catch (error) {
      console.error('[Layout] Manual pull failed:', error);
      showError('Pull failed — your local data is unchanged. Please try again.');
    } finally {
      isSyncingRef.current = false;
      setIsPulling(false);
    }
  };

  const handleSync = async () => {
    // Single-flight: the ref flips synchronously, so a double-click (or
    // header + modal clicks in the same tick) can never start a second
    // overlapping flush round. The underlying engines are single-flight
    // too — this guard keeps the UI state honest.
    if (isSyncingRef.current) return;
    isSyncingRef.current = true;
    setIsSyncing(true);
    setSyncSuccess(false);

    const pendingBefore = pendingCount;
    try {
      // PULL FIRST, then push: hydrate newer cloud records (tombstones-
      // first, anti-wipe merge) before flushing the local delta queue,
      // so a manual Sync converges in both directions and a stale local
      // store can never wipe cloud data. Overlapping pulls coalesce.
      try {
        await pullFromFirestore({ force: true, manual: true });
      } catch {
        /* pull is best-effort — the push below still runs */
      }
      // Flush the real universal offline queue to Firestore (all modules).
      // Overlapping background flushes coalesce onto this same round.
      const res = await flushUniversalQueue();
      // Also flush the granular offline queue (staff check-ins, marks,
      // roll call queued while offline) so a manual sync pushes those
      // too — both engines are single-flight safe.
      let granularRemaining = 0;
      try {
        const granularRes = await flushGranularOfflineQueue();
        granularRemaining = granularRes.remainingCount;
      } catch {
        granularRemaining = getGranularQueueLength();
      }
      localStorage.setItem('munyaka_pending_sync', JSON.stringify([]));
      // Refresh the list from the live queue — items that failed
      // transiently stay visible as `retrying` with their last issue
      // instead of the modal claiming everything is done.
      const remaining = getUniversalPendingItems();
      setPendingItemsList(remaining);
      setPendingCount(remaining.length + granularRemaining);
      setRecentSyncItems(getUniversalRecentSyncItems(8));

      const totalSynced = res.successCount;
      const totalFailed = res.failedCount;
      const stillPending = remaining.length + granularRemaining;
      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        // Offline: nothing was pushed — say so plainly instead of
        // silently closing the modal. Items stay queued locally.
        showWarning(
          stillPending > 0
            ? `You're offline — ${stillPending} change${stillPending === 1 ? '' : 's'} saved on this device and will sync automatically when the connection returns.`
            : 'You\'re offline — changes are saved on this device and will sync automatically when the connection returns.',
        );
      } else if (totalFailed === 0 && stillPending === 0) {
        setSyncSuccess(true);
        setShowSyncModal(false);
        setTimeout(() => setSyncSuccess(false), 3000);
        showSuccess(
          totalSynced > 0
            ? `Synced ${totalSynced} change${totalSynced === 1 ? '' : 's'} to the cloud.`
            : pendingBefore > 0
              ? 'All changes synced to the cloud.'
              : 'Everything is already synced.',
        );
      } else if (totalSynced > 0 || pendingBefore > 0) {
        showWarning(
          `Sync finished with ${stillPending} item${stillPending === 1 ? '' : 's'} still pending — they stay saved on this device and will retry automatically.`,
        );
      }
    } catch (error) {
      console.error('[Layout] Universal sync flush failed:', error);
      showError('Sync failed — your changes are saved on this device and will retry automatically.');
    } finally {
      isSyncingRef.current = false;
      setIsSyncing(false);
    }
  };

  if (!canManualSync) return null;

  return (
    <>
      <div className="flex items-center gap-2 shrink-0">
        <button
          onClick={handlePull}
          disabled={isPulling || isSyncing}
          data-testid="header-pull-button"
          aria-label="Pull latest data from the cloud"
          title="Pull latest school data from the cloud (does not push local changes)"
          className={`flex items-center gap-1.5 px-3 py-2 rounded-xl text-white font-bold text-sm shadow-md transition-all cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed ${
            pullSuccess ? 'bg-emerald-600 hover:bg-emerald-700' : 'bg-indigo-600 hover:bg-indigo-700'
          }`}
        >
          {isPulling ? (
            <>
              <Loader2 className="w-4 h-4 animate-spin text-indigo-200"/>
              <span>Pulling...</span>
            </>
          ) : pullSuccess ? (
            <>
              <CheckCircle2 className="w-4 h-4 text-white"/>
              <span>Pulled</span>
            </>
          ) : (
            <>
              <DownloadCloud className="w-4 h-4 text-indigo-200"/>
              <span>Pull</span>
            </>
          )}
        </button>
        <button
          onClick={() => setShowSyncModal(true)}
          disabled={isSyncing || isPulling}
          data-testid="header-sync-button"
          aria-label={`Sync pending changes (${pendingCount} pending)`}
          title="Sync pending changes to the cloud"
          className={`flex items-center gap-2 px-4 py-2 rounded-xl text-white font-bold text-sm shadow-md transition-all cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed ${
            syncSuccess ? 'bg-emerald-600 hover:bg-emerald-700' : 'bg-teal-700 hover:bg-teal-800'
          }`}
        >
          {isSyncing ? (
            <>
              <Loader2 className="w-4 h-4 animate-spin text-teal-200"/>
              <span>Syncing...</span>
            </>
          ) : syncSuccess ? (
            <>
              <CheckCircle2 className="w-4 h-4 text-white"/>
              <span>Synced (0)</span>
            </>
          ) : (
            <>
              <Cloud className="w-4 h-4 text-teal-200"/>
              <span>Sync ({pendingCount})</span>
            </>
          )}
        </button>
      </div>

      {showSyncModal && createPortal(
        <div className="fixed inset-0 z-50 flex items-center justify-center px-4 pt-12 pb-6 bg-black/40 backdrop-blur-sm overflow-y-auto animate-fadeIn">
          <div className="bg-white dark:bg-slate-900 rounded-xl shadow-xl border border-slate-200 dark:border-slate-800 w-full max-w-lg max-h-[80vh] flex flex-col overflow-hidden">
            <div className="shrink-0 bg-gradient-to-r from-teal-700 to-indigo-700 p-6 text-white flex items-center justify-between">
              <div className="flex items-center gap-3 min-w-0">
                <div className="w-12 h-12 rounded-2xl bg-white/10 flex items-center justify-center shrink-0">
                  <Cloud className="w-6 h-6 text-teal-200 animate-pulse" />
                </div>
                <div className="min-w-0">
                  <h3 className="text-lg font-black tracking-wide truncate">Sync Queue & Pending Items</h3>
                  <p className="text-xs text-teal-100 font-medium truncate">Review and push local records to the cloud database</p>
                </div>
              </div>
              <button onClick={() => setShowSyncModal(false)} className="text-white/80 hover:text-white p-2 rounded-xl hover:bg-white/10">✕</button>
            </div>
            <div className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden p-6 space-y-4 pr-1">
              <div className="flex items-center justify-between gap-3 text-xs text-slate-500 font-medium pb-2 border-b border-slate-100 dark:border-slate-800 min-w-0">
                <span className="truncate">Target: Munyaka Central Firestore DB</span>
                <span className={`shrink-0 ${pendingItemsList.length === 0 ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/30 dark:text-emerald-400 px-2.5 py-0.5 rounded-full font-bold' : 'bg-amber-100 text-amber-800 dark:bg-amber-900/30 dark:text-amber-400 px-2.5 py-0.5 rounded-full font-bold'}`}>
                  {pendingItemsList.length} Items Pending
                </span>
              </div>
              {pendingItemsList.length === 0 ? (
                <div className="space-y-4">
                  <div className="py-8 text-center text-slate-400">
                    <CheckCircle2 className="w-12 h-12 mx-auto mb-3 text-emerald-500 opacity-80" />
                    <p className="font-bold text-slate-700 dark:text-slate-300 text-base">0 Items Pending</p>
                    <p className="text-xs mt-1 text-slate-500">All local records are synced with Munyaka Central Firestore DB</p>
                  </div>
                  {recentSyncItems.length > 0 && (
                    <div className="space-y-2">
                      <p className="text-[11px] font-black uppercase tracking-widest text-slate-400">Recently Synced / Retried</p>
                      {recentSyncItems.map((item) => (
                        <div key={item.id} className="p-3 bg-emerald-50/60 dark:bg-emerald-900/10 rounded-2xl border border-emerald-100 dark:border-emerald-900/40 flex items-start justify-between gap-3 min-w-0">
                          <div className="min-w-0">
                            <p className="font-bold text-slate-800 dark:text-slate-200 text-sm truncate">{item.title}</p>
                            <div className="flex flex-wrap items-center gap-1.5 mt-1 text-[11px] text-slate-500 min-w-0">
                              <span className="font-mono bg-white dark:bg-slate-800 px-1.5 py-0.5 rounded border border-slate-200 dark:border-slate-700 min-w-0 break-all">{item.moduleKey}/{item.docId}</span>
                              <span className="capitalize">{item.operation}</span>
                              <span>•</span>
                              <span>{new Date(item.at).toLocaleTimeString()}</span>
                            </div>
                            {item.lastIssue && <p className="text-[11px] text-amber-600 dark:text-amber-400 mt-1 break-all">{item.lastIssue}</p>}
                          </div>
                          <span className={item.outcome === 'synced' ? 'text-[11px] font-bold text-emerald-700 bg-emerald-100 dark:bg-emerald-900/30 px-2 py-1 rounded-lg border border-emerald-200 shrink-0' : 'text-[11px] font-bold text-amber-700 bg-amber-100 dark:bg-amber-900/30 px-2 py-1 rounded-lg border border-amber-200 shrink-0'}>
                            {item.outcome === 'synced' ? 'Synced' : 'Retrying'}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              ) : (
                <div className="space-y-3" data-testid="sync-pending-list">
                  {pendingItemsList.map((item, index) => {
                    const statusLabel =
                      item.status === 'syncing'
                        ? 'Syncing…'
                        : item.status === 'retrying'
                          ? 'Retrying'
                          : item.status === 'failed'
                            ? 'Failed — will not retry'
                            : 'Pending Cloud Sync';
                    const statusClass =
                      item.status === 'failed'
                        ? 'text-rose-700 bg-rose-50 dark:bg-rose-900/20 border-rose-200 dark:border-rose-800'
                        : item.status === 'retrying'
                          ? 'text-amber-700 bg-amber-50 dark:bg-amber-900/20 border-amber-200 dark:border-amber-800'
                          : item.status === 'syncing'
                            ? 'text-indigo-700 bg-indigo-50 dark:bg-indigo-900/20 border-indigo-200 dark:border-indigo-800'
                            : 'text-amber-600 bg-amber-50 dark:bg-amber-900/20 border-amber-200';
                    return (
                      <div key={item.id || `${item.moduleKey}-${item.docId}-${index}`} className="p-3.5 bg-slate-50 dark:bg-slate-800/50 rounded-2xl border border-slate-200 dark:border-slate-700 flex items-start justify-between gap-3 min-w-0">
                        <div className="flex items-start gap-3 min-w-0">
                          <div className="w-8 h-8 rounded-xl bg-teal-100 dark:bg-teal-900/30 flex items-center justify-center text-teal-700 font-bold text-xs shrink-0 mt-0.5">
                            {index + 1}
                          </div>
                          <div className="min-w-0">
                            <p className="font-bold text-slate-900 dark:text-white text-sm break-all">{item.title}</p>
                            <div className="flex flex-wrap items-center gap-1.5 mt-1 text-[11px] text-slate-500 min-w-0">
                              <span className="font-mono bg-slate-200/70 dark:bg-slate-700 px-1.5 py-0.5 rounded min-w-0 break-all">{item.moduleKey}/{item.docId}</span>
                              <span className="capitalize font-bold">{item.operation}</span>
                              <span>•</span>
                              <span>{item.moduleLabel}</span>
                              <span>•</span>
                              <span>{new Date(item.queuedAt).toLocaleString()}</span>
                              {item.attempts > 0 && (
                                <>
                                  <span>•</span>
                                  <span>{item.attempts} attempt{item.attempts === 1 ? '' : 's'}</span>
                                </>
                              )}
                            </div>
                            {item.lastIssue && (
                              <p className="text-[11px] text-rose-600 dark:text-rose-400 mt-1 break-all">Last issue: {item.lastIssue}</p>
                            )}
                            {item.nextRetryAt && item.nextRetryAt > Date.now() && (
                              <p className="text-[11px] text-slate-400 mt-0.5">Next retry {new Date(item.nextRetryAt).toLocaleTimeString()}</p>
                            )}
                          </div>
                        </div>
                        <div className="flex flex-col items-end gap-1.5 shrink-0">
                          <span className={`text-[11px] font-bold px-2 py-1 rounded-lg border ${statusClass}`}>
                            {statusLabel}
                          </span>
                          {item.status === 'failed' && (
                            <button
                              type="button"
                              onClick={() => handleDismissFailed(item)}
                              aria-label={`Dismiss failed item ${item.title}`}
                              className="text-[11px] font-bold text-rose-600 dark:text-rose-400 hover:text-rose-800 dark:hover:text-rose-300 bg-white dark:bg-slate-800 border border-rose-200 dark:border-rose-800 px-2 py-1 rounded-lg hover:bg-rose-50 dark:hover:bg-rose-900/20 transition-colors"
                            >
                              Dismiss
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
            <div className="shrink-0 p-4 bg-slate-50 dark:bg-slate-800/80 border-t border-slate-100 dark:border-slate-800 flex items-center justify-end gap-3">
              {pendingItemsList.some((p) => p.status === 'failed') && (
                <Button
                  variant="outline"
                  onClick={handleClearFailed}
                  className="rounded-xl mr-auto text-rose-600 border-rose-200 hover:bg-rose-50 hover:text-rose-700 dark:text-rose-400 dark:border-rose-800 dark:hover:bg-rose-900/20"
                >
                  Clear Failed
                </Button>
              )}
              <Button variant="outline" onClick={() => setShowSyncModal(false)} className="rounded-xl">Cancel</Button>
              <Button onClick={handleSync} disabled={isSyncing || (pendingItemsList.length === 0 && !isUniversalFlushInProgress())} data-testid="header-sync-now-button" className="rounded-xl text-white font-bold px-6 gap-2 bg-teal-700 hover:bg-teal-800">
                {isSyncing ? <><Loader2 className="w-4 h-4 animate-spin" /><span>Synchronizing...</span></> : <><Cloud className="w-4 h-4" /><span>Synchronize Now</span></>}
              </Button>
            </div>
          </div>
        </div>,
        document.body,
      )}
    </>
  );
};

const Layout = ({ children }: { children: React.ReactNode }) => {
  const [isOpen, setIsOpen] = useState(false);
  const [isCollapsed, setIsCollapsed] = useState(false);
  // Librarian-only collapsible "Library" sidebar group. Defaults open so
  // the six workstation submenus are visible immediately for librarians;
  // the parent toggles it closed/open on click.
  const [isLibraryMenuOpen, setIsLibraryMenuOpen] = useState(true);
  const [isDarkMode, setIsDarkMode] = useState(false);
  const [showBottomNav, setShowBottomNav] = useState(true);
  const lastScrollY = useRef(0);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  
  const { user, logout } = useAuth();
  // Live branding for the sidebar crest (custom logo from Settings when
  // valid, otherwise the built-in circular emblem).
  const liveBranding = useLiveSchoolSettings();
  const licenseInfo = useUnifiedLicense();
  const location = useLocation();
  const navigate = useNavigate();

  useMobileBackButton(isOpen, () => setIsOpen(false));

  const normalizedRole = String((user as any)?.systemRole || user?.role || (user as any)?.category || localStorage.getItem('munyaka_current_auth_role') || '').trim().toLowerCase().replace(/\s+/g, '_');
  
  const isOwnerOrDev = ['owner', 'developer', 'super_admin'].includes(normalizedRole);
  const isAdminRole = ['admin', 'school_admin', 'administrator', 'hoi'].includes(normalizedRole) || isOwnerOrDev;
  const isBursarRole = normalizedRole === 'bursar' || normalizedRole === 'accountant' || normalizedRole === 'finance';
  // Case-insensitive library detection across every session field
  // (role, systemRole, rbacRole, category, title, designation,
  // department) so a "Library Teacher" / "LIBRARY_TEACHER" / "librarian"
  // session always gets the scoped librarian menu (library workflows +
  // Digital Hub) instead of the homeroom teacher menu.
  const librarianHaystack = [
    normalizedRole,
    String((user as any)?.systemRole || ''),
    String((user as any)?.rbacRole || ''),
    String((user as any)?.category || ''),
    String((user as any)?.title || ''),
    String((user as any)?.designation || ''),
    String((user as any)?.department || ''),
    String((user as any)?.assignedDepartment || ''),
  ].join(' ').toLowerCase().replace(/[\s-]+/g, '_');
  const isLibrarianRole = librarianHaystack.includes('library') || librarianHaystack.includes('librarian');
  const isTeacherRole = normalizedRole.includes('teacher') || normalizedRole === 'staff' || normalizedRole === 'subject_teacher' || normalizedRole === 'class_teacher' || normalizedRole === 'senior_teacher';
  const isIctRole = normalizedRole.includes('ict') || normalizedRole === 'ict_technician' || normalizedRole === 'ict'
    || String((user as any)?.department || '').toLowerCase().includes('ict')
    || String((user as any)?.assignedDepartment || '').toLowerCase().includes('ict')
    || String((user as any)?.category || '').toLowerCase().includes('ict')
    || String((user as any)?.designation || '').toLowerCase().includes('ict');

  // Strict role precedence: Teacher/Bursar/Librarian roles MUST NEVER be treated as Admin
  const isActuallyAdmin = isAdminRole && !isTeacherRole && !isBursarRole && !isLibrarianRole;

  // STUDENT / learner users must never see the Teacher Portal navigation.
  const isStudentUser = isStudentRole(user) || normalizedRole.includes('student') || normalizedRole.includes('learner') || normalizedRole.includes('pupil');

  // Admin items in order without duplicates, plus Section Header ASSESSMENTS & EXAMS before item #26
  // (the ICT-only "ICT Lab Management" and "Lab Timetable & Schedules" items are
  // injected below for ICT portal roles only — never for other portals)
  const adminMenuItems = [
    { icon: LayoutDashboard, label: 'Dashboard', path: '/' },
    { icon: ShieldCheck, label: 'Data Harmonization', path: '/admin/harmonization' },
    { icon: Users, label: 'Learners', path: '/learners' },
    { icon: UserCheck, label: 'Staff Registry', path: '/staff-registry' },
    { icon: Gamepad2, label: 'Games Hub', path: '/games' },
    { icon: Layers, label: 'Grades & Streams', path: '/grades' },
    { icon: Archive, label: 'Transferred Archive', path: '/learners/archive' },
    { icon: BookOpen, label: 'Learning Areas', path: '/learning-areas' },
    { icon: Award, label: 'Exam Types', path: '/exam-types' },
    { icon: Server, label: 'Admin Control Center', path: '/admin/control-center' },
    { icon: MessageSquare, label: 'Teacher Communication', path: '/teacher-communication' },
    { icon: Megaphone, label: 'Events & Notices', path: '/notices' },
    { icon: Images, label: 'Noticeboard & Advertisement Corner', path: '/posters' },
    { icon: Calendar, label: 'Timetable', path: '/timetable' },
    { icon: ClipboardCheck, label: 'Learner Attendance', path: '/attendance' },
    { icon: LogIn, label: 'Daily Check-In', path: '/staff/check-in' },
    { icon: Activity, label: 'Attendance Monitor', path: '/staff/attendance-monitor' },
    { icon: Clock, label: 'Attendance Management', path: '/staff/attendance' },
    { icon: FileSpreadsheet, label: 'Enter Marks', path: '/assessments' },
    { icon: BarChart3, label: 'Results Analysis', path: '/analysis' },
    { icon: FileText, label: 'Report Cards', path: '/reports' },
    // --- Section Header: ASSESSMENTS & EXAMS ---
    { icon: ClipboardList, label: 'ASSESSMENTS & EXAMS', path: '', section: true },
    { icon: ClipboardCheck, label: 'Grading Review', path: '/grading' },
    { icon: ClipboardList, label: 'Create Exam / Quiz', path: '/assessments/create' },
    { icon: ClipboardList, label: 'Question Bank & Import', path: '/assessments/import' },
    { icon: ClipboardList, label: 'Grading & Marks', path: '/assessments/grading' },
    { icon: BookOpenCheck, label: 'All Set Exams', path: '/assessments/list' },
    // ---
    { icon: Laptop, label: 'Digital Hub', path: '/digital-hub' },
    { icon: FlaskConical, label: 'Science Lab Workstation', path: '/science-lab' },
    { icon: Monitor, label: 'ICT Lab & Devices', path: '/ict-lab' },
    { icon: Keyboard, label: 'Digital Skills Assessment', path: '/digital-skills' },
    { icon: Target, label: 'Practical Competencies', path: '/practical-competencies' },
    { icon: FolderHeart, label: 'Portfolios', path: '/portfolio' },
    { icon: Library, label: 'Library & E-Resources', path: '/library' },
    { icon: BookOpen, label: 'Study Corner', path: '/study-corner' },
    { icon: Box, label: 'Tools & Inventory', path: '/inventory' },
    { icon: Wallet, label: 'Fees & Finance', path: '/fees' },
    { icon: Settings, label: 'Settings', path: '/settings' },
    { icon: GraduationCap, label: 'Promote Learners', path: '/promote' },
    { icon: Play, label: 'Media & Player', path: '/media-player' },
  ];

  const bursarMenuItems = [
    { icon: LayoutDashboard, label: 'Bursar Dashboard', path: '/dashboard' },
    { icon: Wallet, label: 'Fee Ledgers & Finance', path: '/fees' },
    { icon: CreditCard, label: 'Receipts & Payments', path: '/fees' },
    { icon: LogIn, label: 'Daily Check-In', path: '/staff/check-in' },
    { icon: Megaphone, label: 'Events & Notices', path: '/notices' },
    { icon: Images, label: 'Noticeboard & Advertisement Corner', path: '/posters' },
    { icon: Play, label: 'Media & Player', path: '/media-player' },
  ];

  // Librarian-only collapsible Library group (rendered in the sidebar nav
  // below, in place of the plain "Library & E-Resources" link). Each
  // submenu deep-links to the Library Workstation (/library) with a
  // ?tab= param that activates the matching section there; "Overview"
  // deep-links to the Librarian Dashboard (/dashboard?tab=overview).
  // Gated strictly by isLibrarianRole — never by staff name — so it can
  // never leak into the standard Teacher, ICT Teacher, or other portals.
  const LIBRARY_SUBMENU_ITEMS = [
    { icon: LayoutDashboard, label: 'Overview', tab: 'overview', path: '/dashboard?tab=overview' },
    { icon: BookOpen, label: 'Inventory', tab: 'inventory', path: '/library?tab=inventory' },
    { icon: HistoryIcon, label: 'Circulation', tab: 'circulation', path: '/library?tab=circulation' },
    { icon: Users, label: 'Borrower Records', tab: 'borrowers', path: '/library?tab=borrowers' },
    { icon: Laptop, label: 'E-Resources', tab: 'eresources', path: '/library?tab=eresources' },
    { icon: FileSpreadsheet, label: 'Reports', tab: 'reports', path: '/library?tab=reports' },
  ];

  const librarianMenuItems = [
    { icon: LayoutDashboard, label: 'Librarian Dashboard', path: '/dashboard' },
    // Collapsible parent — rendered specially in the nav (see below) for
    // librarian roles only; the plain link is kept for non-librarian menus.
    { icon: Library, label: 'Library & E-Resources', path: '/library', libraryGroup: true },
    { icon: BookOpen, label: 'Study Corner', path: '/study-corner' },
    { icon: Box, label: 'Tools & Inventory', path: '/inventory' },
    // Digital Hub is shared across portals (standard Teachers, ICT, and
    // Library) — same Laptop entry as the teacher/admin menus.
    { icon: Laptop, label: 'Digital Hub', path: '/digital-hub' },
    { icon: LogIn, label: 'Daily Check-In', path: '/staff/check-in' },
    { icon: Megaphone, label: 'Events & Notices', path: '/notices' },
    { icon: Images, label: 'Noticeboard & Advertisement Corner', path: '/posters' },
    { icon: Play, label: 'Media & Player', path: '/media-player' },
  ];

  const teacherMenuItems = [
    { icon: LayoutDashboard, label: 'Teacher Dashboard', path: '/dashboard' },
    { icon: Users, label: 'My Classes & Learners', path: '/learners' },
    { icon: ClipboardCheck, label: 'Roll Call / Attendance', path: '/attendance' },
    { icon: LogIn, label: 'Daily Check-In', path: '/staff/check-in' },
    { icon: FileSpreadsheet, label: 'Enter Marks', path: '/assessments' },
    { icon: BarChart3, label: 'Results Analysis', path: '/analysis' },
    { icon: FileText, label: 'Report Cards', path: '/reports' },
    // --- Section Header: ASSESSMENTS & EXAMS (teachers, same as admin) ---
    { icon: ClipboardList, label: 'ASSESSMENTS & EXAMS', path: '', section: true },
    { icon: ClipboardCheck, label: 'Grading Review', path: '/grading' },
    { icon: ClipboardList, label: 'Create Exam / Quiz', path: '/assessments/create' },
    { icon: ClipboardList, label: 'Question Bank & Import', path: '/assessments/import' },
    { icon: ClipboardList, label: 'Grading & Marks', path: '/assessments/grading' },
    { icon: BookOpenCheck, label: 'All Set Exams', path: '/assessments/list' },
    // ---
    { icon: Calendar, label: 'Timetable', path: '/timetable' },
    // Digital Hub is shared by the standard Teachers Portal and the ICT
    // Teacher Portal (same Laptop entry as the admin menu). The ICT-only
    // "ICT Lab Management" / "Lab Timetable & Schedules" items are injected
    // below for ICT roles only — never here.
    { icon: Laptop, label: 'Digital Hub', path: '/digital-hub' },
    { icon: MessageSquare, label: 'Teacher Communication', path: '/teacher-communication' },
    { icon: Megaphone, label: 'Events & Notices', path: '/notices' },
    { icon: Images, label: 'Noticeboard & Advertisement Corner', path: '/posters' },
    { icon: BookOpen, label: 'Study Corner', path: '/study-corner' },
    { icon: Play, label: 'Media & Player', path: '/media-player' },
  ];

  // ── Student Portal menu (learners only) ─────────────────────────────────────
  // Students are strictly limited to their own assessment views. They must
  // never see Teacher Dashboard, My Classes & Learners, Roll Call / Attendance,
  // Daily Check-In, Enter Marks, or Results Analysis.
  const studentMenuItems = [
    { icon: GraduationCap, label: 'Student Dashboard', path: '/student-dashboard' },
    { icon: BookOpen, label: 'My Assessment', path: '/student-assessment' },
    { icon: BookOpenCheck, label: 'All Set Exams', path: '/assessments/list' },
    { icon: Gamepad2, label: 'Games Hub', path: '/games' },
    { icon: MessageSquare, label: 'Communication', path: '/communication' },
    { icon: BookOpen, label: 'Study Corner', path: '/study-corner' },
    { icon: Play, label: 'Media & Player', path: '/media-player' },
  ];

  const baseActiveMenu = isActuallyAdmin
    ? adminMenuItems
    : isBursarRole
    ? bursarMenuItems
    : isLibrarianRole
    ? librarianMenuItems
    : isStudentUser
    ? studentMenuItems
    : teacherMenuItems;

  // Tools & Resources (/inventory) is removed from the ICT teacher portal:
  // ICT staff never see the menu entry (ICT device work lives in
  // ICT Lab Management / /ict-lab instead).
  //
  // ICT teacher portal ONLY (isIctRole): two dedicated sidebar items are
  // injected here and are NEVER shown in non-ICT portals/roles:
  //   1. "ICT Lab Management" (Monitor icon) → /ict-lab — the ICT Lab
  //      Management view ("+ Add New Asset", Asset Inventory / Issues &
  //      Returns tabs, TOTAL DEVICES / OPERATIONAL / NEEDS REPAIR /
  //      ASSIGNED cards), rendered local-first from localStorage.
  //   2. "Lab Timetable & Schedules" (Calendar icon) → /lab-timetable —
  //      the local-first lab schedule view, kept separate from the
  //      general Class Timetable (/timetable).
  // "Digital Hub" (Laptop icon) → /digital-hub is NOT ICT-only: it lives in
  // the base teacher/admin menus, so the standard Teachers Portal and the
  // ICT Teacher Portal both carry it. For ICT roles it is re-anchored with
  // the two ICT-only items below (deduped first, so it still appears
  // exactly once).
  // The ICT-only items sit right after "Timetable" (the admin menu's old
  // "ICT Lab & Devices" entry is replaced by "ICT Lab Management" so there
  // are no duplicates), so every ICT portal menu carries each item exactly
  // once. Non-ICT menus are returned untouched.
  const ICT_LAB_MANAGEMENT_MENU_ITEM = { icon: Monitor, label: 'ICT Lab Management', path: '/ict-lab' };
  const LAB_TIMETABLE_MENU_ITEM = { icon: Calendar, label: 'Lab Timetable & Schedules', path: '/lab-timetable' };
  const DIGITAL_HUB_MENU_ITEM = { icon: Laptop, label: 'Digital Hub', path: '/digital-hub' };
  const activeMenu = (() => {
    const withoutInventory = isIctRole
      ? baseActiveMenu.filter((item: any) => item.path !== '/inventory')
      : baseActiveMenu;
    if (!isIctRole) return withoutInventory;

    // ICT portal: drop any pre-existing ICT Lab & Devices / Digital Hub
    // entries so the dedicated items replace them (no duplicates), then
    // insert all three ICT items at the anchor position.
    const next = withoutInventory.filter((item: any) => item.path !== '/ict-lab' && item.path !== '/lab-timetable' && item.path !== '/digital-hub');
    const ictItems = [ICT_LAB_MANAGEMENT_MENU_ITEM, LAB_TIMETABLE_MENU_ITEM, DIGITAL_HUB_MENU_ITEM];
    const anchorIndex = next.findIndex((item: any) => item.path === '/timetable');
    if (anchorIndex !== -1) {
      next.splice(anchorIndex + 1, 0, ...ictItems);
      return next;
    }
    return [...next, ...ictItems];
  })();

  return (
    <div className={cn("flex min-h-screen w-full max-w-full overflow-x-clip bg-slate-50 dark:bg-slate-950", isDarkMode ? "dark" : "")}>
      {isOpen && (
        <div
          className="fixed inset-0 z-[9998] bg-slate-900/50 backdrop-blur-sm lg:hidden transition-opacity duration-300"
          onClick={() => setIsOpen(false)}
        />
      )}

      {/* Sidebar Drawer */}
      <aside className={cn(
        "fixed top-0 left-0 bottom-0 h-full bg-white dark:bg-slate-900 border-r border-slate-200 dark:border-slate-800 z-[9999] transform transition-all duration-300 ease-in-out flex flex-col pt-safe pb-safe shadow-2xl lg:shadow-none",
        isCollapsed ? "w-20" : "w-72 md:w-64",
        isOpen ? "translate-x-0" : "-translate-x-full lg:translate-x-0"
      )}>
        {/* Sidebar Header */}
        <div className="p-4 flex items-center justify-between border-b border-slate-100 dark:border-slate-800 shrink-0 min-h-[64px]">
          {!isCollapsed && (
            <div className="flex items-center gap-3 min-w-0">
              <SchoolShieldClock
                className="w-11 aspect-[280/300] shrink-0 drop-shadow-md"
                logoUrl={liveBranding.logoUrl}
                motto={liveBranding.motto}
                schoolName={liveBranding.schoolName}
                label={`${liveBranding.schoolName} Crest`}
              />
              <div className="overflow-hidden min-w-0">
                <h1 className="font-black text-sm tracking-tight text-slate-900 dark:text-white truncate">MUNYAKA</h1>
                <p className="text-[9px] font-bold text-indigo-500 uppercase tracking-widest truncate">Primary & JS</p>
              </div>
            </div>
          )}
          {isCollapsed && (
            <div className="flex items-center justify-center mx-auto">
              <SchoolShieldClock
                className="w-11 aspect-[280/300] shrink-0 drop-shadow-md"
                logoUrl={liveBranding.logoUrl}
                motto={liveBranding.motto}
                schoolName={liveBranding.schoolName}
                label={`${liveBranding.schoolName} Crest`}
              />
            </div>
          )}
          
          <button 
            onClick={() => setIsCollapsed(!isCollapsed)}
            className="hidden lg:flex p-2 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors text-slate-500 dark:text-slate-400 min-h-[44px] min-w-[44px] items-center justify-center"
            aria-label="Collapse sidebar"
          >
            {isCollapsed ? <ChevronRight size={18} /> : <ChevronLeft size={18} />}
          </button>
          
          <button 
            onClick={() => setIsOpen(false)}
            className="lg:hidden p-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 min-h-[44px] min-w-[44px] flex items-center justify-center active:scale-95"
            aria-label="Close menu"
          >
            <X size={20} />
          </button>
        </div>

        {/* Navigation List */}
        <nav className="flex-1 overflow-y-auto py-4 px-3 space-y-1.5 custom-scrollbar">
          {activeMenu.map((item, index) => {
            if ((item as any).section) {
              if (isCollapsed) {
                return (
                  <div key={`section-${index}`} className="my-3 border-t border-slate-200 dark:border-slate-800" />
                );
              }
              return (
                <div key={`section-${index}`} className="px-3 pt-4 pb-2 flex items-center gap-2">
                  <span className="text-[10px] font-black uppercase tracking-widest text-indigo-600 dark:text-indigo-400">
                    {item.label}
                  </span>
                </div>
              );
            }

            // ── Librarian-only collapsible Library group ──────────────────
            // Parent toggles the six workstation submenus open/closed.
            // Submenus deep-link to the Library Workstation (/library) or
            // the Librarian Dashboard (Overview) with a ?tab= param; the
            // active submenu is derived from the current URL so it stays
            // highlighted after navigation/reload. Rendered ONLY when the
            // session is a librarian role (isLibrarianRole) — the flag is
            // set solely on librarianMenuItems, and this branch additionally
            // requires isLibrarianRole so it can never leak into the
            // standard Teacher, ICT Teacher, or other portals.
            if ((item as any).libraryGroup && isLibrarianRole) {
              const libraryTabParam = new URLSearchParams(location.search).get('tab');
              const isLibraryView =
                location.pathname === '/library' || location.pathname === '/librarian/portal';
              const activeLibraryTab = isLibraryView
                ? (libraryTabParam || 'inventory')
                : location.pathname === '/dashboard'
                  ? (libraryTabParam || 'overview')
                  : null;
              const isLibraryGroupActive = activeLibraryTab !== null;

              const handleToggleLibraryMenu = () => {
                // In the icon-collapsed sidebar, expand the sidebar first
                // so the submenu labels become visible.
                if (isCollapsed) {
                  setIsCollapsed(false);
                  setIsLibraryMenuOpen(true);
                  return;
                }
                setIsLibraryMenuOpen((open) => !open);
              };

              return (
                <div key={item.path + '-' + index} data-testid="library-sidebar-group">
                  <button
                    type="button"
                    onClick={handleToggleLibraryMenu}
                    aria-expanded={isLibraryMenuOpen}
                    aria-label="Library & E-Resources"
                    data-testid="library-sidebar-parent"
                    className={cn(
                      "w-full flex items-center gap-3 px-3.5 py-2.5 rounded-2xl text-sm font-bold transition-all duration-200 min-h-[46px] group",
                      isLibraryGroupActive
                        ? "bg-indigo-600 text-white shadow-lg shadow-indigo-200/50 dark:bg-indigo-600 dark:shadow-none"
                        : "text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800/80 hover:text-indigo-600 dark:hover:text-indigo-400"
                    )}
                  >
                    <item.icon size={20} className={cn(
                      "shrink-0",
                      isLibraryGroupActive ? "text-white" : "text-slate-400 group-hover:text-indigo-600 dark:group-hover:text-indigo-400"
                    )} />
                    {!isCollapsed && <span className="truncate flex-1 text-left">{item.label}</span>}
                    {!isCollapsed && (
                      <ChevronDown
                        size={16}
                        className={cn(
                          "shrink-0 transition-transform duration-200",
                          isLibraryMenuOpen ? "rotate-180" : "rotate-0",
                          isLibraryGroupActive ? "text-white" : "text-slate-400 group-hover:text-indigo-600 dark:group-hover:text-indigo-400"
                        )}
                      />
                    )}
                  </button>

                  {isLibraryMenuOpen && !isCollapsed && (
                    <div className="ml-4 mt-1 space-y-1 border-l-2 border-slate-200 dark:border-slate-800 pl-2" data-testid="library-sidebar-submenus">
                      {LIBRARY_SUBMENU_ITEMS.map((sub) => {
                        const isSubActive = activeLibraryTab === sub.tab;
                        return (
                          <Link
                            key={sub.tab}
                            to={sub.path}
                            onClick={() => setIsOpen(false)}
                            aria-current={isSubActive ? 'page' : undefined}
                            data-testid={`library-submenu-${sub.tab}`}
                            className={cn(
                              "flex items-center gap-2.5 px-3 py-2 rounded-xl text-[13px] font-bold transition-all duration-200 min-h-[40px] group",
                              isSubActive
                                ? "bg-indigo-600 text-white shadow-md shadow-indigo-200/50 dark:bg-indigo-600 dark:shadow-none"
                                : "text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800/80 hover:text-indigo-600 dark:hover:text-indigo-400"
                            )}
                          >
                            <sub.icon size={16} className={cn(
                              "shrink-0",
                              isSubActive ? "text-white" : "text-slate-400 group-hover:text-indigo-600 dark:group-hover:text-indigo-400"
                            )} />
                            <span className="truncate">{sub.label}</span>
                          </Link>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            }

            // Search-aware active state:
            // - "ICT Lab Management" (/ict-lab) highlights on the ICT Lab
            //   Management view itself (but not on /ict-lab/timetable,
            //   which is the Lab Timetable & Schedules view).
            // - The dedicated lab timetable view is also reachable as
            //   /timetable?view=ict-lab, so the Lab Timetable & Schedules
            //   item stays highlighted there too (while the plain Class
            //   Timetable item only highlights on the bare /timetable).
            // - "Digital Hub" (/digital-hub) highlights on the Digital Hub
            //   view itself via the exact-path fallback below.
            const isLabTimetableItem = item.path === '/lab-timetable';
            const isLabTimetableView =
              location.pathname === '/lab-timetable' ||
              location.pathname === '/ict-lab/timetable' ||
              (location.pathname === '/timetable' &&
                new URLSearchParams(location.search).get('view') === 'ict-lab');
            const isActive = isLabTimetableItem
              ? isLabTimetableView
              : item.path === '/ict-lab'
                ? location.pathname === '/ict-lab'
                : item.path === '/timetable'
                  ? location.pathname === '/timetable' && !isLabTimetableView
                  : location.pathname === item.path;

            return (
              <Link
                key={item.path + '-' + index}
                to={item.path}
                onClick={() => setIsOpen(false)}
                className={cn(
                  "flex items-center gap-3 px-3.5 py-2.5 rounded-2xl text-sm font-bold transition-all duration-200 min-h-[46px] group",
                  isActive
                    ? "bg-indigo-600 text-white shadow-lg shadow-indigo-200/50 dark:bg-indigo-600 dark:shadow-none"
                    : "text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800/80 hover:text-indigo-600 dark:hover:text-indigo-400"
                )}
              >
                <item.icon size={20} className={cn(
                  "shrink-0",
                  isActive ? "text-white" : "text-slate-400 group-hover:text-indigo-600 dark:group-hover:text-indigo-400"
                )} />
                {!isCollapsed && <span className="truncate">{item.label}</span>}
              </Link>
            );
          })}
        </nav>

        {/* Sidebar Footer */}
        <div className="p-4 border-t border-slate-100 dark:border-slate-800 shrink-0">
          {!isCollapsed && <AppBuildStamp variant="light" className="mb-3" />}
          {!isCollapsed && user && (
            <div className="mb-3 px-3 py-2.5 bg-slate-50 dark:bg-slate-800/60 rounded-2xl border border-slate-100 dark:border-slate-800 flex items-center gap-3">
              <div className="w-8 h-8 rounded-xl bg-indigo-100 dark:bg-indigo-900/50 text-indigo-700 dark:text-indigo-300 font-black text-xs flex items-center justify-center shrink-0">
                {String(user.name || user.email || 'A').charAt(0).toUpperCase()}
              </div>
              <div className="overflow-hidden">
                {/* Canonical session identity (AuthContext-resolved; OWNER ≡ ADMIN) */}
                <p className="text-xs font-bold text-slate-900 dark:text-white truncate">{user.name || user.email || 'Administrator'}</p>
                <p className="text-[10px] text-slate-500 uppercase tracking-wider font-bold truncate">{String(user.role || normalizedRole || 'admin').toUpperCase()}</p>
              </div>
            </div>
          )}
          <button
            onClick={() => {
              logout();
              // Land on the Cover screen after sign-out (Login shows the cover first).
              navigate('/login', { replace: true, state: { showCover: true } });
            }}
            className={cn(
              "w-full flex items-center gap-3 px-3.5 py-3 rounded-2xl text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/30 transition-all font-bold text-sm min-h-[46px]",
              isCollapsed && "justify-center px-0"
            )}
            title="Log Out"
          >
            <LogOut size={20} className="shrink-0" />
            {!isCollapsed && <span>Log Out</span>}
          </button>
        </div>
      </aside>

      {/* Main Content Wrapper — min-w-0 lets this flex child shrink below
          its content's intrinsic width so wide tables scroll inside their
          own containers instead of pushing the header/buttons off-screen. */}
      <div className={cn(
        "flex-1 min-w-0 max-w-full overflow-x-hidden flex flex-col min-h-screen transition-all duration-300 w-full",
        isCollapsed ? "lg:ml-20" : "lg:ml-72 md:ml-64"
      )} style={{ overflowX: 'clip' }}>
        {/* Sticky header stack: top navbar + persistent sync status banner
            directly beneath it. The wrapper owns the stickiness so the
            banner stays visible on every screen/route for every role. */}
        <div className="sticky top-0 z-30 w-full max-w-full min-w-0">
        {/* Top Navbar */}
        <header className="w-full max-w-full bg-white/90 dark:bg-slate-900/90 backdrop-blur-md border-b border-slate-200 dark:border-slate-800 px-4 py-3 flex flex-wrap items-center justify-between gap-3 min-h-[64px]">
          <div className="flex items-center gap-3 shrink-0">
            <button
              onClick={() => setIsOpen(true)}
              className="lg:hidden p-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 min-h-[44px] min-w-[44px] flex items-center justify-center active:scale-95"
              aria-label="Open menu"
            >
              <Menu size={20} />
            </button>
            <div className="hidden sm:flex items-center gap-2">
              <span className="w-2.5 h-2.5 rounded-full bg-emerald-500 animate-pulse" />
              <span className="text-xs font-bold text-slate-600 dark:text-slate-300 uppercase tracking-wider">Munyaka SMS Active</span>
            </div>
          </div>

          <div className="flex items-center gap-3 flex-wrap sm:flex-nowrap justify-end ml-auto">
            <div className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full border text-xs font-black tracking-wide shrink-0 whitespace-nowrap shadow-sm ${licenseInfo.badgeVariant}`}>
              <ShieldCheck size={14} className={licenseInfo.daysRemaining <= 7 ? "text-amber-700 dark:text-amber-400 shrink-0" : "text-emerald-700 dark:text-emerald-400 shrink-0"} />
              <span>{licenseInfo.badgeText}</span>
            </div>
            <div className="shrink-0">
              <SyncStatusBadge />
            </div>
            <div className="shrink-0 whitespace-nowrap">
              <SyncButton />
            </div>
            <NotificationBell />
            <button
              onClick={() => setIsDarkMode(!isDarkMode)}
              className="p-2.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 transition-colors shrink-0"
              aria-label="Toggle theme"
            >
              {isDarkMode ? <Sun size={18} /> : <Moon size={18} />}
            </button>
          </div>
        </header>

        {/* Persistent, non-blocking sync status banner (all roles/routes) */}
        <SyncStatusBanner />
        </div>

        {/* Page Body */}
        <main className="flex-1 min-w-0 w-full max-w-full pb-16 lg:pb-6 overflow-x-clip" ref={scrollContainerRef}>
          {children}
        </main>
      </div>
    </div>
  );
};

export default Layout;
