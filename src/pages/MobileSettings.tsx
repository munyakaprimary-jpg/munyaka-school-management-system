import React, { useState, useEffect } from 'react';
import {
  Settings as SettingsIcon,
  CheckCircle2,
  RefreshCw,
  Smartphone,
  Clock,
  AlertCircle,
  XCircle,
  Database,
  Upload,
  QrCode,
  Cloud,
  Loader2,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { showSuccess, showError } from '@/utils/toast';
import { useAuth } from '@/context/AuthContext';
import { cn } from '@/lib/utils';
import { importMasterSyncPackage, MasterImportResult } from '@/utils/importMasterSyncPackage';
import { useNavigate } from 'react-router-dom';

// Legacy LAN server keys are retired — cleared on mount so no stale
// local-server URL can resurrect LAN polling. Firestore sync plus
// Teacher QR / .json Sync Packages are the official offline path.
const RETIRED_LAN_KEYS = [
  'lan_server_url',
  'munyaka_lan_server_url',
  'munyaka_munyaka_lan_server_url',
  'server_ip',
  'admin_server_url',
];
const DEVICE_ID_KEY = 'munyaka_device_id';
const SYNC_QUEUE_KEY = 'munyaka_sync_queue';
const LAST_SYNC_KEY = 'munyaka_last_sync';

interface SyncQueueItem {
  id: string;
  type: 'attendance' | 'fee' | 'student';
  data: any;
  createdAt: string;
  synced: boolean;
  syncAttempts: number;
}

const getDeviceId = (): string => {
  let deviceId = localStorage.getItem(DEVICE_ID_KEY);
  if (!deviceId) {
    deviceId = `device-${Date.now()}-${Math.random().toString(36).substring(2, 9)}`;
    localStorage.setItem(DEVICE_ID_KEY, deviceId);
  }
  return deviceId;
};

export default function MobileSettings() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const [isOnline, setIsOnline] = useState(navigator.onLine);
  const [syncQueue, setSyncQueue] = useState<SyncQueueItem[]>([]);
  const [lastSync, setLastSync] = useState<string | null>(localStorage.getItem(LAST_SYNC_KEY));
  const [pendingSyncCount, setPendingSyncCount] = useState(0);
  const [isImporting, setIsImporting] = useState(false);
  const [importResult, setImportResult] = useState<MasterImportResult | null>(null);

  // Clear retired LAN keys + monitor online/offline status
  useEffect(() => {
    try {
      for (const key of RETIRED_LAN_KEYS) localStorage.removeItem(key);
    } catch { /* private mode */ }

    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  // Load sync queue
  useEffect(() => {
    const queue = localStorage.getItem(SYNC_QUEUE_KEY);
    if (queue) {
      const items: SyncQueueItem[] = JSON.parse(queue);
      setSyncQueue(items);
      setPendingSyncCount(items.filter(i => !i.synced).length);
    }
  }, []);

  const clearSyncQueue = () => {
    if (!confirm('Are you sure you want to clear all pending sync items?')) return;
    localStorage.removeItem(SYNC_QUEUE_KEY);
    setSyncQueue([]);
    setPendingSyncCount(0);
    showSuccess('Sync queue cleared');
  };

  const handleMasterImport = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setIsImporting(true);
    setImportResult(null);

    try {
      const result = await importMasterSyncPackage(file);
      setImportResult(result);

      if (result.success) {
        showSuccess(result.message);
        // Refresh the page to reflect updated data
        setTimeout(() => {
          window.location.reload();
        }, 1500);
      } else {
        showError(result.message);
      }
    } catch (error: any) {
      showError('Failed to import master sync package: ' + (error.message || 'Unknown error'));
    } finally {
      setIsImporting(false);
      // Reset input
      e.target.value = '';
    }
  };

  return (
    <div className="space-y-6 pb-24">
      {/* Header */}
      <div className="bg-gradient-to-r from-slate-800 via-slate-700 to-slate-800 rounded-3xl p-6 text-white shadow-xl">
        <div className="flex items-center gap-3 mb-4">
          <div className="w-12 h-12 bg-white/10 backdrop-blur-sm rounded-2xl flex items-center justify-center">
            <SettingsIcon className="w-6 h-6" />
          </div>
          <div>
            <h1 className="text-2xl font-black tracking-tight">Settings</h1>
            <p className="text-xs text-slate-300 font-medium">Sync & offline backup</p>
          </div>
        </div>

        {/* Connection Status Banner */}
        <div className={cn(
          "p-4 rounded-2xl backdrop-blur-sm flex items-center justify-between gap-4",
          isOnline ? "bg-emerald-500/20" : "bg-amber-500/20"
        )}>
          <div className="flex items-center gap-3">
            {isOnline ? (
              <CheckCircle2 className="w-8 h-8 text-emerald-400" />
            ) : (
              <AlertCircle className="w-8 h-8 text-amber-400" />
            )}
            <div>
              <p className="font-bold text-sm">
                {isOnline ? 'Online — Firestore sync active' : 'Offline — working locally'}
              </p>
              <p className="text-xs text-slate-300">
                {isOnline
                  ? 'Changes sync automatically via Pull / Sync (N)'
                  : 'Entries are saved on this device and sync when connection returns'}
              </p>
            </div>
          </div>
          <Badge className={cn(
            "shrink-0",
            isOnline
              ? "bg-emerald-500/20 text-emerald-300 border-0"
              : "bg-amber-500/20 text-amber-300 border-0"
          )}>
            {isOnline ? (
              <><Cloud className="w-3 h-3 mr-1" /> Online</>
            ) : (
              <><RefreshCw className="w-3 h-3 mr-1" /> Offline</>
            )}
          </Badge>
        </div>
      </div>

      {/* Offline Backup — Teacher Sync Packages */}
      <Card className="border-0 shadow-lg rounded-3xl overflow-hidden">
        <CardHeader className="bg-gradient-to-r from-indigo-500 to-purple-500 text-white pb-4">
          <CardTitle className="flex items-center gap-2">
            <QrCode className="w-5 h-5" />
            Offline Backup — Teacher Sync Packages
          </CardTitle>
          <CardDescription className="text-indigo-100">
            Zero-internet backup: generate a Sync QR code or export a .json package for the Admin Dashboard scanner
          </CardDescription>
        </CardHeader>
        <CardContent className="p-6 space-y-4">
          <p className="text-sm text-slate-600 dark:text-slate-300">
            When there is no internet, export your work as a Teacher Sync Package (.json) or Sync QR Code
            and hand it to the administrator — Admin Dashboard → <strong>Scan Teacher Sync QR</strong> merges
            it into the master database. No LAN server is needed.
          </p>
          <div className="flex flex-col sm:flex-row gap-3">
            <Button
              onClick={() => navigate('/teacher/export')}
              className="flex-1 h-12 rounded-xl bg-indigo-600 hover:bg-indigo-700 font-bold"
            >
              <QrCode className="w-4 h-4 mr-2" />
              Generate Sync QR / Export .json
            </Button>
            <Button
              onClick={() => navigate('/settings')}
              variant="outline"
              className="flex-1 h-12 rounded-xl font-bold"
            >
              <Cloud className="w-4 h-4 mr-2" />
              Firestore Sync Settings
            </Button>
          </div>
        </CardContent>
      </Card>

      {/* Sync Status */}
      <Card className="border-0 shadow-lg rounded-3xl overflow-hidden">
        <CardHeader className="bg-gradient-to-r from-emerald-500 to-teal-500 text-white pb-4">
          <CardTitle className="flex items-center gap-2">
            <RefreshCw className="w-5 h-5" />
            Data Sync Status
          </CardTitle>
          <CardDescription className="text-emerald-100">
            Offline entries sync to Firestore when connection is restored
          </CardDescription>
        </CardHeader>
        <CardContent className="p-6 space-y-4">
          {/* Last Sync Info */}
          <div className="flex items-center justify-between p-4 bg-slate-50 dark:bg-slate-800/50 rounded-2xl">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 bg-emerald-100 dark:bg-emerald-900/30 rounded-xl flex items-center justify-center">
                <Clock className="w-5 h-5 text-emerald-600" />
              </div>
              <div>
                <p className="font-bold text-sm">Last Sync</p>
                <p className="text-xs text-slate-500">
                  {lastSync ? new Date(lastSync).toLocaleString() : 'Never synced'}
                </p>
              </div>
            </div>
            {pendingSyncCount > 0 && (
              <Badge className="bg-amber-100 text-amber-700 border-0">
                {pendingSyncCount} pending
              </Badge>
            )}
          </div>

              {/* Sync Queue Preview */}
          {syncQueue.length > 0 && (
            <div className="space-y-2">
              <p className="text-xs font-bold uppercase tracking-widest text-slate-400">
                Pending Items ({syncQueue.filter((i: any) => !i.synced).length})
              </p>
              <div className="space-y-2 max-h-72 overflow-y-auto pr-1">
                {(() => {
                  // Deduplicate queue items by canonical key or identifier
                  const seenKeys = new Set();
                  const uniqueQueue = syncQueue.filter((item: any) => {
                    const p = item.payload || {};
                    const key = `${item.type}_${item.id}_${p.tscNumber || p.admissionNumber || p.email || item.title || ''}`;
                    if (seenKeys.has(key)) return false;
                    seenKeys.add(key);
                    return true;
                  });

                  return uniqueQueue.reverse().map((item: any) => {
                  const p = item.payload || {};
                  const typeLabel = String(item.type || 'Record').toUpperCase();
                  const actionLabel = String(item.action || 'create').toUpperCase();
                  
                  // Dynamic Human-Readable Title & Subtitle Fallbacks
                  let displayTitle = item.title;
                  let displaySubtitle = item.subtitle;

                  if (!displayTitle || displayTitle === 'Pending Local Record') {
                    if (item.type === 'staff') {
                      const sName = p.fullName || p.name || 'Staff Member';
                      const sTsc = p.tscNumber || p.nationalId || p.staffId || 'ID';
                      const assignedStr = p.homeroomGrade && p.homeroomStream ? `Class: ${p.homeroomGrade} ${p.homeroomStream}` : (p.assignedClass ? `Class: ${p.assignedClass}` : `Role: ${p.category || p.role || 'Staff'}`);
                      const lockStatus = p.isClassLocked || p.classLocked ? ' • Locked' : '';
                      displayTitle = `Staff: ${sName} (TSC ${sTsc})`;
                      displaySubtitle = `${assignedStr}${lockStatus}`;
                    } else if (item.type === 'learner') {
                      const lName = p.fullName || `${p.firstName || ''} ${p.lastName || ''}`.trim() || 'Learner';
                      const adm = p.admissionNumber || p.admNo || p.admission_no || 'ADM';
                      displayTitle = `Learner: ${lName} (ADM ${adm})`;
                      displaySubtitle = `Grade: ${p.grade || p.currentGrade || 'Grade'} ${p.stream || ''}`.trim();
                    } else if (item.type === 'attendance') {
                      displayTitle = `Roll Call: Grade ${p.grade || ''} ${p.stream || ''}`.trim();
                      displaySubtitle = `Date: ${p.attendanceDate || new Date().toLocaleDateString()} • Records: ${Object.keys(p.records || {}).length}`;
                    } else if (item.type === 'payment' || item.type === 'fees') {
                      displayTitle = `Fee Payment: ${p.studentName || p.learnerName || 'Student'}`;
                      displaySubtitle = `KES ${Number(p.amount || 0).toLocaleString()} • Ref: ${p.receiptNumber || p.reference || 'Cash'}`;
                    } else if (item.type === 'assessment' || item.type === 'marks') {
                      displayTitle = `Exam Marks: Grade ${p.grade || ''} ${p.stream || ''} — ${p.subject || 'Subject'}`;
                      displaySubtitle = `Exam Type: ${p.examType || 'Assessment'} • Marks Entered`;
                    } else {
                      displayTitle = `${typeLabel} (${actionLabel})`;
                      displaySubtitle = item.id ? `ID: ${item.id}` : 'Local Change';
                    }
                  }

                  const timeStr = item.createdAt ? new Date(item.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';

                  return (
                    <div
                      key={item.id}
                      className={cn(
                        "flex items-center justify-between p-3.5 rounded-2xl border text-sm transition-all",
                        item.synced
                          ? "bg-slate-50 dark:bg-slate-800/40 border-slate-200 dark:border-slate-700 text-slate-500"
                          : "bg-amber-50/80 dark:bg-amber-950/30 border-amber-200 dark:border-amber-800/60 text-amber-900 dark:text-amber-200"
                      )}
                    >
                      <div className="space-y-0.5 pr-2">
                        <div className="font-bold text-xs text-slate-900 dark:text-white flex items-center gap-2">
                          <span className={cn("w-2 h-2 rounded-full", item.synced ? "bg-emerald-500" : "bg-amber-500 animate-pulse")}></span>
                          {displayTitle}
                          <span className="text-[9px] uppercase px-1.5 py-0.5 rounded font-extrabold bg-slate-200 dark:bg-slate-700 text-slate-700 dark:text-slate-300">
                            {actionLabel}
                          </span>
                        </div>
                        <div className="text-[11px] text-slate-600 dark:text-slate-400 font-medium">
                          {displaySubtitle}
                        </div>
                      </div>
                      <div className="flex flex-col items-end gap-1 shrink-0">
                        <span className="text-[10px] text-slate-400 font-semibold">
                          {timeStr}
                        </span>
                        {item.synced ? (
                          <span className="inline-flex items-center gap-1 text-[10px] font-bold text-emerald-600 bg-emerald-100 dark:bg-emerald-900/40 px-2 py-0.5 rounded-full">
                            Synced
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 text-[10px] font-bold text-amber-700 dark:text-amber-300 bg-amber-100 dark:bg-amber-900/40 px-2 py-0.5 rounded-full">
                            Pending
                          </span>
                        )}
                      </div>
                    </div>
                  );
                });
              })()}
              </div>
            </div>
          )}

          <div className="flex gap-3">
            <Button
              onClick={() => navigate('/settings')}
              className="flex-1 h-12 rounded-xl bg-emerald-600 hover:bg-emerald-700 font-bold"
            >
              <RefreshCw className="w-4 h-4 mr-2" />
              Open Firestore Sync
            </Button>
            {pendingSyncCount > 0 && (
              <Button
                onClick={clearSyncQueue}
                variant="outline"
                className="h-12 rounded-xl text-red-500 border-red-200 hover:bg-red-50 font-bold"
              >
                <XCircle className="w-4 h-4 mr-2" />
                Clear
              </Button>
            )}
          </div>
        </CardContent>
      </Card>

      {/* Device Info */}
      <Card className="border-0 shadow-lg rounded-3xl overflow-hidden">
        <CardHeader className="bg-gradient-to-r from-slate-600 to-slate-700 text-white pb-4">
          <CardTitle className="flex items-center gap-2">
            <Smartphone className="w-5 h-5" />
            Device Information
          </CardTitle>
          <CardDescription className="text-slate-200">
            Your device ID for sync identification
          </CardDescription>
        </CardHeader>
        <CardContent className="p-6 space-y-4">
          <div className="space-y-3">
            <div className="flex items-center justify-between p-3 bg-slate-50 dark:bg-slate-800/50 rounded-xl">
              <span className="text-sm font-medium text-slate-600 dark:text-slate-400">Device ID</span>
              <span className="text-sm font-mono text-slate-900 dark:text-white truncate max-w-[200px]">
                {getDeviceId().substring(0, 20)}...
              </span>
            </div>
            <div className="flex items-center justify-between p-3 bg-slate-50 dark:bg-slate-800/50 rounded-xl">
              <span className="text-sm font-medium text-slate-600 dark:text-slate-400">Device Type</span>
              <span className="text-sm text-slate-900 dark:text-white">Mobile APK</span>
            </div>
            <div className="flex items-center justify-between p-3 bg-slate-50 dark:bg-slate-800/50 rounded-xl">
              <span className="text-sm font-medium text-slate-600 dark:text-slate-400">Current User</span>
              <span className="text-sm text-slate-900 dark:text-white">{user?.name || 'Unknown'}</span>
            </div>
            <div className="flex items-center justify-between p-3 bg-slate-50 dark:bg-slate-800/50 rounded-xl">
              <span className="text-sm font-medium text-slate-600 dark:text-slate-400">User Role</span>
              <Badge className="bg-indigo-100 text-indigo-700 border-0 capitalize">
                {user?.role?.replace('_', ' ') || 'Unknown'}
              </Badge>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Master Sync Import */}
      <Card className="border-0 shadow-lg rounded-3xl overflow-hidden">
        <CardHeader className="bg-gradient-to-r from-purple-500 to-indigo-500 text-white pb-4">
          <CardTitle className="flex items-center gap-2">
            <Database className="w-5 h-5" />
            Master Data Sync
          </CardTitle>
          <CardDescription className="text-indigo-100">
            Import a master sync package to align with the school's central database
          </CardDescription>
        </CardHeader>
        <CardContent className="p-6 space-y-4">
          {importResult ? (
            <div className={`p-4 rounded-xl text-center space-y-2 ${importResult.success ? 'bg-emerald-50 border border-emerald-200' : 'bg-red-50 border border-red-200'}`}>
              <div className={`flex items-center justify-center mb-2 ${importResult.success ? 'text-emerald-600' : 'text-red-600'}`}>
                {importResult.success ? <CheckCircle2 className="w-8 h-8" /> : <AlertCircle className="w-8 h-8" />}
              </div>
              <p className="font-bold text-sm">
                {importResult.success ? 'Import Successful' : 'Import Failed'}
              </p>
              <p className="text-xs text-slate-600">
                {importResult.message}
              </p>
              {importResult.updatedKeys && importResult.updatedKeys.length > 0 && (
                <div className="mt-2 text-xs font-medium">
                  Updated {importResult.updatedKeys.length} data categories:
                  <br />
                  {importResult.updatedKeys.slice(0, 5).map((key, idx) => (
                    <span key={idx} className="block truncate max-w-full">{key}</span>
                  ))}
                  {importResult.updatedKeys.length > 5 && (
                    <span className="block mt-1 text-xs">and {importResult.updatedKeys.length - 5} more...</span>
                  )}
                </div>
              )}
            </div>
          ) : null}
          
          <div className="space-y-3">
            <Label htmlFor="master-import" className="text-xs font-black uppercase tracking-widest text-slate-500">
              Import Master Sync Package
            </Label>
            <div className="flex gap-2">
              <Input
                id="master-import"
                accept=".json,application/json"
                type="file"
                onChange={handleMasterImport}
                className="hidden"
              />
              <label
                htmlFor="master-import"
                className={`flex-1 h-12 rounded-xl border-2 border-dashed ${isImporting ? 'border-indigo-500 bg-indigo-50' : 'border-slate-300 bg-slate-50 hover:border-slate-400'} flex items-center justify-center text-sm font-medium cursor-pointer transition-all duration-200`}
              >
                {isImporting ? (
                  <>
                    <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                    Processing...
                  </>
                ) : (
                  <>
                    <Upload className="w-4 h-4 mr-2" />
                    Select Master Sync Package (.json)
                  </>
                )}
              </label>
            </div>
            <p className="text-xs text-slate-500">
              This will replace your local data with the synchronized master database from the admin.
              Use only when directed by the school administrator.
            </p>
          </div>
        </CardContent>
      </Card>

      {/* Quick Help */}
      <Card className="border-0 shadow-lg rounded-3xl overflow-hidden">
        <CardHeader className="bg-gradient-to-r from-amber-500 to-orange-500 text-white pb-4">
          <CardTitle className="flex items-center gap-2">
            <AlertCircle className="w-5 h-5" />
            Quick Help
          </CardTitle>
        </CardHeader>
        <CardContent className="p-6 space-y-4 text-sm">
          <div className="space-y-3">
            <div className="flex gap-3">
              <div className="w-8 h-8 bg-amber-100 dark:bg-amber-900/30 rounded-lg flex items-center justify-center shrink-0">
                <span className="font-bold text-amber-600 text-xs">1</span>
              </div>
              <div>
                <p className="font-bold">Online sync (Firestore)</p>
                <p className="text-slate-500 text-xs">Use Pull / Sync (N) in the header — changes sync automatically when online</p>
              </div>
            </div>
            <div className="flex gap-3">
              <div className="w-8 h-8 bg-amber-100 dark:bg-amber-900/30 rounded-lg flex items-center justify-center shrink-0">
                <span className="font-bold text-amber-600 text-xs">2</span>
              </div>
              <div>
                <p className="font-bold">No internet? Use a Sync Package</p>
                <p className="text-slate-500 text-xs">Generate a Sync QR Code or export a Teacher Sync Package (.json) above</p>
              </div>
            </div>
            <div className="flex gap-3">
              <div className="w-8 h-8 bg-amber-100 dark:bg-amber-900/30 rounded-lg flex items-center justify-center shrink-0">
                <span className="font-bold text-amber-600 text-xs">3</span>
              </div>
              <div>
                <p className="font-bold">Admin merges the package</p>
                <p className="text-slate-500 text-xs">Admin Dashboard → Scan Teacher Sync QR validates and merges your records</p>
              </div>
            </div>
            <div className="flex gap-3">
              <div className="w-8 h-8 bg-amber-100 dark:bg-amber-900/30 rounded-lg flex items-center justify-center shrink-0">
                <span className="font-bold text-amber-600 text-xs">4</span>
              </div>
              <div>
                <p className="font-bold">Offline Support</p>
                <p className="text-slate-500 text-xs">When offline, your entries are saved locally and sync automatically when connection returns</p>
              </div>
            </div>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
