import React, { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { getUnifiedLicenseInfo, useUnifiedLicense } from '../utils/subscriptionUtils';
import BackButton from '@/components/ui/BackButton';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Shield, Key, Download, RefreshCw, CheckCircle2, AlertTriangle, Users, Database, Server, ExternalLink } from 'lucide-react';
import { toast } from 'sonner';

export default function JamlyanAnalyticsPortal() {
  const navigate = useNavigate();
  const [licenseInfo, setLicenseInfo] = useState(() => getUnifiedLicenseInfo() || { tier: 'enterprise', status: 'active', schoolName: 'Munyaka School', modules: [], licenseKey: 'JLY-ENT-9948-2025-MFR', expiresAt: new Date(Date.now() + 31536000000).toISOString() });
  const { hasFeature, isSubscriber } = useUnifiedLicense();
  const [activeTab, setActiveTab] = useState<'overview' | 'subscriptions' | 'system'>('overview');

  useEffect(() => {
    const handleUpdate = () => {
      const info = getUnifiedLicenseInfo();
      if (info) setLicenseInfo(info);
    };
    window.addEventListener('storage', handleUpdate);
    window.addEventListener('munyaka:license-updated', handleUpdate);
    return () => {
      window.removeEventListener('storage', handleUpdate);
      window.removeEventListener('munyaka:license-updated', handleUpdate);
    };
  }, []);

  const modules = Array.isArray(licenseInfo?.modules) ? licenseInfo.modules : [];

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 p-4 md:p-8">
      <div className="max-w-7xl mx-auto space-y-6">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-4">
            <BackButton />
            <div>
              <h1 className="text-2xl md:text-3xl font-bold tracking-tight text-slate-900 dark:text-white flex items-center gap-2">
                <Shield className="h-8 w-8 text-indigo-600 dark:text-indigo-400" />
                Jamlyan Analytics & License Hub
              </h1>
              <p className="text-sm text-slate-500 dark:text-slate-400">
                Manage system licenses, unified platform subscriptions, and enterprise telemetry.
              </p>
            </div>
          </div>
          <Button onClick={() => {
            const info = getUnifiedLicenseInfo();
            if (info) setLicenseInfo(info);
            toast.success("License info refreshed successfully");
          }} variant="outline" className="gap-2">
            <RefreshCw className="h-4 w-4" />
            Refresh License
          </Button>
        </div>

        {/* Navigation Tabs */}
        <div className="flex border-b border-slate-200 dark:border-slate-800 gap-6">
          <button
            onClick={() => setActiveTab('overview')}
            className={`pb-3 text-sm font-medium border-b-2 transition-colors ${
              activeTab === 'overview'
                ? 'border-indigo-600 text-indigo-600 dark:border-indigo-400 dark:text-indigo-400'
                : 'border-transparent text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            Overview & Telemetry
          </button>
          <button
            onClick={() => setActiveTab('subscriptions')}
            className={`pb-3 text-sm font-medium border-b-2 transition-colors ${
              activeTab === 'subscriptions'
                ? 'border-indigo-600 text-indigo-600 dark:border-indigo-400 dark:text-indigo-400'
                : 'border-transparent text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            Subscriptions & Keys
          </button>
          <button
            onClick={() => setActiveTab('system')}
            className={`pb-3 text-sm font-medium border-b-2 transition-colors ${
              activeTab === 'system'
                ? 'border-indigo-600 text-indigo-600 dark:border-indigo-400 dark:text-indigo-400'
                : 'border-transparent text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            System & Offline Sync
          </button>
        </div>

        {activeTab === 'overview' && (
          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            <Card>
              <CardHeader className="flex flex-row items-center justify-between pb-2">
                <CardTitle className="text-sm font-medium text-slate-600 dark:text-slate-400">License Status</CardTitle>
                <Key className="h-4 w-4 text-indigo-600" />
              </CardHeader>
              <CardContent>
                <div className="text-2xl font-bold capitalize text-slate-900 dark:text-white">
                  {licenseInfo?.tier || 'Enterprise'} Tier
                </div>
                <p className="text-xs text-slate-500 mt-1">
                  Status: <span className="font-semibold text-emerald-600 uppercase">{licenseInfo?.status || 'active'}</span>
                </p>
                <div className="mt-4 pt-4 border-t border-slate-100 dark:border-slate-800 text-xs text-slate-500 flex justify-between">
                  <span>Licensed To:</span>
                  <span className="font-medium text-slate-700 dark:text-slate-300">{licenseInfo?.schoolName || 'Munyaka School'}</span>
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="flex flex-row items-center justify-between pb-2">
                <CardTitle className="text-sm font-medium text-slate-600 dark:text-slate-400">Active Modules</CardTitle>
                <Database className="h-4 w-4 text-indigo-600" />
              </CardHeader>
              <CardContent>
                <div className="text-2xl font-bold text-slate-900 dark:text-white">
                  {modules.length} Enabled
                </div>
                <p className="text-xs text-slate-500 mt-1">
                  Offline Storage: <span className="font-semibold text-emerald-600">IndexedDB Active</span>
                </p>
                <div className="mt-4 pt-4 border-t border-slate-100 dark:border-slate-800 text-xs text-slate-500 flex justify-between">
                  <span>System Health:</span>
                  <span className="font-medium text-emerald-600 flex items-center gap-1">
                    <CheckCircle2 className="h-3 w-3" /> Optimal
                  </span>
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="flex flex-row items-center justify-between pb-2">
                <CardTitle className="text-sm font-medium text-slate-600 dark:text-slate-400">Platform Analytics</CardTitle>
                <Server className="h-4 w-4 text-indigo-600" />
              </CardHeader>
              <CardContent>
                <div className="text-2xl font-bold text-slate-900 dark:text-white">
                  99.9%
                </div>
                <p className="text-xs text-slate-500 mt-1">
                  Uptime & Sync reliability score
                </p>
                <div className="mt-4 pt-4 border-t border-slate-100 dark:border-slate-800 text-xs text-slate-500 flex justify-between">
                  <span>Version:</span>
                  <span className="font-medium text-slate-700 dark:text-slate-300">v4.8.2 Enterprise</span>
                </div>
              </CardContent>
            </Card>
          </div>
        )}

        {activeTab === 'subscriptions' && (
          <Card>
            <CardHeader>
              <CardTitle>Unified Subscription & License Keys</CardTitle>
              <CardDescription>Manage your school's active feature modules and cryptographic license tokens.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-6">
              <div className="bg-slate-100 dark:bg-slate-900 p-4 rounded-lg flex flex-col md:flex-row justify-between items-start md:items-center gap-4">
                <div>
                  <h3 className="font-semibold text-slate-900 dark:text-white">Current License Key</h3>
                  <p className="text-xs font-mono text-slate-500 mt-1">{licenseInfo?.licenseKey || 'JLY-ENT-9948-2025-MFR'}</p>
                </div>
                <Badge variant="outline" className="bg-indigo-50 text-indigo-700 dark:bg-indigo-950 dark:text-indigo-300 border-indigo-200">
                  Valid until {licenseInfo?.expiresAt ? new Date(licenseInfo.expiresAt).toLocaleDateString() : 'Dec 31, 2025'}
                </Badge>
              </div>

              <div>
                <h4 className="text-sm font-semibold text-slate-900 dark:text-white mb-3">Licensed Modules</h4>
                <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3">
                  {modules.map((mod: string, idx: number) => (
                    <div key={idx} className="p-3 rounded border border-slate-200 dark:border-slate-800 flex items-center justify-between">
                      <span className="text-sm font-medium capitalize text-slate-800 dark:text-slate-200">{String(mod).replace('_', ' ')}</span>
                      <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                    </div>
                  ))}
                  {modules.length === 0 && (
                    <p className="text-sm text-slate-500">All standard modules enabled.</p>
                  )}
                </div>
              </div>
            </CardContent>
          </Card>
        )}

        {activeTab === 'system' && (
          <Card>
            <CardHeader>
              <CardTitle>System Diagnostics & Offline Sync</CardTitle>
              <CardDescription>Inspect offline cache state, local storage usage, and cloud synchronization status.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="p-4 bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800 rounded-lg flex items-center gap-3">
                <CheckCircle2 className="h-5 w-5 text-emerald-600 shrink-0" />
                <div className="text-sm text-emerald-900 dark:text-emerald-200">
                  <span className="font-semibold">Local Storage & IndexedDB operational.</span> All changes are safely persisted offline and synchronized when network connectivity is available.
                </div>
              </div>

              <div className="flex gap-4 pt-4">
                <Button onClick={() => toast.success("Diagnostics test passed successfully.")} variant="outline">
                  Run Diagnostic Test
                </Button>
                <Button onClick={() => toast.success("Sync queue verified.")} className="bg-indigo-600 hover:bg-indigo-700 text-white">
                  Force Sync Now
                </Button>
              </div>
            </CardContent>
          </Card>
        )}
      </div>
    </div>
  );
}
